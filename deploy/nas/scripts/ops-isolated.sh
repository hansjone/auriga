#!/bin/sh
# Container installation only. Never register a system task or pass stack.env into the tool.
set -eu
umask 077
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" -eq 1 ] || die 'Usage: sh ops-isolated.sh once|start|status|stop'
case "$1" in once|start|status|stop) ;; *) die 'Expected once, start, status or stop' ;; esac
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
py=${AURIGA_OPS_PYTHON:-python3}
case "$py" in python3|/*) ;; *) die 'Use an absolute Python 3 path' ;; esac
# Stop and status remain available if an operator has since disabled the feature.
case "$1" in
  once|start)
    load_stack_env >&2
    [ "${AURIGA_INSTALL_MODE:-}" = container ] || die 'container installation required'
    [ "${AURIGA_OPS_RUNTIME_ENABLED:-false}" = true ] || die 'runtime operations are disabled'
    validate_image_ref "${AURIGA_IMAGE_OPERATOR:?operator image required}" || die 'invalid operator image'
    export AURIGA_DATA_ROOT AURIGA_OPS_TENANT_ID AURIGA_IMAGE_OPERATOR
    ;;
esac
exec "$py" -I -S -B "$NAS_ROOT/scripts/ops-isolated.py" "$1"
