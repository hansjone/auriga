package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func nasCollabTLSInitCommand(args []string) error {
	f := flag.NewFlagSet("collab-tls-init", flag.ContinueOnError)
	outDir := f.String("out", "", "output directory for internal CA and IP SAN TLS certificate")
	ipStr := f.String("ip", "", "canonical IPv4 address for the HTTPS/WSS endpoint")
	port := f.Int("port", 8443, "TCP port for the HTTPS/WSS endpoint (1-65535)")
	days := f.Int("days", 825, "leaf certificate validity in days (1-3650)")
	internalSubnet := f.String("internal-subnet", "", "optional internal Docker bridge IPv4 CIDR for static proxy IP selection")
	internalDynamic := f.String("internal-dynamic-range", "", "optional dynamic IPv4 CIDR excluded from static proxy IP selection")
	edgeIP := f.String("edge-ip", "", "optional fixed edge internal IPv4 excluded from static proxy IP selection")
	existingInternalIP := f.String("internal-ip", "", "optional explicit fixed internal IPv4 for collab-tls-proxy")
	if err := f.Parse(args); err != nil {
		return err
	}
	if f.NArg() != 0 || *outDir == "" || *ipStr == "" {
		return fmt.Errorf("collab-tls-init requires -out and -ip")
	}
	if *port < 1 || *port > 65535 {
		return fmt.Errorf("invalid collab TLS port: %d", *port)
	}
	if *days < 1 || *days > 3650 {
		return fmt.Errorf("invalid collab TLS validity days: %d", *days)
	}
	trimmedIP := strings.TrimSpace(*ipStr)
	ip := net.ParseIP(trimmedIP)
	ip4 := ip.To4()
	if ip == nil || ip4 == nil || ip4.String() != trimmedIP || ip4.IsUnspecified() || ip4.IsMulticast() {
		return fmt.Errorf("invalid canonical IPv4 address for collab TLS: %q", *ipStr)
	}
	var chosenInternalIP string
	if *internalSubnet != "" || *internalDynamic != "" || *edgeIP != "" || *existingInternalIP != "" {
		addr, err := pickCollabTLSInternalIP(*internalSubnet, *internalDynamic, *edgeIP, *existingInternalIP)
		if err != nil {
			return err
		}
		chosenInternalIP = addr.String()
	}
	if err := initCollabTLSMaterials(*outDir, ip4, *port, time.Duration(*days)*24*time.Hour); err != nil {
		return err
	}
	if chosenInternalIP != "" {
		internalIPPath := filepath.Join(*outDir, "internal-ip.txt")
		if err := rejectSymlinkIfPresent(internalIPPath); err != nil {
			return err
		}
		writeFile(internalIPPath, []byte(chosenInternalIP+"\n"), 0o644)
	}
	return nil
}

func pickCollabTLSInternalIP(subnetStr, dynamicRangeStr, edgeIPStr, existingStr string) (netip.Addr, error) {
	subnet, err := netip.ParsePrefix(strings.TrimSpace(subnetStr))
	if err != nil || !subnet.Addr().Is4() || subnet.Masked() != subnet || subnet.Bits() < 8 || subnet.Bits() > 30 {
		return netip.Addr{}, fmt.Errorf("invalid internal subnet for collab TLS proxy: %q", subnetStr)
	}
	dynamic, err := netip.ParsePrefix(strings.TrimSpace(dynamicRangeStr))
	if err != nil || !dynamic.Addr().Is4() || dynamic.Masked() != dynamic || !subnet.Contains(dynamic.Addr()) || dynamic.Bits() < subnet.Bits() {
		return netip.Addr{}, fmt.Errorf("invalid internal dynamic range for collab TLS proxy: %q", dynamicRangeStr)
	}
	edge, err := netip.ParseAddr(strings.TrimSpace(edgeIPStr))
	if err != nil || !edge.Is4() || !subnet.Contains(edge) {
		return netip.Addr{}, fmt.Errorf("invalid internal edge IP for collab TLS proxy: %q", edgeIPStr)
	}
	first := subnet.Addr().As4()
	base := uint32(first[0])<<24 | uint32(first[1])<<16 | uint32(first[2])<<8 | uint32(first[3])
	size := uint32(1) << (32 - subnet.Bits())
	broadcast := base + size - 1
	gateway := base + 1
	toAddr := func(v uint32) netip.Addr {
		return netip.AddrFrom4([4]byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)})
	}
	valid := func(a netip.Addr) bool {
		if !a.Is4() || !subnet.Contains(a) || dynamic.Contains(a) || a == edge {
			return false
		}
		b := a.As4()
		v := uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
		return v != base && v != gateway && v != broadcast
	}
	if trimmed := strings.TrimSpace(existingStr); trimmed != "" {
		addr, err := netip.ParseAddr(trimmed)
		if err != nil || !addr.Is4() || addr.String() != trimmed || !valid(addr) {
			return netip.Addr{}, fmt.Errorf("invalid explicit AURIGA_INTERNAL_COLLAB_TLS_IP: %q", existingStr)
		}
		return addr, nil
	}
	eb := edge.As4()
	edgeVal := uint32(eb[0])<<24 | uint32(eb[1])<<16 | uint32(eb[2])<<8 | uint32(eb[3])
	for v := edgeVal + 1; v < broadcast; v++ {
		if cand := toAddr(v); valid(cand) {
			return cand, nil
		}
	}
	for v := gateway + 1; v < edgeVal; v++ {
		if cand := toAddr(v); valid(cand) {
			return cand, nil
		}
	}
	return netip.Addr{}, fmt.Errorf("no free static IPv4 available in internal subnet %s outside dynamic range %s", subnet, dynamic)
}

