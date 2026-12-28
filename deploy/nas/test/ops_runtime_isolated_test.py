"""Tests for the isolated NAS archive transport. No external database endpoints."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('isolated', ROOT / 'scripts/ops-isolated.py')
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)
ID = str(uuid.uuid4())
TENANT = str(uuid.uuid4())


class IsolatedChannelTest(unittest.TestCase):
    def channel(self, payload):
        return ops.Channel(io.BytesIO(payload), io.BytesIO())

    def test_components_require_explicit_success_even_after_valid_bytes(self):
        data = b'PGDMPdata'
        raw = ops.HEADER.pack(len(data)) + data
        for payload in (b'', raw[:-1], raw, raw + ops.HEADER.pack(-1), raw + ops.HEADER.pack(-2)):
            reason = 'pg_dump_failed' if payload == raw + ops.HEADER.pack(-1) else 'pg_cancel_failed'
            with self.assertRaisesRegex(OSError, reason):
                self.channel(payload).dump(ID, ops.DUMPS['auriga'], io.BytesIO(), lambda: True)
        dst = io.BytesIO()
        self.channel(raw + ops.HEADER.pack(0)).dump(ID, ops.DUMPS['auriga'], dst, lambda: True)
        self.assertEqual(data, dst.getvalue())

    @unittest.skipUnless(sys.platform == 'linux', 'Requires worker file locks')
    def test_disconnected_job_waits_for_confirmed_cancellation(self):
        spec = importlib.util.spec_from_file_location('worker', ROOT / 'scripts/ops-runtime-worker.py')
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = {'tenantId': TENANT, 'databaseUser': ops.PGUSER}
            worker.write(root, {'backups': [{'id': ID, 'status': 'queued', 'createdAt': worker.stamp()}]},
                         settings)
            receipt = b'{"items":[]}\n'
            for reply, pending in ((b'yes\n' + ops.HEADER.pack(50) + b'PGDMP', True),
                                   (b'no\n', True), (b'yes\n', False)):
                chan = self.channel(receipt + reply)
                worker.tick(root, dict(settings, channel=chan))
                result, = worker.read(root)['backups']
                self.assertEqual('failed', result['status'])
                self.assertEqual(pending, bool(result.get('cancelPending')))
                expected = 'pg_cancel_failed' if pending else 'worker_interrupted'
                self.assertEqual(expected, result['reason'])
                self.assertEqual([], list((root / 'backups').iterdir()))
            self.assertIn(b'cancel ' + ID.encode(), chan.dest.getvalue())

    @unittest.skipUnless(sys.platform == 'linux', 'Requires worker file locks')
    def test_foreign_tenant_never_cancels_in_either_mode(self):
        spec = importlib.util.spec_from_file_location('worker', ROOT / 'scripts/ops-runtime-worker.py')
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            original = {'tenantId': str(uuid.uuid4()), 'backups': [
                {'id': ID, 'status': 'running'},
                {'id': str(uuid.uuid4()), 'status': 'failed', 'cancelPending': True}]}
            worker.write(root, original, {})
            with patch.object(worker, 'inventory', return_value={'items': []}), \
                    patch.object(worker, 'cancel_dump') as cancel, patch.object(worker, 'backup') as backup:
                for settings in ({'compose': []}, {'channel': self.channel(b'')}):
                    with self.assertRaises(ValueError):
                        worker.tick(root, dict(settings, tenantId=TENANT))
                    self.assertEqual(original, worker.read(root))
                cancel.assert_not_called()
                backup.assert_not_called()

    @unittest.skipUnless(sys.platform == 'linux' and os.geteuid() == 0, 'Host ownership fixture')
    def test_explicit_host_lock_handoff_preserves_inode_and_obeys_prior_worker(self):
        spec = importlib.util.spec_from_file_location('worker', ROOT / 'scripts/ops-runtime-worker.py')
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        settings = {'ownerUid': 10001, 'ownerGid': 10001, 'tenantId': TENANT}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            os.chown(root, 10001, 10001)
            with worker.locked(root, 'state.lock', settings):
                worker.write(root, {'tenantId': TENANT, 'backups': []}, settings)
            with worker.locked(root, 'worker.lock'):
                lock = root / 'worker.lock'
                inode = lock.stat().st_ino
                conf = root / 'test.json'
                conf.write_text(json.dumps(dict(settings, databaseUser=ops.PGUSER)))
                conf.chmod(0o600)
                command = [sys.executable, '-I', '-B', str(ROOT / 'scripts/ops-runtime-worker.py'),
                           '--directory', str(root), '--config', str(conf), '--handoff-lock']
                self.assertNotEqual(0, subprocess.run(command, capture_output=True, timeout=10).returncode)
                self.assertEqual(0, lock.stat().st_uid)
            worker.write(root, {'tenantId': TENANT, 'backups': [{'status': 'running'}]}, settings)
            self.assertNotEqual(0, subprocess.run(command, capture_output=True, timeout=10).returncode)
            self.assertEqual(0, lock.stat().st_uid)
            worker.write(root, {'tenantId': TENANT, 'backups': []}, settings)
            self.assertEqual(0, subprocess.run(command, capture_output=True, timeout=10).returncode)
            self.assertEqual((inode, 10001, 10001), (lock.stat().st_ino, lock.stat().st_uid, lock.stat().st_gid))

    def test_low_space_stops_the_host_and_keeps_the_reason(self):
        c = self.channel(ops.HEADER.pack(1) + b'x' + ops.HEADER.pack(-1))
        with self.assertRaisesRegex(OSError, 'backup_storage_low'):
            c.dump(ID, ops.DUMPS['roles'], io.BytesIO(), lambda: False)
        self.assertTrue(c.dest.getvalue().endswith(b'stop' + bytes([10])))

    def test_cancellation_and_probe_are_bounded_and_fail_closed(self):
        self.assertTrue(self.channel(b'yes\n').cancel(ID))
        self.assertFalse(self.channel(b'no\n').exists())
        with self.assertRaises(OSError):
            self.channel(b'failed\n').exists()
        with self.assertRaises(ValueError):
            self.channel(b'z' * 129 + b'\n').cancel(ID)

    def exchange(self, text, pg='container'):
        return ops.serve(io.BytesIO(text.encode('ascii')), io.BytesIO(), TENANT,
                         lambda: ({'items': []}, pg), {})

    @patch.object(ops, 'relay')
    @patch.object(ops, 'pg_value', return_value='1')
    def test_closed_requests_and_component_order(self, probe, relay):
        for invalid in ('docker', 'cancel unknown', 'dump', f'bifrost\ndump {ID} roles',
                        f'bifrost\ndump {ID} extra', 'cancel ' + ID + ' extra', 'x' * 150):
            with self.assertRaises(ValueError):
                self.exchange('snapshot\n' + invalid + '\ndone\n')
        relay.assert_not_called()
        self.exchange('snapshot\nbifrost\n' + ''.join(f'dump {ID} {name}\n' for name in ops.DUMPS)
                      + 'snapshot\ndone\n')
        self.assertEqual(list(ops.DUMPS), [call.args[3] for call in relay.call_args_list])
        self.assertTrue(all(call.args[0] == 'container' for call in relay.call_args_list))

    @patch.object(ops, 'query')
    def test_scope_and_mount_identity_and_non_secret_projection(self, run):
        ids = ['a' * 64, 'b' * 64]
        rows = [[ids[0], '/pg', 'id', 'pg', 'running', 'test', 'postgres', '/app', '', 'False',
                 'healthy', [['bind', '/srv/ops/auriga-data/data/postgres', '/var/lib/postgresql/data', True], None]],
                [ids[1], '/app', 'id', 'app', 'running', 'test', 'platform', '/app', '', 'False',
                 '', [['bind', '/srv/ops/auriga-data/ops-runtime', '/var/auriga-ops', True], None]]]

        def observe():
            run.side_effect = ['\n'.join(ids), '\n'.join(json.dumps(row) for row in rows)]
            return ops.snapshot('test', PurePosixPath('/app'), PurePosixPath('/srv/ops/auriga-data'), {})
        data, pg = observe()
        self.assertEqual(ids[0], pg)
        self.assertEqual(['app', 'pg'], [item['name'] for item in data['items']])
        self.assertNotIn('/data', json.dumps(data))
        self.assertNotIn('Env', ops.FORMAT)
        for old in ('/srv/ops/auriga-releases/1/deploy-nas', '/srv/ops/deploy-nas',
                    '/srv/ops/auriga-data.oneclick/release/deploy-nas'):
            rows[0][7] = old
            self.assertEqual(ids[0], observe()[1])
        for field, value in ((0, ids[1]), (5, 'other'), (7, 'relative'), (7, '/other'),
                             (7, '/other/auriga-releases/1/deploy-nas'), (-1, [None]), (9, 'True')):
            old = rows[0][field]
            rows[0][field] = value
            with self.assertRaises(ValueError):
                observe()
            rows[0][field] = old

    @unittest.skipUnless(sys.platform == 'linux', 'POSIX locks required')
    def test_scheduler_is_singleton_and_drains_the_current_tick(self):
        with tempfile.TemporaryDirectory() as temp:
            scripts = Path(temp) / 'release/scripts'
            scripts.mkdir(parents=True)
            data = Path(temp) / 'data'
            data.mkdir()
            called = data / 'calls'
            script = scripts / 'ops-isolated.sh'
            script.write_text('set -e\ntest "$1" = once\necho run >> "$AURIGA_DATA_ROOT/calls"\n'
                              'sleep 1\necho drained >> "$AURIGA_DATA_ROOT/calls"\n')
            (scripts / 'ops-isolated.py').write_bytes((ROOT / 'scripts/ops-isolated.py').read_bytes())

            def command(name):
                return subprocess.run([sys.executable, '-I', '-S', '-B', str(scripts / 'ops-isolated.py'),
                                       name], env=dict(ops.engine_env(), AURIGA_DATA_ROOT=str(data)),
                                      check=True, timeout=10, capture_output=True).stdout.strip()
            self.assertEqual(b'stopped', command('status'))
            try:
                self.assertEqual(b'starting', command('start'))
                for _ in range(100):
                    if called.is_file():
                        break
                    time.sleep(0.05)
                self.assertTrue(called.is_file())
                other = Path(temp) / 'next/scripts'
                other.mkdir(parents=True)
                (other / 'ops-isolated.py').write_bytes((scripts / 'ops-isolated.py').read_bytes())
                (other / 'ops-isolated.sh').write_bytes(script.read_bytes())
                old = scripts
                scripts = other
                self.assertIn(command('start'), (b'starting', b'running_ok'))
                scripts = old
            finally:
                command('stop')
                for _ in range(100):
                    if command('status') == b'stopped':
                        break
                    time.sleep(0.05)
                self.assertEqual(b'stopped', command('status'))
            self.assertEqual(['run', 'drained'], called.read_text().splitlines())
            self.assertEqual([scripts], list(scripts.parent.iterdir()))
            self.assertEqual(1, len(list(Path(temp).glob('.auriga-ops-*.lock'))))

    def test_compose_run_with_legacy_flags_keeps_offline_policy(self):
        cmd = ops.tool_command('test', '/app/ops-isolated-compose.yml')
        self.assertEqual(['run', '--no-deps', '--rm', '-T', 'archive'], cmd[cmd.index('run'):])
        recipe = (ROOT / 'ops-isolated-compose.yml').read_text()
        self.assertNotIn('build:', recipe)
        self.assertIn('pull_policy: never', recipe)
        self.assertIn('image: ${OPS_IMAGE_ID:', recipe)

    def test_only_selected_paths_no_docker_socket_or_credentials(self):
        recipe = (ROOT / 'ops-isolated-compose.yml').read_text()
        for text in ('network_mode: none', 'user: "10001:10001"', 'cap_drop: [ALL]',
                     'no-new-privileges:true', 'driver: none', 'pull_policy: never'):
            self.assertIn(text, recipe)
        for text in ('docker.sock', 'env_file', 'environment:', 'ports:', 'privileged:'):
            self.assertNotIn(text, recipe)
        self.assertEqual(3, recipe.count('create_host_path: false'))
        self.assertEqual(3, recipe.count('read_only: true'))
        with patch.dict(os.environ, {'AURIGA_OPS_TENANT_ID': TENANT, 'DB_PASSWORD': 'test'}):
            self.assertTrue(set(ops.engine_env()) <= {'PATH', 'HOME'})


@unittest.skipUnless(sys.platform == 'linux' and os.environ.get('AURIGA_OPS_TEST_OPERATOR_IMAGE')
                     and os.environ.get('AURIGA_OPS_TEST_POSTGRES_IMAGE'), 'Opt-in local Docker fixture')
class IsolatedDatabaseTest(unittest.TestCase):
    def test_minute_tick_against_a_disposable_project(self):
        # Fixed user bind ownership requires a rootful, local Linux test runner.
        self.assertEqual(0, os.getuid())
        image = os.environ['AURIGA_OPS_TEST_OPERATOR_IMAGE']
        project = 'ops-runtime-test-' + uuid.uuid4().hex[:12]
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            data = root / 'data'
            directory = data / 'ops-runtime'
            directory.mkdir(mode=0o700, parents=True)
            os.chown(directory, 10001, 10001)
            database = data / 'data/postgres'
            database.mkdir(mode=0o700, parents=True)
            recipe = root / 'compose.json'
            recipe.write_text(json.dumps({'services': {
                'postgres': {'image': os.environ['AURIGA_OPS_TEST_POSTGRES_IMAGE'], 'network_mode': 'none',
                             'mem_limit': '256m', 'environment': {'POSTGRES_HOST_AUTH_METHOD': 'trust',
                             'POSTGRES_DB': 'auriga', 'POSTGRES_USER': ops.PGUSER},
                             'volumes': [str(database) + ':/var/lib/postgresql/data']},
                'platform': {'image': image, 'network_mode': 'none', 'user': '10001:10001',
                             'command': ['python3', '-c', 'import time; time.sleep(300)'],
                             'volumes': [str(directory) + ':/var/auriga-ops']},
            }}))
            for name in ('ops-isolated-compose.yml', 'scripts/ops-isolated.py', 'scripts/ops-runtime-worker.py'):
                target = root / name
                target.parent.mkdir(exist_ok=True)
                target.write_bytes((ROOT / name).read_bytes())
                target.chmod(0o644)
            compose = ops.ENGINE + ['compose', '-p', project, '-f', str(recipe)]

            def run(*cmd, check=True):
                return subprocess.run(compose + list(cmd), check=check, timeout=60,
                                      capture_output=True, env=ops.engine_env())
            try:
                run('up', '-d', '--pull', 'never')
                for _ in range(60):
                    if not run('exec', '-T', 'postgres', 'pg_isready', '-h', '127.0.0.1', '-U', ops.PGUSER,
                               '-d', 'auriga', check=False).returncode:
                        break
                    time.sleep(0.5)
                else:
                    self.fail('PostgreSQL did not start')
                run('exec', '-T', 'postgres', 'createdb', '-U', ops.PGUSER, 'bifrost')
                run('exec', '-T', 'postgres', 'psql', '-X', '-U', ops.PGUSER, '-d', 'auriga',
                    '-c', 'CREATE TABLE sample AS SELECT md5(i::text) FROM generate_series(1,35000) i')
                state = directory / 'state.json'
                state.write_text(json.dumps({'plan': {'enabled': True, 'intervalHours': 1,
                                                       'nextAt': '2020-01-01T00:00:00Z'}}))
                state.chmod(0o600)
                os.chown(state, 10001, 10001)
                ops.once(project, root, data, TENANT, image)
                saved = json.loads(state.read_bytes())
                self.assertEqual(TENANT, saved['tenantId'])
                self.assertEqual(2, len(saved['inventory']['items']))
                item, = saved['backups']
                self.assertEqual('succeeded', item['status'])
                archive = directory / 'backups' / (item['id'] + '.tar')
                self.assertEqual(0o600, archive.stat().st_mode & 0o777)
                self.assertEqual(10001, archive.stat().st_uid)
                self.assertGreater(archive.stat().st_size, 2 * ops.BLOCK)
                self.assertEqual(item['sha256'], hashlib.sha256(archive.read_bytes()).hexdigest())
                with tarfile.open(archive) as bundle:
                    self.assertEqual(['auriga.dump', 'bifrost.dump', 'roles.sql'], bundle.getnames())
                    self.assertNotIn(b'PASSWORD', bundle.extractfile('roles.sql').read().upper())
                ops.once(project, root, data, TENANT, image)
                self.assertEqual(saved['backups'], json.loads(state.read_bytes())['backups'])
            finally:
                run('down', '--volumes', '--remove-orphans')


if __name__ == '__main__':
    unittest.main()
