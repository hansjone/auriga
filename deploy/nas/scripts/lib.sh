#!/bin/sh
# Shared helpers for Auriga NAS scripts (POSIX sh, LF).
# shellcheck shell=sh

set -eu

# Fixed project name — never take arbitrary COMPOSE_PROJECT_NAME from stack.env (M1).
AURIGA_NAS_PROJECT=auriga-nas-test
export AURIGA_NAS_PROJECT

nas_scripts_dir() {
  if [ -n "${NAS_ROOT:-}" ]; then
    printf '%s\n' "$NAS_ROOT"
    return 0
  fi
  _lib_dir=$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)
  CDPATH= cd -P -- "$_lib_dir/.." && pwd
}

NAS_ROOT=$(nas_scripts_dir)
export NAS_ROOT
# Release root (parent of deploy-nas); oneclick-compose.yml mounts its provenance.json.
AURIGA_PACKAGE_ROOT=$(dirname -- "$NAS_ROOT")
export AURIGA_PACKAGE_ROOT
shared_present() {
  # A lost source after activation must fail validation, never look like a
  # deployment that has never enabled shared mode. Keep every old artifact.
  for _shared_evidence in config/shared-source config/shared-runtime config/shared-replay-source agent-tokens; do
    if [ -e "$AURIGA_DATA_ROOT/$_shared_evidence" ] || [ -L "$AURIGA_DATA_ROOT/$_shared_evidence" ]; then return 0; fi
  done
  return 1
}

shared_action() (
  _shared_action=$1
  case "$_shared_action" in project|check|path|status) ;; *) die 'unsupported shared projection action' ;; esac
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    sh "$NAS_ROOT/scripts/installer.sh" "shared-$_shared_action"
  else
    _shared_collab=${2:-0}
    set -- -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/shared-source" -action "$_shared_action"
    if [ "$_shared_collab" = 1 ]; then set -- "$@" -collab-edge; fi
    "$(bootstrap_binary)" shared-runtime "$@"
  fi
)

shared_source_committed() (
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    sh "$NAS_ROOT/scripts/installer.sh" shared-source-check
  else
    "$(bootstrap_binary)" shared-runtime -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$AURIGA_DATA_ROOT/config/shared-source" -action check
  fi
)

# The privileged helper always exports both decisions, including a deployment
# that has never enabled shared mode. A missing field is never an absent source.
shared_export_decision() (
  _shared_export=$1
  _shared_path=
  _shared_ready=1
  if shared_present; then
    _shared_ready=2
    if _shared_path=$(shared_action project "${2:-0}"); then
      _shared_ready=0
      if shared_replay_action check >&2; then _shared_ready=1; fi
    fi
  fi
  printf '%s' "$_shared_path" >"$_shared_export/shared.path"
  printf '%s' "$_shared_ready" >"$_shared_export/shared.ready"
  if [ -n "$_shared_path" ] && [ -f "$_shared_path/gateway/ai-relay.env" ]; then
    cp -- "$_shared_path/gateway/ai-relay.env" "$_shared_export/shared-ai-relay.env"
  else
    : >"$_shared_export/shared-ai-relay.env"
  fi
  chmod 0600 "$_shared_export/shared.path" "$_shared_export/shared.ready" "$_shared_export/shared-ai-relay.env"
)

shared_replay_action() (
  _shared_action=$1
  case "$_shared_action" in stage|prepare-path|final-path|check|close) ;; *) die 'unsupported offline replay action' ;; esac
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    sh "$NAS_ROOT/scripts/installer.sh" "shared-replay-$_shared_action"
  else
    "$(bootstrap_binary)" shared-replay-prepare -base "$AURIGA_DATA_ROOT/config/materials" -action "$_shared_action"
  fi
)

# Only the command position matters; a service named stop after up cannot bypass
# readiness. Unknown commands/options require readiness rather than falling back.
shared_compose_command() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -f|--file|-p|--project-name|--env-file|--profile|--project-directory|--ansi|--parallel|--progress)
        [ "$#" -ge 2 ] || return 1; shift 2 ;;
      --compatibility|--all-resources|--dry-run) shift ;;
      --file=*|--project-name=*|--env-file=*|--profile=*|--project-directory=*|--ansi=*|--parallel=*|--progress=*) shift ;;
      up|start|restart|run|exec|create|config|ps|logs|stop|down|kill|rm|images|ls|version) printf '%s' "$1"; return ;;
      *) return 1 ;;
    esac
  done
  return 1
}

shared_compose_stopping() {
  _shared_command=$(shared_compose_command "$@") || return 1
  case "$_shared_command" in stop|down|kill|rm|ps|logs|images|ls|version) return 0 ;; *) return 1 ;; esac
}

shared_compose_needs_ready() {
  _shared_command=$(shared_compose_command "$@") || return 0
  case "$_shared_command" in config|ps|logs|stop|down|kill|rm|images|ls|version) return 1 ;; *) return 0 ;; esac
}

cloud_agents_present() {
  [ -e "$AURIGA_DATA_ROOT/config/cloud-agents.json" ] || [ -L "$AURIGA_DATA_ROOT/config/cloud-agents.json" ]
}

