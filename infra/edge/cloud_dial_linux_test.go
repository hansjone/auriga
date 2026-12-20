//go:build linux

package main

import (
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCloudDialOnlySocketInOwnedDirectory(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "socket")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	addr := filepath.Join(dir, "gw")
	l, err := net.Listen("unix", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	c, err := dialCloud(t.Context(), addr)
	if err != nil {
		t.Fatal(err)
	}
	_ = c.Close()
	link := filepath.Join(dir, "alt")
	if err := os.Symlink(addr, link); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{link, filepath.Join(alias, "gw"), file} {
		if conn, err := dialCloud(t.Context(), path); err == nil {
			_ = conn.Close()
			t.Error("accepted a link or a non-socket")
		}
	}
}

// Run the permission cases using an ordinary Linux process, as in the Edge image.
func TestCloudRegisteredDirectoryPermissions(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("requires a non-root process")
	}
	root := t.TempDir()
	g, addresses, sessions := accessFixture(t, true, http.NotFoundHandler())
	closeAIAdminTransports(t, g)
	setupCloud(g, sessions, root)
	e := cloudTestEntry{t, g, addresses, &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{Proxy: nil}}, true}
	defer e.client.CloseIdleConnections()
	defer func() { _ = os.Chmod(root, 0700) }()
	for _, mode := range []os.FileMode{0000, 0400, 0100} {
		if err := os.Chmod(root, mode); err != nil {
			t.Fatal(err)
		}
		e.visit("portal", "GET", cloudMemberAPI, "", "", nil, 503)
		e.visit("admin", "GET", cloudAdminAPI, "", "", nil, 503)
	}
	if err := os.Chmod(root, 0500); err != nil {
		t.Fatal(err)
	}
	e.list("portal", 0)
	e.list("admin", 0)
}
