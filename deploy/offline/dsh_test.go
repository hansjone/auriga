package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

const (
	dshTestID     = "01234567-89ab-7cde-8abc-1234567890ab"
	dshTestTenant = "01234567-89ab-7cde-8abc-1234567890cd"
)

var dshTestOld = "sha256:" + strings.Repeat("a", 64)
var dshTestNew = "sha256:" + strings.Repeat("b", 64)

func TestDSHParseAndHelp(t *testing.T) {
	args := []string{"deploy", "--data", "/srv/cloud", "--id", dshTestID, "--tenant", dshTestTenant, "--name", "中文 显示名", "--image", dshTestOld}
	if _, err := parseDSH(args); err != nil {
		t.Fatal(err)
	}
	if _, err := parseDSH([]string{"list", "--data", "/srv/云端工作台"}); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"status", "start", "stop", "restart", "logs", "rollback", "list", "upgrade"} {
		a := []string{action, "--data=/srv/cloud"}
		if action != "list" {
			a = append(a, "--id", dshTestID)
		}
		if action == "upgrade" {
			a = append(a, "--image", "registry.example.com:5000/team/dsh@"+dshTestNew)
		}
		if _, err := parseDSH(a); err != nil {
			t.Fatal(err)
		}
	}
	for _, a := range [][]string{nil, {"deploy"}, {"rm", "--data", "/srv/cloud", "--id", dshTestID},
		{"list", "--data", "/srv/cloud", "--id", dshTestID}, {"status", "--data", "/srv/cloud"},
		{"rollback", "--data", "/srv/cloud", "--id", dshTestID, "--image", dshTestOld},
		{"upgrade", "--data", "/srv/cloud", "--id", dshTestID}, append(slices.Clone(args), "--id", dshTestID),
		append(slices.Clone(args), "--"), append(slices.Clone(args), "ignored"), append(slices.Clone(args), "--file", "/tmp/compose.yml")} {
		if _, err := parseDSH(a); err == nil {
			t.Errorf("接受了 %q", a)
		}
	}
	for i, bads := range map[int][]string{
		2: {"relative", "/", "/srv/../etc", "/srv//cloud", "/srv/$HOME", "/srv/cloud:/root", "/srv/\ncloud", "/srv/\\cloud"},
		4: {strings.ToUpper(dshTestID), "../other", dshTestID + "xyz"}, 6: {"", "invalid", strings.ToUpper(dshTestTenant)},
		8: {"", " ", "\n", "name\t", "--volume", string([]byte{0xff})},
		10: {"repo", "latest", "example.com/dsh:latest", "sha256:42", "foo:latest@" + dshTestOld, "registry.example.com:99999/dsh@" + dshTestOld,
			"bad@repo@" + dshTestNew, "-f@" + dshTestOld, "$TAG@" + dshTestOld, "../x@" + dshTestOld, strings.ToUpper(dshTestOld)},
	} {
		for _, bad := range bads {
			a := slices.Clone(args)
			a[i] = bad
			if _, err := parseDSH(a); err == nil {
				t.Errorf("接受了 %s=%q", a[i-1], bad)
			}
		}
	}
	for _, a := range [][]string{{"dsh", "--help"}, {"dsh", "deploy", "-h"}, {"dsh", "link", "-h"}, {"help", "dsh"}} {
		out, done, err := captureHelp(t, a)
		if !done || err != nil {
			t.Fatalf("%v: %v", a, err)
		}
		for _, want := range []string{"--image", "--tenant", "--data", "--name", "--id", "rollback", "敏感", "健康", "link", "--identity-keys"} {
			if !strings.Contains(out, want) {
				t.Errorf("帮助缺少 %q", want)
			}
		}
	}
	stubRunnerUID(t, map[string]string{"runner": "1001"})
	stubSudoConfig(t, runnerConfig("runner"), nil)
	if err := guardSudoCommand([]string{"dsh", "deploy"}, siteInvocation{Sudo: true, SudoUID: "1001", Root: true}); err == nil {
		t.Fatal("放行了运行器")
	}
}

