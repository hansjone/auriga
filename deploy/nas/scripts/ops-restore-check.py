#!/usr/bin/env python3
"""Check a trusted Auriga ops tar locally. Never connect to an existing database."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import tarfile


class CheckError(Exception):
    pass


def check_bundle(stream, expected, allow_missing_bifrost=False):
    if not re.fullmatch(r'[0-9a-fA-F]{64}', expected):
        raise CheckError('invalid_sha256')
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b''):
        digest.update(block)
    if digest.hexdigest() != expected.lower():
        raise CheckError('sha256_mismatch')
    stream.seek(0)
    names = []
    with tarfile.open(fileobj=stream, mode='r:') as archive:
        for entry in archive:
            if (entry.type != tarfile.REGTYPE or entry.sparse is not None
                    or entry.name not in {'auriga.dump', 'bifrost.dump', 'roles.sql'}
                    or entry.name in names or entry.size < 5):
                raise CheckError('unexpected_member')
            names.append(entry.name)
            with archive.extractfile(entry) as data:
                if entry.name == 'roles.sql':
                    if entry.size > 4 * 1024 * 1024:
                        raise CheckError('invalid_role_dump')
                    roles = data.read()
                    if not re.search(rb'^CREATE ROLE ', roles, re.M) or re.search(
                            rb'\bPASSWORD\b', roles, re.I):
                        raise CheckError('invalid_role_dump')
                elif data.read(5) != b'PGDMP':
                    raise CheckError('invalid_pg_dump')
    if 'roles.sql' not in names or 'auriga.dump' not in names:
        raise CheckError('incomplete_archive')
    if 'bifrost.dump' not in names and not allow_missing_bifrost:
        raise CheckError('missing_bifrost')
    stream.seek(0)
    return ['auriga'] + (['bifrost'] if 'bifrost.dump' in names else [])


# Run only in the temporary container. Never extract archive paths to disk.
# The second digest check binds the exact bytes consumed inside the container.
SCRIPT = r"""
set -euo pipefail
umask 077
export PGHOST=/tmp PGUSER="$2" PGDATABASE=postgres
unset PGPORT PGPASSWORD PGSERVICE PGSERVICEFILE PGPASSFILE
export PGDATA=/var/lib/postgresql/data/check
cd /tmp
echo stage:receive
cat > /tmp/input.tar
printf '%s  /tmp/input.tar\n' "$1" | sha256sum --status -c -
echo stage:init
initdb -D "$PGDATA" -U "$PGUSER" --encoding=UTF8 --locale=C \
    --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$PGDATA" -l /tmp/postgres.log -o "-k /tmp -c listen_addresses= -c shared_buffers=32MB" -w start >/dev/null
psql_check() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
test "$(psql_check -c "SELECT current_setting('server_version_num')::int / 10000")" = 17
echo stage:roles
tar -xOf /tmp/input.tar -- roles.sql | psql_check >/dev/null
psql_check -c "SELECT 'roles|' || count(*) FROM pg_roles WHERE rolname !~ '^pg_' AND rolname <> current_user"
for db in "$3" "$4"; do
    test -n "$db" || continue
    echo "stage:$db"
    # Let the custom archive recreate the original database, including its owner and ACL.
    tar -xOf /tmp/input.tar -- "$db.dump" | pg_restore --exit-on-error --create --dbname=postgres >/dev/null
    psql_check -d "$db" <<'SQL'
SET search_path = pg_catalog;
DO $database$
DECLARE db pg_database%ROWTYPE;
BEGIN
  SELECT * INTO STRICT db FROM pg_database WHERE datname=current_database();
  IF db.datname='auriga' THEN
    IF pg_get_userbyid(db.datdba)<>'auriga_bootstrap' THEN
      RAISE EXCEPTION 'wrong_primary_owner';
    END IF;
  ELSIF db.datname='bifrost' THEN
    IF pg_get_userbyid(db.datdba)<>'auriga_bifrost_owner'
       OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('auriga_bifrost','auriga_bifrost_owner')
           AND rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole))<>2
       OR EXISTS (SELECT FROM aclexplode(coalesce(db.datacl,acldefault('d',db.datdba))) WHERE grantee=0)
       OR NOT has_database_privilege('auriga_bifrost',db.oid,'CONNECT')
       OR has_database_privilege('auriga_bifrost',db.oid,'CREATE,TEMPORARY')
       OR NOT has_database_privilege('auriga_bifrost_owner',db.oid,'CONNECT')
       OR (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='ai')
          IS DISTINCT FROM 'auriga_bifrost_owner' THEN
      RAISE EXCEPTION 'invalid_relay_ownership_or_grants';
    END IF;
  ELSE
    RAISE EXCEPTION 'unexpected_database';
  END IF;
END $database$;
SELECT 'tables|' || count(*) || '|' || count(DISTINCT tableowner) ||
       '|' || count(*) FILTER (WHERE tableowner = current_user)
FROM pg_tables WHERE schemaname !~ '^pg_' AND schemaname <> 'information_schema';
CREATE TEMP TABLE restore_counts (object_name text, rows_found bigint);
DO $check$
DECLARE obj text; n bigint;
BEGIN
  FOREACH obj IN ARRAY ARRAY['org.tenant','iam.account','workspace.cloud_dsh_grant',
      'collab.message','resource.catalog_distribution','ai.relay_pool','ai.budget_request',
      'ai.schema_migration'] LOOP
    IF to_regclass(obj) IS NOT NULL THEN
      EXECUTE format('SELECT count(*) FROM %s', obj) INTO n;
      INSERT INTO pg_temp.restore_counts VALUES (obj,n);
    END IF;
  END LOOP;
  FOR obj IN SELECT format('%I.%I', schemaname, tablename) FROM pg_tables
             WHERE tablename IN ('flyway_schema_history','auriga_common_schema_history')
               AND schemaname IN
             ('org','iam','workspace','collab','resource','ops','audit') LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE success IS NOT TRUE',obj) INTO n;
    IF n <> 0 THEN RAISE EXCEPTION 'failed_migration'; END IF;
    EXECUTE format('SELECT count(*) FROM %s',obj) INTO n;
    INSERT INTO pg_temp.restore_counts VALUES (obj,n);
  END LOOP;
