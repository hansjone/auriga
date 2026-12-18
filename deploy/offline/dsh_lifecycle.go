package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"slices"
	"strings"
)

type dshStatus struct {
	dshAgent
	Project       string    `json:"project"`
	Current       *dshImage `json:"current"`
	Previous      *dshImage `json:"previous,omitempty"`
	Pending       *dshImage `json:"pending,omitempty"`
	ContainerID   string    `json:"containerId,omitempty"`
	ImageID       string    `json:"imageId,omitempty"`
	State         string    `json:"state"`
	Health        string    `json:"health,omitempty"`
	hasEdgeConfig bool
}

func (d dshDocker) ids(kind, filter string) ([]string, error) {
	args := []string{kind, "ls", "--no-trunc", "--format", "{{.ID}}", "--filter", filter}
	if kind == "container" {
		args = append(args, "--all")
	}
	raw, err := d.capture(args...)
	if err != nil {
		return nil, err
	}
	ids := strings.Fields(string(raw))
	for _, id := range ids {
		if !hex64.MatchString(id) {
			return nil, errors.New("本机 Docker 返回了无效资源 ID")
		}
	}
	return ids, nil
}

// Compose 会按项目标签收敛服务、按名称复用网络。先逐一确认归属，绝不接管其他项目。
// 容器名全机唯一，项目名额外带本地随机标记，另一个 --data 无法据此操作同 UUID 的实例。
func (d dshDocker) status(s dshState) (dshStatus, error) {
	project := s.project()
	view := dshStatus{dshAgent: s.dshAgent, Project: project, Current: s.Current, Previous: s.Previous, Pending: s.Pending, State: "missing"}
	ids, err := d.ids("container", "label=com.docker.compose.project="+project)
	if err != nil {
		return view, err
	}
	named, err := d.ids("container", "name=^/auriga-dsh-"+s.InstanceID+"$")
	if err != nil {
		return view, err
	}
	for _, id := range named {
		if !slices.Contains(ids, id) {
			return view, errors.New("同名容器不属于本实例，拒绝接管")
		}
	}
	for _, id := range ids {
		raw, err := d.capture("container", "inspect", id)
		if err != nil {
			return view, err
		}
		var containers []struct {
			Image  string
			Config struct {
				Labels map[string]string
				Env    []string
			}
			Mounts []struct {
				Type, Source, Destination string
				RW                        *bool
			}
			State struct {
				Status string
				Health struct{ Status string }
			}
		}
		if err := json.Unmarshal(raw, &containers); err != nil || len(containers) != 1 {
			return view, errors.New("无法核实容器归属")
		}
		c := containers[0]
		labels := c.Config.Labels
		if labels[dshOwnerLabel] != s.Owner || labels["com.docker.compose.project"] != project || labels["com.docker.compose.service"] != "dsh" {
			return view, errors.New("当前 Compose 项目含不属于本实例的容器，拒绝操作")
		}
		view.ContainerID, view.ImageID, view.State, view.Health = id, c.Image, c.State.Status, c.State.Health.Status
		for _, mount := range c.Mounts {
			if mount.Destination == dshEdgeMount && mount.Type == "bind" && mount.RW != nil && !*mount.RW &&
				mount.Source == path.Join(s.Data, ".auriga-dsh", "edge") {
				view.hasEdgeConfig = slices.Contains(c.Config.Env, dshDeploymentEnv+"="+s.deploymentID()) &&
					slices.Contains(c.Config.Env, dshImageEnv+"="+c.Image)
			}
		}
	}
	// 中断的 Compose recreate 可能同时留下旧容器和临时容器。已逐个验证所有权，
	// 允许显式重试换版或回退，由 Compose 收敛；不能拿其中一个的健康冒充成功。
	if len(ids) > 1 {
		view.ContainerID, view.ImageID, view.State, view.Health = "", "", "recreating", ""
		view.hasEdgeConfig = false
	}
	network := project + "_default"
	networks, err := d.ids("network", "name=^"+network+"$")
	if err != nil {
		return view, err
	}
	if len(networks) > 1 {
		return view, errors.New("同名 Docker 网络不唯一")
	}
	for _, id := range networks {
		raw, err := d.capture("network", "inspect", id)
		if err != nil {
			return view, err
		}
		var nets []struct {
			Name, Driver string
			Labels       map[string]string
			Containers   map[string]any
		}
		if err := json.Unmarshal(raw, &nets); err != nil || len(nets) != 1 {
			return view, errors.New("无法核实网络归属")
		}
		n := nets[0]
		if n.Name != network || n.Driver != "bridge" || n.Labels[dshOwnerLabel] != s.Owner || n.Labels["com.docker.compose.project"] != project || n.Labels["com.docker.compose.network"] != "default" {
			return view, errors.New("同名网络不属于本实例，拒绝复用")
		}
		for endpoint := range n.Containers {
			if !slices.Contains(ids, endpoint) {
				return view, errors.New("实例网络连接了其他容器，拒绝复用")
			}
		}
	}
	return view, nil
}

