package network

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	collab "github.com/hansjone/auriga/infra/gen/auriga/collab/v1"
	"google.golang.org/grpc"
)

type scanCounter struct {
	collab.NetworkMailboxServiceClient
	mu    sync.Mutex
	sizes map[string][]int
	t     *testing.T
}

func (c *scanCounter) PendingHeads(ctx context.Context, q *collab.NetworkMailboxServicePendingHeadsRequest, _ ...grpc.CallOption) (*collab.NetworkMailboxServicePendingHeadsResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	deadline, ok := ctx.Deadline()
	if !ok || time.Until(deadline) > 2*time.Second || len(q.Connections) < 1 || len(q.Connections) > 256 {
		c.t.Errorf("bad deadline or batch size")
	}
	tenant := q.Connections[0].TenantId
	for _, b := range q.Connections {
		if b.TenantId != tenant || b.Node == "skip" {
			c.t.Errorf("wrong tenant or inactive binding")
		}
	}
	c.sizes[tenant] = append(c.sizes[tenant], len(q.Connections))
	return &collab.NetworkMailboxServicePendingHeadsResponse{}, nil
}

func TestIdleMailboxRepairBatchesLiveBindingsByTenant(t *testing.T) {
	c := &scanCounter{t: t, sizes: map[string][]int{}}
	r := &mailboxRouter{client: &MailboxClient{rpc: c, timeout: 5 * time.Second}, redeemer: &IAMRedeemer{bindings: map[string]liveBinding{}}}
	sizes := []int{100, 250, 500, 1000, 5000}
	for _, size := range sizes {
		tenant := fmt.Sprint(size)
		b := liveBinding{Tenant: tenant, Realm: "1", Epoch: 1, NotAfter: time.Now().Add(time.Hour)}
		for n := 1; n <= size; n++ {
			b.Node = fmt.Sprint(n)
			b.Ingress = tenant + "-" + b.Node
			r.redeemer.bindings[b.Ingress] = b
		}
		b.Node = "skip"
		b.Revoked = true
		r.redeemer.bindings[tenant+"revoked"] = b
		b.Revoked = false
		b.Epoch = 0
		r.redeemer.bindings[tenant+"starting"] = b
		b.Epoch = 1
		b.NotAfter = time.Now().Add(-time.Second)
		r.redeemer.bindings[tenant+"expired"] = b
	}
	r.scanHeads(context.Background())
	for _, size := range sizes {
		pages := c.sizes[fmt.Sprint(size)]
		total := 0
		for _, n := range pages {
			total += n
		}
		if len(pages) != (size+255)/256 || total != size {
			t.Errorf("size=%d batches=%v", size, pages)
		}
	}
}
