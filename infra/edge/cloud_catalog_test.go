package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

func TestCloudCatalogIdentity(t *testing.T) {
	a := cloudAgent{TenantID: "00000000-0000-0000-0000-000000000001", InstanceID: "019c8000-0000-7000-8000-000000000041", DeploymentID: strings.Repeat("d", 64)}
	id := catalogClient(a, testCloudAccount)
	if id != "c65cb7b0-2562-8c30-ba0c-b30246c85a56" || id == catalogClient(a, testCloudOther) {
		t.Fatal("worker identity mismatch")
	}
	for _, field := range []string{"deployment", "instance", "tenant", "image"} {
		b := a
		switch field {
		case "deployment":
			b.DeploymentID = strings.Repeat("c", 64)
		case "instance":
			b.InstanceID = testCloudOther
		case "tenant":
			b.TenantID = testCloudOther
		case "image":
			b.ImageID = "sha256:" + strings.Repeat("0", 64)
		}
		if (id == catalogClient(b, testCloudAccount)) != (field == "image") {
			t.Fatal("wrong stability for " + field)
		}
	}
}

func TestCloudCatalogBrowserFence(t *testing.T) {
	g, addrs, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	c := setupCloud(g, sessions, root)
	e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, false}
	defer e.client.CloseIdleConnections()
	deploy := strings.Repeat("d", 64)
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), deploy)
	a, err := g.Cloud.readAgent(testCloudID, g.Cfg.Access.TenantID())
	if err != nil {
		t.Fatal(err)
	}
	c.rows[deploy] = &wv.CloudGrant{Target: a.target(), MemberId: testCloudAccount, Revision: 2}
	p, pc := e.exchange("portal", e.list("portal", 1)[0])
	m, mc := e.exchange("admin", e.list("admin", 1)[0])
	const base = "auriga/resources/catalog/"
	generation := strings.Repeat("8", 64)
	for _, test := range []struct {
		scenario, method, path string
		allowed                bool
	}{
		{"member", "POST", "actions", true}, {"refresh", "GET", "local-inventory", false}, {"ledger", "GET", "installations", false},
		{"summary", "GET", "packages?kind=plugin", false}, {"version", "GET", "packages/" + testCloudID + "/versions/" + testCloudOther, false},
		{"versions", "GET", "packages/" + testCloudID + "/versions", false}, {"package", "GET", "packages/" + testCloudID, false},
		{"duplicate-summary", "GET", "packages", false}, {"connection-summary", "GET", "packages", false},
		{"wrong-owner", "POST", "actions", false}, {"double-marker", "POST", "actions", false}, {"double-owner", "POST", "actions", false},
		{"connection-generation", "POST", "actions", false}, {"connection-marker", "POST", "observe", false}, {"connection-site", "POST", "observe", false},
		{"repair", "POST", "repair", true}, {"star", "POST", "packages/" + testCloudID + "/star", true}, {"maintenance", "POST", "actions", true},
		{"private-skill", "POST", "private-skills", true}, {"skill-query", "POST", "private-skills?x=y", false},
		{"bad-generation", "POST", "actions", false}, {"query", "POST", "actions?x=y", false}, {"submit", "POST", "submissions", false},
		{"outside", "POST", "actions", false},
	} {
		dest, cookie := p+base+test.path, pc
		if test.scenario == "maintenance" {
			dest, cookie = m+base+test.path, mc
		}
		h := cookie.Clone()
		h.Set(catalogWriteHeader, "1")
		// ADR 0026: exclusive portal and admin maintenance share the resident main
		// worker scoped to a.InstanceID; shared multi-user members scope to AccountID.
		h.Set("X-Auriga-Catalog-Owner", a.InstanceID)
		h.Set("X-Auriga-Catalog-Generation", generation)
		h.Set("X-Auriga-Catalog-View", "summary")
		h.Set("X-Auriga-Inventory-Refresh", "1")
		h.Set("X-Auriga-Other", "untrusted")
		switch test.scenario {
		case "duplicate-summary":
			h.Add("X-Auriga-Catalog-View", "summary")
		case "connection-summary":
			h.Set("Connection", "X-Auriga-Catalog-View")
		case "double-marker":
			h.Add(catalogWriteHeader, "1")
		case "double-owner":
			h.Add("X-Auriga-Catalog-Owner", a.InstanceID)
		case "wrong-owner":
			h.Set("X-Auriga-Catalog-Owner", testCloudOther)
		case "bad-generation":
			h.Set("X-Auriga-Catalog-Generation", "no")
		case "connection-generation":
			h.Set("Connection", "X-Auriga-Catalog-Generation")
		case "connection-marker":
			h.Set("Connection", catalogWriteHeader)
		case "connection-site":
			h.Set("Connection", "Sec-Fetch-Site")
		case "outside":
			dest = p + "auriga/other"
		}
		body := "{}"
		if test.method == "GET" {
			body = ""
		}
		e.visit("", test.method, dest, body, e.endpoint("portal"), h, 200)
		got := (<-c.observed).Header
		if (got.Get(catalogWriteHeader) == "1") != test.allowed || got.Get("X-Auriga-Other") != "" ||
			(got.Get("X-Auriga-Catalog-View") == "summary") != (test.scenario == "summary" || test.scenario == "version") ||
			(got.Get("X-Auriga-Inventory-Refresh") == "1") != (test.scenario == "refresh") {
			t.Fatal(test.scenario + " marker boundary")
		}
		if test.allowed && (got.Get("X-Auriga-Catalog-Owner") != a.InstanceID || got.Get("X-Auriga-Catalog-Generation") != generation) {
			t.Fatal(test.scenario + " lost worker identity")
		}
		if !test.allowed && test.method == "POST" && got.Get("X-Auriga-Catalog-Owner") != "" {
			t.Fatal(test.scenario + " unexpected member")
		}
	}
}

