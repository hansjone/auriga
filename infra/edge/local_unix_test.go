//go:build !windows

package main

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"path/filepath"
	"testing"
	"time"
)

func dialLocalIngress(ctx context.Context, u *url.URL) (net.Conn, error) {
	if u.Scheme != "unix" {
		return nil, fmt.Errorf("named pipes require Windows")
	}
	return (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "unix", u.Path)
}

func localTestListener(t *testing.T) (net.Listener, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ingress.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	return ln, "unix://" + path
}
