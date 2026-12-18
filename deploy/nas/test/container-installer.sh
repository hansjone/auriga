#!/bin/sh
# CLI boundary tests; no real daemon or bootstrap needed.
set -eu
ROOT=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM
mkdir -p "$TMP/bin" "$TMP/container/auriga-data" "$TMP/package/bin"
cp -R "$ROOT/scripts" "$TMP/package/"
cp "$ROOT/env.example" "$TMP/container/auriga-data/stack.env"
chmod 0600 "$TMP/container/auriga-data/stack.env"
sed -i "s|^AURIGA_DATA_ROOT=.*|AURIGA_DATA_ROOT=$TMP/container/auriga-data|;s|^AURIGA_ACCESS_FILE=.*|AURIGA_ACCESS_FILE=$TMP/access.json|" "$TMP/container/auriga-data/stack.env"
printf 'AURIGA_INSTALL_MODE=container\nAURIGA_INSTALLER_IMAGE=sha256:%064d\n' 1 >>"$TMP/container/auriga-data/stack.env"
printf '{}\n' >"$TMP/access.json"
printf '#!/bin/sh\nexit 0\n' >"$TMP/package/bin/auriga-nas-bootstrap"
chmod 0755 "$TMP/package/bin/auriga-nas-bootstrap"
export NAS_ROOT="$TMP/package" AURIGA_DATA_ROOT="$TMP/container/auriga-data" INSTALL_LOG="$TMP/docker.log"
mkdir "$TMP/export"
for leaf in platform edge agent audit-db bifrost-audit; do printf 'FIXTURE_KEY=value\n' >"$TMP/export/$leaf.env"; done
printf '0\n' >"$TMP/export/collab.enabled"
printf '0\n' >"$TMP/export/collab.v2"
printf '0\n' >"$TMP/export/bifrost.enabled"
: >"$TMP/export/shared.path"
printf '1\n' >"$TMP/export/shared.ready"
: >"$TMP/export/shared-ai-relay.env"
printf '0\n' >"$TMP/export/managed.identity.enabled"
: >"$TMP/export/collab.rotation.path"
printf '1\n' >"$TMP/export/collab.rotation.available"
printf '%s\n' "$AURIGA_DATA_ROOT/config/materials" >"$TMP/export/runtime.path"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
export INSTALL_ARCHIVE="$TMP/export.tar" INSTALL_OVERRIDE="$TMP/override-path" INSTALL_SHARED_SNAPSHOT="$TMP/shared-snapshot.yml"
unset NAS_ALLOW_NONROOT NAS_INSTALLER_ACTIVE AURIGA_NAS_BOOTSTRAP_BINARY INSTALL_EXIT INSTALL_PLATFORM INSTALL_COMPOSE_EXIT
cat >"$TMP/bin/docker" <<'EOF'
#!/bin/sh
set -eu
printf '%s\n' "$*" >>"$INSTALL_LOG"
case "$1 ${2:-}" in
  'image inspect') printf '%s\n' "${INSTALL_PLATFORM:-linux/amd64}" ;;
  'run '*)
    case " $* " in *' export-env '*) cat "$INSTALL_ARCHIVE" ;; esac
    exit "${INSTALL_EXIT:-0}" ;;
  'compose version') exit 0 ;;
  'compose -f')
    previous=''
    for arg; do
      case "$arg" in */override.yml) printf '%s\n' "$arg" >"$INSTALL_OVERRIDE"; previous=$arg ;; esac
      case "$arg" in */shared.yml) cp "$arg" "$INSTALL_SHARED_SNAPSHOT" ;; esac
      case "$arg" in */cloud-agents.yml) cp "$arg" "$INSTALL_CLOUD_SNAPSHOT" ;; esac
    done
    if [ "${INSTALL_HOST_TEST:-0}" = 1 ]; then exit 0; fi
    [ -n "$previous" ] && [ -r "$previous" ] || exit 92
    [ "$(stat -c '%a' "$(dirname "$previous")")" = 700 ] || exit 93
    for leaf in platform edge agent audit-db bifrost-audit; do
      [ "$(stat -c '%a' "$(dirname "$previous")/$leaf.env")" = 600 ] || exit 94
    done
    for svc in audit-db-prepare:audit-db bifrost:bifrost-audit; do
      grep -A2 "^  ${svc%%:*}:" "$previous" | grep -q "/${svc#*:}.env'" || exit 95
    done
    exit "${INSTALL_COMPOSE_EXIT:-0}" ;;
  'rm '*) exit 0 ;;
  *) exit 91 ;;
