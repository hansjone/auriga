package main

import (
	"net/http"
	"strings"
	"testing"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

func TestCloudSettingsAndCSRFHeaderForwarding(t *testing.T) {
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

	const csrfToken = "AbCdEf0123456789_-token"
	for _, tc := range []struct {
		name         string
		audience     string
		method       string
		path         string
		mutate       func(http.Header)
		wantSettings bool
		wantCSRF     string
	}{
		{
			name:         "admin-settings-save",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/settings/save",
			wantSettings: true,
		},
		{
			name:         "admin-settings-diagnostics-export",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/settings/diagnostics/export",
			wantSettings: true,
		},
		{
			name:         "portal-settings-skills",
			audience:     "portal",
			method:       http.MethodPost,
			path:         "auriga/settings/skills",
			wantSettings: true,
		},
		{
			name:         "settings-get-never-forwards",
			audience:     "admin",
			method:       http.MethodGet,
			path:         "auriga/settings/state",
			wantSettings: false,
		},
		{
			name:         "settings-outside-path-stripped",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/other",
			wantSettings: false,
		},
		{
			name:         "settings-double-header-rejected",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/settings/save",
			mutate:       func(h http.Header) { h.Add(settingsWriteHeader, "1") },
			wantSettings: false,
		},
		{
			name:         "settings-connection-hop-rejected",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/settings/save",
			mutate:       func(h http.Header) { h.Set("Connection", settingsWriteHeader) },
			wantSettings: false,
		},
		{
			name:         "settings-connection-site-rejected",
			audience:     "admin",
			method:       http.MethodPost,
			path:         "auriga/settings/save",
			mutate:       func(h http.Header) { h.Set("Connection", "Sec-Fetch-Site") },
			wantSettings: false,
		},
		{
			name:     "admin-shell-command-csrf",
			audience: "admin",
			method:   http.MethodPost,
			path:     "auriga/shell/command",
			wantCSRF: csrfToken,
		},
		{
			name:     "portal-uac-logout-csrf",
			audience: "portal",
			method:   http.MethodPost,
			path:     "auriga/uac/logout",
			wantCSRF: csrfToken,
		},
		{
			name:     "portal-resources-csrf",
			audience: "portal",
			method:   http.MethodPost,
			path:     "auriga/resources/member/action",
			wantCSRF: csrfToken,
		},
		{
			name:     "csrf-outside-path-stripped",
			audience: "admin",
			method:   http.MethodPost,
			path:     "auriga/other",
			wantCSRF: "",
		},
		{
			name:     "csrf-invalid-chars-stripped",
			audience: "admin",
			method:   http.MethodPost,
			path:     "auriga/shell/command",
			mutate:   func(h http.Header) { h.Set(pluginCSRFHeader, "bad token!") },
			wantCSRF: "",
		},
		{
			name:     "csrf-connection-hop-stripped",
			audience: "admin",
			method:   http.MethodPost,
			path:     "auriga/shell/command",
			mutate:   func(h http.Header) { h.Set("Connection", pluginCSRFHeader) },
			wantCSRF: "",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dest, cookie := p+tc.path, pc
			if tc.audience == "admin" {
				dest, cookie = m+tc.path, mc
			}
			h := cookie.Clone()
			h.Set(settingsWriteHeader, "1")
			h.Set(pluginCSRFHeader, csrfToken)
			h.Set("X-Auriga-Other", "untrusted")
			if tc.mutate != nil {
				tc.mutate(h)
			}
			body := "{}"
			if tc.method == http.MethodGet {
				body = ""
			}
			e.visit("", tc.method, dest, body, e.endpoint("portal"), h, 200)
			got := (<-c.observed).Header
			if (got.Get(settingsWriteHeader) == "1") != tc.wantSettings {
				t.Fatalf("settings header got %q want=%v", got.Get(settingsWriteHeader), tc.wantSettings)
			}
			if got.Get(pluginCSRFHeader) != tc.wantCSRF {
				t.Fatalf("csrf header got %q want %q", got.Get(pluginCSRFHeader), tc.wantCSRF)
			}
			if got.Get("X-Auriga-Other") != "" {
				t.Fatalf("unexpected untrusted header forwarded: %q", got.Get("X-Auriga-Other"))
			}
		})
	}
}
