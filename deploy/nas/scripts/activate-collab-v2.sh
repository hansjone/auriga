#!/bin/sh
# Msgnet v2 activation seal (installation.json + root-public.der + projector keys).
# Validate materials before stopping core; restore core on every exit after stop.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 0 ] || die 'set AURIGA_MSGNET_* in stack.env or environment; no positional arguments'
load_stack_env
require_cmd docker
[ -f "$(marker_path)" ] || die 'initialize NAS first'

_inst=${AURIGA_MSGNET_INSTALLATION_DIR:-$AURIGA_DATA_ROOT/config/message-network/installation}
_root_pub=${AURIGA_MSGNET_ROOT_PUBLIC_FILE:-}
_id_key=${AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY:-}
_seal_key=${AURIGA_MSGNET_PROJECTOR_SEALING_KEY:-}
[ -n "$_root_pub" ] || die 'AURIGA_MSGNET_ROOT_PUBLIC_FILE required for msgnet v2 activation'
[ -n "$_id_key" ] || die 'AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY required for msgnet v2 activation'
[ -n "$_seal_key" ] || die 'AURIGA_MSGNET_PROJECTOR_SEALING_KEY required for msgnet v2 activation'
for _p in "$_root_pub" "$_id_key" "$_seal_key"; do
  case "$_p" in /*) ;; *) die "msgnet v2 file must be canonical absolute: $_p" ;; esac
  [ -f "$_p" ] && [ ! -L "$_p" ] && [ "$(readlink -f -- "$_p")" = "$_p" ] || die "invalid msgnet v2 file: $_p"
done

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  AURIGA_MSGNET_INSTALLATION_DIR="$_inst" \
  AURIGA_MSGNET_ROOT_PUBLIC_FILE="$_root_pub" \
  AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$_id_key" \
  AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$_seal_key" \
    sh "$NAS_ROOT/scripts/installer.sh" activate-collab-v2-verify \
    || die 'msgnet v2 input verification failed before stopping core services'
else
  case "$_inst" in /*) ;; *) die "msgnet v2 installation dir must be canonical absolute: $_inst" ;; esac
  [ -d "$_inst" ] && [ ! -L "$_inst" ] && [ "$(readlink -f -- "$_inst")" = "$_inst" ] || die "invalid msgnet v2 installation dir: $_inst"
  _boot=$(bootstrap_binary)
  "$_boot" collab-v2 \
    -base "$AURIGA_DATA_ROOT/config/materials" \
    -installation "$_inst" \
    -root-public "$_root_pub" \
    -projector-identity-key "$_id_key" \
    -projector-sealing-key "$_seal_key" \
    -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
    -verify-input \
    || die 'msgnet v2 input verification failed before stopping core services'
fi

restore_core() {
  if sh "$NAS_ROOT/scripts/start.sh" --network-offline; then
    return 0
  fi
  printf '%s\n' 'message_network=degraded core_restore_failed_after_activation_stop; core login/model may be down' >&2
  return 1
}
trap '_activation_status=$?; trap - EXIT; restore_core || exit 1; exit "$_activation_status"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' 'collab_activation_core_stop_attempted'
run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop edge network network-projector collab platform 2>/dev/null \
  || run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop edge network platform
_running=$(run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" ps --status running -q platform edge network collab network-projector 2>/dev/null \
  || run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" ps --status running -q platform edge network)
[ -z "$_running" ] || die 'NAS control processes still running after stop'

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  AURIGA_MSGNET_INSTALLATION_DIR="$_inst" \
  AURIGA_MSGNET_ROOT_PUBLIC_FILE="$_root_pub" \
  AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$_id_key" \
  AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$_seal_key" \
    sh "$NAS_ROOT/scripts/installer.sh" activate-collab-v2
else
  "$_boot" collab-v2 \
    -base "$AURIGA_DATA_ROOT/config/materials" \
    -out "$AURIGA_DATA_ROOT/config/collab-source" \
    -installation "$_inst" \
    -root-public "$_root_pub" \
    -projector-identity-key "$_id_key" \
    -projector-sealing-key "$_seal_key" \
    -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
    -stopped-confirmed
  sh "$NAS_ROOT/scripts/render-collab.sh" --stopped
fi

trap - EXIT INT TERM
restore_core || die 'msgnet v2 activation sealed but core restore failed'
info 'msgnet v2 activation sealed; core restored offline; run start-collab-network.sh to start message network'
