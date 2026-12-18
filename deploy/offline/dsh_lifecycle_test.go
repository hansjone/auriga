package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type dshFixture struct {
	t                                  *testing.T
	state                              dshState
	runningImage, stateLabel, health   string
	owner, networkOwner, project       string
	failImage, missingImage, failStage string
	upImages                           []string
	operations                         []string
	environment                        []string
	mounts                             []map[string]any
	forceRecreate, omitEdge            bool
}

func testDSHState(id string) dshState {
	return dshState{dshAgent: dshAgent{SchemaVersion: 1, InstanceID: id, TenantID: dshTestTenant, Name: "云端客户端"}, Data: filepath.FromSlash("/srv/cloud"), Owner: bytesDigest([]byte(id))}
}

func (f *dshFixture) run(in io.Reader, out io.Writer, a ...string) error {
	f.t.Helper()
	s := f.state
	if f.project == "" && len(a) > 0 && a[0] == "container" {
		for _, v := range a {
			if p, ok := strings.CutPrefix(v, "label=com.docker.compose.project="); ok {
				f.project = p
			}
		}
	}
	project := f.project
	container := strings.Repeat("c", 64)
	network := strings.Repeat("d", 64)
	send := func(data any) error { return json.NewEncoder(out).Encode(data) }
	switch a[0] + " " + a[1] {
	case "image inspect":
		if a[2] == f.missingImage {
			return errors.New("本地无镜像")
		}
		return send([]any{map[string]any{"Id": a[2], "Os": "linux", "Architecture": "amd64", "Config": map[string]any{"Labels": map[string]string{"io.auriga.dsh.cloud": "1"}}}})
	case "container ls":
		if !slices.Contains(a, "label=com.docker.compose.project="+project) && !slices.Contains(a, "name=^/auriga-dsh-"+s.InstanceID+"$") {
			f.t.Fatalf("容器查询未限定项目 %v", a)
		}
		if f.runningImage != "" {
			_, err := fmt.Fprintln(out, container)
			return err
		}
		return nil
	case "network ls":
		if !slices.Contains(a, "name=^"+project+"_default$") {
			f.t.Fatal(a)
		}
		if f.networkOwner != "" {
			_, err := fmt.Fprintln(out, network)
			return err
		}
		return nil
	case "network inspect":
		if a[2] != network {
			f.t.Fatal(a)
		}
		return send([]any{map[string]any{"Name": project + "_default", "Driver": "bridge", "Labels": map[string]string{"com.docker.compose.project": project, "com.docker.compose.network": "default", dshOwnerLabel: f.networkOwner}}})
	case "container inspect":
		if a[2] != container {
			f.t.Fatal(a)
		}
		return send([]any{map[string]any{
			"Image": f.runningImage, "Name": "/auriga-dsh-" + s.InstanceID,
			"Config": map[string]any{"Image": f.runningImage, "Env": f.environment, "Labels": map[string]string{dshOwnerLabel: f.owner, "com.docker.compose.project": project, "com.docker.compose.service": "dsh"}},
			"Mounts": f.mounts,
			"State":  map[string]any{"Status": f.stateLabel, "Health": map[string]string{"Status": f.health}},
		}})
	case "compose --project-name":
		if a[2] != project || a[len(a)-1] != "dsh" {
			f.t.Fatal(a)
		}
		var spec struct {
			Services map[string]struct {
				Image       string
				Labels      map[string]string
				Environment map[string]string
				Volumes     []struct {
					Type, Source, Target string
					ReadOnly             bool `json:"read_only"`
				}
			}
		}
		if err := json.NewDecoder(in).Decode(&spec); err != nil {
			f.t.Fatal(err)
		}
		service := spec.Services["dsh"]
		action := a[slices.Index(a, "-")+1]
		f.operations = append(f.operations, action)
		switch action {
		case "logs":
			_, err := io.WriteString(out, "最近日志\n")
			return err
		case "stop":
			f.stateLabel = "exited"
		case "start", "restart":
			f.stateLabel = "running"
		case "up":
			f.upImages = append(f.upImages, service.Image)
			f.forceRecreate = slices.Contains(a, "--force-recreate")
			f.environment = nil
			for k, v := range service.Environment {
				f.environment = append(f.environment, k+"="+v)
			}
			f.mounts = nil
			for _, m := range service.Volumes {
				if f.omitEdge && m.Target == "/run/auriga/edge" {
					continue
				}
				f.mounts = append(f.mounts, map[string]any{"Type": m.Type, "Source": m.Source, "Destination": m.Target, "RW": !m.ReadOnly})
			}
			f.networkOwner = service.Labels[dshOwnerLabel]
			if f.failImage == service.Image && f.failStage == "missing" {
				f.runningImage = ""
				return errors.New("新容器创建失败")
			}
			f.owner = f.networkOwner
			f.runningImage, f.stateLabel, f.health = service.Image, "running", "healthy"
			if f.failImage == service.Image {
				f.health = "unhealthy"
				if f.failStage != "silent" {
					return errors.New("新镜像启动失败")
				}
			}
		default:
			f.t.Fatalf("未预期的 Compose 操作 %q", a)
		}
		return nil
	}
	f.t.Fatalf("未预期的 Docker 调用 %q", a)
	return nil
}