END $check$;
SELECT 'rows|' || object_name || '|' || rows_found FROM pg_temp.restore_counts ORDER BY object_name;
SQL
done
pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null
echo stage:complete
"""


def parse_result(result, databases):
    stage = 'container'
    summary = {}
    seen = []
    for line in result.stdout.decode('ascii').splitlines():
        if line in ('stage:receive', 'stage:init', 'stage:roles', 'stage:auriga',
                    'stage:bifrost', 'stage:complete'):
            stage = line[6:]
            seen.append(stage)
        elif stage == 'roles' and re.fullmatch(r'roles\|[1-9]\d*', line):
            summary['roles'] = int(line.split('|')[1])
        elif stage in databases and re.fullmatch(r'tables\|[1-9]\d*\|[1-9]\d*\|0', line):
            _, tables, owners, _ = line.split('|')
            summary[stage] = {'tables': int(tables), 'owners': int(owners), 'rows': {}}
        elif (stage in databases and stage in summary
              and re.fullmatch(r'rows\|[a-z_]+\.[a-z_]+\|\d+', line)):
            _, name, count = line.split('|')
            summary[stage]['rows'][name] = int(count)
        else:
            raise CheckError('unexpected_result_' + stage)
    if result.returncode or seen != ['receive', 'init', 'roles', *databases, 'complete']:
        raise CheckError('restore_failed_' + stage)
    if 'roles' not in summary or not all(db in summary for db in databases):
        raise CheckError('incomplete_restore')
    if 'org.tenant' not in summary['auriga']['rows'] or (
            'bifrost' in databases and 'ai.schema_migration' not in summary['bifrost']['rows']):
        raise CheckError('missing_application_schema')
    return summary


def restore(stream, expected, databases, image, memory_mib):
    if sys.platform != 'linux' or not re.fullmatch(r'(?:[a-zA-Z0-9._:/-]+@)?sha256:[a-f0-9]{64}', image) or image.startswith('-'):
        raise CheckError('require_linux_and_pinned_local_image')
    if not 512 <= memory_mib <= 32768:
        raise CheckError('invalid_memory_limit')
    # Ignore Docker context, remote endpoints and inherited database connection parameters.
    docker = ['docker', '--host', 'unix:///var/run/docker.sock']
    env = {'PATH': os.environ['PATH'], 'LC_ALL': 'C', 'HOME': os.environ.get('HOME', '/')}
    info = subprocess.run(docker + ['image', 'inspect', '--format', '{{json .Config.Volumes}}', image],
                          env=env, capture_output=True, timeout=30)
    if info.returncode or json.loads(info.stdout) != {'/var/lib/postgresql/data': {}}:
        raise CheckError('require_cached_postgres17_image')
    run = docker + [
        'run', '--pull=never', '--rm', '-i', '--network=none', '--read-only', '--log-driver=none',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128',
        '--memory', f'{memory_mib}m', '--memory-swap', f'{memory_mib}m', '--user', 'postgres',
        '--tmpfs', f'/tmp:rw,noexec,nosuid,nodev,mode=1777,size={memory_mib}m',
        '--tmpfs', f'/var/lib/postgresql/data:rw,noexec,nosuid,nodev,mode=1777,size={memory_mib}m',
        '--entrypoint', '/usr/bin/timeout', image,
        '--kill-after=30s', '1800s', '/bin/bash', '-c', SCRIPT, 'ops-restore',
        expected.lower(), 'check_' + secrets.token_hex(12), 'auriga',
        'bifrost' if 'bifrost' in databases else '',
    ]
    result = subprocess.run(run, env=env, stdin=stream, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=1920)
    return parse_result(result, databases)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--sha256', required=True, help='Digest from the authenticated backup page')
    parser.add_argument('--allow-missing-bifrost', action='store_true',
                        help='Only for a verified legacy installation without the model database')
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--image', help='Trusted local PostgreSQL 17 Debian image pinned by digest')
    group.add_argument('--archive-only', action='store_true', help='Verify file only, skip restoring')
    parser.add_argument('--memory-mib', type=int, default=2048)
    args = parser.parse_args()
    try:
        if args.archive.is_symlink() or not args.archive.is_file():
            raise CheckError('not_regular_file')
        # Docker inherits the descriptor, not Python's buffered view of its position.
        # After inspecting a small tar a buffered seek(0) can leave the fd at EOF.
        with args.archive.open('rb', buffering=0) as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise CheckError('not_regular_file')
            dbs = check_bundle(stream, args.sha256, args.allow_missing_bifrost)
            report = {'archiveVerified': True, 'databases': dbs, 'sha256': args.sha256.lower(),
                      'restored': False}
            if not args.archive_only:
                result = restore(stream, args.sha256, dbs, args.image, args.memory_mib)
                report.update(restored=True, result=result)
        print(json.dumps(report, separators=(',', ':')))
        return 0
    except CheckError as exc:
        print(str(exc), file=sys.stderr)
    except (OSError, ValueError, OverflowError, tarfile.TarError, subprocess.SubprocessError):
        # A role dump, PostgreSQL diagnostic or Docker response can contain private values.
        print('archive_or_runtime_error', file=sys.stderr)
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
