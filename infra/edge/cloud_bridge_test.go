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
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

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
					if out.Encode(cloudHello{a.InstanceID, a.TenantID, a.DeploymentID, a.ImageID, challenge, []string{base64.RawURLEncoding.EncodeToString(key)}}) != nil {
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
