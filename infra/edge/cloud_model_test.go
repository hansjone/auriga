package main

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func (c *cloudMock) IssueCloudModelToken(_ context.Context, r *wv.IssueCloudModelTokenRequest, _ ...grpc.CallOption) (*wv.IssueCloudModelTokenResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	a := cloudAgent{TenantID: r.Actor.TenantId, InstanceID: r.Target.InstanceId, DeploymentID: r.Target.DeploymentId}
	if c.blocked || g == nil || g.Revision != r.Revision || r.CloudDeviceId != cloudNetworkDevice(a, "model/"+r.Actor.AccountId+"/"+r.Actor.SessionId) {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	return &wv.IssueCloudModelTokenResponse{AccessToken: "ai-only-" + r.Actor.AccountId, ExpiresAt: timestamppb.New(time.Now().Add(time.Minute))}, nil
}

func TestCloudModelStreamCancel(t *testing.T) {
	for _, role := range []string{"other", "admin"} {
		t.Run(role, func(t *testing.T) {
			g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			root := t.TempDir()
			auth := setupCloud(g, sessions, root)
			s, err := sessions.Get(t.Context(), HashCookie(role))
			if err != nil {
				t.Fatal(err)
			}
			writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("f", 64))
			a, err := g.Cloud.readAgent(testCloudID, s.TenantID)
			if err != nil {
				t.Fatal(err)
			}
			scope := &cloudAccess{agent: a, audience: s.Audience, revision: 1, shared: role != "admin"}
			auth.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MultiUser: true, Revision: 3, SharedMemberIds: []string{testCloudOther}}
			auth.revisions = map[string]int64{testCloudOther: 1}
			b, err := g.Cloud.tickets.bind(scope, s.SessionID, HashCookie(role), s.AccountID, s.TenantID, scope.route(s.AccountID), s.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.PortalURL(), Mount: instanceMount(scope.route(s.AccountID))})
			if err != nil {
				t.Fatal(err)
			}
			cancelled := make(chan struct{})
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer ai-only-"+s.AccountID || r.Header.Get("X-Other") != "" || r.URL.Path != "/ai/v1/chat/completions" {
					t.Error("untrusted headers or wrong actor")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				w.Header().Set("Set-Cookie", "private=1")
				_, _ = io.WriteString(w, "data: first\n\n")
				w.(http.Flusher).Flush()
				select {
				case <-r.Context().Done():
					close(cancelled)
				case <-time.After(5 * time.Second):
					t.Error("upstream not cancelled")
				}
			}))
			defer upstream.Close()
			g.deviceURL, _ = url.Parse(upstream.URL)
			g.APITransports = map[*url.URL]http.RoundTripper{g.deviceURL: upstream.Client().Transport}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			left, right := net.Pipe()
			defer func() { _ = right.Close() }()
			_ = right.SetDeadline(time.Now().Add(3 * time.Second))
			done := make(chan struct{})
			go func() {
				defer close(done)
				defer func() { _ = left.Close() }()
				rd := bufio.NewReader(left)
				in, e := http.ReadRequest(rd)
				if e != nil {
					t.Error(e)
					return
				}
				defer func() { _ = in.Body.Close() }()
				newCloudBridge(g).serveCloudModel(ctx, left, rd, in, b, a)
			}()
			_, _ = io.WriteString(right, "POST /ai/v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\nX-Other: forged\r\n\r\n{}")
			resp, err := http.ReadResponse(bufio.NewReader(right), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = resp.Body.Close() }()
			if resp.StatusCode != 200 || resp.Header.Get("Set-Cookie") != "" {
				t.Fatalf("bad stream response %d", resp.StatusCode)
			}
			line, err := bufio.NewReader(resp.Body).ReadString('\n')
			if err != nil || line != "data: first\n" {
				t.Fatalf("SSE stalled %q %v", line, err)
			}
			if role == "admin" {
				cancel()
			} else {
				_ = right.Close()
			}
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("stream still open")
			}
			select {
			case <-cancelled:
			case <-time.After(time.Second):
				t.Fatal("upstream still running")
			}
		})
	}
}

func TestCloudModelSafeProblems(t *testing.T) {
	for _, tc := range []struct{ raw, reason string }{
		{`{"error":{"code":"context_length_exceeded","message":"private"}}`, "context_length_exceeded"},
		{`{"error":{"code":"provider_rejected_request","message":"private"}}`, "provider_rejected_request"},
		{`{"code":"common.validation_failed","params":{"field":"/max_tokens","maximum":42}}`, "invalid_output_limit"},
		{`{"error":{"code":"private"}}`, "model_gateway"},
		{strings.Repeat(" ", 8192) + `{"error":{"code":"context_length_exceeded"}}`, "model_gateway"},
	} {
		reason := cloudModelReason(strings.NewReader(tc.raw))
		if reason != tc.reason {
			t.Fatalf("got %s want %s", reason, tc.reason)
		}
		left, right := net.Pipe()
		_ = right.SetDeadline(time.Now().Add(time.Second))
		go func() { defer func() { _ = left.Close() }(); cloudModelProblem(left, 400, reason) }()
		resp, err := http.ReadResponse(bufio.NewReader(right), nil)
		if err != nil {
			t.Fatal(err)
		}
		payload, err := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		_ = right.Close()
		if err != nil || resp.StatusCode != 400 || resp.Header.Get("Content-Type") != "application/json" || strings.Contains(string(payload), "private") || !strings.Contains(string(payload), tc.reason) {
			t.Fatalf("unexpected response %s", payload)
		}
	}
}