// formatCollabTLSOrigin returns the canonical HTTPS authority (omitting :443)
// and origin string matching infra/edge LinkOrigins expectations.
func formatCollabTLSOrigin(ip net.IP, port int) (publicHost, origin string) {
	host := ip.String()
	if port == 443 {
		return host, "https://" + host
	}
	publicHost = fmt.Sprintf("%s:%d", host, port)
	return publicHost, "https://" + publicHost
}

func rejectSymlinkIfPresent(path string) error {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing symlink target: %s", path)
	}
	return nil
}

func initCollabTLSMaterials(outDir string, ip net.IP, port int, validity time.Duration) error {
	ip4 := ip.To4()
	if ip4 == nil || ip4.IsUnspecified() || ip4.IsMulticast() {
		return fmt.Errorf("collab-tls-init requires a valid IPv4 address")
	}
	if !filepath.IsAbs(outDir) || filepath.Clean(outDir) != outDir {
		return fmt.Errorf("canonical absolute -out directory required")
	}
	if info, err := os.Lstat(outDir); err == nil {
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("collab-tls output path must be a real directory")
		}
	} else if os.IsNotExist(err) {
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			return err
		}
	} else {
		return err
	}

	caCertPath := filepath.Join(outDir, "ca.crt")
	caKeyPath := filepath.Join(outDir, "ca.key")
	serverCertPath := filepath.Join(outDir, "server.crt")
	serverKeyPath := filepath.Join(outDir, "server.key")
	originPath := filepath.Join(outDir, "origin.txt")
	caSHA256Path := filepath.Join(outDir, "ca-sha256.txt")

	for _, p := range []string{caCertPath, caKeyPath, serverCertPath, serverKeyPath, originPath, caSHA256Path} {
		if err := rejectSymlinkIfPresent(p); err != nil {
			return err
		}
	}

	_, origin := formatCollabTLSOrigin(ip4, port)

	hasCACert := fileExists(caCertPath)
	hasCAKey := fileExists(caKeyPath)
	if hasCACert != hasCAKey {
		return fmt.Errorf("incomplete existing collab TLS CA state (ca.crt=%v ca.key=%v); refusing to silently regenerate", hasCACert, hasCAKey)
	}

	var (
		caKey  *ecdsa.PrivateKey
		caCert *x509.Certificate
		caPEM  []byte
	)
	if hasCACert && hasCAKey {
		var err error
		caCert, caPEM, err = loadCertificatePEM(caCertPath)
		if err != nil {
			return fmt.Errorf("load existing collab TLS CA cert: %w", err)
		}
		caKey, err = loadECDSAPrivateKeyPEM(caKeyPath)
		if err != nil {
			return fmt.Errorf("load existing collab TLS CA key: %w", err)
		}
		if !caCert.IsCA || time.Now().After(caCert.NotAfter) || time.Now().Before(caCert.NotBefore) {
			return fmt.Errorf("existing collab TLS CA cert is invalid or expired")
		}
		if !caKey.PublicKey.Equal(caCert.PublicKey) {
			return fmt.Errorf("existing collab TLS CA key does not match CA cert")
		}
		// If existing leaf certificate is valid for this IP and not expiring soon, reuse it.
		if leafMatchesIPAndValid(serverCertPath, serverKeyPath, caCert, ip4, time.Now().Add(30*24*time.Hour)) {
			writeFile(originPath, []byte(origin+"\n"), 0o644)
			sum := sha256.Sum256(caCert.Raw)
			writeFile(caSHA256Path, []byte(hex.EncodeToString(sum[:])+"\n"), 0o644)
			return nil
		}
	} else {
		var err error
		caKey, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return err
		}
		serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
		if err != nil {
			return err
		}
		now := time.Now()
		caTmpl := &x509.Certificate{
			SerialNumber: serial,
			Subject: pkix.Name{
				CommonName:   "Auriga Internal Collab CA",
				Organization: []string{"Auriga Local Site"},
			},
			NotBefore:             now.Add(-time.Hour),
			NotAfter:              now.Add(10 * 365 * 24 * time.Hour),
			KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
			BasicConstraintsValid: true,
			IsCA:                  true,
			MaxPathLenZero:        true,
		}
		caDER, err := x509.CreateCertificate(rand.Reader, caTmpl, caTmpl, &caKey.PublicKey, caKey)
		if err != nil {
			return err
		}
		caCert, err = x509.ParseCertificate(caDER)
		if err != nil {
			return err
		}
		caPEM = pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER})
		writeFile(caCertPath, caPEM, 0o644)
		writeFile(caKeyPath, pkcs8PEM(caKey), 0o600)
	}

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	leafSerial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	if err != nil {
		return err
	}
	now := time.Now()
	leafTmpl := &x509.Certificate{
		SerialNumber: leafSerial,
		Subject: pkix.Name{
			CommonName:   ip4.String(),
			Organization: []string{"Auriga Local Site"},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(validity),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IPAddresses:           []net.IP{ip4},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, caCert, &leafKey.PublicKey, caKey)
	if err != nil {
		return err
	}
	leafPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: leafDER})
	chainPEM := append(leafPEM, caPEM...)
	writeFile(serverCertPath, chainPEM, 0o644)
	writeFile(serverKeyPath, pkcs8PEM(leafKey), 0o600)
	writeFile(originPath, []byte(origin+"\n"), 0o644)
	sum := sha256.Sum256(caCert.Raw)
	writeFile(caSHA256Path, []byte(hex.EncodeToString(sum[:])+"\n"), 0o644)
	return nil
}

