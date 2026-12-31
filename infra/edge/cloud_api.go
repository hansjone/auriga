package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

const cloudAdminAPI = "/api/workspace/v1/admin/agents"
const cloudMemberAPI = "/api/workspace/v1/me/agents"
const cloudExchange = "/_auriga/cloud-ticket"

// Never include name metadata in the version used for active sessions.
func (a cloudAgent) nameVersion(revision int64) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("cloud/name/v1/"+a.version(revision))))
}

func validDisplayName(name string) bool {
	return name != "" && name == strings.TrimSpace(name) && utf8.RuneCountInString(name) <= 64 &&
		strings.IndexFunc(name, func(r rune) bool { return !unicode.IsPrint(r) || r == utf8.RuneError }) < 0
}

func cloudDisplayName(deployment, alias, mode string) string {
	if alias != "" {
		return alias
	}
	// Preserve intentional deployment names. Only replace the legacy default.
	if strings.EqualFold(deployment, "ToolBox-Agent-01") {
		if mode == "personal" {
			return "我的助手"
		}
		return "通用助手"
	}
	return deployment
}

func (g *Gateway) setCloudAccess(ctx context.Context, s *Session, agent cloudAgent, grant *workspacev1.CloudGrant, member string) (*workspacev1.CloudGrant, error) {
	if grant.MultiUser {
		return nil, errCloudStale
	}
	call, cancel, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		return nil, err
	}
	defer cancel()
	result, err := g.Cloud.authority.SetAccess(call, &workspacev1.SetAccessRequest{Actor: cloudActor(s), Target: agent.target(), ExpectedRevision: grant.Revision, MemberId: member})
	if err != nil {
		return nil, err
	}
	next := result.GetGrant()
	if !validCloudGrant(s, next) || next.MultiUser || next.MemberId != member || next.Target.InstanceId != agent.InstanceID || next.Target.DeploymentId != agent.DeploymentID || next.Revision <= grant.Revision {
		return nil, errCloudUnavailable
	}
	return next, nil
}

func cloudAPIPath(path string) bool {
	return path == cloudAdminAPI || strings.HasPrefix(path, cloudAdminAPI+"/") || path == cloudMemberAPI || strings.HasPrefix(path, cloudMemberAPI+"/")
}

func cloudJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_ = json.NewEncoder(w).Encode(v)
}

// Each supported request is a small flat object. Reject duplicate or extra
// keys, and distinguish an explicit null revocation from an omitted member.
func cloudBody(r *http.Request, allowed ...string) (map[string]json.RawMessage, error) {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if len(r.Header.Values("Content-Type")) != 1 || err != nil || media != "application/json" || r.Body == nil || len(r.Header.Values("Content-Encoding")) != 0 {
		return nil, errCloudRequest
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 4097))
	if err != nil || len(raw) > 4096 {
		return nil, errCloudRequest
	}
	fields, err := cloudObject(raw)
	if err != nil || len(fields) != len(allowed) {
		return nil, errCloudRequest
	}
	for _, k := range allowed {
		if fields[k] == nil {
			return nil, errCloudRequest
		}
	}
	return fields, nil
}

func cloudObject(raw []byte) (map[string]json.RawMessage, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return nil, errCloudRequest
	}
	fields := map[string]json.RawMessage{}
	for d.More() {
		token, err := d.Token()
		key, ok := token.(string)
		if err != nil || !ok || fields[key] != nil {
			return nil, errCloudRequest
		}
		var value json.RawMessage
		if d.Decode(&value) != nil {
			return nil, errCloudRequest
		}
		fields[key] = value
	}
	if tok, err := d.Token(); err != nil || tok != json.Delim('}') || d.Decode(new(any)) != io.EOF {
		return nil, errCloudRequest
	}
	return fields, nil
}

