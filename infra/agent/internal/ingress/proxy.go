package ingress

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"strings"
	"time"
)

const identityHeader = "Auriga-Identity"

// stripAndForwardIdentity removes any client-supplied Auriga-Identity then
// restores the value that arrived from edge after mTLS (captured earlier).
func stripAndForwardIdentity(req *http.Request, edgeIdentity string) {
	req.Header.Del(identityHeader)
	// Also strip uncommon casings that Go's Header map may not normalize if set oddly.
	for k := range req.Header {
		if strings.EqualFold(k, identityHeader) {
			delete(req.Header, k)
		}
	}
	if edgeIdentity != "" {
		req.Header.Set(identityHeader, edgeIdentity)
	}
}

func (s *Server) newInstanceProxy(inst *Instance) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(inst.Upstream)
			pr.Out.Host = inst.Upstream.Host
			fwd := SelectForwardIdentity(pr.In.Header.Values(identityHeader), s.cfg.IdentityKeys, s.cfg.Now, inst.ID)
			if inst.Shared {
				fwd = pr.In.Header.Get(identityHeader)
				// sharedRequest has verified this hop's source, binding and signature.
				// DSH checks the instance Host even on anonymous transport routes.
				if pr.In.Header.Get("Origin") != "" {
					pr.Out.Header.Set("Origin", inst.Upstream.Scheme+"://"+pr.Out.Host)
				}
			}
			stripAndForwardIdentity(pr.Out, fwd)
		},
		Transport: s.transport,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			slog.Default().Warn("instance upstream failed", "path", r.URL.Path, "error", err)
			writeProblem(w, http.StatusBadGateway, CodeInternal, "Bad Gateway", "upstream unavailable")
		},
	}
}

// serveInstanceProxy handles /i/<id>/...
func (s *Server) serveInstanceProxy(w http.ResponseWriter, r *http.Request, instanceID, rest string) {
	if len(s.cfg.IdentityKeys) == 0 && s.cfg.Shared == nil {
		writeProblem(w, http.StatusServiceUnavailable, CodeUnauthorized, "Unavailable", "identity verification keys required")
		return
	}
	inst, ok := s.cfg.Registry.Lookup(instanceID)
	if !ok || inst.Upstream == nil {
		writeProblem(w, http.StatusNotFound, CodeInstanceNotFound, "Not Found", "instance not found")
		return
	}
	if s.cfg.Shared != nil {
		registration, available := s.cfg.Shared.Authority.(interface {
			IsShared(context.Context, string) (bool, error)
		})
		if available {
			registered, err := registration.IsShared(r.Context(), instanceID)
			if err != nil || registered != inst.Shared {
				writeProblem(w, 503, "common.unavailable", "Unavailable", "pool authority and local process disagree")
				return
			}
			if !registered {
				writeProblem(w, http.StatusGone, "shared.legacy_migration_required", "Gone", "legacy instance entry retired")
				return
			}
		} else if !inst.Shared {
			// An unavailable registration authority must never choose owner entry.
			writeProblem(w, 503, "common.unavailable", "Unavailable", "pool registration authority required")
			return
		}
	}
	if !inst.Shared && len(s.cfg.IdentityKeys) == 0 {
		writeProblem(w, http.StatusServiceUnavailable, CodeUnauthorized, "Unavailable", "identity verification keys required")
		return
	}
	canonical := strings.TrimPrefix(r.URL.EscapedPath(), "/i/"+instanceID)
	if canonical == "" {
		canonical = "/"
	}
	if inst.Shared {
		if canonical == "/_auriga/shared-profile" || canonical == "/_auriga/dedicated-profile" {
			s.serveSharedProfile(w, r, inst)
			return
		}
		checked, cleanup, err := s.sharedRequest(r, instanceID, canonical)
		if err != nil {
			status := 403
			code := CodeUnauthorized
			if err.Error() == "common.unavailable" {
				status = 503
				code = "common.unavailable"
			}
			// Only the stable reason code: never the identity header or claims.
			s.cfg.Logger.Warn("shared identity rejected", "instance", instanceID, "reason", err.Error())
			writeProblem(w, status, code, http.StatusText(status), "shared identity rejected")
			return
		}
		defer cleanup()
		r = checked
	}
	// Rewrite path to what the instance sees (strip /i/<id>).
	r.URL.Path = "/" + strings.TrimPrefix(rest, "/")
	if r.URL.Path == "/" && rest == "" {
		r.URL.Path = "/"
	}
	r.URL.RawPath = canonical
	s.newInstanceProxy(inst).ServeHTTP(w, r)
}

