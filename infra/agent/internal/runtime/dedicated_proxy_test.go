package runtime

import (
	"maps"
	"testing"

	nodev1 "github.com/hansjone/auriga/infra/gen/auriga/node/v1"
)

func TestDedicatedProxyUsesOnlyTrustedEdgeAliasesAndReplacesOldContainer(t *testing.T) {
	const proxy = "http://auriga-egress.internal:3128"
	d := &Docker{EdgeContainer: "edge", EgressContainer: "egress", PlatformHost: "control.internal", PortalHost: "portal.example.test", ManagedHosts: []string{"system.example.test", "portal.example.test"}}
	full := &nodev1.InstanceSpec{Network: &nodev1.Network{EgressProxy: proxy, Allow: []string{"other.example.test", "*"}}}
	env := d.dedicatedProxyEnv(full)
	const local = "localhost,127.0.0.1,::1"
	expected := map[string]string{"HTTP_PROXY": proxy, "HTTPS_PROXY": proxy, "NO_PROXY": local + ",control.internal,portal.example.test,system.example.test"}
	if !maps.Equal(env, expected) {
		t.Fatalf("unexpected dedicated proxy %v", env)
	}
	inspect := func(bypass string) map[string]any {
		return map[string]any{"Config": map[string]any{"Env": []any{"HTTP_PROXY=" + proxy, "HTTPS_PROXY=" + proxy, "NO_PROXY=" + bypass, "HOME=/home/dsh/.host"}}}
	}
	if dedicatedProxyCurrent(inspect(local), env) || !dedicatedProxyCurrent(inspect(expected["NO_PROXY"]), env) {
		t.Fatal("wrong upgrade decision")
	}
	d.PortalHost = "next.example.test"
	if dedicatedProxyCurrent(inspect(expected["NO_PROXY"]), d.dedicatedProxyEnv(full)) {
		t.Fatal("old alias still active")
	}
	full.Network.EgressProxy = "http://user-selected.invalid:3128"
	if d.dedicatedProxyEnv(full) != nil {
		t.Fatal("untrusted proxy accepted")
	}
	full.Network.EgressProxy = proxy
	d.EgressContainer = ""
	if d.dedicatedProxyEnv(full) != nil || dedicatedProxyCurrent(inspect(local), nil) {
		t.Fatal("removed egress retained")
	}
}
