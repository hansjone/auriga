#!/bin/sh
# Internal helper entry. Trust rules remain in the original scripts/bootstrap.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "${NAS_INSTALLER_ACTIVE:-}" = 1 ] || die 'use installer.sh on the host'
load_stack_env >&2
require_root_or_capable_chown
if [ -e "$(marker_path)" ] || [ "${1:-}" != init ]; then
  [ "$(stat -c '%u:%g:%a' "$AURIGA_DATA_ROOT")" = 0:0:755 ] || die 'invalid existing data root metadata; refusing repair'
  if [ -d "$AURIGA_DATA_ROOT/socket-share" ]; then validate_ingress_ancestors; fi
  for _record in platform:10001:10001 edge:65532:65532 agent:0:0; do
    _name=${_record%%:*}; _owner=${_record#*:}
    _file="$AURIGA_DATA_ROOT/config/$_name.env"
    [ -f "$_file" ] && [ ! -L "$_file" ] && [ "$(stat -c '%u:%g:%a:%h' "$_file")" = "$_owner:600:1" ] \
      || die 'invalid private Compose env metadata; refusing repair'
  done
fi
case "${1:-}" in
  shared-source-check)
    exec "$(bootstrap_binary)" shared-runtime -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$AURIGA_DATA_ROOT/config/shared-source" -action check ;;
  shared-stage|shared-set-model|shared-set-profile|shared-set-adapter|shared-commit)
    _action=${1#shared-}
    set -- -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/shared-source" \
      -action "$_action" -expected-base-sha256 "${NAS_SHARED_EXPECTED_BASE:?}"
    if [ "$_action" = stage ]; then
      set -- "$@" -profile-file "${NAS_SHARED_PROFILE:?}" -profile-sha256 "${NAS_SHARED_PROFILE_SHA:?}" -model "${NAS_SHARED_MODEL:?}"
      if [ -n "${NAS_SHARED_DEDICATED_PROFILE:-}${NAS_SHARED_DEDICATED_PROFILE_SHA:-}" ]; then
        set -- "$@" -dedicated-profile-file "${NAS_SHARED_DEDICATED_PROFILE:?}" -dedicated-profile-sha256 "${NAS_SHARED_DEDICATED_PROFILE_SHA:?}"
      fi
      case "${NAS_SHARED_TEAM:-}" in
        true) set -- "$@" -team-only ;;
        false) set -- "$@" -adapter-file "${NAS_SHARED_ADAPTER:?}" -adapter-sha256 "${NAS_SHARED_ADAPTER_SHA:?}" ;;
        *) die 'invalid explicit team-only decision' ;;
      esac
      if [ -n "${NAS_SHARED_BACKEND:-}" ]; then set -- "$@" -backend "$NAS_SHARED_BACKEND"; fi
      if [ -n "${NAS_SHARED_QUOTA_MOUNT:-}" ]; then set -- "$@" -quota-mount "$NAS_SHARED_QUOTA_MOUNT"; fi
      if [ -n "${NAS_SHARED_QUOTA_BINARY:-}" ]; then set -- "$@" -quota-binary "$NAS_SHARED_QUOTA_BINARY"; fi
      if [ -n "${NAS_SHARED_PROJECT_FIRST:-}" ]; then set -- "$@" -project-first "$NAS_SHARED_PROJECT_FIRST"; fi
      if [ -n "${NAS_SHARED_PROJECT_LAST:-}" ]; then set -- "$@" -project-last "$NAS_SHARED_PROJECT_LAST"; fi
    fi
    if [ "$_action" = set-model ]; then
      set -- "$@" -model "${NAS_SHARED_MODEL:?}"
    fi
    if [ "$_action" = set-profile ]; then
      set -- "$@" -profile-file "${NAS_SHARED_PROFILE:?}" -profile-sha256 "${NAS_SHARED_PROFILE_SHA:?}"
    fi
    if [ "$_action" = set-adapter ]; then
      set -- "$@" -adapter-file "${NAS_SHARED_ADAPTER:?}" -adapter-sha256 "${NAS_SHARED_ADAPTER_SHA:?}" \
        -expected-adapter-sha256 "${NAS_SHARED_PREVIOUS_ADAPTER_SHA:?}"
    fi
    if [ "$_action" = commit ] && [ -n "${NAS_SHARED_PREVIOUS_ADAPTER_SHA:-}${NAS_SHARED_ADAPTER_SHA:-}" ]; then
      set -- "$@" -expected-adapter-sha256 "${NAS_SHARED_PREVIOUS_ADAPTER_SHA:?}" -adapter-sha256 "${NAS_SHARED_ADAPTER_SHA:?}"
    fi
    exec "$(bootstrap_binary)" shared-runtime "$@" ;;
  shared-project|shared-check|shared-path|shared-status)
    exec "$(bootstrap_binary)" shared-runtime -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$AURIGA_DATA_ROOT/config/shared-source" -action "${1#shared-}" ;;
  shared-replay-stage|shared-replay-prepare-path|shared-replay-final-path|shared-replay-provision|shared-replay-verify-final|shared-replay-close|shared-replay-check|shared-replay-rebind)
    exec "$(bootstrap_binary)" shared-replay-prepare -base "$AURIGA_DATA_ROOT/config/materials" -action "${1#shared-replay-}" ;;
  materials-stage|materials-commit|materials-rollback|materials-status|materials-check|materials-path|materials-project|materials-project-core)
    _action=${1#materials-}
    set -- -action "$_action" -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/materials-upgrades" -access-file "$AURIGA_ACCESS_FILE"
    [ -z "${NAS_MATERIALS_EXPECTED_BASE:-}" ] || set -- "$@" -expected-base-sha256 "$NAS_MATERIALS_EXPECTED_BASE"
    exec "$(bootstrap_binary)" materials-upgrade "$@" ;;
  collab-publish|collab-install|collab-status|collab-history-check|collab-history-check-pg|collab-startup-check|collab-path|collab-check|collab-stop|collab-prepare|collab-renew|collab-prepare-recovery|collab-recover-expired|collab-queue-prepare|collab-queue-export|collab-queue-import|collab-recover-pending|collab-pause|collab-resume)
    _action=${1#collab-}
    set -- "$_action" -data "$AURIGA_DATA_ROOT" -recipe "$NAS_ROOT"
    [ "$_action" = path ] || set -- "$@" -image "${AURIGA_IMAGE_PLATFORM:?}"
    [ "$_action" = path ] || set -- "$@" -operator-jar-sha256 "${AURIGA_COLLAB_OPERATOR_JAR_SHA256:-}"
    [ -z "${NAS_COLLAB_ROTATION_INPUT:-}" ] || set -- "$@" -input "$NAS_COLLAB_ROTATION_INPUT"
    exec "$(bootstrap_binary)" collab-rotation "$@" ;;
  runtime-attach)
    exec "$(bootstrap_binary)" runtime-upgrade -action attach \
      -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/runtime-source" \
      -bundle "${NAS_RUNTIME_UPGRADE_BUNDLE:?}" -root "${NAS_RUNTIME_UPGRADE_ROOT:?}" \
      -image "${NAS_RUNTIME_UPGRADE_IMAGE:?}" -instance-max-memory-mb "${AURIGA_INSTANCE_MAX_MEMORY_MB-512}" ;;
  runtime-path|runtime-stage|runtime-commit|runtime-rollback)
    _action=${1#runtime-}
    set -- -action "$_action" -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/runtime-source"
    [ "$_action" = path ] || set -- "$@" -image "${NAS_RUNTIME_UPGRADE_IMAGE:?}" -bundle "${NAS_RUNTIME_UPGRADE_BUNDLE:?}"
    exec "$(bootstrap_binary)" runtime-upgrade "$@" ;;
  init)
    if [ ! -e "$(marker_path)" ]; then
      # Only an empty directory or a single regular stack.env is adoptable.
      for _entry in "$AURIGA_DATA_ROOT"/* "$AURIGA_DATA_ROOT"/.[!.]* "$AURIGA_DATA_ROOT"/..?*; do
        [ -e "$_entry" ] || [ -L "$_entry" ] || continue
        [ "$_entry" = "$AURIGA_DATA_ROOT/stack.env" ] && [ -f "$_entry" ] && [ ! -L "$_entry" ] && [ "$(stat -c '%h' "$_entry")" = 1 ] \
          || die 'fresh data root contains unknown material; refusing repair'
      done
      chown 0:0 "$AURIGA_DATA_ROOT"
      chmod 0755 "$AURIGA_DATA_ROOT"
    fi
    exec sh "$NAS_ROOT/scripts/init.sh" ;;
  stage-msgnet)
    "$(bootstrap_binary)" collab-v2 -stage \
      -installation "${NAS_MSGNET_STAGE_DIR:?}" \
      -config "$AURIGA_DATA_ROOT/config"
    printf 'msgnet_installation=staged\n' ;;
  activate-collab-v2-verify)
    exec "$(bootstrap_binary)" collab-v2 \
      -base "$AURIGA_DATA_ROOT/config/materials" \
      -installation "${NAS_MSGNET_INSTALLATION_DIR:?}" \
      -root-public "${NAS_MSGNET_ROOT_PUBLIC_FILE:?}" \
      -projector-identity-key "${NAS_MSGNET_PROJECTOR_IDENTITY_KEY:?}" \
      -projector-sealing-key "${NAS_MSGNET_PROJECTOR_SEALING_KEY:?}" \
      -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
      -expected-input "${NAS_MSGNET_PREFLIGHT:-}" -verify-input ;;
  activate-collab-v2)
    "$(bootstrap_binary)" collab-v2 \
      -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$AURIGA_DATA_ROOT/config/collab-source" \
      -installation "${NAS_MSGNET_INSTALLATION_DIR:?}" \
      -root-public "${NAS_MSGNET_ROOT_PUBLIC_FILE:?}" \
      -projector-identity-key "${NAS_MSGNET_PROJECTOR_IDENTITY_KEY:?}" \
      -projector-sealing-key "${NAS_MSGNET_PROJECTOR_SEALING_KEY:?}" \
      -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" \
      -expected-input "${NAS_MSGNET_PREFLIGHT:?}" -stopped-confirmed
    exec sh "$NAS_ROOT/scripts/render-collab.sh" --stopped ;;
  collab-tls-init)
    _tls_dir="$AURIGA_DATA_ROOT/config/collab-tls"
    "$(bootstrap_binary)" collab-tls-init -out "$_tls_dir" \
      -ip "${NAS_COLLAB_TLS_IP:?}" -port "${NAS_COLLAB_TLS_PORT:?}" \
      -internal-subnet "${AURIGA_INTERNAL_SUBNET:?}" \
      -internal-dynamic-range "${AURIGA_INTERNAL_DYNAMIC_RANGE:?}" \
      -edge-ip "${AURIGA_INTERNAL_EDGE_IP:?}" \
      -internal-ip "${AURIGA_INTERNAL_COLLAB_TLS_IP:-}"
    chown 0:0 "$_tls_dir" "$_tls_dir/ca.key" "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt" "$_tls_dir/internal-ip.txt"
    chmod 0755 "$_tls_dir"
    chmod 0600 "$_tls_dir/ca.key"
    chown 65532:65532 "$_tls_dir/server.key"
    chmod 0600 "$_tls_dir/server.key"
    chmod 0644 "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt" "$_tls_dir/internal-ip.txt"
    _tls_internal_ip=$(tr -d '\r\n' <"$_tls_dir/internal-ip.txt")
    if [ -n "${NAS_COLLAB_TLS_BIND_IP:-}" ]; then
      AURIGA_COLLAB_TLS_BIND_IP=$NAS_COLLAB_TLS_BIND_IP
      export AURIGA_COLLAB_TLS_BIND_IP
    fi
    update_collab_tls_stack_env "$NAS_COLLAB_TLS_IP" "$NAS_COLLAB_TLS_PORT" "$_tls_internal_ip" ;;
  collab-mode)
    if [ -f "$AURIGA_DATA_ROOT/config/collab-source/msgnet-v2.marker" ]; then
      printf 'v2\n'
    elif [ -e "$AURIGA_DATA_ROOT/config/collab-source" ] || [ -L "$AURIGA_DATA_ROOT/config/collab-source" ]; then
      printf 'v1\n'
    else
      printf 'none\n'
    fi ;;
  activate-collab)
    bootstrap_nas_materials
    exec sh "$NAS_ROOT/scripts/render-collab.sh" --stopped ;;
  render) exec sh "$NAS_ROOT/scripts/render.sh" ;;
  render-core) exec sh "$NAS_ROOT/scripts/render.sh" --core-only ;;
  render-collab) exec sh "$NAS_ROOT/scripts/render-collab.sh" ;;
  prepare-socket) prepare_socket_parent ;;
  check)
    [ -f "$(marker_path)" ] || die 'not initialized'
    [ "$(stat -c '%u:%g:%a' "$AURIGA_DATA_ROOT")" = 0:0:755 ] || die 'invalid existing data root metadata; refusing repair'
    bootstrap_nas_materials
    validate_ingress_ancestors ;;
  export-env)
    # The host operator cannot traverse root's private collab source. Export a
    # checked decision alongside the already protected env stream, never keys.
    _collab=0
    _collab_v2=0
    _managed_identity=0
    _rotation=
    _rotation_available=1
    _source="$AURIGA_DATA_ROOT/config/collab-source"
    if [ -f "$_source/msgnet-v2.marker" ]; then _collab_v2=1; fi
    # Core Compose export must survive any message material/check failure.
    # Consumers still require available=1; failed material never enables an overlay.
    if [ "${NAS_COLLAB_CONFIG_DEGRADED:-0}" = 1 ]; then
      _rotation_available=0
      if managed_identity_available; then _managed_identity=1; fi
    elif [ -e "$_source" ] || [ -L "$_source" ] || [ -e "$_source.pending" ]; then
      if [ "$_collab_v2" = 1 ]; then
        if "$(bootstrap_binary)" collab-v2 -base "$AURIGA_DATA_ROOT/config/materials" \
          -out "$_source" -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" -check >&2; then
          _collab=1
        else
          _rotation_available=0
          printf '%s\n' 'message_network=degraded source_check_failed; core configuration remains available' >&2
        fi
      elif "$(bootstrap_binary)" collab -base "$AURIGA_DATA_ROOT/config/materials" \
        -out "$_source" -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" -check >&2; then
        _collab=1
        if ! _rotation=$("$(bootstrap_binary)" collab-rotation path -data "$AURIGA_DATA_ROOT" -recipe "$NAS_ROOT"); then
          _rotation_available=0
          printf '%s\n' 'message_network=degraded rotation_snapshot_unavailable; core/stop configuration remains available' >&2
        fi
      else
        _rotation_available=0
        printf '%s\n' 'message_network=degraded source_check_failed; core configuration remains available' >&2
      fi
    fi
    _export=$(mktemp -d)
    trap 'rm -rf -- "$_export"' EXIT
    shared_export_decision "$_export" "$_collab"
    _cloud_root=
    if cloud_agents_present; then
      # Keep stop/diagnostics available, but never export partial output on error.
      _cloud_root=$("$(bootstrap_binary)" cloud-agents "$AURIGA_DATA_ROOT") || _cloud_root=rejected
    fi
    printf '%s' "$_cloud_root" >"$_export/cloud-agents.path"
    chmod 0600 "$_export/cloud-agents.path"
    printf '%s\n' "$_collab" >"$_export/collab.enabled"
    printf '%s\n' "$_collab_v2" >"$_export/collab.v2"
    printf '%s\n' "$_managed_identity" >"$_export/managed.identity.enabled"
    runtime_directory >"$_export/runtime.path"
    _bifrost=0
    if [ -e "$AURIGA_DATA_ROOT/config/materials-upgrades" ] || [ -L "$AURIGA_DATA_ROOT/config/materials-upgrades" ]; then
      materials_upgrade check >&2
      _bifrost=1
    fi
    printf '%s\n' "$_bifrost" >"$_export/bifrost.enabled"
    chmod 0600 "$_export/collab.enabled" "$_export/collab.v2"
    chmod 0600 "$_export/managed.identity.enabled"
    printf '%s' "$_rotation" >"$_export/collab.rotation.path"
    printf '%s' "$_rotation_available" >"$_export/collab.rotation.available"
    chmod 0600 "$_export/collab.rotation.path" "$_export/collab.rotation.available"
    tar -C "$AURIGA_DATA_ROOT/config" -cf - platform.env edge.env agent.env audit-db.env bifrost-audit.env \
      -C "$_export" collab.enabled collab.v2 managed.identity.enabled collab.rotation.path collab.rotation.available runtime.path bifrost.enabled shared.path shared.ready shared-ai-relay.env cloud-agents.path ;;
  *) die 'unsupported installer operation' ;;
esac
