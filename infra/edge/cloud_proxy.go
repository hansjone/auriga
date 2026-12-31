package main

import (
	"context"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

// No reusable HTTP pools across identities: every connection is pinned to
// one signed actor and a single private runtime. Even WebSocket upgrades
// retain the original browser session watcher until the socket closes.
type cloudRuntime interface {
	restart(context.Context, *InstBinding, cloudAgent) error
	probe(context.Context, cloudAgent) cloudProbe
	messaging(context.Context, *InstBinding, cloudAgent, bool, int64) error
	activate(context.Context, *InstBinding, cloudAgent) error
	open(context.Context, *InstBinding, cloudAgent) (net.Conn, *cloudNative, error)
}

func (c *cloudGateway) currentBinding(b *InstBinding) bool {
	// A different login may have taken over while this request was checking
	// live authorization. An old tab must never start a replacement worker.
	current, err := c.tickets.LookupInstance(b.CookieRaw)
	return err == nil && current.SessionID == b.SessionID && current.SessionKey == b.SessionKey && current.cloud == b.cloud
}

func (c *cloudGateway) openBound(ctx context.Context, b *InstBinding, a cloudAgent) (net.Conn, *cloudNative, error) {
	lock, release := c.entryLock(b.InstanceID)
	defer release()
	lock.RLock()
	defer lock.RUnlock()
	if !c.currentBinding(b) {
		return nil, nil, ErrSessionNotFound
	}
	return c.runtime.open(ctx, b, a)
}

func (g *Gateway) cloudBrowserSource(r *http.Request, target InstanceTarget) bool {
	if sites := r.Header.Values("Sec-Fetch-Site"); len(sites) != 0 {
		if len(sites) != 1 {
			return false
		}
		switch sites[0] {
		case "same-origin", "same-site", "none":
		default:
			return false
		}
	}
	origins := r.Header.Values("Origin")
	return len(origins) == 0 || (len(origins) == 1 && origins[0] != "" &&
		(origins[0] == target.Origin || g.trustedPathAliasOrigin(r, target)))
}

func (g *Gateway) serveCloudInstance(w http.ResponseWriter, r *http.Request, id, path string) {
	var accepted *InstBinding
	fail := func(err error) { g.cloudEntryProblem(w, r, path, accepted, err) }
	target := g.instanceTarget(r, id)
	if path == cloudExchange {
		g.exchangeCloud(w, r, id, target)
		return
	}
	if target.Origin == "" || target.Mount == "" || !strictInstancePath(r.URL.Path, r.URL.RawPath) ||
		!g.cloudBrowserSource(r, target) || g.checkUpgradeOriginInstance(r, id) != nil ||
		(isWriteMethod(r.Method) || isUpgradeRequest(r)) && len(r.Header.Values("Origin")) != 1 {
		fail(errCloudDenied)
		return
	}
	if path != "/_auriga/health" && path != "/_auriga/return" && path != cloudSharing && path != cloudRestart && strings.HasPrefix(path, "/_auriga/") || r.Method == http.MethodConnect || r.Method == http.MethodTrace {
		fail(errCloudMissing)
		return
	}
	// These names were reserved by the retired managed-client protocol.
	if rest, ok := strings.CutPrefix(path, "/auriga/"); ok {
		name, _, _ := strings.Cut(rest, "/")
		if name == "shared" || name == "dedicated" {
			fail(errCloudMissing)
			return
		}
	}
	// The browser has no native bearer, launch token or platform bearer here.
	// Reject native login overrides; a plugin cannot set a browser credential.
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || query.Has("token") || len(r.Header.Values("Authorization")) > 0 {
		fail(errCloudDenied)
		return
	}
	site := requestCloudSite(r.Context())
	raw, err := uniqueInstanceCookie(r, instanceCookieName(site.portal != "" || g.requestSecureCookies(r), target.Mount))
	if err != nil {
		fail(ErrSessionNotFound)
		return
	}
	binding, err := g.Cloud.tickets.LookupInstance(raw)
	if err != nil || binding.cloud == nil || binding.InstanceID != id || binding.Target != target || binding.cloud.site != site {
		fail(ErrSessionNotFound)
		return
	}
	s, a, err := g.liveCloud(r.Context(), binding)
	accepted = binding
	if err != nil {
		fail(err)
		return
	}
	ctx, stop, err := g.attachCloudSession(r.Context(), s, binding)
	if err != nil {
		fail(err)
		return
	}
	defer stop()
	fresh, err := g.boundSession(ctx, binding.SessionKey, binding.SessionID)
	if err != nil || !g.cloudSessionValid(fresh, binding.cloud.audience) || !sameSessionBinding(s, fresh) || ctx.Err() != nil {
		fail(ErrSessionNotFound)
		return
	}
	if r.ContentLength > maxInstanceBodyBytes {
		fail(errCloudRequest)
		return
	}
	if r.Body != nil && r.Body != http.NoBody {
		r.Body = http.MaxBytesReader(w, r.Body, maxInstanceBodyBytes)
	}
	if path == "/auriga/cloud/profile" {
		if err := g.cloudProfile(ctx, w, r, binding, fresh, a); err != nil {
			fail(err)
		}
		return
	}
	if path == cloudRestart {
		if err := g.restartSelf(ctx, w, r, binding, a); err != nil {
			fail(err)
		}
		return
	}
	if path == cloudSharing {
		if err := g.sharingView(ctx, w, r, binding, fresh, a); err != nil {
			fail(err)
		}
		return
	}
	if path == "/_auriga/return" {
		if r.Method != http.MethodGet || r.URL.RawQuery != "" || r.URL.ForceQuery || !instanceNavigation(r) {
			fail(errCloudRequest)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Location", g.cloudReturn(binding.cloud))
		w.WriteHeader(http.StatusSeeOther)
		return
	}
	if path == "/_auriga/health" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			fail(errCloudRequest)
			return
		}
		// The replaced browser usually probes as soon as its socket closes,
		// before the new worker has finished starting. It must retry instead
		// of treating a reachable supervisor as a valid session.
		lock, release := g.Cloud.entryLock(binding.InstanceID)
		defer release()
		if !lock.TryRLock() {
			fail(errCloudUnavailable)
			return
		}
		defer lock.RUnlock()
		if !g.Cloud.currentBinding(binding) {
			fail(ErrSessionNotFound)
			return
		}
		if !g.Cloud.runtime.probe(ctx, a).available(binding.cloud.audience, binding.cloud.shared) {
			fail(errCloudUnavailable)
			return
		}
		cloudJSON(w, map[string]bool{"ready": true})
		return
	}
	upstream, auth, err := g.Cloud.openBound(ctx, binding, a)
	if err != nil {
		fail(err)
		return
	}
	defer func() { _ = upstream.Close() }()
	// A revoked session cancels active streams and upgrades, not just future GETs.
	cancel := context.AfterFunc(ctx, func() { _ = upstream.Close() })
	defer cancel()
	tr := &http.Transport{DisableKeepAlives: true, ResponseHeaderTimeout: 60 * time.Second,
		DialContext: func(context.Context, string, string) (net.Conn, error) { return upstream, nil }}
	native := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(auth.Port)}
	proxy := newReverseProxy(native, tr, false)
	proxy.ErrorLog = log.New(io.Discard, "", 0)
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, _ error) { cloudProblem(w, r, errCloudUnavailable) }
	proxy.Rewrite = func(pr *httputil.ProxyRequest) {
		pr.Out.URL.Scheme = native.Scheme
		pr.Out.URL.Host = native.Host
		pr.Out.Host = native.Host
		pr.Out.URL.Path = path
		pr.Out.URL.RawPath = "/" + strings.TrimPrefix(r.URL.EscapedPath(), target.Mount)
		// Only browser transport headers reach the native web listener. Cookies
		// and origin are replaced only after validating the external request.
		headers := make(http.Header)
		for _, h := range []string{"Accept", "Accept-Encoding", "Accept-Language", "Cache-Control", "Content-Type", "Range", "If-Range", "If-Modified-Since", "If-None-Match", "User-Agent", "Upgrade", "Connection", "Sec-WebSocket-Key", "Sec-WebSocket-Extensions", "Sec-WebSocket-Protocol", "Sec-WebSocket-Version", "Sec-Fetch-Dest", "Sec-Fetch-Mode", "Sec-Fetch-Site"} {
			if values := pr.Out.Header.Values(h); len(values) > 0 {
				headers[http.CanonicalHeaderKey(h)] = values
			}
		}
		headers.Set("Cookie", auth.Cookie)
		entry, _ := r.Context().Value(accessEntryKey{}).(accessEntry)
		if (binding.cloud.audience == "portal" || binding.cloud.audience == "admin") && strings.HasPrefix(path, "/auriga/resources/catalog/") {
			catalogOwner := a.InstanceID
			if binding.cloud.shared {
				catalogOwner = binding.AccountID
			}
			entry.cloudCatalog.forward(headers, r, strings.TrimPrefix(path, "/auriga/resources/catalog/"), entry.catalogWriteMarker, catalogOwner)
		}
		if r.Method == http.MethodPost {
			if entry.settingsWriteMarker && strings.HasPrefix(path, "/auriga/settings/") {
				headers.Set(settingsWriteHeader, "1")
			}
			if entry.pluginCSRFToken != "" && cloudPluginCSRFPath(path) {
				headers.Set(pluginCSRFHeader, entry.pluginCSRFToken)
			}
		}
		if r.Header.Get("Origin") != "" {
			headers.Set("Origin", native.String())
		}
		pr.Out.Header = headers
		pr.Out.Trailer = nil
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		resp.Header.Del(instanceEntryHeader)
		for _, name := range []string{"Set-Cookie", "Clear-Site-Data", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Service-Worker-Allowed", "Alt-Svc"} {
			resp.Header.Del(name)
		}
		resp.Header.Set("Referrer-Policy", "no-referrer")
		resp.Header.Set("Cache-Control", "private, no-store")
		resp.Header.Set("X-Frame-Options", "DENY")
		if len(resp.Header.Values("Location")) > 1 {
			return errCloudDenied
		}
		if resp.StatusCode >= 300 && resp.StatusCode < 400 && resp.Header.Get("Location") != "" {
			if target.Mount != "/" {
				return mapInstanceRedirect(resp, target, path, r.URL.RawQuery)
			}
			redirect, e := url.Parse(resp.Header.Get("Location"))
			if e != nil || redirect.Host != "" || redirect.IsAbs() || !strictInstancePath(redirect.Path, redirect.RawPath) {
				return errCloudDenied
			}
		}
		return nil
	}
	proxy.ServeHTTP(w, r.WithContext(ctx))
}