func newDSHFixture(t *testing.T, id string) *dshFixture {
	return &dshFixture{t: t, state: testDSHState(id)}
}

func (f *dshFixture) call(o dshOptions) (string, error) {
	var out bytes.Buffer
	err := dshDocker(f.run).operate(o, f.state, &out, func(s dshState) error {
		// 模拟每次命令都从上一次原子落盘的状态启动，指针不能在失败时悄悄串改。
		raw, err := json.Marshal(s)
		if err != nil {
			return err
		}
		f.state = dshState{}
		return json.Unmarshal(raw, &f.state)
	})
	return out.String(), err
}

func (f *dshFixture) options(action, image string) dshOptions {
	s := f.state
	return dshOptions{data: filepath.FromSlash("/srv/cloud"), action: action, id: s.InstanceID, tenant: s.TenantID, name: s.Name, image: image}
}

func (f *dshFixture) must(action, image string) string {
	f.t.Helper()
	out, err := f.call(f.options(action, image))
	if err != nil {
		f.t.Fatalf("%s: %v", action, err)
	}
	if action != "logs" && (!json.Valid([]byte(out)) || strings.Contains(out, f.state.Owner)) {
		f.t.Fatalf("输出失真或泄露私有信息 %q", out)
	}
	return out
}

func TestDSHLifecycle(t *testing.T) {
	f := newDSHFixture(t, dshTestID)
	f.must("deploy", dshTestOld)
	f.must("deploy", dshTestOld)
	if len(f.upImages) != 1 {
		t.Fatalf("重复部署重建了容器 %v", f.upImages)
	}
	for _, mutate := range []func(*dshOptions){
		func(o *dshOptions) { o.tenant = dshTestID },
		func(o *dshOptions) { o.name = "其他名称" },
		func(o *dshOptions) { o.image = dshTestNew },
	} {
		o := f.options("deploy", dshTestOld)
		mutate(&o)
		if _, err := f.call(o); err == nil {
			t.Fatal("同 ID 参数冲突未拒绝")
		}
	}
	if out := f.must("stop", ""); !strings.Contains(out, "exited") {
		t.Fatal(out)
	}
	f.must("start", "")
	f.must("restart", "")
	if out := f.must("logs", ""); out != "最近日志\n" {
		t.Fatal(out)
	}
	if _, err := f.call(f.options("rollback", "")); err == nil {
		t.Fatal("首版不应可以回退")
	}
	f.must("upgrade", dshTestNew)
	if f.state.Previous.ID != dshTestOld || f.state.Current.ID != dshTestNew || f.state.Pending != nil {
		t.Fatal(f.state)
	}
	f.must("rollback", "")
	if f.state.Current.ID != dshTestOld || f.runningImage != dshTestOld {
		t.Fatal(f.state)
	}
}

func TestDSHFailedUpgradeRollback(t *testing.T) {
	for _, stage := range []string{"missing", "unhealthy", "silent"} {
		t.Run(stage, func(t *testing.T) {
			f := newDSHFixture(t, dshTestID)
			f.must("deploy", dshTestOld)
			f.failImage, f.failStage = dshTestNew, stage
			if _, err := f.call(f.options("upgrade", dshTestNew)); err == nil {
				t.Fatal("假报升级成功")
			}
			if f.state.Current.ID != dshTestOld || f.state.Pending.ID != dshTestNew || !slices.Equal(f.upImages, []string{dshTestOld, dshTestNew}) {
				t.Fatal("没有保留原版，或执行了自动回滚")
			}
			f.missingImage = dshTestNew
			f.must("status", "")
			if _, err := f.call(f.options("restart", "")); err == nil {
				t.Fatal("隐式更换了待恢复版本")
			}
			f.must("rollback", "")
			if f.runningImage != dshTestOld || f.state.Current.ID != dshTestOld || f.state.Pending != nil {
				t.Fatal(f.state)
			}
		})
	}
}

func TestDSHFirstFailureAndRetry(t *testing.T) {
	f := newDSHFixture(t, dshTestID)
	f.failImage = dshTestOld
	if _, err := f.call(f.options("deploy", dshTestOld)); err == nil || f.state.Current != nil {
		t.Fatal("首启失败写了成功版本")
	}
	if _, err := f.call(f.options("deploy", dshTestNew)); err == nil {
		t.Fatal("覆盖冲突镜像")
	}
	f.must("upgrade", dshTestNew)
	if f.state.Current.ID != dshTestNew || f.state.Previous != nil {
		t.Fatal(f.state)
	}
}

