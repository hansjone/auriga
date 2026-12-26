package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

const (
	cloudTestPublicPortal = "https://team.example.com:8443"
	cloudTestPublicAdmin  = "https://admin.team.example.com:8443"
)

func cloudPublicFixture(t *testing.T) cloudTestEntry {
	t.Helper()
	g, addrs, sessions := accessFixtureConfigured(t, false, http.NotFoundHandler(), func(cfg *Config, _ map[string]any) {
		cfg.LinkOrigins = []string{cloudTestPublicAdmin, cloudTestPublicPortal, "https://other.example.org", "https://admin.other.example.org", "https://unpaired.example.com"}
		cfg.LinkTrustedProxies = []string{"127.0.0.1/32"}
	})
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	mock := setupCloud(g, sessions, root)
	mock.sharing = true
	writeCloudFixture(t, root, testCloudID, g.Cfg.Access.TenantID(), strings.Repeat("d", 64))
	cl := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	t.Cleanup(cl.CloseIdleConnections)
	return cloudTestEntry{t, g, addrs, cl, false}
}

func cloudForward(t *testing.T, address string) http.Header {
	t.Helper()
	u, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	return http.Header{"X-Forwarded-Host": {u.Host}, "X-Forwarded-Proto": {u.Scheme}}
}

func TestCloudPublicPathLifecycle(t *testing.T) {
	e := cloudPublicFixture(t)
	for _, role := range []string{"admin", "portal"} {
		t.Run(role, func(t *testing.T) {
			e := e
			e.t = t
			card := e.list("admin", 1)[0]
			from, base := cloudTestPublicAdmin, cloudAdminAPI
			if role == "portal" {
				e.visit("admin", "POST", cloudAdminAPI+"/"+testCloudID+"/access", `{"accessVersion":"`+card.AccessVersion+`","memberId":"`+testCloudAccount+`"}`, "default", cloudForward(t, cloudTestPublicAdmin), 200)
				card = e.list("portal", 1)[0]
				from, base = cloudTestPublicPortal, cloudMemberAPI
			}
			path := base + "/" + testCloudID + "/open"
			data := `{"accessVersion":"` + card.AccessVersion + `"}`
			body, _ := e.visit(role, "POST", path, data, "default", cloudForward(t, from), 200)
			var result struct{ Ticket, ExchangeURL string }
			if json.Unmarshal([]byte(body), &result) != nil || result.Ticket == "" || !strings.HasPrefix(result.ExchangeURL, cloudTestPublicPortal+"/i/") || !strings.HasSuffix(result.ExchangeURL, cloudExchange) {
				t.Fatal("open did not use the configured external portal")
			}
			exchange := strings.TrimPrefix(result.ExchangeURL, cloudTestPublicPortal)
			dest := cloudForward(t, cloudTestPublicPortal)
			if role == "admin" {
				opts := dest.Clone()
				opts.Set("Access-Control-Request-Method", "POST")
				opts.Set("Access-Control-Request-Headers", "content-type")
				_, h := e.visit("", "OPTIONS", exchange, "", from, opts, 204)
				if h.Get("Access-Control-Allow-Origin") != from || h.Get("Access-Control-Allow-Credentials") != "true" {
					t.Fatal("missing exact preflight origin")
				}
			}
			payload := `{"ticket":"` + result.Ticket + `"}`
			_, h := e.visit("", "POST", exchange, payload, from, dest, 204)
			if h.Get("Access-Control-Allow-Origin") != from {
				t.Fatal("wrong exchange origin")
			}
			e.visit("", "POST", exchange, payload, from, dest, 403)
			cookie, _, ok := strings.Cut(h.Get("Set-Cookie"), ";")
			if !ok || !strings.Contains(h.Get("Set-Cookie"), "HttpOnly") || !strings.Contains(h.Get("Set-Cookie"), "; Secure") || !strings.HasPrefix(cookie, "__Secure-") {
				t.Fatal("missing session binding")
			}
			dest.Set("Cookie", cookie)
			mount := strings.TrimSuffix(exchange, cloudExchange)
			if role == "admin" {
				body, _ = e.visit("", "GET", mount+cloudSharing, "", "", dest, 200)
				var view struct{ AdminOrigin string }
				if json.Unmarshal([]byte(body), &view) != nil || view.AdminOrigin != cloudTestPublicAdmin {
					t.Fatal("maintenance must return to the selected admin site")
				}
			}
			dest.Set("Accept", "text/html")
			dest.Set("Sec-Fetch-Mode", "navigate")
			_, h = e.visit("", "GET", mount+"/_auriga/return", "", "", dest, 303)
			if !strings.HasPrefix(h.Get("Location"), from+"/") {
				t.Fatal("wrong return origin")
			}
		})
	}
}