func (g *Gateway) serveCloudAPI(w http.ResponseWriter, r *http.Request, path, audience string) {
	fail := func(err error) { cloudProblem(w, r, err) }
	base, want := cloudMemberAPI, "portal"
	if strings.HasPrefix(path, cloudAdminAPI) {
		base, want = cloudAdminAPI, "admin"
	}
	if audience != want {
		fail(errCloudDenied)
		return
	}
	if !g.cloudSameSite() {
		fail(errCloudUnavailable)
		return
	}
	if r.URL.EscapedPath() != path || r.URL.RawQuery != "" || r.URL.ForceQuery {
		fail(errCloudRequest)
		return
	}
	s, raw, err := g.cloudSession(r, want)
	if err != nil {
		fail(err)
		return
	}
	if path == base && r.Method == http.MethodGet {
		cards, err := g.Cloud.list(r.Context(), s)
		if err != nil {
			fail(err)
			return
		}
		if _, err = g.touchBrowserSession(r.Context(), raw, s); err != nil {
			fail(err)
			return
		}
		cloudJSON(w, map[string]any{"items": cards})
		return
	}
	id, op, ok := strings.Cut(strings.TrimPrefix(path, base+"/"), "/")
	if !ok || !cloudUUID.MatchString(id) || r.Method != http.MethodPost || op != "open" && (want != "admin" || op != "name" && op != "access" && op != "members" && op != "sharing" && op != "restart") {
		fail(errCloudMissing)
		return
	}
	versionKey := "accessVersion"
	keys := []string{versionKey}
	if op == "name" {
		versionKey = "nameVersion"
		keys = []string{versionKey, "name"}
	}
	if op == "access" || op == "members" {
		keys = append(keys, "memberId")
	}
	if op == "sharing" || op == "members" {
		keys = append(keys, "action")
	}
	body, err := cloudBody(r, keys...)
	if err != nil {
		fail(err)
		return
	}
	var version, member, action, name string
	if op == "name" {
		if json.Unmarshal(body["name"], &name) != nil || !validDisplayName(name) {
			fail(errCloudRequest)
			return
		}
	}
	if json.Unmarshal(body[versionKey], &version) != nil || !cloudHash.MatchString(version) {
		fail(errCloudRequest)
		return
	}
	if op == "members" || op == "access" && !bytes.Equal(body["memberId"], []byte("null")) {
		if json.Unmarshal(body["memberId"], &member) != nil || !cloudUUID.MatchString(member) {
			fail(errCloudRequest)
			return
		}
	}
	if op == "sharing" || op == "members" {
		if json.Unmarshal(body["action"], &action) != nil || !cloudAction(op, action) {
			fail(errCloudRequest)
			return
		}
	}
	// Order local network stops and explicit resumes with access writes.
	// The database revision remains authoritative across different Edges.
	if op != "open" {
		lock := &g.Cloud.changes[sha256.Sum256([]byte(id))[0]%64]
		if op == "restart" {
			if !lock.TryLock() {
				fail(errCloudBusy)
				return
			}
		} else {
			lock.Lock()
		}
		defer lock.Unlock()
	}
	agent, err := g.Cloud.readAgent(id, s.TenantID)
	if err != nil {
		fail(err)
		return
	}
	grant, err := g.Cloud.check(r.Context(), s, agent)
	if err != nil {
		fail(err)
		return
	}
	expected := agent.version(grant.Revision)
	if op == "name" {
		expected = agent.nameVersion(grant.NameRevision)
	}
	if version != expected {
		fail(errCloudStale)
		return
	}
	s, err = g.touchBrowserSession(r.Context(), raw, s)
	if err != nil {
		fail(err)
		return
	}
	if !g.cloudSessionValid(s, want) {
		fail(ErrSessionNotFound)
		return
	}
	if op == "restart" {
		// A console command is not a maintenance login. Acquiring a main
		// lease here would evict the current owner before confirmation.
		access := &cloudAccess{agent: agent, audience: "admin", revision: grant.Revision}
		b := &InstBinding{cloud: access, AccountID: s.AccountID, TenantID: s.TenantID, SessionID: s.SessionID, InstanceID: access.route(s.AccountID)}
		if err := g.Cloud.runtime.restart(r.Context(), b, agent); err != nil {
			fail(err)
			return
		}
		cloudJSON(w, map[string]bool{"restarted": true})
		return
	}
	if op == "name" {
		call, cancel, err := g.Cloud.rpc(r.Context(), s)
		if err != nil {
			fail(err)
			return
		}
		defer cancel()
		_, err = g.Cloud.authority.RenameAgent(call, &workspacev1.RenameAgentRequest{
			Actor: cloudActor(s), Target: agent.target(), ExpectedNameRevision: grant.NameRevision, Name: name,
		})
		if err != nil {
			fail(err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if op == "sharing" || op == "members" {
		next, err := g.changeSharing(r.Context(), s, HashCookie(raw), agent, grant, action, member)
		if err != nil {
			fail(err)
			return
		}
		cloudJSON(w, map[string]string{"accessVersion": agent.version(next.Revision)})
		return
	}
	if op == "access" {
		next, err := g.setCloudAccess(r.Context(), s, agent, grant, member)
		if err != nil {
			fail(err)
			return
		}
		cloudJSON(w, map[string]string{"accessVersion": agent.version(next.Revision)})
		return
	}
	shared := want == "portal" && grant.MultiUser
	if !g.Cloud.runtime.probe(r.Context(), agent).available(want, shared) {
		fail(errCloudUnavailable)
		return
	}
	a := &cloudAccess{agent: agent, revision: grant.Revision, audience: want, shared: shared, site: requestCloudSite(r.Context())}
	route := a.route(s.AccountID)
	target := g.instanceTarget(r, route)
	if target.Mount == "" || target.Origin == "" {
		fail(errCloudUnavailable)
		return
	}
	// Exchange only by JSON POST from this exact origin. Never put a ticket in a URL.
	// cloudSession has already verified the installed audience, Origin and
	// CSRF. Bind the exchange to the exact browser site as well as the
	// installation target. Never derive a destination from a submitted URL.
	from, destination := r.Header.Get("Origin"), target.Origin
	if a.site.portal != "" {
		from, destination = a.site.origin(want), a.site.portal
	}
	ticket, err := g.Cloud.tickets.issue(a, s.SessionID, HashCookie(raw), s.AccountID, s.TenantID, route, HashCookie(from), 60*time.Second, s.ExpiresAt, target)
	if err != nil {
		fail(err)
		return
	}
	cloudJSON(w, map[string]any{"ticket": ticket.FlowID + "." + ticket.Token, "expiresAt": ticket.ExpiresAt.Unix(), "exchangeUrl": destination + target.Mount + strings.TrimPrefix(cloudExchange, "/")})
}

// Only this exact JSON ticket endpoint has its own cross-origin checks.
// Never loosen normal portal, admin or DSH write protection.
func (g *Gateway) cloudTicketRequest(r *http.Request) bool {
	if g.Cloud == nil || r.Method != http.MethodPost || r.URL.Path != r.URL.EscapedPath() || r.URL.ForceQuery || r.URL.RawQuery != "" {
		return false
	}
	if g.Cfg.InstanceParentDomain != "" {
		id, ok := g.instanceIDFromHost(requestHost(r))
		return ok && cloudRoute(id) && r.URL.Path == cloudExchange
	}
	id, tail, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, "/i/"), "/")
	return strings.HasPrefix(r.URL.Path, "/i/") && ok && cloudRoute(id) && "/"+tail == cloudExchange
}

func (g *Gateway) exchangeCloud(w http.ResponseWriter, r *http.Request, id string, target InstanceTarget) {
	site := requestCloudSite(r.Context())
	stage := "request"
	fail := func(err error) {
		if site.portal != "" && g.Log != nil {
			code, _ := cloudStatus(err)
			// Record only fixed stages, never the target, headers or request body.
			g.Log.WarnContext(r.Context(), "Cloud entry exchange rejected", "stage", stage, "status", code, "preflight", r.Method == http.MethodOptions)
		}
		cloudProblem(w, r, err)
	}
	if !g.cloudSameSite() {
		fail(errCloudUnavailable)
		return
	}
	if r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.EscapedPath() != target.Mount+strings.TrimPrefix(cloudExchange, "/") || len(r.Header.Values("Origin")) != 1 || isUpgradeRequest(r) {
		fail(errCloudDenied)
		return
	}
	stage = "origin"
	origin := r.Header.Get("Origin")
	origins := g.cloudOrigins(site)
	adminOrigin, portalOrigin := origins.admin, origins.portal
	if origin == adminOrigin || origin == portalOrigin {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Credentials", "true")
	} else if site.portal != "" && r.Method == http.MethodPost && origin == target.Origin &&
		len(r.Header.Values("Sec-Fetch-Site")) == 1 && r.Header.Get("Sec-Fetch-Site") == "same-origin" {
		// A trusted TLS bridge may translate only the exact same-origin
		// portal POST to its installed authority. This is not a CORS grant.
		origin = portalOrigin
	} else {
		fail(errCloudDenied)
		return
	}
	w.Header().Add("Vary", "Origin")
	w.Header().Set("Cache-Control", "no-store")
	stage = "protocol"
	if r.Method == http.MethodOptions {
		if len(r.Header.Values("Access-Control-Request-Method")) != 1 || r.Header.Get("Access-Control-Request-Method") != "POST" || len(r.Header.Values("Access-Control-Request-Headers")) != 1 || !strings.EqualFold(strings.TrimSpace(r.Header.Get("Access-Control-Request-Headers")), "content-type") {
			fail(errCloudDenied)
			return
		}
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "POST")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		fail(errCloudDenied)
		return
	}
	fields, err := cloudBody(r, "ticket")
	var raw string
	if err != nil || json.Unmarshal(fields["ticket"], &raw) != nil {
		fail(errCloudRequest)
		return
	}
	flow, token, ok := strings.Cut(raw, ".")
	if !ok || !validOpenFlow(flow) || len(token) != 32 {
		fail(errCloudRequest)
		return
	}
	lock, release := g.Cloud.entryLock(id)
	defer release()
	lock.Lock()
	defer lock.Unlock()
	stage = "binding"
	t, err := g.Cloud.tickets.Redeem(token, flow)
	if err != nil || t.cloud == nil || t.cloud.site != site || t.OriginHash != HashCookie(origin) || t.InstanceID != id || t.Target != target ||
		t.cloud.audience == "admin" && origin != adminOrigin || t.cloud.audience == "portal" && origin != portalOrigin {
		fail(errCloudDenied)
		return
	}
	b := &InstBinding{cloud: t.cloud, SessionID: t.SessionID, SessionKey: t.SessionKey, AccountID: t.AccountID, TenantID: t.TenantID, InstanceID: id, Target: target, ExpiresAt: t.SessionExpiresAt}
	stage = "authorization"
	s, agent, err := g.liveCloud(r.Context(), b)
	if err != nil {
		fail(err)
		return
	}
	stage = "activation"
	if err = g.Cloud.runtime.activate(r.Context(), b, agent); err != nil {
		fail(err)
		return
	}
	stage = "session"
	if _, _, err = g.liveCloud(r.Context(), b); err != nil {
		fail(err)
		return
	}
	binding, err := g.Cloud.tickets.bind(t.cloud, t.SessionID, t.SessionKey, t.AccountID, t.TenantID, id, s.ExpiresAt, target)
	if err != nil {
		fail(err)
		return
	}
	setInstanceCookie(w, site.portal != "" || g.requestSecureCookies(r), binding.CookieRaw, 0, target.Mount)
	w.WriteHeader(http.StatusNoContent)
}
