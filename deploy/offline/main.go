package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	pathpkg "path"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var hex64 = regexp.MustCompile(`^[a-f0-9]{64}$`)
var immutable = regexp.MustCompile(`^([^\s]+@)?sha256:[a-f0-9]{64}$`)

func main() {
	if err := dispatch(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		// 已写进日志与收据的错误（deploy/rollback）不再重复打印，只按退出码退出。
		var reported *reportedError
		if !errors.As(err, &reported) {
			fmt.Fprintln(os.Stderr, "失败", err)
			if flagFailure != "" {
				fmt.Fprintf(os.Stderr, "运行 ./auriga %s --help 查看参数\n", flagFailure)
			}
		}
		os.Exit(exitCodeOf(err))
	}
}

func windowsClientCommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "client":
		return true
	case "deps":
		if len(args) > 1 && args[1] == "baseline" {
			return true
		}
		for _, a := range args[1:] {
			if a == "--client" {
				return true
			}
		}
	}
	return false
}

func dispatch(args []string) error {
	// Windows 上可看客户端相关命令（deps、client）的帮助；其余命令（含顶层帮助）仍按平台拒绝。
	if runtime.GOOS == "windows" && len(args) > 0 && (args[0] == "deps" || args[0] == "client") {
		if done, err := tryHelp(args); done {
			return err
		}
	}
	winClient := runtime.GOOS == "windows" && windowsClientCommand(args)
	if !winClient && (runtime.GOOS != "linux" || runtime.GOARCH != "amd64") {
		return errors.New("离线部署和构建仅支持 Linux amd64；Windows 上仅支持 auriga deps … --client、deps baseline --client 与 client build")
	}
	// 经 sudo 的运行器账户只能运行 deploy、rollback、status、history（D12、P3），在帮助与
	// 其余分派之前拦截。
	if len(args) > 0 {
		if err := guardSudoCommand(args, currentInvocation()); err != nil {
			return err
		}
	}
	if done, err := tryHelp(args); done {
		return err
	}
	if args[0] == "keygen" {
		return keygenCommand(args[1:])
	}
	if args[0] == "doctor" && len(args) > 1 && args[1] == "--build" {
		return buildDoctor(args[2:])
	}
	if args[0] == "bundle" {
		return bundle(args[1:])
	}
	if args[0] == "internal-offline-build" {
		return isolatedGateBuild(args[1:])
	}
	if args[0] == "internal-offline-cleanup" {
		return gateNamespaceCleanup(args[1:])
	}
	if args[0] == "devkit" {
		return devkit(args[1:])
	}
	if args[0] == "unpack" {
		return unpackCommand(args[1:])
	}
	if args[0] == "verify" {
		return verifyCommand(args[1:])
	}
	if args[0] == "release" {
		return releaseCommand(args[1:])
	}
	if args[0] == "changes" {
		return changesCommand(args[1:])
	}
	if args[0] == "client" {
		if runtime.GOARCH != "amd64" {
			return errors.New("客户端构建仅支持 Linux x64 和 Windows x64")
		}
		if len(args) < 2 {
			return errors.New("用法：auriga client build --version <SemVer>；运行 auriga client --help 查看说明")
		}
		if args[1] != "build" {
			return fmt.Errorf("未知 client 子命令 %s；可用 build", args[1])
		}
		return clientBuildCommand(args[2:], currentInvocation(), os.Stdout)
	}
	if winClient {
		if args[0] == "deps" {
			return depsCommand(args[1:])
		}
		return errors.New("Windows 上仅支持 auriga deps … --client、deps baseline --client 与 client build")
	}
	if os.Geteuid() != 0 {
		return errors.New("现场操作需要 sudo/root，以保护服务密钥及备份权限")
	}
	if args[0] == "dsh" {
		return dshCommand(args[1:], os.Stdout)
	}
	if args[0] == "trust" {
		return trustCommand(args[1:])
	}
	if args[0] == "deps" {
		return depsCommand(args[1:])
	}
	if args[0] == "deploy" {
		return deployCommand(args[1:], currentInvocation())
	}
	if args[0] == "adopt" {
		return adoptCommand(args[1:], currentInvocation())
	}
	if args[0] == "rollback" {
		return rollbackCommand(args[1:], currentInvocation())
	}
	if args[0] == "history" {
		return historyCommand(args[1:], currentInvocation(), os.Stdout)
	}
	if args[0] == "status" {
		if inv := currentInvocation(); inv.Sudo {
			if handled, err := restrictedStatus(args[1:], inv); handled {
				return err
			}
		}
	}
	if args[0] == "install" {
		o, err := parseInstall(args[1:])
		if err != nil {
			return err
		}
		return install(o)
	}
	if args[0] == "upgrade" {
		if len(args) < 2 || strings.HasPrefix(args[1], "--") {
			return errors.New("upgrade 需要新离线包路径")
		}
		f, dir, allow := newUpgradeFlags()
		if err := f.Parse(args[2:]); err != nil {
			return err
		}
		if f.NArg() != 0 {
			return errors.New("多余upgrade参数；升级只信任state固定的公钥")
		}
		data, err := dataPath(*dir)
		if err != nil {
			return err
		}
		return withLock(data, "upgrade", func() error { return upgradeAllowed(data, args[1], *allow) })
	}
	data, err := dataArgs(args[0], args[1:])
	if err != nil {
		return err
	}
	s, err := readState(data)
	if err != nil {
		return err
	}
	switch args[0] {
	case "doctor":
		return doctor(s)
	case "backup":
		return withLock(data, "backup", func() error { _, err := backup(s); return err })
	case "status":
		printDeploySummary(os.Stdout, s)
		return nas(s, args[0])
	case "logs":
		return compose(s, nil, "logs", "--tail", "100", "--timestamps")
	case "stop":
		return withLock(data, "stop", func() error { return nas(s, "stop") })
	default:
		return errors.New("未知命令，运行 ./auriga --help")
	}
}