func TestDSHImageIdentity(t *testing.T) {
	repo := "registry.example.com/cloud/dsh@" + dshTestNew
	for _, tc := range []struct {
		ref, id, platform, arch, cloud, digest string
		want                                   bool
	}{
		{dshTestOld, dshTestOld, "linux", "amd64", "1", "", true},
		{repo, dshTestOld, "linux", "amd64", "1", repo, true},
		{repo, dshTestOld, "linux", "amd64", "1", "registry.example.com/cloud/dsh@" + dshTestOld, false},
		{dshTestOld, dshTestNew, "linux", "amd64", "1", "", false},
		{dshTestOld, dshTestOld, "linux", "arm64", "1", "", false},
		{dshTestOld, dshTestOld, "windows", "amd64", "1", "", false},
		{dshTestOld, dshTestOld, "linux", "amd64", "0", "", false},
		{repo, "non-id", "linux", "amd64", "1", repo, false},
	} {
		d := dshDocker(func(in io.Reader, out io.Writer, a ...string) error {
			if !slices.Equal(a, []string{"image", "inspect", tc.ref}) {
				t.Fatalf("意外调用 %v", a)
			}
			_, err := fmt.Fprintf(out, `[{"Id":%q,"Os":%q,"Architecture":%q,"Config":{"Labels":{"io.auriga.dsh.cloud":%q}},"RepoDigests":[%q]}]`, tc.id, tc.platform, tc.arch, tc.cloud, tc.digest)
			return err
		})
		img, err := d.image(tc.ref)
		if tc.want != (err == nil) || tc.want && (img.Ref != tc.ref || img.ID != tc.id) {
			t.Errorf("%+v: %v %v", tc, img, err)
		}
	}
}

