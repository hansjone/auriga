"""Exercise the relocated runtime using only its Git and a loopback HTTPS remote."""
import functools
import http.server
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading

runtime = Path(sys.argv[1]).resolve()
git_bin = str(runtime / "bin/git")


def main(work):
    env = dict(HOME=str(work), PATH=str(runtime / "bin"), LC_ALL="C",
               GIT_CONFIG_GLOBAL="/dev/null", GIT_TERMINAL_PROMPT="0")

    def git(*args, **kwargs):
        return subprocess.run([git_bin, *args], cwd=work, env=env, text=True,
                              capture_output=True, timeout=30, **kwargs)

    def output(*args):
        result = git(*args)
        if result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout.strip()

    assert output("--version") == "git version 2.56.1"
    assert Path(output("--exec-path")) == runtime / "libexec/git-core"
    assert Path(output("config", "--path", "--get", "http.sslCAInfo")) == runtime / "ssl/certs/ca-bundle.crt"
    output("init", "--initial-branch=main", "repo")
    assert (work / "repo/.git/hooks/pre-commit.sample").is_file()
    (work / "repo/note").write_text("Auriga\n")
    output("-C", "repo", "add", "note")
    output("-C", "repo", "-c", "user.name=Auriga", "-c",
           "user.email=git@localhost", "commit", "-m", "smoke")
    head = output("-C", "repo", "rev-parse", "HEAD")
    output("clone", "--no-local", "repo", "clone")
    assert output("-C", "clone", "rev-parse", "HEAD") == head
    output("clone", "--bare", "repo", "remote.git")
    output("-C", "remote.git", "update-server-info")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                    "-keyout", "key", "-out", "cert", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"],
                   cwd=work, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(work / "cert", work / "key")
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=work)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = f"https://127.0.0.1:{server.server_port}/remote.git"
            rejected = git("ls-remote", url)
            assert rejected.returncode != 0 and "certificate" in rejected.stderr.lower(), rejected.stderr
            env["GIT_SSL_CAINFO"] = str(work / "cert")
            assert output("ls-remote", url, "refs/heads/main") == head + "\trefs/heads/main"
        finally:
            server.shutdown()
    print("PASS: version, relocated exec path, CA, templates, init/add/commit, local clone and HTTPS CA verification")


with tempfile.TemporaryDirectory() as temporary:
    main(Path(temporary))
