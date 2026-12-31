package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	iamv1 "github.com/hansjone/auriga/infra/gen/auriga/iam/v1"
	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const (
	testCloudID      = "019c8000-0000-7000-8000-000000000031"
	testCloudAccount = "019c8000-0000-7000-8000-000000000042"
	testCloudOther   = "019c8000-0000-7000-8000-000000000043"
)

type cloudMock struct {
	restarts              []string
	mu                    sync.Mutex
	rows                  map[string]*wv.CloudGrant
	listError             codes.Code
	blocked               bool
	stepUp                bool
	sharing, paused, busy bool
	pausedAt              int64
	revisions             map[string]int64
	unavailable           bool
	observed              chan *http.Request
}

func (c *cloudMock) ListAccess(_ context.Context, r *wv.ListAccessRequest, _ ...grpc.CallOption) (*wv.ListAccessResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.listError != codes.OK {
		return nil, status.Error(c.listError, "")
	}
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	reply := &wv.ListAccessResponse{}
	for _, g := range c.rows {
		if visible := c.project(r.Actor, g); visible != nil {
			reply.Grants = append(reply.Grants, visible)
		}
	}
	return reply, nil
}
func (c *cloudMock) CheckAccess(_ context.Context, r *wv.CheckAccessRequest, _ ...grpc.CallOption) (*wv.CheckAccessResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	grant := c.rows[r.Target.DeploymentId]
	if grant == nil {
		grant = &wv.CloudGrant{Target: r.Target}
	}
	if grant = c.project(r.Actor, grant); grant == nil {
		return nil, status.Error(codes.NotFound, "")
	}
	if r.IncludeProfile {
		return &wv.CheckAccessResponse{Grant: grant, Profile: &wv.CloudDisplayProfile{DisplayName: "张三", EmployeeId: "001234", AvatarUrl: "https://example.org/a.png"}}, nil
	}
	return &wv.CheckAccessResponse{Grant: grant}, nil
}

