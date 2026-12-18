//go:build linux

package main

import (
	"net"
	"os"
	"path/filepath"
	"testing"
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
