package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCloudEntryUsesTrustedConfiguration(t *testing.T) {
	root := t.TempDir()
	page := `<html><head><meta name="auriga-cloud-agents" content="0"><meta name="auriga-cloud-portal-origin" content="https://untrusted.invalid"><meta name="auriga-instance-parent-domain" content="untrusted.invalid"></head><body>portal</body></html>`
	for _, filename := range []string{"index.html", "instance-login.html"} {
		if err := os.WriteFile(filepath.Join(root, filename), []byte(page), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "asset.js"), []byte("const shared = false;"), 0600); err != nil {
		t.Fatal(err)
	}
	handler := newAccessSPAFileServer(root, "domain").(*spaFileServer)
	handler.cloudPortal = &cloudEntryMetadata{parentDomain: "instances.example.test", portalOrigin: "https://portal.example.test"}
	for _, path := range []string{"/", "/instance-login.html", "/index.html", "/?auriga-instance-parent-domain=attacker.invalid"} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest("GET", "https://portal.example.test"+path, nil))
		body := response.Body.String()
		if response.Code != 200 || strings.Count(body, `name="auriga-cloud-agents"`) != 1 ||
			!strings.Contains(body, `name="auriga-cloud-agents" content="1"`) ||
			!strings.Contains(body, `name="auriga-cloud-portal-origin" content="https://portal.example.test"`) ||
			!strings.Contains(body, `name="auriga-instance-parent-domain" content="instances.example.test"`) ||
			strings.Contains(body, "attacker.invalid") || strings.Contains(body, "untrusted.invalid") || response.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("runtime metadata missing or caller-controlled: %d %s", response.Code, body)
		}
	}
	asset := httptest.NewRecorder()
	handler.ServeHTTP(asset, httptest.NewRequest("GET", "https://portal.example.test/asset.js", nil))
	if asset.Body.String() != "const shared = false;" {
		t.Fatal("runtime metadata rewrote a static asset")
	}
	for _, source := range []string{
		`<meta name="auriga-cloud-agents"><meta name="auriga-cloud-agents">`,
		`<meta name="auriga-cloud-portal-origin"><meta name="auriga-cloud-portal-origin">`,
		`<meta name="auriga-instance-parent-domain"><meta name="auriga-instance-parent-domain">`,
	} {
		if _, err := injectCloudEntry([]byte(source), handler.cloudPortal); err == nil {
			t.Fatal("ambiguous metadata was silently enabled")
		}
	}
}

func TestCloudEntryInNativeAndSSOShells(t *testing.T) {
	root := t.TempDir()
	for _, filename := range []string{"index.html", "instance-login.html"} {
		if err := os.WriteFile(filepath.Join(root, filename), []byte("<html><head></head><body>sign in</body></html>"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	g, _, _ := accessFixture(t, false, nil)
	g.Cfg.Static.PortalRoot = root
	for _, enabled := range []bool{false, true} {
		g.Cloud = nil
		if enabled {
			g.Cloud = &cloudGateway{}
		}
		for _, path := range []string{"/login", "/instance-login.html"} {
			page, err := g.uacPageHTML(httptest.NewRequest("GET", "http://portal.example.test"+path, nil))
			if err != nil || strings.Contains(string(page), `name="auriga-cloud-agents"`) != enabled || strings.Contains(string(page), "auriga-shared-placement-enabled") {
				t.Fatalf("cloud=%v path=%s err=%v", enabled, path, err)
			}
		}
	}
}

func TestCloudAdminPageRejectsEmbedding(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{false: "ip", true: "domain"}[domain], func(t *testing.T) {
			g, addrs, sessions := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			setupCloud(g, sessions, t.TempDir())
			ad := g.adminStatic.(*spaFileServer)
			ad.cloudPortal = g.cloudEntry()
			e := cloudTestEntry{t, g, addrs, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, domain}
			defer e.client.CloseIdleConnections()
			for _, dest := range []string{"document", "iframe"} {
				for _, path := range []string{"/", "/index.html", "/runtime/agents?sharing=enable&instanceId=" + testCloudID} {
					body, h := e.visit("admin", http.MethodGet, path, "", "", http.Header{"Sec-Fetch-Dest": {dest}, "Sec-Fetch-Site": {"same-site"}}, http.StatusOK)
					if h.Get("X-Frame-Options") != "DENY" || h.Get("Content-Security-Policy") != "frame-ancestors 'none'" || !strings.Contains(body, `name="auriga-cloud-agents"`) || strings.Contains(body, "auriga-shared-placement-enabled") {
						t.Fatalf("unsafe or incomplete management document: %s %s", path, dest)
					}
				}
			}
		})
	}
}
