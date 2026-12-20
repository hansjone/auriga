#!/bin/sh
# Stop only this Compose project.
# shellcheck shell=sh
set -eu

. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"

[ "$#" -le 1 ] || die "unexpected arguments"
case "${1:-}" in
  --help)
    echo 'Usage: sh stop.sh'
    echo 'Stops compose project auriga-nas-test only; preserves data and secrets.'
    exit 0 ;;
  '') ;;
  *) die "unknown argument" ;;
esac

load_stack_env
require_cmd docker

# M1: project name is fixed in lib.sh; refuse mismatch if somehow exported.
[ "$COMPOSE_PROJECT_NAME" = "$AURIGA_NAS_PROJECT" ] \
  || die "refusing stop: COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME != $AURIGA_NAS_PROJECT"

if [ -d "$AURIGA_DATA_ROOT/config/collab-operations" ] && ! collab_is_v2; then
  sh "$NAS_ROOT/scripts/rotate-collab-keys.sh" pause || printf '%s\n' 'scheduler pause failed; inspect renewal controller' >&2
fi

info "stopping compose project=$AURIGA_NAS_PROJECT (volumes retained; no orphans sweep)"
run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" stop || true
# No --remove-orphans (M1): only containers defined by this compose file.
run_compose --env-file "$AURIGA_DATA_ROOT/stack.env" down || true

info "stop complete; data/secrets retained under $AURIGA_DATA_ROOT"