func (c *cloudMock) RenameAgent(_ context.Context, r *wv.RenameAgentRequest, _ ...grpc.CallOption) (*wv.RenameAgentResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if r.Actor.Audience != sessionAudience("admin") {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	g := c.rows[r.Target.DeploymentId]
	if g == nil || g.NameRevision != r.ExpectedNameRevision {
		return nil, status.Error(codes.FailedPrecondition, "")
	}
	next := proto.CloneOf(g)
	next.DisplayName = r.Name
	next.NameRevision++
	c.rows[r.Target.DeploymentId] = next
	return &wv.RenameAgentResponse{}, nil
}

func (c *cloudMock) SetAccess(_ context.Context, r *wv.SetAccessRequest, _ ...grpc.CallOption) (*wv.SetAccessResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if r.Actor.Audience != sessionAudience("admin") || c.stepUp {
		return nil, status.Error(codes.PermissionDenied, "iam.step_up_required")
	}
	if current := c.rows[r.Target.DeploymentId]; current.GetRevision() != r.ExpectedRevision || current.GetMultiUser() {
		return nil, status.Error(codes.FailedPrecondition, "")
	}
	grant := &wv.CloudGrant{Target: r.Target, Revision: r.ExpectedRevision + 1, MemberId: r.MemberId}
	c.rows[r.Target.DeploymentId] = grant
	return &wv.SetAccessResponse{Grant: grant}, nil
}
func (c *cloudMock) TaskIdentity(_ context.Context, r *wv.TaskIdentityRequest, _ ...grpc.CallOption) (*wv.TaskIdentityResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	if c.blocked || r.Actor.Audience != sessionAudience("portal") || r.Actor.AccountId != g.GetMemberId() || r.Revision != g.GetRevision() {
		return nil, errCloudDenied
	}
	return &wv.TaskIdentityResponse{State: iamv1.SharedEnterpriseCredentialState_SHARED_ENTERPRISE_CREDENTIAL_STATE_AVAILABLE, EmpNo: "0007", Token: "test-material", ExpiresAt: timestamppb.New(time.Now().Add(time.Minute))}, nil
}

func (c *cloudMock) ReadCloudNetworkConfig(_ context.Context, r *wv.ReadCloudNetworkConfigRequest, _ ...grpc.CallOption) (*wv.ReadCloudNetworkConfigResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	if g == nil || r.Revision != g.GetRevision() {
		return nil, status.Error(codes.NotFound, "")
	}
	return &wv.ReadCloudNetworkConfigResponse{
		NetworkConfigJson: []byte(`{"schemaVersion":1,"tenant":"` + r.Actor.TenantId + `","device":"` + r.CloudDeviceId + `","platformOrigin":"https://portal.example.com","network":{"realm":"9223372036854775810","wssUrl":"wss://portal.example.com/net/v1/ws","roots":[]}}`),
	}, nil
}

func (c *cloudMock) IssueCloudNetworkSubmitToken(_ context.Context, r *wv.IssueCloudNetworkSubmitTokenRequest, _ ...grpc.CallOption) (*wv.IssueCloudNetworkSubmitTokenResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	if g == nil || r.Revision != g.GetRevision() {
		return nil, status.Error(codes.NotFound, "")
	}
	return &wv.IssueCloudNetworkSubmitTokenResponse{
		AccessToken: "cloud-device-submit-jwt",
		ExpiresAt:   timestamppb.New(time.Now().UTC().Add(60 * time.Second)),
	}, nil
}

func (c *cloudMock) RegisterCloudNetworkNode(_ context.Context, r *wv.RegisterCloudNetworkNodeRequest, _ ...grpc.CallOption) (*wv.RegisterCloudNetworkNodeResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	if g == nil || r.Revision != g.GetRevision() {
		return nil, status.Error(codes.NotFound, "")
	}
	return &wv.RegisterCloudNetworkNodeResponse{
		Realm:             "9223372036854775810",
		Node:              "7",
		SystemAddress:     "aur1:9223372036854775810:7:0",
		Created:           true,
		NetworkConfigJson: []byte(`{"schemaVersion":1,"tenant":"` + r.Actor.TenantId + `","device":"` + r.CloudDeviceId + `","platformOrigin":"https://portal.example.com","network":{"realm":"9223372036854775810","wssUrl":"wss://portal.example.com/net/v1/ws","roots":[]}}`),
	}, nil
}

func (c *cloudMock) PrepareCloudNetworkTicket(_ context.Context, r *wv.PrepareCloudNetworkTicketRequest, _ ...grpc.CallOption) (*wv.PrepareCloudNetworkTicketResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.blocked {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	g := c.project(r.Actor, c.rows[r.Target.DeploymentId])
	if g == nil || r.Revision != g.GetRevision() {
		return nil, status.Error(codes.NotFound, "")
	}
	if r.Node != "7" {
		return nil, status.Error(codes.PermissionDenied, "")
	}
	now := time.Now().UTC()
	return &wv.PrepareCloudNetworkTicketResponse{
		Ticket:              strings.Repeat("A", 43),
		Realm:               "9223372036854775810",
		Node:                "7",
		Audience:            "nats-gw-1",
		ExpiresAt:           timestamppb.New(now.Add(30 * time.Second)),
		ConnectionExpiresAt: timestamppb.New(now.Add(15 * time.Minute)),
	}, nil
}
func (c *cloudMock) probe(_ context.Context, _ cloudAgent) cloudProbe {
	c.mu.Lock()
	defer c.mu.Unlock()
	return cloudProbe{ready: !c.unavailable, capable: c.sharing, networkCapable: c.sharing, paused: c.paused, restartCapable: true}
}
func (c *cloudMock) activate(context.Context, *InstBinding, cloudAgent) error { return nil }
func (c *cloudMock) open(_ context.Context, _ *InstBinding, _ cloudAgent) (net.Conn, *cloudNative, error) {
	client, server := net.Pipe()
	go func() {
		defer func() { _ = server.Close() }()
		req, err := http.ReadRequest(bufio.NewReader(server))
		if err != nil {
			return
		}
		// With Connection: close, Body.Close can skip unread bytes. Drain the
		// request before replying so the proxy finishes writing to net.Pipe.
		_, readErr := io.Copy(io.Discard, req.Body)
		if err := req.Body.Close(); readErr != nil || err != nil {
			return
		}
		c.observed <- req
		_, _ = io.WriteString(server, "HTTP/1.1 200 OK\r\nSet-Cookie: dsh-auth-p=private\r\nContent-Length: 2\r\n\r\nok")
	}()
	return client, &cloudNative{Ready: true, Port: 23145, Cookie: "dsh-auth-p=private"}, nil
}

func setupCloud(g *Gateway, sessions *MemorySessionStore, root string) *cloudMock {
	mock := &cloudMock{rows: map[string]*wv.CloudGrant{}, observed: make(chan *http.Request, 8)}
	g.AdminCSRF = aiAdminCSRF{}
	for i, role := range []string{"admin", "portal", "other", "second"} {
		s := putPortalSession(sessions, role, "csrf", "test-access")
		s.TenantID = g.Cfg.Access.TenantID()
		s.AccountID = testCloudAccount
		s.SessionID = []string{"019c8000-0000-7000-8000-000000000050", "019c8000-0000-7000-8000-000000000051", "019c8000-0000-7000-8000-000000000052", "019c8000-0000-7000-8000-000000000053"}[i]
		if role == "admin" {
			s.Audience = "admin"
		}
		if role == "other" {
			s.AccountID = testCloudOther
		}
		sessions.Put(role, s)
	}
	g.Cloud = &cloudGateway{root: root, authority: mock, runtime: mock, tickets: NewMemoryTicketStore(), sessionContext: func(ctx context.Context, _ string) (context.Context, context.CancelFunc, error) {
		call, cancel := context.WithTimeout(ctx, time.Second)
		return call, cancel, nil
	}}
	return mock
}
func writeCloudFixture(t *testing.T, root, id, tenant, deploy string) {
	t.Helper()
	dir := filepath.Join(root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, src := range map[string]string{
		"agent.json":   `{"schemaVersion":1,"instanceId":"` + id + `","tenantId":"` + tenant + `","name":"独立工作台"}`,
		"release.json": `{"schemaVersion":1,"deploymentId":"` + deploy + `","imageId":"sha256:` + strings.Repeat("c", 64) + `"}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

type cloudTestEntry struct {
	t      *testing.T
	g      *Gateway
	addrs  map[string]string
	client *http.Client
	domain bool
}

func (e cloudTestEntry) endpoint(role string) string {
	if role == "admin" {
		return "http://" + e.g.Cfg.AdminHost
	}
	return "http://" + e.g.Cfg.PortalHost
}
func (e cloudTestEntry) visit(role, method, path, body, origin string, headers http.Header, want int) (string, http.Header) {
	e.t.Helper()
	if origin == "default" {
		origin = e.endpoint(role)
	}
	base := e.endpoint(role)
	if !strings.HasPrefix(path, "http://") {
		path = base + path
	}
	u, err := url.Parse(path)
	if err != nil {
		e.t.Fatal(err)
	}
	addr := "portal"
	if u.Host == e.g.Cfg.AdminHost {
		addr = "admin"
	}
	req, err := http.NewRequest(method, "http://"+e.addrs[addr]+u.RequestURI(), strings.NewReader(body))
	if err != nil {
		e.t.Fatal(err)
	}
	req.Host = u.Host
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if role != "" {
		req.Header.Set("X-Auriga-CSRF", "csrf")
		r := role
		if r == "other" || r == "second" {
			r = "portal"
		}
		req.AddCookie(&http.Cookie{Name: cookieName(false, sessionCookieBase(r)), Value: role})
		req.AddCookie(&http.Cookie{Name: cookieName(false, csrfCookieBase()), Value: "csrf"})
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header[http.CanonicalHeaderKey(k)] = v
	}
	resp, err := e.client.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != want {
		e.t.Fatalf("%s %s: want %d, got %d (%s) %v", method, u.Path, want, resp.StatusCode, http.StatusText(resp.StatusCode), err)
	}
	return string(raw), resp.Header
}
func (e cloudTestEntry) list(role string, n int) []cloudCard {
	e.t.Helper()
	path := cloudMemberAPI
	if role == "admin" {
		path = cloudAdminAPI
	}
	body, _ := e.visit(role, "GET", path, "", "", nil, 200)
	var result struct{ Items []cloudCard }
	if err := json.Unmarshal([]byte(body), &result); err != nil || len(result.Items) != n || result.Items == nil {
		e.t.Fatalf("bad %s list: %d, want %d", role, len(result.Items), n)
	}
	return result.Items
}
func (e cloudTestEntry) ticket(role string, card cloudCard) (string, string) {
	e.t.Helper()
	path := cloudMemberAPI
	if role == "admin" {
		path = cloudAdminAPI
	}
	body, _ := e.visit(role, "POST", path+"/"+card.InstanceID+"/open", `{"accessVersion":"`+card.AccessVersion+`"}`, "default", nil, 200)
	var result struct{ Ticket, ExchangeURL string }
	if json.Unmarshal([]byte(body), &result) != nil || result.Ticket == "" || !strings.HasSuffix(result.ExchangeURL, cloudExchange) {
		e.t.Fatal("missing or invalid exchange")
	}
	return result.ExchangeURL, `{"ticket":"` + result.Ticket + `"}`
}
func (e cloudTestEntry) exchange(role string, card cloudCard) (string, http.Header) {
	e.t.Helper()
	endpoint, payload := e.ticket(role, card)
	if e.domain || role == "admin" {
		_, h := e.visit("", "OPTIONS", endpoint, "", e.endpoint(role), http.Header{"Access-Control-Request-Method": {"POST"}, "Access-Control-Request-Headers": {"content-type"}}, 204)
		if h.Get("Access-Control-Allow-Origin") != e.endpoint(role) {
			e.t.Fatal("wrong origin")
		}
	}
	_, h := e.visit("", "POST", endpoint, payload, e.endpoint(role), nil, 204)
	e.visit("", "POST", endpoint, payload, e.endpoint(role), nil, 403)
	cookie, _, ok := strings.Cut(h.Get("Set-Cookie"), ";")
	if !ok || !strings.Contains(h.Get("Set-Cookie"), "HttpOnly") || strings.Contains(cookie, "private") {
		e.t.Fatal("unsafe binding")
	}
	return strings.TrimSuffix(endpoint, cloudExchange) + "/", http.Header{"Cookie": {cookie}}
}

func TestCloudSiteCompatibility(t *testing.T) {
	for _, tc := range []struct {
		name, portal, admin, parent string
		allowed                     bool
	}{
		{"same site", "portal.example.co.uk", "admin.example.co.uk", "i.example.co.uk", true},
		{"unrelated admin", "portal.example.com", "admin.example.net", "i.example.com", false},
		{"unrelated instances", "portal.example.com", "admin.example.com", "i.example.net", false},
		{"different registrants", "portal.example.co.uk", "admin.other.co.uk", "i.example.co.uk", false},
		{"private suffix", "portal.a.github.io", "admin.b.github.io", "i.a.github.io", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, addrs, sessions := accessFixtureConfigured(t, true, http.NotFoundHandler(), func(_ *Config, doc map[string]any) {
				doc["portalOrigin"].(map[string]any)["host"] = tc.portal
				doc["adminOrigin"].(map[string]any)["host"] = tc.admin
				doc["instances"].(map[string]any)["parentDomain"] = tc.parent
			})
			closeAIAdminTransports(t, g)
			setupCloud(g, sessions, t.TempDir())
			entry := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, true}
			defer entry.client.CloseIdleConnections()
			raw, err := injectCloudEntry([]byte("<html><head></head></html>"), g.cloudEntry())
			if err != nil || strings.Contains(string(raw), "auriga-shared-placement-enabled") || strings.Contains(string(raw), "incompatible-site") == tc.allowed {
				t.Fatal("incorrect cloud configuration notice")
			}
			if tc.allowed {
				entry.list("admin", 0)
				entry.list("portal", 0)
				return
			}
			entry.visit("admin", "GET", cloudAdminAPI, "", "", nil, 503)
			entry.visit("portal", "GET", cloudMemberAPI, "", "", nil, 503)
			entry.visit("admin", "POST", cloudAdminAPI+"/"+testCloudID+"/open", "{}", "default", nil, 503)
		})
	}
}

func TestCloudDirectoryBeforeFirstLink(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{true: "domain", false: "ip"}[domain], func(t *testing.T) {
			g, addrs, sessions := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			auth := setupCloud(g, sessions, t.TempDir())
			sessionContext := g.Cloud.sessionContext
			g.Cloud = nil
			if err := g.configureCloudAgents("yes", &iamRPC{}); err == nil || g.Cloud != nil {
				t.Fatal("accepted an unknown registration mode")
			}
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			for _, mode := range []string{"", "0"} {
				if err := g.configureCloudAgents(mode, &iamRPC{}); err != nil || g.cloudEntry() == nil || g.Cloud.root != "" {
					t.Fatal("missing unlinked directory", err)
				}
				g.Cloud.authority, g.Cloud.sessionContext = auth, sessionContext
				for role, api := range map[string]string{"admin": cloudAdminAPI, "portal": cloudMemberAPI} {
					for code, want := range map[codes.Code]int{codes.PermissionDenied: 403, codes.Unauthenticated: 401, codes.Unavailable: 503} {
						auth.mu.Lock()
						auth.listError = code
						auth.mu.Unlock()
						e.visit(role, "GET", api, "", "", nil, want)
					}
					auth.mu.Lock()
					auth.listError = codes.OK
					auth.mu.Unlock()
					if e.list(role, 0) == nil {
						t.Fatal("directory must be an empty array")
					}
					e.visit(role, "POST", api+"/"+testCloudID+"/open", `{"accessVersion":"`+strings.Repeat("d", 64)+`"}`, "default", nil, 404)
				}
				e.visit("portal", "GET", cloudAdminAPI, "", "", nil, 403)
				e.visit("admin", "GET", cloudMemberAPI, "", "", nil, 403)
			}
		})
	}
}

func TestCloudOpenFlowLimitAndMismatch(t *testing.T) {
	g, addresses, sessions := accessFixture(t, true, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	setupCloud(g, sessions, root)
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
	e := cloudTestEntry{t, g, addresses, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, true}
	defer e.client.CloseIdleConnections()
	card := e.list("admin", 1)[0]
	var bodies []string
	var endpoint string
	for i := 0; i <= maxOpenFlows; i++ {
		url, body := e.ticket("admin", card)
		if i > 0 && url != endpoint {
			t.Fatal("same entry has different routing")
		}
		endpoint = url
		bodies = append(bodies, body)
	}
	redeem := func(body string, want int) {
		t.Helper()
		e.visit("", "POST", endpoint, body, e.endpoint("admin"), nil, want)
	}
	redeem(bodies[0], 403)
	wrong, _, _ := strings.Cut(bodies[1], ".")
	_, other, _ := strings.Cut(bodies[2], ".")
	redeem(wrong+"."+other, 403)
	for _, body := range bodies[1:] {
		redeem(body, 204)
		redeem(body, 403)
	}
}

func TestCloudRegisteredDirectoryOutage(t *testing.T) {
	g, addrs, sessions := accessFixture(t, true, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := filepath.Join(t.TempDir(), "access")
	if err := os.Mkdir(root, 0755); err != nil {
		t.Fatal(err)
	}
	c := setupCloud(g, sessions, root)
	e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, true}
	defer e.client.CloseIdleConnections()
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
	card := e.list("admin", 1)[0]
	e.visit("admin", "POST", cloudAdminAPI+"/"+testCloudID+"/access", `{"accessVersion":"`+card.AccessVersion+`","memberId":"`+testCloudAccount+`"}`, "default", nil, 200)
	e.list("portal", 1)
	move := func(src, dst string) {
		t.Helper()
		if err := os.Rename(src, dst); err != nil {
			t.Fatal(err)
		}
	}
	// Deregistering one agent hides just that entry.
	client := filepath.Join(root, testCloudID)
	move(client, client+".off")
	e.list("admin", 0)
	e.list("portal", 0)
	move(client+".off", client)
	e.list("portal", 1)

	// Losing the linked mount must not turn a failed lookup into an empty list.
	move(root, root+".off")
	for _, role := range []string{"portal", "other", "admin"} {
		api := cloudMemberAPI
		if role == "admin" {
			api = cloudAdminAPI
		}
		e.visit(role, "GET", api, "", "", nil, 503)
		c.mu.Lock()
		c.listError = codes.PermissionDenied
		c.mu.Unlock()
		e.visit(role, "GET", api, "", "", nil, 403)
		c.mu.Lock()
		c.listError = codes.OK
		c.mu.Unlock()
	}
	move(root+".off", root)
	e.list("admin", 1)
	e.list("portal", 1)
	e.list("other", 0)
}

func TestCloudDisplayName(t *testing.T) {
	if cloudDisplayName("ToolBox-Agent-01", "", "shared") != "通用助手" || cloudDisplayName("ToolBox-Agent-01", "", "personal") != "我的助手" || cloudDisplayName("支持组", "", "shared") != "支持组" || cloudDisplayName("ToolBox-Agent-01", "自定义", "personal") != "自定义" {
		t.Fatal("display name precedence")
	}
}

func TestCloudAssignment(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{true: "domain", false: "ip"}[domain], func(t *testing.T) {
			g, addrs, sessions := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			root := t.TempDir()
			c := setupCloud(g, sessions, root)
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			e.list("admin", 0)
			e.list("portal", 0)
			writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
			writeCloudFixture(t, root, testCloudOther, testCloudOther, strings.Repeat("e", 64))
			admin := e.list("admin", 1)[0]
			if admin.Mode != "unpublished" || admin.Status != "ready" || admin.ImageID == "" || admin.MemberID != "" {
				t.Fatal("bad unpublished instance")
			}
			e.list("portal", 0)
			managed, mc := e.exchange("admin", admin)
			access := cloudAdminAPI + "/" + testCloudID + "/access"
			set := `{"accessVersion":"` + admin.AccessVersion + `","memberId":"` + testCloudAccount + `"}`
			e.visit("admin", "POST", access, set, "default", http.Header{"X-Auriga-CSRF": {"bad"}}, 403)
			e.visit("admin", "POST", access, set, "https://bad.invalid", nil, 403)
			e.visit("admin", "POST", access, set+"{}", "default", nil, 400)
			c.mu.Lock()
			c.stepUp = true
			c.mu.Unlock()
			got, _ := e.visit("admin", "POST", access, set, "default", nil, 403)
			if !strings.Contains(got, "iam.step_up_required") {
				t.Fatal("lost step-up signal")
			}
			c.mu.Lock()
			c.stepUp = false
			c.mu.Unlock()
			e.visit("admin", "POST", access, set, "default", nil, 200)
			e.visit("admin", "POST", access, set, "default", nil, 412)
			e.list("other", 0)
			card := e.list("portal", 1)[0]
			rename := cloudAdminAPI + "/" + testCloudID + "/name"
			changeName := `{"nameVersion":"` + admin.NameVersion + `","name":"网络助手"}`
			e.visit("admin", "POST", rename, changeName, "https://bad.invalid", nil, 403)
			e.visit("portal", "POST", cloudMemberAPI+"/"+testCloudID+"/name", changeName, "default", nil, 404)
			for _, invalid := range []string{" ", strings.Repeat("字", 65), "a\u202eb"} {
				e.visit("admin", "POST", rename, strings.ReplaceAll(changeName, "网络助手", invalid), "default", nil, 400)
			}
			e.visit("admin", "POST", rename, changeName, "default", nil, 204)
			e.visit("admin", "POST", rename, changeName, "default", nil, 412)
			after := e.list("admin", 1)[0]
			visible := e.list("portal", 1)[0]
			if after.NetworkDeviceID == "" || after.NetworkDeviceID != admin.NetworkDeviceID || visible.NetworkDeviceID != "" {
				t.Fatal("main network identity must be stable and admin-only")
			}
			if after.Name != "网络助手" || after.DeploymentName != "独立工作台" || after.NameVersion == admin.NameVersion || visible.Name != after.Name || visible.DeploymentName != "" || visible.NameVersion != "" || visible.AccessVersion != card.AccessVersion {
				t.Fatal("incorrect name or version after rename")
			}
			if card.Mode != "personal" || card.MemberID != "" || card.ImageID != "" {
				t.Fatal("portal exposed maintenance metadata")
			}
			e.visit("other", "POST", cloudMemberAPI+"/"+testCloudID+"/open", `{"accessVersion":"`+card.AccessVersion+`"}`, "default", nil, 404)
			personal, pc := e.exchange("portal", card)
			const profile = "auriga/cloud/profile"
			maintenance, _ := e.visit("", "GET", managed+profile, "", "", mc, 200)
			if strings.TrimSpace(maintenance) != "{\"entry\":\"admin\"}" {
				t.Fatal("unexpected maintenance identity", maintenance)
			}
			who, hdr := e.visit("", "GET", personal+profile, "", "", pc, 200)
			if hdr.Get("Cache-Control") != "no-store" || !strings.Contains(who, "001234") || !strings.Contains(who, "张三") || !strings.Contains(who, "https://example.org/a.png") || !strings.Contains(who, "portal") {
				t.Fatal("bad portal profile", who)
			}
			e.visit("", "GET", personal+profile+"?account=other", "", "", pc, 400)
			e.visit("", "GET", personal+profile, "", "", mc, 401)
			if managed == personal {
				t.Fatal("entry scopes collapsed")
			}
			e.visit("", "GET", managed, "", "", pc, 401)
			e.visit("", "GET", personal, "", "", mc, 401)
			entry, err := url.Parse(personal)
			if err != nil || entry.Host == "" {
				t.Fatal("invalid personal entry URL")
			}
			for _, retired := range []string{"auriga/shared/browser/rpc", "auriga/dedicated", "auriga/shared", "auriga/dedicated/bootstrap"} {
				e.visit("", "GET", personal+retired, "", "", pc, 404)
				e.visit("", "POST", personal+retired, "{}", entry.Scheme+"://"+entry.Host, pc, 404)
			}
			e.visit("", "GET", personal+"?token=override", "", "", pc, 403)
			bad := pc.Clone()
			bad.Add("Cookie", pc.Get("Cookie"))
			e.visit("", "GET", personal, "", "", bad, 401)
			e.visit("", "POST", personal+"write", "{}", "https://unknown.invalid", pc, 403)
			e.visit("", "POST", personal+"write", "{}", "", pc, 403)
			e.visit("", "GET", personal+"_auriga/secret", "", "", pc, 404)
			for _, origin := range []string{e.endpoint("admin"), "https://unknown.invalid"} {
				url, payload := e.ticket("portal", card)
				e.visit("", "POST", url, payload, origin, nil, 403)
			}
			url, payload := e.ticket("portal", card)
			e.visit("", "POST", url+"?ticket=x", payload, e.endpoint("portal"), nil, 403)
			e.visit("", "POST", url, payload, e.endpoint("portal"), http.Header{"Content-Type": {"text/plain"}}, 400)
			e.visit("", "POST", url, payload, e.endpoint("portal"), http.Header{"Content-Encoding": {"gzip"}}, 400)
			for path, h := range map[string]http.Header{personal: pc, managed: mc} {
				res, headers := e.visit("", "GET", path, "", "", h, 200)
				req := <-c.observed
				if req.Host != "127.0.0.1:23145" || req.URL.Path != "/" || req.Header.Get("Cookie") != "dsh-auth-p=private" || headers.Get("Set-Cookie") != "" || res != "ok" {
					t.Fatal("browser credential boundary")
				}
			}
			late, payload := e.ticket("portal", card)
			e.visit("admin", "POST", access, `{"accessVersion":"`+card.AccessVersion+`","memberId":null}`, "default", nil, 200)
			e.visit("", "POST", late, payload, e.endpoint("portal"), nil, 404)
			e.visit("", "GET", personal, "", "", pc, 404)
			_, health := e.visit("", "GET", personal+"_auriga/health", "", "", pc, 404)
			if health.Get(instanceEntryHeader) != "cloud-expired" {
				t.Fatal("missing recovery signal")
			}
			navigate := pc.Clone()
			navigate.Set("Sec-Fetch-Mode", "navigate")
			navigate.Set("Sec-Fetch-Dest", "document")
			navigate.Set("Accept", "text/html")
			expired, h := e.visit("", "GET", personal, "", "", navigate, 404)
			if !strings.Contains(expired, "返回门户") || strings.Contains(expired, "/runtime/agents") || h.Get("Cache-Control") != "no-store" {
				t.Fatal("wrong recovery page")
			}
			navigate.Del("Sec-Fetch-Mode")
			navigate.Del("Sec-Fetch-Dest")
			expired, h = e.visit("", "GET", personal, "", "", navigate, 404)
			if !strings.Contains(expired, "返回门户") || !strings.HasPrefix(h.Get("Content-Type"), "text/html") {
				t.Fatal("HTML navigation without fetch metadata lost its return link")
			}
			navigate.Set("Sec-Fetch-Mode", "cors")
			_, h = e.visit("", "GET", personal, "", "", navigate, 404)
			if !strings.HasPrefix(h.Get("Content-Type"), "application/problem+json") {
				t.Fatal("API response changed to HTML")
			}
			e.visit("", "GET", managed, "", "", mc, 200)
			e.list("portal", 0)
			c.mu.Lock()
			c.unavailable = true
			c.mu.Unlock()
			if e.list("admin", 1)[0].Status != "unavailable" {
				t.Fatal("stopped agent shown online")
			}
			c.mu.Lock()
			c.blocked = true
			c.mu.Unlock()
			e.visit("", "GET", managed, "", "", mc, 403)
		})
	}
}

func TestCloudExplicitLoginSupersedesOnlyPreviousPortalSession(t *testing.T) {
	g, addrs, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	c := setupCloud(g, sessions, root)
	deployment := strings.Repeat("b", 64)
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), deployment)
	a, err := g.Cloud.readAgent(testCloudID, g.Cfg.Access.TenantID())
	if err != nil {
		t.Fatal(err)
	}
	c.rows[deployment] = &wv.CloudGrant{Target: a.target(), Revision: 1, MemberId: testCloudAccount}
	e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, false}
	defer e.client.CloseIdleConnections()
	managed, mc := e.exchange("admin", e.list("admin", 1)[0])
	card := e.list("portal", 1)[0]
	path, first := e.exchange("portal", card)
	_, tab := e.exchange("portal", card)
	e.visit("", "GET", path, "", "", first, 200)
	e.visit("", "GET", path, "", "", tab, 200)
	raw := strings.SplitN(first.Get("Cookie"), "=", 2)[1]
	previous, err := g.Cloud.tickets.LookupInstance(raw)
	if err != nil {
		t.Fatal(err)
	}
	url, late := e.ticket("portal", card)
	func() {
		lock, release := g.Cloud.entryLock(previous.InstanceID)
		defer release()
		lock.Lock()
		defer lock.Unlock()
		e.visit("", "GET", path+"_auriga/health", "", "", first, 503)
	}()
	_, second := e.exchange("second", card)
	_, h := e.visit("", "GET", path+"_auriga/health", "", "", first, 401)
	if h.Get(instanceEntryHeader) != "cloud-expired" {
		t.Fatal("missing recovery after browser replacement")
	}
	e.visit("", "GET", path+"_auriga/health", "", "", second, 200)
	e.visit("", "GET", path, "", "", first, 401)
	e.visit("", "GET", path, "", "", tab, 401)
	e.visit("", "POST", url, late, e.endpoint("portal"), nil, 403)
	e.visit("", "GET", path, "", "", second, 200)
	e.visit("", "GET", managed, "", "", mc, 200)
	if conn, _, err := g.Cloud.openBound(t.Context(), previous, a); !errors.Is(err, ErrSessionNotFound) {
		if conn != nil {
			_ = conn.Close()
		}
		t.Fatal("an in-flight GET could reclaim this profile")
	}
	_, fresh := e.exchange("portal", card)
	e.visit("", "GET", path, "", "", second, 401)
	e.visit("", "GET", path, "", "", first, 401)
	e.visit("", "GET", path, "", "", fresh, 200)
}

func TestCloudRecordAndBody(t *testing.T) {
	root := t.TempDir()
	writeCloudFixture(t, root, testCloudID, testCloudAccount, strings.Repeat("a", 64))
	c := cloudGateway{root: root}
	if _, err := c.readAgent(testCloudID, testCloudOther); !errors.Is(err, errCloudMissing) {
		t.Fatal("exposed foreign deployment")
	}
	p := filepath.Join(root, testCloudID, "release.json")
	if os.WriteFile(p, []byte(`{"schemaVersion":1,"schemaVersion":1}`), 0o644) != nil {
		t.Fatal("write")
	}
	if _, err := c.readAgent(testCloudID, testCloudAccount); !errors.Is(err, errCloudUnavailable) {
		t.Fatal("accepted duplicate release")
	}
	for _, raw := range []string{`{"a":1,"a":2}`, `{"a":2,"b":3}`, `{"a":2}null`, `{}`, strings.Repeat(" ", 4096) + `{"a":2}`} {
		r, err := http.NewRequest("POST", "/", strings.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", "application/json")
		if _, err := cloudBody(r, "a"); err == nil {
			t.Fatal("ambiguous payload")
		}
	}
}
