package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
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
		cloudModelProblem(conn, code, "cloud_request")
		return
	}
	// The request body has been fully consumed. EOF or extra input signals
	// cancellation. Never let an abandoned stream keep consuming model quota.
	_ = conn.SetReadDeadline(time.Time{})
	go func() { _, _ = rd.ReadByte(); cancel() }()
	s, current, revision, err := g.liveCloudNetwork(ctx, b)
	if err != nil {
		code, _ := cloudStatus(err)
		cloudModelProblem(conn, code, "cloud_session")
		return
	}
	if current.ImageID != a.ImageID || ctx.Err() != nil {
		catalogStatus(conn, 403)
		return
	}
	rpcCtx, stopRPC, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		code, _ := cloudStatus(err)
		cloudModelProblem(conn, code, "cloud_identity")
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
		cloudModelProblem(conn, code, "cloud_ticket")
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
		cloudModelProblem(conn, code, cloudModelReason(resp.Body))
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

// Recognize only stable relay codes. Never copy arbitrary upstream messages,
// provider details, headers or problem fields into the worker.
func cloudModelReason(body io.Reader) string {
	const limit = 8192
	raw, err := io.ReadAll(io.LimitReader(body, limit+1))
	var problem struct {
		Code   string
		Error  struct{ Code string }
		Params struct{ Field string }
	}
	if err == nil && len(raw) <= limit && json.Unmarshal(raw, &problem) == nil {
		switch problem.Error.Code {
		case "context_length_exceeded", "provider_rejected_request", "invalid_request_error", "rate_limit_exceeded", "provider_timeout", "provider_unavailable":
			return problem.Error.Code
		}
		if problem.Code == "common.validation_failed" {
			switch problem.Params.Field {
			case "/max_tokens", "/max_completion_tokens":
				return "invalid_output_limit"
			case "/messages", "/tools":
				return "invalid_model_input"
			}
			return "model_validation_failed"
		}
	}
	return "model_gateway"
}

func cloudModelProblem(conn net.Conn, status int, reason string) {
	message := "模型服务请求失败"
	switch status {
	case 400:
		message = "模型请求参数未通过校验"
	case 401, 403:
		message = "模型访问被拒绝，请检查登录状态和模型权限"
	case 429:
		message = "模型请求过于频繁或额度不足"
	}
	switch reason {
	case "context_length_exceeded":
		message = "上下文超出模型限制，请压缩会话后重试"
	case "invalid_output_limit":
		message = "请检查模型的最大输出令牌数"
	case "invalid_model_input":
		message = "请检查模型的消息格式和工具参数"
	case "provider_rejected_request", "invalid_request_error":
		message = "上游模型拒绝了请求，请在中转日志中检查参数"
	}
	payload, _ := json.Marshal(map[string]any{"error": map[string]string{"code": reason, "message": message + " (" + reason + ")"}})
	writeCloudJSON(conn, status, payload)
}
