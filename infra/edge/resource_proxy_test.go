package main

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDesktopPublishWaitsForCommitWithoutReplaying(t *testing.T) {
	const path = "/api/resource/v1/admin/desktop/releases"
	var calls atomic.Int32
	g, addresses, store := accessFixtureConfigured(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer admin-token" || r.URL.Path != path || r.Method != http.MethodPost {
			t.Error("unexpected desktop publish request")
		}
		if n, err := io.Copy(io.Discard, r.Body); err != nil || n != 2<<20 {
			t.Errorf("upload: bytes=%d, err=%v", n, err)
		}
		// The service has consumed the body but still needs to verify and commit.
		time.Sleep(5500 * time.Millisecond)
		w.WriteHeader(http.StatusCreated)
	}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
	closeAIAdminTransports(t, g)
	t.Cleanup(g.desktopPublishTransport.CloseIdleConnections)
	regular := g.APITransports[g.resourceURL].(*http.Transport)
	if regular.ResponseHeaderTimeout != 5*time.Second || g.desktopPublishTransport.ResponseHeaderTimeout != time.Minute {
		t.Fatal("desktop timeout must be bounded and independent of resource reads")
	}
	backend, _ := browserRPCFixture(t, g, store)
	putBrowserSession(g, backend, "admin", "admin").AccessToken = "admin-token"
	store.Put("admin", backend.rows["admin"])
	g.AdminCSRF = aiAdminCSRF{}
	req, err := http.NewRequest(http.MethodPost, "http://"+addresses["admin"]+path, bytes.NewReader(make([]byte, 2<<20)))
	if err != nil {
		t.Fatal(err)
	}
	req.Host = g.Cfg.AdminHost
	req.Header.Set("Cookie", "auriga_admin_session=admin; auriga_csrf=csrf")
	req.Header.Set("Origin", g.Cfg.Access.AdminURL())
	req.Header.Set("X-Auriga-CSRF", "csrf")
	req.Header.Set("Content-Type", "application/octet-stream")
	client := &http.Client{Transport: &http.Transport{}, Timeout: 20 * time.Second}
	defer client.CloseIdleConnections()
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusCreated || calls.Load() != 1 {
		t.Fatalf("publish status=%d upstream requests=%d", res.StatusCode, calls.Load())
	}
}

func TestDesktopPublishTransportIsScopedAndHonorsDisconnect(t *testing.T) {
	const path = "/api/resource/v1/admin/desktop/releases"
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var dials, uploads atomic.Int32
	cancelled := make(chan struct{}, 1)
	g, addresses, store := accessFixtureConfigured(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusOK)
			return
		}
		if uploads.Add(1) != 1 {
			t.Error("replayed a disconnected publish")
			return
		}
		if r.Header.Get("Idempotency-Key") != "publish-once" {
			t.Error("missing publish idempotency key")
		}
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
			return
		}
		cancel() // disconnect the browser after the upload, before response headers
		select {
		case <-r.Context().Done():
			cancelled <- struct{}{}
		case <-time.After(5 * time.Second):
			t.Error("client disconnect did not reach the upstream")
		}
	}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
	closeAIAdminTransports(t, g)
	t.Cleanup(g.desktopPublishTransport.CloseIdleConnections)
	dial := g.desktopPublishTransport.DialContext
	g.desktopPublishTransport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		dials.Add(1)
		return dial(ctx, network, addr)
	}
	backend, _ := browserRPCFixture(t, g, store)
	putBrowserSession(g, backend, "admin", "admin").AccessToken = "admin-token"
	store.Put("admin", backend.rows["admin"])
	g.AdminCSRF = aiAdminCSRF{}
	headers := http.Header{"Cookie": {"auriga_admin_session=admin; auriga_csrf=csrf"}, "Origin": {g.Cfg.Access.AdminURL()}, "X-Auriga-CSRF": {"csrf"}}
	for _, op := range []struct{ method, path string }{{"GET", path}, {"POST", "/api/resource/v1/packages"}} {
		status, _, _ := aiAdminRequest(t, g, addresses, "admin", op.method, op.path, headers)
		if status != http.StatusOK || dials.Load() != 0 {
			t.Fatalf("unexpected transport for %s %s: %d, publish dials=%d", op.method, op.path, status, dials.Load())
		}
	}
	req, err := http.NewRequestWithContext(ctx, "POST", "http://"+addresses["admin"]+path, strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	req.Host, req.Header = g.Cfg.AdminHost, headers
	req.Header.Set("Idempotency-Key", "publish-once")
	client := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
	defer client.CloseIdleConnections()
	if res, err := client.Do(req); err == nil {
		_ = res.Body.Close()
		t.Fatalf("expected a cancelled request, got %d", res.StatusCode)
	}
	select {
	case <-cancelled:
		if uploads.Load() != 1 || dials.Load() != 1 {
			t.Fatalf("unexpected publish uploads=%d dials=%d", uploads.Load(), dials.Load())
		}
	case <-time.After(6 * time.Second):
		t.Fatal("did not observe cancellation")
	}
}

