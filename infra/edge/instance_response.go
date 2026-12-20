package main

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// Native credentials and browser storage headers are stripped by the cloud proxy.
// The only browser URL to rebase on an IP installation is the redirect.
func mapInstanceRedirect(resp *http.Response, target InstanceTarget, requestPath, requestQuery string) error {
	values := resp.Header.Values("Location")
	if len(values) != 1 {
		return fmt.Errorf("ambiguous instance redirect")
	}
	mapped, err := mapInstanceLocation(values[0], target, requestPath, requestQuery)
	if err != nil {
		return err
	}
	u, err := url.Parse(mapped)
	if err != nil || !strictInstancePath(u.Path, u.EscapedPath()) || !strings.HasPrefix(u.EscapedPath(), target.Mount) {
		return fmt.Errorf("instance redirect escapes mount")
	}
	resp.Header.Set("Location", mapped)
	return nil
}

func mapInstanceLocation(raw string, target InstanceTarget, requestPath, requestQuery string) (string, error) {
	if raw == "" || strings.TrimSpace(raw) != raw || strings.ContainsAny(raw, "\\\x00\r\n\t") {
		return "", fmt.Errorf("invalid instance redirect")
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Opaque != "" {
		return "", fmt.Errorf("invalid instance redirect")
	}
	if u.Host != "" || u.Scheme != "" {
		origin, err := url.Parse(target.Origin)
		if err != nil || u.Scheme != origin.Scheme {
			return "", fmt.Errorf("external instance redirect")
		}
		host, port, err := parseAuthority(u.Host, u.Scheme)
		wantHost, wantPort, wantErr := parseAuthority(origin.Host, origin.Scheme)
		if err != nil || wantErr != nil || host != wantHost || port != wantPort {
			return "", fmt.Errorf("external instance redirect")
		}
		// An absolute origin denotes its root even when URL.Path is empty.
		// Normalize before resolving so the mapped root retains its slash.
		if u.Path == "" {
			u.Path = "/"
		}
	}
	if strings.HasPrefix(u.Path, "/i/") {
		if !strings.HasPrefix(u.EscapedPath(), target.Mount) || !strictInstancePath(u.Path, u.EscapedPath()) {
			return "", fmt.Errorf("cross-instance redirect")
		}
		u.Scheme, u.Host = "", ""
		return u.String(), nil
	}
	// Check before resolving; ResolveReference normalizes dot segments, which
	// would otherwise hide encoded traversal or an attempt to climb above root.
	if hasEncodedSep(&http.Request{URL: u}) || strings.Contains(strings.ToLower(u.EscapedPath()), "%25") || strings.Contains(u.Path, "//") || strings.Contains(u.Path, ";") {
		return "", fmt.Errorf("ambiguous instance redirect")
	}
	depth := 0
	if i := strings.LastIndexByte(requestPath, '/'); i > 0 {
		depth = len(strings.Split(strings.Trim(requestPath[:i], "/"), "/"))
	}
	if strings.HasPrefix(u.Path, "/") {
		depth = 0
	}
	for _, part := range strings.Split(u.Path, "/") {
		if u.RawPath != "" && (part == "." || part == "..") {
			return "", fmt.Errorf("encoded redirect traversal")
		}
		switch part {
		case "..":
			depth--
			if depth < 0 {
				return "", fmt.Errorf("instance redirect escapes root")
			}
		case "", ".":
		default:
			depth++
		}
	}
	base, err := url.Parse(requestPath)
	if err != nil {
		return "", fmt.Errorf("invalid upstream request path")
	}
	base.RawQuery = requestQuery
	resolved := base.ResolveReference(u)
	if !strictInstancePath(resolved.Path, resolved.EscapedPath()) {
		return "", fmt.Errorf("unsafe instance redirect path")
	}
	resolved.Scheme, resolved.Host = "", ""
	resolved.Path = strings.TrimSuffix(target.Mount, "/") + resolved.Path
	if resolved.RawPath != "" {
		resolved.RawPath = strings.TrimSuffix(target.Mount, "/") + resolved.RawPath
	}
	return resolved.String(), nil
}