func loadCertificatePEM(path string) (*x509.Certificate, []byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, nil, fmt.Errorf("invalid PEM certificate: %s", path)
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, nil, err
	}
	return cert, raw, nil
}

func loadECDSAPrivateKeyPEM(path string) (*ecdsa.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, fmt.Errorf("invalid PEM private key: %s", path)
	}
	keyAny, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ecKey, ok := keyAny.(*ecdsa.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("expected ECDSA private key: %s", path)
	}
	return ecKey, nil
}

func leafMatchesIPAndValid(certPath, keyPath string, caCert *x509.Certificate, ip net.IP, minNotAfter time.Time) bool {
	if !fileExists(certPath) || !fileExists(keyPath) {
		return false
	}
	if _, err := tls.LoadX509KeyPair(certPath, keyPath); err != nil {
		return false
	}
	leaf, _, err := loadCertificatePEM(certPath)
	if err != nil {
		return false
	}
	if leaf.NotAfter.Before(minNotAfter) {
		return false
	}
	roots := x509.NewCertPool()
	roots.AddCert(caCert)
	if _, err := leaf.Verify(x509.VerifyOptions{
		Roots:     roots,
		DNSName:   ip.String(),
		KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}); err != nil {
		return false
	}
	for _, candidate := range leaf.IPAddresses {
		if candidate.Equal(ip) {
			return true
		}
	}
	return false
}

func canonicalHTTPOrigin(authority string) string {
	host := strings.TrimSuffix(authority, ":80")
	return "http://" + host
}

