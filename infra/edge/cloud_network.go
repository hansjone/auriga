package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

const cloudNetworkMaxBody = 1 << 20

// Stable 1+N cloud message network device identity (ADR 0026):
// - main resident worker (admin / exclusive portal): scope = "default"
// - shared multi-user member worker: scope = accountId
func cloudNetworkDevice(a cloudAgent, scope string) string {
	sum := sha256.Sum256([]byte("auriga/network/v1/" + a.TenantID + "/" + a.InstanceID + "/" + a.DeploymentID + "/" + scope))
	sum[6] = sum[6]&15 | 0x80
	sum[8] = sum[8]&63 | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
}

func (g *Gateway) cloudNetworkReady() bool {
	return g.deviceURL != nil || (g.iamURL != nil && g.collabURL != nil)
}

func (g *Gateway) cloudNetworkUpstream(method, path string) (*url.URL, http.RoundTripper, bool) {
	switch {
	case method == http.MethodGet && path == "/api/iam/v1/network/systems":
		if g.iamURL == nil {
			return nil, nil, false
		}
		tr := g.IAMTransport
		if tr == nil && g.APITransports != nil {
			tr = g.APITransports[g.iamURL]
		}
		return g.iamURL, tr, tr != nil
	case method == http.MethodGet && (path == "/api/collab/v2/network/keys" ||
		path == "/api/collab/v2/network/keys/announcement" ||
		path == "/api/collab/v2/network/bootstrap/controls"),
		method == http.MethodPost && path == "/api/collab/v2/network/controls/receipts":
		if g.collabURL == nil || g.APITransports == nil {
			return nil, nil, false
		}
		tr := g.APITransports[g.collabURL]
		return g.collabURL, tr, tr != nil
	case method == http.MethodPost && path == "/api/ai/v1/network/submit":
		if g.networkSubmitURL == nil || g.APITransports == nil {
			return nil, nil, false
		}
		tr := g.APITransports[g.networkSubmitURL]
		return g.networkSubmitURL, tr, tr != nil
	default:
		return nil, nil, false
	}
}

// Reconstruct an approved message-network HTTP request strictly matching the
// platform API contract. Device-only IAM endpoints (/register, /tickets) require
// a dedicated IAM cloud-device token issuance contract and are not proxied with
// browser session tokens.
func cloudNetworkRequest(ctx context.Context, req *http.Request, root *url.URL) (*http.Request, error) {
	u := req.URL
	if root == nil || u.IsAbs() || u.Host != "" || u.RawPath != "" || len(u.RawQuery) > 2048 || u.ForceQuery ||
		len(req.TransferEncoding) != 0 || len(req.Trailer) != 0 || len(req.Header.Values("Content-Encoding")) != 0 || req.Header.Get("Upgrade") != "" {
		return nil, errCloudDenied
	}
	var raw []byte
	switch req.Method {
	case http.MethodGet:
		if req.ContentLength != 0 || (u.RawQuery != "" && u.Path != "/api/iam/v1/network/systems") {
			return nil, errCloudDenied
		}
	case http.MethodPost:
		if u.RawQuery != "" {
			return nil, errCloudDenied
		}
		limit := int64(cloudNetworkMaxBody)
		if u.Path == "/ai/v1/chat/completions" {
			limit = maxRelayChatBodyBytes
		}
		if req.ContentLength < 1 || req.ContentLength > limit {
			return nil, errCloudRequest
		}
		cts := req.Header.Values("Content-Type")
		if len(cts) != 1 {
			return nil, errCloudRequest
		}
		mediaType, _, err := mime.ParseMediaType(cts[0])
		if err != nil || mediaType != "application/json" {
			return nil, errCloudRequest
		}
		raw = make([]byte, req.ContentLength)
		if _, err = io.ReadFull(req.Body, raw); err != nil || !utf8.Valid(raw) {
			return nil, errCloudRequest
		}
		if u.Path == "/ai/v1/chat/completions" {
			if !json.Valid(raw) || bytes.TrimSpace(raw)[0] != '{' {
				return nil, errCloudRequest
			}
		} else if _, err := cloudObject(raw); err != nil {
			return nil, errCloudRequest
		}
	default:
		return nil, errCloudDenied
	}
	target := *root
	target.Path = strings.TrimRight(root.Path, "/") + u.Path
	target.RawPath = ""
	target.RawQuery = u.RawQuery
	out, err := http.NewRequestWithContext(ctx, req.Method, target.String(), bytes.NewReader(raw))
	if err != nil {
		return nil, errCloudRequest
	}
	out.Header.Set("Accept", "application/json")
	if req.Method == http.MethodPost {
		out.Header.Set("Content-Type", "application/json")
	}
	out.Header.Set("Accept-Encoding", "identity")
	return out, nil
}

