package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

func (c *cloudMock) restart(_ context.Context, b *InstBinding, a cloudAgent) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if b.InstanceID != b.cloud.route(b.AccountID) || b.TenantID != a.TenantID || b.SessionID == "" {
		return errCloudDenied
	}
	c.restarts = append(c.restarts, b.cloud.audience+"/"+b.AccountID)
	return nil
}

func TestCloudRestart(t *testing.T) {
	for _, shared := range []bool{true, false} {
		t.Run(map[bool]string{true: "shared-path", false: "personal-domain"}[shared], func(t *testing.T) {
			domain := !shared
			g, addrs, sessions := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			root := t.TempDir()
			c := setupCloud(g, sessions, root)
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			deploy := strings.Repeat("d", 64)
			writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), deploy)
			a, err := g.Cloud.readAgent(testCloudID, g.Cfg.Access.TenantID())
			if err != nil {
				t.Fatal(err)
			}
			grant := &wv.CloudGrant{Target: a.target(), Revision: 2, MemberId: testCloudAccount}
			scope := "personal"
			if shared {
				scope = "member"
				c.sharing = true
				grant.MemberId = ""
				grant.MultiUser = true
				grant.AllUsers = true
			}
			c.rows[deploy] = grant
			admin := e.list("admin", 1)[0]
			body := `{"accessVersion":"` + admin.AccessVersion + `"}`
			action := cloudAdminAPI + "/" + testCloudID + "/restart"
			e.visit("portal", "POST", cloudMemberAPI+"/"+testCloudID+"/restart", body, "default", nil, 404)
			e.visit("admin", "POST", action, body, "default", http.Header{"X-Auriga-CSRF": {"bad"}}, 403)
			e.visit("admin", "POST", action, strings.Replace(body, admin.AccessVersion, a.version(1), 1), "default", nil, 412)
			e.visit("admin", "POST", action, body, "default", nil, 200)
			maintenance, mc := e.exchange("admin", admin)
			e.visit("", "GET", maintenance+cloudRestart[1:], "", "", mc, 403)
			rootURL, pc := e.exchange("portal", e.list("portal", 1)[0])
			u, err := url.Parse(rootURL)
			if err != nil {
				t.Fatal(err)
			}
			origin := u.Scheme + "://" + u.Host
			path := rootURL + cloudRestart[1:]
			confirmation, h := e.visit("", "GET", path, "", "", pc, 200)
			var result struct{ Scope, Token string }
			if json.Unmarshal([]byte(confirmation), &result) != nil || result.Scope != scope || !cloudHash.MatchString(result.Token) || h.Get("Cache-Control") != "no-store" {
				t.Fatal("invalid confirmation")
			}
			e.visit("", "POST", path, confirmation, "", pc, 403)
			e.visit("", "POST", path, strings.Replace(confirmation, scope, "instance", 1), origin, pc, 412)
			e.visit("", "POST", path, strings.Replace(confirmation, "{", `{"memberId":"`+testCloudOther+`",`, 1), origin, pc, 400)
			if shared {
				other, oc := e.exchange("other", e.list("other", 1)[0])
				e.visit("", "POST", other+cloudRestart[1:], confirmation, origin, oc, 412)
				// Hold a different member's restart lock across an HTTP open
				// and a health probe. Choose an exact collision in the old table.
				access := &cloudAccess{agent: a, audience: "portal", revision: grant.Revision, shared: true}
				bucket := func(route string) byte { return sha256.Sum256([]byte(route))[0] }
				second := access.route(testCloudOther)
				var first string
				for i := 0; i < 10000; i++ {
					route := access.route(fmt.Sprintf("019c8000-0000-7000-8001-%012x", i))
					if route != second && bucket(route) == bucket(second) {
						first = route
						break
					}
				}
				if first == "" || !strings.Contains(other, second) {
					t.Fatal("missing colliding fixture")
				}
				func() {
					lock, release := g.Cloud.entryLock(first)
					defer release()
					lock.Lock()
					defer lock.Unlock()
					e.visit("", "GET", other+"_auriga/health", "", "", oc, 200)
					e.visit("", "GET", other, "", "", oc, 200)
				}()
				g.Cloud.entriesMu.Lock()
				remaining := len(g.Cloud.transitions)
				g.Cloud.entriesMu.Unlock()
				if remaining != 0 {
					t.Fatal("idle entry lock retained")
				}
			}
			e.visit("", "POST", path, confirmation, origin, pc, 200)
			e.visit("", "POST", path, confirmation, origin, pc, 412)
			c.mu.Lock()
			defer c.mu.Unlock()
			if !slices.Equal(c.restarts, []string{"admin/" + testCloudAccount, "portal/" + testCloudAccount}) {
				t.Fatal("unexpected restart targets", c.restarts)
			}
		})
	}
}

func TestCloudRestartBridge(t *testing.T) {
	g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	setupCloud(g, sessions, root)
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
	a, err := g.Cloud.readAgent(testCloudID, g.Cfg.Access.TenantID())
	if err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{"portal", "admin"} {
		s, err := sessions.Get(t.Context(), HashCookie(role))
		if err != nil {
			t.Fatal(err)
		}
		access := &cloudAccess{agent: a, revision: 3, audience: role}
		b := &InstBinding{cloud: access, SessionID: s.SessionID, AccountID: s.AccountID, TenantID: s.TenantID, InstanceID: access.route(s.AccountID)}
		for _, reply := range []cloudNative{{Ready: true, Restarted: true}, {Ready: true}, {Busy: true}} {
			bridge := newCloudBridge(g)
			bridge.dial = func(context.Context, string) (net.Conn, error) {
				client, server := net.Pipe()
				go func() {
					defer func() { _ = server.Close() }()
					hello := cloudHello{InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID, ImageID: a.ImageID, Challenge: strings.Repeat("b", 64), Keys: []string{base64.RawURLEncoding.EncodeToString(g.Signer.PublicKey())}, Restart: "v1"}
					out := json.NewEncoder(server)
					var frame struct{ Proof string }
					if out.Encode(hello) != nil || json.NewDecoder(server).Decode(&frame) != nil {
						return
					}
					parts := strings.Split(frame.Proof, ".")
					if len(parts) != 3 {
						return
					}
					payload, _ := base64.RawURLEncoding.DecodeString(parts[1])
					var claims IdentityClaims
					op, rev := "RESTART_SELF", "3"
					if role == "admin" {
						op, rev = "RESTART_ALL", "0"
					}
					if json.Unmarshal(payload, &claims) != nil || claims.Htm != op || claims.Mtyp != role || claims.Sub != s.AccountID || claims.Sid != s.SessionID || claims.Htu != "/"+hello.Challenge+"/"+b.InstanceID+"/"+rev {
						return
					}
					_ = out.Encode(reply)
				}()
				return client, nil
			}
			err := bridge.restart(t.Context(), b, a)
			if (err == nil) != reply.Restarted || (err == errCloudBusy) != reply.Busy {
				t.Fatal(role, reply, err)
			}
		}
	}
}
