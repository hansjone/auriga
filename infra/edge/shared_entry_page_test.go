package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestSharedEntryPageDelivery(t *testing.T) {
	for _, tc := range []struct {
		name, kind, body string
		status           int
		want             bool
	}{
		{"instance HTML", "text/html; charset=utf-8", "<html>ready</html>", 200, true},
		{"empty HTML", "text/html", "", 200, false},
		{"unavailable", "text/html", "<html>unavailable</html>", 503, false},
		{"profile", "application/json", "{}", 200, false},
		{"partial", "text/html", "part", 206, false},
		{"truncated body", "text/html", "short", 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", tc.kind)
				if tc.name == "truncated body" {
					w.Header().Set("Content-Length", "50")
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			target, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			proxy := newReverseProxy(target, server.Client().Transport, false)
			proxy.ModifyResponse = stripInstanceSetCookie
			if got := proxySharedEntryPage(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil), proxy); got != tc.want {
				t.Fatalf("recorded=%v, want %v", got, tc.want)
			}
		})
	}
}