func TestResourceMetadataRoutes(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{false: "ip", true: "domain"}[domain], func(t *testing.T) {
			var calls atomic.Int32
			g, addresses, store := accessFixtureConfigured(t, domain, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if !strings.HasPrefix(r.URL.Path, "/api/resource/v1/") || r.Header.Get("Authorization") != "Bearer admin-token" || r.Header.Get("Cookie") != "" || r.Header.Get("Auriga-Identity") != "" {
					t.Error("resource authentication lost")
				}
				if r.Method == "PATCH" && r.Header.Get("If-Match") != `"v1"` || r.Method == "POST" && r.Header.Get("Idempotency-Key") != "resource-create" {
					t.Error("conditional header lost")
				}
				w.Header().Set("ETag", `"v2"`)
				w.WriteHeader(200)
			}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
			closeAIAdminTransports(t, g)
			backend, _ := browserRPCFixture(t, g, store)
			putBrowserSession(g, backend, "admin", "admin").AccessToken = "admin-token"
			store.Put("admin", backend.rows["admin"])
			g.AdminCSRF = aiAdminCSRF{}
			good := http.Header{"Cookie": {"auriga_admin_session=admin; auriga_csrf=csrf"}, "Origin": {g.Cfg.Access.AdminURL()}, "X-Auriga-CSRF": {"csrf"}, "If-Match": {`"v1"`}, "Idempotency-Key": {"resource-create"}, "Authorization": {"Bearer forged"}, "Auriga-Identity": {"forged"}}
			for _, op := range []struct{ method, path string }{{"GET", "/api/resource/v1/packages?limit=50"}, {"POST", "/api/resource/v1/packages"}, {"PATCH", "/api/resource/v1/packages/example"}} {
				status, headers, body := aiAdminRequest(t, g, addresses, "admin", op.method, op.path, good)
				if status != 200 || headers.Get("ETag") != `"v2"` {
					t.Fatalf("%d %s", status, body)
				}
			}
			forged := good.Clone()
			forged.Set("Auriga-Forwarded-Catalog-Cloud", "01900000-0000-7000-8000-000000000002")
			requireEntryProblem(t, addresses["admin"], "GET", "/api/resource/v1/catalog/member/installations", g.Cfg.AdminHost, forged, 403, "common.forbidden")
			bad := good.Clone()
			bad.Set("X-Auriga-CSRF", "wrong")
			requireEntryProblem(t, addresses["admin"], "POST", "/api/resource/v1/packages", g.Cfg.AdminHost, bad, 403, "common.forbidden")
			requireEntryProblem(t, addresses["portal"], "PATCH", "/api/resource/v1/admin/packages/example", g.Cfg.PortalHost, nil, 403, "common.forbidden")
			requireEntryProblem(t, addresses["admin"], "GET", "/api/resource/v1/packages", g.Cfg.AdminHost, nil, 401, "common.unauthenticated")
			store.Revoke(backend.rows["admin"].SessionID)
			requireEntryProblem(t, addresses["admin"], "GET", "/api/resource/v1/packages", g.Cfg.AdminHost, good, 401, "common.unauthenticated")
			if calls.Load() != 3 {
				t.Fatal("rejected request reached resource")
			}
		})
	}
}

func TestResourceReviewRevisionRoundTrip(t *testing.T) {
	for _, prefix := range []string{"/api/resource/v1/admin/reviews/", "/api/resource/v1/admin/catalog/reviews/"} {
		t.Run(prefix, func(t *testing.T) {
			testResourceReviewRoute(t, prefix+"11111111-1111-4111-8111-111111111111")
		})
	}
}

