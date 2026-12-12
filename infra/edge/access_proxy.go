package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const adminCSRFBootstrapPath = "/api/iam/v1/admin/session/csrf-tokens"

var loginTransactionPath = regexp.MustCompile(`^/api/iam/v1/login/transactions/[0-9a-fA-F-]+(?:/advance|/events)?$`)
var loginCallbackPath = regexp.MustCompile(`^/api/iam/v1/login/callback/[0-9a-fA-F-]+$`)
var invitationPreviewPath = regexp.MustCompile(`^/api/org/v1/invitations/preview/[^/]+$`)
var uacAdminProviderPath = regexp.MustCompile(`^/api/iam/v1/admin/providers/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/uac(?:/diagnostics)?$`)
var placementSwitchCreatePath = regexp.MustCompile(`^/api/workspace/v1/admin/members/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/placement-switches$`)
var placementSwitchReadPath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-switches/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

const placementUUID = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`

var placementUUIDPattern = regexp.MustCompile(`^` + placementUUID + `$`)
var placementMemberReadPath = regexp.MustCompile(`^/api/workspace/v1/admin/members/` + placementUUID + `/placement$`)
var placementEntitlementPath = regexp.MustCompile(`^/api/workspace/v1/admin/members/` + placementUUID + `/dedicated-entitlement$`)
var placementSwitchLookupPath = regexp.MustCompile(`^/api/workspace/v1/admin/members/` + placementUUID + `/placement-switches/lookup$`)
var placementRebuildReadPath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-rebuild-plans/` + placementUUID + `$`)
var placementRebuildStartPath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-rebuild-plans/` + placementUUID + `/start$`)
var placementLegacyArchivePath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-rebuild-plans/` + placementUUID + `/operations/` + placementUUID + `/archive-copy$`)
var emptySharedPoolRecoveryPath = regexp.MustCompile(`^/api/workspace/v1/admin/shared-pools/` + placementUUID + `/recover-empty$`)
var placementLegacyActionPath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-rebuild-plans/` + placementUUID + `/operations/` + placementUUID + `/(fresh-shared|confirm-legacy-purge)$`)
var placementRebuildProgressPath = regexp.MustCompile(`^/api/workspace/v1/admin/placement-rebuild-plans/` + placementUUID + `/progress$`)

func parseDecimalInt(raw string) (int, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, false
	}
	return n, true
}

func validPlacementCandidatesQuery(raw string) bool {
	if raw == "" {
		return true
	}
	if strings.ContainsRune(raw, ';') {
		return false
	}
	seen := make(map[string]struct{}, 4)
	for _, part := range strings.Split(raw, "&") {
		if part == "" {
			return false
		}
		key, rawVal, ok := strings.Cut(part, "=")
		if !ok || key == "" {
			return false
		}
		if _, dup := seen[key]; dup {
			return false
		}
		seen[key] = struct{}{}
		switch key {
		case "q":
			val, err := url.QueryUnescape(rawVal)
			if err != nil || !utf8.ValidString(val) || utf8.RuneCountInString(val) > 256 {
				return false
			}
			for _, ch := range val {
				if ch < 0x20 || ch == 0x7f {
					return false
				}
			}
		case "limit":
			n, ok := parseDecimalInt(rawVal)
			if !ok || n < 1 || n > 200 {
				return false
			}
		case "offset":
			n, ok := parseDecimalInt(rawVal)
			if !ok || n < 0 || n > math.MaxInt32 {
				return false
			}
		case "memberId":
			if !placementUUIDPattern.MatchString(rawVal) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// Only these W endpoints revalidate the actual browser cookie and trusted
// entry metadata. Other component proxies retain their ordinary JWT boundary.
func placementBrowserOperation(r *http.Request) bool {
	if r.URL.EscapedPath() != r.URL.Path || r.URL.ForceQuery {
		return false
	}
	if r.Method == http.MethodGet && r.URL.Path == "/api/workspace/v1/admin/placement-migration-candidates" {
		return validPlacementCandidatesQuery(r.URL.RawQuery)
	}
	if r.URL.RawQuery != "" {
		return false
	}
	switch r.Method {
	case http.MethodGet:
		return r.URL.Path == "/api/workspace/v1/me/placement" ||
			r.URL.Path == "/api/workspace/v1/admin/headquarters/access" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-capacity" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-capacity-status" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-maintenance-impacts" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-rebuild-plans" ||
			placementSwitchReadPath.MatchString(r.URL.Path) || placementMemberReadPath.MatchString(r.URL.Path) ||
			placementSwitchLookupPath.MatchString(r.URL.Path) || placementRebuildReadPath.MatchString(r.URL.Path) ||
			placementRebuildProgressPath.MatchString(r.URL.Path) || placementLegacyArchivePath.MatchString(r.URL.Path)
	case http.MethodPost:
		return r.URL.Path == "/api/workspace/v1/me/placement/open" ||
			r.URL.Path == "/api/workspace/v1/admin/headquarters/open" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-rebuild-plans" ||
			r.URL.Path == "/api/workspace/v1/admin/placement-rebuild-plans/preflight" ||
			placementSwitchCreatePath.MatchString(r.URL.Path) || placementRebuildStartPath.MatchString(r.URL.Path) ||
			placementLegacyArchivePath.MatchString(r.URL.Path) || placementLegacyActionPath.MatchString(r.URL.Path) ||
			emptySharedPoolRecoveryPath.MatchString(r.URL.Path)
	case http.MethodPut:
		return placementEntitlementPath.MatchString(r.URL.Path) || placementRebuildReadPath.MatchString(r.URL.Path)
	default:
		return false
	}
}

func uacAdminBrowserOperation(r *http.Request) bool {
	if r.URL.EscapedPath() != r.URL.Path {
		return false
	}
	switch r.Method {
	case http.MethodGet, http.MethodPut:
		return uacAdminProviderPath.MatchString(r.URL.Path)
	case http.MethodPost:
		return r.URL.Path == "/api/iam/v1/admin/uac/diagnostic-bundles"
	}
	return false
}

func loginOperation(r *http.Request) bool {
	p := r.URL.Path
	if uacLoginOperation(r) {
		return true
	}
	if p == "/api/iam/v1/login/providers" {
		return r.Method == "GET"
	}
	if p == "/api/iam/v1/login/transactions" {
		return r.Method == "POST"
	}
	if loginCallbackPath.MatchString(p) {
		return r.Method == "GET" || r.Method == "POST"
	}
	if !loginTransactionPath.MatchString(p) {
		return false
	}
	if strings.HasSuffix(p, "/advance") {
		return r.Method == "POST"
	}
	if strings.HasSuffix(p, "/events") {
		return r.Method == "GET"
	}
	return r.Method == "GET" || r.Method == "DELETE"
}

func protocolOperation(r *http.Request) bool {
	switch r.URL.Path {
	case "/.well-known/openid-configuration", "/oauth2/jwks", "/userinfo":
		return r.Method == "GET"
	case "/oauth2/token", "/oauth2/device_authorization", "/oauth2/revoke":
		return r.Method == "POST"
	case "/oauth2/authorize":
		return r.Method == "GET" || r.Method == "POST"
	}
	return false
}

func singleCookie(r *http.Request, name string) (string, bool) {
	value, count := "", 0
	for _, c := range r.Cookies() {
		if c.Name == name {
			value = c.Value
			count++
		}
	}
	return value, count == 1 && value != ""
}

func (g *Gateway) proxyAccessAPI(w http.ResponseWriter, r *http.Request, target *url.URL, audience, clientIP, rid string) {
	fail := func(status int, code string) {
		writeProblem(w, problem(status, code, http.StatusText(status), "request rejected", rid))
	}
	unavailable := func(reason string) {
		if g.Log != nil {
			g.Log.WarnContext(r.Context(), "Access API request rejected", "reason", reason, "requestId", rid)
		}
		fail(503, "common.unavailable")
	}
	e, ok := r.Context().Value(accessEntryKey{}).(accessEntry)
	if !ok {
		fail(403, "common.forbidden")
		return
	}
	iam := target == g.iamURL
	placement := target == g.workspaceURL && placementBrowserOperation(r)
	if r.URL.Path == "/api/iam/v1/login/uac/sso" && audience != "portal" {
		fail(403, "common.forbidden")
		return
	}
	if r.URL.Path == "/oauth2/revoke" && (r.Method != http.MethodPost || audience != "portal") {
		fail(403, "common.forbidden")
		return
	}
	bootstrap := r.Method == "POST" && r.URL.Path == adminCSRFBootstrapPath
	ipAdmin := g.Cfg.Access.Mode() == "ip" && audience == "admin"
	if r.URL.Path == adminCSRFBootstrapPath && (!bootstrap || !ipAdmin) {
		fail(403, "common.forbidden")
		return
	}
	if ipAdmin && r.URL.Path == "/oauth2/authorize" {
		fail(403, "common.forbidden")
		return
	}
	preview := target == g.orgURL && r.Method == http.MethodGet && invitationPreviewPath.MatchString(r.URL.Path)
	// A second decoder upstream must not turn an anonymous code into separators or dot segments.
	if preview && strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%25") {
		fail(http.StatusBadRequest, "edge.bad_path")
		return
	}
	desktop := target == g.resourceURL && desktopPublicRead(r)
	publicControl := target == g.collabURL && networkPublicControlRead(r)
	public := desktop || preview || publicControl || iam && (loginOperation(r) || protocolOperation(r))
	raw, cookieOK := singleCookie(r, cookieName(e.scheme == "https", sessionCookieBase(audience)))
	count := 0
	for _, cookie := range r.Cookies() {
		if cookie.Name == cookieName(e.scheme == "https", sessionCookieBase(audience)) {
			count++
		}
	}
	if count > 1 {
		fail(400, "common.validation_failed")
		return
	}
	var sess *Session
	// Invitation previews are anonymous even when the browser has a session.
	if cookieOK && !preview && !desktop && !publicControl {
		loaded, err := g.browserSession(r, raw, audience, !public && r.Method == http.MethodGet)
		if err != nil && !errors.Is(err, ErrSessionNotFound) && !errors.Is(err, errIAMUnauthenticated) && !public {
			unavailable("browser_session_unavailable")
			return
		}
		if err == nil && loaded.Valid(g.Now().UTC(), audience) == nil && loaded.TenantID == g.Cfg.Access.TenantID() {
			sess = loaded
		}
	}
	auth := r.Header.Get("Authorization")
	clientBearer := !desktop && strings.HasPrefix(auth, "Bearer ") && len(auth) > len("Bearer ")
	if bootstrap && sess == nil {
		fail(401, "common.unauthenticated")
		return
	}
	if !opsDownloadFormCSRF(w, r) {
		fail(403, "common.forbidden")
		return
	}
	// Cookie present but session gone (revoke/idle/absolute): reject. Device
	// Bearers without a cookie still forward. A client-held JWT that carries
	// sid is a browser session ticket and must not outlive the authoritative
	// cookie session—reject it when no live session is loaded.
	if !public && sess == nil && (!clientBearer || cookieOK || ipAdmin && isWriteMethod(r.Method)) {
		fail(401, "common.unauthenticated")
		return
	}
	if !public && sess == nil && clientBearer {
		rawBearer := strings.TrimPrefix(auth, "Bearer ")
		if accessTokenHasSID(rawBearer) {
			fail(401, "common.unauthenticated")
			return
		}
	}
	if bootstrap {
		contentType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || len(r.Header.Values("Content-Type")) != 1 || contentType != "application/json" || len(r.Header.Values("X-Auriga-CSRF-Bootstrap")) != 1 || r.Header.Get("X-Auriga-CSRF-Bootstrap") != "admin-session-v1" || !strictOrigin(r, e) {
			fail(403, "common.forbidden")
			return
		}
	} else if sess != nil && isWriteMethod(r.Method) && !public {
		if ipAdmin {
			if g.AdminCSRF == nil {
				unavailable("admin_csrf_verifier_unavailable")
				return
			}
			if len(r.Header.Values("X-Auriga-CSRF")) != 1 {
				fail(403, "common.forbidden")
				return
			}
			err := g.AdminCSRF.Verify(r.Context(), raw, r.Header.Get("X-Auriga-CSRF"), sess, g.Now().UTC())
			if err != nil {
				switch {
				case errors.Is(err, errIAMUnauthenticated):
					fail(401, "common.unauthenticated")
				case errors.Is(err, errCSRF):
					fail(403, "common.forbidden")
				default:
					unavailable("admin_csrf_rpc_unavailable")
				}
				return
			}
		} else {
			count := 0
			for _, cookie := range r.Cookies() {
				if cookie.Name == cookieName(e.scheme == "https", csrfCookieBase()) {
					count++
				}
			}
			if count > 1 {
				fail(400, "common.validation_failed")
				return
			}
			if len(r.Header.Values("X-Auriga-CSRF")) != 1 || g.checkCSRF(r, sess) != nil {
				fail(403, "common.forbidden")
				return
			}
		}
	}
	if iam && g.IAMTransport == nil {
		unavailable("iam_transport_unavailable")
		return
	}
	selectedCookies, err := g.iamCookies(r, e, bootstrap, iam && sess != nil)
	if err != nil {
		fail(400, "common.validation_failed")
		return
	}
	bearer := ""
	if sess != nil {
		bearer = sess.AccessToken
	} else if clientBearer {
		bearer = strings.TrimPrefix(auth, "Bearer ")
	}
	loginWrite := loginOperation(r) && isWriteMethod(r.Method) && !loginCallbackPath.MatchString(r.URL.Path)
	if public && !loginWrite {
		bearer = ""
	}
	if r.Body != nil && r.Body != http.NoBody {
		limit := int64(maxAPIBodyBytes)
		if target == g.resourceURL && r.Method == http.MethodPost && r.URL.Path == "/api/resource/v1/admin/desktop/releases" {
			limit = 4 << 30
		}
		if target == g.resourceURL && r.Method == http.MethodPost && resourceUploadPath.MatchString(r.URL.Path) {
			limit = (512 << 20) + 131072 // Contract archive bytes plus bounded multipart metadata/framing.
		}
		if target == g.resourceURL && r.Method == http.MethodPost && catalogUploadPath.MatchString(r.URL.Path) {
			limit = (512 << 20) + (256 << 10) + 131072 // Catalog includes a separate manifest part.
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
	}
	transport := g.APITransports[target]
	if iam {
		transport = g.IAMTransport
	}
	if transport == nil {
		unavailable("api_transport_unavailable")
		return
	}
	if sess != nil && !public {
		_, err := g.touchBrowserSession(r.Context(), raw, sess)
		if err != nil {
			if errors.Is(err, errIAMUnauthenticated) {
				fail(401, "common.unauthenticated")
			} else {
				unavailable("browser_session_touch_unavailable")
			}
			return
		}
		if !g.Now().UTC().Before(sess.AccessTokenExpiresAt) {
			unavailable("browser_access_token_expired")
			return
		}
	}
	if iam {
		transport = g.devicesTransport(transport)
	}
	proxy := newReverseProxy(target, transport, true)
	if placement {
		proxy.ModifyResponse = func(resp *http.Response) error {
			// These opaque ETags are also write preconditions. An outer encoder
			// must not replace them with representation-specific suffixes.
			resp.Header.Set("Cache-Control", "no-store, no-transform")
			return nil
		}
	}
	if target == g.collabURL {
		proxy.ModifyResponse = func(resp *http.Response) error {
			if g.Log != nil {
				endpoint := "keys"
				if networkMailPath(r.URL.Path) {
					endpoint = "mail"
				}
				if r.URL.Path == "/api/collab/v1/network/keys/announcement" {
					endpoint = "keys_announcement"
				}
				g.Log.InfoContext(r.Context(), "Network upstream completed", "endpoint", endpoint,
					"collab_configured", true, "http_status", resp.StatusCode)
			}
			if resp.StatusCode >= 300 && resp.StatusCode < 400 && resp.StatusCode != http.StatusNotModified {
				return errString("collab redirect rejected")
			}
			return nil
		}
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, request *http.Request, err error) {
		if g.Log != nil {
			g.Log.WarnContext(request.Context(), "Access API request rejected", "reason", "upstream_transport_unavailable", "requestId", requestID(request))
		}
		writeProblem(w, problem(503, "common.unavailable", "Service Unavailable", "control plane unavailable", requestID(request)))
	}
	base := proxy.Rewrite
	proxy.Rewrite = func(pr *httputil.ProxyRequest) {
		base(pr)
		stripUntrustedEntryHeaders(pr.Out.Header)
		if target == g.collabURL {
			for name := range pr.Out.Header {
				if strings.HasPrefix(strings.ToLower(name), "auriga-forwarded-") {
					pr.Out.Header.Del(name)
				}
			}
		}
		rewriteOutboundAPI(pr.Out, clientIP, bearer, rid, ensureTraceparent(r))
		if origin, _ := r.Context().Value(linkOriginKey{}).(string); origin != "" {
			if parsed, err := url.Parse(origin); err == nil {
				pr.Out.Header.Set("X-Forwarded-Host", parsed.Host)
				pr.Out.Header.Set("X-Forwarded-Proto", parsed.Scheme)
			}
		}
		pr.Out.Header.Del("Cookie")
		if iam || placement {
			pr.Out.Host = r.Host
			if role, _ := r.Context().Value(accessRoleKey{}).(string); role == "managed" {
				// IAM authenticates the canonical portal hop. The approved managed
				// presentation remains in the sanitized forwarding headers above.
				pr.Out.Host = originAuthority(g.Cfg.Access.PortalOrigin())
			}
			if selectedCookies != "" {
				pr.Out.Header.Set("Cookie", selectedCookies)
			}
			origin := g.Cfg.Access.PortalURL()
			if audience == "admin" {
				origin = g.Cfg.Access.AdminURL()
			}
			pr.Out.Header.Set("X-Auriga-Entry-Origin", origin)
			pr.Out.Header.Set("X-Auriga-Entry-Role", audience)
			// OAuth client credentials and userinfo have their own exact protocol authentication.
			if r.URL.Path == "/oauth2/token" || r.URL.Path == "/oauth2/device_authorization" || r.URL.Path == "/oauth2/revoke" || r.URL.Path == "/userinfo" {
				if auth != "" {
					pr.Out.Header.Set("Authorization", auth)
				}
			}
		}
	}
	proxy.ServeHTTP(w, r)
}

func (g *Gateway) iamCookies(r *http.Request, e accessEntry, bootstrap, authenticatedIAMBrowser bool) (string, error) {
	var names []string
	if placementBrowserOperation(r) {
		names = append(names, sessionCookieBase(e.role))
		if isWriteMethod(r.Method) && (g.Cfg.Access.Mode() != "ip" || e.role != "admin") {
			names = append(names, csrfCookieBase())
		}
	}
	// These endpoints revalidate the admin browser session in IAM, and recheck
	// CSRF for writes. Forward only the cookies needed by those exact routes.
	if authenticatedIAMBrowser && e.role == "admin" && uacAdminBrowserOperation(r) {
		names = append(names, sessionCookieBase(e.role))
		if isWriteMethod(r.Method) && g.Cfg.Access.Mode() != "ip" {
			names = append(names, csrfCookieBase())
		}
	}
	if bootstrap {
		names = append(names, sessionCookieBase(e.role))
	}
	if loginOperation(r) && r.URL.Path != "/api/iam/v1/login/providers" {
		names = append(names, "auriga_"+e.role+"_login_tx")
	}
	needsSession := r.Method == "POST" && r.URL.Path == "/api/iam/v1/logout" || loginOperation(r) && isWriteMethod(r.Method) && !loginCallbackPath.MatchString(r.URL.Path)
	if needsSession {
		names = append(names, sessionCookieBase(e.role))
		if r.Method == "POST" && r.URL.Path == "/api/iam/v1/logout" {
			names = append(names, "auriga_"+e.role+"_login_tx")
		}
		if g.Cfg.Access.Mode() != "ip" || e.role != "admin" {
			names = append(names, csrfCookieBase())
		}
	}
	if r.URL.Path == "/oauth2/authorize" && (r.Method == "GET" || r.Method == "POST") {
		names = append(names, sessionCookieBase(e.role))
		if g.Cfg.Access.Mode() != "ip" || e.role != "admin" {
			names = append(names, csrfCookieBase())
		}
	}
	if e.role == "portal" && (uacLoginOperation(r) || r.URL.Path == "/api/iam/v1/logout") {
		names = append(names, "auriga_portal_sso_suppression")
	}
	var selected []string
	for _, base := range names {
		name := cookieName(e.scheme == "https", base)
		count := 0
		for _, c := range r.Cookies() {
			if c.Name == name {
				count++
				selected = append(selected, c.String())
			}
		}
		if count > 1 {
			return "", errString("ambiguous cookie")
		}
	}
	if e.role == "portal" && r.URL.Path == "/api/iam/v1/login/uac/sso" {
		raw, err := rawSSOCookies(r, g.Cfg.UacSSOCookieNames)
		if err != nil {
			return "", err
		}
		selected = append(selected, raw...)
	}
	return strings.Join(selected, "; "), nil
}

// Unverified payload peek: browser access JWTs carry sid; device tickets do not.
// Oversized JWT-shaped tokens cannot be peeked safely—fail closed as session-bound
// so a padded ticket cannot skip the authoritative cookie session check.
func accessTokenHasSID(token string) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	if len(token) > 16384 {
		return true
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	var claims struct {
		Session string `json:"sid"`
	}
	return json.Unmarshal(raw, &claims) == nil && claims.Session != ""
}

// Preserve private enterprise values byte-for-byte. net/http Cookie parsing and
// serialization can discard quotes/spaces, silently turning SSO into QR fallback.
func rawSSOCookies(r *http.Request, names []string) ([]string, error) {
	allowed := map[string]bool{}
	for _, name := range names {
		allowed[name] = true
	}
	seen := map[string]bool{}
	var selected []string
	for _, line := range r.Header.Values("Cookie") {
		for _, part := range strings.Split(line, ";") {
			part = strings.TrimLeft(part, " \t")
			name, value, hasValue := strings.Cut(part, "=")
			if !allowed[name] {
				continue
			}
			if !hasValue || seen[name] {
				return nil, errString("ambiguous SSO cookie")
			}
			for _, c := range []byte(value) {
				if c < 0x20 || c >= 0x7f {
					return nil, errString("invalid SSO cookie value")
				}
			}
			if strings.HasPrefix(value, `"`) && (len(value) < 2 || !strings.HasSuffix(value, `"`)) {
				return nil, errString("invalid quoted SSO cookie value")
			}
			seen[name] = true
			selected = append(selected, name+"="+value)
		}
	}
	return selected, nil
}
