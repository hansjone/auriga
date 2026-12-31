package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"html"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// The browser cannot choose a deployment, account, session or maintenance
// context. Values in cloudAccess are frozen at issuance and checked again
// against the registry, the current session and the platform authority.
type cloudAccess struct {
	restart  atomic.Pointer[restartConfirmation]
	agent    cloudAgent
	site     cloudSite
	revision int64
	audience string
	shared   bool
}

type cloudGateway struct {
	root           string
	tickets        *MemoryTicketStore
	authority      workspacev1.CloudDshServiceClient
	sessionContext func(context.Context, string) (context.Context, context.CancelFunc, error)
	runtime        cloudRuntime
	entriesMu      sync.Mutex
	transitions    map[string]*cloudTransition
	changes        [64]sync.Mutex
}

type cloudTransition struct {
	lock sync.RWMutex
	refs int
}

// Register waiters before they try the lock. Only the exact virtual desktop
// being restarted may block. Retire idle entries, including invalid routes.
// Release after unlocking, never across an HTTP stream or WebSocket lifetime.
func (c *cloudGateway) entryLock(route string) (*sync.RWMutex, func()) {
	c.entriesMu.Lock()
	if c.transitions == nil {
		c.transitions = make(map[string]*cloudTransition)
	}
	entry := c.transitions[route]
	if entry == nil {
		entry = new(cloudTransition)
		c.transitions[route] = entry
	}
	entry.refs++
	c.entriesMu.Unlock()
	return &entry.lock, func() {
		c.entriesMu.Lock()
		defer c.entriesMu.Unlock()
		entry.refs--
		if entry.refs == 0 {
			delete(c.transitions, route)
		}
	}
}

var (
	cloudUUID           = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	cloudHash           = regexp.MustCompile(`^[0-9a-f]{64}$`)
	errCloudMissing     = errors.New("cloud agent not found")
	errCloudStale       = errors.New("cloud access changed")
	errCloudDenied      = errors.New("cloud session rejected")
	errCloudRequest     = errors.New("invalid agent request")
	errCloudUnavailable = errors.New("cloud agent unavailable")
	errCloudBusy        = errors.New("cloud client is still in use")
)

func cloudStatus(err error) (int, string) {
	code, name := 503, "common.unavailable"
	switch {
	case errors.Is(err, errCloudRequest), status.Code(err) == codes.InvalidArgument:
		code, name = 400, "common.validation_failed"
	case errors.Is(err, ErrSessionNotFound), errors.Is(err, errIAMUnauthenticated), status.Code(err) == codes.Unauthenticated:
		code, name = 401, "common.unauthenticated"
	case errors.Is(err, errCSRF), errors.Is(err, errCloudDenied), status.Code(err) == codes.PermissionDenied:
		code, name = 403, "common.forbidden"
		if status.Convert(err).Message() == "iam.step_up_required" {
			name = "iam.step_up_required"
		}
	case errors.Is(err, errCloudMissing), status.Code(err) == codes.NotFound:
		code, name = 404, "common.not_found"
	case errors.Is(err, errCloudStale), status.Code(err) == codes.FailedPrecondition:
		code, name = 412, "common.precondition_failed"
	case errors.Is(err, errCloudBusy):
		code, name = 409, "common.conflict"
	}
	return code, name
}
func cloudProblem(w http.ResponseWriter, r *http.Request, err error) {
	code, name := cloudStatus(err)
	w.Header().Set("Cache-Control", "no-store")
	writeProblem(w, problem(code, name, http.StatusText(code), "Agent access unavailable", requestID(r)))
}

