#!/usr/bin/env python3
"""One bounded host-side tick. No credentials or subprocess stderr are logged.

Run once a minute through the installation's scheduler. The API never receives
the worker config or Docker socket. fcntl.lockf interoperates with Java FileLock.
"""
import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import selectors
import signal
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time
import uuid


def now():
    return datetime.now(timezone.utc)


def stamp(value=None):
    return (value or now()).isoformat().replace('+00:00', 'Z')


def uuid7():
    return str(uuid.UUID(int=(int(now().timestamp() * 1000) << 80) | (7 << 76) | (secrets.randbits(12) << 64) | (2 << 62) | secrets.randbits(62)))


def permissions(descriptor, settings, mode=None):
    if 'ownerUid' in settings:
        os.fchown(descriptor, settings['ownerUid'], settings['ownerGid'])
    if mode is not None:
        os.fchmod(descriptor, mode)


@contextmanager
def directory(path, settings):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        permissions(descriptor, settings)
        yield Path('/proc/self/fd/' + str(descriptor))
    finally:
        os.close(descriptor)


def safe_directory(path):
    path = Path(path).absolute()
    if any(p.is_symlink() for p in [path, *path.parents]):
        raise ValueError('Symlink control directory')
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


@contextmanager
def locked(root, name, settings=None):
    import fcntl
    descriptor = os.open(root / name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'r+b') as lock:
        fcntl.lockf(lock, fcntl.LOCK_EX | (fcntl.LOCK_NB if name == 'worker.lock' else 0))
        permissions(lock.fileno(), settings or {})
        yield


def read(root):
    path = root / 'state.json'
    if path.is_symlink():
        raise ValueError('Symlink state')
    return json.loads(path.read_text()) if path.exists() else {}


def write(root, state, settings):
    fd, temporary = tempfile.mkstemp(prefix='.state-', dir=root)
    try:
        with os.fdopen(fd, 'w') as output:
            permissions(output.fileno(), settings, 0o600)
            json.dump(state, output, separators=(',', ':'))
            output.flush()
            os.fsync(output.fileno())
            if os.stat(temporary, follow_symlinks=False).st_ino != os.fstat(output.fileno()).st_ino:
                raise OSError('State replaced')
        os.replace(temporary, root / 'state.json')
        directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def inventory(settings):
    if 'channel' in settings:
        return settings['channel'].inventory()
    compose = settings['compose']
    identifiers = subprocess.run(compose + ['ps', '--all', '-q'], capture_output=True, text=True, check=True, timeout=30).stdout.split()
    items = []
    if identifiers:
        containers = json.loads(subprocess.run(['docker', 'inspect', *identifiers], capture_output=True, text=True, check=True, timeout=30).stdout)
        for container in containers:
            # Never serialize Env, mounts, or the rest of inspect (may contain secrets).
            item = {'name': container['Name'].lstrip('/'), 'image': container['Config']['Image'], 'imageId': container['Image'], 'state': container['State']['Status'], 'version': (container['Config'].get('Labels') or {}).get('org.opencontainers.image.version', '')}
            health = (container['State'].get('Health') or {}).get('Status')
            if health in ('healthy', 'unhealthy', 'starting'):
                item['health'] = health
                item['healthRef'] = hashlib.sha256(item['name'].encode('utf-8')).hexdigest()[:24]
            items.append(item)
    return {'reportedAt': stamp(), 'items': items}


def record_inventory(root, state, observed):
    # Match the space check in backup(), never follow a substituted archive directory.
    snapshot = dict(observed)
    try:
        with directory(root / 'backups', {}) as folder:
            free = free_bytes(folder)
    except FileNotFoundError:
        try:
            free = free_bytes(root)
        except OSError:
            free = None
    except OSError:
        free = None
    if free is not None:
        snapshot.update(freeMiB=free // 1048576, minFreeMiB=state.get('plan', {}).get('minFreeMiB', 1024))
    state['inventory'] = snapshot


def stop(process):
    # TERM reaches the shell's rollback trap and its children before any hard kill.
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=150)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait(timeout=30)
    except ProcessLookupError:
        pass


