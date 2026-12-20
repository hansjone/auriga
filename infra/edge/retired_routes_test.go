package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestWorkspaceOperationAllowlist(t *testing.T) {
	const base = "/api/workspace/v1/admin/ops/"
	for _, tc := range []struct {
		path                   string
		get, post, put, remove bool
	}{
		{"inventory", true, false, false, false},
		{"inventory/", false, false, false, false},
		{"upgrades", false, false, false, false},
		{"backups", true, true, false, false},
		{"backups/plan", false, false, true, false},
		{"backups/" + testCloudID, false, false, false, true},
		{"backups/" + testCloudID + "/tickets", false, true, false, false},
		{"backups/" + testCloudID + "/download", false, true, false, false},
		{"backups/" + testCloudID + "/restore", false, false, false, false},
		{"backups/------------------------------------/download", false, false, false, false},
		{"backups/------------------------------------", false, false, false, false},
		{"backups/" + testCloudID + "/", false, false, false, false},
	} {
		for method, want := range map[string]bool{"GET": tc.get, "POST": tc.post, "PUT": tc.put, "DELETE": tc.remove, "PATCH": false, "HEAD": false, "OPTIONS": false} {
			if workspaceOperation(httptest.NewRequest(method, base+tc.path, nil)) != want {
				t.Errorf("unexpected platform routing for %s %s", method, tc.path)
			}
		}
	}
}

func TestWorkspaceOperationsThroughEdge(t *testing.T) {
	const prefix = "/api/workspace/v1/admin/ops/"
	const key = "ops-check-00000001"
	const plan = `{"enabled":false,"intervalHours":24,"revision":0}`
	const inventory = `{"inventory":{"reportedAt":"2026-12-20T00:00:00Z","items":[]}}`
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{true: "domain", false: "ip"}[domain], func(t *testing.T) {
			var calls atomic.Int32
			g, addresses, sessions := accessFixture(t, domain, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") == "" || r.Method != "GET" && r.Header.Get("Idempotency-Key") != key {
					t.Error("missing authentication or idempotency key")
				}
				switch {
				case r.Method == "GET" && r.URL.Path == prefix+"inventory":
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, inventory)
				case r.Method == "PUT" && r.URL.Path == prefix+"backups/plan":
					body, err := io.ReadAll(r.Body)
					if err != nil || string(body) != plan || r.Header.Get("Content-Type") != "application/json" {
						t.Error("invalid backup plan body or content type")
					}
					w.WriteHeader(http.StatusOK)
				case r.Method == "DELETE" && r.URL.Path == prefix+"backups/"+testCloudID:
					w.WriteHeader(http.StatusAccepted)
				default:
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
				calls.Add(1)
			}))
			closeAIAdminTransports(t, g)
			setupCloud(g, sessions, t.TempDir())
			e := cloudTestEntry{t, g, addresses, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			e.visit("", "GET", e.endpoint("admin")+prefix+"inventory", "", "", nil, 401)
			e.visit("portal", "GET", prefix+"inventory", "", "default", nil, 403)
			raw, _ := e.visit("admin", "GET", prefix+"inventory", "", "", nil, 200)
			if raw != inventory || calls.Load() != 1 {
				t.Fatal("inventory response or audience mismatch")
			}
			for _, op := range []struct {
				method, path, body string
				status             int
			}{
				{"PUT", prefix + "backups/plan", plan, http.StatusOK},
				{"DELETE", prefix + "backups/" + testCloudID, "", http.StatusAccepted},
			} {
				h := http.Header{"Idempotency-Key": {key}}
				e.visit("portal", op.method, op.path, op.body, "default", h, 403)
				e.visit("admin", op.method, op.path, op.body, "default", http.Header{"X-Auriga-CSRF": {"bad"}}, 403)
				e.visit("admin", op.method, op.path, op.body, "default", h, op.status)
			}
			if calls.Load() != 3 {
				t.Fatalf("unexpected requests to platform: %d", calls.Load())
			}
		})
	}
}

func TestRetiredWorkspaceRoutes(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{true: "domain", false: "ip"}[domain], func(t *testing.T) {
			var forwarded atomic.Int32
			g, addrs, sessions := accessFixture(t, domain, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				forwarded.Add(1)
				w.WriteHeader(204)
			}))
			closeAIAdminTransports(t, g)
			setupCloud(g, sessions, t.TempDir())
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			for _, tc := range []struct{ role, method, path string }{
				{"portal", "GET", "me/placement"},
				{"portal", "POST", "me/placement/open"},
				{"portal", "POST", "me/instance/open"},
				{"portal", "GET", "instance/self"},
				{"portal", "POST", "instance/heartbeat"},
				{"admin", "POST", "admin/headquarters/open"},
				{"admin", "GET", "admin/placement-migration-candidates"},
				{"admin", "POST", "admin/placement-rebuild-plans"},
				{"admin", "POST", "admin/members/" + testCloudAccount + "/placement-switches"},
				{"admin", "PUT", "admin/members/" + testCloudAccount + "/dedicated-entitlement"},
				{"admin", "GET", "admin/instances"},
				{"admin", "GET", "admin/ops/unknown"},
				{"admin", "GET", "admin/ops/upgrades"},
				{"admin", "POST", "admin/ops/upgrades"},
				{"admin", "POST", "admin/ops/inventory"},
				{"admin", "GET", "admin/ops/inventory/details"},
				{"admin", "DELETE", "admin/ops/backups/invalid"},
			} {
				_, h := e.visit(tc.role, tc.method, "/api/workspace/v1/"+tc.path, "", "default", nil, 404)
				if h.Get("Location") != "" || h.Get("Set-Cookie") != "" {
					t.Fatalf("retired endpoint %s issued a redirect or cookie", tc.path)
				}
			}
			if forwarded.Load() != 0 {
				t.Fatal("retired endpoint reached the platform")
			}
			e.list("portal", 0)
			e.list("admin", 0)
			e.visit("portal", "GET", "/open/"+testCloudID, "", "", nil, 404)
			base := "/i/" + testCloudID
			if domain {
				o := g.Cfg.Access.PortalOrigin()
				o.Host = testCloudID + "." + g.Cfg.Access.InstanceParentDomain()
				base = o.Scheme + "://" + originAuthority(o)
			}
			for _, path := range []string{"/", "/_auriga/ticket?t=retired", "/_auriga/placement-ticket", "/auriga/shared/browser/rpc"} {
				_, h := e.visit("portal", "GET", base+path, "", "", nil, 404)
				if h.Get("Set-Cookie") != "" || h.Get("Location") != "" || forwarded.Load() != 0 {
					t.Fatal("legacy instance reached upstream or opened an entry")
				}
			}
		})
	}
}
