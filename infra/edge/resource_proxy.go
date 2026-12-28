package main

import (
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
)

var resourceUploadPath = regexp.MustCompile(`^/api/resource/v1/packages/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/versions$`)
var catalogUploadPath = regexp.MustCompile(`^/api/resource/v1/catalog/packages/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/versions$`)

var desktopPackagePath = regexp.MustCompile(`^/api/resource/v1/desktop/packages/[1-9][0-9]{0,15}$`)

func desktopPublicRead(r *http.Request) bool {
	return r.Method == http.MethodGet && (r.URL.Path == "/api/resource/v1/desktop/latest" || desktopPackagePath.MatchString(r.URL.Path)) && r.URL.RawPath == ""
}

// RFC 9110 entity-tag: a single quoted opaque value, without a weak prefix.
func strongResourceTag(tags []string) bool {
	if len(tags) != 1 {
		return false
	}
	tag := tags[0]
	if len(tag) < 2 || tag[0] != '"' || tag[len(tag)-1] != '"' {
		return false
	}
	for i := 1; i < len(tag)-1; i++ {
		if tag[i] <= ' ' || tag[i] == '"' || tag[i] == 0x7f {
			return false
		}
	}
	return true
}

// A field name in a quoted list (e.g. private="X, no-transform, Y") is not
// a cache directive. Mask quoted values only for the check, not for forwarding.
var cacheQuotedValue = regexp.MustCompile(`"(?:[^"\\]|\\.)*"`)

// The resource service uses strong ETags as exact If-Match revisions. Ask
// downstream proxies not to recode the body and mint an encoding-specific tag.
// Never rewrite a client's precondition or the upstream ETag.
func preserveResourceRevision(resp *http.Response) error {
	if !strongResourceTag(resp.Header.Values("ETag")) {
		return nil
	}
	const key = "Cache-Control"
	control := strings.Join(resp.Header.Values(key), ", ")
	for directive := range strings.SplitSeq(cacheQuotedValue.ReplaceAllString(control, `""`), ",") {
		if strings.EqualFold(strings.TrimSpace(directive), "no-transform") {
			return nil
		}
	}
	if control == "" {
		resp.Header.Set(key, "no-transform")
	} else {
		resp.Header.Set(key, control+", no-transform")
	}
	return nil
}

// Resource is a platform service and uses the same protected hop as IAM.
func (c Config) parseResourceUpstream() (*url.URL, error) {
	raw := c.Upstreams["resource"]
	if raw == "" {
		return nil, nil
	}
	if !c.Access.Valid() {
		return nil, fmt.Errorf("resource requires validated Access configuration")
	}
	u, err := parseResourceDeviceOrigin(raw)
	if err != nil {
		return nil, fmt.Errorf("invalid resource upstream origin")
	}
	return u, nil
}

func parseResourceDeviceOrigin(raw string) (*url.URL, error) {
	u, err := parseTeamUpstream(raw)
	if err != nil || strings.Contains(raw, "#") {
		return nil, fmt.Errorf("invalid upstream origin")
	}
	authority := u.Host
	if ip, err := netip.ParseAddr(u.Hostname()); err == nil && ip.Is6() && ip.Zone() == "" {
		authority = strings.Replace(authority, "["+u.Hostname()+"]", "api.example.com", 1)
	}
	if _, _, err := parseAuthority(authority, u.Scheme); err != nil {
		return nil, fmt.Errorf("invalid upstream authority")
	}
	return u, nil
}

func (g *Gateway) proxyResource(w http.ResponseWriter, r *http.Request, audience, clientIP, rid string) {
	if !strings.HasPrefix(r.URL.Path, "/api/resource/v1/") {
		writeProblem(w, problem(404, "common.not_found", "Not Found", "resource route not allowed", rid))
		return
	}
	if g.resourceURL == nil {
		writeProblem(w, problem(503, "common.unavailable", "Service Unavailable", "resource service not configured", rid))
		return
	}
	for name := range r.Header {
		if strings.HasPrefix(strings.ToLower(name), "auriga-forwarded-") {
			writeProblem(w, problem(403, "common.forbidden", "Forbidden", "instance identity not allowed", rid))
			return
		}
	}
	// Resource READ/UPLOAD, tenant visibility, ETags and recent step-up remain
	// authoritative in the resource service. Edge supplies the current audience
	// session token and the existing domain/IP CSRF policy; it grants no rights.
	g.proxyAccessAPI(w, r, g.resourceURL, audience, clientIP, rid)
}
