#!/usr/bin/env python3
"""One isolated NAS operations tick or the deployment user's minute loop.

The host uses a local engine and a closed set of PG commands. The tool has only
two read-only programs, the control directory and a bounded stdin/stdout pipe.
"""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import stat
import struct
import subprocess
import sys
import time
import uuid

SCRIPTS = Path(__file__).absolute().parent
ENGINE = ['docker', '--host', 'unix:///var/run/docker.sock']
PROJECT = 'auriga-nas-test'
PGUSER = 'auriga_bootstrap'
BLOCK = 256 * 1024
HEADER = struct.Struct('!i')
LIMIT = 1024 * 1024
CONTROL = Path('/var/auriga-ops')
DUMPS = {
    **{name: ['pg_dump', '--format=custom', '--no-password', '--username', PGUSER,
              '--dbname', name] for name in ('auriga', 'bifrost')},
    'roles': ['pg_dumpall', '--roles-only', '--no-role-passwords', '--no-password',
              '--username', PGUSER],
}


class TickFailure(Exception):
    """Only fixed stage identifiers may cross the diagnostics boundary."""


def check(value):
    if not value:
        raise ValueError('ops_invalid_input')


def line(stream, limit=128):
    data = stream.readline(limit + 1)
    check(len(data) <= limit and data.endswith(b'\n'))
    return data[:-1]


def send(stream, payload):
    stream.write(payload)
    stream.flush()


def frame(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise OSError('incomplete_frame')
    return data


class Channel:
    """Archive side. Zero ends a successful component; a lost pipe never does."""

    def __init__(self, source, dest):
        self.source, self.dest = source, dest

    def ask(self, message):
        send(self.dest, message.encode('ascii') + b'\n')

    def inventory(self):
        self.ask('snapshot')
        return json.loads(line(self.source, LIMIT))

    def cancel(self, identifier):
        self.ask('cancel ' + str(uuid.UUID(identifier)))
        return line(self.source) == b'yes'

    def exists(self):
        self.ask('bifrost')
        answer = line(self.source)
        if answer not in (b'yes', b'no'):
            raise OSError('pg_database_probe_failed')
        return answer == b'yes'

    def dump(self, identifier, arguments, output, space_ok):
        name, = [k for k, v in DUMPS.items() if arguments == v]
        error = None
        try:
            self.ask('dump ' + str(uuid.UUID(identifier)) + ' ' + name)
            while True:
                size, = HEADER.unpack(frame(self.source, HEADER.size))
                if size <= 0:
                    break
                check(size <= BLOCK and error is None)
                data = frame(self.source, size)
                try:
                    if not space_ok():
                        raise OSError('backup_storage_low')
                    if output.write(data) != len(data):
                        raise OSError('short_write')
                except OSError as exc:
                    error = exc
                send(self.dest, b'stop\n' if error else b'next\n')
        except (OSError, ValueError):
            # No terminal acknowledgement. The next tick must verify cancellation
            # on the pinned server before another job can run.
            raise OSError('pg_cancel_failed') from None
        if size not in (0, -1, -3):
            raise OSError('pg_cancel_failed')
        if error is not None:
            raise error
        if size == -3:
            raise TimeoutError('pg_dump_timeout')
        if size:
            raise OSError('pg_dump_failed')


def archive():
    check(os.getuid() == os.getgid() == 10001)
    info = CONTROL.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == info.st_gid == 10001
          and stat.S_IMODE(info.st_mode) == 0o700)
    worker = importlib.util.spec_from_file_location('worker', SCRIPTS / 'ops-runtime-worker.py')
    module = importlib.util.module_from_spec(worker)
    worker.loader.exec_module(module)
    chan = Channel(sys.stdin.buffer, sys.stdout.buffer)
    tenant = str(uuid.UUID(line(chan.source).decode('ascii')))
    module.tick(CONTROL, {'tenantId': tenant, 'databaseUser': PGUSER, 'channel': chan})
    chan.ask('done')


def engine_env():
    return {k: os.environ[k] for k in ('PATH', 'HOME') if k in os.environ}


