#!/bin/sh
# Initialize the built-in IP HTTPS/WSS reverse proxy certificate and stack.env wiring
# for internal HTTP/IP sites without DNS or domain names.
# Usage: sh setup-collab-tls.sh <server-ip> [port]
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
case "$#" in
  1) _tls_ip=$1; _tls_port=8443 ;;
  2) _tls_ip=$1; _tls_port=$2 ;;
  *) die 'Usage: sh setup-collab-tls.sh <server-ip> [port]' ;;
esac
case "$_tls_port" in
  ''|0*|*[!0-9]*) die "invalid collab TLS port: $_tls_port" ;;
esac
[ "$_tls_port" -ge 1 ] && [ "$_tls_port" -le 65535 ] || die "invalid collab TLS port: $_tls_port"
case "$_tls_ip" in
  ''|*[!0-9.]*|*..*|.*|*.) die "invalid canonical IPv4 address for collab TLS: $_tls_ip" ;;
esac

# Optional NAT/EIP override: keep caller-provided bind IP across load_stack_env.
_bind_override=${AURIGA_COLLAB_TLS_BIND_IP-}
load_stack_env
if [ -n "$_bind_override" ]; then
  AURIGA_COLLAB_TLS_BIND_IP=$_bind_override
  export AURIGA_COLLAB_TLS_BIND_IP
fi
[ -f "$(marker_path)" ] || die 'initialize NAS first'
if [ -n "${AURIGA_NAS_PORTAL_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_PORTAL_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with portal port"
fi
if [ -n "${AURIGA_NAS_PORTAL_TARGET_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_PORTAL_TARGET_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with portal target port"
fi
if [ -n "${AURIGA_NAS_ADMIN_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_ADMIN_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with admin port"
fi
if [ -n "${AURIGA_NAS_ADMIN_TARGET_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_ADMIN_TARGET_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with admin target port"
fi

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  sh "$NAS_ROOT/scripts/installer.sh" collab-tls-init "$_tls_ip" "$_tls_port"
else
  require_root_or_capable_chown
  _tls_dir="$AURIGA_DATA_ROOT/config/collab-tls"
  "$(bootstrap_binary)" collab-tls-init -out "$_tls_dir" -ip "$_tls_ip" -port "$_tls_port" \
    -internal-subnet "${AURIGA_INTERNAL_SUBNET:?}" \
    -internal-dynamic-range "${AURIGA_INTERNAL_DYNAMIC_RANGE:?}" \
    -edge-ip "${AURIGA_INTERNAL_EDGE_IP:?}" \
    -internal-ip "${AURIGA_INTERNAL_COLLAB_TLS_IP:-}"
  chown_required 0:0 "$_tls_dir" "$_tls_dir/ca.key" "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt" "$_tls_dir/internal-ip.txt"
  chmod 0755 "$_tls_dir"
  chmod 0600 "$_tls_dir/ca.key"
  chown_required 65532:65532 "$_tls_dir/server.key"
  chmod 0600 "$_tls_dir/server.key"
  chmod 0644 "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt" "$_tls_dir/internal-ip.txt"
  _tls_internal_ip=$(tr -d '\r\n' <"$_tls_dir/internal-ip.txt")
  update_collab_tls_stack_env "$_tls_ip" "$_tls_port" "$_tls_internal_ip"
fi

if [ "$_tls_port" = 443 ]; then
  _tls_origin="https://$_tls_ip"
else
  _tls_origin="https://$_tls_ip:$_tls_port"
fi

info "collab_tls_bind=${AURIGA_COLLAB_TLS_BIND_IP:-$_tls_ip}:$_tls_port"
info "collab_tls_origin=$_tls_origin"
info "collab_tls_ca_cert=$AURIGA_DATA_ROOT/config/collab-tls/ca.crt"
info "client_trust_windows: certutil -addstore Root ca.crt"
info "next: run sh $NAS_ROOT/scripts/start.sh to start collab-tls-proxy and reload edge"