func TestCloudCatalogRequestScope(t *testing.T) {
	target, err := url.Parse("https://resource.invalid:1234")
	if err != nil {
		t.Fatal(err)
	}
	const client = testCloudAccount
	const body = `{"clientId":"` + client + `","selection":{}}`
	request := func(m, path, raw string) *http.Request {
		r, err := http.NewRequest(m, cloudCatalogBase+path, strings.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		r.Host = "attacker.invalid"
		r.Header = http.Header{"Cookie": {"fake"}, "Authorization": {"other"}, "Location": {"fake"}, "Content-Type": {"application/json"}, "If-Match": {`"3"`}, "Idempotency-Key": {"key-1"}, "X-Auriga-X": {"fake"}}
		return r
	}
	for _, path := range []string{"packages", "packages?category=a&category=b&search=%E6%B5%8B%E8%AF%95", "packages/" + testCloudID, "packages/" + testCloudID + "/versions", "packages/" + testCloudID + "/versions/" + testCloudOther, "packages/" + testCloudID + "/versions/" + testCloudOther + "/manifest", "member/installations?limit=2"} {
		out, err := catalogRequest(t.Context(), request("GET", path, ""), target, client)
		if err != nil || out.Host != target.Host || out.Header.Get("Authorization") != "" || out.Header.Get("Idempotency-Key") != "" || out.Header.Get("Cookie") != "" || out.Header.Get("X-Auriga-X") != "" {
			t.Fatal(path, err)
		}
		if strings.HasPrefix(path, "member/") && out.URL.Query().Get("clientId") != client {
			t.Fatal("unbound list")
		}
		if strings.HasSuffix(path, "/manifest") && out.Header.Get("Accept") != "application/octet-stream" {
			t.Fatal("manifest not binary")
		}
	}
	for _, path := range []string{"member/download-tickets", "member/downloads", "member/installations", "member/renewals", "member/installation-reports", "packages/" + testCloudID + "/star"} {
		raw := body
		if strings.HasSuffix(path, "/star") {
			raw = `{"starred":true}`
		}
		out, err := catalogRequest(t.Context(), request("POST", path, raw), target, client)
		if err != nil || out.Host != target.Host || out.Header.Get("Idempotency-Key") != "key-1" || out.Header.Get("If-Match") != `"3"` || out.Header.Get("Cookie") != "" || out.Header.Get("Authorization") != "" || out.Header.Get("Location") != "" {
			t.Fatal(path, err)
		}
		payload, err := io.ReadAll(out.Body)
		_ = out.Body.Close()
		if err != nil || string(payload) != raw {
			t.Fatal("payload changed")
		}
	}
	cases := []*http.Request{
		request("GET", "member/installations?clientId="+client, ""),
		request("GET", "packages?x=1", ""), request("GET", "packages?search=a&search=b", ""),
		request("GET", "packages?tag=%0A", ""), request("GET", "packages?tag=%FF", ""), request("GET", "packages?tag=%zz", ""),
		request("GET", "packages?", ""), request("GET", "%70ackages", ""), request("GET", "packages/%2e%2e", ""),
		request("POST", "packages/"+testCloudID+"/star", body), request("POST", "packages/"+testCloudID+"/star", `{"starred":null}`),
		request("GET", "packages", body), request("DELETE", "member/installations", body),
		request("POST", "packages", body), request("POST", "member/installations?foo=bar", body),
		request("POST", "member/installations", strings.ReplaceAll(body, client, testCloudOther)),
		request("POST", "member/installations", `{"clientId":"`+client+`","client\u0049d":"`+client+`"}`),
		request("POST", "member/installations", `{"clientId":"`+client+`","ClientId":"`+client+`"}`),
		request("POST", "member/installations", body+body), request("POST", "member/installations", strings.Repeat(" ", cloudCatalogMaxBody)+body),
	}
	for _, k := range []string{"Idempotency-Key", "If-Match", "Content-Type", "Content-Encoding", "Upgrade"} {
		r := request("POST", "member/installations", body)
		r.Header.Add(k, "anything")
		cases = append(cases, r)
	}
	abs := request("GET", "packages", "")
	abs.URL.Scheme, abs.URL.Host = "https", "other.invalid"
	chunked := request("POST", "member/installations", body)
	chunked.TransferEncoding = []string{"chunked"}
	for i, r := range append(cases, abs, chunked) {
		if _, err := catalogRequest(t.Context(), r, target, client); err == nil {
			t.Fatalf("accepted invalid request %d", i)
		}
	}
}

type brokenCatalogRead struct{}

func (brokenCatalogRead) Read([]byte) (int, error) { return 0, errors.New("interrupted") }

func TestCloudCatalogResponse(t *testing.T) {
	for _, tc := range []struct {
		status      int
		length      int64
		encoding    string
		want        int
		interrupted bool
	}{{200, -1, "", 200, false}, {200, 2, "identity", 200, false}, {200, -1, "", 200, true}, {200, 12, "", 200, true}, {201, 2, "", 201, false}, {204, 0, "", 204, false}, {302, 2, "", 502, false}, {401, 2, "", 401, false}, {403, 2, "", 403, false}, {412, 2, "", 412, false}, {200, 513 << 20, "", 502, false}, {200, 2, "gzip", 502, false}} {
		var b bytes.Buffer
		var src io.Reader = strings.NewReader("ok")
		if tc.interrupted {
			src = io.MultiReader(src, brokenCatalogRead{})
		}
		response := http.Response{StatusCode: tc.status, Header: http.Header{}, Body: io.NopCloser(src), ContentLength: tc.length}
		response.Header.Set("Content-Type", "application/json")
		response.Header.Set("ETag", `"3"`)
		response.Header.Set("Content-Encoding", tc.encoding)
		for _, key := range []string{"Location", "Set-Cookie", "WWW-Authenticate", "X-Auriga-Secret"} {
			response.Header.Set(key, "sensitive")
		}
		catalogResponse(&b, &response)
		if strings.Contains(b.String(), "sensitive") {
			t.Fatal("upstream header leak")
		}
		r, err := http.ReadResponse(bufio.NewReader(&b), nil)
		if err != nil || r.StatusCode != tc.want {
			t.Fatalf("response %+v: %v", tc, err)
		}
		body, err := io.ReadAll(r.Body)
		_ = r.Body.Close()
		if (err != nil) != tc.interrupted {
			t.Fatalf("incorrect completion for %+v: %v", tc, err)
		}
		if tc.want == 200 || tc.want == 201 {
			if string(body) != "ok" || r.Header.Get("ETag") != `"3"` {
				t.Fatal("missing data")
			}
		} else if len(body) != 0 || r.Header.Get("ETag") != "" {
			t.Fatal("upstream error leak")
		}
	}
}

type catalogTestTransport func(*http.Request) (*http.Response, error)

func (f catalogTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestCloudCatalogSignedConnection(t *testing.T) {
	for _, scenario := range []string{"current", "revoked", "reassigned", "expired", "different-image", "missing-cookie", "unavailable"} {
		t.Run(scenario, func(t *testing.T) {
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
			scope := &cloudAccess{agent: a, revision: 2, audience: "portal"}
			auth.rows[a.DeploymentID] = &wv.CloudGrant{Target: a.target(), MemberId: s.AccountID, Revision: 2}
			b, err := g.Cloud.tickets.bind(scope, s.SessionID, HashCookie("portal"), s.AccountID, s.TenantID, scope.route(s.AccountID), s.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.PortalURL(), Mount: instanceMount(scope.route(s.AccountID))})
			if err != nil {
				t.Fatal(err)
			}
			g.resourceURL, err = url.Parse("https://resource.invalid")
			if err != nil {
				t.Fatal(err)
			}
			var calls atomic.Int32
			g.APITransports = map[*url.URL]http.RoundTripper{g.resourceURL: catalogTestTransport(func(r *http.Request) (*http.Response, error) {
				calls.Add(1)
				if r.Header.Get("Authorization") != "Bearer test-access" || r.Header.Get("Cookie") != "" || r.Host != "resource.invalid" || r.Header.Get("Auriga-Forwarded-Catalog-Cloud") != catalogClient(a, a.InstanceID) || r.URL.Query().Get("clientId") != catalogClient(a, a.InstanceID) || r.Header.Get("X-Request-Id") == "" {
					t.Error("resource request lacked its bound identity")
				}
				return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}"))}, nil
			})}
			bridge := newCloudBridge(g)
			nonce := strings.Repeat("e", 64)
			if _, _, _, err := bridge.handshake(t.Context(), b, a, "CATALOG", "bad"); !errors.Is(err, errCloudDenied) {
				t.Fatal("invalid nonce")
			}
			admin := *b
			admin.cloud = &cloudAccess{agent: a, audience: "admin"}
			if _, _, _, err := bridge.handshake(t.Context(), &admin, a, "CATALOG", "bad"); !errors.Is(err, errCloudDenied) {
				t.Fatal("admin invalid nonce")
			}
			client, peer := net.Pipe()
			defer func() { _ = peer.Close() }()
			if err := peer.SetDeadline(time.Now().Add(6 * time.Second)); err != nil {
				t.Fatal(err)
			}
			bridge.dial = func(context.Context, string) (net.Conn, error) { return client, nil }
			switch scenario {
			case "revoked":
				sessions.Revoke(s.SessionID)
			case "reassigned":
				auth.rows[a.DeploymentID].Revision++
			case "expired":
				s.AccessTokenExpiresAt = time.Now().Add(-time.Minute)
				sessions.Put("portal", s)
			case "different-image":
				a.ImageID = "sha256:" + strings.Repeat("9", 64)
			case "missing-cookie":
				g.Cloud.tickets = NewMemoryTicketStore()
			case "unavailable":
				g.APITransports = nil
			}
			done := make(chan struct{})
			ctx := t.Context()
			go func() { defer close(done); bridge.serveCatalog(ctx, b, a, nonce) }()
			key := g.Signer.PublicKey()
			challenge := strings.Repeat("1", 64)
			if err := json.NewEncoder(peer).Encode(cloudHello{InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID, ImageID: a.ImageID, Challenge: challenge, Keys: []string{base64.RawURLEncoding.EncodeToString(key)}}); err != nil {
				t.Fatal(err)
			}
			rd := bufio.NewReader(peer)
			var frame struct{ Proof string }
			if readCloudLine(rd, &frame) != nil {
				t.Fatal("no reverse proof")
			}
			parts := strings.Split(frame.Proof, ".")
			if len(parts) != 3 {
				t.Fatal("proof framing")
			}
			sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
			payload, _ := base64.RawURLEncoding.DecodeString(parts[1])
			var claims IdentityClaims
			if !ed25519.Verify(key, []byte(parts[0]+"."+parts[1]), sig) || json.Unmarshal(payload, &claims) != nil || claims.Htm != "CATALOG" || claims.Mtyp != "portal" || claims.Htu != "/"+challenge+"/"+b.InstanceID+"/2/"+nonce || claims.Sid != s.SessionID || claims.Sub != s.AccountID || claims.Tid != s.TenantID {
				t.Fatal("wrong proof binding")
			}
			if _, err := io.WriteString(peer, "{\"ready\":true}\nGET "+cloudCatalogBase+"member/installations HTTP/1.1\r\nHost: hostile.invalid\r\nCookie: other\r\nAuthorization: Bearer other\r\n\r\n"); err != nil {
				t.Fatal(err)
			}
			response, err := http.ReadResponse(rd, nil)
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(response.Body)
			_ = response.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			<-done
			if scenario == "current" {
				if calls.Load() != 1 || response.StatusCode != 200 || string(data) != "{}" {
					t.Fatalf("expected authenticated request, got %d", response.StatusCode)
				}
			} else if calls.Load() != 0 || response.StatusCode < 400 || len(data) != 0 {
				t.Fatal("authorization changed")
			}
		})
	}
}

