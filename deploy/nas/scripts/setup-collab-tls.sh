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

load_stack_env
[ -f "$(marker_path)" ] || die 'initialize NAS first'
if [ -n "${AURIGA_NAS_PORTAL_TARGET_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_PORTAL_TARGET_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with portal port"
fi
if [ -n "${AURIGA_NAS_ADMIN_TARGET_PORT:-}" ] && [ "$_tls_port" = "$AURIGA_NAS_ADMIN_TARGET_PORT" ]; then
  die "collab TLS port $_tls_port conflicts with admin port"
fi

if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
  sh "$NAS_ROOT/scripts/installer.sh" collab-tls-init "$_tls_ip" "$_tls_port"
else
  require_root_or_capable_chown
  _tls_dir="$AURIGA_DATA_ROOT/config/collab-tls"
  "$(bootstrap_binary)" collab-tls-init -out "$_tls_dir" -ip "$_tls_ip" -port "$_tls_port"
  chown_required 0:0 "$_tls_dir" "$_tls_dir/ca.key" "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt"
  chmod 0755 "$_tls_dir"
  chmod 0600 "$_tls_dir/ca.key"
  chown_required 65532:65532 "$_tls_dir/server.key"
  chmod 0600 "$_tls_dir/server.key"
  chmod 0644 "$_tls_dir/ca.crt" "$_tls_dir/server.crt" "$_tls_dir/origin.txt" "$_tls_dir/ca-sha256.txt"
fi

if [ "$_tls_port" = 443 ]; then
  _tls_host_port="$_tls_ip"
  _tls_origin="https://$_tls_ip"
else
  _tls_host_port="$_tls_ip:$_tls_port"
  _tls_origin="https://$_tls_host_port"
fi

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

_new_allowed=$(append_csv_unique "${AURIGA_LINKS_ALLOWED_ORIGINS:-}" "$_tls_origin")
_new_trusted=$(append_csv_unique "${AURIGA_LINKS_TRUSTED_PROXIES:-}" "${AURIGA_INTERNAL_SUBNET:-}")

_stack_env="$AURIGA_DATA_ROOT/stack.env"
[ -f "$_stack_env" ] && [ ! -L "$_stack_env" ] || die "stack.env missing: $_stack_env"
_tmp_env=$(umask 077; mktemp "$_stack_env.XXXXXX")
trap 'rm -f -- "$_tmp_env"' EXIT
awk -v enabled="true" \
    -v port="$_tls_port" \
    -v host="$_tls_host_port" \
    -v origin="$_tls_origin" \
    -v allowed="$_new_allowed" \
    -v trusted="$_new_trusted" '
  BEGIN {
    vals["AURIGA_COLLAB_TLS_ENABLED"] = enabled
    vals["AURIGA_COLLAB_TLS_PORT"] = port
    vals["AURIGA_COLLAB_TLS_PUBLIC_HOST"] = host
    vals["AURIGA_COLLAB_PUBLIC_ORIGIN"] = origin
    vals["AURIGA_LINKS_ALLOWED_ORIGINS"] = allowed
    vals["AURIGA_LINKS_TRUSTED_PROXIES"] = trusted
    order[1] = "AURIGA_COLLAB_TLS_ENABLED"
    order[2] = "AURIGA_COLLAB_TLS_PORT"
    order[3] = "AURIGA_COLLAB_TLS_PUBLIC_HOST"
    order[4] = "AURIGA_COLLAB_PUBLIC_ORIGIN"
    order[5] = "AURIGA_LINKS_ALLOWED_ORIGINS"
    order[6] = "AURIGA_LINKS_TRUSTED_PROXIES"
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
    for (i = 1; i <= 6; i++) {
      k = order[i]
      if (!seen[k]) {
        print k "=" vals[k]
      }
    }
  }
' "$_stack_env" >"$_tmp_env"
chmod 0600 "$_tmp_env"
mv -f "$_tmp_env" "$_stack_env"
trap - EXIT

info "collab_tls_origin=$_tls_origin"
info "collab_tls_ca_cert=$AURIGA_DATA_ROOT/config/collab-tls/ca.crt"
info "client_trust_windows: certutil -addstore Root ca.crt"
info "next: run sh $NAS_ROOT/scripts/start.sh to start collab-tls-proxy and reload edge"
