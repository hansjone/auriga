package network

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/hansjone/auriga/infra/ai-gateway/internal/team"
	collab "github.com/hansjone/auriga/infra/gen/auriga/collab/v1"
)

func mailboxConnection(b liveBinding) *collab.NetworkMailboxConnection {
	return &collab.NetworkMailboxConnection{TenantId: b.Tenant, Realm: b.Realm, Node: b.Node, Ingress: b.Ingress, ServerId: b.ServerID, ClientId: u64str(b.ClientID), ClientAccount: b.Account}
}

// Use the committed Collab result only. The submission's caller cannot select
// an ingress, sign an envelope, or publish on a downstream subject.
func (r *mailboxRouter) submitted(source liveBinding, result []byte) {
	var v struct {
		Status string
		To     struct{ Realm, Node string }
	}
	if json.Unmarshal(result, &v) != nil || (v.Status != "platform_stored" && v.Status != "contact_pending") || v.To.Realm != source.Realm || !validNetworkNumber(v.To.Node) {
		return
	}
	r.redeemer.mu.Lock()
	var target liveBinding
	for _, b := range r.redeemer.bindings {
		if b.Tenant == source.Tenant && b.Realm == source.Realm && b.Node == v.To.Node && !b.Revoked && time.Now().Before(b.NotAfter) && b.Epoch > target.Epoch {
			target = b
		}
	}
	r.redeemer.mu.Unlock()
	if target.Epoch != 0 {
		r.queueHeads([]liveBinding{target})
	}
}

func (r *mailboxRouter) queueHeads(batch []liveBinding) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closing || r.ctx.Err() != nil {
		return
	}
	r.redeemer.mu.Lock()
	for _, b := range batch {
		current, ok := r.redeemer.bindings[b.Ingress]
		if !ok || !sameMailboxBinding(current, b) || current.Epoch != b.Epoch || current.Revoked || current.Epoch == 0 || !time.Now().Before(current.NotAfter) {
			continue
		}
		key := nodeIdentity{b.Tenant, b.Realm, b.Node}
		r.headPending[key] = b.Ingress
	}
	r.redeemer.mu.Unlock()
	r.dispatchHeadsLocked()
}

// A missed submit response, a sender on another gateway or a dropped HEAD
// must not strand a mailbox. Batches share no tenant or business RPC slots.
// No worker survives the scan; a slow backend cannot accumulate scans.
func (r *mailboxRouter) repairHeads(ctx context.Context) {
	timer := time.NewTimer(jitter(5 * time.Second))
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
			r.scanHeads(ctx)
			timer.Reset(jitter(5 * time.Second))
		}
	}
}

func (r *mailboxRouter) scanHeads(ctx context.Context) {
	groups := make(map[string][]liveBinding)
	now := time.Now()
	for _, b := range r.redeemer.snapshot() {
		if !b.Revoked && b.Epoch != 0 && now.Before(b.NotAfter) {
			groups[b.Tenant] = append(groups[b.Tenant], b)
		}
	}
	var workers sync.WaitGroup
	jobs := make(chan []liveBinding)
	for i := 0; i < min(4, len(groups)); i++ {
		workers.Go(func() {
			for page := range jobs {
				r.scanPage(ctx, page)
			}
		})
	}
	defer workers.Wait()
	defer close(jobs)
	for _, group := range groups {
		for len(group) > 0 {
			n := min(256, len(group))
			select {
			case jobs <- group[:n]:
				group = group[n:]
			case <-ctx.Done():
				return
			}
		}
	}
}

func (r *mailboxRouter) scanPage(ctx context.Context, page []liveBinding) {
	tenant := page[0].Tenant
	request := &collab.NetworkMailboxServicePendingHeadsRequest{}
	for _, b := range page {
		request.Connections = append(request.Connections, mailboxConnection(b))
	}
	check, cancel := context.WithTimeout(team.WithActor(ctx, &collab.Actor{TenantId: tenant}), min(r.client.timeout, 2*time.Second))
	defer cancel()
	result, err := r.client.rpc.PendingHeads(check, request)
	if err != nil {
		if ctx.Err() == nil {
			slog.WarnContext(ctx, "Mailbox repair scan unavailable", "tenant_id", tenant, "count", len(page), "error_code", mailboxError(err).Code)
		}
		return
	}
	if check.Err() != nil || len(result.GetPendingIndices()) == 0 || len(result.GetPendingIndices()) > len(page) {
		return
	}
	seen := [256]bool{}
	var batch []liveBinding
	for _, i := range result.GetPendingIndices() {
		if i >= uint32(len(page)) || seen[i] {
			return
		}
		seen[i] = true
		batch = append(batch, page[i])
	}
	r.queueHeads(batch)
}
