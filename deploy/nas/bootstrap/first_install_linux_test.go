package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.yaml.in/yaml/v3"
)

// Verify the platform producer no longer provisions a host agent. The Linux
// Go CI job runs this test; Windows cannot exercise the POSIX init/render chain.
func TestNASFirstInstallWithoutHostAgent(t *testing.T) {
	if os.Geteuid() != 0 {
		if os.Getenv("AURIGA_NAS_REQUIRE_ROOT_TEST") == "1" {
			t.Fatal("required NAS first installation test must run as Linux root")
		}
		t.Skip("NAS fixed uid10001 installation requires the explicit root first installation CI step")
	}
	nasRoot, err := filepath.Abs("..")
	if err != nil {
		t.Fatal(err)
	}
	for _, command := range []string{"sh", "openssl"} {
		if _, err := exec.LookPath(command); err != nil {
			t.Fatalf("Linux deployment integration requires %s: %v", command, err)
		}
	}
	for _, access := range []string{"domain", "ip", "proxy"} {
		t.Run(access, func(t *testing.T) {
			base, err := os.MkdirTemp("", "auriga-first-install-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(base) })
			if err := os.Chmod(base, 0o755); err != nil {
				t.Fatal(err)
			}
			dataRoot := filepath.Join(base, "srv", "container", "auriga-first-install-test")
			if err := os.MkdirAll(dataRoot, 0o755); err != nil {
				t.Fatal(err)
			}
			stackEnv := "AURIGA_DATA_ROOT=" + dataRoot + "\nAURIGA_ACCESS_FILE=" + filepath.Join(nasRoot, "access-"+access+".example.json") + "\nAURIGA_INTERNAL_SUBNET=192.0.2.128/26\nAURIGA_INTERNAL_EDGE_IP=192.0.2.138\nAURIGA_LAN_SUBNET=192.0.2.0/26\nAURIGA_EDGE_LAN_IP=192.0.2.10\n"
			if err := os.WriteFile(filepath.Join(dataRoot, "stack.env"), []byte(stackEnv), 0o600); err != nil {
				t.Fatal(err)
			}
			// Build the public binary before invoking the install scripts; the NAS never compiles.
			bin := filepath.Join(base, "bin")
			if err := os.Mkdir(bin, 0o755); err != nil {
				t.Fatal(err)
			}
			build := exec.Command("go", "build", "-o", filepath.Join(bin, "auriga-nas-bootstrap"), ".")
			build.Dir = filepath.Join(nasRoot, "bootstrap")
			build.Env = deploymentTestEnv(nasRoot, dataRoot)
			if output, err := build.CombinedOutput(); err != nil {
				t.Fatalf("prebuild NAS binary: %v\n%s", err, output)
			}
			env := append(deploymentTestEnv(nasRoot, dataRoot), "AURIGA_NAS_BOOTSTRAP_BINARY="+filepath.Join(bin, "auriga-nas-bootstrap"))
			for _, script := range []string{"init.sh", "render.sh"} {
				ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
				cmd := exec.CommandContext(ctx, "sh", filepath.Join(nasRoot, "scripts", script))
				cmd.Env = env
				output, err := cmd.CombinedOutput()
				cancel()
				if err != nil {
					t.Fatalf("real %s failed: %v\n%s", script, err, output)
				}
			}
			for _, path := range []string{"config/agent.env", "config/materials/agent-policy.yaml", "data/agent", "data/registry", "join", "socket-share"} {
				if _, err := os.Lstat(filepath.Join(dataRoot, path)); !os.IsNotExist(err) {
					t.Fatalf("retired host path %s: %v", path, err)
				}
			}
			for _, name := range []string{"platform", "edge"} {
				raw, err := os.ReadFile(filepath.Join(dataRoot, "config", name+".env"))
				if err != nil || len(raw) == 0 {
					t.Fatalf("%s configuration missing: %v", name, err)
				}
				for _, retired := range []string{"AURIGA_AGENT_", "AURIGA_EDGE_MANAGED_", "AURIGA_WORKSPACE_NODE_", "AURIGA_WORKSPACE_MANAGED_"} {
					if strings.Contains(string(raw), retired) {
						t.Fatalf("retired %s configuration for %s", retired, name)
					}
				}
			}
		})
	}
}

func deploymentTestEnv(nasRoot, dataRoot string) []string {
	env := make([]string, 0, len(os.Environ())+4)
	for _, value := range os.Environ() {
		if strings.HasPrefix(value, "AURIGA_") || strings.HasPrefix(value, "NAS_") || strings.HasPrefix(value, "GOWORK=") {
			continue
		}
		env = append(env, value)
	}
	return append(env, "NAS_ROOT="+nasRoot, "AURIGA_DATA_ROOT="+dataRoot, "NAS_ALLOW_NONROOT=0", "GOWORK=off")
}

func TestNASDoesNotProvisionManagedAgent(t *testing.T) {
	root := ".."
	for _, name := range []string{"docker-compose.yml", "collab-compose.yml"} {
		raw, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		var doc struct{ Services map[string]yaml.Node }
		if err := yaml.Unmarshal(raw, &doc); err != nil || len(doc.Services) == 0 {
			t.Fatalf("invalid Compose project %s: %v", name, err)
		}
		_, host := doc.Services["agent"]
		_, registry := doc.Services["registry"]
		if host || registry || strings.Contains(string(raw), "AURIGA_AGENT_MANAGED_INSTALLATION_FILE") {
			t.Fatalf("%s provisions a retired host service", name)
		}
	}
	if _, err := os.Lstat(filepath.Join(root, "managed-identity-compose.yml")); !os.IsNotExist(err) {
		t.Fatal("retired managed identity overlay is present")
	}
}