func TestDSHComposePolicy(t *testing.T) {
	data := "/srv/cloud"
	s := dshState{dshAgent: dshAgent{SchemaVersion: 1, InstanceID: dshTestID, TenantID: dshTestTenant, Name: "${SECRET}"}, Owner: strings.Repeat("d", 64)}
	d := dshDocker(func(in io.Reader, out io.Writer, a ...string) error {
		want := []string{"compose", "--project-name", s.project(), "--project-directory", filepath.Join(data, ".auriga-dsh"), "--env-file", "/dev/null", "-f", "-", "up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "300", "dsh"}
		if !slices.Equal(a, want) {
			t.Fatalf("Compose 参数 %q", a)
		}
		raw, err := io.ReadAll(in)
		if err != nil {
			return err
		}
		if bytes.Contains(raw, []byte("$")) || bytes.Contains(raw, []byte("SECRET")) || bytes.Contains(raw, []byte("docker.sock")) {
			t.Fatal(string(raw))
		}
		var spec struct{ Services, Networks map[string]map[string]any }
		if err := json.Unmarshal(raw, &spec); err != nil {
			t.Fatal(err)
		}
		service := spec.Services["dsh"]
		if len(spec.Services) != 1 || len(spec.Networks) != 1 || spec.Networks["default"]["driver"] != "bridge" {
			t.Fatal(string(raw))
		}
		for key, want := range map[string]string{
			"image": `"` + dshTestOld + `"`, "pull_policy": `"never"`, "user": `"200000:200000"`, "command": `["cloud"]`,
			"read_only": "true", "init": "true", "cap_drop": `["ALL"]`, "security_opt": `["no-new-privileges:true"]`,
			"environment": fmt.Sprintf(`{"AURIGA_CLOUD_DEPLOYMENT_ID":%q,"AURIGA_CLOUD_IMAGE_ID":%q,"AURIGA_INSTANCE_ID":%q,"AURIGA_TENANT_ID":%q}`,
				sha256Hex([]byte("auriga.cloud.v1:"+s.Owner)), dshTestOld, dshTestID, dshTestTenant),
			"restart": `"unless-stopped"`,
		} {
			got, err := json.Marshal(service[key])
			if err != nil || string(got) != want {
				t.Errorf("%s = %s，预期 %s", key, got, want)
			}
		}
		for _, key := range []string{"ports", "privileged", "network_mode", "build", "env_file", "entrypoint", "extends", "devices", "secrets", "volumes_from"} {
			if _, ok := service[key]; ok {
				t.Errorf("不允许 %s", key)
			}
		}
		for _, part := range []string{"/tmp", `"test":["CMD","node","/opt/fixture/cloud/health.mjs"]`, `"start_period":"120s"`, "/home/dsh", "/run/auriga/cloud", "/srv/cloud/homes/" + dshTestID, "/srv/cloud/access/" + dshTestID + "/socket"} {
			if !bytes.Contains(raw, []byte(part)) {
				t.Errorf("缺少 %s", part)
			}
		}
		mounts, err := json.Marshal(service["volumes"])
		if err != nil || !bytes.Contains(mounts, []byte(`{"bind":{"create_host_path":false},"read_only":true,"source":"/srv/cloud/.auriga-dsh/edge","target":"/run/auriga/edge","type":"bind"}`)) {
			t.Fatal("公钥目录未作为只读目录挂载")
		}
		if bytes.Count(raw, []byte(`"create_host_path":false`)) != 3 || bytes.Count(raw, []byte(s.Owner)) != 2 {
			t.Fatal(string(raw))
		}
		return nil
	})
	if err := d.up(data, s, dshTestOld, false); err != nil {
		t.Fatal(err)
	}
}

func TestDSHEnvironment(t *testing.T) {
	t.Setenv("COMPOSE_FILE", "/tmp/wrong.yml")
	t.Setenv("DOCKER_CONFIG", "/tmp/other")
	t.Setenv("DOCKER_HOST", "unix:///var/run/docker.sock")
	t.Setenv("DOCKER_CONTEXT", "")
	t.Setenv("HTTP_PROXY", "http://example.com")
	t.Setenv("AURIGA_CREDENTIAL", "do-not-copy")
	env, err := dshDockerEnv("/srv/cloud")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"PATH=" + os.Getenv("PATH"), "DOCKER_HOST=unix:///var/run/docker.sock",
		"DOCKER_CONFIG=" + filepath.Join("/srv/cloud", ".auriga-dsh", "docker"),
		"COMPOSE_DISABLE_ENV_FILE=1", "COMPOSE_ANSI=never"}
	slices.Sort(env)
	slices.Sort(want)
	if !slices.Equal(env, want) {
		t.Fatal("Docker 子进程环境超出白名单")
	}
	t.Setenv("DOCKER_HOST", "ssh://example.com")
	if _, err := dshDockerEnv("/srv/cloud"); err == nil {
		t.Fatal("接受远程 Docker")
	}
	t.Setenv("DOCKER_HOST", "")
	t.Setenv("DOCKER_CONTEXT", "remote")
	if _, err := dshDockerEnv("/srv/cloud"); err == nil {
		t.Fatal("接受未核实的 context")
	}
}

func TestDSHDirectoryPublication(t *testing.T) {
	for _, leaf := range []string{"access", "home", "socket"} {
		t.Run(leaf, func(t *testing.T) {
			base := t.TempDir()
			private := filepath.Join(base, "private")
			if err := os.Mkdir(private, 0700); err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(base, leaf)
			failure := fmt.Errorf("模拟 %s 初始化被中断", leaf)
			err := publishDSHDirectory(private, target, func(tmp string) error {
				if filepath.Dir(tmp) != private || tmp == target {
					t.Fatalf("暂存路径不受保护 %s", tmp)
				}
				if _, err := os.Lstat(target); !os.IsNotExist(err) {
					t.Fatal("尚未配置完成就暴露了目标")
				}
				return failure
			})
			if err != failure {
				t.Fatal(err)
			}
			if _, err := os.Lstat(target); !os.IsNotExist(err) {
				t.Fatal("初始化失败留下正式目录")
			}
			if entries, err := os.ReadDir(private); err != nil || len(entries) != 0 {
				t.Fatalf("暂存清理失败 %v %v", entries, err)
			}
			if err := publishDSHDirectory(private, target, func(tmp string) error { return os.Chmod(tmp, 0700) }); err != nil {
				t.Fatal(err)
			}
			if info, err := os.Lstat(target); err != nil || !info.IsDir() {
				t.Fatal("重试未发布目录")
			}
		})
	}
}
