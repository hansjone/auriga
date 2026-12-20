package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/hansjone/auriga/deploy/bootstrap/collab"
	"github.com/hansjone/auriga/deploy/bootstrap/collab/testfixture"
	networkdeploy "github.com/hansjone/auriga/deploy/bootstrap/network"
)

func TestNASCollabProjectionModes(t *testing.T) {
	for _, mode := range []string{"domain", "ip", "proxy"} {
		t.Run(mode, func(t *testing.T) {
			raw, cfg, err := loadNASAccess("../access-"+mode+".example.json", "192.0.2.138", "192.0.2.128/26")
			if err != nil {
				t.Fatal(err)
			}
			input, err := collab.Read(testfixture.Write(t, cfg.TenantID()), cfg.TenantID())
			if err != nil {
				t.Fatal(err)
			}
			defer input.Clear()
			base, out := t.TempDir(), t.TempDir()
			mustMkdir(filepath.Join(base, "pki"), 0755)
			mustPKI(filepath.Join(base, "pki"))
			rpc := map[string]string{"Target": "platform:9091", "ServiceTokenFile": "/run/auriga-network-token/gateway/service.jwt", "CertFile": "/etc/auriga/pki/gateway.crt", "KeyFile": "/etc/auriga/pki/gateway.key", "CAFile": "/etc/auriga/pki/ca.crt", "ServerName": "platform"}
			if err := networkdeploy.Generate(filepath.Join(base, "network"), networkdeploy.Options{PlatformDirectory: filepath.Join(base, "network-platform"), Root: "/etc/auriga/network", SubmitListen: "0.0.0.0:18443", BrokerHost: "0.0.0.0", BrokerURL: "tls://network-broker:14224", BrokerPort: 14224, WebsocketPort: 18444, Audience: "auriga-network", IAM: rpc, Collab: rpc, ExportServiceToken: true}); err != nil {
				t.Fatal(err)
			}
			writeNASConfig(base, raw, cfg, "192.0.2.138", "192.0.2.10")
			if err := writeNASCollab(out, base, input, cfg, strings.Replace(cfg.PortalURL(), "http://", "https://", 1)); err != nil {
				t.Fatal(err)
			}
			read := func(name string) string {
				b, e := os.ReadFile(filepath.Join(out, name))
				if e != nil {
					t.Fatal(e)
				}
				return string(b)
			}
			p := read("collab-installation/collab.properties")
			for _, want := range []string{"jdbc:postgresql://postgres:5432/auriga", "auriga_collab_app", "auriga_collab_owner", "server.address=0.0.0.0", "auriga.grpc.server.host=0.0.0.0", "https://platform:8081/oauth2/jwks", "auriga.security.jwt.issuer=" + cfg.Issuer()} {
				if !strings.Contains(p, want) {
					t.Fatalf("missing %s", want)
				}
			}
			if strings.Contains(p, "e2e_collab") || strings.Contains(p, "15432") {
				t.Fatal("compose database escaped into NAS")
			}
			var edge map[string]any
			if err := json.Unmarshal([]byte(read("edge.config.json")), &edge); err != nil {
				t.Fatal(err)
			}
			if edge["upstreams"].(map[string]any)["collab"] != "https://collab:8085" {
				t.Fatal("collab route missing")
			}
			if edge["networkWss"].(map[string]any)["allowedOrigins"].([]any)[0] != cfg.PortalURL() {
				t.Fatal("portal origin changed")
			}
			var gateway map[string]any
			_ = json.Unmarshal([]byte(read("network/runtime.json")), &gateway)
			if gateway["collab"].(map[string]any)["Target"] != "collab:9092" {
				t.Fatal("collab RPC missing")
			}
			checkDeviceDiscovery(t, out, strings.Replace(cfg.PortalURL(), "http://", "https://", 1), input.Realm, input.RootKid, input.Files["root.der"])
		})
	}
}

func TestNASCollabPresentationOrigin(t *testing.T) {
	_, cfg, err := loadNASAccess("../access-ip.example.json", "192.0.2.138", "192.0.2.128/26")
	if err != nil {
		t.Fatal(err)
	}
	controlOrigin := fmt.Sprintf("https://%s:%d", cfg.InstanceControl().DnsAlias, cfg.InstanceControl().Origin.Port)
	controlListen := fmt.Sprintf("https://%s:%d", cfg.InstanceControl().DnsAlias, cfg.Listeners().InstanceControl.Port)
	portalListen := fmt.Sprintf("https://%s:%d", cfg.InstanceControl().DnsAlias, cfg.Listeners().Portal.Port)
	adminListen := fmt.Sprintf("https://%s:%d", cfg.InstanceControl().DnsAlias, cfg.Listeners().Admin.Port)
	for _, tc := range []struct {
		origin, allowed string
		valid           bool
	}{
		{"", "", false},
		{"http://192.0.2.10:8080", "http://192.0.2.10:8080", false},
		{"https://portal.example.com", "", false},
		{"https://portal.example.com", "https://other.example.com", false},
		{"https://portal.example.com", "https://portal.example.com", true},
		{"https://auriga-instance.internal:18446", "https://auriga-instance.internal:18446", true},
		{"https://auriga-instance.internal:18446", "", false},
		{"https://auriga-instance.internal", "https://auriga-instance.internal", false},
		{"https://auriga-instance.internal:443", "https://auriga-instance.internal:443", false},
		{"https://auriga-instance.internal:018446", "https://auriga-instance.internal:018446", false},
		{controlOrigin, controlOrigin, false},
		{controlListen, controlListen, false},
		{portalListen, portalListen, false},
		{adminListen, adminListen, false},
		{"https://portal.example.com/path", "https://portal.example.com/path", false},
		{"https://alice@portal.example.com", "https://alice@portal.example.com", false},
		{"https://portal.example.com:70000", "https://portal.example.com:70000", false},
	} {
		t.Run(tc.origin+tc.allowed, func(t *testing.T) {
			_, err := nasCollabOrigin(cfg, tc.origin, tc.allowed)
			if (err == nil) != tc.valid {
				t.Fatalf("unexpected presentation result: %v", err)
			}
		})
	}
}

func checkDeviceDiscovery(t *testing.T, out, origin, realm, kid string, root []byte) {
	t.Helper()
	// These public pins are consumed by the platform IAM device endpoint.
	// They remain necessary without any client containers on this host.
	dir := filepath.Join(out, "network-platform")
	props, err := os.ReadFile(filepath.Join(dir, "platform.properties"))
	const binding = "auriga.workspace.managed-network-installation-file=/etc/auriga/network/managed-network.json"
	if err != nil || !strings.Contains(string(props), binding+"\n") {
		t.Fatal("missing IAM discovery property")
	}
	path := filepath.Join(dir, "managed-network.json")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm() != 0600) {
		t.Fatal("invalid IAM discovery projection")
	}
	data, err := os.ReadFile(path)
	var got map[string]any
	if err != nil || json.Unmarshal(data, &got) != nil {
		t.Fatal("unreadable IAM discovery projection")
	}
	want := map[string]any{
		"platformOrigin": origin, "issuer": origin,
		"network": map[string]any{
			"realm":  realm,
			"wssUrl": strings.Replace(origin, "https://", "wss://", 1) + "/net/v1/ws",
			"roots": []any{map[string]any{
				"kid": kid, "public_key_spki": base64.RawURLEncoding.EncodeToString(root),
			}},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("unexpected fields or values in IAM device discovery")
	}
}
