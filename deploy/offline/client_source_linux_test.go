package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrivilegedClientSourceTrust(t *testing.T) {
	root := clientSourceRoot(t)
	current := currentInvocation()
	current.Root = true
	cfg := &siteConfig{Source: &siteSource{Dir: &root}}
	oldParent, oldOwner := siteParentCheck, siteOwnerOf
	t.Cleanup(func() { siteParentCheck, siteOwnerOf = oldParent, oldOwner })
	siteOwnerOf = func(os.FileInfo) (uint32, error) { return 0, nil }
	siteParentCheck = func(string) error { return nil }
	if _, err := resolveClientSource("", &siteConfig{}, current); err == nil {
		t.Fatal("privileged working-directory fallback")
	}
	if got, err := resolveClientSource("", cfg, current); err != nil || got != root {
		t.Fatal(got, err)
	}
	child := filepath.Join(root, "scripts", "client-release", "site-deps.mjs")
	if err := os.Chmod(child, 0664); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveClientSource(root, cfg, current); err == nil || !strings.Contains(err.Error(), "site-deps.mjs") {
		t.Fatal("writable source accepted", err)
	}
	if err := os.Chmod(child, 0644); err != nil {
		t.Fatal(err)
	}
	siteOwnerOf = func(info os.FileInfo) (uint32, error) {
		if info.Name() == "site-deps.mjs" {
			return 1000, nil
		}
		return 0, nil
	}
	if _, err := resolveClientSource("", cfg, current); err == nil {
		t.Fatal("source file owned by other user accepted")
	}
	siteOwnerOf = func(os.FileInfo) (uint32, error) { return 0, nil }
	if err := os.Symlink(child, filepath.Join(root, "linked.mjs")); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveClientSource("", cfg, current); err == nil {
		t.Fatal("indirect source file accepted")
	}
}
