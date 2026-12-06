package main

import (
	"context"
	"errors"
	"sync"
	"time"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"google.golang.org/protobuf/proto"
)

// Same-generation Resolve reuse window. Matches plugin AUTHORITY_REUSE_MS:
// Watch ticks every second; coalescing ≤1s cuts RPC without delaying revoke.
const sharedResolveReuse = time.Second

// SharedDshConfig is an explicit installation adapter. No browser can choose its
// endpoint, credentials, trust roots, signing keys, or replay ledger.
type SharedDshConfig struct {
	RPC                  IAMRPCConfig `json:"rpc"`
	Hop                  IAMHopConfig `json:"hop"`
	NATSCredsFile        string       `json:"natsCredsFile"`
	NATSSeedFile         string       `json:"natsSeedFile,omitempty"`
	TicketPublicKeysFile string       `json:"ticketPublicKeysFile"`
	IdentityKeysFile     string       `json:"identityKeysFile"`
}

type sharedWorkspaceAuthority struct {
	rpc    *iamRPC
	client workspacev1.SharedDshServiceClient
	routes RouteStore
	tenant string

	resolveMu    sync.Mutex
	resolveCache map[string]sharedResolveHit
}

type sharedResolveHit struct {
	at       time.Time
	response *workspacev1.ResolveSharedDshResponse
}

func (a *sharedWorkspaceAuthority) IsShared(ctx context.Context, id string) (bool, error) {
	if !sharedUUID.MatchString(id) {
		return false, errors.New("shared.binding_mismatch")
	}
	route, err := a.routes.Get(ctx, id)
	if !sharedUUID.MatchString(a.tenant) || (err != nil && !errors.Is(err, ErrRouteNotFound)) ||
		(err == nil && (route == nil || route.InstanceID != id || route.TenantID != a.tenant)) {
		return false, errors.New("common.unavailable")
	}
	// Resolve a newly registered pool even before its route projection appears.
	// Missing routing can never select the legacy owner authentication path.
	ctx, cancel, err := a.rpc.sessionContext(ctx, a.tenant)
	if err != nil {
		return false, errors.New("common.unavailable")
	}
	defer cancel()
	result, err := a.client.GetSharedDshPool(ctx, &workspacev1.GetSharedDshPoolRequest{
		TenantId: a.tenant, PhysicalInstanceId: id,
	})
	if err != nil || result == nil || result.TenantId != a.tenant || result.PhysicalInstanceId != id {
		return false, errors.New("common.unavailable")
	}
	if !result.Registered {
		if result.Mode != "" || result.State != "" {
			return false, errors.New("common.unavailable")
		}
		return false, nil
	}
	if (result.Mode != "shared" && result.Mode != "dedicated") ||
		(result.State != "pending" && result.State != "ready" && result.State != "blocked") {
		return false, errors.New("common.unavailable")
	}
	return true, nil
}

func sharedProtoBinding(binding map[string]any) (*nodev1.SharedDshBinding, error) {
	if !sharedBinding(binding) {
		return nil, errors.New("shared.binding_mismatch")
	}
	mode := nodev1.DshInstanceMode_DSH_INSTANCE_MODE_SHARED
	if binding["mode"] == "dedicated" {
		mode = nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED
	}
	return &nodev1.SharedDshBinding{
		TenantId: sharedString(binding["tenantId"]), MemberId: sharedString(binding["memberId"]),
		PlacementId: sharedString(binding["placementId"]), PhysicalInstanceId: sharedString(binding["physicalInstanceId"]),
		Mode: mode, Epoch: sharedInt(binding["epoch"]), Revision: sharedInt(binding["revision"]),
	}, nil
}

func sharedResolveKey(expected *nodev1.SharedDshBinding, session string) string {
	return expected.TenantId + "\x00" + expected.MemberId + "\x00" + expected.PlacementId + "\x00" + session
}

func (a *sharedWorkspaceAuthority) Check(ctx context.Context, binding map[string]any, session string) error {
	_, err := a.RuntimeSession(ctx, binding, session)
	return err
}

func (a *sharedWorkspaceAuthority) RuntimeSession(ctx context.Context, binding map[string]any, session string) (string, error) {
	expected, err := sharedProtoBinding(binding)
	if err != nil || expected.TenantId != a.tenant || !sharedUUID.MatchString(session) {
		return "", errors.New("shared.binding_mismatch")
	}
	key := sharedResolveKey(expected, session)
	now := time.Now()
	a.resolveMu.Lock()
	if a.resolveCache == nil {
		a.resolveCache = map[string]sharedResolveHit{}
	}
	if hit, ok := a.resolveCache[key]; ok && now.Sub(hit.at) <= sharedResolveReuse {
		result := hit.response
		a.resolveMu.Unlock()
		return checkedRuntimeSession(result, expected, session)
	}
	a.resolveMu.Unlock()
	ctx, cancel, err := a.rpc.sessionContext(ctx, expected.TenantId)
	if err != nil {
		return "", errors.New("common.unavailable")
	}
	defer cancel()
	result, err := a.client.ResolveSharedDsh(ctx, &workspacev1.ResolveSharedDshRequest{
		TenantId: expected.TenantId, MemberId: expected.MemberId,
		PlacementId: expected.PlacementId, PlatformSessionId: session,
	})
	if err != nil {
		a.resolveMu.Lock()
		delete(a.resolveCache, key)
		a.resolveMu.Unlock()
		return "", errors.New("common.unavailable")
	}
	runtimeSession, err := checkedRuntimeSession(result, expected, session)
	if err != nil {
		a.resolveMu.Lock()
		delete(a.resolveCache, key)
		a.resolveMu.Unlock()
		return "", err
	}
	a.resolveMu.Lock()
	stored := time.Now()
	for k, hit := range a.resolveCache {
		if stored.Sub(hit.at) > sharedResolveReuse {
			delete(a.resolveCache, k)
		}
	}
	a.resolveCache[key] = sharedResolveHit{at: stored, response: proto.Clone(result).(*workspacev1.ResolveSharedDshResponse)}
	a.resolveMu.Unlock()
	return runtimeSession, nil
}

func checkedRuntimeSession(result *workspacev1.ResolveSharedDshResponse, expected *nodev1.SharedDshBinding, session string) (string, error) {
	if result == nil || result.State != "ready" || result.AuthGeneration < 1 ||
		!proto.Equal(result.Binding, expected) {
		return "", errors.New("shared.revoked")
	}
	if id := result.RuntimeSessionId; id != "" {
		if expected.Mode != nodev1.DshInstanceMode_DSH_INSTANCE_MODE_DEDICATED || !sharedUUID.MatchString(id) || id == session {
			return "", errors.New("shared.binding_mismatch")
		}
		return id, nil
	}
	return session, nil
}

func (a *sharedWorkspaceAuthority) Watch(ctx context.Context, binding map[string]any, session string, revoke context.CancelFunc) (func(), error) {
	if err := a.Check(ctx, binding, session); err != nil {
		return nil, err
	}
	watch, stop := context.WithCancel(ctx)
	// The authority is online on every request and once per second for an open
	// response/upgrade. Outages close the stream as well as explicit revocations.
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-watch.Done():
				return
			case <-ticker.C:
				if a.Check(watch, binding, session) != nil {
					revoke()
					return
				}
			}
		}
	}()
	return stop, nil
}