func testResourceReviewRoute(t *testing.T, path string) {
	t.Helper()
	const revision = `"7"`
	g, addresses, store := accessFixtureConfigured(t, true, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Cache-Control", "private")
		w.Header().Add("Cache-Control", "no-store")
		if r.Method == http.MethodGet && r.URL.Path == path {
			w.Header().Set("ETag", revision)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"revision":7,"description":"`+strings.Repeat("a", 2048)+`"}`)
			return
		}
		if r.Method != http.MethodPost || r.URL.Path != path+"/decisions" {
			t.Error("unexpected review endpoint")
		}
		if r.Header.Get("If-Match") != revision {
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		w.Header().Set("ETag", `"8"`)
		w.WriteHeader(http.StatusOK)
	}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
	closeAIAdminTransports(t, g)
	backend, _ := browserRPCFixture(t, g, store)
	putBrowserSession(g, backend, "admin", "admin").AccessToken = "admin-token"
	store.Put("admin", backend.rows["admin"])
	g.AdminCSRF = aiAdminCSRF{}
	headers := http.Header{"Cookie": {"auriga_admin_session=admin; auriga_csrf=csrf"}, "Origin": {g.Cfg.Access.AdminURL()}, "X-Auriga-CSRF": {"csrf"}, "Accept-Encoding": {"zstd, gzip"}}
	status, got, body := aiAdminRequest(t, g, addresses, "admin", "GET", path, headers)
	if status != 200 || len(body) < 2048 || got.Get("ETag") != revision || got.Get("Cache-Control") != "private, no-store, no-transform" {
		t.Fatalf("review read: status=%d etag=%q cache=%q size=%d", status, got.Get("ETag"), got.Values("Cache-Control"), len(body))
	}
	for _, tc := range []struct {
		tag  string
		want int
	}{{got.Get("ETag"), 200}, {`"6"`, 412}, {`"7-zstd"`, 412}} {
		headers.Set("If-Match", tc.tag)
		status, got, _ := aiAdminRequest(t, g, addresses, "admin", "POST", path+"/decisions", headers)
		cache, tag := "private, no-store", ""
		if tc.want == 200 {
			cache, tag = "private, no-store, no-transform", `"8"`
		}
		if status != tc.want || got.Get("ETag") != tag || strings.Join(got.Values("Cache-Control"), ", ") != cache {
			t.Errorf("If-Match %s: status=%d cache=%q", tc.tag, status, got.Values("Cache-Control"))
		}
	}
}

func TestResourceTransformPolicy(t *testing.T) {
	if strongResourceTag([]string{`"1"`, `"2"`}) {
		t.Error("multiple tags")
	}
	for _, tc := range []struct{ tag, before, after string }{
		{`"1"`, "", "no-transform"},
		{`"1"`, "no-store, No-Transform", "no-store, No-Transform"},
		{`W/"1"`, "private", "private"},
		{`"1`, "no-store", "no-store"},
		{`"1", "2"`, "no-store", "no-store"},
		{`"1"`, `private="X, no-transform, Y", no-store`, `private="X, no-transform, Y", no-store, no-transform`},
		{`"1"`, `ext="X\", no-transform, Y", no-transform`, `ext="X\", no-transform, Y", no-transform`},
		{"", "no-store", "no-store"},
	} {
		h := make(http.Header)
		h.Set("ETag", tc.tag)
		if tc.before != "" {
			h.Set("Cache-Control", tc.before)
		}
		err := preserveResourceRevision(&http.Response{Header: h})
		if err != nil || h.Get("ETag") != tc.tag || h.Get("Cache-Control") != tc.after {
			t.Errorf("policy for %q, %q: %q, %v", tc.tag, tc.before, h, err)
		}
	}
}

func TestResourceUnconfigured(t *testing.T) {
	g, addresses, _ := accessFixture(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("unexpected platform request") }))
	requireEntryProblem(t, addresses["admin"], "GET", "/api/resource/v1/packages", g.Cfg.AdminHost, nil, 503, "common.unavailable")
}

func TestResourceMemberDeviceBearerThroughPortal(t *testing.T) {
	for _, domain := range []bool{false, true} {
		g, addresses, _ := accessFixtureConfigured(t, domain, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer device-member-token" || r.Header.Get("Cookie") != "" || r.URL.RawQuery != "" {
				t.Error("member identity or ticket URL boundary regressed")
			}
			w.WriteHeader(http.StatusCreated)
		}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
		closeAIAdminTransports(t, g)
		for _, path := range []string{"/api/resource/v1/member/download-tickets", "/api/resource/v1/member/downloads", "/api/resource/v1/member/installations", "/api/resource/v1/member/installation-reports"} {
			status, _, body := aiAdminRequest(t, g, addresses, "portal", "POST", path, http.Header{"Authorization": {"Bearer device-member-token"}})
			if status != http.StatusCreated {
				t.Fatalf("member route rejected: %d %s", status, body)
			}
		}
	}
}

