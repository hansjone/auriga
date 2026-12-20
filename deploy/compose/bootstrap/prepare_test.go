package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPreparePlatformAlone(t *testing.T) {
	root := t.TempDir()
	compose := filepath.Join(root, "deploy", "compose")
	scripts, bin := filepath.Join(compose, "scripts"), filepath.Join(root, "bin")
	tmp := filepath.Join(root, "tmp")
	for _, dir := range []string{scripts, bin, tmp, filepath.Join(compose, "bootstrap")} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	write := func(path, body string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	prepare, err := os.ReadFile("../scripts/prepare.sh")
	if err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(scripts, "prepare.sh"), string(prepare))
	for _, name := range []string{
		"network-permissions.sh", "https-materials.sh",
		"collab-materials.sh", "renew-panel.sh", "bifrost-permissions.sh",
	} {
		write(filepath.Join(scripts, name), "#!/bin/sh\nexit 0\n")
	}
	for _, name := range []string{"sleep", "chgrp", "chown"} {
		write(filepath.Join(bin, name), "#!/bin/sh\nexit 0\n")
	}
	write(filepath.Join(bin, "id"), "#!/bin/sh\necho 0\n")
	write(filepath.Join(bin, "go"), `#!/bin/sh
[ "$1" = run ] && [ "$2" = . ] || exit 1
shift 2
exec "$PREPARE_TEST_BOOTSTRAP" "$@"
`)
	write(filepath.Join(bin, "docker"), "#!/bin/sh\necho unexpected-docker >&2\nexit 91\n")
	bootstrap := filepath.Join(root, "bootstrap")
	bash := "bash"
	if runtime.GOOS == "windows" {
		bootstrap += ".exe"
		bash = `C:\Program Files\Git\bin\bash.exe`
	}
	if output, err := exec.Command("go", "build", "-o", bootstrap, ".").CombinedOutput(); err != nil {
		t.Fatalf("build bootstrap: %v: %s", err, output)
	}
	bashPath := func(path string) string {
		path = filepath.ToSlash(path)
		if runtime.GOOS == "windows" {
			return "/" + strings.ToLower(path[:1]) + path[2:]
		}
		return path
	}
	run := func() (string, error) {
		cmd := exec.Command(bash, "--noprofile", "--norc", "-c",
			`export PATH="$PREPARE_TEST_BIN:/usr/bin:/bin:$PATH"; exec bash --noprofile --norc "$@"`,
			"prepare-fixture", bashPath(filepath.Join(scripts, "prepare.sh")), "--dev-resource-route")
		cmd.Env = append(os.Environ(),
			"COMPOSE_PROJECT_NAME=prepare-fixture", "TMPDIR="+bashPath(tmp),
			"PREPARE_TEST_BIN="+bashPath(bin), "PREPARE_TEST_BOOTSTRAP="+bashPath(bootstrap),
		)
		output, err := cmd.CombinedOutput()
		return string(output), err
	}
	out := filepath.Join(compose, "var")
	read := func(name string) []byte {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(out, name))
		if err != nil || len(raw) == 0 {
			t.Fatalf("missing %s: %v", name, err)
		}
		return raw
	}
	if log, err := run(); err != nil {
		t.Fatalf("platform bootstrap: %v\n%s", err, log)
	}
	assertAccessMaterials(t, out)
	if route := readResourceRouteConfig(t, out).Upstreams["resource"]; route != resourcePlatformOrigin {
		t.Fatalf("public prepare did not forward the development resource option: %q", route)
	}
	if runtime.GOOS == "linux" && !matchesPanelComposeEnvironment(out, read("iam-installation/compose.keys"), read("iam-installation/ops.key"), read("access.env"), read("compose.env")) {
		t.Error("rotation rejected the environment written by prepare.sh")
	}
	for _, name := range []string{"heartbeat-observer.json", "managed-ca.pem", "managed-ca.yml"} {
		if _, err := os.Lstat(filepath.Join(out, name)); !os.IsNotExist(err) {
			t.Fatalf("unexpected installation file %s: %v", name, err)
		}
	}
	for _, arg := range []string{"-heartbeat-observer", "-managed-ca-file", "-print-compose-recipe"} {
		if log, err := exec.Command(bootstrap, "-out", out, arg).CombinedOutput(); err == nil || !strings.Contains(string(log), "flag provided but not defined") {
			t.Fatalf("retired argument %s: %v %s", arg, err, log)
		}
	}
	write(filepath.Join(out, "enrollment", "emergency-enrollment.json"), "already enrolled")
	files := map[string][]byte{}
	for _, name := range []string{"identity-keys.json", "identity-signing-keys.json", "iam-installation/bootstrap.receipt", "compose.env", "enrollment/emergency-enrollment.json"} {
		files[name] = read(name)
	}
	if log, err := run(); err != nil || !strings.Contains(log, "existing installation") {
		t.Fatalf("platform reuse: %v\n%s", err, log)
	}
	for name, raw := range files {
		if !bytes.Equal(raw, read(name)) {
			t.Errorf("%s changed on repeat", name)
		}
	}
	for _, name := range []string{"agent-policy.yaml", "templates", "runtime-proofs", "runtime-keys", "join", "real-dsh.json"} {
		if _, err := os.Lstat(filepath.Join(out, name)); !os.IsNotExist(err) {
			t.Errorf("unexpected client artifact %s", name)
		}
	}
	if runtime.GOOS == "linux" {
		external := t.TempDir()
		enrollment := filepath.Join(out, "enrollment")
		if err := os.Rename(enrollment, enrollment+".saved"); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(external, enrollment); err != nil {
			t.Fatal(err)
		}
		before := safeInstallationFiles(t, external)
		if _, err := run(); err == nil || before != safeInstallationFiles(t, external) {
			t.Error("prepare accepted a symlinked enrollment directory or changed its target")
		}
	}
	for _, flag := range []string{"-image", "-fixture", "-runtime-proofs", "-real-dsh-metadata"} {
		if err := exec.Command(bootstrap, "-out", out, flag, "unused").Run(); err == nil {
			t.Fatalf("retired installation option accepted: %s", flag)
		}
	}
}
