"""Start one Linux desktop child in its own loopback-only network.

Invoked by the signed runtime with the packaged Python (-I -S -B). No fork:
the desktop still owns the actual Node PID and its inherited IPC descriptor.
"""
import ctypes
import fcntl
import os
import socket
import struct
import sys

CLONE_NEWUSER = 0x10000000
CLONE_NEWNET = 0x40000000
CLONE_NEWNS = 0x00020000
PR_SET_NO_NEW_PRIVS = 38
MS_REC = 16384
MS_PRIVATE = 1 << 18
MS_BIND = 4096
SIOCGIFFLAGS = 0x8913
SIOCSIFFLAGS = 0x8914
IFF_UP = 1
LINUX_CAPABILITY_VERSION_3 = 0x20080522

libc = ctypes.CDLL(None, use_errno=True)


def check(result):
    if result != 0:
        raise OSError(ctypes.get_errno(), "isolation failed")


def proc_write(name, value):
    with open("/proc/self/" + name, "w", encoding="ascii") as file:
        file.write(value)


def isolate():
    uid, gid = os.getuid(), os.getgid()
    if not uid or not gid or uid != os.geteuid() or gid != os.getegid():
        raise RuntimeError("regular desktop user required")
    old = os.stat("/proc/self/ns/net")
    check(libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0))
    check(libc.unshare(CLONE_NEWUSER))
    proc_write("setgroups", "deny")
    proc_write("uid_map", f"{uid} {uid} 1\n")
    proc_write("gid_map", f"{gid} {gid} 1\n")
    check(libc.unshare(CLONE_NEWNET | CLONE_NEWNS))
    if os.path.samestat(old, os.stat("/proc/self/ns/net")):
        raise RuntimeError("network namespace unchanged")

    # A network namespace isolates IP and abstract sockets. Mask the host's
    # file-backed resolver and D-Bus endpoints as well. Mounts are private to
    # this process tree, with propagation disabled before changing any paths.
    check(libc.mount(None, b"/", None, MS_REC | MS_PRIVATE, None))
    for endpoint in (
        b"/run/systemd/resolve/io.systemd.Resolve",
        b"/run/nscd/socket",
        b"/run/dbus/system_bus_socket",
        f"/run/user/{uid}/bus".encode("ascii"),
    ):
        if os.path.exists(endpoint):
            check(libc.mount(b"/dev/null", endpoint, None, MS_BIND, None))

    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        flags = bytearray(40)
        flags[:2] = b"lo"
        fcntl.ioctl(sock, SIOCGIFFLAGS, flags)
        struct.pack_into("H", flags, 16, struct.unpack_from("H", flags, 16)[0] | IFF_UP)
        fcntl.ioctl(sock, SIOCSIFFLAGS, flags)
        sock.bind(("127.0.0.1", 0))
    # Discard namespace-only capabilities before launching any application
    # code. Even a file with setuid or file capabilities cannot raise privilege.
    header = (ctypes.c_uint32 * 2)(LINUX_CAPABILITY_VERSION_3, 0)
    data = (ctypes.c_uint32 * 6)()
    check(libc.capset(header, data))
    if (os.getuid(), os.getgid()) != (uid, gid):
        raise RuntimeError("desktop identity changed")


def main():
    isolate()
    if sys.argv[1:] == ["--probe"]:
        print("auriga_linux_netns_ready")
        return
    if len(sys.argv) < 3 or not os.path.isabs(sys.argv[1]):
        raise ValueError("expected absolute node command")
    os.execv(sys.argv[1], sys.argv[1:])


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("auriga: strict_linux_unavailable", file=sys.stderr)
        sys.exit(125)