// Edge already verified W's short-lived probe. This route is available while
// placement is pending, but only after the ordinary Edge mTLS peer gate and
// only for the registered actual pool Host. It cannot proxy user credentials.
func (s *Server) serveSharedProfile(w http.ResponseWriter, r *http.Request, inst *Instance) {
	if r.TLS == nil || !requireEdgePeer(r) || r.Method != "GET" || r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || !sharedBrowserRequest(r, "/_auriga/profile") || r.ContentLength != 0 || len(r.TransferEncoding) != 0 {
		writeProblem(w, 403, CodeUnauthorized, "Forbidden", "invalid profile probe")
		return
	}
	if s.cfg.Shared == nil {
		writeProblem(w, 503, "common.unavailable", "Unavailable", "profile mode authority required")
		return
	}
	path := strings.TrimPrefix(r.URL.EscapedPath(), "/i/"+inst.ID)
	expectedMode := "shared"
	if path == "/_auriga/dedicated-profile" {
		expectedMode = "dedicated"
	}
	authority, ok := s.cfg.Shared.Authority.(interface {
		PoolMode(context.Context, string) (string, error)
	})
	if !ok {
		writeProblem(w, 503, "common.unavailable", "Unavailable", "profile mode authority required")
		return
	}
	mode, err := authority.PoolMode(r.Context(), inst.ID)
	if err != nil || mode != expectedMode {
		writeProblem(w, 503, "common.unavailable", "Unavailable", "profile mode mismatch")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	target := *inst.Upstream
	target.Path, target.RawPath, target.RawQuery, target.Fragment = path, "", "", ""
	request, err := http.NewRequestWithContext(ctx, "GET", target.String(), nil)
	if err != nil {
		writeProblem(w, 502, CodeInternal, "Unavailable", "profile unavailable")
		return
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Accept-Encoding", "identity")
	response, err := s.transport.RoundTrip(request)
	if err != nil {
		writeProblem(w, 502, CodeInternal, "Unavailable", "profile unavailable")
		return
	}
	defer func() { _ = response.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(response.Body, 16385))
	if err != nil || len(data) > 16384 || response.StatusCode != 200 || strings.Split(response.Header.Get("Content-Type"), ";")[0] != "application/json" || response.Header.Get("Set-Cookie") != "" || response.Header.Get("Location") != "" || !json.Valid(data) {
		writeProblem(w, 502, CodeInternal, "Unavailable", "profile unavailable")
		return
	}
	if expectedMode == "dedicated" && !dedicatedProfileValid(data, inst.ID) {
		writeProblem(w, 502, CodeInternal, "Unavailable", "dedicated profile unavailable")
		return
	}
	mode, err = authority.PoolMode(r.Context(), inst.ID)
	if err != nil || mode != expectedMode || ctx.Err() != nil {
		writeProblem(w, 503, "common.unavailable", "Unavailable", "profile mode changed")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

func dedicatedProfileValid(raw []byte, id string) bool {
	m, err := sharedDecode(raw)
	if err != nil {
		return false
	}
	if _, ok := sharedObject(m, "schemaVersion physicalInstanceId profile capabilities"); !ok || !sharedNumber(m["schemaVersion"], 1) || sharedInt(m["schemaVersion"]) != 1 || m["physicalInstanceId"] != id || m["profile"] != "auriga.dedicated.v1" {
		return false
	}
	c, ok := sharedObject(m["capabilities"], "pluginInstall privateSkills includeDefaultRoots toolPresentation")
	return ok && c["pluginInstall"] == true && c["privateSkills"] == true && c["includeDefaultRoots"] == true && c["toolPresentation"] == "native"
}

func newProxyTransport() *http.Transport {
	return &http.Transport{
		DialContext:       (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2: true, MaxIdleConns: 64, MaxIdleConnsPerHost: 16,
		IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 10 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
}
