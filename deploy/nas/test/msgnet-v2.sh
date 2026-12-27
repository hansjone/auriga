#!/bin/sh
# Exercise the public controllers with no access to a daemon, PG or real keys.
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd)
# The pull policy must apply to the one-shot service itself, even when the
# platform only accepts --pull on up. Never rely on the default missing policy.
awk '
  /^  [^ ]/ { projector = ($0 == "  network-projector:") }
  projector && /^    pull_policy:/ { policies++; if ($0 == "    pull_policy: never") ok++ }
  END { exit !(policies == 1 && ok == 1) }
' "$root/collab-v2-compose.yml"
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
NAS_ROOT=$(cd -P -- "$fixture" && pwd)
export NAS_ROOT
export AURIGA_DATA_ROOT="$NAS_ROOT/data"
export AURIGA_MSGNET_ROOT_PUBLIC_FILE="$NAS_ROOT/root"
export AURIGA_MSGNET_PROJECTOR_IDENTITY_KEY="$NAS_ROOT/identity"
export AURIGA_MSGNET_PROJECTOR_SEALING_KEY="$NAS_ROOT/sealing"
export AURIGA_MSGNET_INSTALLATION_DIR="$NAS_ROOT/finalized"
export AURIGA_INSTALL_MODE=host TRACE="$NAS_ROOT/trace"
unset AURIGA_MESSAGE_NETWORK_OFFLINE AURIGA_NETWORK_ANNOUNCEMENT_CHECK
mkdir -p "$NAS_ROOT/scripts" "$NAS_ROOT/finalized" "$AURIGA_DATA_ROOT/config/collab-source"
touch "$NAS_ROOT/root" "$NAS_ROOT/identity" "$NAS_ROOT/sealing" "$NAS_ROOT/marker"
cp "$root/scripts/activate-collab-v2.sh" "$root/scripts/start-collab-network.sh" "$NAS_ROOT/scripts/"
cat > "$NAS_ROOT/scripts/lib.sh" <<'SH'
load_stack_env() { :; }
require_cmd() { :; }
marker_path() { echo "$NAS_ROOT/marker"; }
bootstrap_binary() { echo "$NAS_ROOT/bootstrap"; }
die() { echo "$*" >&2; exit 1; }
info() { :; }
collab_is_v2() { return 0; }
run_compose() {
  case " $* " in
    *' run --pull '*|*' run '*' --pull '*) return 1 ;;
    *' --project-once '*) case " $* " in
      *' run --rm --no-deps network-projector --network-projector-config /etc/auriga/projector/config.json --project-once '*) ;;
      *) return 1 ;;
    esac ;;
    *' up '*) case " $* " in *' --no-build --pull never '*) ;; *) return 1 ;; esac ;;
  esac
  case " $* " in
    *' psql '*)
      echo query >> "$TRACE"
      if [ "$PG" = changed ] && grep -q '^stop$' "$TRACE"; then return 1; fi
      case "$*" in *"k.encrypted_key"*"binding='$BINDING'"*) ;; *) return 1 ;; esac
      if [ "$PG" = wrong-key ] || { [ "$PG" = changed-key ] && grep -q '^stop$' "$TRACE"; }; then
        echo invalid-ciphertext
      elif [ "$PG" != missing ]; then
        echo test-ciphertext
      fi ;;
    *' stop network-projector '*) echo transfer >> "$TRACE" ;;
    *' stop '*) echo stop >> "$TRACE" ;;
    *' ps -q edge '*) echo existing-edge ;;
    *' --project-once '*) echo refresh >> "$TRACE"; [ "${FAIL_ONCE:-0}" = 0 ] ;;
    *' up '*' network-projector network edge '*) echo running >> "$TRACE" ;;
  esac
}
SH
cat > "$NAS_ROOT/bootstrap" <<'SH'
#!/bin/sh
case " $* " in
  *'ciphertext'*) exit 1 ;;
  *' -expected-input migration:'*)
    echo decrypt >> "$TRACE"
    IFS= read -r proof && [ "$proof" = test-ciphertext ] || exit 1 ;;
esac
case " $* " in
  *' -verify-input '*) [ "$PG" != interrupted ] || exit 1; echo "$CHECKED" ;;
  *" -expected-input $CHECKED -stopped-confirmed "*) echo seal >> "$TRACE" ;;
  *) exit 1 ;;
esac
SH
chmod +x "$NAS_ROOT/bootstrap"
printf '%s\n' 'echo restore >> "$TRACE"' > "$NAS_ROOT/scripts/start.sh"
printf '%s\n' ':' > "$NAS_ROOT/scripts/render-collab.sh"
printf '%s\n' ':' > "$NAS_ROOT/scripts/message-network-record-status.sh"
BINDING=$(printf '%064d' 1)
CHECKED="migration:$BINDING:$BINDING"
PG=ok
export CHECKED PG BINDING
activate() {
  : > "$TRACE"
  sh "$NAS_ROOT/scripts/activate-collab-v2.sh" "$@" > "$NAS_ROOT/log" 2>&1
}
expect() {
  actual=$(tr '\n' ' ' < "$TRACE")
  [ "$actual" = "$1" ] || { cat "$NAS_ROOT/log" >&2; echo "unexpected trace: $actual" >&2; exit 1; }
}
if activate; then exit 1; fi
expect ''
PG=interrupted
if activate --after-migration; then exit 1; fi
expect ''
PG=missing
if activate --after-migration; then exit 1; fi
expect 'query '
PG=wrong-key
if activate --after-migration; then exit 1; fi
expect 'query decrypt '
PG=changed-key
if activate --after-migration; then exit 1; fi
expect 'query decrypt stop query decrypt restore '
PG=changed
if activate --after-migration; then exit 1; fi
expect 'query decrypt stop query restore '
PG=ok
activate --after-migration || { cat "$NAS_ROOT/log"; exit 1; }
expect 'query decrypt stop query decrypt seal restore '
CHECKED=installed:$BINDING
activate
expect ''
CHECKED=fresh:$BINDING
activate
expect 'stop seal restore '
for iteration in 1 2; do
  : > "$TRACE"
  status=0
  sh "$NAS_ROOT/scripts/start-collab-network.sh" > "$NAS_ROOT/log" 2>&1 || status=$?
  expect 'transfer refresh running '
  [ "$status" = 2 ] && grep -q 'announcement_verification=pending' "$NAS_ROOT/log" || exit 1
done
: > "$TRACE"
status=0
FAIL_ONCE=1 sh "$NAS_ROOT/scripts/start-collab-network.sh" > "$NAS_ROOT/log" 2>&1 || status=$?
expect 'transfer refresh stop '
[ "$status" = 1 ] && grep -q 'projector_bootstrap_failed' "$NAS_ROOT/log" || exit 1
