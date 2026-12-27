#!/bin/sh
# Status persistence on minimal hosts, without Docker or a real installation.
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/tools" "$work/scripts" "$work/data/config/collab-source"
export NAS_ROOT="$work" AURIGA_DATA_ROOT="$work/data" AURIGA_INSTALL_MODE=container
unset AURIGA_MESSAGE_NETWORK_OFFLINE NAS_INSTALLER_ACTIVE
script="$work/scripts/message-network-record-status.sh"
cp "$root/scripts/message-network-record-status.sh" "$root/scripts/installer-entry.sh" "$work/scripts/"
cat >"$work/scripts/lib.sh" <<'SH'
load_stack_env() { :; }
marker_path() { echo "$AURIGA_DATA_ROOT/.auriga-initialized"; }
require_root_or_capable_chown() { :; }
validate_storage_ancestors() { :; }
info() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }
SH
# Keep real dispatch and installer-entry logic. Stub only the fresh private
# mounts checked on entry so the fixture also runs as a non-root user.
cat >"$work/scripts/installer.sh" <<'SH'
set -eu
[ "$#" = 1 ]
printf '%s\n' "$1" >> "$NAS_ROOT/ops"
NAS_INSTALLER_ACTIVE=1
export NAS_INSTALLER_ACTIVE
unset AURIGA_MESSAGE_NETWORK_OFFLINE
exec sh "$NAS_ROOT/scripts/installer-entry.sh" "$1"
SH
cat >"$work/tools/stat" <<'SH'
#!/bin/sh
case "$*" in
  "-c %u:%g:%a $AURIGA_DATA_ROOT") echo 0:0:755 ;;
  "-c %u:%g:%a:%h $AURIGA_DATA_ROOT/config/platform.env") echo 10001:10001:600:1 ;;
  "-c %u:%g:%a:%h $AURIGA_DATA_ROOT/config/edge.env") echo 65532:65532:600:1 ;;
  *) exec /usr/bin/stat "$@" ;;
esac
SH
chmod +x "$work/tools/stat"
touch "$work/data/.auriga-initialized" "$work/data/config/edge.env" "$work/data/config/platform.env"
for tool in awk cat chmod date grep mkdir mktemp mv rm sed sh dirname; do
  ln -s "$(command -v "$tool")" "$work/tools/$tool"
done
dir="$work/data/config/message-network"
result="$dir/status.json"
record() { PATH="$work/tools" sh "$script" "$@" >/dev/null; }
show() { PATH="$work/tools" sh "$script" --show; }
show | grep -q '^message_network_status=unknown'
[ ! -e "$dir" ]
record 2
grep -Fxq 'msgnet-record-2' "$work/ops"
grep -Fxq 'msgnet-status' "$work/ops"
[ "$(stat -c '%a:%h' "$result")" = 600:1 ]
show | grep -q '^message_network_status=containers_ready reason=announcement_verification_pending announcement=pending evidenceAt='
python3 - "$result" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf8") as f:
    msg = json.load(f)
assert msg["status"] == "containers_ready" and msg["announcementVerification"] == "pending"
assert msg["evidenceAt"] == msg["updatedAt"] and msg["updatedAt"]
PY
native() { AURIGA_INSTALL_MODE=host sh "$script" "$@"; }
mkdir -p "$dir/installation"
for code in 2 0; do
  record "$code"
  mv "$work/data/config/collab-source" "$work/source"
  show | grep -q '^message_network_status=degraded reason=stale_ready_without_materials'
  echo '{}' >"$dir/installation/installation.json"
  show | grep -q '^message_network_status=degraded reason=stale_ready_without_materials'
  native --show | grep -q '^message_network_status=degraded reason=stale_ready_without_materials'
  record "$code"
  show | grep -Fxq 'message_network_status=pending_activation reason=v2_installation_awaiting_runtime'
  native --show | grep -Fxq 'message_network_status=pending_activation reason=v2_installation_awaiting_runtime'
  rm "$dir/installation/installation.json"
  mv "$work/source" "$work/data/config/collab-source"