esac
EOF
chmod 0755 "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH"
fail=0
check() {
  name=$1; expected=$2; shift 2
  : >"$INSTALL_LOG"
  if "$@" >"$TMP/out" 2>&1; then result=0; else result=$?; fi
  if [ "$result" = "$expected" ]; then printf 'PASS %s\n' "$name"
  else printf 'FAIL %s (exit %s expected %s)\n' "$name" "$result" "$expected"; cat "$TMP/out"; fail=1; fi
}
check helper_boundary 0 sh "$NAS_ROOT/scripts/installer.sh" init
if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" &&
   grep -q -- '--pull never' "$INSTALL_LOG" &&
   grep -q -- '--security-opt no-new-privileges:true' "$INSTALL_LOG" &&
   ! grep -Eq 'docker.sock|--privileged| pull ' "$INSTALL_LOG"; then printf 'PASS helper_restrictions\n'
else printf 'FAIL helper_restrictions\n'; fail=1; fi
INSTALL_EXIT=73; export INSTALL_EXIT
check preserve_helper_exit 73 sh "$NAS_ROOT/scripts/installer.sh" render
unset INSTALL_EXIT
INSTALL_PLATFORM=linux/arm64; export INSTALL_PLATFORM
check reject_helper_arch 1 sh "$NAS_ROOT/scripts/installer.sh" init
unset INSTALL_PLATFORM
check reject_unknown_command 1 sh "$NAS_ROOT/scripts/installer.sh" arbitrary
sed -i 's|^AURIGA_INSTALLER_IMAGE=.*|AURIGA_INSTALLER_IMAGE=postgres:17|' "$AURIGA_DATA_ROOT/stack.env"
check reject_mutable_image 1 sh "$NAS_ROOT/scripts/installer.sh" init
sed -i "s|^AURIGA_INSTALLER_IMAGE=.*|AURIGA_INSTALLER_IMAGE=sha256:$(printf '%064d' 1)|;s|^AURIGA_ACCESS_FILE=.*|AURIGA_ACCESS_FILE=$AURIGA_DATA_ROOT/access.json|" "$AURIGA_DATA_ROOT/stack.env"
printf '{}\n' >"$AURIGA_DATA_ROOT/access.json"
check reject_rw_input_overlap 1 sh "$NAS_ROOT/scripts/installer.sh" init
sed -i "s|^AURIGA_ACCESS_FILE=.*|AURIGA_ACCESS_FILE=$TMP/access.json|" "$AURIGA_DATA_ROOT/stack.env"
check compose_private_exports 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" config --quiet'
if [ -f "$INSTALL_OVERRIDE" ] && [ ! -e "$(dirname "$(cat "$INSTALL_OVERRIDE")")" ]; then printf 'PASS compose_private_cleanup\n'
else printf 'FAIL compose_private_cleanup\n'; fail=1; fi
INSTALL_COMPOSE_EXIT=73; export INSTALL_COMPOSE_EXIT
check preserve_compose_exit 73 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" up -d --no-build --pull never'
if [ -f "$INSTALL_OVERRIDE" ] && [ ! -e "$(dirname "$(cat "$INSTALL_OVERRIDE")")" ]; then printf 'PASS compose_failure_cleanup\n'
else printf 'FAIL compose_failure_cleanup\n'; fail=1; fi
unset INSTALL_COMPOSE_EXIT
# A registration requires an installer decision. Ambient values never select
# the source. Host and container mode use exactly the same Edge-only mount.
export INSTALL_CLOUD_SNAPSHOT="$TMP/cloud.yml" AURIGA_CLOUD_AGENTS=1 AURIGA_CLOUD_ACCESS=/untrusted
cloud_compose='. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" up -d'
check cloud_absent 0 sh -c "$cloud_compose"
check cloud_ambient_ignored 0 test ! -e "$INSTALL_CLOUD_SNAPSHOT"
mkdir -p "$AURIGA_DATA_ROOT/config" "$TMP/independent/access" "$TMP/independent/.auriga-dsh/edge"
chmod 0700 "$TMP/independent" "$TMP/independent/.auriga-dsh"
chmod 0755 "$TMP/independent/access" "$TMP/independent/.auriga-dsh/edge"
printf 'public-fixture' >"$TMP/independent/.auriga-dsh/edge/identity-keys.json"
chmod 0644 "$TMP/independent/.auriga-dsh/edge/identity-keys.json"
printf 'registration-fixture' >"$AURIGA_DATA_ROOT/config/cloud-agents.json"
chmod 0600 "$AURIGA_DATA_ROOT/config/cloud-agents.json"
check cloud_missing_decision_refused 1 sh -c "$cloud_compose"
check cloud_missing_decision_stop 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose stop edge'
for bad in relative '/bad/../root' '/bad$ENV' "/bad'quote"; do
  printf '%s' "$bad" >"$TMP/export/cloud-agents.path"
  tar -C "$TMP/export" -cf "$TMP/export.tar" .
  check cloud_invalid_projection_refused 1 sh -c "$cloud_compose"
