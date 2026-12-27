package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDeviceAdminCloudSource(t *testing.T) {
	g, _, sessions := accessFixture(t, false, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	root := t.TempDir()
	setupCloud(g, sessions, root)
	tenant := g.Cfg.Access.TenantID()
	active := strings.Repeat("b", 64)
	writeCloudFixture(t, root, testCloudID, tenant, active)
	a, err := g.Cloud.readAgent(testCloudID, tenant)
	if err != nil {
		t.Fatal(err)
	}
	foreign := a
	foreign.TenantID = "55555555-5555-4555-8555-555555555555"
	foreign.InstanceID = "66666666-6666-4666-8666-666666666666"
	writeCloudFixture(t, root, foreign.InstanceID, foreign.TenantID, active)
	previous := a
	previous.DeploymentID = strings.Repeat("f", 64)
	mainID, memberID := cloudNetworkDevice(a, "default"), cloudNetworkDevice(a, testCloudAccount)
	row := func(id, account, kind string) map[string]any {
		return map[string]any{"id": id, "accountId": account, "name": "DSH", "endpointType": kind, "status": "active", "cloudWorkspace": "main"}
	}
	rows := []map[string]any{
		row(mainID, testCloudAccount, "client"),
		row(memberID, testCloudAccount, "client"),
		row(memberID, foreign.TenantID, "client"),
		row(mainID, testCloudAccount, "field"),
		row(memberID, testCloudAccount, "system"),
		row(cloudNetworkDevice(previous, "default"), testCloudAccount, "client"),
		row(cloudNetworkDevice(foreign, "default"), testCloudAccount, "client"),
		row(cloudNetworkDevice(foreign, testCloudAccount), testCloudAccount, "client"),
		row(testCloudAccount, testCloudAccount, "client"),
	}
	// Simulate the existing IAM projection. Only the edge may add this display hint.
	g.DevicesRPC = deviceBindingsFunc(func(context.Context, string) ([]deviceBinding, error) { return nil, nil })
	status := http.StatusOK
	base := catalogTestTransport(func(r *http.Request) (*http.Response, error) {
		if status != http.StatusOK {
			return deviceResponse(r, status, map[string]any{"code": "unavailable"}), nil
		}
		if r.URL.Path == deviceAdminPath {
			return deviceResponse(r, 200, map[string]any{"items": rows}), nil
		}
		return deviceResponse(r, 200, rows[1]), nil
	})
	tr := g.devicesTransport(base)
	fetch := func(suffix string) []map[string]any {
		t.Helper()
		res, err := tr.RoundTrip(httptest.NewRequest(http.MethodGet, "https://example.test"+deviceAdminPath+suffix, nil))
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := res.Body.Close(); err != nil {
				t.Errorf("close device response: %v", err)
			}
		}()
		raw, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("status=%d, err=%v", res.StatusCode, err)
		}
		for _, v := range []string{testCloudID, active, a.Name, root} {
			if v != "" && strings.Contains(string(raw), v) {
				t.Fatal("unexpected registry metadata")
			}
		}
		if status != 200 {
			if strings.Contains(string(raw), "cloudWorkspace") {
				t.Fatal("decorated unsuccessful response")
			}
			return nil
		}
		if strings.HasPrefix(suffix, "/") {
			var out map[string]any
			if err := json.Unmarshal(raw, &out); err != nil {
				t.Fatal(err)
			}
			return []map[string]any{out}
		}
		var out struct{ Items []map[string]any }
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		return out.Items
	}
	check := func(suffix string, expected map[int]string) {
		t.Helper()
		out := fetch(suffix)
		if !strings.HasPrefix(suffix, "/") && len(out) != len(rows) {
			t.Fatal("changed inventory size")
		}
		for i, r := range out {
			got, exists := r["cloudWorkspace"]
			want, ok := expected[i]
			if exists != ok || ok && got != want {
				t.Errorf("row %d workspace %v, want %q", i, got, want)
			}
			if r["online"] != "offline" || r["name"] != "DSH" {
				t.Fatal("changed presence or assigned name")
			}
		}
	}
	check("?network=true&online=offline", map[int]string{0: "main", 1: "member"})
	check("/"+memberID+"?network=true", map[int]string{0: "member"})
	check("?network=false", nil)
	check("", nil)
	check("?network=true&network=false", nil)
	status = 403
	fetch("?network=true")
	status = 200
	if err := os.Remove(filepath.Join(root, testCloudID, "release.json")); err != nil {
		t.Fatal(err)
	}
	check("?network=true", nil)
	g.Cloud = nil
	check("?network=true", nil)
}
