package main

import (
	"bufio"
	"context"
	"mime"
	"net"
	"net/http"
	"time"

	wv "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

// NETWORK carries exactly one request on a private, lease-bound reverse
// connection. Only Edge sees the short-lived AI credential. The credential
// belongs to the current actor, even on a shared maintenance/exclusive worker.
func (c *cloudBridge) serveCloudModel(parent context.Context, conn net.Conn, rd *bufio.Reader, in *http.Request, b *InstBinding, a cloudAgent) {
	ctx, cancel := context.WithTimeout(parent, 15*time.Minute)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	g := c.gw
	list := in.Method == http.MethodGet && in.URL.Path == "/ai/v1/models"
	chat := in.Method == http.MethodPost && in.URL.Path == "/ai/v1/chat/completions"
	if !list && !chat ||
		in.RequestURI != in.URL.Path || in.Header.Get("Expect") != "" || len(in.Header.Values("Authorization")) != 0 || len(in.Header.Values("Cookie")) != 0 || len(in.Header.Values("Origin")) != 0 || len(in.Header.Values("Referer")) != 0 {
		catalogStatus(conn, 403)
		return
	}
	if g.deviceURL == nil {
		catalogStatus(conn, 503)
		return
	}
	transport := g.APITransports[g.deviceURL]
	if transport == nil {
		transport = apiProxyTransport
	}
	out, err := cloudNetworkRequest(ctx, in, g.deviceURL)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	// The request body has been fully consumed. EOF or extra input signals
	// cancellation. Never let an abandoned stream keep consuming model quota.
	_ = conn.SetReadDeadline(time.Time{})
	go func() { _, _ = rd.ReadByte(); cancel() }()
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
	rpcCtx, stopRPC, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	token, err := g.Cloud.authority.IssueCloudModelToken(rpcCtx, &wv.IssueCloudModelTokenRequest{
		Actor:         cloudActor(s),
		Target:        a.target(),
		Revision:      revision,
		CloudDeviceId: cloudNetworkDevice(a, "model/"+s.AccountID+"/"+s.SessionID),
	})
	stopRPC()
	if err != nil {
		code, _ := cloudStatus(err)
		catalogStatus(conn, code)
		return
	}
	if token.GetAccessToken() == "" || !token.GetExpiresAt().IsValid() || !g.Now().Before(token.GetExpiresAt().AsTime()) {
		catalogStatus(conn, 503)
		return
	}
	if chat {
		out.Header.Set("Accept", "application/json, text/event-stream")
	}
	rewriteOutboundAPI(out, "127.0.0.1", token.GetAccessToken(), newRequestID(), ensureTraceparent(out))
	resp, err := transport.RoundTrip(out)
	if err != nil {
		catalogStatus(conn, 503)
		return
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != 200 {
		code := resp.StatusCode
		if code < 400 || code > 599 {
			code = 502
		}
		catalogStatus(conn, code)
		return
	}
	media, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	stream := media == "text/event-stream" && chat
	if err != nil || (media != "application/json" && !stream) {
		catalogStatus(conn, 502)
		return
	}
	// Reuse bounded streaming and interrupted-chunk handling, without forwarding
	// metadata from upstream or buffering SSE while waiting for the next event.
	if encoding := resp.Header.Get("Content-Encoding"); encoding != "" && encoding != "identity" {
		catalogStatus(conn, 502)
		return
	}
	resp.Header = http.Header{"Content-Type": {media}}
	catalogResponse(conn, resp)
}
