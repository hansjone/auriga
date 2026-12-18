package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// DSH 不继承平台部署环境。空 Docker 配置避免把宿主代理凭据注入容器。
// --env-file、-f - 和独立项目目录同时隔离 cwd 的 .env 与 Compose 文件。
func dshDockerEnv(data string) ([]string, error) {
	host := os.Getenv("DOCKER_HOST")
	if host == "" {
		host = "unix:///var/run/docker.sock"
	}
	if err := localDockerEndpoint(host); err != nil {
		return nil, err
	}
	if c := os.Getenv("DOCKER_CONTEXT"); c != "" && c != "default" {
		return nil, errors.New("云端 DSH 只使用本机 Docker，请取消非默认 DOCKER_CONTEXT")
	}
	return []string{"PATH=" + os.Getenv("PATH"), "DOCKER_HOST=" + host, "DOCKER_CONFIG=" + filepath.Join(data, ".auriga-dsh", "docker"),
		"COMPOSE_DISABLE_ENV_FILE=1", "COMPOSE_ANSI=never"}, nil
}

type dshDocker func(io.Reader, io.Writer, ...string) error

func newDSHDocker(ctx context.Context, data string, lock *os.File) (dshDocker, error) {
	env, err := dshDockerEnv(data)
	if err != nil {
		return nil, err
	}
	run := dshDocker(func(in io.Reader, out io.Writer, args ...string) error {
		// 同一打开文件描述上的 flock 由 Docker CLI 与其继承描述符的 Compose
		// 子进程共同持有。即使运维进程被 SIGKILL，仍须等旧命令结束才能再操作。
		return commandEnvFilesLimit(ctx, 7*time.Minute, in, out, env, []*os.File{lock}, "docker", args...)
	})
	v, err := run.capture("compose", "version", "--short")
	if err != nil {
		return nil, fmt.Errorf("请安装系统级 Docker Compose 2.29+ 插件：%w", err)
	}
	if err := checkComposeVersion(string(v)); err != nil {
		return nil, err
	}
	return run, nil
}

func (d dshDocker) capture(args ...string) ([]byte, error) {
	var b bytes.Buffer
	err := d(nil, &b, args...)
	return bytes.TrimSpace(b.Bytes()), err
}

// 记录原始引用及 Engine .Id。classic 的配置 ID 与仓库摘要不可互换。
func (d dshDocker) image(ref string) (dshImage, error) {
	raw, err := d.capture("image", "inspect", ref)
	if err != nil {
		return dshImage{}, fmt.Errorf("无法检查本机镜像，请先验签并加载 %s：%w", ref, err)
	}
	var images []struct {
		ID, Os, Architecture string
		RepoDigests          []string
		Config               struct {
			Labels  map[string]string
			Volumes map[string]any
		}
	}
	if err := json.Unmarshal(raw, &images); err != nil || len(images) != 1 {
		return dshImage{}, errors.New("本机 Docker 未返回唯一镜像")
	}
	im := images[0]
	image := dshImage{Ref: ref, ID: im.ID}
	if !image.valid() || strings.Contains(ref, "@") && !slices.Contains(im.RepoDigests, ref) {
		return dshImage{}, errors.New("本机镜像 ID 或仓库摘要与指定引用不符")
	}
	if im.Os != "linux" || im.Architecture != "amd64" || im.Config.Labels["io.auriga.dsh.cloud"] != "1" || len(im.Config.Volumes) != 0 {
		return dshImage{}, errors.New("需要 linux/amd64 云端 DSH 镜像，标签 io.auriga.dsh.cloud=1，且不能声明匿名卷")
	}
	return image, nil
}

const dshOwnerLabel = "io.auriga.dsh.owner"
const dshEdgeMount = "/run/auriga/edge"
const dshDeploymentEnv = "AURIGA_CLOUD_DEPLOYMENT_ID"
const dshImageEnv = "AURIGA_CLOUD_IMAGE_ID"

func (d dshDocker) compose(data string, s dshState, imageID string, out io.Writer, args ...string) error {
	bind := func(src, dst string) map[string]any {
		return map[string]any{"type": "bind", "source": src, "target": dst, "bind": map[string]bool{"create_host_path": false}}
	}
	labels := map[string]string{dshOwnerLabel: s.Owner}
	env := map[string]string{"AURIGA_INSTANCE_ID": s.InstanceID, "AURIGA_TENANT_ID": s.TenantID}
	mounts := []map[string]any{
		bind(path.Join(data, "homes", s.InstanceID), "/home/dsh"),
		bind(path.Join(data, "access", s.InstanceID, "socket"), "/run/auriga/cloud"),
	}
	if !s.legacy {
		edge := bind(path.Join(data, ".auriga-dsh", "edge"), dshEdgeMount)
		edge["read_only"] = true
		mounts = append(mounts, edge)
		env[dshDeploymentEnv], env[dshImageEnv] = s.deploymentID(), imageID
	}
	service := map[string]any{
		"image": imageID, "platform": "linux/amd64", "pull_policy": "never", "command": []string{"cloud"},
		"container_name": "auriga-dsh-" + s.InstanceID, "labels": labels,
		"environment": env,
		"read_only":   true, "user": "200000:200000", "cap_drop": []string{"ALL"},
		"security_opt": []string{"no-new-privileges:true"}, "init": true, "tmpfs": []string{"/tmp:rw,nosuid,nodev,mode=1777"},
		"restart":     "unless-stopped",
		"volumes":     mounts,
		"healthcheck": map[string]any{"test": []string{"CMD", "node", "/opt/fixture/cloud/health.mjs"}, "interval": "10s", "timeout": "5s", "start_period": "120s", "retries": 8},
	}
	spec := map[string]any{"services": map[string]any{"dsh": service}, "networks": map[string]any{"default": map[string]any{"driver": "bridge", "labels": labels}}}
	raw, err := json.Marshal(spec)
	if err != nil {
		return err
	}
	prefix := []string{"compose", "--project-name", s.project(), "--project-directory", filepath.Join(data, ".auriga-dsh"), "--env-file", "/dev/null", "-f", "-"}
	return d(bytes.NewReader(raw), out, append(prefix, args...)...)
}

func (d dshDocker) up(data string, s dshState, imageID string, recreate bool) error {
	args := []string{"up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "300"}
	if recreate {
		args = append(args, "--force-recreate")
	}
	return d.compose(data, s, imageID, io.Discard, append(args, "dsh")...)
}
