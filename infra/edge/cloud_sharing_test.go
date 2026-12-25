package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// For the single shared deployment below, grant revisions follow the
// recipient, not the revision of the last administrator edit.
func (c *cloudMock) project(actor *wv.CloudActor, g *wv.CloudGrant) *wv.CloudGrant {
	if g == nil || g.MultiUser && !actor.SupportsShared {
		return nil
	}
	if actor.Audience == sessionAudience("admin") || actor.AccountId == g.MemberId {
		return g
	}
	if g.MultiUser && c.revisions[actor.AccountId] > 0 {
		return &wv.CloudGrant{Target: g.Target, Revision: c.revisions[actor.AccountId], MultiUser: true, MemberId: actor.AccountId, DisplayName: g.DisplayName}
	}
	if g.MultiUser && g.AllUsers {
		return &wv.CloudGrant{Target: g.Target, Revision: g.Revision, MultiUser: true, MemberId: actor.AccountId, DisplayName: g.DisplayName}
	}
	return nil
}

func (c *cloudMock) SetSharing(_ context.Context, r *wv.SetSharingRequest, _ ...grpc.CallOption) (*wv.SetSharingResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if r.Actor.Audience != sessionAudience("admin") || !r.Actor.SupportsShared || c.stepUp {
		return nil, status.Error(codes.PermissionDenied, "iam.step_up_required")
	}
	before := c.rows[r.Target.DeploymentId]
	if before.GetRevision() != r.ExpectedRevision || before.GetMemberId() != "" {
		return nil, status.Error(codes.FailedPrecondition, "")
	}
	next := &wv.CloudGrant{Target: r.Target, Revision: r.ExpectedRevision + 1, MultiUser: before.GetMultiUser(), DisplayName: before.GetDisplayName(), NameRevision: before.GetNameRevision()}
	switch change := r.Change.(type) {
	case *wv.SetSharingRequest_AllUsers:
		next.AllUsers = change.AllUsers
	case *wv.SetSharingRequest_MultiUser:
		next.MultiUser = change.MultiUser
		c.revisions = map[string]int64{}
	case *wv.SetSharingRequest_AddMemberId:
		c.revisions[change.AddMemberId] = next.Revision
	case *wv.SetSharingRequest_RemoveMemberId:
		delete(c.revisions, change.RemoveMemberId)
	default:
		return nil, errCloudRequest
	}
	next.SharedMemberIds = slices.Sorted(maps.Keys(c.revisions))
	c.rows[r.Target.DeploymentId] = next
	return &wv.SetSharingResponse{Grant: next}, nil
}

func (c *cloudMock) messaging(_ context.Context, b *InstBinding, a cloudAgent, paused bool, rev int64) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	row := c.rows[a.DeploymentID]
	if !c.sharing || b.cloud.audience != "admin" || row.GetMultiUser() || row.GetRevision() != rev {
		return errCloudDenied
	}
	if c.busy {
		return errCloudBusy
	}
	// Mirror the durable guard: a delayed resume cannot undo the same
	// revision's pause, even when the platform write never completed.
	if paused {
		c.pausedAt = rev
	} else if c.paused && rev <= c.pausedAt {
		return errCloudBusy
	}
	c.paused = paused
	return nil
}