func validPluginCSRFToken(v string) bool {
	if len(v) == 0 || len(v) > 256 {
		return false
	}
	for i := 0; i < len(v); i++ {
		c := v[i]
		if (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') && c != '-' && c != '_' {
			return false
		}
	}
	return true
}

func cloudPluginCSRFPath(path string) bool {
	return strings.HasPrefix(path, "/auriga/shell/") ||
		strings.HasPrefix(path, "/auriga/uac/") ||
		strings.HasPrefix(path, "/auriga/resources/")
}

// Resolve the browser's identity at Edge, never from the worker directory:
// an exclusive worker can be shared by portal and maintenance browsers.
func (g *Gateway) cloudProfile(ctx context.Context, w http.ResponseWriter, r *http.Request, b *InstBinding, s *Session, a cloudAgent) error {
	if r.Method != http.MethodGet || r.URL.RawQuery != "" || r.URL.ForceQuery || isUpgradeRequest(r) || r.URL.Path != r.URL.EscapedPath() {
		return errCloudRequest
	}
	view := map[string]string{"entry": s.Audience}
	if s.Audience == "portal" {
		call, cancel, err := g.Cloud.rpc(ctx, s)
		if err != nil {
			return err
		}
		defer cancel()
		reply, err := g.Cloud.authority.CheckAccess(call, &wv.CheckAccessRequest{Actor: cloudActor(s), Target: a.target(), IncludeProfile: true})
		if err != nil {
			return err
		}
		grant := reply.GetGrant()
		if !validCloudGrant(s, grant) || grant.Target.InstanceId != a.InstanceID || grant.Target.DeploymentId != a.DeploymentID || grant.Revision != b.cloud.revision || grant.MultiUser != b.cloud.shared {
			return errCloudMissing
		}
		if profile := reply.GetProfile(); profile != nil {
			view["displayName"] = profile.DisplayName
			view["employeeId"] = profile.EmployeeId
			view["avatarUrl"] = profile.AvatarUrl
		}
	}
	if ctx.Err() != nil || !g.Cloud.currentBinding(b) {
		return ErrSessionNotFound
	}
	cloudJSON(w, view)
	return nil
}