def cancel_dump(settings, identifier):
    if 'channel' in settings:
        return settings['channel'].cancel(identifier)
    application = 'auriga_ops_' + uuid.UUID(identifier).hex
    sql = "SELECT COALESCE(bool_and(pg_terminate_backend(pid,5000)),true) FROM pg_stat_activity WHERE application_name='" + application + "' AND pid<>pg_backend_pid()"
    try:
        result = subprocess.run(settings['compose'] + ['exec', '-T', 'postgres', 'psql', '--no-password', '-U', settings['databaseUser'], '-d', 'postgres', '-Atc', sql], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        return result.returncode == 0 and result.stdout.strip() == 't'
    except (OSError, subprocess.SubprocessError):
        return False


def database_exists(settings, name):
    # Only bifrost is optional for installations initialized before it was added.
    if name != 'bifrost':
        return True
    if 'channel' in settings:
        return settings['channel'].exists()
    result = subprocess.run(settings['compose'] + ['exec', '-T', 'postgres', 'psql', '--no-password', '-U', settings['databaseUser'], '-d', 'postgres', '-Atc', "SELECT 1 FROM pg_database WHERE datname='bifrost'"], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise OSError('pg_database_probe_failed')
    return result.stdout.strip() == '1'


def free_bytes(folder):
    return shutil.disk_usage(folder).free


def dump_component(settings, identifier, arguments, output, folder):
    if 'channel' in settings:
        return settings['channel'].dump(
            identifier, arguments, output,
            lambda: free_bytes(folder) >= settings.get('minFreeMiB', 1024) * 1048576)
    command = settings['compose'] + ['exec', '-T', '-e', 'PGAPPNAME=auriga_ops_' + uuid.UUID(identifier).hex, 'postgres'] + arguments
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    deadline = time.monotonic() + 3300
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            while True:
                if time.monotonic() >= deadline:
                    raise TimeoutError('dump timeout')
                if free_bytes(folder) < settings.get('minFreeMiB', 1024) * 1048576:
                    raise OSError('backup_storage_low')
                if not selector.select(timeout=1):
                    continue
                chunk = os.read(process.stdout.fileno(), 65536)
                if not chunk:
                    break
                output.write(chunk)
        if process.wait(timeout=30) != 0:
            raise OSError('pg_dump_failed')
    except BaseException as error:
        try:
            stop(process)
        except (OSError, subprocess.SubprocessError):
            pass
        if not cancel_dump(settings, identifier):
            raise OSError('pg_cancel_failed') from error
        raise
    finally:
        process.stdout.close()


def backup(root, settings, identifier):
    identifier = str(uuid.UUID(identifier))
    folder_path = root / 'backups'
    folder_path.mkdir(mode=0o700, exist_ok=True)
    with directory(folder_path, settings) as folder:
        if free_bytes(folder) < settings.get('minFreeMiB', 1024) * 1048576:
            return {'status': 'failed', 'reason': 'backup_storage_low'}
        temporary = folder / (identifier + '.tar.part')
        final = folder / (identifier + '.tar')
        if temporary.exists() or temporary.is_symlink() or final.exists() or final.is_symlink():
            return {'status': 'failed', 'reason': 'archive_already_exists'}
        try:
            databases = settings.get('databases', [settings.get('database', 'auriga'), 'bifrost'])
            if not databases or len(set(databases)) != len(databases) or not all(re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}', name) for name in databases):
                raise ValueError('Invalid databases')
            skipped = [name for name in databases if not database_exists(settings, name)]
            databases = [name for name in databases if name not in skipped]
            if not databases:
                return {'status': 'failed', 'reason': 'pg_database_missing'}
            with tempfile.TemporaryDirectory(prefix='.' + identifier + '-', dir=folder) as work:
                with directory(work, {}) as working:
                    with temporary.open('xb') as output:
                        permissions(output.fileno(), settings, 0o600)
                        with tarfile.open(fileobj=output, mode='w|') as archive:
                            components = [(name + '.dump', ['pg_dump', '--format=custom', '--no-password', '--username', settings['databaseUser'], '--dbname', name]) for name in databases]
                            components.append(('roles.sql', ['pg_dumpall', '--roles-only', '--no-role-passwords', '--no-password', '--username', settings['databaseUser']]))
                            for name, arguments in components:
                                component = working / name
                                with component.open('xb+') as data:
                                    dump_component(settings, identifier, arguments, data, folder)
                                    data.flush()
                                    data.seek(0)
                                    if name.endswith('.dump') and data.read(5) != b'PGDMP':
                                        raise OSError('pg_dump_failed')
                                    # Tar serialization reads only this bounded component from disk.
                                    data.seek(0)
                                    metadata = tarfile.TarInfo(name)
                                    metadata.size = os.fstat(data.fileno()).st_size
                                    if free_bytes(folder) - metadata.size < settings.get('minFreeMiB', 1024) * 1048576:
                                        raise OSError('backup_storage_low')
                                    metadata.mode = 0o600
                                    archive.addfile(metadata, data)
                                component.unlink()
                        output.flush()
                        os.fsync(output.fileno())
                        stat = os.fstat(output.fileno())
                        if temporary.lstat().st_ino != stat.st_ino:
                            raise OSError('archive_replaced')
            digest = hashlib.sha256()
            descriptor = os.open(temporary, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(descriptor, 'rb') as archive:
                for chunk in iter(lambda: archive.read(1048576), b''):
                    digest.update(chunk)
            os.replace(temporary, final)
            descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            return {'status': 'succeeded', 'sizeBytes': stat.st_size, 'sha256': digest.hexdigest(), 'format': 'tar', 'databases': databases, 'includesRoles': True, 'skippedDatabases': skipped}
        except (OSError, TimeoutError, subprocess.SubprocessError) as error:
            reason = str(error) if str(error) in ('backup_storage_low', 'pg_cancel_failed', 'pg_database_probe_failed') else ('pg_dump_timeout' if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) else 'pg_dump_failed')
            return {'status': 'failed', 'reason': reason, 'cancelPending': reason == 'pg_cancel_failed'}
        finally:
            if temporary.exists() or temporary.is_symlink():
                temporary.unlink()


def retain(root, state):
    plan = state.get('plan', {})
    count, days = plan.get('retentionCount', 7), plan.get('retentionDays', 30)
    minimum = plan.get('minimumSuccesses', 1)
    if not 1 <= count <= 365 or not 1 <= days <= 3650:
        raise ValueError('Invalid retention')
    if not 1 <= minimum <= count or days * 24 < plan.get('intervalHours', 24):
        state.setdefault('alerts', []).append('backup_policy_invalid')
        return  # A legacy invalid plan must not delete data before the operator corrects it.
    terminal = [item for item in state.get('backups', []) if item['status'] not in ('queued', 'running') and not item.get('cancelPending')]
    terminal.sort(key=lambda item: datetime.fromisoformat(item['createdAt'].replace('Z', '+00:00')), reverse=True)
    protected = {item['id'] for item in [entry for entry in terminal if entry['status'] == 'succeeded' and not entry.get('deleteRequestedAt')][:minimum]}
    successes, failures = 0, 0
    for item in terminal:
        if item['status'] == 'succeeded':
            successes += 1
            over_count = successes > count
        else:
            failures += 1
            over_count = failures > 100
        identifier = str(uuid.UUID(item['id']))
        try:
            path = root / 'backups'
            if path.exists() or path.is_symlink():
                with directory(path, {}) as folder:
                    for suffix in ['.tar.part', '.dump.part']:
                        (folder / (identifier + suffix)).unlink(missing_ok=True)
                    for leftover in folder.iterdir():
                        if re.fullmatch(r'\.' + re.escape(identifier) + r'-[A-Za-z0-9_-]+', leftover.name):
                            if leftover.is_symlink():
                                leftover.unlink()
                            else:
                                shutil.rmtree(leftover)
        except OSError:
            state.setdefault('alerts', []).append('backup_retention_blocked')
            continue
        expired = datetime.fromisoformat(item['createdAt'].replace('Z', '+00:00')) < now() - timedelta(days=days)
        if item['id'] in protected or not (item.get('deleteRequestedAt') or over_count or expired):
            continue
        try:
            path = root / 'backups'
            if path.exists() or path.is_symlink():
                with directory(path, {}) as folder:
                    for suffix in ['.tar', '.dump', '.tar.part', '.dump.part']:
                        (folder / (identifier + suffix)).unlink(missing_ok=True)
            state['backups'].remove(item)
            state['tickets'] = [ticket for ticket in state.get('tickets', []) if ticket['backupId'] != identifier]
        except OSError:
            state.setdefault('alerts', []).append('backup_retention_blocked')


def schedule(state):
    plan = state.get('plan', {})
    backups = state.setdefault('backups', [])
    if len(backups) >= 1000:
        state.setdefault('alerts', []).append('backup_history_full')
        return
    if not plan.get('enabled') or any(item['status'] in ('queued', 'running') or item.get('cancelPending') for item in backups):
        return
    interval = plan.get('intervalHours', 24)
    if not isinstance(interval, int) or not 1 <= interval <= 720:
        return
    if datetime.fromisoformat(plan.get('nextAt', stamp()).replace('Z', '+00:00')) <= now():
        backups.append({'id': uuid7(), 'actor': 'scheduler', 'status': 'queued', 'createdAt': stamp()})
        plan['nextAt'] = stamp(now() + timedelta(hours=interval))


def tick(root, settings):
    root = safe_directory(root)
    with directory(root, settings) as anchored:
        tick_anchored(anchored, settings)


def tick_anchored(root, settings):
    with locked(root, 'worker.lock'):
        # An interrupted prior tick must remain an explicit failure, never a replay.
        observed = inventory(settings)
        with locked(root, 'state.lock', settings):
            before = read(root)
            tenant = str(uuid.UUID(settings['tenantId']))
            if before.get('tenantId', tenant) != tenant:
                raise ValueError('Operations installation tenant mismatch')
            interrupted = [item['id'] for item in before.get('backups', []) if item['status'] == 'running' or item.get('cancelPending')]
        # Docker/PG can be stalled: do not hold the API's state lock during cancellation.
        cancelled = {identifier: cancel_dump(settings, identifier) for identifier in interrupted}
        with locked(root, 'state.lock', settings):
            state = read(root)
            if state.get('tenantId', tenant) != tenant:
                raise ValueError('Operations installation tenant mismatch')
            state['tenantId'] = tenant
            state['alerts'] = []
            for item in state.get('backups', []):
                if item['id'] in cancelled:
                    if cancelled[item['id']]:
                        item.pop('cancelPending', None)
                        item.update(status='failed', reason='worker_interrupted', finishedAt=stamp())
                    else:
                        item.update(status='failed', reason='pg_cancel_failed', cancelPending=True, finishedAt=stamp())
                        state['alerts'].append('backup_cancel_failed')
            record_inventory(root, state, observed)
            retain(root, state)
            schedule(state)
            work = None
            if not any(item.get('cancelPending') for item in state.get('backups', [])):
                for item in state.get('backups', []):
                    if item['status'] == 'queued':
                        item.update(status='running', startedAt=stamp())
                        work = dict(item)
                        break
            write(root, state, settings)
        if work is not None:
            receipt = backup(root, {**settings, 'minFreeMiB': state.get('plan', {}).get('minFreeMiB', 1024)}, work['id'])
            with locked(root, 'state.lock'):
                state = read(root)
                for entry in state['backups']:
                    if entry['id'] == work['id']:
                        entry.update(receipt, finishedAt=stamp())
                if receipt.get('reason') == 'backup_storage_low':
                    state.setdefault('alerts', []).append('backup_storage_low')
                if receipt.get('cancelPending'):
                    state.setdefault('alerts', []).append('backup_cancel_failed')
                retain(root, state)
                # Long backups may outlive the previous inventory report.
                try:
                    record_inventory(root, state, inventory(settings))
                except (OSError, subprocess.SubprocessError, ValueError):
                    pass  # Preserve last known report time; API rejects stale workers.
                write(root, state, settings)


def handoff_lock(path, settings):
    """Explicit migration by the former host operator. Never unlink a live lock."""
    import fcntl
    if (os.geteuid() != 0 or settings.get('ownerUid') != 10001 or settings.get('ownerGid') != 10001
            or not path.is_dir() or safe_directory(path) != path.absolute()):
        raise ValueError('invalid_handoff')
    with directory(path, {}) as root:
        if (root.stat().st_uid, root.stat().st_gid) != (10001, 10001):
            raise ValueError('unexpected_directory_owner')
        for item in ('state.lock', 'state.json'):
            info = (root / item).lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != 10001:
                raise ValueError('invalid_state_ownership')
        flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(root / 'worker.lock', flags), 'r+b') as lock:
            try:
                fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ValueError('old_worker_active') from None
            with locked(root, 'state.lock'):
                state = read(root)
                if state.get('tenantId') != settings['tenantId'] or any(
                        job['status'] in ('running', 'queued') or job.get('cancelPending')
                        for job in state.get('backups', [])):
                    raise ValueError('handoff_not_idle')
                info = os.fstat(lock.fileno())
                if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                        or info.st_uid not in (0, 10001) or info.st_size or info.st_nlink != 1
                        or not os.path.samestat(info, (root / 'worker.lock').lstat())):
                    raise ValueError('invalid_worker_lock')
                os.fchown(lock.fileno(), 10001, 10001)
                os.fsync(lock.fileno())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    parser.add_argument('--directory', required=True)
    parser.add_argument('--handoff-lock', action='store_true',
                        help='Old host operator only: transfer the idle worker lock to UID 10001')
    args = parser.parse_args()
    config = Path(args.config)
    if config.is_symlink() or config.stat().st_mode & 0o022:
        raise ValueError('Worker config must not be group/world writable')
    settings = json.loads(config.read_text())
    settings['tenantId'] = str(uuid.UUID(settings['tenantId']))
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}', settings['databaseUser']):
        raise ValueError('Invalid database identifiers')
    if args.handoff_lock:
        handoff_lock(Path(args.directory), settings)
    else:
        tick(Path(args.directory), settings)


if __name__ == '__main__':
    try:
        main()
    except BlockingIOError:
        pass  # An earlier scheduled tick still owns worker.lock; do not queue another process.
    except Exception:
        # Even command failures and config exceptions can contain credentials.
        print('ops_runtime_tick_failed', file=__import__('sys').stderr)
        raise SystemExit(1)
