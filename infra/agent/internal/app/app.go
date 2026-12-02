// Package app wires auriga-agent commands (join / run).
package app

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/artifacts"
	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/conn"
	"github.com/hansjone/auriga/infra/agent/internal/enroll"
	"github.com/hansjone/auriga/infra/agent/internal/identity"
	"github.com/hansjone/auriga/infra/agent/internal/ingress"
	"github.com/hansjone/auriga/infra/agent/internal/observer"
	"github.com/hansjone/auriga/infra/agent/internal/policy"
	"github.com/hansjone/auriga/infra/agent/internal/reconciler"
	"github.com/hansjone/auriga/infra/agent/internal/runtime"
	"github.com/hansjone/auriga/infra/agent/internal/state"
	"github.com/hansjone/auriga/infra/agent/internal/storage"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"github.com/hansjone/auriga/infra/gen/deploymentconfig"
)

// Version is set by main.
var Version = "0.0.0-dev"

// RunCLI parses args and executes join / run / --version.
func RunCLI(args []string, out, logs io.Writer) error {
	if len(args) == 0 {
		logger := slog.New(slog.NewJSONHandler(logs, nil)).With("service", "agent")
		logger.Info("agent ready", "version", Version, "hint", "use join or run")
		return nil
	}
	if args[0] == "--version" || args[0] == "-version" {
		_, err := fmt.Fprintln(out, "auriga-agent", Version)
		return err
	}

	switch args[0] {
	case "join":
		return runJoin(args[1:], logs)
	case "run":
		return runAgent(args[1:], logs)
	case "recover-runtime":
		return recoverRuntime(args[1:], out, logs)
	case "render-shared-host-config":
		return renderSharedHostConfig(args[1:], out, logs)
	default:
		return fmt.Errorf("unknown command %q (want join|run|recover-runtime|--version)", args[0])
	}
}

func runJoin(args []string, logs io.Writer) error {
	fs := flag.NewFlagSet("join", flag.ContinueOnError)
	fs.SetOutput(logs)
	server := fs.String("server", "", "platform URL (https://host:port)")
	token := fs.String("token", "", "one-time enrollment token (prefer --token-file or env)")
	tokenFile := fs.String("token-file", "", "read token from file")
	caSHA := fs.String("ca-sha256", "", "platform CA SPKI SHA-256 (hex)")
	configPath := fs.String("config", "", "optional JSON config path")
	dataRoot := fs.String("data-root", "", "override data root")
	force := fs.Bool("force", false, "compatibility flag; existing identity/trust cannot be replaced; use certificate renewal")
	allowInsecure := fs.Bool("allow-insecure", false, "allow grpc:// http:// (local dev only)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		return err
	}
	if *dataRoot != "" {
		cfg.DataRoot = *dataRoot
	}
	if *server != "" {
		cfg.Server = *server
	}
	cfg.AgentVersion = Version
	if *allowInsecure {
		cfg.AllowInsecure = true
	}
	tok, err := enroll.ReadToken(*token, *tokenFile)
	if err != nil {
		return err
	}
	logger := slog.New(slog.NewJSONHandler(logs, nil)).With("service", "agent")
	if err := ensureLayout(cfg); err != nil {
		return err
	}
	_, err = enroll.Join(context.Background(), enroll.Options{
		Server:        cfg.Server,
		Token:         tok,
		CAFingerprint: *caSHA,
		DataRoot:      cfg.DataRoot,
		AgentDir:      cfg.AgentDir(),
		AgentVersion:  cfg.AgentVersion,
		Logger:        logger,
		AllowInsecure: cfg.AllowInsecure,
		Force:         *force,
	})
	return err
}