func newUpgradeFlags() (*flag.FlagSet, *string, *bool) {
	f := flags("upgrade")
	dir := f.String("data", "/srv/auriga", "")
	allow := f.Bool("allow-unsigned", false, "")
	return f, dir, allow
}

func dataArgs(cmd string, args []string) (string, error) {
	// flag.Parse renders a successful --help for any name, so only
	// registered state commands may construct this flag set.
	switch cmd {
	case "doctor", "backup", "status", "logs", "stop":
	default:
		return "", errors.New("未知命令，运行 ./auriga --help")
	}
	f := flags(cmd)
	data := f.String("data", "/srv/auriga", "")
	if err := f.Parse(args); err != nil {
		return "", err
	}
	if f.NArg() != 0 {
		return "", errors.New("多余参数")
	}
	return dataPath(*data)
}

func dataPath(path string) (string, error) {
	if !pathpkg.IsAbs(path) || pathpkg.Clean(path) != path || strings.ContainsAny(path, " ,:$\n\r\t'\"\\") {
		return "", errors.New("数据目录必须是规范绝对物理路径")
	}
	if !strings.HasPrefix(pathpkg.Base(path), "auriga-") || len(strings.Split(strings.Trim(path, "/"), "/")) < 3 {
		path = pathpkg.Join(path, "auriga-data")
	}
	if len(strings.Split(strings.Trim(path, "/"), "/")) < 3 {
		return "", errors.New("数据目录至少需要三层路径")
	}
	return path, noSymlinks(path)
}

func noSymlinks(path string) error {
	for p := path; p != filepath.Dir(p); p = filepath.Dir(p) {
		info, err := os.Lstat(p)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("拒绝符号链接路径 %s", p)
		}
	}
	return nil
}

func command(input io.Reader, output io.Writer, env []string, name string, args ...string) error {
	return commandContext(context.Background(), input, output, env, name, args...)
}

func commandContext(parent context.Context, input io.Reader, output io.Writer, env []string, name string, args ...string) error {
	return commandContextLimit(parent, 60*time.Minute, input, output, env, name, args...)
}

func commandContextLimit(parent context.Context, limit time.Duration, input io.Reader, output io.Writer, env []string, name string, args ...string) error {
	return commandEnvLimit(parent, limit, input, output, append(os.Environ(), env...), name, args...)
}

// commandEnvLimit 同 commandContextLimit，但 fullEnv 是子进程的完整环境（不再追加继承的环境）。
func commandEnvLimit(parent context.Context, limit time.Duration, input io.Reader, output io.Writer, fullEnv []string, name string, args ...string) error {
	return commandEnvFilesLimit(parent, limit, input, output, fullEnv, nil, name, args...)
}

