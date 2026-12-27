#!/bin/sh
# Persist message-network status for auriga status/doctor and deploy receipts.
# Usage: sh message-network-record-status.sh <exit-code-from-start-collab-network>|--show
# Intent invalidates old readiness, but cannot turn a failed stop into success.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
umask 077
[ "$#" = 1 ] || die 'message network status requires one operation'
_ec=$1
case "$_ec" in
  --show) _operation=msgnet-status ;;
  1) if [ "${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}" = 1 ]; then
       _operation=msgnet-record-offline
     else
       _operation=msgnet-record-1
     fi ;;
  0|2|3) _operation=msgnet-record-$_ec ;;
  *) die 'invalid message network status operation' ;;
esac
# The container installer owns config/message-network. Do not widen access to
# its private installation, expose the Docker socket or depend on host Python.
if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
  exec sh "$NAS_ROOT/scripts/installer.sh" "$_operation"
fi
_dir="$AURIGA_DATA_ROOT/config/message-network"
_status_file="$_dir/status.json"
_intent="$_dir/intent.json"
for _path in "$AURIGA_DATA_ROOT/config" "$_dir" "$_status_file" "$_intent"; do
  [ ! -L "$_path" ] || die 'invalid message network status path'
done
for _path in "$_status_file" "$_intent"; do
  if [ -e "$_path" ]; then
    [ -f "$_path" ] && [ "$(stat -c '%h' "$_path")" = 1 ] || die 'invalid message network file'
  fi
done

# On minimal images only accept the single canonical record this script emits.
# Do not guess the meaning of other JSON or an explicit site intent.
portable_record() {
  printf '{\n  "status": "%s",\n  "reason": "%s",\n  "updatedAt": "%s",\n  "announcementVerification": "%s",\n  "evidenceAt": "%s"\n}\n' \
    "$_status" "$_reason" "$_now" "$_announcement" "$_evidence"
}
portable_summary() {
  _row=$(awk -F'"' 'NR>=2 && NR<=6 { print $4 }' "$_status_file")
  # Only exact combinations of non-sensitive fields are printable.
  _status=$(printf '%s\n' "$_row" | sed -n '1p')
  _reason=$(printf '%s\n' "$_row" | sed -n '2p')
  _now=$(printf '%s\n' "$_row" | sed -n '3p')
  _announcement=$(printf '%s\n' "$_row" | sed -n '4p')
  _evidence=$(printf '%s\n' "$_row" | sed -n '5p')
  if [ "$(portable_record)" != "$(cat "$_status_file")" ] ||
     ! printf '%s\n' "$_now" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'; then
    info 'message_network_status=unknown (unsupported record)'
    return
  fi
  case "$_status:$_reason:$_announcement" in
    degraded:maintenance_stop_failed:n/a|degraded:intent_unavailable:n/a)
      info "message_network_status=degraded reason=$_reason"
      return ;;
  esac
  if [ -e "$_intent" ]; then info 'message_network_status=unknown (intent check requires python3)'; return; fi
  case "$_status:$_reason:$_announcement" in
    message_ready:announcement_verified:passed|containers_ready:announcement_verification_pending:pending)
      if [ "$_evidence" != "$_now" ]; then
        info 'message_network_status=degraded reason=stale_status_missing_evidence'
      elif [ ! -d "$AURIGA_DATA_ROOT/config/collab-source" ]; then
        info 'message_network_status=degraded reason=stale_ready_without_materials'
      else
        if [ "$_status" = message_ready ]; then _reason='last_verified_evidence; confirm with start-collab-network.sh for live READY'; fi
        info "message_network_status=$_status reason=$_reason announcement=$_announcement evidenceAt=$_evidence"
      fi ;;
    disabled:not_configured:n/a|maintenance_offline:maintenance_requested:n/a|degraded:restore_failed:n/a)
      info "message_network_status=$_status reason=$_reason" ;;
    pending_activation:collab_source_pending:n/a|pending_activation:v2_installation_awaiting_runtime:n/a)
      info "message_network_status=$_status reason=$_reason" ;;
    *) info 'message_network_status=unknown (unsupported status)' ;;
  esac
}

