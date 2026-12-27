package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCloudRecoveryUnboundNavigation(t *testing.T) {
	for _, domain := range []bool{false, true} {
		t.Run(map[bool]string{true: "subdomain", false: "path"}[domain], func(t *testing.T) {
			g, _, _ := accessFixture(t, domain, http.NotFoundHandler())
			closeAIAdminTransports(t, g)
			path := instanceMount(testCloudID)
			if domain {
				path = "/"
			}
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.Header.Set("Accept", "text/html")
			w := httptest.NewRecorder()
			g.cloudEntryProblem(w, r, "/", nil, ErrSessionNotFound)
			page := w.Body.String()
			if w.Code != http.StatusUnauthorized || !strings.Contains(page, "访问已失效") ||
				!strings.Contains(page, "进入工作台") || !strings.Contains(page, "打开管理界面") ||
				!strings.Contains(page, "网关") || !strings.Contains(page, "不会自动") {
				t.Fatal("missing guidance after losing the workspace binding")
			}
			if strings.Contains(page, testCloudID) || strings.Contains(page, "://") || strings.Contains(page, "/runtime/agents") ||
				strings.Contains(page, "<script") || w.Header().Get("Location") != "" ||
				w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" ||
				!strings.Contains(w.Header().Get("Content-Security-Policy"), "default-src 'none'") {
				t.Fatal("the unbound recovery page must only give generic, user-initiated guidance")
			}
			if strings.Contains(page, `href="/"`) == domain || strings.Count(page, "href=") != map[bool]int{true: 0, false: 1}[domain] {
				t.Fatal("the portal root is only available on path deployments")
			}
			w = httptest.NewRecorder()
			g.cloudEntryProblem(w, r, "/_auriga/health", nil, ErrSessionNotFound)
			if w.Code != http.StatusUnauthorized || w.Header().Get(instanceEntryHeader) != "cloud-expired" ||
				!strings.HasPrefix(w.Header().Get("Content-Type"), "application/problem+json") {
				t.Fatal("health handling changed")
			}
		})
	}
}

func TestCloudRecoveryBoundAudience(t *testing.T) {
	e := cloudPublicFixture(t)
	for _, role := range []string{"admin", "portal"} {
		r := httptest.NewRequest(http.MethodGet, instanceMount(testCloudID), nil)
		r.Header.Set("Accept", "text/html")
		w := httptest.NewRecorder()
		a := &cloudAccess{audience: role, site: cloudSite{portal: cloudTestPublicPortal, admin: cloudTestPublicAdmin}}
		a.agent.InstanceID = testCloudID
		e.g.cloudEntryProblem(w, r, "/", &InstBinding{cloud: a}, errCloudDenied)
		body := w.Body.String()
		expected := cloudTestPublicPortal + "/"
		if role == "admin" {
			expected = cloudTestPublicAdmin + "/runtime/agents?recoverAgent=" + testCloudID
			if e.g.cloudReturn(a) != cloudTestPublicAdmin+"/runtime/agents?instanceId="+testCloudID {
				t.Fatal("ordinary return should retain its existing behavior")
			}
		}
		if w.Code != http.StatusForbidden || strings.Count(body, "href=") != 1 || !strings.Contains(body, `href="`+expected+`"`) {
			t.Fatal("expected only the original audience link")
		}
		if role == "portal" && (strings.Contains(body, "打开管理界面") || strings.Contains(body, cloudTestPublicAdmin)) ||
			role == "admin" && strings.Contains(body, "进入工作台") {
			t.Fatal("unrelated recovery action exposed")
		}
	}
}