func runAgent(args []string, logs io.Writer) error {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	fs.SetOutput(logs)
	configPath := fs.String("config", "", "optional JSON config path")
	dataRoot := fs.String("data-root", "", "override data root")
	allowInsecure := fs.Bool("allow-insecure", false, "allow grpc:// http:// (local dev only)")
	ingressListen := fs.String("ingress-listen", "", "TCP listen for edge mTLS (multi-node); empty = local only")
	ingressLocal := fs.String("ingress-local", "", "unix socket or Windows pipe name for single-node ingress")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := config.Load(*configPath)
	if err != nil {
		return err
	}
	if *dataRoot != "" {
		cfg.DataRoot = *dataRoot
	}
	if *allowInsecure {
		cfg.AllowInsecure = true
	}
	cfg.AgentVersion = Version
	logger := slog.New(slog.NewJSONHandler(logs, nil)).With("service", "agent")
	if err := ensureLayout(cfg); err != nil {
		return err
	}

	store, err := state.Open(cfg.AgentDir())
	if err != nil {
		return err
	}
	defer func() { _ = store.Close() }()

	driverName := runtime.PrimaryDriverName(cfg.Drivers)
	// config.Default still lists "fake" (A1). For `run` with no drivers override,
	// A2 defaults to Docker. Explicit AURIGA_AGENT_DRIVERS or JSON drivers win.
	if os.Getenv("AURIGA_AGENT_DRIVERS") == "" && *configPath == "" && driverName == "fake" {
		driverName = "docker"
	}
	polPath := os.Getenv("AURIGA_AGENT_POLICY_FILE")
	if polPath == "" {
		polPath = filepath.Join(cfg.DataRoot, "agent-policy.yaml")
	}
	pol, err := policy.Load(polPath)
	if err != nil {
		return fmt.Errorf("load policy: %w", err)
	}
	nodeLabels, err := resolveNodeLabels(pol, os.Getenv("AURIGA_AGENT_LABELS"))
	if err != nil {
		return fmt.Errorf("resolve node labels: %w", err)
	}
	var surface instanceSurface
	dockerCfg := runtime.DockerConfig{DataRoot: cfg.DataRoot, Policy: pol}
	if driverName != "fake" {
		surface, err = instanceSurfaceFromEnv()
		if err != nil {
			return err
		}
		dockerCfg = surface.dockerConfig(dockerCfg)
	}
	inner, err := runtime.SelectDriver(driverName, dockerCfg)
	if err != nil {
		return err
	}
	driver := runtime.Driver(inner)
	if docker, ok := inner.(*runtime.Docker); ok {
		proofsDir := os.Getenv("AURIGA_AGENT_RUNTIME_PROOFS_DIR")
		if proofsDir == "" {
			proofsDir = filepath.Join(cfg.AgentDir(), "runtime-proofs")
		}
		docker.Activation = &runtime.ReleaseActivation{Store: store, ProofsDir: proofsDir, Policy: func() policy.Policy { return docker.Policy }}
	}
	var prep *runtime.Preparing
	if driverName != "fake" {
		art := artifacts.New(cfg.ArtifactsDir(), pol)
		if docker, ok := inner.(*runtime.Docker); ok {
			docker.Activation.Artifacts = art
		}
		prep = &runtime.Preparing{
			Executions: store,
			Inner:      inner,
			Specs:      store,
			Artifacts:  art,
			Layout:     &storage.Layout{InstancesDir: cfg.InstancesDir()},
			UIDs:       storage.NewUIDTable(cfg.AgentDir()),
			Policy:     pol,
			// The instance-facing HTTP entry, never the gRPC control address.
			Access:           surface.Access,
			ProxyBypassHosts: append([]string{dockerCfg.PlatformHost, dockerCfg.PortalHost}, dockerCfg.ManagedHosts...),
			Chown:            storage.Lchown,
		}
		if mat, loadErr := identity.Load(cfg.AgentDir()); loadErr == nil {
			prep.SealingPrivate = mat.SealingPrivate
		}
		prep.Unified = runtime.NewUnifiedManager(prep.Layout, inner, store, cfg.AgentDir())
		driver = prep
	}
	rec := reconciler.New(store, driver, logger, cfg.MaxConcurrentPrepare)
	defer rec.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if prep != nil {
		gcEvery, err := artifactGCInterval()
		if err != nil {
			return err
		}
		prep.Log = logger
		defer prep.StartGC(ctx, gcEvery)()
	}

	reg := ingress.NewMapRegistry()
	targets := &observer.SliceTargets{}
	shared, err := sharedPreparation(cfg, driverName)
	if err != nil {
		return err
	}
	docker, _ := inner.(*runtime.Docker)
	poolRuntime, err := sharedRuntime(ctx, cfg, shared, docker, reg)
	if err != nil {
		return err
	}
	archive, err := legacyArchive(cfg, driverName, rec)
	if err != nil {
		return err
	}
	sess := conn.New(conn.Config{
		LegacyArchive: archive,
		AgentDir:      cfg.AgentDir(),
		AgentVersion:  cfg.AgentVersion,
		ControlURL:    cfg.ControlEndpoint,
		Drivers:       []nodev1.RuntimeKind{nodev1.RuntimeKind_RUNTIME_KIND_DOCKER},
		Logger:        logger,
		Reconciler:    rec,
		Store:         store,
		AllowInsecure: cfg.AllowInsecure,
		Capacity:      helloCapacity(cfg.DetectCapacity()),
		Labels:        nodeLabels,
		SharedPools:   shared,
		SharedRuntime: poolRuntime,
		OnWelcome: func(welcome *nodev1.Welcome) {
			if poolRuntime != nil && welcome.ServerTime != nil && welcome.ServerTime.CheckValid() == nil {
				if resources, ok := poolRuntime.Resources.(*runtime.PoolMaterializer); ok {
					resources.TrustServerTime(welcome.ServerTime.AsTime())
				}
			}
		},
	})
	if poolRuntime != nil {
		go func() {
			ticker := time.NewTicker(15 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					poolRuntime.Watch(ctx)
				}
			}
		}()
	}
	io, err := startIngressAndObserver(ctx, cfg, logger, *ingressListen, *ingressLocal, reg, targets, sess)
	if err != nil {
		return err
	}
	defer io.Stop()
	sess.SetIngressEndpoint(io.Endpoint)

	bridge := newInstanceBridge(cfg, driver, reg, targets)
	if docker, ok := inner.(*runtime.Docker); ok {
		docker.SetEndpointRevoker(bridge.remove)
	}
	rec.SyncEndpoint = bridge.Sync
	rec.Sink = sess.StatusSink()
	rec.StartHealthChecks(ctx, 15*time.Second)

	logger.Info("agent starting", "version", Version, "data_root", cfg.DataRoot, "driver", driverName)
	return sess.Run(ctx)
}

