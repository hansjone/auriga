package storage

import (
	"archive/tar"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

type canceledArchiveSource struct{ cancel func() }

func (s canceledArchiveSource) Read(p []byte) (int, error) {
	s.cancel()
	p[0] = 'x'
	return 1, nil
}

func TestArchiveLegacyWorkspaceStopsBeforeFreeSpaceReserve(t *testing.T) {
	free := archiveFreeReserve + 3
	w := archiveBudgetWriter{target: io.Discard, available: func() (uint64, error) { return free, nil }}
	if n, err := w.Write([]byte("abc")); n != 3 || err != nil {
		t.Fatal(n, err)
	}
	free = archiveFreeReserve
	if n, err := w.Write([]byte("d")); n != 0 || err == nil {
		t.Fatal(n, err)
	}
}

func TestArchiveLegacyWorkspaceChecksCancellationBetweenReads(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	n, err := io.Copy(io.Discard, archiveReader{ctx: ctx, source: canceledArchiveSource{cancel}})
	if n != 1 || !errors.Is(err, context.Canceled) {
		t.Fatal(n, err)
	}
}

func TestArchiveLegacyWorkspacePreservesSourceAndVerifiesRetry(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const op = "22222222-2222-4222-8222-222222222222"
	layout := &Layout{InstancesDir: t.TempDir()}
	p, err := layout.Ensure(id, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	workspace := filepath.Join(p.Home, "workspace")
	file := filepath.Join(workspace, "memo.txt")
	if err := os.WriteFile(file, []byte("keep me"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(p.Home, ".dsh", "outside"), []byte("not workspace"), 0600); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	if err := os.Chmod(out, 0700); err != nil {
		t.Fatal(err)
	}
	checks := 0
	stopped := func(context.Context) error { checks++; return nil }
	archive := func(op string) (string, error) {
		return ArchiveLegacyWorkspace(t.Context(), layout, out, id, op, stopped, func(link func() error) error { return link() })
	}
	first, err := archive(op)
	if err != nil || checks != 2 {
		t.Fatal(first, err, checks)
	}
	second, err := archive(op)
	if err != nil || first != second || checks != 4 {
		t.Fatal(second, err, checks)
	}
	f, err := os.Open(filepath.Join(out, id+"-"+op+".tar"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	tr := tar.NewReader(f)
	if h, err := tr.Next(); err != nil || h.Name != "./" {
		t.Fatal(h, err)
	}
	if h, err := tr.Next(); err != nil || h.Name != "memo.txt" {
		t.Fatal(h, err)
	}
	if contents, err := io.ReadAll(tr); err != nil || string(contents) != "keep me" {
		t.Fatal(string(contents), err)
	}
	if h, err := tr.Next(); !errors.Is(err, io.EOF) {
		t.Fatal(h, err)
	}
	if contents, err := os.ReadFile(file); err != nil || string(contents) != "keep me" {
		t.Fatal(string(contents), err)
	}
	if err := os.WriteFile(file, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := archive(op); err == nil {
		t.Fatal("changed source treated as same archive")
	}
	if err := os.Symlink("../.dsh/outside", filepath.Join(workspace, "outside")); err != nil {
		t.Fatal(err)
	}
	if _, err := archive("33333333-3333-4333-8333-333333333333"); err == nil {
		t.Fatal("archive followed symlink")
	}
	if paths, err := os.ReadDir(out); err != nil || len(paths) != 1 {
		t.Fatal(paths, err)
	}
}

func TestArchiveLegacyWorkspaceDoesNotPublishWithoutFinalStopProof(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const op = "22222222-2222-4222-8222-222222222222"
	layout := &Layout{InstancesDir: t.TempDir()}
	if _, err := layout.Ensure(id, 0, 0); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	if err := os.Chmod(out, 0700); err != nil {
		t.Fatal(err)
	}
	rechecks := 0
	_, err := ArchiveLegacyWorkspace(t.Context(), layout, out, id, op, func(context.Context) error {
		rechecks++
		if rechecks == 2 {
			return errors.New("stop proof lost")
		}
		return nil
	}, func(link func() error) error { return link() })
	if err == nil || rechecks != 2 {
		t.Fatal(err, rechecks)
	}
	if paths, err := os.ReadDir(out); err != nil || len(paths) != 0 {
		t.Fatal(paths, err)
	}
}

func TestArchiveEntryRequiresMountOfInstanceStorage(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "workspace"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "note"), []byte("note"), 0600); err != nil {
		t.Fatal(err)
	}
	parent, err := os.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = parent.Close() }()
	mount, err := MountID(int(parent.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"workspace", "note"} {
		if f, err := openArchiveEntry(parent, name, mount+"0"); err == nil {
			_ = f.Close()
			t.Fatal("accepted entry on another mount", name)
		}
		f, err := openArchiveEntry(parent, name, mount)
		if err != nil {
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