func (v dshStatus) ready(imageID string) bool {
	return v.ImageID == imageID && v.State == "running" && v.Health == "healthy"
}

func (d dshDocker) operate(o dshOptions, s dshState, out io.Writer, save func(dshState) error) error {
	before, err := d.status(s)
	if err != nil {
		return err
	}
	encode := json.NewEncoder(out).Encode
	switch o.action {
	case "status":
		return encode(before)
	case "logs", "stop":
		s.legacy = !before.hasEdgeConfig
		if before.State == "missing" {
			if o.action == "stop" {
				return encode(before)
			}
			return errors.New("容器尚未创建，无日志可查")
		}
		image := s.Current
		if s.Pending != nil {
			image = s.Pending
		}
		if o.action == "logs" {
			return d.compose(o.data, s, image.ID, out, "logs", "--no-color", "--tail", "100", "--timestamps", "dsh")
		}
		if err := d.compose(o.data, s, image.ID, io.Discard, "stop", "dsh"); err != nil {
			return err
		}
		after, err := d.status(s)
		if err != nil {
			return err
		}
		return encode(after)
	}

	target := s.Current
	switch o.action {
	case "deploy":
		if s.TenantID != o.tenant || s.Name != o.name || s.Current != nil && (s.Current.Ref != o.image || s.Pending != nil) || s.Pending != nil && s.Pending.Ref != o.image {
			return errors.New("实例已登记，参数冲突或换版未完成；请检查 status，换版使用 upgrade")
		}
		if s.Pending != nil {
			target = s.Pending
		}
	case "upgrade":
		if s.Current != nil && s.Pending != nil && s.Pending.Ref != o.image {
			return errors.New("上次换版未完成，请重试原命令或先执行 rollback")
		}
		target = nil
	case "rollback":
		if s.Pending == nil {
			target = s.Previous
		}
		if target == nil {
			return errors.New("尚无可回退的成功版本")
		}
	case "start", "restart":
		if s.Pending != nil || target == nil {
			return errors.New("部署或升级未完成，请重试或执行 rollback")
		}
	default:
		return errors.New("未知 dsh 操作")
	}

	if target == nil {
		candidate, err := d.image(o.image)
		if err != nil {
			return err
		}
		target = &candidate
	} else if _, err := d.image(target.ID); err != nil {
		return err
	}

	if o.action == "start" || o.action == "restart" || o.action == "deploy" && s.Current != nil {
		if before.State != "missing" && before.ImageID != target.ID {
			return errors.New("实际镜像与登记版本不符，请检查 status 后显式换版或回退")
		}
	}
	// 旧版没有 release.json。也可能在首次写入 current 与公开版本之间中断，
	// 此时仅凭实际容器上完整的新版挂载和身份，才可在重试时补发。
	repair := s.legacy && before.hasEdgeConfig && s.Current != nil && s.Pending == nil && before.ImageID == s.Current.ID
	if o.action == "upgrade" || repair {
		s.legacy = false
	}
	// 先写待验证版本，再允许 Compose 改容器。只有确实运行在目标镜像且健康后才切换
	// current。重试和回退只需要所选本地镜像，不依赖失败版本的容器或仓库引用。
	if o.action == "deploy" && s.Current == nil || o.action == "upgrade" {
		s.Pending = target
		if err := save(s); err != nil {
			return err
		}
	}
	if o.action == "restart" && before.State != "missing" {
		if err := d.compose(o.data, s, target.ID, io.Discard, "restart", "dsh"); err != nil {
			return err
		}
	}
	recreate := !s.legacy && before.ImageID == target.ID && !before.hasEdgeConfig
	if !before.ready(target.ID) || o.action == "restart" || recreate {
		if err := d.up(o.data, s, target.ID, recreate); err != nil {
			return fmt.Errorf("DSH 启动失败，请检查 status 和 logs，未自动回滚：%w", err)
		}
	}
	after, err := d.status(s)
	if err != nil {
		return err
	}
	if !after.ready(target.ID) || !s.legacy && !after.hasEdgeConfig {
		return errors.New("DSH 未在目标镜像上健康运行或公钥挂载、部署身份不符，未自动回滚")
	}
	if s.Pending != nil || o.action == "rollback" || repair {
		if s.Current != nil && s.Current.ID != target.ID {
			s.Previous = s.Current
		}
		s.Current, s.Pending = target, nil
		if err := save(s); err != nil {
			return err
		}
		after.Current, after.Previous, after.Pending = s.Current, s.Previous, nil
	}
	return encode(after)
}
