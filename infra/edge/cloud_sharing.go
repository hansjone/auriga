package main

import (
	"context"
	"net/http"
	"slices"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

const cloudSharing = "/_auriga/sharing"

func cloudAction(op, action string) bool {
	return op == "members" && (action == "add" || action == "remove") ||
		op == "sharing" && (action == "enable" || action == "disable" || action == "resume" || action == "all" || action == "roster")
}

// The maintenance plugin only reads this view. In path mode unrelated DSH
// pages can have the same origin. Writes go through the separate admin
// origin with its own CSRF check, explicit confirmation and recent step-up.
func (g *Gateway) sharingView(ctx context.Context, w http.ResponseWriter, r *http.Request, b *InstBinding, s *Session, a cloudAgent) error {
	if b.cloud.audience != "admin" || s.Audience != "admin" || !g.Cloud.currentBinding(b) {
		return errCloudDenied
	}
	if r.Method != http.MethodGet || r.URL.RawQuery != "" || r.URL.ForceQuery || isUpgradeRequest(r) || r.URL.Path != r.URL.EscapedPath() {
		return errCloudRequest
	}
	grant, err := g.Cloud.check(ctx, s, a)
	if err != nil {
		return err
	}
	p := g.Cloud.runtime.probe(ctx, a)
	if !p.ready {
		return errCloudUnavailable
	}
	cloudJSON(w, map[string]any{
		"instanceId":      a.InstanceID,
		"accessVersion":   a.version(grant.Revision),
		"capable":         p.capable,
		"enabled":         grant.MultiUser,
		"assigned":        grant.MemberId != "",
		"allUsers":        grant.AllUsers,
		"memberCount":     len(grant.SharedMemberIds),
		"messagingPaused": p.paused,
		"uncertain":       p.uncertain,
		"adminOrigin":     g.cloudOrigins(b.cloud.site).admin,
	})
	return nil
}

// A maintenance exchange must have completed for this deployment in the
// very same login. Neither the portal binding nor a pending ticket suffices.
func (m *MemoryTicketStore) maintenance(s *Session, key string, a cloudAgent, site cloudSite) (*InstBinding, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now().UTC()
	for _, b := range m.bindings {
		if b.cloud != nil && b.cloud.site == site && b.cloud.audience == "admin" && s.Audience == "admin" &&
			b.SessionID == s.SessionID && b.SessionKey == key && b.AccountID == s.AccountID &&
			b.TenantID == s.TenantID && now.Before(b.ExpiresAt) && b.cloud.agent == a &&
			b.InstanceID == b.cloud.route(b.AccountID) {
			copy := *b
			return &copy, nil
		}
	}
	return nil, errCloudDenied
}

func (g *Gateway) changeSharing(ctx context.Context, s *Session, key string, a cloudAgent, before *wv.CloudGrant, action, member string) (*wv.CloudGrant, error) {
	if s.Audience != "admin" {
		return nil, errCloudDenied
	}
	if before.MemberId != "" {
		return nil, errCloudStale
	}
	req := &wv.SetSharingRequest{Actor: cloudActor(s), Target: a.target(), ExpectedRevision: before.Revision}
	switch action {
	case "all", "roster":
		if !before.MultiUser || before.AllUsers == (action == "all") {
			return nil, errCloudStale
		}
		req.Change = &wv.SetSharingRequest_AllUsers{AllUsers: action == "all"}
	case "add", "remove":
		if before.AllUsers || !before.MultiUser || slices.Contains(before.SharedMemberIds, member) != (action == "remove") {
			return nil, errCloudStale
		}
		if action == "add" {
			req.Change = &wv.SetSharingRequest_AddMemberId{AddMemberId: member}
		} else {
			req.Change = &wv.SetSharingRequest_RemoveMemberId{RemoveMemberId: member}
		}
	case "enable", "disable", "resume":
		if before.MultiUser != (action == "disable") {
			return nil, errCloudStale
		}
		b, err := g.Cloud.tickets.maintenance(s, key, a, requestCloudSite(ctx))
		if err != nil {
			return nil, err
		}
		p := g.Cloud.runtime.probe(ctx, a)
		if !p.ready || !p.capable {
			return nil, errCloudUnavailable
		}
		if action == "resume" {
			if !p.paused {
				return nil, errCloudStale
			}
			// Reassert the empty grant with CAS. An enable that stopped the
			// network but failed to commit may have used the current revision.
			// The runtime must reject a resume at that same revision. Only the
			// authority can advance it, and a racing pause still takes priority.
			next, err := g.setCloudAccess(ctx, s, a, before, "")
			if err != nil {
				return nil, err
			}
			if err := g.Cloud.runtime.messaging(ctx, b, a, false, next.Revision); err != nil {
				return nil, err
			}
			return next, nil
		}
		if action == "enable" && !p.networkCapable {
			// Legacy images without 1+N network isolation must pause messaging
			// before publishing a shared grant.
			if err := g.Cloud.runtime.messaging(ctx, b, a, true, before.Revision); err != nil {
				return nil, err
			}
		}
		req.Change = &wv.SetSharingRequest_MultiUser{MultiUser: action == "enable"}
	default:
		return nil, errCloudRequest
	}
	call, cancel, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		return nil, err
	}
	defer cancel()
	reply, err := g.Cloud.authority.SetSharing(call, req)
	if err != nil {
		return nil, err
	}
	next := reply.GetGrant()
	if !validCloudGrant(s, next) || next.MemberId != "" || next.Target.InstanceId != a.InstanceID ||
		next.Target.DeploymentId != a.DeploymentID || next.Revision <= before.Revision ||
		next.AllUsers != (action == "all") ||
		next.MultiUser != (action != "disable") || !changedMembers(before.SharedMemberIds, next.SharedMemberIds, action, member) {
		return nil, errCloudUnavailable
	}
	return next, nil
}

func changedMembers(before, after []string, action, member string) bool {
	if action == "enable" || action == "disable" {
		return len(after) == 0
	}
	remaining := make(map[string]bool, len(before))
	for _, id := range before {
		remaining[id] = true
	}
	switch action {
	case "add":
		remaining[member] = true
	case "remove":
		delete(remaining, member)
	}
	if len(after) != len(remaining) {
		return false
	}
	for _, id := range after {
		if !remaining[id] {
			return false
		}
	}
	return true
}
