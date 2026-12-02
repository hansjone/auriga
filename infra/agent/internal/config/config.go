// Package config loads auriga-agent settings (file + AURIGA_AGENT_* env).
package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// Config drives auriga-agent. Defaults are safe: no public listen.
type Config struct {
	// Server is the platform base URL used by `join` (https://host:port).
	Server string `json:"server"`
	// DataRoot is <data>/ in the node-agent layout (agent/, instances/, …).
	DataRoot string `json:"dataRoot"`
	// Drivers lists enabled runtime kinds (A1: fake is always available for tests).
	Drivers []string `json:"drivers"`
	// MaxConcurrentPrepare limits parallel prepare/start work.
	MaxConcurrentPrepare int `json:"maxConcurrentPrepare"`
	// ControlEndpoint overrides the endpoint from join (tests / recovery).
	ControlEndpoint string `json:"controlEndpoint"`
	// AgentVersion reported in Hello / Join.
	AgentVersion string `json:"agentVersion"`
	// AllowInsecure permits grpc:// and http:// endpoints (local dev / tests only).
	AllowInsecure bool `json:"allowInsecure"`
	// IngressAdvertiseHost is the externally reachable DNS name/IP (no port).
	IngressAdvertiseHost string `json:"ingressAdvertiseHost"`
	// Capacity is what this node offers to the scheduler (reported in Hello).
	// Zero fields are filled from the host where possible (see DetectCapacity).
	Capacity Capacity `json:"capacity"`
	// SharedDshPreparation enables only durable member-directory preparation.
	// Runtime profile, process lifecycle and member-session adapters are separate dependencies.
	SharedDshPreparation *SharedDshPreparation `json:"sharedDshPreparation,omitempty"`
	SharedDshRuntime     *SharedDshRuntime     `json:"sharedDshRuntime,omitempty"`
	// LegacyWorkspaceArchive opts in to copy-only requests from the control stream.
	LegacyWorkspaceArchive bool `json:"legacyWorkspaceArchive,omitempty"`
}

type SharedDshPreparation struct {
	Backend       string `json:"backend,omitempty"`
	ImageBytes    int64  `json:"imageBytes,omitempty"`
	MkfsBinary    string `json:"mkfsBinary,omitempty"`
	LosetupBinary string `json:"losetupBinary,omitempty"`
	QuotaBinary   string `json:"quotaBinary"`
	QuotaMount    string `json:"quotaMount"`
	ProjectFirst  uint32 `json:"projectFirst"`
	ProjectLast   uint32 `json:"projectLast"`
}

type SharedDshRuntime struct {
	DedicatedProfileFile string `json:"dedicatedProfileFile,omitempty"`
	TemplateFile         string `json:"templateFile"`
	ProfileFile          string `json:"profileFile"`
	PortsModuleFile      string `json:"portsModuleFile"`
	ServicesFile         string `json:"servicesFile"`
	HostConfigFile       string `json:"hostConfigFile"`
}

// Capacity mirrors nodev1.Capacity. MaxInstances 0 means unlimited.
type Capacity struct {
	CPUMillis    int64 `json:"cpuMillis"`
	MemoryMB     int64 `json:"memoryMB"`
	DiskGB       int64 `json:"diskGB"`
	MaxInstances int64 `json:"maxInstances"`
}

func defaultDataRoot() string {
	if runtime.GOOS == "windows" {
		pd := os.Getenv("ProgramData")
		if pd == "" {
			pd = `C:\ProgramData`
		}
		return filepath.Join(pd, "auriga")
	}
	return "/var/lib/auriga"
}

// Default returns safe defaults (loopback-oriented; agent does not listen).
func Default() Config {
	return Config{
		DataRoot:             defaultDataRoot(),
		Drivers:              []string{"fake"},
		MaxConcurrentPrepare: 4,
		AgentVersion:         "0.0.0-dev",
	}
}

// Load reads optional JSON config then applies environment overrides.
func Load(path string) (Config, error) {
	cfg := Default()
	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			return Config{}, fmt.Errorf("read config: %w", err)
		}
		if err := json.Unmarshal(raw, &cfg); err != nil {
			return Config{}, fmt.Errorf("parse config: %w", err)
		}
	}
	applyEnv(&cfg)
	if raw, ok := os.LookupEnv("AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE"); ok {
		switch raw {
		case "true":
			cfg.LegacyWorkspaceArchive = true
		case "false":
			cfg.LegacyWorkspaceArchive = false
		default:
			return Config{}, fmt.Errorf("AURIGA_AGENT_LEGACY_WORKSPACE_ARCHIVE must be true or false")
		}
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func applyEnv(cfg *Config) {
	set := func(key string, dst *string) {
		if v := os.Getenv(key); v != "" {
			*dst = v
		}
	}
	set("AURIGA_AGENT_SERVER", &cfg.Server)
	set("AURIGA_AGENT_DATA_ROOT", &cfg.DataRoot)
	set("AURIGA_AGENT_CONTROL_ENDPOINT", &cfg.ControlEndpoint)
	set("AURIGA_AGENT_VERSION", &cfg.AgentVersion)
	set("AURIGA_AGENT_INGRESS_ADVERTISE_HOST", &cfg.IngressAdvertiseHost)
	if v := os.Getenv("AURIGA_AGENT_DRIVERS"); v != "" {
		parts := strings.Split(v, ",")
		out := make([]string, 0, len(parts))
		for _, p := range parts {
			p = strings.TrimSpace(p)
			if p != "" {
				out = append(out, p)
			}
		}
		cfg.Drivers = out
	}
	if v := os.Getenv("AURIGA_AGENT_MAX_CONCURRENT_PREPARE"); v != "" {
		n, err := strconv.Atoi(v)
		if err == nil && n > 0 {
			cfg.MaxConcurrentPrepare = n
		}
	}
	setInt := func(key string, dst *int64) {
		if v := os.Getenv(key); v != "" {
			if n, err := strconv.ParseInt(v, 10, 64); err == nil && n >= 0 {
				*dst = n
			}
		}
	}
	setInt("AURIGA_AGENT_CAPACITY_CPU_MILLIS", &cfg.Capacity.CPUMillis)
	setInt("AURIGA_AGENT_CAPACITY_MEMORY_MB", &cfg.Capacity.MemoryMB)
	setInt("AURIGA_AGENT_CAPACITY_DISK_GB", &cfg.Capacity.DiskGB)
	setInt("AURIGA_AGENT_CAPACITY_MAX_INSTANCES", &cfg.Capacity.MaxInstances)
	if v := os.Getenv("AURIGA_AGENT_ALLOW_INSECURE"); v != "" {
		b, err := strconv.ParseBool(v)
		if err == nil {
			cfg.AllowInsecure = b
		}
	}
}

// Validate checks required fields for a running agent.
func (c Config) Validate() error {
	if c.DataRoot == "" {
		return fmt.Errorf("dataRoot is required")
	}
	if c.MaxConcurrentPrepare < 1 {
		return fmt.Errorf("maxConcurrentPrepare must be >= 1")
	}
	return nil
}

// AgentDir is <data>/agent.
func (c Config) AgentDir() string { return filepath.Join(c.DataRoot, "agent") }

// InstancesDir is <data>/instances.
func (c Config) InstancesDir() string { return filepath.Join(c.DataRoot, "instances") }

// ArtifactsDir is <data>/artifacts.
func (c Config) ArtifactsDir() string { return filepath.Join(c.DataRoot, "artifacts") }

// BackupsDir is <data>/backups.
func (c Config) BackupsDir() string { return filepath.Join(c.DataRoot, "backups") }
