package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// 只在本测试程序内模拟 auriga → docker → compose。外层精确杀掉拿锁进程，
// 让已读完输入的插件继续运行，验证新的运维进程不能提前获得同一把锁。
func TestDSHComposeSurvivesParentLock(t *testing.T) {
	if dir := os.Getenv("AURIGA_TEST_DSH_LOCK_HELPER"); dir != "" {
		t.Setenv("PATH", dir+":/usr/bin:/bin")
		t.Setenv("DOCKER_CONTEXT", "")
		t.Setenv("DOCKER_HOST", "unix:///dev/null")
		f, err := os.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = f.Close() }()
		if err := lockDSHDirectory(f); err != nil {
			t.Fatal(err)
		}
		d, err := newDSHDocker(context.Background(), dir, f)
		if err != nil {
			t.Fatal(err)
		}
		if err := d(strings.NewReader("config\n"), io.Discard, "compose", "up"); err != nil {
			t.Fatal(err)
		}
		return
	}

	dir := t.TempDir()
	// 模拟 Docker CLI 把工作交给插件。CLI 先退出，子进程还在执行。
	docker := `#!/bin/sh
set -eu
if [ "$1 $2" = 'compose version' ]; then echo '2.40.3'; exit; fi
base=${0%/*}
read -r config
[ "$config" = config ]
"$base/plugin" &
while [ ! -e "$base/ready" ]; do sleep 0.01; done
while [ ! -e "$base/exit-cli" ]; do sleep 0.01; done
: > "$base/cli-stopped"
`
	plugin := `#!/bin/sh
set -eu
base=${0%/*}
: > "$base/ready"
i=0
while [ ! -e "$base/finish" ] && [ "$i" -lt 500 ]; do i=$((i+1)); sleep 0.02; done
: > "$base/done"
`
	for name, script := range map[string]string{"docker": docker, "plugin": plugin} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	mark := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	wait := func(cond func() bool) {
		t.Helper()
		deadline := time.Now().Add(6 * time.Second)
		for !cond() {
			if time.Now().After(deadline) {
				t.Fatal("假引擎未在限时内到达预期状态")
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	seen := func(name string) bool {
		_, err := os.Stat(filepath.Join(dir, name))
		return err == nil
	}
	helper := exec.Command(os.Args[0], "-test.run=^TestDSHComposeSurvivesParentLock$")
	helper.Env = append(os.Environ(), "AURIGA_TEST_DSH_LOCK_HELPER="+dir)
	helper.Stderr = os.Stderr
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		mark("exit-cli")
		mark("finish")
		if helper.ProcessState == nil {
			_ = helper.Process.Kill()
			_ = helper.Wait()
		}
	}()
	wait(func() bool { return seen("ready") })
	if err := helper.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	if err := helper.Wait(); err == nil {
		t.Fatal("父进程未被终止")
	}
	next, err := os.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = next.Close() }()
	assertBusy := func() {
		t.Helper()
		if err := lockDSHDirectory(next); !errors.Is(err, syscall.EWOULDBLOCK) {
			t.Fatalf("旧命令尚在执行却能回退：%v", err)
		}
	}
	assertBusy()
	mark("exit-cli")
	wait(func() bool { return seen("cli-stopped") })
	assertBusy()
	mark("finish")
	wait(func() bool { return seen("done") && lockDSHDirectory(next) == nil })
}