func TestCloudPublicPathPerRequest(t *testing.T) {
	e := cloudPublicFixture(t)
	server := e.g.adminStatic.(*spaFileServer)
	server.cloudPortal = e.g.cloudEntry()
	internal := e.endpoint("portal")
	repeated := cloudForward(t, cloudTestPublicAdmin)
	repeated.Add("X-Forwarded-Host", "admin.other.example.org")
	for _, tc := range []struct {
		hdr  http.Header
		want string
	}{
		{cloudForward(t, cloudTestPublicAdmin), cloudTestPublicPortal},
		{cloudForward(t, "https://admin.other.example.org"), "https://other.example.org"},
		{nil, internal}, {repeated, internal},
		{cloudForward(t, cloudTestPublicPortal), internal},
		{cloudForward(t, "https://admin.team.example.com"), internal},
		{cloudForward(t, "http://admin.team.example.com:8443"), internal},
		{cloudForward(t, cloudTestPublicAdmin), cloudTestPublicPortal},
	} {
		body, h := e.visit("admin", "GET", "/runtime/agents", "", "", tc.hdr, 200)
		if !strings.Contains(body, `name="auriga-cloud-portal-origin" content="`+tc.want+`"`) || strings.Count(body, `name="auriga-cloud-portal-origin"`) != 1 || h.Get("Cache-Control") != "no-store" {
			t.Fatalf("missing request-scoped metadata for %s", tc.want)
		}
	}
	if server.cloudPortal.portalOrigin != internal {
		t.Fatal("shared SPA metadata was mutated")
	}
	for _, tc := range []struct {
		role, src string
		want      bool
	}{
		{"admin", cloudTestPublicAdmin, true}, {"portal", cloudTestPublicPortal, true},
		{"admin", cloudTestPublicPortal, false}, {"portal", cloudTestPublicAdmin, false},
		{"portal", "https://unpaired.example.com", false}, {"portal", "https://team.example.com", false},
		{"portal", "http://team.example.com:8443", false}, {"other", cloudTestPublicAdmin, false},
	} {
		if (e.g.Cfg.cloudSite(tc.role, tc.src).portal != "") != tc.want {
			t.Fatalf("unexpected pair for %s %s", tc.role, tc.src)
		}
	}
}

func TestCloudPublicPathMaintenance(t *testing.T) {
	e := cloudPublicFixture(t)
	card := e.list("admin", 1)[0]
	base := cloudAdminAPI + "/" + testCloudID + "/"
	admin := cloudForward(t, cloudTestPublicAdmin)
	portal := cloudForward(t, cloudTestPublicPortal)
	body, _ := e.visit("admin", "POST", base+"open", `{"accessVersion":"`+card.AccessVersion+`"}`, "default", admin, 200)
	var res struct{ Ticket, ExchangeURL string }
	if json.Unmarshal([]byte(body), &res) != nil || res.Ticket == "" {
		t.Fatal("missing open response")
	}
	path := strings.TrimPrefix(res.ExchangeURL, cloudTestPublicPortal)
	data := `{"ticket":"` + res.Ticket + `"}`
	_, h := e.visit("", "POST", path, data, cloudTestPublicAdmin, portal, 204)
	cookie, _, _ := strings.Cut(h.Get("Set-Cookie"), ";")
	noMatch := cloudForward(t, "https://other.example.org")
	noMatch.Set("Cookie", cookie)
	sharing := strings.TrimSuffix(path, cloudExchange) + cloudSharing
	e.visit("", "GET", sharing, "", "", noMatch, 401)
	e.visit("", "GET", sharing, "", "", http.Header{"Cookie": {cookie}}, 401)
	portal.Set("Cookie", cookie)
	e.visit("", "GET", sharing, "", "", portal, 200)
	enable := `{"accessVersion":"` + card.AccessVersion + `","action":"enable"}`
	e.visit("admin", "POST", base+"sharing", enable, "default", cloudForward(t, "https://admin.other.example.org"), 403)
	e.visit("admin", "POST", base+"sharing", enable, "default", nil, 403)
	e.visit("admin", "POST", base+"sharing", enable, "default", admin, 200)
}

