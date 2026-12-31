package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"
)

const cloudRestart = "/_auriga/restart"

type restartConfirmation struct {
	token, image string
	expires      time.Time
}

// Only portal bindings can use this endpoint. The posted scope is a
// precondition on the confirmation text, never a choice of worker.
func (g *Gateway) restartSelf(ctx context.Context, w http.ResponseWriter, r *http.Request, b *InstBinding, a cloudAgent) error {
	if b.cloud.audience != "portal" {
		return errCloudDenied
	}
	if r.URL.RawQuery != "" || r.URL.ForceQuery || isUpgradeRequest(r) || r.URL.EscapedPath() != b.Target.Mount+cloudRestart[1:] {
		return errCloudRequest
	}
	scope := "personal"
	if b.cloud.shared {
		scope = "member"
	}
	switch r.Method {
	case http.MethodGet:
		p := g.Cloud.runtime.probe(ctx, a)
		if !p.restartCapable || !p.available("portal", b.cloud.shared) {
			return errCloudUnavailable
		}
		var nonce [32]byte
		rand.Read(nonce[:])
		confirmation := &restartConfirmation{
			token: hex.EncodeToString(nonce[:]), image: a.ImageID, expires: g.Now().Add(2 * time.Minute),
		}
		b.cloud.restart.Store(confirmation)
		cloudJSON(w, map[string]string{"scope": scope, "token": confirmation.token})
		return nil
	case http.MethodPost:
		fields, err := cloudBody(r, "scope", "token")
		var requested, token string
		if err != nil || json.Unmarshal(fields["token"], &token) != nil || json.Unmarshal(fields["scope"], &requested) != nil {
			return errCloudRequest
		}
		lock, release := g.Cloud.entryLock(b.InstanceID)
		defer release()
		if !lock.TryLock() {
			return errCloudBusy
		}
		defer lock.Unlock()
		if !g.Cloud.currentBinding(b) || ctx.Err() != nil {
			return ErrSessionNotFound
		}
		c := b.cloud.restart.Load()
		if requested != scope || c == nil || c.token != token || c.image != a.ImageID || !g.Now().Before(c.expires) || !b.cloud.restart.CompareAndSwap(c, nil) {
			return errCloudStale
		}
		if err := g.Cloud.runtime.restart(ctx, b, a); err != nil {
			return err
		}
		// Reacquire through ordinary authorization before reporting success.
		// Keep automatic browser reconnects behind the entry lock until ready.
		if _, current, err := g.liveCloud(ctx, b); err != nil || current.ImageID != a.ImageID {
			return errCloudUnavailable
		}
		if err := g.Cloud.runtime.activate(ctx, b, a); err != nil {
			return err
		}
		cloudJSON(w, map[string]bool{"restarted": true})
		return nil
	default:
		return errCloudRequest
	}
}

func (c *cloudBridge) restart(ctx context.Context, b *InstBinding, a cloudAgent) error {
	op := "RESTART_SELF"
	if b.cloud.audience == "admin" {
		op = "RESTART_ALL"
	}
	conn, _, _, err := c.handshake(ctx, b, a, op, "")
	if err != nil {
		return err
	}
	_ = conn.Close()
	// The old grant has closed, but its reader may not yet have noticed
	// EOF. Do not reuse it when the browser reconnects.
	if op == "RESTART_SELF" {
		key := cloudLeaseKey{b.InstanceID, b.SessionID, a.ImageID}
		c.mu.Lock()
		delete(c.leases, key)
		c.mu.Unlock()
	}
	return nil
}
