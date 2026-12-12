#!/bin/sh
# Message-only startup/recovery. PostgreSQL and core services must already run.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 0 ] || die 'Usage: sh start-collab-network.sh'
_caller_offline=${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}
load_stack_env
[ "$_caller_offline" != 1 ] || export AURIGA_MESSAGE_NETWORK_OFFLINE=1
# This command retries message checks independently of an earlier core render.
unset NAS_COLLAB_CONFIG_DEGRADED
require_cmd docker
record_status() {
  sh "$NAS_ROOT/scripts/message-network-record-status.sh" "$1" || :
}
if [ ! -e "$AURIGA_DATA_ROOT/config/collab-source" ] && [ ! -L "$AURIGA_DATA_ROOT/config/collab-source" ] && [ ! -e "$AURIGA_DATA_ROOT/config/collab-source.pending" ]; then
  record_status 0
  exit 0
fi
_is_v2=0
if collab_is_v2; then
  _is_v2=1
fi
degraded() {
  printf '%s\n' "message_network=degraded $1; core services remain available" >&2
  _recovery_data=$(printf '%s' "$AURIGA_DATA_ROOT" | sed "s/'/'\"'\"'/g")
  _recovery_script=$(printf '%s' "$NAS_ROOT/scripts/start-collab-network.sh" | sed "s/'/'\"'\"'/g")
  printf "message_network_recovery: AURIGA_DATA_ROOT='%s' sh '%s'\n" "$_recovery_data" "$_recovery_script" >&2
  if [ "$_is_v2" = 1 ]; then
    run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop collab network-projector network network-broker || :
  else
    run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop collab network network-broker || :
  fi
  record_status 1
  exit 1
}
_site_mode=enabled
if [ -f "$AURIGA_DATA_ROOT/config/message-network/intent.json" ]; then
  _site_mode=$(message_network_site_mode) || degraded site_intent_unavailable
fi

if [ "${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}" = 1 ] || [ "$_site_mode" != enabled ]; then
  _stop_error=0
  if [ "$_is_v2" = 0 ] && [ -d "$AURIGA_DATA_ROOT/config/collab-operations" ]; then
    sh "$NAS_ROOT/scripts/rotate-collab-keys.sh" pause || _stop_error=1
  fi
  if [ "$_is_v2" = 1 ]; then
    run_compose --profile collab-renew --env-file "$AURIGA_DATA_ROOT/stack.env" stop collab network-projector network network-broker collab-renew || _stop_error=1
  else
    run_compose --profile collab-renew --env-file "$AURIGA_DATA_ROOT/stack.env" stop collab network network-broker collab-renew || _stop_error=1
  fi
  if [ "$_stop_error" = 1 ]; then
    printf '%s\n' 'message_network=degraded maintenance_stop_failed' >&2
    record_status 3
    exit 1
  fi
  export AURIGA_MESSAGE_NETWORK_OFFLINE=1
  printf '%s\n' 'message_network=maintenance_offline'
  record_status 1
  exit 0
fi
# One lock budget (30s), then only an already running PG may be awaited (120s).
if [ "$_is_v2" = 0 ]; then
  sh "$NAS_ROOT/scripts/rotate-collab-keys.sh" startup-check || degraded readiness_failed