done
export CLOUD_FIXTURE_DIR="$TMP/independent"
cat >"$TMP/package/bin/auriga-nas-bootstrap" <<'EOF'
#!/bin/sh
[ "$#" = 2 ] && [ "$1" = cloud-agents ] && [ "$2" = "$AURIGA_DATA_ROOT" ] || exit 2
printf '%s' "$CLOUD_FIXTURE_DIR"
EOF
if [ "$(id -u)" = 0 ]; then
  # Exercise the real privileged stream with synthetic role-owned env files.
  chmod 0755 "$AURIGA_DATA_ROOT"
  cp "$TMP/export/"*.env "$AURIGA_DATA_ROOT/config/"
  chmod 0600 "$AURIGA_DATA_ROOT/config/"*.env
  chown 10001:10001 "$AURIGA_DATA_ROOT/config/platform.env"
  chown 65532:65532 "$AURIGA_DATA_ROOT/config/edge.env"
  NAS_INSTALLER_ACTIVE=1 sh "$NAS_ROOT/scripts/installer-entry.sh" export-env >"$TMP/export.tar"
  if tar -tf "$TMP/export.tar" | grep -Eq '(cloud-agents.json|identity-keys.json)'; then
    printf 'FAIL cloud_export_disclosed_material\n'; fail=1
  fi
else
  printf '%s' "$CLOUD_FIXTURE_DIR" >"$TMP/export/cloud-agents.path"
  tar -C "$TMP/export" -cf "$TMP/export.tar" .
fi
cat >"$TMP/cloud.expected" <<EOF
services:
  edge:
    environment:
      AURIGA_CLOUD_AGENTS: '1'
    volumes:
      - type: bind
        source: '$CLOUD_FIXTURE_DIR/access'
        target: /run/auriga-cloud
        read_only: true
        bind:
          create_host_path: false