# Only the trusted bootstrap can select a root. Never interpolate a stack.env
# setting, accept a Compose fragment, or give the installer the DSH data tree.
write_cloud_agents_override() {
  _cloud_root=$1
  case "$_cloud_root" in
    /|*/|*//*|*/./*|*/../*|*/.|*/..|*'$'*|*"'"*|*:*|*'\'*|*[[:space:][:cntrl:]]*)
      die 'invalid privileged cloud agent path' ;;
    /*) ;;
    *) die 'missing or rejected cloud agent registration' ;;
  esac
  # Host root can recheck the physical source. A normal installer operator
  # cannot traverse the root-only DSH directory and uses the checked decision.
  if [ "$(id -u)" = 0 ]; then
    for _cloud_dir in "$_cloud_root" "$_cloud_root/.auriga-dsh" "$_cloud_root/.auriga-dsh/edge" "$_cloud_root/access"; do
      case "$_cloud_dir" in
        "$_cloud_root"| "$_cloud_root/.auriga-dsh") _cloud_mode=700 ;;
        *) _cloud_mode=755 ;;
      esac
      [ -d "$_cloud_dir" ] && [ "$(readlink -f -- "$_cloud_dir")" = "$_cloud_dir" ] &&
        [ "$(stat -c '%u:%g:%a' "$_cloud_dir")" = "0:0:$_cloud_mode" ] || die 'unprotected cloud agent directory'
    done
    _cloud_key="$_cloud_root/.auriga-dsh/edge/identity-keys.json"
    [ -f "$_cloud_key" ] && [ ! -L "$_cloud_key" ] && [ "$(stat -c '%u:%g:%a:%h' "$_cloud_key")" = 0:0:644:1 ] ||
      die 'missing or unprotected cloud agent link'
  fi
  cat <<EOF
services:
  edge:
    environment:
      AURIGA_CLOUD_AGENTS: '1'
    volumes:
      - type: bind
        source: '$_cloud_root/access'
        target: /run/auriga-cloud
        read_only: true
        bind:
          create_host_path: false
EOF
}

write_shared_override() {
  _shared_path=$1
  _shared_prepare=${2:-}
  _shared_ai_env=${3:-$_shared_path/gateway/ai-relay.env}
  [ -n "$_shared_path" ] || return 0
  # This override follows Collab's Compose file, so preserve its delegate only
  # when the same checked decision selects the Collab overlay.
  _shared_delegates=svc:edge,svc:ai-gateway,svc:agent
  case "${4:-0}" in
    0) ;;
    1) _shared_delegates="$_shared_delegates,svc:collab" ;;
    *) die 'invalid privileged collab Compose decision' ;;
  esac
  _shared_generation=${_shared_path##*/}
  case "$_shared_generation" in g-*) ;; *) die 'invalid privileged shared projection' ;; esac
  _shared_digest=${_shared_generation#g-}
  [ "${#_shared_digest}" = 64 ] || die 'invalid shared projection digest'
  case "$_shared_digest" in *[!a-f0-9]*) die 'invalid shared projection digest' ;; esac
  [ "$_shared_path" = "$AURIGA_DATA_ROOT/config/shared-runtime/$_shared_generation" ] || die 'invalid privileged shared projection path'
  _shared_nats="$_shared_path/nats"
  if [ -n "$_shared_prepare" ]; then
    _shared_generation=${_shared_prepare##*/}
    _shared_digest=${_shared_generation#g-}
    [ "${#_shared_digest}" = 64 ] || die 'invalid replay prepare digest'
    case "$_shared_digest" in *[!a-f0-9]*) die 'invalid replay prepare digest' ;; esac
    [ "$_shared_prepare" = "$AURIGA_DATA_ROOT/config/shared-replay-runtime/g-$_shared_digest" ] || die 'invalid privileged replay prepare path'
    _shared_nats=$_shared_prepare
  fi
  _shared_yaml=$(printf '%s' "$_shared_path" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  _shared_nats_yaml=$(printf '%s' "$_shared_nats" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  _shared_tokens_yaml=$(printf '%s' "$AURIGA_DATA_ROOT/agent-tokens" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  _shared_ai_env_yaml=$(printf '%s' "$_shared_ai_env" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  cat <<EOF
services:
  platform:
    environment:
      AURIGA_GRPC_SERVER_TENANT_DELEGATES: $_shared_delegates
      SPRING_CONFIG_IMPORT: file:/run/auriga-installation/internal.properties,file:/etc/auriga/network/platform.properties,optional:file:/etc/auriga/uac/uac.properties,file:/etc/auriga/shared/platform.properties
    ports:
      - '127.0.0.1:19091:9091'
    volumes:
      - '$_shared_yaml/platform:/etc/auriga/shared:ro'
      - '$_shared_tokens_yaml:/run/auriga-agent-token'
  edge:
    volumes:
      - '$_shared_yaml/edge/edge.config.json:/etc/auriga/edge.config.json:ro'
      - '$_shared_yaml/edge:/etc/auriga/shared:ro'
  ai-relay:
    env_file:
      - path: '$_shared_ai_env_yaml'
        required: true
    ports:
      - '127.0.0.1:18087:18887'
    networks: [internal, publish]
    volumes:
      - '$_shared_yaml/gateway/bifrost-runtime.json:/etc/auriga/bifrost-runtime.json:ro'
      - '$_shared_yaml/gateway:/etc/auriga/shared:ro'
  nats:
    volumes:
      - '$_shared_nats_yaml/nats.conf:/etc/nats/nats.conf:ro'
  agent:
    extra_hosts:
      ai-relay: '127.0.0.1'
    volumes:
      - '$_shared_yaml/agent:/etc/auriga/shared-runtime:ro'
      - '$_shared_tokens_yaml:/run/auriga-agent-token:ro'
EOF
}

# Cleanup is independent of rejected source material. Targets are fixed labels.
shared_emergency_stop() {
  for _shared_service in edge nats; do
    _shared_ids=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$AURIGA_NAS_PROJECT" --filter "label=com.docker.compose.service=$_shared_service") || return 1
    for _shared_id in $_shared_ids; do
      [ "${#_shared_id}" = 64 ] || return 1
      case "$_shared_id" in *[!a-f0-9]*) return 1 ;; esac
      docker stop --time 10 "$_shared_id" >/dev/null || return 1
    done
    _shared_ids=$(docker ps -q --no-trunc --filter "label=com.docker.compose.project=$AURIGA_NAS_PROJECT" --filter "label=com.docker.compose.service=$_shared_service") || return 1
    [ -z "$_shared_ids" ] || return 1
  done
}

shared_nats_container() (
  _shared_ids=$(docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$AURIGA_NAS_PROJECT" --filter label=com.docker.compose.service=nats) || return 1
  [ -n "$_shared_ids" ] || return 0
  [ "${#_shared_ids}" = 64 ] || return 1
  case "$_shared_ids" in *[!a-f0-9]*) return 1 ;; esac
  [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$_shared_ids")" = "$AURIGA_NAS_PROJECT/nats" ] || return 1
  printf '%s' "$_shared_ids"
)

shared_confirm_nats_replaced() (
  _shared_old=$1
  _shared_new=$(shared_nats_container) || return 1
  [ -n "$_shared_new" ] && [ "$_shared_old" != "$_shared_new" ] || return 1
  [ "$(docker inspect -f '{{.State.Running}}' "$_shared_new")" = true ] || return 1
  if [ -n "$_shared_old" ]; then
    # A successful daemon query proves removal/stopped process; a timeout does not.
    _shared_old_exists=$(docker ps -aq --no-trunc --filter "id=$_shared_old") || return 1
    if [ -n "$_shared_old_exists" ]; then
      [ "$_shared_old_exists" = "$_shared_old" ] || return 1
      [ "$(docker inspect -f '{{.State.Running}}' "$_shared_old")" = false ] || return 1
    fi
  fi
)


die() {
  printf '%s\n' "$*" >&2
  exit 1
}

info() {
  printf '%s\n' "$*"
}

require_cmd() {
  for _c in "$@"; do
    command -v "$_c" >/dev/null 2>&1 || die "missing required command: $_c"
  done
}

require_root_or_capable_chown() {
  if [ "${NAS_ALLOW_NONROOT:-}" = "1" ]; then
    info "NAS_ALLOW_NONROOT=1: skipping root/chown requirement (test only)"
    return 0
  fi
  if [ "$(id -u 2>/dev/null || echo 1)" = "0" ]; then
    return 0
  fi
  die "init/render must run as root so edge/platform materials can be chown'd (L1)"
}

# Soft chown: hard-fail as root; no-op under NAS_ALLOW_NONROOT.
chown_required() {
  _spec=$1
  shift
  if [ "${NAS_ALLOW_NONROOT:-}" = "1" ]; then
    return 0
  fi
  chown "$_spec" "$@" || die "chown $_spec failed"
}

# Parse KEY=VALUE lines only — no shell execution (L3).
load_env_file() {
  _file=$1
  [ ! -L "$_file" ] || die "env file must not be a symlink: $_file"
  [ -f "$_file" ] || die "env file missing: $_file"
  # Prefer owner-restricted files when present on a multi-user NAS.
  if command -v stat >/dev/null 2>&1; then
    _mode=$(stat -c '%a' "$_file" 2>/dev/null || stat -f '%OLp' "$_file" 2>/dev/null || echo "")
    case "$_mode" in
      600|400|640|440|'') ;;
      *) info "warning: $_file mode=$_mode (prefer 0600)" ;;
    esac
  fi
  while IFS= read -r _line || [ -n "$_line" ]; do
    case "$_line" in
      ''|\#*) continue ;;
    esac
    case "$_line" in
      *=*) ;;
      *) die "invalid env line (not KEY=VALUE): $_file" ;;
    esac
    _key=${_line%%=*}
    _val=${_line#*=}
    case "$_key" in
      *[!A-Za-z0-9_]*|'') die "invalid env key in $_file" ;;
    esac
    # Strip optional surrounding single/double quotes.
    case "$_val" in
      \"*\") _val=${_val#\"}; _val=${_val%\"} ;;
      \'*\') _val=${_val#\'}; _val=${_val%\'} ;;
    esac
    # Reject command substitution / expansion markers.
    case "$_val" in
      *'$('*|*'`'*|*'${'*) die "refusing shell expansion in env value: $_key" ;;
    esac
    export "$_key=$_val"
  done <"$_file"
}