func (g *Gateway) cloudRecoveryBody(b *InstBinding) string {
	// Use an existing, verified audience only. After a restart the route
	// alone cannot tell us whether this was a member or an administrator.
	if b != nil && b.cloud != nil {
		label, step := "返回门户", "在原助手上选择“进入工作台”。"
		link := g.cloudReturn(b.cloud)
		if b.cloud.audience == "admin" {
			// The usual instanceId action opens portal access settings. An
			// expired workspace only needs to identify its row in the list.
			link = g.cloudOrigins(b.cloud.site).admin + "/runtime/agents?recoverAgent=" + b.cloud.agent.InstanceID
			label, step = "返回管理台", "核对原 Agent，就绪后选择“打开管理界面”。"
		}
		return `<p><a href="` + html.EscapeString(link) + `">` + label + `</a>，` + step + `</p>`
	}
	portal := "回到原门户"
	// Only path deployments serve the portal at the same origin. Do not
	// infer a management URL, user or instance from a stale request.
	if g.Cfg.Access.Valid() && g.Cfg.InstanceParentDomain == "" && g.Cfg.Access.InstanceParentDomain() == "" {
		portal = `<a href="/">返回门户</a>`
	}
	return `<p>请选择之前使用的入口。此页不会自动重新连接或发送消息。</p><ul><li>成员请` + portal +
		`，找到原来的助手，选择“进入工作台”。</li><li>管理员请从原管理台进入“运行环境”，在同一台 Agent 上选择“打开管理界面”。</li></ul>` +
		`<p>找不到助手时，请刷新列表并联系管理员核对访问权限。</p>`
}