EOF
check cloud_container_compose 0 sh -c "$cloud_compose"
check cloud_container_mount 0 cmp "$TMP/cloud.expected" "$INSTALL_CLOUD_SNAPSHOT"
rm -f "$INSTALL_CLOUD_SNAPSHOT"
INSTALL_HOST_TEST=1; export INSTALL_HOST_TEST
check cloud_host_compose 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; AURIGA_INSTALL_MODE=host; run_compose config --quiet'
check cloud_host_mount 0 cmp "$TMP/cloud.expected" "$INSTALL_CLOUD_SNAPSHOT"
unset INSTALL_HOST_TEST
rm -f "$AURIGA_DATA_ROOT/config/cloud-agents.json"
check cloud_unregistered_decision_refused 1 sh -c "$cloud_compose"
printf '#!/bin/sh\nexit 0\n' >"$TMP/package/bin/auriga-nas-bootstrap"
rm -f "$TMP/export/cloud-agents.path"
unset INSTALL_CLOUD_SNAPSHOT AURIGA_CLOUD_AGENTS AURIGA_CLOUD_ACCESS CLOUD_FIXTURE_DIR
printf '1\n' >"$TMP/export/collab.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check compose_activated_overlay 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
if grep -q -- "$NAS_ROOT/collab-compose.yml" "$INSTALL_LOG"; then printf 'PASS compose_checked_overlay_selected\n'
else printf 'FAIL compose_checked_overlay_selected\n'; fail=1; fi
printf '1\n' >"$TMP/export/bifrost.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check compose_bifrost_overlay 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
if grep -Eq 'collab-compose.yml -f [^ ]*/bifrost.yml config --quiet' "$INSTALL_LOG"; then printf 'PASS bifrost_overlay_after_collab\n'
else printf 'FAIL bifrost_overlay_after_collab\n'; fail=1; fi
printf 'invalid\n' >"$TMP/export/bifrost.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check reject_invalid_bifrost_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
# Keep Bifrost active through degraded message/identity cases.
printf '1\n' >"$TMP/export/bifrost.enabled"
printf '0\n' >"$TMP/export/collab.rotation.available"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check busy_rotation_core_config_available 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
if grep -q '/bifrost.yml' "$INSTALL_LOG"; then printf 'PASS busy_rotation_preserves_bifrost\n'
else printf 'FAIL busy_rotation_lost_bifrost\n'; fail=1; fi
check busy_rotation_stop_available 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose stop collab network'
check busy_rotation_message_start_refused 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose --profile collab-network up -d collab network'
printf '1\n' >"$TMP/export/collab.rotation.available"
printf '0\n' >"$TMP/export/collab.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check rejected_message_config_core_up 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
if grep -q -- "$NAS_ROOT/collab-compose.yml" "$INSTALL_LOG"; then printf 'FAIL rejected_message_config_mounted_into_core\n'; fail=1; fi
printf '1\n' >"$TMP/export/managed.identity.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check checked_identity_survives_message_failure 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
if grep -q -- "$NAS_ROOT/managed-identity-compose.yml" "$INSTALL_LOG" && grep -q '/bifrost.yml' "$INSTALL_LOG" && ! grep -q -- "$NAS_ROOT/collab-compose.yml" "$INSTALL_LOG"; then printf 'PASS independent_identity_overlay_selected\n'
else printf 'FAIL independent_identity_overlay_selected\n'; fail=1; fi
printf 'invalid\n' >"$TMP/export/managed.identity.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check reject_invalid_identity_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check reject_missing_identity_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
printf '0\n' >"$TMP/export/managed.identity.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check rejected_message_config_stop 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose stop collab network network-broker'
if grep -q -- "$NAS_ROOT/collab-compose.yml" "$INSTALL_LOG"; then printf 'PASS rejected_message_config_retains_stop_definitions\n'
else printf 'FAIL rejected_message_config_lost_stop_definitions\n'; fail=1; fi
printf 'invalid\n' >"$TMP/export/collab.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check reject_invalid_overlay_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env
check reject_missing_overlay_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
# Only the dedicated fixed replay network operations receive the internal network.
for operation in shared-replay-provision shared-replay-verify-final; do
  check "fixed_replay_network_$operation" 0 sh "$NAS_ROOT/scripts/installer.sh" "$operation"
  if grep -q -- '--network auriga-nas-test_internal --user 0:0 --cap-drop ALL' "$INSTALL_LOG" && ! grep -q docker.sock "$INSTALL_LOG"; then printf 'PASS replay_network_has_no_socket\n'
  else printf 'FAIL replay_network_boundary\n'; fail=1; fi