func (c *cloudBridge) serveNetwork(parent context.Context, b *InstBinding, a cloudAgent, nonce string, releaseHTTP func(), wsSem chan struct{}) {
	httpReleased := false
	releaseOnce := func() {
		if !httpReleased {
			httpReleased = true
			if releaseHTTP != nil {
				releaseHTTP()
			}
		}
	}
	defer releaseOnce()

	ctx, cancel := context.WithTimeout(parent, 180*time.Second)
	defer cancel()
	conn, reader, _, err := c.handshake(ctx, b, a, "NETWORK", nonce)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	stopTimeout := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopTimeout()
	_ = conn.SetReadDeadline(time.Now().Add(8 * time.Second))
	in, err := http.ReadRequest(reader)
	if err != nil {
		catalogStatus(conn, 400)
		return
	}
	defer func() { _ = in.Body.Close() }()
	g := c.gw
	if in.Method == http.MethodGet && isUpgradeRequest(in) && g.networkWSS != nil && g.networkWSS.Match(in.URL.Path) {
		// Transfer from HTTP semaphore to dedicated WS semaphore and detach 180s timeout.
		stopTimeout()
		releaseOnce()
		if wsSem != nil {
			select {
			case wsSem <- struct{}{}:
				defer func() { <-wsSem }()
			default:
				catalogStatus(conn, http.StatusTooManyRequests)
				return
			}
		}
		c.serveNetworkWS(parent, conn, reader, in, b, a)
		return
	}
	if in.URL.Path == "/ai/v1/models" || in.URL.Path == "/ai/v1/chat/completions" {
		stopTimeout()
		c.serveCloudModel(parent, conn, reader, in, b, a)
		return
	}
	if isCloudNetworkIAMPath(in.Method, in.URL.Path) {
		c.serveNetworkIAMRPC(ctx, conn, in, b, a)
		return
	}
	root, transport, ok := g.cloudNetworkUpstream(in.Method, in.URL.Path)
	if !ok {
		catalogStatus(conn, 403)
		return
	}
	out, err := cloudNetworkRequest(ctx, in, root)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	s, current, revision, err := g.liveCloudNetwork(ctx, b)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	if current.ImageID != a.ImageID || ctx.Err() != nil {
		catalogStatus(conn, 403)
		return
	}
	bearer := s.AccessToken
	// The key endpoints require collab.msgnet.read, mapped from collab.use
	// only on the device JWT. Never forward a browser token for these calls.
	switch in.URL.Path {
	case "/api/collab/v2/network/bootstrap/controls":
		bearer = ""
	case "/api/ai/v1/network/submit", "/api/collab/v2/network/keys", "/api/collab/v2/network/keys/announcement":
		if g.Cloud == nil {
			catalogStatus(conn, 503)
			return
		}
		rpcCtx, cancelRPC, err := g.Cloud.rpc(ctx, s)
		if err != nil {
			code, _ := cloudStatus(err)
			catalogStatus(conn, code)
			return
		}
		tokResp, err := g.Cloud.authority.IssueCloudNetworkSubmitToken(rpcCtx, &workspacev1.IssueCloudNetworkSubmitTokenRequest{
			Actor:         cloudActor(s),
			Target:        a.target(),
			Revision:      revision,
			CloudDeviceId: cloudNetworkDevice(a, cloudNetworkScope(b)),
		})
		cancelRPC()
		if err != nil || tokResp.GetAccessToken() == "" {
			code, _ := cloudStatus(err)
			if err == nil {
				code = 503
			}
			catalogStatus(conn, code)
			return
		}
		bearer = tokResp.GetAccessToken()
	}
	rewriteOutboundAPI(out, "127.0.0.1", bearer, newRequestID(), ensureTraceparent(out))
	response, err := transport.RoundTrip(out)
	if err != nil {
		catalogStatus(conn, 503)
		return
	}
	defer func() { _ = response.Body.Close() }()
	catalogResponse(conn, response)
}

func isCloudNetworkIAMPath(method, path string) bool {
	return (method == http.MethodGet && path == "/api/iam/v1/network/config") ||
		(method == http.MethodPost && (path == "/api/iam/v1/network/register" || path == "/api/iam/v1/network/tickets"))
}

func cloudNetworkScope(b *InstBinding) string {
	if b != nil && b.cloud != nil && b.cloud.shared && b.cloud.audience == "portal" {
		return b.AccountID
	}
	return "default"
}