def query(args, env):
    return subprocess.run(ENGINE + args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=30, env=env,
                          encoding='utf8').stdout.strip()


# Don't request full inspect JSON: it includes secrets, tokens and environment variables.
FIELDS = [
    '.Id', '.Name', '.Image', '.Config.Image', '.State.Status',
    'index .Config.Labels "com.docker.compose.project"',
    'index .Config.Labels "com.docker.compose.service"',
    'index .Config.Labels "com.docker.compose.project.working_dir"',
    'index .Config.Labels "org.opencontainers.image.version"',
    'index .Config.Labels "com.docker.compose.oneoff"',
]
FORMAT = ('[' + ','.join('{{json (' + x + ')}}' for x in FIELDS)
          + ',{{with index .State "Health"}}{{json .Status}}{{else}}""{{end}}'
          + ',[{{range .Mounts}}{{if or (eq .Destination "/var/lib/postgresql/data") '
            '(eq .Destination "/var/auriga-ops")}}[{{json .Type}},{{json .Source}},'
            '{{json .Destination}},{{json .RW}}],{{end}}{{end}}null]]')


def site_release(working_dir, root, data):
    if not isinstance(working_dir, str):
        return False
    path = PurePosixPath(working_dir)
    if not path.is_absolute() or str(path) != working_dir or '..' in path.parts:
        return False
    if path in (root, data.parent / 'deploy-nas', data.parent / (data.name + '.oneclick/release/deploy-nas')):
        return True
    return (path.parent.parent == data.parent / 'auriga-releases'
            and bool(re.fullmatch(r'[1-9][0-9]*', path.parent.name)) and path.name == 'deploy-nas')