done
check reject_replay_extra_endpoint 1 sh "$NAS_ROOT/scripts/installer.sh" shared-replay-provision nats://outside:4222
check committed_shared_source_uses_offline_helper 0 sh "$NAS_ROOT/scripts/installer.sh" shared-source-check
if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" && ! grep -q docker.sock "$INSTALL_LOG"; then printf 'PASS source_check_has_no_network_or_socket\n'
else printf 'FAIL source_check_boundary\n'; fail=1; fi
printf '0\n' >"$TMP/export/collab.enabled"
printf '%s' "$AURIGA_DATA_ROOT/config/shared-runtime/g-$(printf '%064d' 1)" >"$TMP/export/shared.path"
printf '0\n' >"$TMP/export/shared.ready"
: >"$TMP/export/shared-ai-relay.env"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check shared_missing_ai_dsn_refused 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
printf 'AURIGA_AI_PG_DSN=postgres://auriga_bifrost:test@postgres:5432/bifrost?sslmode=disable\nAURIGA_AI_MIGRATION_PG_DSN=postgres://auriga_bifrost_owner:test@postgres:5432/bifrost?sslmode=disable\n' >"$TMP/export/shared-ai-relay.env"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check shared_closed_config_available 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
check shared_closed_up_refused 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
check shared_service_stop_cannot_bypass_up 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up stop'
check shared_closed_stop_available 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose stop edge'
printf '1\n' >"$TMP/export/shared.ready"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check shared_ready_up_uses_overlay 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
if grep -qx '      AURIGA_GRPC_SERVER_TENANT_DELEGATES: svc:edge,svc:ai-gateway,svc:agent' "$INSTALL_SHARED_SNAPSHOT" \
  && grep -qx '      AURIGA_GRPC_SERVER_TENANT_DELEGATES: svc:edge,svc:ai-gateway' "$ROOT/docker-compose.yml" \
  && grep -Fq '/agent-tokens:/run/auriga-agent-token:ro' "$INSTALL_SHARED_SNAPSHOT" \
  && grep -Fq '/platform:/etc/auriga/shared:ro' "$INSTALL_SHARED_SNAPSHOT" \
  && grep -Fq "/shared-ai-relay.env'" "$INSTALL_SHARED_SNAPSHOT"; then
  printf 'PASS shared_adds_only_existing_agent_delegate_and_keeps_dedicated_readonly_consumer_mount\n'
else printf 'FAIL shared_authentication_or_mount_boundary\n'; fail=1; fi
if grep -Eq 'bifrost.yml -f [^ ]*shared-runtime-compose.yml -f [^ ]*/shared.yml up' "$INSTALL_LOG"; then printf 'PASS shared_projection_overrides_original_edge_paths\n'
else printf 'FAIL shared_overlay_order\n'; fail=1; fi
printf '1\n' >"$TMP/export/collab.enabled"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check shared_and_collab_ready_up 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
if grep -Eq 'collab-compose.yml .*shared-runtime-compose.yml -f [^ ]*/shared.yml up' "$INSTALL_LOG" \
  && grep -qx '      AURIGA_GRPC_SERVER_TENANT_DELEGATES: svc:edge,svc:ai-gateway,svc:agent,svc:collab' "$INSTALL_SHARED_SNAPSHOT"; then
  printf 'PASS shared_override_preserves_collab_delegate\n'
