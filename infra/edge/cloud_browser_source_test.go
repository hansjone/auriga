package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCloudBrowserSourceOnlyAcceptsVerifiedAliasOnPathMount(t *testing.T) {
	const alias = "https://public.example.test"
	g := &Gateway{}
	target := InstanceTarget{Origin: "https://portal.example.test", Mount: instanceMount(testCloudID)}
	r := httptest.NewRequest(http.MethodPost, target.Origin+target.Mount+"api/session", nil)
	r.Header.Set("Origin", alias)
	if g.cloudBrowserSource(r, target) {
		t.Fatal("unverified alias")
	}
	r = r.WithContext(context.WithValue(r.Context(), linkOriginKey{}, alias))
	if !g.cloudBrowserSource(r, target) {
		t.Fatal("trusted path alias")
	}
	target.Mount = "/"
	target.Origin = "https://" + testCloudID + ".instances.test"
	if g.cloudBrowserSource(r, target) {
		t.Fatal("alias for subdomain")
	}
	r.Header.Set("Origin", target.Origin)
	if !g.cloudBrowserSource(r, target) {
		t.Fatal("exact subdomain")
	}
}