def snapshot(project, root, data, env):
    ids = query(['ps', '--no-trunc', '-aq', '--filter',
                 'label=com.docker.compose.project=' + project], env).split()
    check(0 < len(ids) <= 256 and all(re.fullmatch('[a-f0-9]{64}', x) for x in ids))
    raw = query(['inspect', '--type=container', '--format', FORMAT, *ids], env).splitlines()
    check(len(raw) == len(ids))
    items, pinned = [], {}
    for expected, row in zip(ids, raw):
        (cid, name, image_id, image, state, group, service, working_dir, version,
         oneoff, health, mounts) = json.loads(row)
        check(cid == expected and group == project)
        if (oneoff or '').lower() == 'true':
            continue
        # A partial release switch can leave the database in a previous
        # release directory. Installation identity is the pair of exact live
        # mounts in this project, not equality of release working directories.
        check(site_release(working_dir, root, data))
        if service in ('postgres', 'platform'):
            source, target = (('data/postgres', '/var/lib/postgresql/data') if service == 'postgres'
                              else ('ops-runtime', '/var/auriga-ops'))
            check(service not in pinned and mounts == [['bind', str(data / source), target, True], None])
            pinned[service] = cid if state == 'running' else None
        item = dict(name=name.lstrip('/'), image=image, imageId=image_id, state=state,
                    version=version or '')
        if health in ('healthy', 'unhealthy', 'starting'):
            item.update(health=health, healthRef=hashlib.sha256(item['name'].encode()).hexdigest()[:24])
        items.append(item)
    check('platform' in pinned and 'postgres' in pinned)
    return dict(items=sorted(items, key=lambda row: row['name']),
                reportedAt=datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')), pinned['postgres']


def app_name(identifier):
    return 'auriga_ops_' + uuid.UUID(identifier).hex


def pg_value(pg, env, sql):
    if not pg:
        return None
    try:
        return query(['exec', pg, 'psql', '-X', '--no-password', '-U', PGUSER, '-d',
                      'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], env)
    except (OSError, subprocess.SubprocessError):
        return None


def cancel(pg, env, identifier):
    sql = ("SELECT COALESCE(bool_and(pg_terminate_backend(pid,5000)),true) FROM pg_stat_activity "
           "WHERE usename='auriga_bootstrap' AND application_name='" + app_name(identifier)
           + "' AND pid<>pg_backend_pid()")
    return pg_value(pg, env, sql) == 't'


def relay(pg, env, identifier, name, source, dest):
    cmd = ENGINE + ['exec', '-e', 'PGAPPNAME=' + app_name(identifier), pg] + DUMPS[name]
    process = subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL)
    status = -1
    try:
        previous = signal.alarm(3300)
        try:
            while True:
                block = process.stdout.read(BLOCK)
                if not block:
                    if process.wait(timeout=30) == 0:
                        status = 0
                    break
                send(dest, HEADER.pack(len(block)) + block)
                if line(source) != b'next':
                    break
        except (TimeoutError, subprocess.TimeoutExpired):
            status = -3
        finally:
            signal.alarm(previous)
    finally:
        process.stdout.close()
        if process.poll() is None:
            process.kill()
            process.wait(timeout=15)
        if status and not cancel(pg, env, identifier):
            status = -2
    send(dest, HEADER.pack(status))


def serve(source, dest, tenant, observe, env):
    send(dest, (tenant + '\n').encode('ascii'))
    pg = None
    first = True
    key = None
    sent = []
    expected = []
    # The archive process cannot supply an engine argument, SQL or a path.
    for _ in range(1024):
        command = line(source).decode('ascii')
        if command == 'done':
            check(not first)
            return
        if command == 'snapshot':
            record, pg = observe()
            data = json.dumps(record, separators=(',', ':')).encode('ascii') + b'\n'
            check(len(data) <= LIMIT)
            send(dest, data)
            if not first:
                check(line(source) == b'done')
                return
            first = False
            continue
        check(not first)
        if command.startswith('cancel '):
            # Only a canonical job identifier from an interrupted prior tick.
            ident = command[7:]
            check(str(uuid.UUID(ident)) == ident and not expected)
            send(dest, b'yes\n' if cancel(pg, env, ident) else b'no\n')
        elif command == 'bifrost':
            check(not expected)
            exists = pg_value(pg, env, "SELECT 1 FROM pg_database WHERE datname='bifrost'")
            if exists in ('', '1'):
                expected = ['auriga', 'bifrost', 'roles'] if exists else ['auriga', 'roles']
                send(dest, b'yes\n' if exists else b'no\n')
            else:
                send(dest, b'failed\n')
        else:
            action, ident, name = command.split(' ')
            check(action == 'dump' and pg and len(sent) < len(expected)
                  and name == expected[len(sent)] and str(uuid.UUID(ident)) == ident
                  and key in (None, ident))
            key = ident
            sent.append(name)
            relay(pg, env, ident, name, source, dest)
    raise ValueError('too_many_requests')


def deadline(*_):
    raise TimeoutError('tick_timeout')


def tool_command(project, tool):
    # Compose 2.29 NAS builds reject "run --pull". The recipe uses pull_policy:
    # never, has no build section and only receives a pre-inspected local image ID.
    return ENGINE + ['compose', '--env-file', '/dev/null', '-p', project + '-archive',
                     '-f', str(tool), 'run', '--no-deps', '--rm', '-T', 'archive']


def once(project, root, data, tenant, image):
    env = engine_env()
    check(data.is_absolute() and data.resolve(strict=True) == data and root.resolve(strict=True) == root)
    check(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9./_:@-]{0,510}', image))
    scripts = root / 'scripts'
    tool = root / 'ops-isolated-compose.yml'
    for path in (tool, scripts / 'ops-isolated.py', scripts / 'ops-runtime-worker.py'):
        check(path.resolve(strict=True) == path and path.is_file() and not path.stat().st_mode & 0o022)
    directory = data / 'ops-runtime'
    info = directory.lstat()
    check(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
          and info.st_uid == info.st_gid == 10001)
    meta = query(['image', 'inspect', '--format', '{{.Id}} {{.Config.User}} {{json (index .Config "Volumes")}}',
                  image], env)
    check(re.fullmatch(r'sha256:[a-f0-9]{64} 10001:10001 (?:null|\{\})', meta))
    # Use a separate project with exactly one service. No main stack env or .env.
    params = dict(env, OPS_SCRIPTS=str(scripts), OPS_DIRECTORY=str(directory),
                  OPS_IMAGE_ID=meta.split()[0])
    def observe():
        try:
            return snapshot(project, root, data, env)
        except Exception:
            raise TickFailure('inventory') from None

    with subprocess.Popen(tool_command(project, tool), env=params, cwd='/', stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True) as proc:
        try:
            serve(proc.stdout, proc.stdin, tenant, observe, env)
            proc.stdin.close()
            if proc.wait(timeout=60):
                raise TickFailure('archive_exit')
        except TickFailure:
            raise
        except Exception:
            raise TickFailure('archive_exchange') from None
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)


def lease(data):
    # Keep release checksums untouched. Share one lease across release switches.
    parent = data.parent
    check(data.is_absolute() and data.resolve(strict=True) == data and data.is_dir())
    directory = parent.stat()
    check(directory.st_uid in (0, os.getuid()) and not directory.st_mode & 0o022)
    name = '.auriga-ops-' + hashlib.sha256(os.fsencode(data)).hexdigest()[:24] + '.lock'
    fd = os.open(parent / name,
                 os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT | os.O_NONBLOCK, 0o600)
    info = os.fstat(fd)
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid()
          and stat.S_IMODE(info.st_mode) == 0o600)
    return fd


