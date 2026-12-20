package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"strings"
	"testing"
	"time"
)

const pathInstanceB = "019a0000-0000-7000-8000-000000000002"

type ipBrowser struct {
	client   *http.Client
	root, id string
}

func newIPBrowser(t *testing.T, upstream http.Handler) *ipBrowser {
	t.Helper()
	g, addrs, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	s := putPortalSession(sessions, "portal", "csrf", "jwt")
	s.TenantID = g.Cfg.Access.TenantID()
	sessions.Put("portal", s)
	binding := bindStreamCloud(t, g, s, HashCookie("portal"), upstream)
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	root, err := url.Parse(binding.Target.Origin)
	if err != nil {
		t.Fatal(err)
	}
	jar.SetCookies(root, []*http.Cookie{{Name: instanceCookieName(false, binding.Target.Mount), Value: binding.CookieRaw, Path: binding.Target.Mount}})
	tr := &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addrs["portal"])
	}}
	client := &http.Client{Jar: jar, Transport: tr, Timeout: 5 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	t.Cleanup(client.CloseIdleConnections)
	return &ipBrowser{client, root.String(), binding.InstanceID}
}

func (b *ipBrowser) get(t *testing.T, p string) *http.Response {
	t.Helper()
	resp, err := b.client.Get(b.root + p)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func readIPResponse(t *testing.T, resp *http.Response, want int, code string) string {
	t.Helper()
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != want || code != "" && !strings.Contains(string(body), `"code":"`+code+`"`) {
		t.Fatalf("status=%d body=%s want=%d code=%s", resp.StatusCode, body, want, code)
	}
	return string(body)
}

func TestIPBrowserRejectsUnsafeUpstreamResponses(t *testing.T) {
	tests := []struct{ name, header, value string }{
		{"domain", "Set-Cookie", "app=x; Domain=127.0.0.1; Path=/"},
		{"empty-domain", "Set-Cookie", "app=x; Domain=; Path=/"},
		{"double-path", "Set-Cookie", "app=x; Path=/; Path=/else"},
		{"relative-cookie", "Set-Cookie", "app=x; Path=else"},
		{"traversal-cookie", "Set-Cookie", "app=x; Path=/../"},
		{"encoded-cookie", "Set-Cookie", "app=x; Path=/%2fapi"},
		{"host-cookie", "Set-Cookie", "__Host-app=x; Path=/; Secure"},
		{"secure-over-http", "Set-Cookie", "app=x; Path=/; Secure"},
		{"bad-secure-prefix", "Set-Cookie", "__Secure-app=x; Path=/"},
		{"other-mount-cookie", "Set-Cookie", "app=x; Path=/i/" + pathInstanceB + "/"},
		{"external", "Location", "https://evil.example.com/"},
		{"network-relative", "Location", "//evil.example.com/"},
		{"alias", "Location", "http://instance-control.internal.test/"},
		{"other-instance", "Location", "/i/" + pathInstanceB + "/"},
		{"encoded-redirect", "Location", "/%252fapi"},
		{"separator-redirect", "Location", "/%2fapi"},
		{"backslash-redirect", "Location", `/\evil`},
		{"encoded-dot-redirect", "Location", "/dir/%2e%2e/admin"},
		{"root-escape", "Location", "../../admin"},
		{"other-sw", "Service-Worker-Allowed", "/i/" + pathInstanceB + "/"},
		{"external-sw", "Service-Worker-Allowed", "https://evil.example.com/"},
		{"query-sw", "Service-Worker-Allowed", "/?q=x"},
	}
	byName := map[string]struct{ header, value string }{}
	for _, tt := range tests {
		byName[tt.name] = struct{ header, value string }{tt.header, tt.value}
	}
	b := newIPBrowser(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tt := byName[r.URL.Query().Get("case")]
		w.Header().Set(tt.header, tt.value)
		w.WriteHeader(302)
	}))
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			resp := b.get(t, "/i/"+b.id+"/page?case="+tt.name)
			if tt.header == "Location" {
				readIPResponse(t, resp, 503, "common.unavailable")
			} else {
				readIPResponse(t, resp, 302, "")
			}
			if len(resp.Cookies()) != 0 || resp.Header.Get("Location") != "" || resp.Header.Get("Service-Worker-Allowed") != "" {
				t.Fatal("rejected response leaked browser state")
			}
		})
	}
}

func TestIPResponseRedirectsStayInOwnMount(t *testing.T) {
	var root string
	values := map[string]string{
		"root": "/", "app-api": "/api/iam/v1/me?q=1%2F2#here", "relative": "login?q=one#two",
		"parent":  "../assets/x.js",
		"encoded": "/asset%20dir/main.js", "fragment": "#part", "query": "?new=1",
	}
	b := newIPBrowser(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		value := values[r.URL.Query().Get("case")]
		if r.URL.Query().Get("case") == "absolute" {
			value = root + "/settings?x=1#tab"
		}
		if r.URL.Query().Get("case") == "wrong-port" {
			value = "http://127.0.0.1:1/settings"
		}
		w.Header().Set("Location", value)
		w.WriteHeader(302)
	}))
	root = b.root
	values["own-mount"] = instanceMount(b.id) + "settings?x=1#tab"
	mount := "/i/" + b.id + "/"
	expected := map[string]string{
		"root": mount, "app-api": mount + "api/iam/v1/me?q=1%2F2#here", "relative": mount + "prefs/login?q=one#two",
		"parent": mount + "assets/x.js", "own-mount": mount + "settings?x=1#tab", "absolute": mount + "settings?x=1#tab",
		"encoded": mount + "asset%20dir/main.js", "fragment": mount + "prefs/page?case=fragment#part", "query": mount + "prefs/page?new=1",
	}
	for name, want := range expected {
		t.Run(name, func(t *testing.T) {
			resp := b.get(t, mount+"prefs/page?case="+name)
			readIPResponse(t, resp, 302, "")
			if resp.Header.Get("Location") != want {
				t.Fatalf("Location=%q want=%q", resp.Header.Get("Location"), want)
			}
		})
	}
	readIPResponse(t, b.get(t, mount+"prefs/page?case=wrong-port"), 503, "common.unavailable")
}
