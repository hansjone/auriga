#!/bin/sh
# Persist message-network status for auriga status/doctor and deploy receipts.
# Usage: sh message-network-record-status.sh <exit-code-from-start-collab-network>
# Explicit site intent (disabled / maintenance) wins over exit code.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
_ec=${1:-1}
_dir="$AURIGA_DATA_ROOT/config/message-network"
mkdir -p "$_dir"
_status_file="$_dir/status.json"
_now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
_recovery="AURIGA_DATA_ROOT='$AURIGA_DATA_ROOT' sh '$NAS_ROOT/scripts/start-collab-network.sh'"
_status=degraded
_reason=restore_failed
_announcement=n/a
_evidence=

_intent="$_dir/intent.json"
_intent_decision=ok
if [ -f "$_intent" ] && command -v python3 >/dev/null 2>&1; then
  _intent_decision=$(python3 - "$_intent" <<'PY' || true
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    print("ok"); raise SystemExit
if d.get("maintenanceOffline"):
    print("maint"); raise SystemExit
if d.get("enabledConfigured") and not d.get("enabled"):
    print("disabled"); raise SystemExit
print("ok")
PY
)
fi

if [ "$_ec" = 3 ]; then
  _intent_decision=stop_failed
fi

case "$_intent_decision" in
  stop_failed)
    _status=degraded
    _reason=maintenance_stop_failed
    ;;
  maint)
    _status=maintenance_offline
    _reason=site_maintenance_offline
    _recovery='清除 site.json server.install.messageNetwork.maintenanceOffline 后重新 deploy/start'
    ;;
  disabled)
    _status=disabled
    _reason=explicitly_disabled
    _recovery=
    ;;
  *)
    if [ ! -e "$AURIGA_DATA_ROOT/config/collab-source" ] && [ ! -e "$AURIGA_DATA_ROOT/config/collab-source.pending" ]; then
      _enabled=0
      if [ -f "$_intent" ] && command -v python3 >/dev/null 2>&1; then
        _enabled=$(python3 - "$_intent" <<'PY' || true
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    print(0); raise SystemExit
print(1 if d.get("enabledConfigured") and d.get("enabled") else 0)
PY
)
      fi
      if [ "$_enabled" = 1 ]; then
        _status=pending_activation
        _reason=enabled_without_materials
      else
        _status=disabled
        _reason=not_configured
        _recovery=
      fi
    elif [ "$_ec" = 0 ]; then
      _status=message_ready
      _reason=announcement_verified
      _announcement=passed
      _recovery=
      _evidence=$_now
    elif [ "$_ec" = 2 ]; then
      _status=containers_ready
      _reason=announcement_verification_pending
      _announcement=pending
      _evidence=$_now
    elif [ "${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}" = 1 ]; then
      _status=maintenance_offline
      _reason=maintenance_requested
    else
      _status=degraded
      _reason=restore_failed
      _evidence=$_now
    fi
    ;;
esac

if command -v python3 >/dev/null 2>&1; then
  python3 - "$_status_file" "$_status" "$_reason" "$_recovery" "$_announcement" "$_now" "$_evidence" <<'PY'
import json, sys
path, status, reason, recovery, announcement, updated, evidence = sys.argv[1:8]
doc = {
    "status": status,
    "reason": reason,
    "updatedAt": updated,
}
if recovery:
    doc["recovery"] = recovery
if announcement:
    doc["announcementVerification"] = announcement
if evidence:
    doc["evidenceAt"] = evidence
open(path, "w", encoding="utf-8").write(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
PY
else
  printf '{\n  "status": "%s",\n  "reason": "%s",\n  "updatedAt": "%s"\n}\n' "$_status" "$_reason" "$_now" >"$_status_file"
fi
chmod 0600 "$_status_file" 2>/dev/null || true
printf 'message_network_status=%s reason=%s\n' "$_status" "$_reason"