// defaultArtifactGCInterval is how often cached artifacts are collected
// besides the collection after each prepare.
const defaultArtifactGCInterval = 6 * time.Hour

// artifactGCInterval reads AURIGA_AGENT_ARTIFACT_GC_INTERVAL (Go duration,
// "0" disables the periodic run).
func artifactGCInterval() (time.Duration, error) {
	raw := os.Getenv("AURIGA_AGENT_ARTIFACT_GC_INTERVAL")
	if raw == "" {
		return defaultArtifactGCInterval, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < 0 {
		return 0, fmt.Errorf("AURIGA_AGENT_ARTIFACT_GC_INTERVAL: invalid duration %q", raw)
	}
	return d, nil
}

// instanceSurface keeps validated public and internal installation origins together.
type instanceSurface struct {
	Access              deploymentconfig.Config
	EdgeContainer       string
	EgressContainer     string
	ManagedPlatformHost string
	ManagedIdentityHost string
}

func (s instanceSurface) dockerConfig(base runtime.DockerConfig) runtime.DockerConfig {
	base.EdgeContainer = s.EdgeContainer
	base.EgressContainer = s.EgressContainer
	base.PlatformHost, base.PortalHost, base.ManagedHosts = "", "", nil
	if s.EdgeContainer != "" {
		base.PlatformHost = s.Access.InstanceControl().DnsAlias
		portal := s.Access.PortalOrigin()
		if portal.Scheme == "https" && net.ParseIP(portal.Host) == nil {
			base.PortalHost = portal.Host
		}
		for _, host := range []string{s.ManagedPlatformHost, s.ManagedIdentityHost} {
			if host != "" {
				base.ManagedHosts = append(base.ManagedHosts, host)
			}
		}
	}
	return base
}

// instanceSurfaceFromEnv never derives trust from control URLs or legacy host-only variables.
func instanceSurfaceFromEnv() (instanceSurface, error) {
	for _, key := range []string{"AURIGA_AGENT_INSTANCE_PLATFORM_URL", "AURIGA_AGENT_INSTANCE_PARENT_DOMAIN", "AURIGA_AGENT_DOCKER_EDGE_CONTAINER"} {
		if os.Getenv(key) != "" {
			return instanceSurface{}, fmt.Errorf("%s is obsolete; use AURIGA_DEPLOYMENT_ACCESS_FILE", key)
		}
	}
	file := os.Getenv("AURIGA_DEPLOYMENT_ACCESS_FILE")
	if file == "" {
		return instanceSurface{}, fmt.Errorf("AURIGA_DEPLOYMENT_ACCESS_FILE required for managed instance runtime")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return instanceSurface{}, fmt.Errorf("read deployment access: %w", err)
	}
	access, err := deploymentconfig.Load(raw)
	if err != nil {
		return instanceSurface{}, fmt.Errorf("load deployment access: %w", err)
	}
	allowedOrigins := os.Getenv("AURIGA_LINKS_ALLOWED_ORIGINS")
	managedHost, err := managedOriginHost(os.Getenv("AURIGA_AGENT_MANAGED_PLATFORM_ORIGIN"), allowedOrigins)
	if err != nil {
		return instanceSurface{}, err
	}
	// The receipt-checked static identity may use the exact approved access
	// portal without a duplicate allowlist entry, as the NAS bootstrap does.
	identityHost, err := managedIdentityHost(os.Getenv("AURIGA_AGENT_MANAGED_INSTALLATION_FILE"), allowedOrigins+","+access.PortalURL())
	if err != nil {
		return instanceSurface{}, err
	}
	egress := os.Getenv("AURIGA_AGENT_EGRESS_CONTAINER")
	if egress != "" && egress != strings.TrimSuffix(access.InstanceControl().EdgeContainer, "-edge")+"-egress" {
		return instanceSurface{}, fmt.Errorf("egress container must belong to the validated installation")
	}
	return instanceSurface{Access: access, EdgeContainer: access.InstanceControl().EdgeContainer, EgressContainer: egress, ManagedPlatformHost: managedHost, ManagedIdentityHost: identityHost}, nil
}

func ensureLayout(cfg config.Config) error {
	for _, dir := range []string{cfg.AgentDir(), cfg.InstancesDir(), cfg.ArtifactsDir(), cfg.BackupsDir()} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("mkdir %s: %w", dir, err)
		}
	}
	_ = os.WriteFile(filepath.Join(cfg.AgentDir(), ".layout"), []byte("auriga-agent\n"), 0o644)
	return nil
}

func helloCapacity(c config.Capacity) *nodev1.Capacity {
	out := &nodev1.Capacity{CpuMillis: c.CPUMillis, MemoryMb: c.MemoryMB, DiskGb: c.DiskGB}
	if c.MaxInstances > 0 {
		max := c.MaxInstances
		out.MaxInstances = &max
	}
	return out
}

// resolveNodeLabels merges optional AURIGA_AGENT_LABELS with agent-policy.yaml labels.
// Policy labels take precedence over environment labels.
func resolveNodeLabels(pol policy.Policy, envRaw string) (map[string]string, error) {
	if err := policy.ValidateLabels(pol.Labels); err != nil {
		return nil, err
	}
	envLabels, err := policy.ParseLabelsEnv(envRaw)
	if err != nil {
		return nil, err
	}
	if len(envLabels) == 0 && len(pol.Labels) == 0 {
		return nil, nil
	}
	out := make(map[string]string, len(envLabels)+len(pol.Labels))
	for k, v := range envLabels {
		out[k] = v
	}
	for k, v := range pol.Labels {
		out[k] = v
	}
	return out, nil
}