show_status() {
  if [ -f "$_status_file" ] && command -v python3 >/dev/null 2>&1; then
    python3 - "$_status_file" "$_intent" "$AURIGA_DATA_ROOT" <<'PY'
import json, os, sys
status_path, intent_path, data = sys.argv[1:4]
try:
    d = json.load(open(status_path, encoding="utf-8"))
    if not isinstance(d, dict):
        raise ValueError
except Exception:
    print("message_network_status=unavailable (unreadable status)")
    raise SystemExit(0)
if d.get("status") == "degraded" and d.get("reason") in ("maintenance_stop_failed", "intent_unavailable"):
    print("message_network_status=degraded reason=" + d["reason"])
    raise SystemExit(0)
intent = {}
if os.path.isfile(intent_path):
    try:
        intent = json.load(open(intent_path, encoding="utf-8"))
        if not isinstance(intent, dict):
            raise ValueError
    except Exception:
        print("message_network_status=unknown (unreadable intent)")
        raise SystemExit(0)
status = d.get("status", "unknown")
reason = d.get("reason", "")
ann = d.get("announcementVerification", "")
evidence = d.get("evidenceAt", "")
if intent.get("maintenanceOffline"):
    status, reason, ann = "maintenance_offline", "site_maintenance_offline", "n/a"
elif intent.get("enabledConfigured") and not intent.get("enabled"):
    status, reason, ann = "disabled", "explicitly_disabled", "n/a"
elif status in ("message_ready", "containers_ready"):
    has_source = os.path.isdir(os.path.join(data, "config", "collab-source"))
    if not evidence:
        status, reason, ann = "degraded", "stale_status_missing_evidence", "n/a"
    elif not has_source:
        status, reason, ann = "degraded", "stale_ready_without_materials", "n/a"
    elif status == "message_ready":
        reason = "last_verified_evidence; confirm with start-collab-network.sh for live READY"
line = f"message_network_status={status}"
if reason:
    line += f" reason={reason}"
if ann and ann != "n/a":
    line += f" announcement={ann}"
if evidence:
    line += f" evidenceAt={evidence}"
print(line)
PY
  elif [ -f "$_status_file" ]; then
    portable_summary
  elif [ -f "$_intent" ] || [ -d "$AURIGA_DATA_ROOT/config/collab-source" ] || [ -f "$_dir/installation/installation.json" ]; then
    info "message_network_status=unknown (status.json absent; run start-collab-network.sh)"
  else
    info "message_network_status=disabled"
  fi
}
if [ "$_ec" = --show ]; then
  show_status
  exit 0
fi

mkdir -p "$_dir"
_now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
_recovery="AURIGA_DATA_ROOT='$AURIGA_DATA_ROOT' sh '$NAS_ROOT/scripts/start-collab-network.sh'"
_status=degraded
_reason=restore_failed
_announcement=n/a
_evidence=

_intent_decision=ok
if [ "$_ec" = 3 ]; then
  _intent_decision=stop_failed
elif [ -f "$_intent" ]; then
  _intent_decision=unavailable
  if command -v python3 >/dev/null 2>&1; then
    _intent_decision=$(python3 - "$_intent" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
    if not isinstance(d, dict):
        raise ValueError
except Exception:
    raise SystemExit("cannot read message network intent")
if d.get("maintenanceOffline"):
    print("maint"); raise SystemExit
if d.get("enabledConfigured") and not d.get("enabled"):
    print("disabled"); raise SystemExit
if d.get("materialsDir"):
    print("materials"); raise SystemExit
if d.get("enabledConfigured"):
    print("enabled"); raise SystemExit
print("ok")
PY
    ) || _intent_decision=unavailable
  fi
fi

case "$_intent_decision" in
  unavailable)
    # Replace any old READY evidence before returning a recording error.
    _status=degraded
    _reason=intent_unavailable
    ;;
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
    # An initial no-op with staged materials is still awaiting activation.
    # This differs from reading stale READY evidence after losing the source.
    if [ -e "$AURIGA_DATA_ROOT/config/collab-source.pending" ]; then
      _status=pending_activation
      _reason=collab_source_pending
    elif [ ! -d "$AURIGA_DATA_ROOT/config/collab-source" ]; then
      if [ -f "$_dir/installation/installation.json" ]; then
        _status=pending_activation
        _reason=v2_installation_awaiting_runtime
      elif [ "$_intent_decision" = materials ]; then
        _status=pending_activation
        _reason=materials_ready_awaiting_activation
      elif [ "$_intent_decision" = enabled ]; then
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

_tmp=$(mktemp "$_dir/.status.XXXXXXXX")
trap 'rm -f -- "$_tmp"' EXIT
trap 'exit 1' INT TERM
if command -v python3 >/dev/null 2>&1; then
  python3 - "$_tmp" "$_status" "$_reason" "$_recovery" "$_announcement" "$_now" "$_evidence" <<'PY'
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
  portable_record > "$_tmp"
fi
chmod 0600 "$_tmp"
mv -f "$_tmp" "$_status_file"
trap - EXIT INT TERM
printf 'message_network_status=%s reason=%s\n' "$_status" "$_reason"
if [ "$_intent_decision" = unavailable ]; then
  die 'cannot verify message network intent'
fi
