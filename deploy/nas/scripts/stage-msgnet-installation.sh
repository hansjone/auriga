#!/bin/sh
# Stage a verified msgnet v2 finalize directory under the site data root.
# Does not rename leaves, replace roots, or seal collab-source.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 1 ] || die 'Usage: sh stage-msgnet-installation.sh <finalize-output-dir>'
_src=$1
sh "$NAS_ROOT/scripts/verify-msgnet-installation.sh" "$_src"
_dest="$AURIGA_DATA_ROOT/config/message-network/installation"
_stage="$AURIGA_DATA_ROOT/config/message-network/installation.staging"
rm -rf "$_stage"
mkdir -p "$(dirname -- "$_stage")"
mkdir "$_stage"
chmod 0700 "$_stage"
# Copy only the verified closure; keep original leaf names.
python3 - "$_src" "$_stage" <<'PY'
import hashlib, json, shutil, sys
from pathlib import Path
src, dst = Path(sys.argv[1]), Path(sys.argv[2])
spec = json.loads((src / "installation.json").read_text(encoding="utf-8"))
shutil.copy2(src / "installation.json", dst / "installation.json")
shutil.copy2(src / "installation.sha256", dst / "installation.sha256")
leaves = ["authority", "control", "runtimePrivate", "kek", "identities"]
if "nodeControlPins" in spec:
    leaves.append("nodeControlPins")
for name in leaves:
    leaf = spec[name]["path"]
    shutil.copy2(src / leaf, dst / leaf)
PY
chown -R 0:0 "$_stage"
find "$_stage" -type f -exec chmod 0600 {} +
# Atomic replace of previous staged package.
rm -rf "$_dest"
mv "$_stage" "$_dest"
printf 'msgnet_installation=staged dest=%s\n' "$_dest"
