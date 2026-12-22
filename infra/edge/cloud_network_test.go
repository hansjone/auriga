package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

func TestCloudNetworkDeviceIdentity1PlusN(t *testing.T) {
	a := cloudAgent{
		TenantID:     "00000000-0000-0000-0000-000000000001",
		InstanceID:   "019c8000-0000-7000-8000-000000000041",
		DeploymentID: strings.Repeat("d", 64),
	}
	def := cloudNetworkDevice(a, "default")
	m1 := cloudNetworkDevice(a, testCloudAccount)
	m2 := cloudNetworkDevice(a, testCloudOther)
	if def == m1 || def == m2 || m1 == m2 {
		t.Fatalf("1+N device IDs must be distinct: default=%s m1=%s m2=%s", def, m1, m2)
	}
	upgraded := a
	upgraded.ImageID = "sha256:" + strings.Repeat("9", 64)
	if cloudNetworkDevice(upgraded, "default") != def || cloudNetworkDevice(upgraded, testCloudAccount) != m1 {
		t.Fatal("image upgrade must preserve cloud network device identity")
	}
}

func TestCloudNetworkSignedConnectionAndRouting(t *testing.T) {
	g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	auth := setupCloud(g, sessions, root)
	s, err := sessions.Get(t.Context(), HashCookie("portal"))
	if err != nil {
		t.Fatal(err)
	}
	writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("e", 64))
	a, err := g.Cloud.readAgent(testCloudID, s.TenantID)
	if err != nil {
		t.Fatal(err)
	}
	scope := &cloudAccess{agent: a, revision: 2, audience: "portal", shared: true}
	auth.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MultiUser: true, SharedMemberIds: []string{s.AccountID}, Revision: 2}
	auth.revisions = map[string]int64{s.AccountID: 2}
	b, err := g.Cloud.tickets.bind(scope, s.SessionID, HashCookie("portal"), s.AccountID, s.TenantID, scope.route(s.AccountID), s.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.PortalURL(), Mount: instanceMount(scope.route(s.AccountID))})
	if err != nil {
		t.Fatal(err)
	}
	g.iamURL, _ = url.Parse("https://iam.invalid")
	g.collabURL, _ = url.Parse("https://collab.invalid")
	g.networkSubmitURL, _ = url.Parse("https://submit.invalid")
	var iamCalls, collabCalls, submitCalls atomic.Int32
	g.IAMTransport = catalogTestTransport(func(r *http.Request) (*http.Response, error) {
		iamCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-access" {
			t.Errorf("missing auth header on IAM call")
		}
		return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	})
	g.APITransports = map[*url.URL]http.RoundTripper{
		g.collabURL: catalogTestTransport(func(r *http.Request) (*http.Response, error) {
			collabCalls.Add(1)
			want := "Bearer cloud-device-submit-jwt"
			switch r.URL.Path {
			case "/api/collab/v2/network/bootstrap/controls":
				want = ""
			case "/api/collab/v2/network/controls/receipts":
				want = "Bearer test-access"
			}
			if r.Header.Get("Authorization") != want {
				t.Errorf("wrong credential for %s", r.URL.Path)
			}
			return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}"))}, nil
		}),
		g.networkSubmitURL: catalogTestTransport(func(r *http.Request) (*http.Response, error) {
			submitCalls.Add(1)
			if r.Header.Get("Authorization") != "Bearer cloud-device-submit-jwt" {
				t.Errorf("expected cloud-device submit JWT, got %q", r.Header.Get("Authorization"))
			}
			return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}"))}, nil
		}),
	}
	bridge := newCloudBridge(g)
	nonce := strings.Repeat("b", 64)

	run := func(rawReq string) (int, string) {
		client, peer := net.Pipe()
		defer func() { _ = peer.Close() }()
		_ = peer.SetDeadline(time.Now().Add(6 * time.Second))
		bridge.dial = func(context.Context, string) (net.Conn, error) { return client, nil }
		done := make(chan struct{})
		go func() { defer close(done); bridge.serveNetwork(t.Context(), b, a, nonce, nil, nil) }()
		key := g.Signer.PublicKey()
		challenge := strings.Repeat("3", 64)
		f := false
		_ = json.NewEncoder(peer).Encode(cloudHello{
			InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID,
			ImageID: a.ImageID, Challenge: challenge, Sharing: "v1", Network: "v1", Paused: &f, Uncertain: &f,
			Keys: []string{base64.RawURLEncoding.EncodeToString(key)},
		})
		rd := bufio.NewReader(peer)
		var frame struct{ Proof string }
		if readCloudLine(rd, &frame) != nil {
			t.Fatal("missing reverse proof")
		}
		_, _ = io.WriteString(peer, "{\"ready\":true}\n"+rawReq)
		resp, err := http.ReadResponse(rd, nil)
		if err != nil {
			t.Fatal(err)
		}
		bodyBytes, _ := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		<-done
		return resp.StatusCode, string(bodyBytes)
	}

	if code, body := run("GET /api/iam/v1/network/config HTTP/1.1\r\nHost: local\r\n\r\n"); code != 200 || !strings.Contains(body, cloudNetworkDevice(a, s.AccountID)) {
		t.Fatalf("expected 200 with member device on network config, got %d body=%s", code, body)
	}
	if code, _ := run("GET /api/iam/v1/network/systems?limit=100 HTTP/1.1\r\nHost: local\r\n\r\n"); code != 200 {
		t.Fatalf("expected 200 on iam network systems, got %d", code)
	}
	if code, _ := run("POST /api/collab/v2/network/controls/receipts HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"); code != 200 {
		t.Fatalf("expected 200 on controls receipts, got %d", code)
	}
	// Controlled IAM gRPC register succeeds with empty JSON object and rejects spoofed fields.
	if code, body := run("POST /api/iam/v1/network/register HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"); code != 201 || !strings.Contains(body, `"systemAddress":"aur1:9223372036854775810:7:0"`) {
		t.Fatalf("expected 201 on cloud register, got %d body=%s", code, body)
	}
	if code, _ := run("POST /api/iam/v1/network/register HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 21\r\n\r\n{\"deviceId\":\"forged\"}"); code != 400 {
		t.Fatalf("expected 400 when register body carries extra fields, got %d", code)
	}
	// Controlled IAM gRPC tickets succeeds for registered node and rejects extra fields.
	if code, body := run("POST /api/iam/v1/network/tickets HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 12\r\n\r\n{\"node\":\"7\"}"); code != 200 || !strings.Contains(body, `"audience":"nats-gw-1"`) {
		t.Fatalf("expected 200 on cloud ticket, got %d body=%s", code, body)
	}
	if code, _ := run("POST /api/iam/v1/network/tickets HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 31\r\n\r\n{\"node\":\"7\",\"deviceId\":\"other\"}"); code != 400 {
		t.Fatalf("expected 400 when tickets body carries extra fields, got %d", code)
	}
	// Invalid Content-Type must be rejected.
	if code, _ := run("POST /api/collab/v2/network/controls/receipts HTTP/1.1\r\nHost: local\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\n{}"); code != 400 {
		t.Fatalf("expected 400 on non-json content-type, got %d", code)
	}
	if code, _ := run("POST /api/ai/v1/network/submit HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"); code != 200 {
		t.Fatalf("expected 200 on network submit with cloud-device JWT, got %d", code)
	}
	// Disallowed path must be rejected with 403.
	if code, _ := run("GET /api/admin/v1/secret HTTP/1.1\r\nHost: local\r\n\r\n"); code != 403 {
		t.Fatalf("expected 403 on disallowed path, got %d", code)
	}
	for _, path := range []string{"keys", "keys/announcement", "bootstrap/controls"} {
		if code, _ := run("GET /api/collab/v2/network/" + path + " HTTP/1.1\r\nHost: local\r\nAuthorization: Bearer bogus\r\n\r\n"); code != 200 {
			t.Fatalf("expected 200 on %s, got %d", path, code)
		}
	}
	if code, _ := run("GET /api/collab/v2/network/keys?target=other HTTP/1.1\r\nHost: local\r\n\r\n"); code != 403 {
		t.Fatalf("unexpected key selector accepted: %d", code)
	}
	if iamCalls.Load() != 1 || collabCalls.Load() != 4 || submitCalls.Load() != 1 {
		t.Fatalf("unexpected upstream call counts iam=%d collab=%d submit=%d", iamCalls.Load(), collabCalls.Load(), submitCalls.Load())
	}
	g.deviceURL, _ = url.Parse("https://device.invalid")
	var models atomic.Int32
	g.APITransports[g.deviceURL] = catalogTestTransport(func(r *http.Request) (*http.Response, error) {
		models.Add(1)
		if r.Header.Get("Authorization") != "Bearer ai-only-"+s.AccountID || r.URL.String() != "https://device.invalid/ai/v1/models" {
			t.Error("wrong model target or credential")
		}
		return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}")), Header: http.Header{"Content-Type": {"application/json"}}}, nil
	})
	const list = "GET /ai/v1/models HTTP/1.1\r\nHost: localhost\r\n\r\n"
	if code, body := run(list); code != 200 || body != "{}" {
		t.Fatalf("list models: %d %q", code, body)
	}
	for _, req := range []string{
		"GET /ai/v1/models?account=other HTTP/1.1\r\nHost: localhost\r\n\r\n",
		"GET /ai/v1/chat/completions HTTP/1.1\r\nHost: localhost\r\n\r\n",
		"GET https://other.invalid/ai/v1/models HTTP/1.1\r\nHost: localhost\r\n\r\n",
		"GET /ai/v1/models HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer other\r\n\r\n",
		"POST /ai/v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n[]",
	} {
		if code, _ := run(req); code != 403 && code != 400 {
			t.Fatalf("bad model request: %d", code)
		}
	}
	auth.revisions[s.AccountID] = 3
	if code, _ := run(list); code != 404 || models.Load() != 1 {
		t.Fatal("untrusted or stale request reached models")
	}
	if code, _ := run("GET /api/collab/v2/network/keys HTTP/1.1\r\nHost: local\r\n\r\n"); code != 404 || collabCalls.Load() != 4 {
		t.Fatalf("stale member binding reached key service: %d", code)
	}

	// A maintenance window retains the original binding while the roster changes.
	admin, err := sessions.Get(t.Context(), HashCookie("admin"))
	if err != nil {
		t.Fatal(err)
	}
	scope = &cloudAccess{agent: a, revision: 2, audience: "admin"}
	b, err = g.Cloud.tickets.bind(scope, admin.SessionID, HashCookie("admin"), admin.AccountID, admin.TenantID, scope.route(admin.AccountID), admin.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.AdminURL(), Mount: instanceMount(scope.route(admin.AccountID))})
	if err != nil {
		t.Fatal(err)
	}
	auth.rows[a.DeploymentID].Revision = 3
	for _, req := range []string{
		"GET /api/iam/v1/network/config HTTP/1.1\r\nHost: local\r\n\r\n",
		"POST /api/iam/v1/network/register HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
		"POST /api/iam/v1/network/tickets HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 12\r\n\r\n{\"node\":\"7\"}",
		"GET /api/collab/v2/network/keys HTTP/1.1\r\nHost: local\r\n\r\n",
		"POST /api/ai/v1/network/submit HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}",
	} {
		if code, _ := run(req); code != 200 && code != 201 {
			t.Fatalf("maintenance after roster edit: %s got %d", strings.Split(req, "\r\n")[0], code)
		}
	}
	if b.cloud.revision != 2 {
		t.Fatal("maintenance binding was mutated")
	}
}

