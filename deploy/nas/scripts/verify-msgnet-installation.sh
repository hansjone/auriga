#!/bin/sh
# Verify a msgnet v2 finalize directory (installation.json + adjacent leaves).
# Does not rename files, replace roots, or write collab-source.
set -eu
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 1 ] || die 'Usage: sh verify-msgnet-installation.sh <finalize-output-dir>'
_dir=$1
case "$_dir" in /*) ;; *) die 'finalize directory must be canonical absolute' ;; esac
[ -d "$_dir" ] && [ ! -L "$_dir" ] && [ "$(readlink -f -- "$_dir")" = "$_dir" ] || die 'invalid finalize directory'
[ -f "$_dir/installation.json" ] || die 'missing installation.json'
[ -f "$_dir/installation.sha256" ] || die 'missing installation.sha256'
command -v python3 >/dev/null 2>&1 || die 'python3 required to verify installation.json'
python3 - "$_dir" <<'PY'
import hashlib, json, sys
from pathlib import Path

root = Path(sys.argv[1])
spec_path = root / "installation.json"
raw = spec_path.read_bytes()
digest = hashlib.sha256(raw).hexdigest()
listed = (root / "installation.sha256").read_text(encoding="utf-8").strip().split()
if len(listed) < 1 or listed[0] != digest:
    raise SystemExit("installation.sha256 does not match installation.json bytes")
spec = json.loads(raw.decode("utf-8"))
if spec.get("version") != 1:
    raise SystemExit("installation.json version must be 1")
for key in ("tenantId", "realm", "rootKid", "rootFingerprint", "kekId", "projectorIdentityId"):
    if not isinstance(spec.get(key), str) or not spec[key]:
        raise SystemExit(f"missing {key}")
required = ("authority", "control", "runtimePrivate", "kek", "identities")
optional = ("nodeControlPins",)
for name in required:
    ref = spec.get(name)
    if not isinstance(ref, dict) or set(ref) != {"path", "sha256"}:
        raise SystemExit(f"invalid {name} reference")
    leaf = ref["path"]
    if "/" in leaf or "\\" in leaf or leaf in (".", "..") or leaf.startswith("."):
        raise SystemExit(f"{name} path must be a plain adjacent leaf")
    target = root / leaf
    if not target.is_file() or target.is_symlink():
        raise SystemExit(f"missing leaf {leaf}")
    got = hashlib.sha256(target.read_bytes()).hexdigest()
    if got != ref["sha256"]:
        raise SystemExit(f"hash mismatch for {leaf}")
for name in optional:
    if name not in spec:
        continue
    ref = spec[name]
    if not isinstance(ref, dict) or set(ref) != {"path", "sha256"}:
        raise SystemExit(f"invalid {name} reference")
    leaf = ref["path"]
    if "/" in leaf or "\\" in leaf or leaf in (".", ".."):
        raise SystemExit(f"{name} path must be a plain adjacent leaf")
    target = root / leaf
    if not target.is_file() or target.is_symlink():
        raise SystemExit(f"missing leaf {leaf}")
    got = hashlib.sha256(target.read_bytes()).hexdigest()
    if got != ref["sha256"]:
        raise SystemExit(f"hash mismatch for {leaf}")
print("msgnet_installation=verified")
PY