# Generated access metadata has no operator configuration authority. Capture and
# validate the entire fixed record before exporting even its first field.
load_nas_access_env() {
  _nas_env_file=$1
  [ -f "$_nas_env_file" ] && [ ! -L "$_nas_env_file" ] || die "invalid derived access environment"
  require_cmd awk
  _nas_env_record=$(LC_ALL=C awk '
    function port(value) {
      return value ~ /^[1-9][0-9]*$/ && length(value) <= 5 && value + 0 <= 65535
    }
    function host(value, labels, count, i) {
      if (length(value) < 1 || length(value) > 253) return 0
      count = split(value, labels, /[.]/)
      for (i = 1; i <= count; i++) {
        if (length(labels[i]) < 1 || length(labels[i]) > 63 || labels[i] !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) return 0
      }
      return 1
    }
    function origin(value, authority, count, parts) {
      if (value !~ /^https?:\/\//) return 0
      authority = value
      sub(/^https?:\/\//, "", authority)
      count = split(authority, parts, ":")
      return (count == 1 || count == 2 && port(parts[2])) && host(parts[1])
    }
    BEGIN {
      count = split("AURIGA_NAS_ISSUER AURIGA_NAS_PORTAL_HOST AURIGA_NAS_ADMIN_HOST AURIGA_NAS_PORTAL_URL AURIGA_NAS_ADMIN_URL AURIGA_NAS_PORTAL_PORT AURIGA_NAS_ADMIN_PORT AURIGA_NAS_PORTAL_TARGET_PORT AURIGA_NAS_ADMIN_TARGET_PORT", keys, " ")
      for (i = 1; i <= count; i++) allowed[keys[i]] = 1
    }
    {
      equal = index($0, "=")
      key = substr($0, 1, equal - 1)
      value = substr($0, equal + 1)
      if (equal < 2 || !(key in allowed) || seen[key]++ || value == "" || NR > 9) { bad = 1; exit 1 }
      if (key ~ /_HOST$/) valid = host(value)
      else if (key ~ /_PORT$/) valid = port(value)
      else valid = origin(value)
      if (!valid) { bad = 1; exit 1 }
      record[NR] = $0
    }
    END {
      if (bad || NR != 9) exit 1
      for (i = 1; i <= 9; i++) if (!(keys[i] in seen)) exit 1
      for (i = 1; i <= 9; i++) print record[i]
    }
  ' "$_nas_env_file") || die "invalid derived access environment"
  while IFS= read -r _nas_env_line; do
    _nas_env_key=${_nas_env_line%%=*}
    case "$_nas_env_key" in
      AURIGA_NAS_ISSUER|AURIGA_NAS_PORTAL_HOST|AURIGA_NAS_ADMIN_HOST|AURIGA_NAS_PORTAL_URL|AURIGA_NAS_ADMIN_URL|AURIGA_NAS_PORTAL_PORT|AURIGA_NAS_ADMIN_PORT|AURIGA_NAS_PORTAL_TARGET_PORT|AURIGA_NAS_ADMIN_TARGET_PORT)
        export "$_nas_env_key=${_nas_env_line#*=}" ;;
      *) die "invalid derived access environment" ;;
    esac
  done <<EOF
$_nas_env_record
EOF
}

load_stack_env() {
  _root=${AURIGA_DATA_ROOT:-}
  _file=""
  if [ -n "$_root" ] && [ -f "$_root/stack.env" ]; then
    _file="$_root/stack.env"
  elif [ -f "$NAS_ROOT/stack.env" ]; then
    _file="$NAS_ROOT/stack.env"
  elif [ -f "$NAS_ROOT/env.example" ] && [ "${NAS_ALLOW_EXAMPLE_ENV:-}" = "1" ]; then
    _file="$NAS_ROOT/env.example"
  else
    die "stack.env not found (set AURIGA_DATA_ROOT or place stack.env under $NAS_ROOT)"
  fi
  # Only the installation file may opt in to mounting the downgrade private key.
  unset AURIGA_RESOURCE_DOWNGRADE_KID AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE
  load_env_file "$_file"
  case "${AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE-false}" in
    true|false) ;;
    *) die 'AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE must be true or false' ;;
  esac
  [ -n "${AURIGA_DATA_ROOT:-}" ] || die "AURIGA_DATA_ROOT is required"
  for _legacy in AURIGA_PORTAL_HOST AURIGA_ADMIN_HOST AURIGA_INSTANCE_PARENT_DOMAIN AURIGA_ISSUER AURIGA_TEAM_ORIGIN AURIGA_TEAM_RP_ID AURIGA_TLS_UPSTREAM AURIGA_SECURE_COOKIES AURIGA_TRUSTED_PROXIES; do
    if env | grep -q "^${_legacy}="; then die "legacy $_legacy is unsupported; migrate to AURIGA_ACCESS_FILE"; fi
  done
  [ -n "${AURIGA_ACCESS_FILE:-}" ] || die "AURIGA_ACCESS_FILE is required"
  case "$AURIGA_ACCESS_FILE" in /*) ;; *) die "AURIGA_ACCESS_FILE must be absolute" ;; esac
  _nas_downgrade_kid=${AURIGA_RESOURCE_DOWNGRADE_KID:-}
  case "$_nas_downgrade_kid" in
    *[!A-Za-z0-9._-]*) die 'invalid resource downgrade signing kid' ;;
  esac
  [ "${#_nas_downgrade_kid}" -le 128 ] || die 'invalid resource downgrade signing kid'
  validate_data_root "$AURIGA_DATA_ROOT"
  case "${AURIGA_INSTALL_MODE:-host}" in
    host) validate_managed_tree ;;
    container)
      [ "${NAS_ALLOW_NONROOT:-}" != 1 ] || die "container installer forbids NAS_ALLOW_NONROOT"
      if [ "${NAS_INSTALLER_ACTIVE:-}" = 1 ]; then validate_managed_tree; fi ;;
    *) die "AURIGA_INSTALL_MODE must be host or container" ;;
  esac
  if [ -f "$AURIGA_DATA_ROOT/config/materials/access.env" ]; then load_nas_access_env "$AURIGA_DATA_ROOT/config/materials/access.env"; fi
  # Ignore operator COMPOSE_PROJECT_NAME — always fixed (M1).
  COMPOSE_PROJECT_NAME=$AURIGA_NAS_PROJECT
  export COMPOSE_PROJECT_NAME
}

validate_managed_tree() {
  # User workspaces may contain symlinks; only these deployment-owned trees are scanned.
  for _rel in config secrets join results enrollment bin socket-share internal-tokens network-tokens collab-tokens data data/agent data/postgres data/nats data/registry; do
    _managed="$AURIGA_DATA_ROOT/$_rel"
    [ ! -L "$_managed" ] || die "managed path is a symlink: $_managed"
  done
  for _rel in config secrets join results enrollment bin socket-share internal-tokens network-tokens; do
    _managed="$AURIGA_DATA_ROOT/$_rel"
    [ -d "$_managed" ] || continue
    _links=$(find "$_managed" -type l -print) || die "cannot inspect managed tree: $_managed"
    [ -z "$_links" ] || die "symlink inside managed tree: $_managed"
  done
}

validate_ingress_ancestors() {
  [ "${NAS_ALLOW_NONROOT:-}" != "1" ] || return 0
  _ancestor="$AURIGA_DATA_ROOT/socket-share"
  while :; do
    [ -d "$_ancestor" ] && [ ! -L "$_ancestor" ] || die "unsafe ingress ancestor: $_ancestor"
    _owner=$(stat -c '%u' "$_ancestor") || die "cannot inspect ingress owner"
    _mode=$(stat -c '%a' "$_ancestor") || die "cannot inspect ingress mode"
    [ "$_owner" = 0 ] || die "ingress ancestor must be root-owned: $_ancestor"
    case "$_mode" in ''|*[!0-7]*) die "invalid ingress ancestor mode" ;; esac
    if [ "$((0$_mode & 022))" -ne 0 ]; then
      # Root-owned sticky /tmp is allowed only above our private parent.
      [ "$_ancestor" != "$AURIGA_DATA_ROOT/socket-share" ] && [ "$((0$_mode & 01000))" -ne 0 ] \
        || die "ingress ancestor is writable by group/others: $_ancestor (choose a private root; do not loosen permissions)"
    fi
    [ "$_ancestor" != / ] || break
    _ancestor=$(dirname -- "$_ancestor")
  done
}

prepare_socket_parent() {
  _socket_parent="$AURIGA_DATA_ROOT/socket-share"
  [ ! -L "$_socket_parent" ] || die "socket-share must not be a symlink"
  mkdir -p "$_socket_parent"
  chown_required 0:65532 "$_socket_parent"
  chmod 0750 "$_socket_parent" || die "chmod socket-share failed"
  validate_ingress_ancestors
  # Never precreate/mount the leaf: the agent publishes ingress/ by atomic rename.
}

# M3: absolute, no .., no //, no /./, depth >= 3, last component auriga-*, no symlinks on path.
validate_data_root() {
  _root=$1
  [ -n "$_root" ] || die "AURIGA_DATA_ROOT empty"
  case "$_root" in
    /*) ;;
    *) die "AURIGA_DATA_ROOT must be absolute" ;;
  esac
  case "$_root" in
    *..*|*"//"*|*"/./"*|*"/."|*"/. ") die "AURIGA_DATA_ROOT rejects .. // /. segments" ;;
  esac
  case "$_root" in
    /|/share|/var|/tmp|/home|/root|/usr|/etc|/opt) die "AURIGA_DATA_ROOT too shallow or system path: $_root" ;;
  esac
  # At least three components: /a/b/auriga-x
  _depth=0
  _rest=$_root
  while [ -n "$_rest" ] && [ "$_rest" != "/" ]; do
    _depth=$((_depth + 1))
    _rest=$(dirname -- "$_rest")
    [ "$_depth" -gt 20 ] && break
  done
  [ "$_depth" -ge 3 ] || die "AURIGA_DATA_ROOT needs >= 3 path components (got $_depth): $_root"
  _base=$(basename -- "$_root")
  case "$_base" in
    auriga-*) ;;
    *) die "AURIGA_DATA_ROOT basename must start with auriga- (got $_base)" ;;
  esac
  # Reject symlinks along the path (existing components only).
  _check=$_root
  while [ -n "$_check" ] && [ "$_check" != "/" ]; do
    if [ -L "$_check" ]; then
      die "AURIGA_DATA_ROOT path component is a symlink: $_check"
    fi
    _check=$(dirname -- "$_check")
  done
}

compose_cmd() {
  if docker compose version >/dev/null 2>&1; then
    printf '%s\n' "docker compose"
  elif command -v docker-compose >/dev/null 2>&1; then
    printf '%s\n' "docker-compose"
  else
    die "docker compose not available"
  fi
}

runtime_directory() {
  if [ ! -e "$AURIGA_DATA_ROOT/config/runtime-source" ] && [ ! -L "$AURIGA_DATA_ROOT/config/runtime-source" ]; then
    printf '%s' "$AURIGA_DATA_ROOT/config/materials"
    return
  fi
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    sh "$NAS_ROOT/scripts/installer.sh" runtime-path
  else
    "$(bootstrap_binary)" runtime-upgrade -action path -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/runtime-source"
  fi
}

materials_upgrade() (
  _materials_action=$1
  _materials_expected=${2:-}
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    if [ -n "$_materials_expected" ]; then
      sh "$NAS_ROOT/scripts/installer.sh" "materials-$_materials_action" "$_materials_expected"
    else
      sh "$NAS_ROOT/scripts/installer.sh" "materials-$_materials_action"
    fi
  else
    set -- -action "$_materials_action" -base "$AURIGA_DATA_ROOT/config/materials" -out "$AURIGA_DATA_ROOT/config/materials-upgrades" -access-file "$AURIGA_ACCESS_FILE"
    [ -z "$_materials_expected" ] || set -- "$@" -expected-base-sha256 "$_materials_expected"
    "$(bootstrap_binary)" materials-upgrade "$@"
  fi
)

bifrost_directory() {
  if [ -e "$AURIGA_DATA_ROOT/config/materials-upgrades" ] || [ -L "$AURIGA_DATA_ROOT/config/materials-upgrades" ]; then
    materials_upgrade path
  else
    printf '%s' "$AURIGA_DATA_ROOT/config/materials"
  fi
}

write_bifrost_override() {
  _bifrost_enabled=$1
  case "$_bifrost_enabled" in 0) return ;; 1) ;; *) die 'invalid materials Compose decision' ;; esac
  _bifrost_yaml=$(printf '%s' "$AURIGA_DATA_ROOT/config/bifrost" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  cat <<EOF
services:
  edge:
    volumes:
      - '$_bifrost_yaml/edge.config.json:/etc/auriga/edge.config.json:ro'
  ai-relay:
    volumes:
      - '$_bifrost_yaml/bifrost-runtime.json:/etc/auriga/bifrost-runtime.json:ro'
EOF
}

write_runtime_override() {
  _runtime_path=$1
  case "$_runtime_path" in
    "$AURIGA_DATA_ROOT/config/materials") return ;;
    "$AURIGA_DATA_ROOT/config/runtime-source/s-"*) ;;
    *) die 'invalid privileged runtime path' ;;
  esac
  _runtime_yaml=$(printf '%s' "$_runtime_path" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  cat <<EOF
services:
  platform:
    volumes:
      - '$_runtime_yaml/templates:/etc/auriga/templates:ro'
      - '$_runtime_yaml/runtime-keys:/etc/auriga/runtime-keys:ro'
  agent:
    volumes:
      - '$_runtime_yaml/agent-policy.yaml:/etc/auriga/agent-policy.yaml:ro'
      - '$_runtime_yaml/runtime-proofs:/etc/auriga/runtime-proofs:ro'
EOF
}

write_collab_rotation_override() {
  _rotation_path=$1
  [ -n "$_rotation_path" ] || return 0
  _rotation_version=${_rotation_path##*/}
  case "$_rotation_version" in ''|*[!0-9]*|0*) die 'invalid privileged collab version' ;; esac
  [ "$_rotation_path" = "$AURIGA_DATA_ROOT/config/collab-operations/installs/$_rotation_version" ] \
    || die 'invalid privileged collab path'
  _rotation_yaml=$(printf '%s' "$_rotation_path" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  cat <<EOF
services:
  collab:
    volumes:
      - '$_rotation_yaml/config:/etc/auriga/collab:ro'
  network:
    volumes:
      - '$_rotation_yaml/network/protocol.key:/etc/auriga/network/protocol.key:ro'
EOF
}