fi
sh "$NAS_ROOT/scripts/render-collab.sh" || degraded render_failed
_edge_before=$(run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" ps -q edge) || degraded edge_inspection_failed
# A degraded core start uses the base edge configuration. Recover its actual
# consumer as well as the message producers; Compose leaves an unchanged edge alone.
if [ "$_is_v2" = 1 ]; then
  if ! run_compose --profile collab-network --env-file "$AURIGA_DATA_ROOT/stack.env" up -d --wait --wait-timeout 120 --no-build --pull never collab; then
    degraded startup_failed
  fi
  # A running projector owns the single-writer lock. Transfer it before the
  # one-shot refresh, keeping gateway consumers and both high-water files.
  if ! run_compose --profile collab-network --env-file "$AURIGA_DATA_ROOT/stack.env" stop network-projector; then
    degraded projector_stop_failed
  fi
  if ! run_compose --profile collab-network --env-file "$AURIGA_DATA_ROOT/stack.env" run --pull never --rm --no-deps network-projector --network-projector-config /etc/auriga/projector/config.json --project-once; then
    degraded projector_bootstrap_failed
  fi
  if ! run_compose --profile collab-network --env-file "$AURIGA_DATA_ROOT/stack.env" up -d --wait --wait-timeout 120 --no-build --pull never network-projector network edge; then
    degraded startup_failed
  fi
else
  if ! run_compose --profile collab-network --env-file "$AURIGA_DATA_ROOT/stack.env" up -d --wait --wait-timeout 120 --no-build --pull never collab network edge; then
    degraded startup_failed
  fi
fi
_edge_after=$(run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" ps -q edge) || degraded edge_inspection_failed
[ -n "$_edge_after" ] || degraded edge_missing
if [ "$_edge_before" != "$_edge_after" ]; then
  # Edge replacement removes its instance bridges. Reuse the public agent
  # bridge recovery; do not restart any DSH instance or rotate its credentials.
  run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" restart --no-deps agent || degraded instance_bridge_recovery_failed
fi
# An internal service JWT cannot impersonate a member/device for this check.
# The named acceptance hook owns its existing short-lived user authorization;
# it must check the actual edge announcement HTTP200 and installation root.
_announcement_check=${AURIGA_NETWORK_ANNOUNCEMENT_CHECK:-}
if [ -z "$_announcement_check" ]; then
  printf '%s\n' 'message_network=SERVICES_READY announcement_verification=pending; configure AURIGA_NETWORK_ANNOUNCEMENT_CHECK with an authorized read-only consumer check'
  record_status 2
  exit 2
fi
case "$_announcement_check" in /*) ;; *) degraded announcement_check_path_invalid ;; esac
# Establish trust from / downward BEFORE following any child component. Once a
# directory passes, another UID cannot replace its entries between subsequent
# checks and exec. Sticky/world-writable ancestors (including /tmp) are rejected;
# only root and the invoking installation operator belong to this trust boundary.
_check_uid=$(id -u)
check_announcement_metadata() {
  _check_owner=$(stat -c '%u' "$1") || degraded announcement_check_metadata_failed
  _check_mode=$(stat -c '%a' "$1") || degraded announcement_check_metadata_failed
  [ "$_check_owner" = 0 ] || [ "$_check_owner" = "$_check_uid" ] || degraded announcement_check_owner_invalid
  [ "$((0$_check_mode & 022))" = 0 ] || degraded announcement_check_permissions_invalid
}
check_announcement_metadata /
_check_parent=
_check_remaining=${_announcement_check#/}
while :; do
  _check_component=${_check_remaining%%/*}
  case "$_check_component" in ''|.|..) degraded announcement_check_path_invalid ;; esac
  _check_parent=$_check_parent/$_check_component
  [ ! -L "$_check_parent" ] || degraded announcement_check_path_invalid
  case "$_check_remaining" in
    */*)
      [ -d "$_check_parent" ] || degraded announcement_check_path_invalid
      check_announcement_metadata "$_check_parent"
      _check_remaining=${_check_remaining#*/}
      ;;
    *) break ;;
  esac
done
[ -f "$_announcement_check" ] && [ ! -L "$_announcement_check" ] && [ -x "$_announcement_check" ] \
  && [ "$(readlink -f -- "$_announcement_check")" = "$_announcement_check" ] || degraded announcement_check_path_invalid
check_announcement_metadata "$_announcement_check"
"$_announcement_check" || degraded announcement_verification_failed
printf '%s\n' 'message_network=READY'
record_status 0
