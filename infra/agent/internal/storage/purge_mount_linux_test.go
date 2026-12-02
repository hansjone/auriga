package storage

import (
	"os"
	"strings"
	"testing"
)

func TestInstancePurgeUsesRealMountTable(t *testing.T) {
	// Use the real procfs mount; do not create a mount or remove from /proc.
	if err := checkInstancePurgeMounts("/proc"); err == nil || !strings.Contains(err.Error(), "mountpoint") {
		t.Fatalf("did not reject real mountpoint: %v", err)
	}
	root := t.TempDir()
	if err := checkInstancePurgeMounts(root); err != nil {
		t.Fatalf("rejected an ordinary directory below a mount: %v", err)
	}
	raw, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, row := range strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n") {
		if fields := strings.Fields(row); len(fields) > 4 && fields[4] != "/" {
			lines = append(lines, row)
		}
	}
	if err := rejectInstanceMounts(strings.NewReader(strings.Join(lines, "\n")), "/"); err == nil || !strings.Contains(err.Error(), "mountpoint") {
		t.Fatalf("did not reject a real mounted descendant: %v", err)
	}
}

func TestInstancePurgeRejectsInvalidMountTable(t *testing.T) {
	for _, text := range []string{"", "invalid\n"} {
		if err := rejectInstanceMounts(strings.NewReader(text), "/example/instance"); err == nil {
			t.Fatalf("accepted invalid mount table: %q", text)
		}
	}
}
