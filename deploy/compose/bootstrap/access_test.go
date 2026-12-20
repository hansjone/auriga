package main

import (
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hansjone/auriga/infra/gen/deployment"
	"github.com/hansjone/auriga/infra/gen/deploymentconfig"
)

func assertAccessMaterials(t *testing.T, out string, observer bool) {
	t.Helper()
	read := func(name string) []byte {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(out, name))
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	platformEntries, err := os.ReadDir(filepath.Join(out, "network-platform"))
	if err != nil || len(platformEntries) != 2 {
		t.Fatalf("platform private mount must contain exactly two credentials: %v", err)
	}
	if !strings.Contains(string(read("network-platform/platform.properties")), fmt.Sprintf("installation-owner=%d\n", os.Getuid())) {
		t.Fatal("platform installation owner differs from generator uid")
	}
	read("network-platform/gateway.secret")
	if strings.Contains(string(read("network-platform/platform.properties")), "auriga.iam.clients") {
		t.Fatal("default HTTP recipe gained a native registration")
	}
	access, err := deploymentconfig.Load(read("access.json"))
	if err != nil {
		t.Fatal(err)
	}
	if access.TenantID() != composeTenant || access.Issuer() != "http://portal.example.com:8080" ||
		access.AdminURL() != "http://admin.example.com:8084" || access.InstanceControl().Origin.Port != controlPort {
		t.Fatal("generated access differs from fixed seed and external/internal origins")
	}
	var edge struct {
		AccessConfigFile string            `json:"accessConfigFile"`
		Upstreams        map[string]string `json:"upstreams"`
		IAMHop           map[string]string `json:"iamHop"`
		NetworkSubmitHop map[string]string `json:"networkSubmitHop"`
		DevicePresence   map[string]string `json:"devicePresence"`
		NetworkWSS       struct {
			Enabled                               bool
			Path, UpstreamURL, CAFile, ServerName string
			AllowedOrigins                        []string
		} `json:"networkWss"`
		IAMRPC struct {
			Address, ServerName, ServiceTokenFile string
			TimeoutMillis                         int
		} `json:"iamRpc"`
	}
	if err := json.Unmarshal(read("edge.config.json"), &edge); err != nil {
		t.Fatal(err)
	}
	if edge.AccessConfigFile != "/etc/auriga/access.json" {
		t.Fatal("edge must load shared access.json")
	}
	wss := edge.NetworkWSS
	if !wss.Enabled || wss.Path != "/net/v1/ws" || wss.UpstreamURL != "wss://172.29.241.2:18444" || wss.CAFile != "/etc/auriga/network-edge/server-ca.pem" || wss.ServerName != "broker.network.internal" || len(wss.AllowedOrigins) != 1 || wss.AllowedOrigins[0] != access.PortalURL() { // gitleaks:allow disposable M2 network
		t.Fatal("missing exact WSS upstream/trust/portal Origin")
	}
	broker := string(read("network/broker.conf"))
	if !strings.Contains(broker, "\nhost: \"0.0.0.0\"\nport: 14224\n") || !strings.Contains(broker, "websocket {host: \"0.0.0.0\", port: 18444,") { // gitleaks:allow disposable M2 network
		t.Fatal("WSS and monitoring TCP must listen inside the isolated Broker container")
	}
	presence := edge.DevicePresence
	if presence["url"] != "tls://172.29.241.2:14224" || presence["username"] != "edge-presence" || presence["serverName"] != "broker.network.internal" || presence["caFile"] != "/etc/auriga/network-edge/server-ca.pem" || presence["certFile"] != "/etc/auriga/network-edge/edge-presence.pem" || presence["keyFile"] != "/etc/auriga/network-edge/edge-presence.key" || presence["passwordFile"] != "/etc/auriga/network-edge/edge-presence.password" { // gitleaks:allow disposable M2 network
		t.Fatal("monitoring must use the independent system user and mTLS materials")
	}
	for _, file := range []string{"network/edge-presence.pem", "network/edge-presence.key", "network/edge-presence.password"} {
		read(file)
	}
	if strings.TrimSpace(string(read("iam-installation/ops.key"))) == strings.TrimSpace(string(read("network/edge-presence.password"))) {
		t.Fatal("ops notification key must be independent of Broker credentials")
	}
	if edge.Upstreams["network-submit"] != "https://172.29.240.1:18443" || edge.NetworkSubmitHop["serverName"] != "submit.network.internal" || edge.NetworkSubmitHop["caFile"] == edge.IAMHop["caFile"] || edge.NetworkSubmitHop["certFile"] == edge.IAMHop["certFile"] { // gitleaks:allow disposable M2 network
		t.Fatal("submit must use an independent HTTPS listener and trust material")
	}
	var network struct {
		SubmitHTTP struct{ ClientCAFile, TLSCertFile, TLSKeyFile, Listen string }
		IAM        struct{ ServiceTokenFile string }
	}
	if err := json.Unmarshal(read("network/runtime.json"), &network); err != nil {
		t.Fatal(err)
	}
	if network.SubmitHTTP.ClientCAFile != "/etc/auriga/network/client-ca.pem" || network.SubmitHTTP.Listen != "172.29.240.1:18443" || network.IAM.ServiceTokenFile != "/run/auriga-network-token/gateway/service.jwt" { // gitleaks:allow disposable M2 network
		t.Fatal("incomplete network runtime configuration")
	}
	for _, service := range []string{"iam", "org", "workspace"} {
		port := iamPort
		if observer {
			port = observerPort
		}
		if edge.Upstreams[service] != fmt.Sprintf("https://host.docker.internal:%d", port) {
			t.Fatalf("%s is not the authenticated combined origin", service)
		}
	}
	var observation struct {
		Enabled                             bool
		ListenPort                          int
		Upstream, ServerName, ClientDNSName string
	}
	if err := json.Unmarshal(read("heartbeat-observer.json"), &observation); err != nil {
		t.Fatal(err)
	}
	if observation.Enabled != observer || observation.ListenPort != observerPort || observation.Upstream != "https://127.0.0.1:8081" ||
		observation.ServerName != iamServerName || observation.ClientDNSName != edgeHopDNSName {
		t.Fatal("observer installation differs from authenticated combined origin")
	}
	if edge.IAMHop["serverName"] != iamServerName || edge.IAMHop["certFile"] != "/etc/auriga/pki/edge-iam.crt" || edge.IAMHop["keyFile"] != "/etc/auriga/pki/edge-iam.key" {
		t.Fatal("IAM HTTP hop must have its own fixed DNS identity")
	}
	if edge.IAMRPC.Address != fmt.Sprintf("host.docker.internal:%d", iamRPCPort) || edge.IAMRPC.ServerName != iamServerName || edge.IAMRPC.ServiceTokenFile != "/run/auriga-internal/edge/service.jwt" || edge.IAMRPC.TimeoutMillis != 2000 {
		t.Fatal("internal RPC must consume the fixed directory-mounted issuer export")
	}
	cert := func(name string) *x509.Certificate {
		t.Helper()
		block, _ := pem.Decode(read("pki/" + name + ".crt"))
		if block == nil {
			t.Fatalf("no PEM certificate: %s", name)
		}
		parsed, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}
	ca := cert("ca")
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	for _, tc := range []struct {
		name, dns string
		eku       x509.ExtKeyUsage
	}{
		{"iam", iamServerName, x509.ExtKeyUsageServerAuth},
		{"edge-iam", edgeHopDNSName, x509.ExtKeyUsageClientAuth},
	} {
		leaf := cert(tc.name)
		if len(leaf.DNSNames) != 1 || leaf.DNSNames[0] != tc.dns || len(leaf.ExtKeyUsage) != 1 || leaf.ExtKeyUsage[0] != tc.eku {
			t.Fatalf("%s has unexpected SAN/EKU", tc.name)
		}
		if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: tc.dns, KeyUsages: []x509.ExtKeyUsage{tc.eku}}); err != nil {
			t.Fatal(err)
		}
		other := x509.ExtKeyUsageServerAuth
		if tc.eku == other {
			other = x509.ExtKeyUsageClientAuth
		}
		if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, KeyUsages: []x509.ExtKeyUsage{other}}); err == nil {
			t.Fatalf("%s permits the wrong TLS role", tc.name)
		}
	}
	for _, name := range []string{"pki/edge.crt", "pki/edge.key"} {
		if _, err := os.Lstat(filepath.Join(out, name)); !os.IsNotExist(err) {
			t.Fatalf("obsolete node credential: %s", name)
		}
	}
	if ids := cert("workspace").URIs; len(ids) != 1 || ids[0].String() != "auriga://workspace" {
		t.Fatal("workspace PKI identity changed")
	}
	var client struct{ BaseURL, ServerName, CAFile, CertFile, KeyFile string }
	if err := json.Unmarshal(read("iam-client.json"), &client); err != nil {
		t.Fatal(err)
	}
	if client.BaseURL != "https://127.0.0.1:8081" || client.ServerName != iamServerName ||
		client.CertFile != "pki/edge-iam.crt" || client.KeyFile != "pki/edge-iam.key" || client.CAFile != "pki/ca.crt" {
		t.Fatal("e2e TLS client differs from installation")
	}
	if !strings.Contains(string(read("iam-healthcheck.sh")), "https://platform:8081/actuator/health") ||
		!strings.Contains(string(read("access.env")), "AURIGA_IAM_ISSUER='"+access.Issuer()+"'") {
		t.Fatal("health/issuer materials differ from access")
	}
}

