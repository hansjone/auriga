package main

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

func TestCloudRenewableSession(t *testing.T) {
	fixture, _, _ := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, fixture)
	for _, reason := range []string{"renewed", "idle", "absolute", "revoked", "identity"} {
		t.Run(reason, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				sessions := NewMemorySessionStore()
				g := &Gateway{Cfg: fixture.Cfg, Now: time.Now, Conns: NewSessionConnHub(), Sessions: sessions}
				s := &Session{SessionID: testCloudID, TenantID: g.Cfg.Access.TenantID(), AccountID: testCloudAccount,
					Audience: "portal", AccessToken: "test", IdleExpiresAt: time.Now().Add(time.Hour), ExpiresAt: time.Now().Add(4 * time.Hour)}
				sessions.Put("member", s)
				b := &InstBinding{SessionID: s.SessionID, SessionKey: HashCookie("member")}
				ctx, stop, err := g.attachCloudSession(t.Context(), s, b)
				if err != nil {
					t.Fatal(err)
				}
				defer stop()
				time.Sleep(30 * time.Minute)
				fresh := *s
				fresh.IdleExpiresAt = time.Now().Add(time.Hour)
				switch reason {
				case "absolute":
					fresh.IdleExpiresAt = s.ExpiresAt.Add(time.Hour)
				case "revoked":
					g.Conns.CancelSession(s.SessionID)
					if ctx.Err() == nil {
						t.Fatal("revocation did not stop the stream immediately")
					}
					return
				case "idle":
					fresh = *s
				case "identity":
					fresh.AccountID = testCloudOther
				}
				sessions.Put("member", &fresh)
				time.Sleep(30 * time.Minute)
				synctest.Wait()
				if reason == "idle" || reason == "identity" {
					if ctx.Err() == nil {
						t.Fatal("invalid or expired binding retained")
					}
					return
				}
				if ctx.Err() != nil {
					t.Fatal("renewed session was stopped at its old idle deadline")
				}
				end := fresh.IdleExpiresAt
				if reason == "absolute" {
					end = s.ExpiresAt
				}
				time.Sleep(time.Until(end) - time.Second)
				if ctx.Err() != nil {
					t.Fatal("session ended before new deadline")
				}
				time.Sleep(time.Second)
				synctest.Wait()
				if ctx.Err() == nil {
					t.Fatal("session exceeded the new deadline")
				}
			})
		})
	}
}

// Exercise the real signed control channel independently of native DSH.
// A live lease services tasks only for the authorized portal session.
func TestCloudLeaseCredentialsAndRevocation(t *testing.T) {
	for _, reason := range []string{"session", "assignment", "redeploy", "maintenance"} {
		t.Run(reason, func(t *testing.T) {
			g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			root := t.TempDir()
			authority := setupCloud(g, sessions, root)
			role := "portal"
			if reason == "maintenance" {
				role = "admin"
			}
			s, err := sessions.Get(t.Context(), HashCookie(role))
			if err != nil {
				t.Fatal(err)
			}
			writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("d", 64))
			a, err := g.Cloud.readAgent(testCloudID, s.TenantID)
			if err != nil {
				t.Fatal(err)
			}
			authority.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MemberId: s.AccountID, Revision: 2}
			scope := &cloudAccess{agent: a, revision: 2, audience: role}
			b := &InstBinding{cloud: scope, SessionID: s.SessionID, SessionKey: HashCookie(role), AccountID: s.AccountID, TenantID: s.TenantID, InstanceID: scope.route(s.AccountID), ExpiresAt: s.ExpiresAt}
			bridge := newCloudBridge(g)
			var count atomic.Int32
			peer := make(chan net.Conn, 1)
			bridge.dial = func(_ context.Context, path string) (net.Conn, error) {
				if path != a.Socket || count.Add(1) != 1 {
					return nil, errors.New("unexpected connection")
				}
				c, p := net.Pipe()
				if err := p.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = p.Close() })
				go func() {
					key := g.Signer.PublicKey()
					challenge := strings.Repeat("a", 64)
					out := json.NewEncoder(p)
					if out.Encode(cloudHello{InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID, ImageID: a.ImageID, Challenge: challenge, Keys: []string{base64.RawURLEncoding.EncodeToString(key)}}) != nil {
						_ = p.Close()
						return
					}
					var proof struct{ Proof string }
					if readCloudLine(bufio.NewReader(p), &proof) != nil {
						_ = p.Close()
						return
					}
					parts := strings.Split(proof.Proof, ".")
					if len(parts) != 3 {
						_ = p.Close()
						return
					}
					payload, _ := base64.RawURLEncoding.DecodeString(parts[1])
					sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
					var claims IdentityClaims
					rev := "2"
					if role == "admin" {
						rev = "0"
					}
					if !ed25519.Verify(key, []byte(parts[0]+"."+parts[1]), sig) || json.Unmarshal(payload, &claims) != nil ||
						claims.Mtyp != role || claims.Sub != s.AccountID || claims.Tid != s.TenantID || claims.Sid != s.SessionID || claims.Aud != "cloud/"+a.InstanceID+"/"+a.DeploymentID || claims.Htm != "LEASE" || claims.Htu != "/"+challenge+"/"+b.InstanceID+"/"+rev {
						_ = p.Close()
						return
					}
					if out.Encode(cloudNative{Ready: true}) != nil {
						_ = p.Close()
						return
					}
					peer <- p
				}()
				return c, nil
			}
			for range 2 {
				if err := bridge.activate(t.Context(), b, a); err != nil {
					t.Fatal(err)
				}
			}
			if count.Load() != 1 {
				t.Fatal("opened multiple control channels")
			}
			p := <-peer
			in := bufio.NewReader(p)
			req := map[string]string{"request": strings.Repeat("7", 64)}
			if role == "portal" {
				if err := json.NewEncoder(p).Encode(req); err != nil {
					t.Fatal(err)
				}
				var answer struct {
					State, Request, EmpNo, Token string
					ExpiresAt                    int64
				}
				if readCloudLine(in, &answer) != nil || answer.State != "available" || answer.Request != req["request"] || answer.EmpNo != "0007" || answer.Token != "test-material" || answer.ExpiresAt <= time.Now().UnixMilli() {
					t.Fatal("missing portal task identity")
				}
			}
			switch reason {
			case "session":
				sessions.Revoke(s.SessionID)
			case "assignment":
				authority.mu.Lock()
				authority.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MemberId: testCloudOther, Revision: 3}
				authority.mu.Unlock()
			case "redeploy":
				writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("e", 64))
			}
			if reason != "session" {
				_ = json.NewEncoder(p).Encode(req)
			}
			if _, err := in.ReadByte(); err == nil {
				t.Fatal("identity disclosure after authority changed")
			} else if e, ok := err.(net.Error); ok && e.Timeout() {
				t.Fatal("lease remained open")
			}
		})
	}
}