# Starting message consumers requires a checked snapshot. Stops/config/core up
# retain the service definitions even when a publisher currently owns the lock.
collab_snapshot_required() {
  _snapshot_up=0; _snapshot_message=0
  for _snapshot_arg do
    case "$_snapshot_arg" in
      up) _snapshot_up=1 ;;
      collab-network|collab|collab-db|network|network-broker) _snapshot_message=1 ;;
    esac
  done
  [ "$_snapshot_up" = 1 ] && [ "$_snapshot_message" = 1 ]
}

# Identity provisioning is a core dependency even when message rendering fails.
# Reuse only the byte-exact static installation bound by the activation receipt;
# never admit a rejected projection or turn message readiness into authentication.
managed_identity_available() (
  _identity_source="$AURIGA_DATA_ROOT/config/collab-source"
  _identity_runtime="$AURIGA_DATA_ROOT/config/collab-runtime"
  [ -f "$_identity_source/activation.receipt" ] || return 1
  if [ -f "$_identity_source/msgnet-v2.marker" ]; then
    "$(bootstrap_binary)" collab-v2 -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$_identity_source" -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" -check >&2 || return 1
  else
    "$(bootstrap_binary)" collab -base "$AURIGA_DATA_ROOT/config/materials" \
      -out "$_identity_source" -public-origin "${AURIGA_COLLAB_PUBLIC_ORIGIN:-}" -check >&2 || return 1
  fi
  for _identity_dir in "$_identity_runtime" "$_identity_runtime/platform"; do
    [ -d "$_identity_dir" ] && [ ! -L "$_identity_dir" ] || return 1
  done
  [ "$(stat -c '%u:%g:%a' "$_identity_runtime")" = 0:0:700 ] || return 1
  [ "$(stat -c '%u:%g:%a' "$_identity_runtime/platform")" = 10001:10001:700 ] || return 1
  _identity_file="$_identity_runtime/platform/managed-network.json"
  [ -f "$_identity_file" ] && [ ! -L "$_identity_file" ] \
    && [ "$(stat -c '%u:%g:%a:%h' "$_identity_file")" = 10001:10001:600:1 ] || return 1
  cmp -s "$_identity_source/network-platform/managed-network.json" "$_identity_file"
)

collab_is_v2() {
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ] && [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
    [ "$(sh "$NAS_ROOT/scripts/installer.sh" collab-mode 2>/dev/null || printf 'none')" = v2 ]
  else
    [ -f "$AURIGA_DATA_ROOT/config/collab-source/msgnet-v2.marker" ]
  fi
}