func readCloudJSONBody(req *http.Request) (map[string]json.RawMessage, error) {
	u := req.URL
	if u.IsAbs() || u.Host != "" || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery ||
		len(req.TransferEncoding) != 0 || len(req.Trailer) != 0 ||
		len(req.Header.Values("Content-Encoding")) != 0 || req.Header.Get("Upgrade") != "" {
		return nil, errCloudDenied
	}
	if req.ContentLength < 2 || req.ContentLength > cloudNetworkMaxBody {
		return nil, errCloudRequest
	}
	cts := req.Header.Values("Content-Type")
	if len(cts) != 1 {
		return nil, errCloudRequest
	}
	mediaType, _, err := mime.ParseMediaType(cts[0])
	if err != nil || mediaType != "application/json" {
		return nil, errCloudRequest
	}
	raw, err := io.ReadAll(io.LimitReader(req.Body, cloudNetworkMaxBody+1))
	if err != nil || int64(len(raw)) != req.ContentLength || !utf8.Valid(raw) {
		return nil, errCloudRequest
	}
	return cloudObject(raw)
}

func writeCloudJSON(conn net.Conn, status int, payload []byte) {
	if status < 200 || status > 599 {
		status = 500
	}
	header := fmt.Sprintf(
		"HTTP/1.1 %d %s\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: %d\r\nConnection: close\r\n\r\n",
		status, http.StatusText(status), len(payload),
	)
	_ = conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
	_, _ = conn.Write([]byte(header))
	if len(payload) > 0 {
		_, _ = conn.Write(payload)
	}
}

func (c *cloudBridge) serveNetworkIAMRPC(ctx context.Context, conn net.Conn, in *http.Request, b *InstBinding, a cloudAgent) {
	g := c.gw
	if g.Cloud == nil {
		catalogStatus(conn, 503)
		return
	}
	u := in.URL
	if u.IsAbs() || u.Host != "" || u.RawPath != "" || u.RawQuery != "" || u.ForceQuery ||
		len(in.TransferEncoding) != 0 || len(in.Trailer) != 0 ||
		len(in.Header.Values("Content-Encoding")) != 0 || in.Header.Get("Upgrade") != "" {
		catalogStatus(conn, 403)
		return
	}
	var body map[string]json.RawMessage
	if in.Method == http.MethodGet {
		if in.ContentLength != 0 {
			catalogStatus(conn, 403)
			return
		}
	} else {
		var err error
		body, err = readCloudJSONBody(in)
		if err != nil {
			code, _ := cloudStatus(err)
			catalogStatus(conn, code)
			return
		}
	}
	s, current, revision, err := g.liveCloudNetwork(ctx, b)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	if current.ImageID != a.ImageID || ctx.Err() != nil {
		catalogStatus(conn, 403)
		return
	}
	rpcCtx, cancel, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	defer cancel()

	deviceID := cloudNetworkDevice(a, cloudNetworkScope(b))
	switch in.URL.Path {
	case "/api/iam/v1/network/config":
		resp, err := g.Cloud.authority.ReadCloudNetworkConfig(rpcCtx, &workspacev1.ReadCloudNetworkConfigRequest{
			Actor:         cloudActor(s),
			Target:        a.target(),
			Revision:      revision,
			CloudDeviceId: deviceID,
		})
		if err != nil {
			code, _ := cloudStatus(err)
			catalogStatus(conn, code)
			return
		}
		if len(resp.GetNetworkConfigJson()) == 0 {
			catalogStatus(conn, 404)
			return
		}
		writeCloudJSON(conn, 200, resp.GetNetworkConfigJson())
	case "/api/iam/v1/network/register":
		if len(body) != 0 {
			catalogStatus(conn, 400)
			return
		}
		resp, err := g.Cloud.authority.RegisterCloudNetworkNode(rpcCtx, &workspacev1.RegisterCloudNetworkNodeRequest{
			Actor:         cloudActor(s),
			Target:        a.target(),
			Revision:      revision,
			CloudDeviceId: deviceID,
		})
		if err != nil {
			code, _ := cloudStatus(err)
			catalogStatus(conn, code)
			return
		}
		statusCode := 200
		if resp.GetCreated() {
			statusCode = 201
		}
		out, err := json.Marshal(map[string]any{
			"realm":         resp.GetRealm(),
			"node":          resp.GetNode(),
			"systemAddress": resp.GetSystemAddress(),
			"created":       resp.GetCreated(),
		})
		if err != nil {
			catalogStatus(conn, 500)
			return
		}
		writeCloudJSON(conn, statusCode, out)
	case "/api/iam/v1/network/tickets":
		nodeRaw, ok := body["node"]
		var node string
		if !ok || len(body) != 1 || json.Unmarshal(nodeRaw, &node) != nil || node == "" {
			catalogStatus(conn, 400)
			return
		}
		resp, err := g.Cloud.authority.PrepareCloudNetworkTicket(rpcCtx, &workspacev1.PrepareCloudNetworkTicketRequest{
			Actor:         cloudActor(s),
			Target:        a.target(),
			Revision:      revision,
			CloudDeviceId: deviceID,
			Node:          node,
		})
		if err != nil {
			code, _ := cloudStatus(err)
			catalogStatus(conn, code)
			return
		}
		if resp.GetExpiresAt() == nil || resp.GetConnectionExpiresAt() == nil {
			catalogStatus(conn, 503)
			return
		}
		out, err := json.Marshal(map[string]any{
			"ticket":              resp.GetTicket(),
			"realm":               resp.GetRealm(),
			"node":                resp.GetNode(),
			"audience":            resp.GetAudience(),
			"expiresAt":           resp.GetExpiresAt().AsTime().UTC().Format(time.RFC3339),
			"connectionExpiresAt": resp.GetConnectionExpiresAt().AsTime().UTC().Format(time.RFC3339),
		})
		if err != nil {
			catalogStatus(conn, 500)
			return
		}
		writeCloudJSON(conn, 200, out)
	default:
		catalogStatus(conn, 403)
	}
}

