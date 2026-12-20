package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeAccessFixture(t *testing.T, path, mode, scheme string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	body := `{"mode":"` + mode + `","portalOrigin":{"scheme":"` + scheme + `","host":"example.internal","port":8080}}`
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestAccessCapabilities(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) {
			data := t.TempDir()
			access := filepath.Join(data, "config/materials/access.json")
			writeAccessFixture(t, access, "ip", scheme)
			s := state{Data: data}
			dir := filepath.Join(data, "config/collab-source")
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			if got := accessCapabilities(s).DoctorLine(); !strings.HasPrefix(got, "WARN ") || !strings.Contains(got, "mode=ip portal="+scheme) {
				t.Fatal(got)
			}
			receipt := filepath.Join(dir, "activation.receipt")
			if err := os.WriteFile(receipt, nil, 0600); err != nil {
				t.Fatal(err)
			}
			if accessCapabilities(s).CollabConfigured {
				t.Fatal("空回执被当作已配置")
			}
			if err := os.WriteFile(receipt, []byte("ok"), 0600); err != nil {
				t.Fatal(err)
			}
			if got := accessCapabilities(s).DoctorLine(); !strings.HasPrefix(got, "PASS ") || !strings.Contains(got, "已找到激活回执") {
				t.Fatal(got)
			}
		})
	}
}

func TestPrintDeploySummaryShowsAccessAndCollab(t *testing.T) {
	data := t.TempDir()
	access := filepath.Join(data, "elsewhere/access.json")
	writeAccessFixture(t, access, "proxy", "https")
	var buf bytes.Buffer
	printDeploySummary(&buf, state{Data: data, Access: access})
	out := buf.String()
	if !strings.Contains(out, "mode=proxy portal=https") || !strings.Contains(out, "collab 消息网络") || strings.Contains(out, "managedNetwork") {
		t.Fatalf("unexpected summary: %q", out)
	}
}