func TestCloudNetworkWSUpgradeAndRevocation(t *testing.T) {
	// Mock NATS-over-WSS upstream that accepts 101 Switching Protocols and echoes bytes until closed.
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hj, ok := w.(http.Hijacker)
		if !ok {
			http.Error(w, "no hijack", 500)
			return
		}
		c, rw, err := hj.Hijack()
		if err != nil {
			return
		}
		defer func() { _ = c.Close() }()
		_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
		_ = rw.Flush()
		_, _ = io.Copy(c, rw)
	}))
	defer upstream.Close()

	g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	auth := setupCloud(g, sessions, root)
	s, err := sessions.Get(t.Context(), HashCookie("portal"))
	if err != nil {
		t.Fatal(err)
	}
	writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("e", 64))
	a, err := g.Cloud.readAgent(testCloudID, s.TenantID)
	if err != nil {
		t.Fatal(err)
	}
	scope := &cloudAccess{agent: a, revision: 2, audience: "portal", shared: true}
	auth.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MultiUser: true, SharedMemberIds: []string{s.AccountID}, Revision: 2}
	auth.revisions = map[string]int64{s.AccountID: 2}
	b, err := g.Cloud.tickets.bind(scope, s.SessionID, HashCookie("portal"), s.AccountID, s.TenantID, scope.route(s.AccountID), s.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.PortalURL(), Mount: instanceMount(scope.route(s.AccountID))})
	if err != nil {
		t.Fatal(err)
	}
	nw, err := newNetworkWSS(NetworkWSSConfig{
		Enabled:        true,
		Path:           DefaultNetworkWSSPath,
		UpstreamURL:    upstream.URL,
		AllowedOrigins: []string{g.Cfg.Access.PortalURL()},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	g.networkWSS = nw

	bridge := newCloudBridge(g)
	nonce := strings.Repeat("c", 64)
	client, peer := net.Pipe()
	defer func() { _ = peer.Close() }()
	bridge.dial = func(context.Context, string) (net.Conn, error) { return client, nil }

	leaseCtx, cancelLease := context.WithCancel(t.Context())
	defer cancelLease()
	wsSem := make(chan struct{}, 2)
	done := make(chan struct{})
	go func() {
		defer close(done)
		bridge.serveNetwork(leaseCtx, b, a, nonce, nil, wsSem)
	}()

	key := g.Signer.PublicKey()
	challenge := strings.Repeat("4", 64)
	f := false
	_ = json.NewEncoder(peer).Encode(cloudHello{
		InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID,
		ImageID: a.ImageID, Challenge: challenge, Sharing: "v1", Network: "v1", Paused: &f, Uncertain: &f,
		Keys: []string{base64.RawURLEncoding.EncodeToString(key)},
	})
	rd := bufio.NewReader(peer)
	var frame struct{ Proof string }
	if readCloudLine(rd, &frame) != nil {
		t.Fatal("missing reverse proof")
	}
	wsKey := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef"))
	upgradeReq := "{\"ready\":true}\nGET /net/v1/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + wsKey + "\r\nSec-WebSocket-Version: 13\r\n\r\n"
	_, _ = io.WriteString(peer, upgradeReq)
	resp, err := http.ReadResponse(rd, nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("expected 101 Switching Protocols, got err=%v resp=%v", err, resp)
	}
	// Verify bidirectional echo stays alive (does not immediately disconnect).
	if _, err := io.WriteString(peer, "ping"); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(rd, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("expected echoed ping, got %q err=%v", string(buf), err)
	}
	// Revoking lease context must promptly close the WS connection and exit serveNetwork.
	cancelLease()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("serveNetworkWS did not exit promptly after lease revocation")
	}
}
