#!/bin/sh
# Copy a finalized closed set without replacing an already staged installation.
# The sealed binding and cryptographic authorization are checked at consumption.
set -eu
umask 077
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 1 ] && [ "$(id -u)" = 0 ] || die 'Usage: root sh stage-msgnet-installation.sh <finalize-output-dir>'
sh "$NAS_ROOT/scripts/verify-msgnet-installation.sh" "$1"
python3 - "$1" "$AURIGA_DATA_ROOT/config/message-network/installation" <<'PY'
import hashlib, json, os, stat, sys, tempfile
from pathlib import Path

src, dest = map(Path, sys.argv[1:])

def read(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError("not a regular file")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("installation file exceeds limit")
    return data

def sha(contents):
    return hashlib.sha256(contents).hexdigest()

def stage():
    raw = read(src / "installation.json", 65536)
    checksum = read(src / "installation.sha256", 256)
    if checksum.split() != [sha(raw).encode(), b"installation.json"]:
        raise ValueError("installation manifest checksum")
    spec = json.loads(raw)
    leaves = {
        "authority": ("authority.json", 1048576),
        "control": ("control.json", 1048576),
        "runtimePrivate": ("runtime-private.der", 8192),
        "kek": ("kek.bin", 8192),
        "identities": ("identities.json", 1048576),
    }
    if "nodeControlPins" in spec:
        leaves["nodeControlPins"] = ("node-control-pins.json", 1048576)
    files = {"installation.json": raw, "installation.sha256": checksum}
    for key, (name, limit) in leaves.items():
        ref = spec[key]
        if ref["path"] != name or set(ref) != {"path", "sha256"}:
            raise ValueError("installation leaf")
        data = read(src / name, limit)
        if sha(data) != ref["sha256"]:
            raise ValueError("installation leaf checksum")
        files[name] = data

    dest.parent.mkdir(mode=0o750, exist_ok=True)
    parent = dest.parent.lstat()
    if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != 0 or parent.st_mode & 0o022:
        raise ValueError("installation parent permissions")
    if dest.exists() or dest.is_symlink():
        info = dest.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError("staged installation permissions")
        if {file.name for file in dest.iterdir()} != set(files):
            raise ValueError("staged installation differs")
        for name, data in files.items():
            if read(dest / name, len(data)) != data:
                raise ValueError("staged installation differs")
        return
    with tempfile.TemporaryDirectory(prefix=".installation-", dir=dest.parent) as temp:
        pending = Path(temp) / "data"
        pending.mkdir(mode=0o700)
        for name, data in files.items():
            with (pending / name).open("xb") as out:
                out.write(data)
                out.flush()
                os.fsync(out.fileno())
        pending.rename(dest)

try:
    stage()
except (KeyError, OSError, TypeError, ValueError):
    print("msgnet v2 staging rejected; verify the finalized files and preserve the existing installation", file=sys.stderr)
    raise SystemExit(1)
PY
printf 'msgnet_installation=staged\n'
