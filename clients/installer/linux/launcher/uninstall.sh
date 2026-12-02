#!/usr/bin/env bash
# Removes Auriga Desktop. User data is kept unless --purge-data is given.
set -euo pipefail
Root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
PurgeData=0
Quiet=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --purge-data) PurgeData=1; shift ;;
    --quiet) Quiet=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

Cur=$(tr -d '\r\n' <"$Root/current.txt")
Ver="$Root/versions/$Cur"
Node="$Ver/upstream/node/bin/node"
Cli="$Ver/auriga/runtime/cli.mjs"
Tray="$Ver/auriga/tray/auriga-desktop-tray"

if [[ -x "$Tray" ]]; then
  export AURIGA_INSTALL_DIR="$Root"
  stop_status=0
  "$Tray" --stop "$Root" || stop_status=$?
  # With no private control location, the runtime's own root/data locks still
  # decide whether removal is safe. Other stop failures must be reported.
  if [[ $stop_status != 0 && $stop_status != 3 ]]; then exit "$stop_status"; fi
fi

Args=("$Cli" uninstall --root "$Root")
[[ $PurgeData -eq 1 ]] && Args+=(--purge-data)
"$Node" "${Args[@]}"

ShellHelper="$Root/bin/shell-integration.sh"
if [[ -f "$ShellHelper" ]]; then
  # shellcheck disable=SC1090
  source "$ShellHelper"
  remove_desktop_entries "$Root" || true
fi

[[ $Quiet -eq 1 ]] || echo "Uninstalled Auriga Desktop from $Root"