def loop(fd, data):
    # The lock remains held through the active tick. Stop drains it without killing a backup.
    env = dict(engine_env(), AURIGA_DATA_ROOT=data, AURIGA_OPS_PYTHON=sys.executable)
    while os.pread(fd, 1, 0) == b'1':
        start = time.monotonic()
        try:
            result = subprocess.run(['/bin/sh', str(SCRIPTS / 'ops-isolated.sh'), 'once'],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, env=env, timeout=11100)
            flag = b'O' if result.returncode == 0 else b'F'
        except (OSError, subprocess.SubprocessError):
            flag = b'F'
        os.pwrite(fd, flag, 1)
        while time.monotonic() - start < 60 and os.pread(fd, 1, 0) == b'1':
            time.sleep(1)


def scheduler(command):
    import fcntl
    data = os.environ['AURIGA_DATA_ROOT']
    fd = lease(Path(data))
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if command == 'stop':
                os.pwrite(fd, b'0', 0)
            state = os.pread(fd, 2, 0)
            print('stopping' if state[:1] == b'0' else
                  {b'O': 'running_ok', b'F': 'running_failed'}.get(state[1:], 'starting'))
            return
        if command != 'start':
            print('stopped')
            return
        os.pwrite(fd, b'1-', 0)
        subprocess.Popen([sys.executable, '-I', '-S', '-B', str(SCRIPTS / 'ops-isolated.py'),
                          'loop', str(fd)], pass_fds=(fd,), start_new_session=True, cwd='/',
                         env=dict(engine_env(), AURIGA_DATA_ROOT=data), stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print('starting')
    finally:
        os.close(fd)


def main():
    os.umask(0o077)
    check(sys.version_info >= (3, 10))
    signal.signal(signal.SIGALRM, deadline)
    args = sys.argv[1:]
    if args == ['archive']:
        signal.alarm(10800)
        archive()
    elif args == ['once']:
        signal.alarm(600)
        once(PROJECT, SCRIPTS.parent, Path(os.environ['AURIGA_DATA_ROOT']),
             str(uuid.UUID(os.environ['AURIGA_OPS_TENANT_ID'])), os.environ['AURIGA_IMAGE_OPERATOR'])
        print('tick_ok')
    elif len(args) == 2 and args[0] == 'loop':
        loop(int(args[1]), os.environ['AURIGA_DATA_ROOT'])
    else:
        check(len(args) == 1 and args[0] in ('start', 'status', 'stop'))
        scheduler(args[0])


if __name__ == '__main__':
    try:
        main()
    except TickFailure as exc:
        print('ops_isolated_failed_' + str(exc), file=sys.stderr)
        raise SystemExit(1)
    except Exception:
        print('ops_isolated_failed', file=sys.stderr)
        raise SystemExit(1)
