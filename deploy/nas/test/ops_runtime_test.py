import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).parents[1] / 'scripts' / 'ops-runtime-worker.py'
spec = importlib.util.spec_from_file_location('ops_worker', SCRIPT)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class RuntimeWorkerTest(unittest.TestCase):
    def setUp(self):
        probe = patch.object(worker, 'database_exists', return_value=True)
        probe.start()
        self.addCleanup(probe.stop)

    def test_health_is_allowlisted_and_disk_uses_the_active_plan(self):
        values = [None, 'healthy', 'unhealthy', 'starting', 'private-message']
        containers = [{'Name': '/svc' + str(i), 'Image': 'image', 'Config': {'Image': 'tag'},
                       'State': {'Status': 'running', 'Health': {'Status': health, 'Log': ['private-message']}}}
                      for i, health in enumerate(values)]
        with patch.object(worker.subprocess, 'run', side_effect=[
                subprocess.CompletedProcess([], 0, 'service'), subprocess.CompletedProcess([], 0, json.dumps(containers))]):
            result = worker.inventory({'compose': ['docker', 'compose']})
        self.assertNotIn('private-message', json.dumps(result))
        self.assertEqual([None, 'healthy', 'unhealthy', 'starting', None], [i.get('health') for i in result['items']])
        self.assertRegex(result['items'][1]['healthRef'], '^[0-9a-f]{24}$')
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            state = {'plan': {'minFreeMiB': 456}}
            with patch.object(worker, 'free_bytes', return_value=123 * 1048576):
                worker.record_inventory(root, state, result)
            self.assertEqual(123, state['inventory']['freeMiB'])
            self.assertEqual(456, state['inventory']['minFreeMiB'])
            (root / 'backups').symlink_to(root)
            worker.record_inventory(root, state, result)
            self.assertNotIn('freeMiB', state['inventory'])

    def test_inventory_only_inspects_the_configured_project_and_omits_secrets(self):
        outputs = ['platform\n', json.dumps([{
            'Id': 'platform', 'Name': '/platform', 'Image': 'sha256:actual',
            'Config': {'Image': 'platform:1', 'Env': ['SECRET=never-return']},
            'State': {'Status': 'running'},
        }])]
        with patch.object(worker.subprocess, 'run', side_effect=lambda *args, **kwargs: type('Result', (), {'stdout': outputs.pop(0)})()) as run:
            result = worker.inventory({'compose': ['docker', 'compose'], 'tenantId': 'tenant'})
        self.assertEqual([['docker', 'compose', 'ps', '--all', '-q'], ['docker', 'inspect', 'platform']],
                         [call.args[0] for call in run.call_args_list])
        self.assertEqual(['platform'], [item['name'] for item in result['items']])
        self.assertNotIn('never-return', json.dumps(result))

    @unittest.skipUnless(os.name == 'posix', 'POSIX host worker locks')
    def test_tick_persists_receipts_and_does_not_replay_interrupted_work(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            tenant = '00000000-0000-0000-0000-000000000001'
            settings = {'tenantId': tenant}
            worker.write(root, {'backups': [
                {'id': worker.uuid7(), 'status': 'queued', 'createdAt': worker.stamp()},
                {'id': worker.uuid7(), 'status': 'running', 'createdAt': worker.stamp()},
            ]}, settings)
            with patch.object(worker, 'inventory', return_value={'reportedAt': worker.stamp(), 'items': []}), \
                    patch.object(worker, 'cancel_dump', return_value=True) as cancel, \
                    patch.object(worker, 'backup', return_value={'status': 'succeeded'}) as execute:
                worker.tick(root, settings)
                worker.tick(root, settings)
            cancel.assert_called_once()
            execute.assert_called_once()
            state = worker.read(root)
            self.assertEqual(tenant, state['tenantId'])
            self.assertEqual('succeeded', state['backups'][0]['status'])
            self.assertEqual('worker_interrupted', state['backups'][1]['reason'])
            self.assertIn('finishedAt', state['backups'][0])
            self.assertNotIn('available', state)
            self.assertNotIn('upgrades', state)
            with patch.object(worker, 'inventory', return_value={}):
                with self.assertRaises(ValueError):
                    worker.tick(root, {'tenantId': '00000000-0000-0000-0000-000000000002'})

    @unittest.skipUnless(os.name == 'posix', 'POSIX host worker locks')
    def test_worker_lock_does_not_queue_another_process_and_rejects_symlinks(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            code = "import fcntl,sys; f=open(sys.argv[1], 'a+b'); fcntl.lockf(f,fcntl.LOCK_EX|fcntl.LOCK_NB)"
            with worker.locked(root, 'worker.lock'):
                result = subprocess.run([sys.executable, '-c', code, str(root / 'worker.lock')], capture_output=True)
            self.assertNotEqual(0, result.returncode)
            (root / 'bad.lock').symlink_to(root / 'worker.lock')
            with self.assertRaises(OSError):
                with worker.locked(root, 'bad.lock'):
                    self.fail('Symlink accepted')

    def test_dump_is_verified_and_failed_output_not_published(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            settings = {'compose': ['docker', 'compose'], 'database': 'auriga', 'databaseUser': 'auriga_bootstrap'}
            def dump(settings, identifier, arguments, output, folder):
                kwargs = {'output': output}
                self.assertNotIn('shell', kwargs)
                output = kwargs['output']
                output.write(b'PGDMP-test-archive' if arguments[0] == 'pg_dump' else b'CREATE ROLE fixture;')
            with patch.object(worker, 'dump_component', side_effect=dump):
                result = worker.backup(root, settings, '01900000-0000-7000-8000-000000000001')
            self.assertEqual('succeeded', result['status'])
            self.assertGreater(result['sizeBytes'], 18)
            self.assertEqual(64, len(result['sha256']))
            with patch.object(worker, 'dump_component', side_effect=OSError('pg_dump_failed')):
                result = worker.backup(root, settings, '01900000-0000-7000-8000-000000000002')
            self.assertEqual('failed', result['status'])
            self.assertFalse((root / 'backups/01900000-0000-7000-8000-000000000002.dump').exists())

    def test_inventory_uses_docker_inspect_not_compose_expectations(self):
        outputs = ['container-one\n', json.dumps([{'Name': '/running', 'Config': {'Image': 'example.com/platform@sha256:actual', 'Labels': {'org.opencontainers.image.version': '1.2.3'}}, 'Image': 'sha256:actual-id', 'State': {'Status': 'running'}}])]
        def run(*args, **kwargs):
            return type('Result', (), {'returncode': 0, 'stdout': outputs.pop(0)})()
        with patch.object(worker.subprocess, 'run', side_effect=run):
            inventory = worker.inventory({'compose': ['docker', 'compose']})
        self.assertEqual('sha256:actual-id', inventory['items'][0]['imageId'])

    def test_schedule_advances_and_avoids_duplicate_active_backup(self):
        state = {'plan': {'enabled': True, 'intervalHours': 24, 'nextAt': '2020-01-01T00:00:00Z'}, 'backups': []}
        worker.schedule(state)
        self.assertEqual(1, len(state['backups']))
        worker.schedule(state)
        self.assertEqual(1, len(state['backups']))


if __name__ == '__main__':
    unittest.main()