else printf 'FAIL shared_override_loses_collab_delegate\n'; fail=1; fi
printf '0\n' >"$TMP/export/collab.enabled"
printf '2\n' >"$TMP/export/shared.ready"
: >"$TMP/export/shared.path"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check shared_invalid_refuses_personal_fallback 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose up -d'
check shared_invalid_stop_available 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose stop edge'
printf '1\n' >"$TMP/export/shared.ready"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
ln -s "$TMP/access.json" "$TMP/access-link.json"
sed -i "s|^AURIGA_ACCESS_FILE=.*|AURIGA_ACCESS_FILE=$TMP/access-link.json|" "$AURIGA_DATA_ROOT/stack.env"
check reject_input_symlink 1 sh "$NAS_ROOT/scripts/installer.sh" init
sed -i "s|^AURIGA_ACCESS_FILE=.*|AURIGA_ACCESS_FILE=$TMP/access.json|" "$AURIGA_DATA_ROOT/stack.env"
cat >"$TMP/bin/readlink" <<'EOF'
#!/bin/sh
case "$*" in *'/config/collab-operations/requests/'*) exit 77 ;; esac
exec /usr/bin/readlink "$@"
EOF
chmod 0755 "$TMP/bin/readlink"
for operation in collab-publish collab-install collab-recover-expired; do
  check "private_request_root_helper_$operation" 0 sh "$NAS_ROOT/scripts/installer.sh" "$operation" "$AURIGA_DATA_ROOT/config/collab-operations/requests/3"
done
for leaf in ../outside 03 3/other 0; do
  check reject_noncanonical_private_request 1 sh "$NAS_ROOT/scripts/installer.sh" collab-install "$AURIGA_DATA_ROOT/config/collab-operations/requests/$leaf"
done
# Message approval inputs cannot block core-only checks/render/export. The
# explicit message renderer must still validate and reject the same bad path.
printf 'AURIGA_COLLAB_INPUT_DIR=%s\n' "$TMP/missing-message-approval" >>"$AURIGA_DATA_ROOT/stack.env"
for operation in check render-core prepare-socket export-env; do
  check "core_ignores_message_approval_$operation" 0 sh "$NAS_ROOT/scripts/installer.sh" "$operation"
done
check message_render_rejects_missing_approval 1 sh "$NAS_ROOT/scripts/installer.sh" render-collab
printf 'AURIGA_COLLAB_INPUT_DIR=\n' >>"$AURIGA_DATA_ROOT/stack.env"
chmod 0777 "$TMP/container"
check reject_unsafe_temporary_parent 1 sh "$NAS_ROOT/scripts/installer.sh" init
chmod 0755 "$TMP/container"
# Msgnet v2 container mode boundary checks.
mkdir -p "$TMP/msgnet-stage" "$TMP/msgnet-keys"
printf 'root-pub\n' >"$TMP/msgnet-keys/root-public.der"
printf 'id-key\n' >"$TMP/msgnet-keys/identity.der"
printf 'seal-key\n' >"$TMP/msgnet-keys/sealing.der"
check stage_msgnet_container_boundary 0 sh "$NAS_ROOT/scripts/installer.sh" stage-msgnet "$TMP/msgnet-stage"
if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" &&
   grep -q -- "type=bind,src=$TMP/msgnet-stage,dst=$TMP/msgnet-stage,readonly" "$INSTALL_LOG" &&
   ! grep -q docker.sock "$INSTALL_LOG"; then printf 'PASS stage_msgnet_container_mount_and_isolation\n'
