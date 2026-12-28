"""Archive validation stays local. PostgreSQL is exercised in ops_runtime_pg_test."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    'restore', Path(__file__).resolve().parents[1] / 'scripts/ops-restore-check.py')
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
IMAGE = 'postgres:17@sha256:' + 'a' * 64
FILES = [('auriga.dump', b'PGDMPprimary'), ('bifrost.dump', b'PGDMPrelay'),
         ('roles.sql', b'-- sample\nCREATE ROLE member;\n')]


def bundle(files=FILES):
    source = io.BytesIO()
    with tarfile.open(fileobj=source, mode='w') as archive:
        for name, data in files:
            item = tarfile.TarInfo(name)
            if data is None:
                item.type = tarfile.SYMTYPE
                item.linkname = 'roles.sql'
            else:
                item.size = len(data)
            archive.addfile(item, io.BytesIO(data or b''))
    source.seek(0)
    return source, hashlib.sha256(source.getvalue()).hexdigest()


class ArchiveCheckTest(unittest.TestCase):
    def test_whole_archive_and_known_legacy_coverage(self):
        f, digest = bundle()
        self.assertEqual(['auriga', 'bifrost'], restore.check_bundle(f, digest.upper()))
        self.assertEqual(0, f.tell())
        legacy = [FILES[0], FILES[2]]
        with self.assertRaisesRegex(restore.CheckError, 'missing_bifrost'):
            restore.check_bundle(*bundle(legacy))
        self.assertEqual(['auriga'], restore.check_bundle(*bundle(legacy), True))
        with self.assertRaisesRegex(restore.CheckError, 'incomplete_archive'):
            restore.check_bundle(*bundle(FILES[1:]), True)

    def test_small_archive_descriptor_rewound_for_docker(self):
        data, digest = bundle()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'backup.tar'
            path.write_bytes(data.getvalue())
            def inspect_input(stream, *args):
                self.assertEqual(0, os.lseek(stream.fileno(), 0, os.SEEK_CUR))
                self.assertEqual(data.getvalue(), os.read(stream.fileno(), path.stat().st_size))
                return {}
            with patch.object(restore.sys, 'argv', ['check', str(path), '--sha256', digest,
                                                    '--image', IMAGE]), \
                    patch.object(restore, 'restore', side_effect=inspect_input) as check, \
                    patch('sys.stdout', io.StringIO()):
                self.assertEqual(0, restore.main())
                check.assert_called_once()

    def test_wrong_digest_and_replaced_bytes(self):
        for digest in ['0' * 64, '', 'x' * 64, '../foo']:
            with self.subTest(digest=digest), self.assertRaises(restore.CheckError):
                restore.check_bundle(bundle()[0], digest)
        f, digest = bundle()
        f.getbuffer()[-1] = 1
        with self.assertRaisesRegex(restore.CheckError, 'sha256_mismatch'):
            restore.check_bundle(f, digest)

    def test_refuses_incomplete_unexpected_duplicate_or_linked_members(self):
        for files in [FILES[:2], FILES + [FILES[0]], FILES + [('../path', b'other')],
                      FILES[:2] + [('roles.sql', None)],
                      FILES[:2] + [('roles.sql', b"CREATE ROLE user PASSWORD 'fixture';")],
                      [('auriga.dump', b'invalid')] + FILES[1:]]:
            with self.subTest(names=[f[0] for f in files]), self.assertRaises(restore.CheckError):
                restore.check_bundle(*bundle(files))

    def test_failed_restore_never_reports_success_or_database_output(self):
        for code, lines in [(1, b'stage:receive\nstage:init\nstage:roles\n'),
                            (0, b'stage:complete\n'), (0, b'untrusted text'),
                            (0, b'stage:auriga\ntables|42|3|1\n')]:
            with self.subTest(code=code), self.assertRaises(restore.CheckError) as ctx:
                restore.parse_result(subprocess.CompletedProcess([], code, lines), ['auriga'])
            self.assertNotIn('untrusted', str(ctx.exception))

    @patch.object(restore.sys, 'platform', 'linux')
    @patch.dict(os.environ, {'DOCKER_HOST': 'tcp://remote:1234', 'PGPASSWORD': 'fixture'})
    @patch.object(restore.subprocess, 'run')
    def test_isolated_local_database_no_mounts_ports_or_inherited_connections(self, run):
        run.side_effect = [
            subprocess.CompletedProcess([], 0, b'{"/var/lib/postgresql/data":{}}'),
            subprocess.CompletedProcess([], 0,
                b'stage:receive\nstage:init\nstage:roles\nroles|2\nstage:auriga\n'
                b'tables|1|1|0\nrows|org.tenant|1\nstage:complete\n')]
        f, digest = bundle()
        report = restore.restore(f, digest, ['auriga'], IMAGE, 1024)
        self.assertEqual(1, report['auriga']['rows']['org.tenant'])
        call = run.call_args
        args = call.args[0]
        self.assertIn('--network=none', args)
        self.assertIn('--read-only', args)
        self.assertIn('--pull=never', args)
        self.assertIn('--rm', args)
        self.assertTrue(set(args).isdisjoint({'--mount', '-v', '--volume', '--publish', '-p'}))
        self.assertEqual(2, args.count('--tmpfs'))
        self.assertIs(f, call.kwargs['stdin'])
        self.assertEqual('unix:///var/run/docker.sock', args[2])
        self.assertNotIn('DOCKER_HOST', call.kwargs['env'])
        self.assertNotIn('PGPASSWORD', call.kwargs['env'])

    @patch.object(restore.sys, 'platform', 'linux')
    @patch.object(restore.subprocess, 'run')
    def test_refuses_unpinned_images_or_extra_persistent_volumes(self, run):
        for image in ['postgres:17', '--privileged', '-v@sha256:' + 'f' * 64]:
            with self.assertRaises(restore.CheckError):
                restore.restore(*bundle(), ['auriga'], image, 1024)
        run.assert_not_called()
        run.return_value = subprocess.CompletedProcess([], 0, b'{"/data":{}}')
        with self.assertRaises(restore.CheckError):
            restore.restore(*bundle(), ['auriga'], IMAGE, 1024)
        self.assertEqual(1, run.call_count)


if __name__ == '__main__':
    unittest.main()