message_network_site_mode() {
  python3 - "$AURIGA_DATA_ROOT/config/message-network/intent.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding="utf-8") as file:
    intent = json.load(file)
if intent.get("maintenanceOffline"):
    print("maintenance")
elif intent.get("enabledConfigured") and not intent.get("enabled"):
    print("disabled")
else:
    print("enabled")
PY
}

run_compose() (
  _shared_phase=
  case "${1:-}" in
    __shared_replay_nats_prepare|__shared_replay_nats_final)
      [ "$#" = 1 ] || die 'fixed replay Compose operation accepts no arguments'
      _shared_phase=$1
      set -- --env-file "$AURIGA_DATA_ROOT/stack.env" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 120 nats ;;
  esac
  case "${AURIGA_ONECLICK_PUBLISH:-false}" in
    true) set -- -f "$NAS_ROOT/oneclick-compose.yml" "$@" ;;
    false) ;;
    *) die 'AURIGA_ONECLICK_PUBLISH must be true or false' ;;
  esac
  case "${AURIGA_COLLAB_TLS_ENABLED:-false}" in
    true) set -- -f "$NAS_ROOT/collab-tls-compose.yml" "$@" ;;
    false) ;;
    *) die 'AURIGA_COLLAB_TLS_ENABLED must be true or false' ;;
  esac
  if [ -n "${AURIGA_RESOURCE_DOWNGRADE_KID:-}" ]; then
    set -- -f "$NAS_ROOT/resource-downgrade-compose.yml" "$@"
  fi
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
    NAS_SHARED_COMPOSE_PHASE=$_shared_phase container_compose "$@"
    return
  fi
  _cc=$(compose_cmd)
  _runtime_private=$(installer_private_dir runtime-compose)
  trap 'rm -rf -- "$_runtime_private"' EXIT
  if cloud_agents_present && ! shared_compose_stopping "$@"; then
    _cloud_root=$("$(bootstrap_binary)" cloud-agents "$AURIGA_DATA_ROOT") || die 'cloud agent registration rejected'
    write_cloud_agents_override "$_cloud_root" >"$_runtime_private/cloud-agents.yml"
    set -- -f "$_runtime_private/cloud-agents.yml" "$@"
  fi
  _collab=0
  if [ "${NAS_COLLAB_CONFIG_DEGRADED:-0}" != 1 ] && [ -f "$AURIGA_DATA_ROOT/config/collab-source/activation.receipt" ]; then
    _collab=1
  fi
  if shared_present && ! shared_compose_stopping "$@"; then
    _shared_path=$(shared_action project "$_collab")
    _shared_prepare=
    case "$_shared_phase" in
      __shared_replay_nats_prepare) _shared_prepare=$(shared_replay_action prepare-path) ;;
      __shared_replay_nats_final) ;;
      '') if shared_compose_needs_ready "$@"; then shared_replay_action check; fi ;;
      *) die 'invalid shared Compose phase' ;;
    esac
    write_shared_override "$_shared_path" "$_shared_prepare" '' "$_collab" >"$_runtime_private/shared.yml"
    set -- -f "$NAS_ROOT/shared-runtime-compose.yml" -f "$_runtime_private/shared.yml" "$@"
  elif [ -n "$_shared_phase" ]; then die 'shared installation absent'; fi
  if [ -e "$AURIGA_DATA_ROOT/config/materials-upgrades" ] || [ -L "$AURIGA_DATA_ROOT/config/materials-upgrades" ]; then
    materials_upgrade check
    write_bifrost_override 1 >"$_runtime_private/bifrost.yml"
    set -- -f "$_runtime_private/bifrost.yml" "$@"
  fi
  _runtime=$(runtime_directory)
  write_runtime_override "$_runtime" >"$_runtime_private/runtime.yml"
  _rotation=
  _collab_available=1
  if [ "${NAS_COLLAB_CONFIG_DEGRADED:-0}" = 1 ]; then
    _collab_available=0
  elif [ -f "$AURIGA_DATA_ROOT/config/collab-source/msgnet-v2.marker" ]; then
    # A migrated site's v1 operations remain immutable historical evidence.
    _rotation=
  elif [ -e "$AURIGA_DATA_ROOT/config/collab-operations" ] || [ -L "$AURIGA_DATA_ROOT/config/collab-operations" ]; then
    if ! _rotation=$("$(bootstrap_binary)" collab-rotation path -data "$AURIGA_DATA_ROOT" -recipe "$NAS_ROOT"); then
      _collab_available=0
      printf '%s\n' 'message_network=degraded rotation_snapshot_unavailable; core Compose remains available' >&2
    fi
  fi
  if [ "$_collab_available" = 0 ] && collab_snapshot_required "$@"; then
    printf '%s\n' 'message_network=degraded refusing message startup without a checked rotation snapshot' >&2
    return 1
  fi
  write_collab_rotation_override "$_rotation" >"$_runtime_private/rotation.yml"
  if [ -s "$_runtime_private/rotation.yml" ]; then set -- -f "$_runtime_private/rotation.yml" "$@"; fi
  if [ -s "$_runtime_private/runtime.yml" ]; then set -- -f "$_runtime_private/runtime.yml" "$@"; fi
  if [ "${NAS_COLLAB_CONFIG_DEGRADED:-0}" != 1 ]; then
    if [ "$_collab" = 1 ]; then
      if [ -f "$AURIGA_DATA_ROOT/config/collab-source/msgnet-v2.marker" ]; then
        set -- -f "$NAS_ROOT/collab-v2-compose.yml" "$@"
      fi
      set -- -f "$NAS_ROOT/collab-compose.yml" "$@"
    fi
    case "${AURIGA_COLLAB_RENEW_ENABLED:-false}" in
      true) if [ "${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}" != 1 ] && [ ! -f "$AURIGA_DATA_ROOT/config/collab-source/msgnet-v2.marker" ]; then set -- --profile collab-renew "$@"; fi ;;
      false) ;;
      *) printf '%s\n' 'message_network=degraded invalid collab renewal flag' >&2
         if collab_snapshot_required "$@"; then return 1; fi ;;
    esac
  elif managed_identity_available; then
    set -- -f "$NAS_ROOT/managed-identity-compose.yml" "$@"
  fi
  # shellcheck disable=SC2086
  env AURIGA_DATA_ROOT="$AURIGA_DATA_ROOT" \
    COMPOSE_PROJECT_NAME="$AURIGA_NAS_PROJECT" \
    $_cc -f "$NAS_ROOT/docker-compose.yml" -p "$AURIGA_NAS_PROJECT" "$@"
)

