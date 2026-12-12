#!/bin/sh
# Copy a finalized closed set without replacing an already staged installation.
# Match the sealed binding when present; runtime authorization is independent.
set -eu
umask 077
. "$(CDPATH= cd -P -- "$(dirname -- "$0")" && pwd)/lib.sh"
[ "$#" = 1 ] || die 'Usage: sh stage-msgnet-installation.sh <finalize-output-dir>'
if [ "${NAS_INSTALLER_ACTIVE:-}" != 1 ]; then
  if [ -z "${AURIGA_INSTALL_MODE:-}" ]; then
    if [ -n "${AURIGA_DATA_ROOT:-}" ] && [ -f "$AURIGA_DATA_ROOT/stack.env" ]; then
      load_stack_env
    elif [ -f "$NAS_ROOT/stack.env" ]; then
      load_stack_env
    fi
  fi
  if [ "${AURIGA_INSTALL_MODE:-host}" = container ]; then
    exec sh "$NAS_ROOT/scripts/installer.sh" stage-msgnet "$1"
  fi
fi
[ "$(id -u)" = 0 ] || die 'Usage: root sh stage-msgnet-installation.sh <finalize-output-dir>'
python3 - "$1" "$AURIGA_DATA_ROOT/config" <<'PY'
import hashlib, json, os, re, stat, sys, tempfile
from pathlib import Path

src, config = map(Path, sys.argv[1:])
dest = config / "message-network/installation"

def read(path, limit, protected=False):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("not a regular file")
        if protected and (info.st_uid != 0 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600):
            raise ValueError("invalid protected file")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("installation file exceeds limit")
    return data

def sha(contents):
    return hashlib.sha256(contents).hexdigest()

def check_sealed_binding(spec):
    source = config / "collab-source"
    if not source.exists() and not source.is_symlink():
        return
    sealed = source / "collab-installation"
    for directory in (source, sealed):
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o700:
            raise ValueError("invalid sealed installation directory")
    prefix = "auriga.collab.network.key-operations."
    settings = dict(
        line.split("=", 1)
        for line in read(sealed / "collab.properties", 65536, protected=True).decode().splitlines()
        if line.startswith(prefix) and "=" in line
    )
    for field, setting in (("tenantId", "tenant-id"), ("realm", "realm"), ("rootKid", "root-kid"), ("rootFingerprint", "root-fingerprint")):
        if spec[field] != settings[prefix + setting]:
            raise ValueError("sealed installation mismatch")
    root_leaf = "root-public.der" if (source / "msgnet-v2.marker").exists() else "root.der"
    if spec["rootFingerprint"] != "sha256:" + sha(read(sealed / root_leaf, 1024, protected=True)):
        raise ValueError("sealed public key mismatch")

def stage():
    if not src.is_absolute() or src.resolve(strict=True) != src:
        raise ValueError("finalize directory must be canonical")
    raw = read(src / "installation.json", 65536)
    checksum = read(src / "installation.sha256", 256)
    if checksum.split() != [sha(raw).encode(), b"installation.json"]:
        raise ValueError("installation manifest checksum")
    spec = json.loads(raw)
    if type(spec["version"]) is not int or spec["version"] != 1:
        raise ValueError("installation version")
    fields = (
        ("tenantId", r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"),
        ("realm", r"[1-9][0-9]{0,19}"),
        ("rootKid", r"[A-Za-z0-9._:-]{1,128}"),
        ("rootFingerprint", r"sha256:[0-9a-f]{64}"),
        ("kekId", r"[A-Za-z0-9._:-]{1,128}"),
        ("projectorIdentityId", r"[A-Za-z0-9._:-]{1,128}"),
    )
    for field, pattern in fields:
        if not isinstance(spec[field], str) or not re.fullmatch(pattern, spec[field]):
            raise ValueError("invalid installation binding")
    check_sealed_binding(spec)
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
        data = read(src / name, limit, protected=key in ("runtimePrivate", "kek"))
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
            if read(dest / name, len(data), protected=True) != data:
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
