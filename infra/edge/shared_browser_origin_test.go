package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSharedBrowserSourceOnlyAcceptsVerifiedAliasOnPathMount(t *testing.T) {
	const alias = "https://public.example.test"
	g := &Gateway{}
	target := InstanceTarget{Origin: "https://portal.example.test", Mount: instanceMount(sharedTestID)}
	r := httptest.NewRequest(http.MethodPost, target.Origin+target.Mount+"auriga/shared/browser/rpc", nil)
	r.Header.Set("Origin", alias)
	if g.sharedBrowserSource(r, target) {
		t.Fatal("unverified alias")
	}
	r = r.WithContext(context.WithValue(r.Context(), linkOriginKey{}, alias))
	if !g.sharedBrowserSource(r, target) {
		t.Fatal("trusted path alias")
	}
	target.Mount = "/"
	target.Origin = "https://" + sharedTestID + ".instances.test"
	if g.sharedBrowserSource(r, target) {
		t.Fatal("alias for subdomain")
	}
	r.Header.Set("Origin", target.Origin)
	if !g.sharedBrowserSource(r, target) {
		t.Fatal("exact subdomain")
	}
}

func TestSharedBrowserOriginOnAuthenticatedNodeHop(t *testing.T) {
	for _, mode := range []string{"shared", "dedicated"} {
		t.Run(mode, func(t *testing.T) {
			pub, priv, _ := ed25519.GenerateKey(rand.Reader)
			browser := newIPBrowser(t, false, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				c, err := sharedVerify(r.Header.Get("Auriga-Identity"), map[string]ed25519.PublicKey{"test": pub}, true, time.Now().Unix())
				if err != nil || c["canonicalPath"] != strings.TrimPrefix(r.URL.Path, "/i/"+sharedTestID) || c["method"] != r.Method || c["binding"].(map[string]any)["mode"] != mode {
					t.Error("wrong signed request")
				}
				if r.TLS == nil {
					t.Error("node hop is not TLS")
				}
				if r.URL.Path == "/i/"+sharedTestID+"/" {
					if len(r.Header.Values("Origin")) != 0 {
						t.Error("injected Origin on navigation")
					}
					w.Header().Set("Content-Type", "text/html; charset=utf-8")
					_, _ = w.Write([]byte("<html>member page</html>"))
					return
				}
				if len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != "https://"+r.Host || r.Header.Get("Sec-Fetch-Site") != "same-origin" {
					t.Error("node authority and checked browser markers disagree")
				}
				w.WriteHeader(204)
			}))
			c := sharedTestClaims(false, time.Now().Unix())
			b := c["binding"].(map[string]any)
			b["tenantId"] = browser.g.Cfg.Access.TenantID()
			b["mode"] = mode
			raw, _ := json.Marshal(c)
			c, _ = sharedDecode(raw)
			a := &sharedTestAuthority{binding: c["binding"].(map[string]any), active: true}
			browser.g.Shared = &SharedEntry{Authority: a, Store: &sharedTestStore{used: map[string]bool{}, cookies: map[string]SharedBrowserBinding{}}, TicketKeys: map[string]ed25519.PublicKey{"test": pub}, IdentityKey: priv, IdentityKid: "test"}
			base := browser.root + instanceMount(sharedTestID)
			resp, err := browser.client.Post(base+"_auriga/placement-ticket", "application/json", strings.NewReader(`{"ticket":"`+sharedTestSign(c, priv, false)+`"}`))
			if err != nil {
				t.Fatal(err)
			}
			readIPResponse(t, resp, 302, "")
			readIPResponse(t, browser.get(t, instanceMount(sharedTestID)), 200, "")
			send := func(method, path string, origins []string, sites []string, want int) {
				t.Helper()
				req, err := http.NewRequest(method, base+path, nil)
				if err != nil {
					t.Fatal(err)
				}
				for _, o := range origins {
					req.Header.Add("Origin", o)
				}
				for _, site := range sites {
					req.Header.Add("Sec-Fetch-Site", site)
				}
				resp, err := browser.client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				readIPResponse(t, resp, want, "")
			}
			good := []string{browser.root}
			site := []string{"same-origin"}
			prefix := "auriga/" + mode + "/browser/"
			send("GET", "assets/native.js", good, site, 204)
			send("POST", prefix+"rpc", good, site, 204)
			send("POST", prefix+"stream", good, site, 204)
			for _, bad := range [][]string{{""}, {"null"}, {"https://other.example.test"}, {browser.root + "/"}, {browser.root, browser.root}, {browser.root + ", " + browser.root}} {
				send("POST", prefix+"rpc", bad, site, 403)
			}
			send("GET", "assets/native.js", []string{"https://other.example.test"}, site, 403)
			send("POST", prefix+"stream", good, []string{"cross-site"}, 403)
			send("POST", prefix+"stream", good, []string{"same-origin", "cross-site"}, 403)
		})
	}
}