# A subshell owns the private copies and trap, including on Compose failure.
container_compose() (
  umask 077
  _private=$(installer_private_dir compose)
  trap 'rm -rf -- "$_private"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  sh "$NAS_ROOT/scripts/installer.sh" export-env >"$_private/env.tar"
  tar -xf "$_private/env.tar" -C "$_private" --no-same-owner
  rm -f "$_private/env.tar"
  chmod 0600 "$_private/"*.env
  _yaml_private=$(printf '%s' "$_private" | sed -e "s/'/''/g" -e 's/\$/$$/g')
  cat >"$_private/override.yml" <<EOF
services:
  platform:
    env_file: !override
      - path: '$_yaml_private/platform.env'
        required: true
  edge:
    env_file: !override
      - path: '$_yaml_private/edge.env'
        required: true
  agent:
    env_file: !override
      - path: '$_yaml_private/agent.env'
        required: true
  audit-db-prepare:
    env_file: !override
      - path: '$_yaml_private/audit-db.env'
        required: true
  bifrost:
    env_file: !override
      - path: '$_yaml_private/bifrost-audit.env'
        required: true
EOF
  _cc=$(compose_cmd)
  if ! shared_compose_stopping "$@"; then
    if cloud_agents_present; then
      [ -s "$_private/cloud-agents.path" ] || die 'missing privileged cloud agent decision'
      _cloud_root=$(cat "$_private/cloud-agents.path")
      write_cloud_agents_override "$_cloud_root" >"$_private/cloud-agents.yml"
      set -- -f "$_private/cloud-agents.yml" "$@"
    elif [ -s "$_private/cloud-agents.path" ]; then
      die 'cloud agent registration changed during export'
    fi
  fi
  _shared_path=$(cat "$_private/shared.path")
  _shared_ready=$(cat "$_private/shared.ready")
  _collab=$(cat "$_private/collab.enabled")
  case "$_collab" in
    0|1) ;;
    *) die 'invalid privileged collab Compose decision' ;;
  esac
  case "$_shared_ready" in
    0|1) ;;
    2) shared_compose_stopping "$@" || die 'shared installation rejected; refusing a personal-pool fallback' ;;
    *) die 'invalid privileged shared readiness decision' ;;
  esac
  if [ -n "$_shared_path" ] && ! shared_compose_stopping "$@"; then
    _shared_prepare=
    case "${NAS_SHARED_COMPOSE_PHASE:-}" in
      __shared_replay_nats_prepare) _shared_prepare=$(sh "$NAS_ROOT/scripts/installer.sh" shared-replay-prepare-path) ;;
      __shared_replay_nats_final) ;;
      '') if shared_compose_needs_ready "$@"; then [ "$_shared_ready" = 1 ] || die 'shared replay preparation or final revocation incomplete'; fi ;;
      *) die 'invalid shared Compose phase' ;;
    esac
    [ -s "$_private/shared-ai-relay.env" ] || die 'shared ai-relay DSN env absent; re-run render.sh'
    write_shared_override "$_shared_path" "$_shared_prepare" "$_private/shared-ai-relay.env" "$_collab" >"$_private/shared.yml"
    set -- -f "$NAS_ROOT/shared-runtime-compose.yml" -f "$_private/shared.yml" "$@"
  elif [ -n "${NAS_SHARED_COMPOSE_PHASE:-}" ]; then die 'shared installation absent'; fi
  write_bifrost_override "$(cat "$_private/bifrost.enabled")" >"$_private/bifrost.yml"
  if [ -s "$_private/bifrost.yml" ]; then set -- -f "$_private/bifrost.yml" "$@"; fi
  _runtime=$(cat "$_private/runtime.path")
  _rotation=$(cat "$_private/collab.rotation.path")
  case "$(cat "$_private/collab.rotation.available")" in
    1) ;;
    0) if collab_snapshot_required "$@"; then
         printf '%s\n' 'message_network=degraded refusing message startup without a checked rotation snapshot' >&2
         return 1
       fi ;;
    *) die 'invalid privileged rotation availability decision' ;;
  esac
  write_collab_rotation_override "$_rotation" >"$_private/rotation.yml"
  if [ -s "$_private/rotation.yml" ]; then set -- -f "$_private/rotation.yml" "$@"; fi
  write_runtime_override "$_runtime" >"$_private/runtime.yml"
  if [ -s "$_private/runtime.yml" ]; then set -- -f "$_private/runtime.yml" "$@"; fi
  _collab_v2=$(cat "$_private/collab.v2")
  case "$_collab_v2" in
    0|1) ;;
    *) die 'invalid privileged collab v2 decision' ;;
  esac
  case "$_collab" in
    1) if [ "$_collab_v2" = 1 ]; then set -- -f "$NAS_ROOT/collab-v2-compose.yml" "$@"; fi
       set -- -f "$NAS_ROOT/collab-compose.yml" "$@" ;;
    0) # Rejected projections never enter core up, but fixed service names
       # must remain available for shutdown even when the source check failed.
       for _arg do
         case "$_arg" in stop|down)
           _collab=1
           if [ "$_collab_v2" = 1 ]; then set -- -f "$NAS_ROOT/collab-v2-compose.yml" "$@"; fi
           set -- -f "$NAS_ROOT/collab-compose.yml" "$@"
           break
           ;;
         esac
       done ;;
    *) die 'invalid privileged collab Compose decision' ;;
  esac
  case "$(cat "$_private/managed.identity.enabled")" in
    1) if [ "$_collab" = 0 ]; then set -- -f "$NAS_ROOT/managed-identity-compose.yml" "$@"; fi ;;
    0) ;;
    *) die 'invalid privileged managed identity decision' ;;
  esac
  if [ "$_collab" = 1 ]; then
    case "${AURIGA_COLLAB_RENEW_ENABLED:-false}" in
      true) if [ "${AURIGA_MESSAGE_NETWORK_OFFLINE:-0}" != 1 ] && [ "$_collab_v2" = 0 ]; then set -- --profile collab-renew "$@"; fi ;;
      false) ;;
      *) printf '%s\n' 'message_network=degraded invalid collab renewal flag' >&2
         if collab_snapshot_required "$@"; then return 1; fi ;;
    esac
  fi
  # Only the fixed main file and generated env_file override have authority.
  # shellcheck disable=SC2086
  env COMPOSE_PROJECT_NAME="$AURIGA_NAS_PROJECT" $_cc \
    -f "$NAS_ROOT/docker-compose.yml" -f "$_private/override.yml" \
    -p "$AURIGA_NAS_PROJECT" "$@"
)

# The shared host /tmp may lack sticky bit. Only the operator-managed immediate
# install parent is used for private host files; never chmod a shared ancestor.
installer_private_dir() (
  _parent=$(dirname -- "$AURIGA_DATA_ROOT")
  [ -d "$_parent" ] && [ ! -L "$_parent" ] && [ "$(readlink -f -- "$_parent")" = "$_parent" ] \
    || die 'installer temporary parent must be a canonical real directory'
  _owner=$(stat -c '%u' "$_parent")
  _mode=$(stat -c '%a' "$_parent")
  [ "$_owner" = 0 ] || [ "$_owner" = "$(id -u)" ] || die 'installer temporary parent must belong to operator or root'
  case "$_mode" in ''|*[!0-7]*) die 'invalid installer temporary parent mode' ;; esac
  [ "$((0$_mode & 022))" = 0 ] || die 'installer temporary parent must not be group/other writable'
  umask 077
  mktemp -d "$_parent/.auriga-$1.XXXXXX"
)

# True if this compose project already has running containers (H4).
project_is_running() {
  command -v docker >/dev/null 2>&1 || return 1
  _n=$(docker ps -q --filter "label=com.docker.compose.project=${AURIGA_NAS_PROJECT}" 2>/dev/null | wc -l | tr -d ' ')
  [ "${_n:-0}" -gt 0 ]
}

# Port busy on host, ignoring listeners owned by this compose project (H4).
host_port_busy_foreign() {
  _port=$1
  host_port_busy "$_port" || return 1
  _port_owners=$(docker ps -q --no-trunc --filter "publish=$_port" 2>/dev/null) || return 0
  [ -n "$_port_owners" ] || return 0
  for _port_owner in $_port_owners; do
    _project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$_port_owner" 2>/dev/null) || return 0
    [ "$_project" = "$AURIGA_NAS_PROJECT" ] || return 0
    _bindings=$(docker inspect -f '{{range .NetworkSettings.Ports}}{{range .}}{{printf "%s %s\n" .HostIp .HostPort}}{{end}}{{end}}' "$_port_owner" 2>/dev/null) || return 0
    printf '%s\n' "$_bindings" | awk -v port="$_port" '$1 == "127.0.0.1" && $2 == port {found=1} END {exit !found}' || return 0
  done
  return 1
}

host_port_busy() {
  _port=$1
  if command -v ss >/dev/null 2>&1; then
    ss -lnt 2>/dev/null | grep -E ":${_port}([[:space:]]|$)" >/dev/null 2>&1
    return $?
  fi
  if command -v netstat >/dev/null 2>&1; then
    netstat -lnt 2>/dev/null | awk -v wanted="$_port" '
      $1 ~ /^tcp/ && $NF == "LISTEN" {
        count = split($4, address, ":")
        if (address[count] == wanted) found = 1
      }
      END { exit !found }
    '
    return $?
  fi
  die "need ss or netstat to check host ports"
}