func commandEnvFilesLimit(parent context.Context, limit time.Duration, input io.Reader, output io.Writer, fullEnv []string, files []*os.File, name string, args ...string) error {
	ctx, cancel := context.WithTimeout(parent, limit)
	defer cancel()
	c := exec.CommandContext(ctx, name, args...)
	c.Stdin, c.Stdout, c.Stderr = input, output, os.Stderr
	c.Env = fullEnv
	c.ExtraFiles = files
	c.WaitDelay = 3 * time.Second
	if parent.Done() != nil {
		setGateProcessGroup(c)
		c.WaitDelay = 3 * time.Second
		defer func() {
			if ctx.Err() != nil && c.Process != nil {
				stopGateProcessGroup(c, true)
			}
		}()
	}
	if err := c.Run(); err != nil {
		return fmt.Errorf("%s 执行失败 %w", name, errors.Join(err, ctx.Err()))
	}
	return ctx.Err()
}

func capture(name string, args ...string) (string, error) {
	return captureContext(context.Background(), name, args...)
}

func captureContext(ctx context.Context, name string, args ...string) (string, error) {
	var b bytes.Buffer
	err := commandContext(ctx, nil, &b, nil, name, args...)
	return strings.TrimSpace(b.String()), err
}

func dockerReady() error {
	return dockerReadyContext(context.Background())
}

func dockerReadyContext(ctx context.Context) error {
	if _, err := exec.LookPath("docker"); err != nil {
		return errors.New("缺少 Docker Engine 和 Compose 插件，请用受信离线安装介质预装 Docker，随后重试")
	}
	endpoint := os.Getenv("DOCKER_HOST")
	if endpoint == "" || os.Getenv("DOCKER_CONTEXT") != "" {
		var err error
		endpoint, err = captureContext(ctx, "docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
		if err != nil {
			return err
		}
	}
	if err := localDockerEndpoint(endpoint); err != nil {
		return err
	}
	if _, err := captureContext(ctx, "docker", "info", "--format", "{{.ServerVersion}}"); err != nil {
		return errors.Join(errors.New("本机 Docker Engine 不可用，检查 docker 服务和 socket 权限"), ctx.Err())
	}
	v, err := captureContext(ctx, "docker", "compose", "version", "--short")
	if err != nil {
		return errors.Join(errors.New("缺少 Docker Compose 插件，需要 2.29+ "), ctx.Err())
	}
	return checkComposeVersion(v)
}

func checkComposeVersion(v string) error {
	var major, minor int
	if _, err := fmt.Sscanf(strings.TrimPrefix(v, "v"), "%d.%d", &major, &minor); err != nil || major < 2 || major == 2 && minor < 29 {
		return errors.New("需要 Compose 2.29+，请预装受信离线版本")
	}
	return nil
}

func packageRoot() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Dir(filepath.Dir(exe)), nil
}

// withLock 在统一站点锁（flock，见 acquireSiteLock）内执行 work；op 是写进锁文件的
// 操作名，第二个任务据此说明正在进行的操作。
func withLock(data, op string, work func() error) error {
	if err := os.MkdirAll(filepath.Dir(data), 0755); err != nil {
		return err
	}
	if err := trustedParent(filepath.Dir(data)); err != nil {
		return err
	}
	release, err := siteLock(data+".oneclick-lock", op)
	if err != nil {
		return err
	}
	defer release()
	return work()
}

// siteLock 是可注入点（跨平台单测替换）。
var siteLock = acquireSiteLock

func trustedParent(parent string) error {
	if runtime.GOOS == "windows" {
		return windowsTrustedParent(parent)
	}
	if err := noSymlinks(parent); err != nil {
		return err
	}
	for p := parent; ; p = filepath.Dir(p) {
		info, err := os.Stat(p)
		if err != nil {
			return err
		}
		owner, err := capture("stat", "-c", "%u", p)
		if err != nil {
			return err
		}
		if owner != "0" || !info.IsDir() || info.Mode().Perm()&0022 != 0 && (p == parent || info.Mode()&os.ModeSticky == 0) {
			return fmt.Errorf("数据目录祖先必须由root管理且不可被组或其他用户改写 %s", p)
		}
		if p == filepath.Dir(p) {
			return nil
		}
	}
}