func TestCloudSharing(t *testing.T) {
	for _, domain := range []bool{true, false} {
		t.Run(map[bool]string{true: "domain", false: "ip"}[domain], func(t *testing.T) {
			g, addrs, sessions := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			root := t.TempDir()
			c := setupCloud(g, sessions, root)
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
			base := cloudAdminAPI + "/" + testCloudID + "/"
			list := func() cloudCard { return e.list("admin", 1)[0] }
			post := func(card cloudCard, op, action, member string, want int) string {
				obj := map[string]any{"accessVersion": card.AccessVersion, "action": action}
				if op == "members" {
					obj["memberId"] = member
				}
				body, _ := json.Marshal(obj)
				got, _ := e.visit("admin", "POST", base+op, string(body), "default", nil, want)
				return got
			}
			first := list()
			post(first, "sharing", "enable", "", 403)
			managed, mc := e.exchange("admin", first)
			view := func(want string) {
				body, _ := e.visit("", "GET", managed+"_auriga/sharing", "", "", mc, 200)
				if !strings.Contains(body, want) || strings.Contains(body, testCloudAccount) {
					t.Fatalf("invalid view, want %q", want)
				}
			}
			view(`"capable":false`)
			e.visit("", "GET", managed+"_auriga/sharing?enable", "", "", mc, 400)
			e.visit("", "POST", managed+"_auriga/sharing", "{}", strings.TrimSuffix(strings.Split(managed, "/i/")[0], "/"), mc, 400)
			raw := fmt.Sprintf(`{"accessVersion":"%s","action":"enable"}`, first.AccessVersion)
			e.visit("admin", "POST", base+"sharing", raw, e.endpoint("portal"), nil, 403)
			e.visit("admin", "POST", base+"sharing", raw, "default", http.Header{"X-Auriga-CSRF": {"bad"}}, 403)
			e.visit("portal", "POST", cloudMemberAPI+"/"+testCloudID+"/sharing", raw, "default", nil, 404)
			post(first, "sharing", "add", "", 400)
			post(first, "members", "enable", testCloudAccount, 400)
			post(first, "members", "add", "", 400)
			post(first, "sharing", "enable", "", 503)
			c.mu.Lock()
			c.sharing = true
			c.stepUp = true
			c.mu.Unlock()
			post(first, "sharing", "enable", "", 403)
			view(`"messagingPaused":false`)
			c.mu.Lock()
			c.stepUp = false
			c.mu.Unlock()
			post(first, "sharing", "enable", "", 200)
			post(first, "sharing", "enable", "", 412)
			view(`"messagingPaused":false`)
			empty := list()
			if empty.Mode != "shared" || len(empty.SharedMemberIDs) > 0 {
				t.Fatal("sharing must start empty")
			}
			e.list("portal", 0)
			post(empty, "sharing", "resume", "", 412)
			e.visit("admin", "POST", base+"access", fmt.Sprintf(`{"accessVersion":"%s","memberId":null}`, empty.AccessVersion), "default", nil, 412)
			post(empty, "members", "add", testCloudAccount, 200)
			pa := e.list("portal", 1)[0]
			if pa.Mode != "shared" || pa.MemberID != "" || pa.ImageID != "" || len(pa.SharedMemberIDs) != 0 {
				t.Fatal("member received admin details")
			}
			a, ca := e.exchange("portal", pa)
			e.visit("", "GET", a+"_auriga/sharing", "", "", ca, 403)
			post(empty, "members", "add", testCloudOther, 412)
			post(list(), "sharing", "all", "", 200)
			if !list().AllUsers || e.list("other", 1)[0].AllUsers {
				t.Fatal("invalid all-users projection")
			}
			beforeName := list()
			e.visit("admin", "POST", base+"name", fmt.Sprintf(`{"name":"共享助手","nameVersion":"%s"}`, beforeName.NameVersion), "default", nil, 204)
			renamed := list()
			if renamed.Name != "共享助手" || renamed.Mode != "shared" || !renamed.AllUsers || !slices.Equal(renamed.SharedMemberIDs, []string{testCloudAccount}) || renamed.AccessVersion != beforeName.AccessVersion || e.list("other", 1)[0].Name != renamed.Name || e.list("portal", 1)[0].AccessVersion != pa.AccessVersion {
				t.Fatal("rename changed shared access or failed to reach members")
			}
			post(list(), "members", "remove", testCloudAccount, 412)
			post(list(), "sharing", "roster", "", 200)
			e.list("other", 0)
			post(list(), "members", "add", testCloudOther, 200)
			both := list()
			if !slices.Equal(both.SharedMemberIDs, []string{testCloudAccount, testCloudOther}) {
				t.Fatal("admin roster incomplete")
			}
			view(`"memberCount":2`)
			pb := e.list("other", 1)[0]
			b, cb := e.exchange("other", pb)
			if a == b || a == managed || b == managed || e.list("portal", 1)[0].AccessVersion != pa.AccessVersion {
				t.Fatal("profile or revision collision")
			}
			e.visit("", "GET", a+"_auriga/health", "", "", ca, 200)
			c.mu.Lock()
			c.sharing = false
			c.mu.Unlock()
			if list().Status != "ready" || e.list("portal", 1)[0].Status != "unavailable" {
				t.Fatal("old client allowed a shared profile")
			}
			e.visit("", "GET", a+"_auriga/health", "", "", ca, 503)
			post(both, "sharing", "disable", "", 503)
			c.mu.Lock()
			c.sharing = true
			c.mu.Unlock()
			post(both, "members", "remove", testCloudAccount, 200)
			e.list("portal", 0)
			e.visit("", "GET", a+"_auriga/health", "", "", ca, 404)
			e.visit("", "GET", b+"_auriga/health", "", "", cb, 200)
			post(list(), "members", "add", testCloudAccount, 200)
			e.visit("", "GET", a+"_auriga/health", "", "", ca, 404)
			if e.list("portal", 1)[0].AccessVersion == pa.AccessVersion {
				t.Fatal("readmitted stale access")
			}
			post(list(), "sharing", "disable", "", 200)
			e.list("portal", 0)
			e.list("other", 0)
			view(`"messagingPaused":false`)
			// Legacy paused state can still be resumed cleanly after disabling sharing,
			// preserving busy (409) and stale revision (412) protections.
			c.mu.Lock()
			c.paused = true
			c.busy = true
			c.mu.Unlock()
			view(`"messagingPaused":true`)
			pausedView := list()
			post(pausedView, "sharing", "resume", "", 409)
			c.mu.Lock()
			c.busy = false
			c.mu.Unlock()
			post(pausedView, "sharing", "resume", "", 412)
			post(list(), "sharing", "resume", "", 200)
			view(`"messagingPaused":false`)
		})
	}
}
