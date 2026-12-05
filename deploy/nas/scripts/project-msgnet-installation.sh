#!/bin/sh
# Consume the finalized installation against the previously checked root seal.
set -eu
umask 077
[ "$#" = 3 ] && [ "$(id -u)" = 0 ] || exit 2
python3 - "$1" "$2" "$3" <<'PY'
import hashlib, json, os, re, stat, sys, tempfile
from pathlib import Path

staged, sealed, runtime = map(Path, sys.argv[1:])

def protected_dir(path, owner):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError("installation directory permissions")

def read(path, owner, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
            raise ValueError("installation file permissions")
        contents = stream.read(limit + 1)
    if len(contents) > limit:
        raise ValueError("installation file size")
    return contents

def sha(contents):
    return hashlib.sha256(contents).hexdigest()

def project():
    protected_dir(staged, 0)
    protected_dir(sealed, 0)
    protected_dir(runtime, 10002)
    raw = read(staged / "installation.json", 0, 65536)
    if read(staged / "installation.sha256", 0, 256).split() != [sha(raw).encode(), b"installation.json"]:
        raise ValueError("installation checksum")
    spec = json.loads(raw)
    if type(spec["version"]) is not int or spec["version"] != 1:
        raise ValueError("installation version")
    prefix = "auriga.collab.network.key-operations."
    properties = dict(
        line.split("=", 1)
        for line in read(sealed / "collab.properties", 0, 65536).decode().splitlines()
        if line.startswith(prefix) and "=" in line
    )
    for field, setting in (("tenantId", "tenant-id"), ("realm", "realm"), ("rootKid", "root-kid"), ("rootFingerprint", "root-fingerprint")):
        if spec[field] != properties[prefix + setting]:
            raise ValueError("sealed installation mismatch")
    if spec["rootFingerprint"] != "sha256:" + sha(read(sealed / "root.der", 0, 1024)):
        raise ValueError("sealed public key mismatch")
    for name in ("kekId", "projectorIdentityId"):
        if not isinstance(spec[name], str) or not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", spec[name]):
            raise ValueError("installation identifier")

    leaves = {
        "authority": ("authority.json", 1048576),
        "control": ("control.json", 1048576),
        "runtimePrivate": ("runtime-private.der", 8192),
        "kek": ("kek.bin", 8192),
        "identities": ("identities.json", 1048576),
    }
    if "nodeControlPins" in spec:
        leaves["nodeControlPins"] = ("node-control-pins.json", 1048576)
    files = {}
    for key, (name, limit) in leaves.items():
        ref = spec[key]
        if ref["path"] != name or set(ref) != {"path", "sha256"}:
            raise ValueError("installation leaf")
        contents = read(staged / name, 0, limit)
        if sha(contents) != ref["sha256"]:
            raise ValueError("installation leaf checksum")
        files[name] = contents
    directory = "/etc/auriga/collab/msgnet-v2/"
    settings = {
        "enabled": "true",
        "authority-source": directory + "authority.json",
        "control-source": directory + "control.json",
        "runtime-private-file": directory + "runtime-private.der",
        "kek-secret-file": directory + "kek.bin",
        "kek-id": spec["kekId"],
        "projector-identity-id": spec["projectorIdentityId"],
        "projection-directory": "/run/auriga-network",
        "identities-file": directory + "identities.json",
    }
    if "node-control-pins.json" in files:
        settings["node-control-pins-file"] = directory + "node-control-pins.json"
    files["runtime.properties"] = "".join(
        f"auriga.collab.network.auto-renew.{key}={value}\n" for key, value in settings.items()
    ).encode("ascii")
    target = runtime / "msgnet-v2"
    if target.exists() or target.is_symlink():
        protected_dir(target, 10002)
        if {file.name for file in target.iterdir()} != set(files):
            raise ValueError("existing projection differs")
        for name, contents in files.items():
            if read(target / name, 10002, len(contents)) != contents:
                raise ValueError("existing projection differs")
        return
    with tempfile.TemporaryDirectory(prefix=".msgnet-v2-", dir=runtime) as temporary:
        pending = Path(temporary) / "data"
        pending.mkdir(mode=0o700)
        for name, contents in files.items():
            file = pending / name
            with file.open("xb") as stream:
                stream.write(contents)
                stream.flush()
                os.fsync(stream.fileno())
            os.chown(file, 10002, 10002)
        os.chown(pending, 10002, 10002)
        pending.rename(target)

try:
    project()
except (KeyError, OSError, TypeError, ValueError):
    print("msgnet v2 installation projection rejected; verify sealed tenant, realm, root and finalized materials", file=sys.stderr)
    raise SystemExit(1)
PY