else printf 'FAIL stage_msgnet_container_mount_and_isolation\n'; fail=1; fi
check stage_msgnet_script_forwards_container 0 sh "$NAS_ROOT/scripts/stage-msgnet-installation.sh" "$TMP/msgnet-stage"
check collab_mode_container_boundary 0 sh "$NAS_ROOT/scripts/installer.sh" collab-mode
if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" && ! grep -q docker.sock "$INSTALL_LOG"; then printf 'PASS collab_mode_container_isolation\n'
else printf 'FAIL collab_mode_container_isolation\n'; fail=1; fi
for operation in activate-collab-v2-verify activate-collab-v2; do
  check "msgnet_v2_container_$operation" 0 env \
    AURIGA_MSGNET_ROOT_PUBLIC_FILE="$TMP/msgnet-keys/root-public.der" \
    AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$TMP/msgnet-keys/identity.der" \
    AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$TMP/msgnet-keys/sealing.der" \
    sh "$NAS_ROOT/scripts/installer.sh" "$operation"
  if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" &&
     grep -q -- "type=bind,src=$TMP/msgnet-keys/root-public.der,dst=$TMP/msgnet-keys/root-public.der,readonly" "$INSTALL_LOG" &&
     grep -q -- "type=bind,src=$TMP/msgnet-keys/identity.der,dst=$TMP/msgnet-keys/identity.der,readonly" "$INSTALL_LOG" &&
     grep -q -- "type=bind,src=$TMP/msgnet-keys/sealing.der,dst=$TMP/msgnet-keys/sealing.der,readonly" "$INSTALL_LOG" &&
     ! grep -q docker.sock "$INSTALL_LOG"; then printf 'PASS msgnet_v2_container_isolation_%s\n' "$operation"
  else printf 'FAIL msgnet_v2_container_isolation_%s\n' "$operation"; fail=1; fi
done
printf '1\n' >"$TMP/export/collab.enabled"
printf '1\n' >"$TMP/export/collab.v2"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check compose_v2_overlay_selected 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
if grep -q -- "$NAS_ROOT/collab-v2-compose.yml" "$INSTALL_LOG" && grep -q -- "$NAS_ROOT/collab-compose.yml" "$INSTALL_LOG"; then printf 'PASS compose_v2_overlay_selected\n'
else printf 'FAIL compose_v2_overlay_selected\n'; fail=1; fi
printf 'invalid\n' >"$TMP/export/collab.v2"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check reject_invalid_collab_v2_decision 1 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
# Built-in IP HTTPS/WSS proxy container boundary checks.
: >"$AURIGA_DATA_ROOT/.auriga-initialized"
check setup_collab_tls_container_delegates_all_writes 0 sh "$NAS_ROOT/scripts/setup-collab-tls.sh" 192.0.2.40 443
if grep -q -- '--network none --user 0:0 --cap-drop ALL' "$INSTALL_LOG" &&
   grep -q -- 'NAS_COLLAB_TLS_IP=192.0.2.40' "$INSTALL_LOG" &&
   grep -q -- 'NAS_COLLAB_TLS_PORT=443' "$INSTALL_LOG" &&
   ! grep -q docker.sock "$INSTALL_LOG" &&
   ! grep -q '^AURIGA_COLLAB_TLS_ENABLED=true$' "$AURIGA_DATA_ROOT/stack.env"; then
  printf 'PASS setup_collab_tls_container_delegates_all_writes\n'
else
  printf 'FAIL setup_collab_tls_container_delegates_all_writes\n'; fail=1
fi
check setup_collab_tls_rejects_external_portal_port_conflict 1 sh -c 'AURIGA_NAS_PORTAL_PORT=80 AURIGA_NAS_PORTAL_TARGET_PORT=8080 sh "$NAS_ROOT/scripts/setup-collab-tls.sh" 192.0.2.40 80'
chmod 0640 "$AURIGA_DATA_ROOT/stack.env"
check update_collab_tls_stack_env_preserves_mode 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; AURIGA_LINKS_TRUSTED_PROXIES="$AURIGA_INTERNAL_SUBNET"; chown_required() { :; }; update_collab_tls_stack_env 192.0.2.40 443 192.0.2.139'
if [ "$(stat -c '%a' "$AURIGA_DATA_ROOT/stack.env")" = 640 ] &&
   grep -q '^AURIGA_COLLAB_TLS_ENABLED=true$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_TLS_BIND_IP=192.0.2.40$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_TLS_PORT=443$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_TLS_PUBLIC_HOST=192.0.2.40$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_INTERNAL_COLLAB_TLS_IP=192.0.2.139$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_PUBLIC_ORIGIN=https://192.0.2.40$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_LINKS_TRUSTED_PROXIES=192.0.2.139/32$' "$AURIGA_DATA_ROOT/stack.env"; then
  printf 'PASS update_collab_tls_stack_env_preserves_mode\n'
