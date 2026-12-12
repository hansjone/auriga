#!/bin/sh
# Msgnet v2 activation seal (installation.json + root-public.der + projector keys).
# Validate materials before stopping core; restore core on every exit after stop.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
load_stack_env
case "$#:${1:-}" in
  0:) _migrate=0 ;;
  1:--after-migration) _migrate=1 ;;
  *) die 'usage: activate-collab-v2.sh [--after-migration]' ;;
esac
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

if [ "${AURIGA_INSTALL_MODE:-host}" != container ]; then
  case "$_inst" in /*) ;; *) die "msgnet v2 installation dir must be canonical absolute: $_inst" ;; esac
  [ -d "$_inst" ] && [ ! -L "$_inst" ] && [ "$(readlink -f -- "$_inst")" = "$_inst" ] || die "invalid msgnet v2 installation dir: $_inst"
  _boot=$(bootstrap_binary)
fi
verify_input() {
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
    AURIGA_MSGNET_INSTALLATION_DIR="$_inst" \
    AURIGA_MSGNET_ROOT_PUBLIC_FILE="$_root_pub" \
    AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$_id_key" \
    AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$_seal_key" \
    NAS_MSGNET_PREFLIGHT="$1" \
      sh "$NAS_ROOT/scripts/installer.sh" activate-collab-v2-verify
  else
    "$_boot" collab-v2 \
      -base "$AURIGA_DATA_ROOT/config/materials" \
      -installation "$_inst" \
      -root-public "$_root_pub" \
      -projector-identity-key "$_id_key" \
      -projector-sealing-key "$_seal_key" \
      -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
      -expected-input "$1" -verify-input
  fi
}
_checked=$(verify_input '' </dev/null) || die 'msgnet v2 input verification failed before stopping core services'
_observed=

# Query the site's own PostgreSQL via its fixed Compose project. A supplied
# receipt file, a local flag or a staged spec alone never authorizes migration.
check_migration() {
  _observed=$(run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" exec -T postgres \
    psql -X -qAt --no-password -U auriga_bootstrap -d auriga -v ON_ERROR_STOP=1 -c "
      BEGIN READ ONLY;
      SET LOCAL statement_timeout = '5s';
      WITH approved AS (
      SELECT k.aad,k.public_key_spki,k.encrypted_key,encode(sha256(convert_to(concat_ws('|',r.tenant_id::text,r.realm,
        encode(sha256(convert_to(r.runtime_authority,'UTF8')),'hex'),
        encode(sha256(convert_to(r.root_control,'UTF8')),'hex'),k.kek_id),'UTF8')),'hex') AS binding
      FROM collab.msgnet_realm r
      JOIN collab.msgnet_private_key k USING (tenant_id,realm)
      WHERE r.legacy_disabled AND r.keyset_version>0 AND r.publication IS NOT NULL
        AND k.kid=(r.runtime_authority::jsonb #>> '{payload,runtime_kid}')
        AND EXISTS (SELECT 1 FROM collab.msgnet_migration m
          WHERE m.tenant_id=r.tenant_id AND m.realm=r.realm AND m.committed
          AND m.receipt::jsonb @> '{\"barrier_committed\":true,\"legacy_disabled\":true}'::jsonb)
        AND EXISTS (SELECT 1 FROM collab.network_key_publication p
          WHERE p.tenant_id=r.tenant_id AND p.realm::text=r.realm))
      SELECT json_build_object('binding',binding,'aad',aad,'spki',public_key_spki,'encrypted',encrypted_key)
      FROM approved WHERE binding='${_checked##*:}';
      COMMIT;") || die 'msgnet v2 migration barrier could not be verified'
  [ -n "$_observed" ] || die 'msgnet v2 migration barrier or approved material mismatch'
}
case "$_checked" in *[!a-z0-9:]*) die 'invalid v2 input verification response' ;; esac
printf '%s\n' "$_checked" | grep -Eq '^(installed|fresh):[0-9a-f]{64}$|^migration:[0-9a-f]{64}:[0-9a-f]{64}$' \
  || die 'invalid v2 input verification response'
case "$_checked" in
  installed:*) info 'matching v2 activation already sealed; no core stop required'; exit 0 ;;
  fresh:*) [ "$_migrate" = 0 ] || die 'no sealed v1 deployment to migrate' ;;
  migration:*)
    [ "$_migrate" = 1 ] || die 'finish the approved v1 migration and use --after-migration'
    check_migration
    _verified=$(printf '%s\n' "$_observed" | verify_input "$_checked") || die 'msgnet v2 migration key verification failed'
    [ "$_verified" = "$_checked" ] || die 'msgnet v2 migration inputs changed'
    _observed= ;;
  *) die 'invalid v2 input verification response' ;;
esac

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
set -- edge network platform
if [ "$_migrate" = 1 ]; then
  set -- "$@" collab collab-renew network-broker
fi
run_compose --profile collab-network --profile collab-renew --env-file "$AURIGA_DATA_ROOT/stack.env" stop "$@"
_running=$(run_compose --profile collab-network --profile collab-renew --env-file "$AURIGA_DATA_ROOT/stack.env" ps --status running -q "$@")
[ -z "$_running" ] || die 'NAS control processes still running after stop'
if [ "$_migrate" = 1 ]; then check_migration; fi

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  printf '%s\n' "$_observed" | \
  AURIGA_MSGNET_INSTALLATION_DIR="$_inst" \
  AURIGA_MSGNET_ROOT_PUBLIC_FILE="$_root_pub" \
  AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$_id_key" \
  AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$_seal_key" \
  NAS_MSGNET_PREFLIGHT="$_checked" \
    sh "$NAS_ROOT/scripts/installer.sh" activate-collab-v2
else
  printf '%s\n' "$_observed" | "$_boot" collab-v2 \
    -base "$AURIGA_DATA_ROOT/config/materials" \
    -out "$AURIGA_DATA_ROOT/config/collab-source" \
    -installation "$_inst" \
    -root-public "$_root_pub" \
    -projector-identity-key "$_id_key" \
    -projector-sealing-key "$_seal_key" \
    -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
    -expected-input "$_checked" -stopped-confirmed
  sh "$NAS_ROOT/scripts/render-collab.sh" --stopped
fi

trap - EXIT INT TERM
restore_core || die 'msgnet v2 activation sealed but core restore failed'
info 'msgnet v2 activation sealed; core restored offline; run start-collab-network.sh to start message network'