# Image ref: local id sha256:… or registry@sha256:… (H5). Returns 0/1 (does not exit).
validate_image_ref() {
  _img=$1
  case "$_img" in
    sha256:[a-fA-F0-9][a-fA-F0-9]*) return 0 ;;
    *@sha256:[a-fA-F0-9][a-fA-F0-9]*) return 0 ;;
    *)
      printf 'invalid image ref (need sha256:<id> or name@sha256:<digest>): %s\n' "$_img" >&2
      return 1
      ;;
  esac
}

rand_alnum() {
  _n=${1:-32}
  _out=""
  if command -v openssl >/dev/null 2>&1; then
    _out=$(openssl rand -base64 "$_n" 2>/dev/null | tr -d '\n/+=' | cut -c1-"$_n") || _out=""
  else
    _out=$(dd if=/dev/urandom bs="$_n" count=1 2>/dev/null | od -An -tx1 | tr -d ' \n' | cut -c1-"$_n") || _out=""
  fi
  if [ -z "$_out" ] || [ "${#_out}" -lt "$_n" ]; then
    die "rand_alnum failed to produce $_n characters (openssl/urandom error)"
  fi
  printf '%s' "$_out"
}

chmod_strict() {
  _mode=$1
  shift
  for _f in "$@"; do
    [ -e "$_f" ] || continue
    chmod "$_mode" "$_f" || die "chmod $_mode failed: $_f"
  done
}

refuse_secret_overwrite() {
  _file=$1
  if [ -e "$_file" ]; then
    die "refusing to overwrite existing secret/config: $_file (remove manually only after backup)"
  fi
}

marker_path() {
  printf '%s\n' "${AURIGA_DATA_ROOT}/.auriga-initialized"
}

release_marker_path() {
  # Release marker lives next to the loaded bundle, not inventing a data root (M3b).
  printf '%s\n' "${AURIGA_RELEASE_DIR:-$NAS_ROOT}/.auriga-release"
}

dir_is_empty() {
  _d=$1
  [ -d "$_d" ] || return 0
  # shellcheck disable=SC2010
  _any=$(ls -A "$_d" 2>/dev/null | head -n 1 || true)
  [ -z "$_any" ]
}

# IPv4 dotted-quad in CIDR (L4) — simple /8 /16 /24 /32 check.
ipv4_in_cidr() {
  _ip=$1
  _cidr=$2
  _net=${_cidr%/*}
  _bits=${_cidr#*/}
  case "$_bits" in
    ''|*[!0-9]*) return 1 ;;
  esac
  _ipn=$(ipv4_to_int "$_ip") || return 1
  _netn=$(ipv4_to_int "$_net") || return 1
  _mask=$(( 0xFFFFFFFF << (32 - _bits) & 0xFFFFFFFF ))
  [ $((_ipn & _mask)) -eq $((_netn & _mask)) ]
}

ipv4_to_int() {
  _a=$1
  oldifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- $_a
  IFS=$oldifs
  [ "$#" -eq 4 ] || return 1
  printf '%s' $(( ($1 << 24) + ($2 << 16) + ($3 << 8) + $4 ))
}

bootstrap_binary() {
  if [ -n "${AURIGA_NAS_BOOTSTRAP_BINARY:-}" ]; then
    [ -f "$AURIGA_NAS_BOOTSTRAP_BINARY" ] && [ -x "$AURIGA_NAS_BOOTSTRAP_BINARY" ] || die "explicit prebuilt bootstrap unavailable"
    printf '%s\n' "$AURIGA_NAS_BOOTSTRAP_BINARY"; return
  fi
  if [ -x "$NAS_ROOT/bin/auriga-nas-bootstrap" ]; then printf '%s\n' "$NAS_ROOT/bin/auriga-nas-bootstrap"
  elif [ -x "$AURIGA_DATA_ROOT/bin/auriga-nas-bootstrap" ]; then printf '%s\n' "$AURIGA_DATA_ROOT/bin/auriga-nas-bootstrap"
  else die "prebuilt auriga-nas-bootstrap is required; verify bundle checksums and restore its executable bit (NAS does not compile)"; fi
}

validate_nas_access() {
  _boot=$(bootstrap_binary)
  "$_boot" -validate-access -access-file "$AURIGA_ACCESS_FILE" \
    -edge-peer-ip "${AURIGA_INTERNAL_EDGE_IP:?}" -internal-subnet "${AURIGA_INTERNAL_SUBNET:?}" \
    -lan-ip "${AURIGA_EDGE_LAN_IP:?}" -lan-subnet "${AURIGA_LAN_SUBNET:?}" \
    -registry-port "${AURIGA_HOST_PUBLISH_REGISTRY:-15000}" \
    -instance-max-memory-mb "${AURIGA_INSTANCE_MAX_MEMORY_MB-512}" \
    -runtime-bundle "${AURIGA_RUNTIME_BUNDLE-}" -runtime-root "${AURIGA_RUNTIME_ROOT-}" \
    -runtime-image "${AURIGA_RUNTIME_IMAGE-}" \
    -https-cert-file "${AURIGA_HTTPS_CERT_FILE-}" -https-key-file "${AURIGA_HTTPS_KEY_FILE-}"
}

bootstrap_nas_materials() {
  if [ -e "$AURIGA_DATA_ROOT/config/materials-upgrades" ] || [ -L "$AURIGA_DATA_ROOT/config/materials-upgrades" ]; then
    # Explicit additive activation verifies the original byte seal, rather than
    # feeding a legacy installation to the new first-install generator.
    materials_upgrade check
    return
  fi
  _boot=$(bootstrap_binary)
  (umask 022; "$_boot" -out "$AURIGA_DATA_ROOT/config/materials" -access-file "$AURIGA_ACCESS_FILE" \
    -edge-peer-ip "${AURIGA_INTERNAL_EDGE_IP:?}" -internal-subnet "${AURIGA_INTERNAL_SUBNET:?}" \
    -lan-ip "${AURIGA_EDGE_LAN_IP:?}" -lan-subnet "${AURIGA_LAN_SUBNET:?}" \
    -registry-port "${AURIGA_HOST_PUBLISH_REGISTRY:-15000}" \
    -instance-max-memory-mb "${AURIGA_INSTANCE_MAX_MEMORY_MB-512}" \
    -runtime-bundle "${AURIGA_RUNTIME_BUNDLE-}" -runtime-root "${AURIGA_RUNTIME_ROOT-}" \
    -runtime-image "${AURIGA_RUNTIME_IMAGE-}" \
    -https-cert-file "${AURIGA_HTTPS_CERT_FILE-}" -https-key-file "${AURIGA_HTTPS_KEY_FILE-}")
}

install_bifrost_materials() (
  # A private runtime directory holds leaf bind sources. Installation originals
  # stay uid10001/0600, independent of service readers and receipt validation.
  _source_dir="$(bifrost_directory)/bifrost"
  _runtime_dir="$AURIGA_DATA_ROOT/config/bifrost"
  [ -d "$_source_dir" ] && [ ! -L "$_source_dir" ] || die "invalid Bifrost source directory"
  if [ -e "$_runtime_dir" ] || [ -L "$_runtime_dir" ]; then
    [ -d "$_runtime_dir" ] && [ ! -L "$_runtime_dir" ] || die "invalid Bifrost runtime directory"
    [ "$(stat -c '%u:%g:%a' "$_runtime_dir")" = '0:0:700' ] || die "invalid Bifrost runtime directory metadata"
  else
    (umask 077; mkdir "$_runtime_dir")
    chown_required 0:0 "$_runtime_dir"
    chmod 0700 "$_runtime_dir"
  fi
  for _name in admin_password member_password encryption_key pg_password pg_migration_password; do
    case "$_name" in
      encryption_key) _owner=10001:10003 ;;
      admin_password) _owner=10001:10005 ;;
        member_password) _owner=10001:10006 ;;
      pg_password|pg_migration_password) _owner=999:999 ;;
    esac
    _source="$_source_dir/$_name"; _target="$_runtime_dir/$_name"
    [ -f "$_source" ] && [ ! -L "$_source" ] && [ "$(stat -c '%h' "$_source")" = 1 ] || die "invalid Bifrost source leaf"
    if [ -e "$_target" ] || [ -L "$_target" ]; then
      [ -f "$_target" ] && [ ! -L "$_target" ] || die "invalid Bifrost runtime leaf"
      [ "$(stat -c '%u:%g:%a:%h' "$_target")" = "$_owner:640:1" ] || die "invalid Bifrost runtime leaf metadata"
      cmp -s "$_source" "$_target" || die "Bifrost runtime secret changed; refusing rotation"
    else
      _temporary=$(umask 077; mktemp "$_runtime_dir/.install.XXXXXX")
      trap 'rm -f -- "$_temporary"' EXIT
      cat "$_source" >"$_temporary"
      chown_required "$_owner" "$_temporary"
      chmod 0640 "$_temporary"
      mv -T "$_temporary" "$_target"
      trap - EXIT
    fi
  done
)

