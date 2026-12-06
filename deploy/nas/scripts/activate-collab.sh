#!/bin/sh
# Legacy v1 collab-source seal (input.json only).
# Validate approval materials before stopping core; restore core on every exit after stop.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 0 ] || die 'set AURIGA_COLLAB_INPUT_DIR in stack.env; no positional arguments'
load_stack_env
require_cmd docker
[ -f "$(marker_path)" ] || die 'initialize NAS first'
[ -n "${AURIGA_COLLAB_INPUT_DIR:-}" ] || die 'explicit collab approval directory required'

_input=$AURIGA_COLLAB_INPUT_DIR
case "$_input" in /*) ;; *) die 'AURIGA_COLLAB_INPUT_DIR must be canonical absolute' ;; esac
[ -d "$_input" ] && [ ! -L "$_input" ] && [ "$(readlink -f -- "$_input")" = "$_input" ] || die 'invalid collab approval directory'
if [ -f "$_input/installation.json" ]; then
  die 'directory contains installation.json (msgnet v2 finalize); use verify-msgnet-installation.sh / deploy staging, not activate-collab.sh'
fi
[ -f "$_input/input.json" ] || die 'legacy activate-collab requires input.json'

_boot=$(bootstrap_binary)
"$_boot" collab -base "$AURIGA_DATA_ROOT/config/materials" -input "$_input/input.json" -verify-input \
  || die 'collab input verification failed before stopping core services'

restore_core() {
  if sh "$NAS_ROOT/scripts/start.sh" --network-offline; then
    return 0
  fi
  printf '%s\n' 'message_network=degraded core_restore_failed_after_activation_stop; core login/model may be down' >&2
  return 1
}
# Compose can stop only some services before returning failure. Arm recovery
# before the first attempt, and let the caller verify core health afterwards.
trap '_activation_status=$?; trap - EXIT; restore_core || exit 1; exit "$_activation_status"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' 'collab_activation_core_stop_attempted'
run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop edge network collab platform 2>/dev/null \
  || run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop edge network platform
_running=$(run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" ps --status running -q platform edge network)
[ -z "$_running" ] || die 'NAS control processes still running after stop'

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  sh "$NAS_ROOT/scripts/installer.sh" activate-collab
else
  bootstrap_nas_materials
  sh "$NAS_ROOT/scripts/render-collab.sh" --stopped
fi

trap - EXIT INT TERM
restore_core || die 'collab activation sealed but core restore failed'
info 'collab activation sealed; core restored offline; run start-collab-network.sh and verify signed READY separately'