func buildCloudWSUpgradeBytes(in *http.Request, origin string) ([]byte, error) {
	u := in.URL
	if u.IsAbs() || u.Host != "" || u.RawPath != "" || len(u.RawQuery) > 2048 || u.ForceQuery ||
		in.ContentLength != 0 || len(in.TransferEncoding) != 0 || len(in.Trailer) != 0 {
		return nil, errCloudDenied
	}
	rebuilt := &http.Request{
		Method:     http.MethodGet,
		URL:        &url.URL{Path: u.Path, RawQuery: u.RawQuery},
		Proto:      "HTTP/1.1",
		ProtoMajor: 1,
		ProtoMinor: 1,
		Host:       "127.0.0.1",
		Header:     make(http.Header),
	}
	for _, h := range []string{"Upgrade", "Connection", "Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol"} {
		if vals := in.Header.Values(h); len(vals) == 1 {
			rebuilt.Header.Set(h, vals[0])
		}
	}
	rebuilt.Header.Set("Origin", origin)
	var buf bytes.Buffer
	if err := rebuilt.Write(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// Bridge a single NATS-over-WSS upgrade through g.networkWSS.ServeHTTP so
// concurrency limits, Origin checks, and heartbeat tracing are preserved.
func (c *cloudBridge) serveNetworkWS(parent context.Context, conn net.Conn, reader *bufio.Reader, in *http.Request, b *InstBinding, a cloudAgent) {
	g := c.gw
	if g.networkWSS == nil {
		catalogStatus(conn, 503)
		return
	}
	_, current, err := g.liveCloudGrant(parent, b, true)
	if err != nil || current.ImageID != a.ImageID || parent.Err() != nil {
		catalogStatus(conn, 403)
		return
	}
	wireReq, err := buildCloudWSUpgradeBytes(in, g.Cfg.Access.PortalURL())
	if err != nil {
		catalogStatus(conn, 403)
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	stopParent := context.AfterFunc(parent, func() { _ = conn.Close() })
	defer stopParent()

	// Preserve any bytes already buffered in reader beyond the HTTP upgrade headers.
	var buffered []byte
	if n := reader.Buffered(); n > 0 {
		buffered, _ = reader.Peek(n)
	}
	prefix := make([]byte, 0, len(wireReq)+len(buffered))
	prefix = append(prefix, wireReq...)
	prefix = append(prefix, buffered...)

	done := make(chan struct{})
	var doneOnce sync.Once
	finish := func() { doneOnce.Do(func() { close(done) }) }

	srv := &http.Server{
		BaseContext: func(net.Listener) context.Context { return parent },
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer finish()
			g.networkWSS.ServeHTTP(w, r)
		}),
	}
	ln := &singleConnListener{
		conn: conn,
		ch:   make(chan net.Conn, 1),
		done: done,
	}
	ln.ch <- &prefixedConn{Conn: conn, prefix: prefix, onClose: finish}
	close(ln.ch)
	_ = srv.Serve(ln)
	<-done
}

type singleConnListener struct {
	conn net.Conn
	ch   chan net.Conn
	done <-chan struct{}
}

func (l *singleConnListener) Accept() (net.Conn, error) {
	c, ok := <-l.ch
	if ok {
		return c, nil
	}
	<-l.done
	return nil, net.ErrClosed
}
func (l *singleConnListener) Close() error   { return nil }
func (l *singleConnListener) Addr() net.Addr { return l.conn.LocalAddr() }

type prefixedConn struct {
	net.Conn
	prefix  []byte
	onClose func()
}

func (p *prefixedConn) Read(b []byte) (int, error) {
	if len(p.prefix) > 0 {
		n := copy(b, p.prefix)
		p.prefix = p.prefix[n:]
		return n, nil
	}
	return p.Conn.Read(b)
}

func (p *prefixedConn) Close() error {
	if p.onClose != nil {
		p.onClose()
	}
	return p.Conn.Close()
}
