package app

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/hansjone/auriga/infra/agent/internal/config"
	"github.com/hansjone/auriga/infra/agent/internal/policy"
	"github.com/hansjone/auriga/infra/agent/internal/runtime"
	"github.com/hansjone/auriga/infra/agent/internal/state"
	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	"google.golang.org/protobuf/encoding/protojson"
)

func recoverRuntime(args []string, out, logs io.Writer) (err error) {
	fs := flag.NewFlagSet("recover-runtime", flag.ContinueOnError)
	fs.SetOutput(logs)
	data := fs.String("data-root", "", "original agent data root (required)")
	instance := fs.String("instance", "", "recorded affected instance ID")
	agent := fs.String("stopped-agent", "", "exact original stopped compose agent container ID")
	template := fs.String("initial-preparation-template", "", "original signed runtime template for a failed initial dedicated preparation")
	failedBootstrap := fs.Bool("failed-initial-bootstrap", false, "recover a first DSH bootstrap that exited before admission")
	expect := fs.String("expect", "", "apply only this inspect expectation; empty means inspect only")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 || *data == "" || !filepath.IsAbs(*data) || *instance == "" || *agent == "" || (*failedBootstrap && *template == "") {
		return fmt.Errorf("recover-runtime requires --data-root, --instance and --stopped-agent")
	}
	cfg := config.Default()
	cfg.DataRoot = filepath.Clean(*data)
	store, err := state.OpenOfflineRecovery(cfg.AgentDir())
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, store.Close()) }()
	policyPath := os.Getenv("AURIGA_AGENT_POLICY_FILE")
	if policyPath == "" {
		policyPath = filepath.Join(cfg.DataRoot, "agent-policy.yaml")
	}
	pol, err := policy.Load(policyPath)
	if err != nil {
		return fmt.Errorf("load original policy: %w", err)
	}
	d, err := runtime.NewDocker(runtime.DockerConfig{DataRoot: cfg.DataRoot, Policy: pol})
	if err != nil {
		return err
	}
	proofs := os.Getenv("AURIGA_AGENT_RUNTIME_PROOFS_DIR")
	if proofs == "" {
		proofs = filepath.Join(cfg.AgentDir(), "runtime-proofs")
	}
	d.Activation = &runtime.ReleaseActivation{Store: store, ProofsDir: proofs, Policy: func() policy.Policy { return d.Policy }}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var snapshot state.RecoverySnapshot
	if *template == "" {
		snapshot, err = d.RecoverInterruptedRuntime(ctx, store, *instance, *agent, *expect)
	} else {
		info, err := os.Lstat(*template)
		if err != nil || !filepath.IsAbs(*template) || !info.Mode().IsRegular() || info.Size() > 4<<20 {
			return fmt.Errorf("absolute original runtime template required")
		}
		raw, err := os.ReadFile(*template)
		if err != nil {
			return err
		}
		var spec nodev1.InstanceSpec
		if err = protojson.Unmarshal(raw, &spec); err != nil {
			return err
		}
		if *failedBootstrap {
			snapshot, err = d.RecoverInitialDedicatedBootstrap(ctx, store, spec.Dsh, *instance, *agent, *expect)
		} else {
			snapshot, err = d.RecoverInitialDedicatedPreparation(ctx, store, spec.Dsh, *instance, *agent, *expect)
		}
		if err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(struct {
		state.RecoverySnapshot
		Applied bool `json:"applied"`
	}{snapshot, *expect != ""})
}