done
# Public entry point skips an unactivated installation with code 0.
cp "$root/scripts/start-collab-network.sh" "$work/scripts/"
echo 'require_cmd() { [ "$1" = docker ]; }' >>"$work/scripts/lib.sh"
mv "$work/data/config/collab-source" "$work/source"
echo '{}' >"$dir/installation/installation.json"
rm "$result"
PATH="$work/tools" sh "$work/scripts/start-collab-network.sh" >/dev/null
show | grep -Fxq 'message_network_status=pending_activation reason=v2_installation_awaiting_runtime'
printf '%s\n' '{"enabledConfigured":true,"enabled":true}' >"$dir/intent.json"
AURIGA_INSTALL_MODE=host sh "$work/scripts/start-collab-network.sh" >/dev/null
native --show | grep -Fxq 'message_network_status=pending_activation reason=v2_installation_awaiting_runtime'
rm "$dir/installation/installation.json"
native 0 >/dev/null
native --show | grep -Fxq 'message_network_status=pending_activation reason=enabled_without_materials'
printf '%s\n' '{"materialsDir":"/example"}' >"$dir/intent.json"
native 0 >/dev/null
native --show | grep -Fxq 'message_network_status=pending_activation reason=materials_ready_awaiting_activation'
rm "$dir/intent.json"
touch "$work/data/config/collab-source.pending"
record 1
show | grep -Fxq 'message_network_status=pending_activation reason=collab_source_pending'
rm "$work/data/config/collab-source.pending"
mv "$work/source" "$work/data/config/collab-source"
record 0
show | grep -q '^message_network_status=message_ready reason=last_verified_evidence;'
sed -i 's/"evidenceAt": ".*"/"evidenceAt": ""/' "$result"
show | grep -q '^message_network_status=degraded reason=stale_status_missing_evidence'
record 1
show | grep -Fxq 'message_network_status=degraded reason=restore_failed'
AURIGA_MESSAGE_NETWORK_OFFLINE=1 record 1
show | grep -Fxq 'message_network_status=maintenance_offline reason=maintenance_requested'
record 3
show | grep -Fxq 'message_network_status=degraded reason=maintenance_stop_failed'
if record 99 2>/dev/null; then exit 1; fi
if record 2 extra 2>/dev/null; then exit 1; fi
printf '%s\n' '{"status":"message_ready"}' >"$result"
show | grep -q '^message_network_status=unknown'
printf '%s\n' '{"maintenanceOffline":true}' >"$dir/intent.json"
rm "$result"
mv "$work/data/config/collab-source" "$work/source"
show | grep -q '^message_network_status=unknown'
native --show | grep -q '^message_network_status=unknown'
mv "$work/source" "$work/data/config/collab-source"
if record 2 2>/dev/null; then exit 1; fi
show | grep -Fxq 'message_network_status=degraded reason=intent_unavailable'
printf '%s\n' '{"enabledConfigured":true,"enabled":true}' >"$dir/intent.json"
native 0 >/dev/null
native --show | grep -q '^message_network_status=message_ready'
if record 1 2>/dev/null; then exit 1; fi
show | grep -Fxq 'message_network_status=degraded reason=intent_unavailable'
native --show | grep -Fxq 'message_network_status=degraded reason=intent_unavailable'
python3 - "$result" <<'PY'
import json, sys
row = json.load(open(sys.argv[1], encoding="utf8"))
assert row["status"] == "degraded" and row["reason"] == "intent_unavailable"
assert not row.get("evidenceAt") and row["announcementVerification"] == "n/a"
PY
for intent in '{"maintenanceOffline":true}' '{"enabledConfigured":true,"enabled":false}'; do
  printf '%s\n' "$intent" >"$dir/intent.json"
  native 3 >/dev/null
  native --show | grep -Fxq 'message_network_status=degraded reason=maintenance_stop_failed'
  record 3
  show | grep -Fxq 'message_network_status=degraded reason=maintenance_stop_failed'
  native --show | grep -Fxq 'message_network_status=degraded reason=maintenance_stop_failed'
done
# Native mode with Python honors site intent, writes atomically and verifies
# the same evidence when reading a portable record.
export AURIGA_INSTALL_MODE=host
printf '%s\n' '{"maintenanceOffline":true}' >"$dir/intent.json"
sh "$script" 2 >/dev/null
sh "$script" --show | grep -q '^message_network_status=maintenance_offline reason=site_maintenance_offline'
printf '%s\n' '{"enabledConfigured":true,"enabled":false}' >"$dir/intent.json"
sh "$script" 2 >/dev/null
sh "$script" --show | grep -q '^message_network_status=disabled reason=explicitly_disabled'
printf '%s\n' '{' >"$dir/intent.json"
if sh "$script" 2 >/dev/null 2>&1; then exit 1; fi
sh "$script" --show | grep -Fxq 'message_network_status=degraded reason=intent_unavailable'
rm "$dir/intent.json"
record 2
sh "$script" --show | grep -q '^message_network_status=containers_ready .*announcement=pending'
ln "$result" "$work/prior"
if record 0 2>/dev/null; then exit 1; fi
rm "$result"
ln -s "$work/prior" "$result"
if record 0 2>/dev/null; then exit 1; fi
grep -q 'containers_ready' "$work/prior"
echo 'PASS message status: installer, minimal host, private file, evidence and intent'