// Recovery returns to the original audience. A route ID alone never opens a client.
func (g *Gateway) cloudEntryProblem(w http.ResponseWriter, r *http.Request, path string, b *InstBinding, err error) {
	code, _ := cloudStatus(err)
	if code == 401 || code == 403 || code == 404 {
		if path == "/_auriga/health" {
			w.Header().Set(instanceEntryHeader, "cloud-expired")
		}
		if path == "/" && instanceNavigation(r) {
			body := g.cloudRecoveryBody(b)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.WriteHeader(code)
			_, _ = w.Write([]byte(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Auriga DSH · 访问已失效</title></head><body><main><h1>访问已失效</h1><p>网关更新、登录过期、访问权限变更，或在别处打开同一台 Agent，都可能让当前连接失效。</p>` + body + `</main></body></html>`))
			return
		}
	}
	cloudProblem(w, r, err)
}

func (c *cloudGateway) rpc(ctx context.Context, s *Session) (context.Context, context.CancelFunc, error) {
	if c.sessionContext == nil || c.authority == nil {
		return nil, nil, errCloudUnavailable
	}
	return c.sessionContext(ctx, s.TenantID)
}

func cloudActor(s *Session) *workspacev1.CloudActor {
	return &workspacev1.CloudActor{TenantId: s.TenantID, AccountId: s.AccountID, SessionId: s.SessionID, Audience: sessionAudience(s.Audience), SupportsShared: true}
}

func (a cloudAgent) target() *workspacev1.CloudTarget {
	return &workspacev1.CloudTarget{InstanceId: a.InstanceID, DeploymentId: a.DeploymentID}
}

func validCloudGrant(s *Session, g *workspacev1.CloudGrant) bool {
	if g == nil || g.Target == nil || !cloudUUID.MatchString(g.Target.InstanceId) || !cloudHash.MatchString(g.Target.DeploymentId) || g.Revision < 0 {
		return false
	}
	if g.MemberId != "" && (!cloudUUID.MatchString(g.MemberId) || g.Revision == 0) {
		return false
	}
	if g.AllUsers && (!g.MultiUser || s.Audience != "admin") {
		return false
	}
	if !g.MultiUser && len(g.SharedMemberIds) != 0 || g.MultiUser && g.Revision == 0 {
		return false
	}
	if s.Audience == "portal" {
		return g.MemberId != "" && g.MemberId == s.AccountID && len(g.SharedMemberIds) == 0
	}
	if s.Audience != "admin" || g.MultiUser && g.MemberId != "" {
		return false
	}
	seen := make(map[string]bool, len(g.SharedMemberIds))
	for _, member := range g.SharedMemberIds {
		if seen[member] || !cloudUUID.MatchString(member) {
			return false
		}
		seen[member] = true
	}
	return true
}

func (c *cloudGateway) check(ctx context.Context, s *Session, a cloudAgent) (*workspacev1.CloudGrant, error) {
	return c.checkGrant(ctx, s, a, 0)
}

func (c *cloudGateway) checkGrant(ctx context.Context, s *Session, a cloudAgent, catalogRevision int64) (*workspacev1.CloudGrant, error) {
	if s.TenantID != a.TenantID {
		return nil, errCloudMissing
	}
	call, cancel, err := c.rpc(ctx, s)
	if err != nil {
		return nil, err
	}
	defer cancel()
	reply, err := c.authority.CheckAccess(call, &workspacev1.CheckAccessRequest{Actor: cloudActor(s), Target: a.target(), CatalogRevision: catalogRevision})
	if err != nil {
		return nil, err
	}
	grant := reply.GetGrant()
	if !validCloudGrant(s, grant) || grant.Target.InstanceId != a.InstanceID || grant.Target.DeploymentId != a.DeploymentID {
		return nil, errCloudMissing
	}
	return grant, nil
}

func (a cloudAgent) version(revision int64) string {
	return fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "cloud/v1/%s/%s/%s/%d", a.TenantID, a.InstanceID, a.DeploymentID, revision)))
}

// Reserve a far-future UUIDv7 namespace for virtual browser origins. Even in
// path mode, simultaneous maintenance and personal tabs have disjoint cookies.
// The ID is routing information only; it never conveys access.
func (a *cloudAccess) route(account string) string {
	version := a.agent.version(a.revision)
	if a.audience == "admin" {
		version = a.agent.version(0)
	}
	sum := sha256.Sum256([]byte(version + "/" + a.audience + "/" + account))
	sum[0], sum[1], sum[2] = 0xff, 0xff, 0xa7
	sum[6] = 0x70 | sum[6]&0x0f
	sum[8] = 0x80 | sum[8]&0x3f
	return fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
}

func cloudRoute(id string) bool { return strings.HasPrefix(id, "ffffa7") && canonicalInstanceID(id) }

func (g *Gateway) cloudSession(r *http.Request, audience string) (*Session, string, error) {
	if !g.Cfg.Access.Valid() || len(r.Header.Values("Authorization")) > 0 || isUpgradeRequest(r) {
		return nil, "", errCloudDenied
	}
	entry, ok := r.Context().Value(accessEntryKey{}).(accessEntry)
	if !ok || entry.role != audience {
		return nil, "", errCloudDenied
	}
	secure := g.requestSecureCookies(r)
	raw, err := uniqueInstanceCookie(r, cookieName(secure, sessionCookieBase(audience)))
	if err != nil {
		return nil, "", ErrSessionNotFound
	}
	s, err := g.browserSession(r, raw, audience, r.Method == http.MethodGet)
	if err != nil {
		return nil, "", err
	}
	if !g.cloudSessionValid(s, audience) {
		return nil, "", ErrSessionNotFound
	}
	if r.Method == http.MethodPost {
		if !strictOrigin(r, entry) || len(r.Header.Values("X-Auriga-CSRF")) != 1 {
			return nil, "", errCloudDenied
		}
		if audience == "admin" && g.Cfg.Access.Mode() == "ip" {
			if g.AdminCSRF == nil {
				return nil, "", errCloudUnavailable
			}
			err = g.AdminCSRF.Verify(r.Context(), raw, r.Header.Get("X-Auriga-CSRF"), s, g.Now().UTC())
		} else {
			if _, e := uniqueInstanceCookie(r, cookieName(secure, csrfCookieBase())); e != nil {
				return nil, "", errCSRF
			}
			err = g.checkCSRF(r, s)
		}
		if err != nil {
			return nil, "", err
		}
	}
	return s, raw, nil
}

func (g *Gateway) cloudSessionValid(s *Session, audience string) bool {
	return s.Valid(g.Now().UTC(), audience) == nil && s.TenantID == g.Cfg.Access.TenantID() && cloudUUID.MatchString(s.TenantID) && cloudUUID.MatchString(s.AccountID) && cloudUUID.MatchString(s.SessionID) && !s.ExpiresAt.IsZero()
}

func (g *Gateway) liveCloud(ctx context.Context, b *InstBinding) (*Session, cloudAgent, error) {
	return g.liveCloudGrant(ctx, b, false)
}

func (g *Gateway) liveCloudGrant(ctx context.Context, b *InstBinding, catalog bool) (*Session, cloudAgent, error) {
	s, a, _, err := g.checkedCloudGrant(ctx, b, catalog)
	return s, a, err
}

// Maintenance bindings survive changes to the member list. Use the revision
// checked in this request, without changing the shared browser binding.
func (g *Gateway) liveCloudNetwork(ctx context.Context, b *InstBinding) (*Session, cloudAgent, int64, error) {
	return g.checkedCloudGrant(ctx, b, true)
}

func (g *Gateway) checkedCloudGrant(ctx context.Context, b *InstBinding, catalog bool) (*Session, cloudAgent, int64, error) {
	var zero cloudAgent
	if b == nil || b.cloud == nil || b.InstanceID != b.cloud.route(b.AccountID) || !g.Now().Before(b.ExpiresAt) {
		return nil, zero, 0, ErrSessionNotFound
	}
	s, err := g.boundSession(ctx, b.SessionKey, b.SessionID)
	if err != nil {
		return nil, zero, 0, err
	}
	if !g.cloudSessionValid(s, b.cloud.audience) || s.AccountID != b.AccountID || s.TenantID != b.TenantID {
		return nil, zero, 0, ErrSessionNotFound
	}
	a, err := g.Cloud.readAgent(b.cloud.agent.InstanceID, b.TenantID)
	if err != nil {
		return nil, zero, 0, err
	}
	if a.DeploymentID != b.cloud.agent.DeploymentID {
		return nil, zero, 0, errCloudMissing
	}
	var revision int64
	if catalog {
		if (s.Audience != "portal" && s.Audience != "admin") || (s.Audience == "portal" && b.cloud.revision <= 0) {
			return nil, zero, 0, errCloudDenied
		}
		if s.Audience == "portal" && !g.Now().Add(time.Minute).Before(s.AccessTokenExpiresAt) {
			revision = b.cloud.revision
		}
	}
	grant, err := g.Cloud.checkGrant(ctx, s, a, revision)
	if err != nil {
		return nil, zero, 0, err
	}
	if s.Audience != "admin" && (grant.Revision != b.cloud.revision || grant.MultiUser != b.cloud.shared) {
		return nil, zero, 0, errCloudMissing
	}
	if catalog {
		fresh, err := g.boundSession(ctx, b.SessionKey, b.SessionID)
		if err != nil || !sameSessionBinding(s, fresh) || !g.cloudSessionValid(fresh, s.Audience) ||
			!g.Now().Before(fresh.AccessTokenExpiresAt) || !g.Cloud.tickets.hasCloudSession(b) {
			return nil, zero, 0, ErrSessionNotFound
		}
		s = fresh
	}
	return s, a, grant.Revision, nil
}

// The absolute deadline and revocation fence never move. A foreground
// browser action may renew idle expiry. Read the projection without
// recording activity so neither a lease nor a socket keeps itself alive.
func (g *Gateway) attachCloudSession(parent context.Context, s *Session, b *InstBinding) (context.Context, context.CancelFunc, error) {
	ctx, stop, err := g.Conns.attachSession(parent, s, s.ExpiresAt)
	if err != nil || s.IdleExpiresAt.IsZero() || !s.IdleExpiresAt.Before(s.ExpiresAt) {
		return ctx, stop, err
	}
	go func() {
		timer := time.NewTimer(s.IdleExpiresAt.Sub(g.Now()))
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
				fresh, e := g.boundSession(ctx, b.SessionKey, b.SessionID)
				if e != nil || !sameSessionBinding(s, fresh) || !g.cloudSessionValid(fresh, s.Audience) {
					stop()
					return
				}
				if fresh.IdleExpiresAt.IsZero() || !fresh.IdleExpiresAt.Before(s.ExpiresAt) {
					return
				}
				timer.Reset(fresh.IdleExpiresAt.Sub(g.Now()))
			}
		}
	}()
	return ctx, stop, nil
}