func TestPlatformStartsWithoutClients(t *testing.T) {
	raw, err := os.ReadFile("../docker-compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, service := range []string{"platform", "edge"} {
		_, section, ok := strings.Cut(text, "\n  "+service+":\n")
		section, _, _ = strings.Cut(section, "\n\n")
		if !ok || !strings.Contains(section, "./var/access.json:/etc/auriga/access.json:ro") {
			t.Errorf("missing shared read-only access file on %s", service)
		}
	}
	for _, obsolete := range []string{"\n  agent:", "\n  registry:", "AURIGA_AGENT_", "/etc/auriga/templates", "/etc/auriga/runtime-keys", "AURIGA_M2_DATA_ROOT", "AURIGA_WORKSPACE_TEMPLATES_DIRECTORY", "AURIGA_WORKSPACE_ARTIFACT_KEYS_DIRECTORY"} {
		if strings.Contains(text, obsolete) {
			t.Errorf("platform still depends on client provisioning: %s", obsolete)
		}
	}
}

func TestBrowserCanUseReleasedPort(t *testing.T) {
	const edge = "auriga-m2-edge"
	for _, port := range []int32{5000, 4222} {
		a := composeAccess(edge)
		a.AdminOrigin.Port = port
		a.Listeners.Admin.Port = port
		_, cfg, err := marshalAccess(a)
		if err != nil {
			t.Fatal(err)
		}
		if err := validateComposeAccess(cfg, edge); (err == nil) != (port == 5000) {
			t.Fatalf("unexpected access check for port %d: %v", port, err)
		}
	}
}

func TestAccessRejectsConflictingInstallation(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func(*deployment.Access)
	}{
		{"shared portal/admin socket", func(a *deployment.Access) { a.Listeners.Admin.Port = a.Listeners.Portal.Port }},
		{"shared control/portal socket", func(a *deployment.Access) {
			a.Listeners.InstanceControl.Port = a.Listeners.Portal.Port
			a.InstanceControl.Origin.Port = a.Listeners.Portal.Port
		}},
		{"issuer drift", func(a *deployment.Access) { a.IssuerOrigin.Port = adminPort }},
		{"missing HTTP acknowledgement", func(a *deployment.Access) { a.InsecureHttpAcknowledged = false }},
		{"browser alias collision", func(a *deployment.Access) {
			a.InstanceControl.DnsAlias = portalHost
			a.InstanceControl.Origin.Host = portalHost
		}},
		{"wrong internal port", func(a *deployment.Access) { a.InstanceControl.Origin.Port = portalPort }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := composeAccess("auriga-m2-edge")
			tc.mutate(&a)
			if _, _, err := marshalAccess(a); err == nil {
				t.Fatal("invalid public installation accepted")
			}
		})
	}
}