func TestDSHCloudCompose(t *testing.T) {
	f := newDSHFixture(t, dshTestID)
	f.omitEdge = true
	if _, err := f.call(f.options("deploy", dshTestOld)); err == nil || f.state.Current != nil {
		t.Fatal("缺少只读挂载却确认了目标镜像")
	}
	f.omitEdge = false
	f.must("deploy", dshTestOld)
	id := sha256Hex([]byte("auriga.cloud.v1:" + f.state.Owner))
	for _, image := range []string{dshTestOld, dshTestNew} {
		f.must("upgrade", image)
		if !slices.Contains(f.environment, "AURIGA_CLOUD_DEPLOYMENT_ID="+id) ||
			!slices.Contains(f.environment, "AURIGA_CLOUD_IMAGE_ID="+image) ||
			strings.Contains(strings.Join(f.environment, " "), f.state.Owner) {
			t.Fatal("换版时部署身份漂移、目标镜像错误或泄露了私有标记")
		}
	}
}

func TestDSHInspectRejectsEdgeDrift(t *testing.T) {
	for name, change := range map[string]func(*dshFixture){
		"read-write": func(f *dshFixture) { f.mounts[2]["RW"] = true },
		"missing-rw": func(f *dshFixture) { delete(f.mounts[2], "RW") },
		"source":     func(f *dshFixture) { f.mounts[2]["Source"] = "/srv/other/.auriga-dsh/edge" },
		"deployment": func(f *dshFixture) { f.environment = []string{"AURIGA_CLOUD_IMAGE_ID=" + dshTestOld} },
		"image": func(f *dshFixture) {
			f.environment = []string{"AURIGA_CLOUD_DEPLOYMENT_ID=" + f.state.deploymentID(), "AURIGA_CLOUD_IMAGE_ID=" + dshTestNew}
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := newDSHFixture(t, dshTestID)
			f.must("deploy", dshTestOld)
			change(f)
			f.must("upgrade", dshTestOld)
			if len(f.upImages) != 2 || !f.forceRecreate {
				t.Fatal("相同镜像的错误挂载或环境没有修复")
			}
		})
	}
}

func TestDSHIsolation(t *testing.T) {
	f, g := newDSHFixture(t, dshTestID), newDSHFixture(t, dshTestTenant)
	f.must("deploy", dshTestOld)
	g.must("deploy", dshTestNew)
	if f.state.project() == g.state.project() {
		t.Fatal("项目混用")
	}
	for _, action := range []string{"stop", "restart", "logs", "upgrade", "rollback"} {
		for _, network := range []bool{false, true} {
			f.owner, f.networkOwner = f.state.Owner, f.state.Owner
			if network {
				f.networkOwner = g.state.Owner
			} else {
				f.owner = g.state.Owner
			}
			o := f.options(action, dshTestNew)
			if _, err := f.call(o); err == nil || len(f.operations) != 1 {
				t.Fatalf("%s 误操作不属于本实例的资源", action)
			}
		}
	}
}

func TestDSHStateWriteFailure(t *testing.T) {
	for _, failure := range []int{1, 2} {
		f := newDSHFixture(t, dshTestID)
		f.must("deploy", dshTestOld)
		writes := 0
		err := dshDocker(f.run).operate(f.options("upgrade", dshTestNew), f.state, io.Discard, func(next dshState) error {
			writes++
			if writes == failure {
				return errors.New("模拟磁盘已满")
			}
			f.state = next
			return nil
		})
		if err == nil || f.state.Current.ID != dshTestOld {
			t.Fatal("写入私有状态失败时报告换版成功")
		}
		if failure == 1 {
			if len(f.upImages) != 1 || f.state.Pending != nil {
				t.Fatal("记录目标失败仍换版")
			}
		} else {
			if f.state.Pending.ID != dshTestNew || f.runningImage != dshTestNew {
				t.Fatal("提交版本失败后丢失待恢复状态")
			}
			f.must("rollback", "")
			if f.runningImage != dshTestOld {
				t.Fatal("回退未生效")
			}
		}
	}
}

func TestDSHRejectSameNameOutsideProject(t *testing.T) {
	s := testDSHState(dshTestID)
	d := dshDocker(func(in io.Reader, out io.Writer, args ...string) error {
		if args[0] != "container" || args[1] != "ls" {
			t.Fatalf("未核查归属就执行 %v", args)
		}
		if slices.Contains(args, "name=^/auriga-dsh-"+dshTestID+"$") {
			_, err := fmt.Fprintln(out, strings.Repeat("e", 64))
			return err
		}
		return nil
	})
	if _, err := d.status(s); err == nil || !strings.Contains(err.Error(), "同名容器") {
		t.Fatalf("应拒绝同名外部容器 %v", err)
	}
}