install_edge_material() {
  _source=$1; _target=$2; _mode=$3
  if [ -e "$_target" ] || [ -L "$_target" ]; then
    [ -f "$_target" ] && [ ! -L "$_target" ] || die "invalid existing edge leaf"
    [ "$(stat -c '%u:%g:%a:%h' "$_target")" = "65532:65532:$_mode:1" ] || die "invalid existing edge leaf metadata; refusing repair"
    cmp -s "$_source" "$_target" || die "existing edge leaf differs; refusing rotation"
    return
  fi
  _temporary=$(umask 077; mktemp "$AURIGA_DATA_ROOT/config/pki-edge/.install.XXXXXX")
  cat "$_source" >"$_temporary"
  chown_required 65532:65532 "$_temporary"
  chmod "0$_mode" "$_temporary"
  mv -T "$_temporary" "$_target"
}

install_network_presence_materials() (
  _presence_source="$AURIGA_DATA_ROOT/config/materials/network"
  for _leaf in edge-presence.pem edge-presence.key edge-presence.password; do
    if [ ! -e "$_presence_source/$_leaf" ] && [ ! -L "$_presence_source/$_leaf" ]; then
      info 'device_presence=disabled reason=missing_optional_materials'
      return 0
    fi
  done
  for _leaf in edge-presence.pem edge-presence.key edge-presence.password; do
    [ -f "$_presence_source/$_leaf" ] && [ ! -L "$_presence_source/$_leaf" ] && [ "$(stat -c '%h' "$_presence_source/$_leaf")" = 1 ] \
      || die 'invalid device presence source'
  done
  install_edge_material "$_presence_source/edge-presence.pem" "$AURIGA_DATA_ROOT/config/pki-edge/network-presence.pem" 644
  install_edge_material "$_presence_source/edge-presence.key" "$AURIGA_DATA_ROOT/config/pki-edge/network-presence.key" 600
  install_edge_material "$_presence_source/edge-presence.password" "$AURIGA_DATA_ROOT/config/pki-edge/network-presence.password" 600
)

append_csv_unique() {
  _csv_cur=$1
  _csv_add=$2
  [ -n "$_csv_add" ] || { printf '%s' "$_csv_cur"; return; }
  if [ -z "$_csv_cur" ]; then
    printf '%s' "$_csv_add"
    return
  fi
  case ",$_csv_cur," in
    *",$_csv_add,"*) printf '%s' "$_csv_cur" ;;
    *) printf '%s,%s' "$_csv_cur" "$_csv_add" ;;
  esac
}

remove_csv_entry() {
  _csv_cur=$1
  _csv_rm=$2
  [ -n "$_csv_cur" ] || return 0
  [ -n "$_csv_rm" ] || { printf '%s' "$_csv_cur"; return; }
  awk -v rm="$_csv_rm" '
    BEGIN { FS = ","; OFS = "," }
    {
      out = ""
      for (i = 1; i <= NF; i++) {
        if ($i == "" || $i == rm) continue
        out = (out == "" ? $i : out "," $i)
      }
      printf "%s", out
    }
  ' <<EOF
$_csv_cur
EOF
}

update_collab_tls_stack_env() (
  _tls_ip=$1
  _tls_port=$2
  _tls_internal_ip=$3
  [ -n "$_tls_internal_ip" ] || die 'collab TLS fixed internal IP required'
  if [ "$_tls_port" = 443 ]; then
    _tls_host_port="$_tls_ip"
    _tls_origin="https://$_tls_ip"
  else
    _tls_host_port="$_tls_ip:$_tls_port"
    _tls_origin="https://$_tls_host_port"
  fi
  # Prefer an existing non-empty bind IP (stack.env or operator override) so NAT/EIP
  # hosts can keep 0.0.0.0 / private NIC addresses across setup-collab-tls reruns.
  _bind_ip=${AURIGA_COLLAB_TLS_BIND_IP:-$_tls_ip}
  _allowed_base=${AURIGA_LINKS_ALLOWED_ORIGINS:-}
  _old_origin=${AURIGA_COLLAB_PUBLIC_ORIGIN:-}
  if [ -n "$_old_origin" ] && [ "$_old_origin" != "$_tls_origin" ]; then
    _allowed_base=$(remove_csv_entry "$_allowed_base" "$_old_origin")
  fi
  _new_allowed=$(append_csv_unique "$_allowed_base" "$_tls_origin")
  _trimmed_trusted=$(remove_csv_entry "${AURIGA_LINKS_TRUSTED_PROXIES:-}" "${AURIGA_INTERNAL_SUBNET:-}")
  _new_trusted=$(append_csv_unique "$_trimmed_trusted" "$_tls_internal_ip/32")
  _stack_env="$AURIGA_DATA_ROOT/stack.env"
  [ -f "$_stack_env" ] && [ ! -L "$_stack_env" ] && [ "$(stat -c '%h' "$_stack_env")" = 1 ] || die "stack.env missing or invalid: $_stack_env"
  _orig_owner=$(stat -c '%u:%g' "$_stack_env")
  _orig_mode=$(stat -c '%a' "$_stack_env")
  _tmp_env=$(umask 077; mktemp "$_stack_env.XXXXXX")
  trap 'rm -f -- "$_tmp_env"' EXIT
  awk -v enabled="true" \
      -v bind_ip="$_bind_ip" \
      -v port="$_tls_port" \
      -v host="$_tls_host_port" \
      -v internal_ip="$_tls_internal_ip" \
      -v origin="$_tls_origin" \
      -v allowed="$_new_allowed" \
      -v trusted="$_new_trusted" '
    BEGIN {
      vals["AURIGA_COLLAB_TLS_ENABLED"] = enabled
      vals["AURIGA_COLLAB_TLS_BIND_IP"] = bind_ip
      vals["AURIGA_COLLAB_TLS_PORT"] = port
      vals["AURIGA_COLLAB_TLS_PUBLIC_HOST"] = host
      vals["AURIGA_INTERNAL_COLLAB_TLS_IP"] = internal_ip
      vals["AURIGA_COLLAB_PUBLIC_ORIGIN"] = origin
      vals["AURIGA_LINKS_ALLOWED_ORIGINS"] = allowed
      vals["AURIGA_LINKS_TRUSTED_PROXIES"] = trusted
      order[1] = "AURIGA_COLLAB_TLS_ENABLED"
      order[2] = "AURIGA_COLLAB_TLS_BIND_IP"
      order[3] = "AURIGA_COLLAB_TLS_PORT"
      order[4] = "AURIGA_COLLAB_TLS_PUBLIC_HOST"
      order[5] = "AURIGA_INTERNAL_COLLAB_TLS_IP"
      order[6] = "AURIGA_COLLAB_PUBLIC_ORIGIN"
      order[7] = "AURIGA_LINKS_ALLOWED_ORIGINS"
      order[8] = "AURIGA_LINKS_TRUSTED_PROXIES"
    }
    {
      eq = index($0, "=")
      if (eq > 1) {
        k = substr($0, 1, eq - 1)
        if (k in vals) {
          if (!seen[k]) {
            print k "=" vals[k]
            seen[k] = 1
          }
          next
        }
      }
      print $0
    }
    END {
      for (i = 1; i <= 8; i++) {
        k = order[i]
        if (!seen[k]) {
          print k "=" vals[k]
        }
      }
    }
  ' "$_stack_env" >"$_tmp_env"
  chown_required "$_orig_owner" "$_tmp_env"
  chmod "$_orig_mode" "$_tmp_env"
  mv -f "$_tmp_env" "$_stack_env"
  trap - EXIT
)