func nasTLSProxyCommand(args []string) error {
	f := flag.NewFlagSet("tls-proxy", flag.ContinueOnError)
	listenAddr := f.String("listen", "", "TLS listen address (e.g. 0.0.0.0:8443)")
	upstreamStr := f.String("upstream", "", "HTTP upstream base URL (e.g. http://edge:8080)")
	upstreamHost := f.String("upstream-host", "", "upstream edge portal Host[:port] matching access.json")
	certFile := f.String("cert", "", "TLS certificate chain PEM file")
	keyFile := f.String("key", "", "TLS private key PEM file")
	publicHost := f.String("public-host", "", "canonical external HTTPS Host[:port] for X-Forwarded-Host (omit :443)")
	if err := f.Parse(args); err != nil {
		return err
	}
	if f.NArg() != 0 || *listenAddr == "" || *upstreamStr == "" || *upstreamHost == "" || *certFile == "" || *keyFile == "" || *publicHost == "" {
		return fmt.Errorf("tls-proxy requires -listen, -upstream, -upstream-host, -cert, -key and -public-host")
	}
	upstream, err := url.Parse(*upstreamStr)
	if err != nil || upstream.Scheme != "http" || upstream.Host == "" || upstream.Path != "" || upstream.RawQuery != "" {
		return fmt.Errorf("invalid tls-proxy upstream: %q", *upstreamStr)
	}
	if strings.ContainsAny(*upstreamHost, "/\\ \r\n\t@") {
		return fmt.Errorf("invalid tls-proxy upstream-host: %q", *upstreamHost)
	}
	if strings.ContainsAny(*publicHost, "/\\ \r\n\t@") || strings.HasSuffix(*publicHost, ":443") {
		return fmt.Errorf("invalid canonical tls-proxy public-host: %q", *publicHost)
	}
	cert, err := tls.LoadX509KeyPair(*certFile, *keyFile)
	if err != nil {
		return fmt.Errorf("load tls-proxy certificate: %w", err)
	}
	handler := newCollabTLSProxyHandler(upstream, *upstreamHost, *publicHost)
	srv := &http.Server{
		Addr:              *listenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
		TLSConfig: &tls.Config{
			MinVersion:   tls.VersionTLS12,
			Certificates: []tls.Certificate{cert},
		},
	}

	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		return err
	}
	tlsLn := tls.NewListener(ln, srv.TLSConfig)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() {
		if err := srv.Serve(tlsLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

func newCollabTLSProxyHandler(upstream *url.URL, upstreamHost, publicHost string) http.Handler {
	publicOrigin := "https://" + publicHost
	upstreamOrigin := canonicalHTTPOrigin(upstreamHost)
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(upstream)
			// Match edge's access.json portal authority on Host so accessHandler accepts the hop,
			// while advertising the external HTTPS presentation origin via trusted X-Forwarded-*.
			pr.Out.Host = upstreamHost
			pr.Out.Header.Set("X-Forwarded-Proto", "https")
			pr.Out.Header.Set("X-Forwarded-Host", publicHost)
			if clientIP, _, err := net.SplitHostPort(pr.In.RemoteAddr); err == nil && clientIP != "" {
				pr.Out.Header.Set("X-Forwarded-For", clientIP)
			} else {
				pr.Out.Header.Del("X-Forwarded-For")
			}
			// Only translate Origin when the client supplies a single exact match for the
			// approved external HTTPS presentation origin; any missing, duplicate, or foreign
			// Origin is forwarded untouched so edge's strictOrigin check rejects it with 403.
			origins := pr.In.Header.Values("Origin")
			if len(origins) == 1 && origins[0] == publicOrigin {
				pr.Out.Header.Set("Origin", upstreamOrigin)
			}
		},
		Transport: &http.Transport{
			Proxy:                 nil,
			DialContext:           (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			ForceAttemptHTTP2:     false,
			MaxIdleConns:          128,
			IdleConnTimeout:       90 * time.Second,
			ExpectContinueTimeout: 1 * time.Second,
		},
		FlushInterval: -1,
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_auriga_tls_proxy_healthz" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			if r.Method == http.MethodGet {
				_, _ = w.Write([]byte("ok\n"))
			}
			return
		}
		proxy.ServeHTTP(w, r)
	})
}
