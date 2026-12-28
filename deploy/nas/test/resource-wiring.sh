#!/bin/sh
# Exercise the public NAS entry points with an isolated recipe and Docker fixture.
set -eu
root=$(CDPATH= cd -P -- "$(dirname -- "$0")/.." && pwd)
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT INT TERM
export NAS_ROOT="$temp/package" AURIGA_DATA_ROOT="$temp/install/auriga-fixture"
export FIXTURE_LOG="$temp/actions"
# Both install paths share storage. Only the one-click overlay adds release keys.
awk '
  /^  [^ ]/ { service=$1 }
  /AURIGA_RESOURCE_OBJECT_DIRECTORY:|resource-objects:\/var\/lib\/auriga\/resource-objects/ {
    if (service != "platform:") exit 1
  }
' "$root/docker-compose.yml"
grep -Fqx '      AURIGA_RESOURCE_OBJECT_DIRECTORY: /var/lib/auriga/resource-objects' "$root/docker-compose.yml"
grep -Fqx '      - ${AURIGA_DATA_ROOT}/resource-objects:/var/lib/auriga/resource-objects' "$root/docker-compose.yml"
if grep -q 'resource-objects' "$root/oneclick-compose.yml" ||
   grep -Eq 'AURIGA_RESOURCE_(RELEASE|REVOCATION)_KEY_FILE|/run/auriga-resource' "$root/docker-compose.yml"; then exit 1; fi
grep -Fqx '      AURIGA_RESOURCE_RELEASE_KEY_FILE: /run/auriga-resource/release.pk8' "$root/oneclick-compose.yml"
grep -Fqx '      AURIGA_RESOURCE_REVOCATION_KEY_FILE: /run/auriga-resource/revocation.pk8' "$root/oneclick-compose.yml"
grep -Fqx '      - ${AURIGA_DATA_ROOT}/resource-keys/platform:/run/auriga-resource:ro' "$root/oneclick-compose.yml"

mkdir -p "$NAS_ROOT/scripts" "$NAS_ROOT/bin" "$temp/bin" "$AURIGA_DATA_ROOT/config/materials" \
  "$AURIGA_DATA_ROOT/secrets"
cp "$root/"*compose.yml "$NAS_ROOT/"
for script in lib oneclick-compose start installer mount-access mount-access-entry; do
  cp "$root/scripts/$script.sh" "$NAS_ROOT/scripts/"
done
# Rendering, host preflight and emergency delivery are outside the Compose fixture.
for script in preflight network-preflight render render-collab emergency; do
  printf '#!/bin/sh\nexit 0\n' >"$NAS_ROOT/scripts/$script.sh"
done
touch "$AURIGA_DATA_ROOT/.auriga-initialized" "$temp/access.json"
for leaf in platform edge audit-db bifrost-audit; do
  : >"$AURIGA_DATA_ROOT/config/$leaf.env"
done
printf '#!/bin/sh\nexit 91\n' >"$NAS_ROOT/bin/auriga-nas-bootstrap"
chmod 0755 "$NAS_ROOT/bin/auriga-nas-bootstrap"
cat >"$temp/bin/docker" <<'EOF'
#!/bin/sh
set -eu
case "$1 ${2:-}" in
  'compose version') exit 0 ;;
  'image inspect')
    case "$4" in *Config.User*) echo 0 ;; *) echo linux/amd64 ;; esac
    exit 0 ;;
  'run '*)
    case " $* " in
      *' export-env '*)
        tar -C "$AURIGA_DATA_ROOT/config" -cf - platform.env edge.env audit-db.env bifrost-audit.env \
          -C "$AURIGA_DATA_ROOT" bifrost.enabled collab.enabled collab.v2 \
          collab.rotation.path collab.rotation.available ;;
      *' /probe-entry.sh platform '*)
        case " $* " in
          *" type=bind,src=$AURIGA_DATA_ROOT/secrets/resource-downgrade,dst=/probe/resource-downgrade,readonly "*)
            [ -f "$AURIGA_DATA_ROOT/secrets/resource-downgrade/downgrade.pk8" ]
            echo probe-key >>"$FIXTURE_LOG" ;;
          *) echo probe-default >>"$FIXTURE_LOG" ;;
        esac ;;
      *' /probe-entry.sh '*) ;;
      *) exit 92 ;;
    esac ;;
  'ps '*) ;;
  'compose -f')
    model=default
    oneclick=no
    shift
    while :; do
      case "$1" in
        -p|--env-file) shift 2 ;;
        -f)
          case "$2" in
            */resource-downgrade-compose.yml)
              [ "$AURIGA_RESOURCE_DOWNGRADE_KID" = test-only-downgrade ]
              model=enabled ;;
            */oneclick-compose.yml) oneclick=yes ;;
          esac
          shift 2 ;;
        *) break ;;
      esac
    done
    printf '%s %s %s\n' "$model" "$oneclick" "$*" >>"$FIXTURE_LOG" ;;
  *) exit 93 ;;
