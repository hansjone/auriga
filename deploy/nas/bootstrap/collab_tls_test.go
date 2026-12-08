package main

import (
	"bufio"
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestInitCollabTLSMaterials_IPSANAndIdempotency(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "collab-tls")
	ip := net.ParseIP("192.0.2.40")
	if err := initCollabTLSMaterials(dir, ip, 8443, 825*24*time.Hour); err != nil {
		t.Fatalf("initCollabTLSMaterials failed: %v", err)
	}

	originRaw, err := os.ReadFile(filepath.Join(dir, "origin.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(originRaw)) != "https://192.0.2.40:8443" {
		t.Fatalf("unexpected origin.txt: %q", string(originRaw))
	}

	caCert, _, err := loadCertificatePEM(filepath.Join(dir, "ca.crt"))
	if err != nil {
		t.Fatal(err)
	}
	leaf1, _, err := loadCertificatePEM(filepath.Join(dir, "server.crt"))
	if err != nil {
		t.Fatal(err)
	}
	if leaf1.KeyUsage != x509.KeyUsageDigitalSignature {
		t.Fatalf("unexpected ECDSA leaf KeyUsage: %v", leaf1.KeyUsage)
	}
	roots := x509.NewCertPool()
	roots.AddCert(caCert)
	if _, err := leaf1.Verify(x509.VerifyOptions{
		Roots:     roots,
		DNSName:   "192.0.2.40",
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("leaf cert failed IP SAN verify: %v", err)
	}

	// Idempotent re-init with same IP reuses existing leaf serial.
	if err := initCollabTLSMaterials(dir, ip, 8443, 825*24*time.Hour); err != nil {
		t.Fatalf("idempotent init failed: %v", err)
	}
	leaf2, _, err := loadCertificatePEM(filepath.Join(dir, "server.crt"))
	if err != nil {
		t.Fatal(err)
	}
	if leaf1.SerialNumber.Cmp(leaf2.SerialNumber) != 0 {
		t.Fatalf("expected idempotent reuse of leaf cert, serial changed")
	}

	// Port 443 omits :443 in canonical publicHost and origin.
	pubHost443, origin443 := formatCollabTLSOrigin(ip.To4(), 443)
	if pubHost443 != "192.0.2.40" || origin443 != "https://192.0.2.40" {
		t.Fatalf("unexpected port 443 format: host=%q origin=%q", pubHost443, origin443)
	}

	// Changing IP re-issues leaf under the same CA.
	ip2 := net.ParseIP("192.0.2.41")
	if err := initCollabTLSMaterials(dir, ip2, 443, 825*24*time.Hour); err != nil {
		t.Fatalf("re-issue for new IP failed: %v", err)
	}
	originRaw2, err := os.ReadFile(filepath.Join(dir, "origin.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(originRaw2)) != "https://192.0.2.41" {
		t.Fatalf("unexpected port-443 origin.txt: %q", string(originRaw2))
	}
	leaf3, _, err := loadCertificatePEM(filepath.Join(dir, "server.crt"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := leaf3.Verify(x509.VerifyOptions{
		Roots:     roots,
		DNSName:   "192.0.2.41",
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		t.Fatalf("re-issued leaf failed verify for new IP: %v", err)
	}
	caCert2, _, err := loadCertificatePEM(filepath.Join(dir, "ca.crt"))
	if err != nil {
		t.Fatal(err)
	}
	if caCert.SerialNumber.Cmp(caCert2.SerialNumber) != 0 {
		t.Fatalf("expected CA cert to stay stable across leaf re-issue")
	}

	// Reject incomplete CA state rather than silently regenerating.
	if err := os.Remove(filepath.Join(dir, "ca.key")); err != nil {
		t.Fatal(err)
	}
	if err := initCollabTLSMaterials(dir, ip2, 443, 825*24*time.Hour); err == nil {
		t.Fatal("expected incomplete CA state to be rejected")
	}

	// Reject IPv6 addresses (edge parseAuthority only accepts canonical IPv4).
	if err := nasCollabTLSInitCommand([]string{"-out", filepath.Join(t.TempDir(), "v6"), "-ip", "::1", "-port", "8443"}); err == nil {
		t.Fatal("expected IPv6 address to be rejected")
	}
}

func TestCollabTLSProxy_ForwardsHeadersAndOriginBoundaries(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "collab-tls")
	ip := net.ParseIP("127.0.0.1")
	if err := initCollabTLSMaterials(dir, ip, 8443, 30*24*time.Hour); err != nil {
		t.Fatal(err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
			hj, ok := w.(http.Hijacker)
			if !ok {
				http.Error(w, "hijack unsupported", http.StatusInternalServerError)
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nX-Seen-Proto: " + r.Header.Get("X-Forwarded-Proto") + "\r\nX-Seen-Host: " + r.Header.Get("X-Forwarded-Host") + "\r\nX-Seen-Req-Host: " + r.Host + "\r\nX-Seen-Origin: " + r.Header.Get("Origin") + "\r\n\r\n")
			_ = rw.Flush()
			line, _ := rw.ReadString('\n')
			_, _ = rw.WriteString("echo:" + line)
			_ = rw.Flush()
			return
		}
		w.Header().Set("X-Seen-Proto", r.Header.Get("X-Forwarded-Proto"))
		w.Header().Set("X-Seen-Host", r.Header.Get("X-Forwarded-Host"))
		w.Header().Set("X-Seen-Req-Host", r.Host)
		w.Header().Set("X-Seen-Origin", strings.Join(r.Header.Values("Origin"), ","))
		_, _ = w.Write([]byte("hello-upstream"))
	}))
	defer upstream.Close()

	upURL, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key"))
	if err != nil {
		t.Fatal(err)
	}
	caPEM, err := os.ReadFile(filepath.Join(dir, "ca.crt"))
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(caPEM)

	proxySrv := httptest.NewUnstartedServer(newCollabTLSProxyHandler(upURL, "127.0.0.1:8080", "127.0.0.1:8443"))
	proxySrv.TLS = &tls.Config{
		MinVersion:   tls.VersionTLS12,
		Certificates: []tls.Certificate{cert},
	}
	proxySrv.StartTLS()
	defer proxySrv.Close()

	client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{RootCAs: roots},
		},
	}

	// 1. Health endpoint must be answered directly by proxy.
	resp, err := client.Get(proxySrv.URL + "/_auriga_tls_proxy_healthz")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != "ok" {
		t.Fatalf("unexpected healthz response: %d %q", resp.StatusCode, string(body))
	}

	// 2. Spoofed X-Forwarded-* must be overwritten; Host must match upstreamHost; exact matching Origin translates.
	req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/api/test", nil)
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("X-Forwarded-Host", "evil.example")
	req.Header.Set("Origin", "https://127.0.0.1:8443")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(body) != "hello-upstream" {
		t.Fatalf("unexpected body: %q", string(body))
	}
	if resp.Header.Get("X-Seen-Proto") != "https" || resp.Header.Get("X-Seen-Host") != "127.0.0.1:8443" || resp.Header.Get("X-Seen-Req-Host") != "127.0.0.1:8080" || resp.Header.Get("X-Seen-Origin") != "http://127.0.0.1:8080" {
		t.Fatalf("header mismatch: proto=%q xfhost=%q reqHost=%q origin=%q", resp.Header.Get("X-Seen-Proto"), resp.Header.Get("X-Seen-Host"), resp.Header.Get("X-Seen-Req-Host"), resp.Header.Get("X-Seen-Origin"))
	}

	// 3. Foreign Origin must NEVER be rewritten (forwarded untouched for edge to reject).
	reqEvil, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/api/test", nil)
	reqEvil.Header.Set("Origin", "https://evil.example")
	resp, err = client.Do(reqEvil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("X-Seen-Origin") != "https://evil.example" {
		t.Fatalf("foreign Origin must not be rewritten, got %q", resp.Header.Get("X-Seen-Origin"))
	}

	// 4. WebSocket 101 Upgrade must translate exact matching Origin and tunnel bidirectionally.
	tlsConn, err := tls.Dial("tcp", proxySrv.Listener.Addr().String(), &tls.Config{
		RootCAs:    roots,
		ServerName: "127.0.0.1",
	})
	if err != nil {
		t.Fatal(err)
	}
	defer tlsConn.Close()
	_, err = tlsConn.Write([]byte("GET /net/v1/ws HTTP/1.1\r\nHost: 127.0.0.1:8443\r\nOrigin: https://127.0.0.1:8443\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"))
	if err != nil {
		t.Fatal(err)
	}
	br := bufio.NewReader(tlsConn)
	statusLine, err := br.ReadString('\n')
	if err != nil || !strings.Contains(statusLine, "101 Switching Protocols") {
		t.Fatalf("expected 101 upgrade, got %q err=%v", statusLine, err)
	}
	seenHeaders := map[string]string{}
	for {
		line, err := br.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if line == "\r\n" {
			break
		}
		if k, v, ok := strings.Cut(strings.TrimRight(line, "\r\n"), ":"); ok {
			seenHeaders[strings.ToLower(strings.TrimSpace(k))] = strings.TrimSpace(v)
		}
	}
	if seenHeaders["x-seen-req-host"] != "127.0.0.1:8080" || seenHeaders["x-seen-origin"] != "http://127.0.0.1:8080" || seenHeaders["x-seen-host"] != "127.0.0.1:8443" {
		t.Fatalf("unexpected WS upgrade headers: %+v", seenHeaders)
	}
	if _, err := tlsConn.Write([]byte("ping\n")); err != nil {
		t.Fatal(err)
	}
	reply, err := br.ReadString('\n')
	if err != nil || reply != "echo:ping\n" {
		t.Fatalf("expected tunneled echo:ping, got %q err=%v", reply, err)
	}
}

func TestPickCollabTLSInternalIP(t *testing.T) {
	addr, err := pickCollabTLSInternalIP("192.0.2.128/26", "192.0.2.160/27", "192.0.2.138", "")
	if err != nil {
		t.Fatal(err)
	}
	if addr.String() != "192.0.2.139" {
		t.Fatalf("expected 192.0.2.139, got %s", addr)
	}
	// Explicit valid static IP is preserved.
	addr, err = pickCollabTLSInternalIP("192.0.2.128/26", "192.0.2.160/27", "192.0.2.138", "192.0.2.140")
	if err != nil || addr.String() != "192.0.2.140" {
		t.Fatalf("expected explicit 192.0.2.140, got %s err=%v", addr, err)
	}
	// Explicit IP inside dynamic range or colliding with edge IP is rejected.
	if _, err := pickCollabTLSInternalIP("192.0.2.128/26", "192.0.2.160/27", "192.0.2.138", "192.0.2.165"); err == nil {
		t.Fatal("expected rejection for IP inside dynamic range")
	}
	if _, err := pickCollabTLSInternalIP("192.0.2.128/26", "192.0.2.160/27", "192.0.2.138", "192.0.2.138"); err == nil {
		t.Fatal("expected rejection for edge IP collision")
	}
	// Wraps around below edgeIP when edgeIP is the last address before dynamic range.
	addr, err = pickCollabTLSInternalIP("192.0.2.128/26", "192.0.2.160/27", "192.0.2.159", "")
	if err != nil || addr.String() != "192.0.2.130" {
		t.Fatalf("expected wrap-around 192.0.2.130, got %s err=%v", addr, err)
	}
}