else
  printf 'FAIL update_collab_tls_stack_env_preserves_mode\n'; fail=1
fi
# Custom bind IP (NAT/EIP) must survive a rerun that would otherwise rewrite the public cert IP.
check update_collab_tls_stack_env_preserves_custom_bind_ip 0 sh -c '
  . "$NAS_ROOT/scripts/lib.sh"
  load_stack_env
  AURIGA_COLLAB_TLS_BIND_IP=0.0.0.0
  export AURIGA_COLLAB_TLS_BIND_IP
  AURIGA_LINKS_TRUSTED_PROXIES="$AURIGA_INTERNAL_SUBNET"
  chown_required() { :; }
  update_collab_tls_stack_env 192.0.2.40 8443 192.0.2.139
'
if grep -q '^AURIGA_COLLAB_TLS_BIND_IP=0.0.0.0$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_TLS_PUBLIC_HOST=192.0.2.40:8443$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_PUBLIC_ORIGIN=https://192.0.2.40:8443$' "$AURIGA_DATA_ROOT/stack.env"; then
  printf 'PASS update_collab_tls_stack_env_preserves_custom_bind_ip\n'
else
  printf 'FAIL update_collab_tls_stack_env_preserves_custom_bind_ip\n'; fail=1
fi
# Changing port/IP must drop the previous public origin from AURIGA_LINKS_ALLOWED_ORIGINS.
check update_collab_tls_stack_env_replaces_old_allowed_origin 0 sh -c '
  . "$NAS_ROOT/scripts/lib.sh"
  load_stack_env
  AURIGA_COLLAB_TLS_BIND_IP=0.0.0.0
  export AURIGA_COLLAB_TLS_BIND_IP
  AURIGA_LINKS_TRUSTED_PROXIES=192.0.2.139/32
  chown_required() { :; }
  update_collab_tls_stack_env 192.0.2.40 9443 192.0.2.139
'
if grep -q '^AURIGA_COLLAB_PUBLIC_ORIGIN=https://192.0.2.40:9443$' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_LINKS_ALLOWED_ORIGINS=.*https://192.0.2.40:9443' "$AURIGA_DATA_ROOT/stack.env" &&
   ! grep -E '^AURIGA_LINKS_ALLOWED_ORIGINS=.*:8443' "$AURIGA_DATA_ROOT/stack.env" &&
   grep -q '^AURIGA_COLLAB_TLS_BIND_IP=0.0.0.0$' "$AURIGA_DATA_ROOT/stack.env"; then
  printf 'PASS update_collab_tls_stack_env_replaces_old_allowed_origin\n'
else
  printf 'FAIL update_collab_tls_stack_env_replaces_old_allowed_origin\n'; fail=1
fi
chmod 0600 "$AURIGA_DATA_ROOT/stack.env"
printf '0\n' >"$TMP/export/collab.v2"
tar -C "$TMP/export" -cf "$TMP/export.tar" platform.env edge.env agent.env audit-db.env bifrost-audit.env collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env
check compose_collab_tls_overlay_selected 0 sh -c '. "$NAS_ROOT/scripts/lib.sh"; load_stack_env; run_compose config --quiet'
if grep -q -- "$NAS_ROOT/collab-tls-compose.yml" "$INSTALL_LOG"; then printf 'PASS compose_collab_tls_overlay_selected\n'
else printf 'FAIL compose_collab_tls_overlay_selected\n'; fail=1; fi
exit "$fail"