esac
EOF
chmod 0755 "$temp/bin/docker"
export PATH="$temp/bin:$PATH"
unset NAS_INSTALLER_ACTIVE AURIGA_NAS_BOOTSTRAP_BINARY
export AURIGA_RESOURCE_DOWNGRADE_KID=inherited-fixture-kid
for leaf in bifrost.enabled collab.enabled collab.v2; do
  printf '0\n' >"$AURIGA_DATA_ROOT/$leaf"
done
: >"$AURIGA_DATA_ROOT/collab.rotation.path"
printf '1\n' >"$AURIGA_DATA_ROOT/collab.rotation.available"
for mode in host container; do
  if [ "$mode" = host ]; then
    export NAS_ALLOW_NONROOT=1
    oneclick=false
    expected=no
  else
    unset NAS_ALLOW_NONROOT
    oneclick=true
    expected=yes
  fi
  stack="$AURIGA_DATA_ROOT/stack.env"
  cat >"$stack" <<EOF
AURIGA_DATA_ROOT=$AURIGA_DATA_ROOT
AURIGA_ACCESS_FILE=$temp/access.json
AURIGA_INSTALL_MODE=$mode
AURIGA_INSTALLER_IMAGE=sha256:$(printf '%064d' 1)
AURIGA_IMAGE_PLATFORM=sha256:$(printf '%064d' 2)
AURIGA_HOST_PUBLISH_PLATFORM_HTTP=28081
AURIGA_ONECLICK_PUBLISH=$oneclick
EOF
  chmod 0600 "$stack"
  rm -f "$AURIGA_DATA_ROOT/secrets/resource-downgrade/downgrade.pk8"
  : >"$FIXTURE_LOG"
  sh "$NAS_ROOT/scripts/oneclick-compose.sh" config --quiet
  sh "$NAS_ROOT/scripts/start.sh"
  sh "$NAS_ROOT/scripts/mount-access.sh"
  grep -Fxq "default $expected config --quiet" "$FIXTURE_LOG"
  grep -Fxq "default $expected up -d --no-build --pull never" "$FIXTURE_LOG"
  grep -Fxq probe-default "$FIXTURE_LOG"
  : >"$FIXTURE_LOG"
  printf 'AURIGA_RESOURCE_DOWNGRADE_KID=test-only-downgrade\n' >>"$stack"
  if sh "$NAS_ROOT/scripts/mount-access.sh" >"$temp/missing.log" 2>&1; then exit 1; fi
  grep -q 'mount-access FAILED service=platform' "$temp/missing.log"
  mkdir -p "$AURIGA_DATA_ROOT/secrets/resource-downgrade"
  printf 'fixture-only\n' >"$AURIGA_DATA_ROOT/secrets/resource-downgrade/downgrade.pk8"
  sh "$NAS_ROOT/scripts/start.sh"
  sh "$NAS_ROOT/scripts/mount-access.sh"
  grep -Fxq "enabled $expected up -d --no-build --pull never" "$FIXTURE_LOG"
  grep -Fxq probe-key "$FIXTURE_LOG"
  printf 'AURIGA_RESOURCE_DOWNGRADE_KID=\n' >>"$stack"
  sh "$NAS_ROOT/scripts/oneclick-compose.sh" config --quiet
  grep -Fxq "default $expected config --quiet" "$FIXTURE_LOG"
  printf 'AURIGA_RESOURCE_DOWNGRADE_KID=invalid kid\n' >>"$stack"
  if sh "$NAS_ROOT/scripts/oneclick-compose.sh" config --quiet >"$temp/invalid.log" 2>&1; then exit 1; fi
  grep -q 'invalid resource downgrade signing kid' "$temp/invalid.log"
  [ ! -e "$AURIGA_DATA_ROOT/data/agent" ]
  echo "PASS resource Compose projection: $mode, default, start and disable"
done
