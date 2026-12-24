package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/net/http/httpguts"
)

const cloudCatalogBase = "/api/resource/v1/catalog/"
const cloudCatalogMaxBody = 128 << 10

var (
	catalogKey      = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,128}$`)
	catalogRevision = regexp.MustCompile(`^"(0|[1-9][0-9]{0,18})"$`)
	catalogStar     = regexp.MustCompile(`^packages/([a-f0-9-]{36})/star$`)
)

// Capture bounded browser intent before stripping untrusted X-Auriga-* headers.
// None of these values grant identity. The active binding and the member's
// current worker independently enforce account and generation.
type cloudCatalogIntent struct {
	owner, generation string
	summary, refresh  bool
}

func readCloudCatalogIntent(h http.Header) cloudCatalogIntent {
	one := func(name string) string {
		v := h.Values(name)
		if len(v) == 1 && !httpguts.HeaderValuesContainsToken(h.Values("Connection"), name) {
			return v[0]
		}
		return ""
	}
	var intent cloudCatalogIntent
	if id := one("X-Auriga-Catalog-Owner"); cloudUUID.MatchString(id) {
		intent.owner = id
	}
	if gen := one("X-Auriga-Catalog-Generation"); cloudHash.MatchString(gen) {
		intent.generation = gen
	}
	intent.summary = one("X-Auriga-Catalog-View") == "summary"
	intent.refresh = one("X-Auriga-Inventory-Refresh") == "1"
	return intent
}

func (i cloudCatalogIntent) forward(h http.Header, r *http.Request, path string, marker bool, account string) {
	switch r.Method {
	case http.MethodGet:
		if i.summary && catalogSummaryPath(path) {
			h.Set("X-Auriga-Catalog-View", "summary")
		}
		if i.refresh && path == "local-inventory" {
			h.Set("X-Auriga-Inventory-Refresh", "1")
		}
	case http.MethodPost:
		if !marker || r.URL.RawQuery != "" || r.URL.ForceQuery || i.owner != account || i.generation == "" ||
			(path != "actions" && path != "observe" && path != "repair" && path != "private-skills" && !isCatalogStar(path)) {
			return
		}
		h.Set(catalogWriteHeader, "1")
	default:
		return
	}
	if i.owner != "" && i.generation != "" {
		h.Set("X-Auriga-Catalog-Owner", i.owner)
		h.Set("X-Auriga-Catalog-Generation", i.generation)
	}
}

func catalogSummaryPath(path string) bool {
	if path == "packages" {
		return true
	}
	parts := strings.Split(path, "/")
	return len(parts) == 4 && parts[0] == "packages" && cloudUUID.MatchString(parts[1]) &&
		parts[2] == "versions" && cloudUUID.MatchString(parts[3])
}

func isCatalogStar(path string) bool {
	m := catalogStar.FindStringSubmatch(path)
	return m != nil && cloudUUID.MatchString(m[1])
}

// Private installation identity shared with the member plugin. Stable across
// upgrades and logins, different for every member and deployment.
func catalogClient(a cloudAgent, account string) string {
	sum := sha256.Sum256([]byte("auriga/catalog/v1/" + a.TenantID + "/" + a.InstanceID + "/" + a.DeploymentID + "/" + account))
	sum[6] = sum[6]&15 | 0x80
	sum[8] = sum[8]&63 | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
}

func catalogRead(path string, q url.Values, client string) bool {
	allowed := map[string]bool{}
	switch path {
	case "member/installations":
		allowed["kind"], allowed["limit"], allowed["cursor"] = true, true, true
	case "packages":
		for _, name := range []string{"kind", "limit", "cursor", "page", "search", "sort", "tag", "tagLocale", "includeArchived", "includeDownloadCount", "includeCategories", "category"} {
			allowed[name] = true
		}
	default:
		parts := strings.Split(path, "/")
		if len(parts) < 2 || parts[0] != "packages" || !cloudUUID.MatchString(parts[1]) {
			return false
		}
		switch {
		case len(parts) == 2:
			allowed["includeDownloadCount"] = true
		case len(parts) == 3 && parts[2] == "versions":
			allowed["cursor"], allowed["limit"] = true, true
		case (len(parts) == 4 || len(parts) == 5 && parts[4] == "manifest") && parts[2] == "versions" && cloudUUID.MatchString(parts[3]):
		default:
			return false
		}
	}
	for k, v := range q {
		if !allowed[k] || len(v) != 1 && k != "category" {
			return false
		}
		for _, value := range v {
			if !utf8.ValidString(value) || strings.ContainsAny(value, "\x00\r\n") {
				return false
			}
		}
	}
	if path == "member/installations" {
		q.Set("clientId", client)
	}
	return true
}

func catalogWrite(req *http.Request, path, client string) ([]byte, error) {
	switch path {
	case "member/installations", "member/download-tickets", "member/downloads", "member/installation-reports", "member/renewals":
	default:
		if !isCatalogStar(path) {
			return nil, errCloudDenied
		}
	}
	h := req.Header
	if req.ContentLength < 1 || req.ContentLength > cloudCatalogMaxBody || len(h.Values("Content-Type")) != 1 || h.Get("Content-Type") != "application/json" ||
		len(h.Values("Idempotency-Key")) != 1 || !catalogKey.MatchString(h.Get("Idempotency-Key")) ||
		len(h.Values("If-Match")) != 1 || !catalogRevision.MatchString(h.Get("If-Match")) {
		return nil, errCloudRequest
	}
	raw, err := io.ReadAll(io.LimitReader(req.Body, cloudCatalogMaxBody+1))
	if err != nil || int64(len(raw)) != req.ContentLength || !utf8.Valid(raw) {
		return nil, errCloudRequest
	}
	obj, err := cloudObject(raw)
	if isCatalogStar(path) {
		if v := string(obj["starred"]); err != nil || len(obj) != 1 || v != "true" && v != "false" {
			return nil, errCloudDenied
		}
		return raw, nil
	}
	var id string
	if err != nil || json.Unmarshal(obj["clientId"], &id) != nil || id != client {
		return nil, errCloudDenied
	}
	for name := range obj {
		if name != "clientId" && strings.EqualFold(name, "clientId") {
			return nil, errCloudDenied
		}
	}
	return raw, nil
}

// No general-purpose proxy. Rebuild the resource request from the approved
// catalog route, deployment-scoped client ID and two conditional-write headers.
func catalogRequest(ctx context.Context, req *http.Request, root *url.URL, client string) (*http.Request, error) {
	u := req.URL
	if root == nil || u.IsAbs() || u.Host != "" || u.RawPath != "" || !strings.HasPrefix(u.Path, cloudCatalogBase) || len(u.RawQuery) > 8192 || u.ForceQuery ||
		len(req.TransferEncoding) != 0 || len(req.Trailer) != 0 || len(req.Header.Values("Content-Encoding")) != 0 || req.Header.Get("Upgrade") != "" {
		return nil, errCloudDenied
	}
	path := strings.TrimPrefix(u.Path, cloudCatalogBase)
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return nil, errCloudRequest
	}
	var raw []byte
	switch req.Method {
	case http.MethodGet:
		if req.ContentLength != 0 || !catalogRead(path, q, client) {
			return nil, errCloudDenied
		}
	case http.MethodPost:
		if u.RawQuery != "" {
			return nil, errCloudDenied
		}
		raw, err = catalogWrite(req, path, client)
		if err != nil {
			return nil, err
		}
	default:
		return nil, errCloudDenied
	}
	target := *root
	target.Path = strings.TrimRight(root.Path, "/") + u.Path
	target.RawPath = ""
	target.RawQuery = q.Encode()
	out, err := http.NewRequestWithContext(ctx, req.Method, target.String(), bytes.NewReader(raw))
	if err != nil {
		return nil, errCloudRequest
	}
	out.Header.Set("Accept", "application/json")
	if strings.HasSuffix(path, "/manifest") || path == "member/downloads" {
		out.Header.Set("Accept", "application/octet-stream")
	}
	if req.Method == http.MethodPost {
		for _, k := range []string{"Content-Type", "Idempotency-Key", "If-Match"} {
			out.Header.Set(k, req.Header.Get(k))
		}
	}
	out.Header.Set("Accept-Encoding", "identity")
	return out, nil
}

func catalogStatus(w io.Writer, code int) {
	r := http.Response{ProtoMajor: 1, ProtoMinor: 1, StatusCode: code, Close: true, Header: make(http.Header)}
	_ = r.Write(w)
}

func catalogResponse(w io.Writer, r *http.Response) {
	if r.StatusCode < 200 || r.StatusCode >= 300 {
		code := r.StatusCode
		if code < 400 || code > 599 {
			code = http.StatusBadGateway
		}
		// No upstream problem body, redirect, cookie or authentication challenge.
		catalogStatus(w, code)
		return
	}
	if r.StatusCode == http.StatusNoContent {
		catalogStatus(w, r.StatusCode)
		return
	}
	const maxBytes = 512 << 20
	if r.ContentLength > maxBytes || r.Header.Get("Content-Encoding") != "" && r.Header.Get("Content-Encoding") != "identity" {
		catalogStatus(w, http.StatusBadGateway)
		return
	}
	// Response.Write closes its body. The caller owns the upstream response,
	// including the error paths. Chunk unknown lengths so an interrupted
	// download cannot look like a clean EOF to the member process.
	reply := http.Response{ProtoMajor: 1, ProtoMinor: 1, StatusCode: r.StatusCode, Close: true, Header: make(http.Header),
		ContentLength: r.ContentLength, Body: http.MaxBytesReader(nil, io.NopCloser(r.Body), maxBytes)}
	if r.ContentLength < 0 {
		reply.TransferEncoding = []string{"chunked"}
	}
	for _, k := range []string{"Content-Type", "ETag"} {
		if v := r.Header.Get(k); v != "" {
			reply.Header.Set(k, v)
		}
	}
	_ = reply.Write(w)
}

// A private control notification requests one new signed connection. The
// request stream travels in reverse. Session material stays inside Edge.
func (c *cloudBridge) serveCatalog(parent context.Context, b *InstBinding, a cloudAgent, nonce string) {
	ctx, cancel := context.WithTimeout(parent, 180*time.Second)
	defer cancel()
	conn, reader, _, err := c.handshake(ctx, b, a, "CATALOG", nonce)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	_ = conn.SetReadDeadline(time.Now().Add(8 * time.Second))
	in, err := http.ReadRequest(bufio.NewReader(io.LimitReader(reader, cloudCatalogMaxBody+32768)))
	if err != nil {
		catalogStatus(conn, 400)
		return
	}
	defer func() { _ = in.Body.Close() }()
	g := c.gw
	catalogOwner := a.InstanceID
	if b.cloud.shared {
		catalogOwner = b.AccountID
	}
	client := catalogClient(a, catalogOwner)
	out, err := catalogRequest(ctx, in, g.resourceURL, client)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	transport := g.APITransports[g.resourceURL]
	if transport == nil {
		catalogStatus(conn, 503)
		return
	}
	s, current, err := g.liveCloudGrant(ctx, b, true)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	if current.ImageID != a.ImageID || ctx.Err() != nil {
		catalogStatus(conn, 403)
		return
	}
	rewriteOutboundAPI(out, "127.0.0.1", s.AccessToken, newRequestID(), ensureTraceparent(out))
	// Only the authenticated cloud channel may attest an instance. Browser and device
	// proxies reject caller-supplied Auriga-Forwarded-* headers.
	out.Header.Set("Auriga-Forwarded-Catalog-Cloud", client)
	response, err := transport.RoundTrip(out)
	if err != nil {
		catalogStatus(conn, 503)
		return
	}
	defer func() { _ = response.Body.Close() }()
	catalogResponse(conn, response)
}