func TestCloudPublicPathDirectAccessUsesInstalledSite(t *testing.T) {
	e := cloudPublicFixture(t)
	// A direct IP navigation still has its original entry and strict checks.
	card := e.list("admin", 1)[0]
	endpoint, _ := e.ticket("admin", card)
	if !strings.HasPrefix(endpoint, e.endpoint("portal")+"/i/") {
		t.Fatal("direct entry changed")
	}
	e.visit("admin", "POST", cloudAdminAPI+"/"+testCloudID+"/open", `{"accessVersion":"`+card.AccessVersion+`"}`, cloudTestPublicAdmin, cloudForward(t, cloudTestPublicAdmin), 403)
	e.exchange("admin", card)
}

// The NAS TLS bridge translates a single exact same-origin header to the
// installed site. It leaves other origins unchanged. No cross-origin request
// or preflight can use this same-origin representation.
func TestCloudPublicPathPortalBridge(t *testing.T) {
	e := cloudPublicFixture(t)
	card := e.list("admin", 1)[0]
	admin := cloudForward(t, cloudTestPublicAdmin)
	portal := cloudForward(t, cloudTestPublicPortal)
	e.visit("admin", "POST", cloudAdminAPI+"/"+testCloudID+"/access", `{"accessVersion":"`+card.AccessVersion+`","memberId":"`+testCloudAccount+`"}`, "default", admin, 200)
	card = e.list("portal", 1)[0]
	body, _ := e.visit("portal", "POST", cloudMemberAPI+"/"+testCloudID+"/open", `{"accessVersion":"`+card.AccessVersion+`"}`, "default", portal, 200)
	var result struct{ Ticket, ExchangeURL string }
	if json.Unmarshal([]byte(body), &result) != nil || result.Ticket == "" {
		t.Fatal("missing open response")
	}
	path := strings.TrimPrefix(result.ExchangeURL, cloudTestPublicPortal)
	payload := `{"ticket":"` + result.Ticket + `"}`
	installed := e.endpoint("portal")
	e.visit("", "POST", path, payload, installed, portal, 403)
	portal.Set("Sec-Fetch-Site", "same-site")
	e.visit("", "POST", path, payload, installed, portal, 403)
	portal.Add("Sec-Fetch-Site", "same-origin")
	e.visit("", "POST", path, payload, installed, portal, 403)
	portal.Set("Sec-Fetch-Site", "same-origin")
	e.visit("", "POST", path, payload, e.endpoint("admin"), portal, 403)
	e.visit("", "POST", path, payload, "https://other.example.org", portal, 403)
	opts := portal.Clone()
	opts.Set("Access-Control-Request-Method", "POST")
	opts.Set("Access-Control-Request-Headers", "content-type")
	e.visit("", "OPTIONS", path, "", installed, opts, 403)
	_, h := e.visit("", "POST", path, payload, installed, portal, 204)
	if h.Get("Access-Control-Allow-Origin") != "" || h.Get("Set-Cookie") == "" {
		t.Fatal("the translated POST is same-origin only")
	}
}
