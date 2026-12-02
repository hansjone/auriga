//go:build linux

package runtime

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hansjone/auriga/infra/agent/internal/storage"
	"golang.org/x/sys/unix"
)

func TestEmptyPoolHistoryRequiresCanonicalSameMount(t *testing.T) {
	ctx := t.Context()
	mount := t.TempDir()
	members := filepath.Join(mount, "pool", "members")
	host := filepath.Join(members, ".host")
	sessions := filepath.Join(host, ".dsh", "sessions")
	checkMount := func(m, id string, _ int) error {
		if m != mount || id == "" {
			return fmt.Errorf("unexpected validated test root")
		}
		return nil
	}
	inspect := func() error { return inspectEmptyPoolHistory(ctx, mount, members, checkMount, storage.MountID) }
	if err := inspect(); err == nil {
		t.Fatal("missing pool root mistaken for absent history")
	}
	if err := os.MkdirAll(filepath.Dir(sessions), 0700); err != nil {
		t.Fatal(err)
	}
	if err := inspect(); err != nil {
		t.Fatalf("canonical missing history must pass: %v", err)
	}
	if err := os.Symlink(t.TempDir(), sessions); err != nil {
		t.Fatal(err)
	}
	if err := inspect(); err == nil {
		t.Fatal("byte-free symlink was accepted")
	}
	if err := os.Remove(sessions); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(sessions, 0700); err != nil {
		t.Fatal(err)
	}
	if err := inspect(); err != nil {
		t.Fatalf("canonical empty history must pass: %v", err)
	}
	seen := 0
	fakeMountID := func(fd int) (string, error) {
		seen++
		if seen == 4 {
			return "999999999", nil
		}
		return storage.MountID(fd)
	}
	if err := inspectEmptyPoolHistory(ctx, mount, members, checkMount, fakeMountID); err == nil {
		t.Fatal("different mount identity was accepted")
	}
	seen = 0
	fakeProcFailure := func(fd int) (string, error) {
		seen++
		if seen == 4 {
			return "", unix.ENOENT
		}
		return storage.MountID(fd)
	}
	if err := inspectEmptyPoolHistory(ctx, mount, members, checkMount, fakeProcFailure); err == nil {
		t.Fatal("proc fd mount proof failure mistaken for path absence")
	}
	file := filepath.Join(sessions, "existing.jsonl")
	if err := os.WriteFile(file, []byte("preserve"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := inspect(); err == nil {
		t.Fatal("known history was accepted")
	}
	if raw, err := os.ReadFile(file); err != nil || string(raw) != "preserve" {
		t.Fatalf("inspection modified user data: %q %v", raw, err)
	}
	if err := inspectEmptyPoolHistory(context.Background(), mount, members, trustedXFSHistoryMount, storage.MountID); err == nil {
		t.Fatal("ordinary directory was accepted as its own configured XFS mount")
	}
}

func TestConfirmHistoryMountIdentity(t *testing.T) {
	info := `41 40 7:0 / /pool\040quota rw - xfs /dev/loop0 rw,prjquota`
	if err := confirmHistoryMount(strings.NewReader(info), "/pool quota", "41"); err != nil {
		t.Fatal(err)
	}
	for _, row := range []string{
		`42 40 7:0 / /pool\040quota rw - xfs /dev/loop0 rw`,
		`41 40 7:0 / /nested rw - xfs /dev/loop0 rw`,
		`41 40 7:0 / /pool\040quota rw - ext4 /dev/loop0 rw`,
	} {
		if err := confirmHistoryMount(strings.NewReader(row), "/pool quota", "41"); err == nil {
			t.Fatalf("wrong mount accepted: %s", row)
		}
	}
}