func TestCloudCatalogAdminSignedConnection(t *testing.T) {
	g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	setupCloud(g, sessions, root)
	s, err := sessions.Get(t.Context(), HashCookie("admin"))
	if err != nil {
		t.Fatal(err)
	}
	if s.AccessToken == "" {
		s.AccessToken = "test-access"
	}
	if !s.AccessTokenExpiresAt.After(time.Now()) {
		s.AccessTokenExpiresAt = time.Now().Add(time.Hour)
	}
	sessions.Put("admin", s)
	writeCloudFixture(t, root, testCloudID, s.TenantID, strings.Repeat("f", 64))
	a, err := g.Cloud.readAgent(testCloudID, s.TenantID)
	if err != nil {
		t.Fatal(err)
	}
	scope := &cloudAccess{agent: a, revision: 0, audience: "admin"}
	b, err := g.Cloud.tickets.bind(scope, s.SessionID, HashCookie("admin"), s.AccountID, s.TenantID, scope.route(s.AccountID), s.ExpiresAt, InstanceTarget{Origin: g.Cfg.Access.AdminURL(), Mount: instanceMount(scope.route(s.AccountID))})
	if err != nil {
		t.Fatal(err)
	}
	g.resourceURL, err = url.Parse("https://resource.invalid")
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	g.APITransports = map[*url.URL]http.RoundTripper{g.resourceURL: catalogTestTransport(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-access" || r.Header.Get("Auriga-Forwarded-Catalog-Cloud") != catalogClient(a, a.InstanceID) || r.URL.Query().Get("clientId") != catalogClient(a, a.InstanceID) {
			t.Error("admin resource request lacked bound identity or instance clientId")
		}
		return &http.Response{StatusCode: 200, ContentLength: 2, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	})}
	bridge := newCloudBridge(g)
	nonce := strings.Repeat("a", 64)
	client, peer := net.Pipe()
	defer func() { _ = peer.Close() }()
	_ = peer.SetDeadline(time.Now().Add(6 * time.Second))
	bridge.dial = func(context.Context, string) (net.Conn, error) { return client, nil }
	done := make(chan struct{})
	go func() { defer close(done); bridge.serveCatalog(t.Context(), b, a, nonce) }()
	key := g.Signer.PublicKey()
	challenge := strings.Repeat("2", 64)
	if err := json.NewEncoder(peer).Encode(cloudHello{InstanceID: a.InstanceID, TenantID: a.TenantID, DeploymentID: a.DeploymentID, ImageID: a.ImageID, Challenge: challenge, Keys: []string{base64.RawURLEncoding.EncodeToString(key)}}); err != nil {
		t.Fatal(err)
	}
	rd := bufio.NewReader(peer)
	var frame struct{ Proof string }
	if readCloudLine(rd, &frame) != nil {
		t.Fatal("no reverse proof")
	}
	if _, err := io.WriteString(peer, "{\"ready\":true}\nGET "+cloudCatalogBase+"member/installations HTTP/1.1\r\nHost: hostile.invalid\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	response, err := http.ReadResponse(rd, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.ReadAll(response.Body)
	_ = response.Body.Close()
	<-done
	if calls.Load() != 1 || response.StatusCode != 200 {
		t.Fatalf("expected authenticated admin catalog request, calls=%d status=%d", calls.Load(), response.StatusCode)
	}
}