func TestResourceDeviceConfiguration(t *testing.T) {
	g, _, _ := accessFixture(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for _, key := range []string{"resource", "ai-device"} {
		for _, raw := range []string{"http://example.com", "http://localhost:8080", "https://user@example.com", "https://example.com/path", "https://example.com?", "https://example.com#", "https://example.com:0", "https://example.com:65536"} {
			cfg := g.Cfg
			cfg.Upstreams = map[string]string{"iam": g.Cfg.Upstreams["iam"], "org": g.Cfg.Upstreams["org"], "workspace": g.Cfg.Upstreams["workspace"], key: raw}
			if _, err := NewGateway(cfg, g.Sessions, g.Signer, nil); err == nil {
				t.Errorf("accepted %s origin %s", key, raw)
			}
		}
	}
	t.Setenv("AURIGA_EDGE_UPSTREAM_RESOURCE", "http://127.0.0.1:12345")
	t.Setenv("AURIGA_EDGE_UPSTREAM_AI_DEVICE", "http://127.0.0.1:12346")
	cfg := defaultConfig()
	applyEnv(&cfg)
	if cfg.Upstreams["resource"] != "http://127.0.0.1:12345" || cfg.Upstreams["ai-device"] != "http://127.0.0.1:12346" {
		t.Fatal("missing environment wiring")
	}
	if _, err := cfg.parseResourceUpstream(); err == nil {
		t.Fatal("resource accepted missing Access")
	}
	if _, err := cfg.parseDeviceUpstream(); err == nil {
		t.Fatal("device accepted missing Access")
	}
}

func TestResourceUploadBodyLimitIsSpecificToArchiveRoute(t *testing.T) {
	var size int64
	g, addresses, store := accessFixtureConfigured(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		size = n
		if err != nil {
			w.WriteHeader(http.StatusRequestEntityTooLarge)
			return
		}
		w.WriteHeader(http.StatusCreated)
	}), func(c *Config, _ map[string]any) { c.Upstreams["resource"] = c.Upstreams["iam"] })
	closeAIAdminTransports(t, g)
	backend, _ := browserRPCFixture(t, g, store)
	putBrowserSession(g, backend, "admin", "admin").AccessToken = "admin-token"
	store.Put("admin", backend.rows["admin"])
	g.AdminCSRF = aiAdminCSRF{}
	client := &http.Client{Transport: &http.Transport{Proxy: nil}}
	defer client.CloseIdleConnections()
	for _, tc := range []struct {
		path   string
		length int
		ok     bool
	}{
		{"/api/resource/v1/packages/01900000-0000-7000-8000-000000000001/versions", 2 << 20, true},
		{"/api/resource/v1/packages/01900000-0000-7000-8000-000000000001/versions", (512 << 20) + 131072 + 1, false},
		{"/api/resource/v1/catalog/packages/01900000-0000-7000-8000-000000000001/versions", 2 << 20, true},
		{"/api/resource/v1/catalog/packages/01900000-0000-7000-8000-000000000001/versions", (512 << 20) + (256 << 10) + 131072 + 1, false},
		{"/api/resource/v1/catalog/packages/invalid/versions", 2 << 20, false},
		{"/api/resource/v1/catalog/packages/01900000-0000-7000-8000-000000000001/versions/01900000-0000-7000-8000-000000000001/submissions", 2 << 20, false},
		{"/api/resource/v1/packages", 2 << 20, false},
	} {
		req, err := http.NewRequest("POST", "http://"+addresses["admin"]+tc.path, bytes.NewReader(make([]byte, tc.length)))
		if err != nil {
			t.Fatal(err)
		}
		req.Host = g.Cfg.AdminHost
		req.Header.Set("Cookie", "auriga_admin_session=admin; auriga_csrf=csrf")
		req.Header.Set("Origin", g.Cfg.Access.AdminURL())
		req.Header.Set("X-Auriga-CSRF", "csrf")
		req.Header.Set("Content-Type", "multipart/form-data; boundary=test")
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, response.Body)
		_ = response.Body.Close()
		if tc.ok && (response.StatusCode != 201 || size != int64(tc.length)) {
			t.Fatalf("upload rejected: status=%d bytes=%d", response.StatusCode, size)
		}
		if !tc.ok && response.StatusCode == 201 {
			t.Fatal("body limit bypassed")
		}
	}
}
