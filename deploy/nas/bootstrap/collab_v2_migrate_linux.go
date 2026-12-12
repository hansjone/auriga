//go:build linux

package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/hansjone/auriga/deploy/bootstrap/collab"
	"golang.org/x/sys/unix"
)

// Preflight must not create a lock or touch the seal. Recheck under
// nasRotationLocked when promoting to catch intervening rotations.
func checkMigrationDirectories(parent string) error {
	if err := nasRotationDirectory(filepath.Join(parent, "collab-runtime"), 0); err != nil {
		return err
	}
	for _, leaf := range []string{"collab-source.v1", "collab-runtime.v1"} {
		if _, err := os.Lstat(filepath.Join(parent, leaf)); !os.IsNotExist(err) {
			return fmt.Errorf("msgnet v2 previous archive exists, inspect before continuing")
		}
	}
	ops := filepath.Join(parent, "collab-operations")
	if _, err := os.Lstat(ops); os.IsNotExist(err) {
		return nil
	}
	if err := nasRotationDirectory(ops, 0); err != nil {
		return err
	}
	if _, err := os.Lstat(filepath.Join(ops, ".pending")); !os.IsNotExist(err) {
		return fmt.Errorf("msgnet v2 interrupted rotation")
	}
	var st unix.Stat_t
	if err := unix.Lstat(filepath.Join(ops, ".lock"), &st); err != unix.ENOENT && (err != nil || st.Uid != 0 || st.Gid != 0 || st.Mode&07777 != 0600 || st.Nlink != 1 || st.Mode&unix.S_IFMT != unix.S_IFREG) {
		return fmt.Errorf("msgnet v2 rotation lock metadata refused")
	}
	return nil
}

// A sealed v1 deployment already has database roles. Read the credentials from
// its verified source instead of inventing new passwords for existing roles.
func (v *collabV2Input) importLegacySource(source, baseHash, presentation string) (string, error) {
	receipt, err := checkNASCollabSource(source, baseHash)
	if err != nil || receipt.Origin != presentation {
		return "", fmt.Errorf("msgnet v2 legacy receipt or origin mismatch")
	}
	if err := checkStageSealedBinding(filepath.Dir(source), map[string]string{
		"tenantId": v.Spec.TenantID, "realm": v.Spec.Realm, "rootKid": v.Spec.RootKid, "rootFingerprint": v.Spec.RootFingerprint,
	}, 0); err != nil {
		return "", err
	}
	props, err := collab.ReadFile(filepath.Join(source, "collab-installation", "collab.properties"), 65536, true)
	if err != nil {
		return "", err
	}
	defer clear(props)
	seed, err := collab.ReadFile(filepath.Join(source, "network-platform", "collab.secret"), 128, true)
	if err != nil {
		return "", err
	}
	defer clear(seed)
	for _, line := range bytes.Split(props, []byte("\n")) {
		k, value, ok := bytes.Cut(line, []byte("="))
		if !ok {
			continue
		}
		switch string(k) {
		case "spring.datasource.password":
			v.legacyApp = bytes.Clone(value)
		case "spring.flyway.password":
			v.legacyOwner = bytes.Clone(value)
		}
	}
	v.legacySeed = bytes.Clone(seed)
	for _, token := range [][]byte{v.legacyApp, v.legacyOwner, v.legacySeed} {
		if len(token) != 43 {
			return "", fmt.Errorf("msgnet v2 legacy credential format refused")
		}
		var raw [32]byte
		n, err := base64.RawURLEncoding.Strict().Decode(raw[:], token)
		clear(raw[:])
		if err != nil || n != len(raw) {
			return "", fmt.Errorf("msgnet v2 legacy credential format refused")
		}
	}
	return receipt.Materials, nil
}

func (v *collabV2Input) preflight(source, baseHash, presentation string) (string, error) {
	if err := checkNASCollabParent(filepath.Dir(source)); err != nil {
		return "", err
	}
	if _, err := os.Lstat(source + ".pending"); !os.IsNotExist(err) {
		return "", fmt.Errorf("msgnet v2 interrupted activation")
	}
	// Bind the original sealed deployment and its public origin as well as the inputs.
	fingerprint := func(prior string) string {
		return nasRotationHash([]byte(baseHash + "|" + presentation + "|" + prior + "|" + v.Digest()))
	}
	if _, err := os.Lstat(source); os.IsNotExist(err) {
		return "fresh:" + fingerprint(""), nil
	} else if err != nil {
		return "", err
	}
	if _, err := os.Lstat(filepath.Join(source, "msgnet-v2.marker")); err == nil {
		receipt, err := checkNASCollabV2Source(source, baseHash)
		if err != nil || receipt.Origin != presentation || receipt.Input != v.Digest() {
			return "", fmt.Errorf("msgnet v2 sealed installation differs from supplied inputs")
		}
		return "installed:" + fingerprint(receipt.Materials), nil
	} else if !os.IsNotExist(err) {
		return "", err
	}
	prior, err := v.importLegacySource(source, baseHash, presentation)
	if err != nil {
		return "", err
	}
	if err := checkMigrationDirectories(filepath.Dir(source)); err != nil {
		return "", err
	}
	return "migration:" + fingerprint(prior) + ":" + v.migrationBinding(), nil
}

// The checked source is switched in a single exchange. Preserve the old
// activation and writable runtime as evidence, never as an automatic rollback.
// No v1 state is copied to the new signing floor.
func promoteMigratedV2(stage, source, baseHash string, prior *nasCollabReceipt) error {
	parent := filepath.Dir(source)
	runtime := filepath.Join(parent, "collab-runtime")
	ops := filepath.Join(parent, "collab-operations")
	promote := func() error {
		checked, err := checkNASCollabSource(source, baseHash)
		if err != nil || *checked != *prior {
			return fmt.Errorf("msgnet v2 original source changed during migration")
		}
		if _, err := checkNASCollabV2Source(stage, baseHash); err != nil {
			return err
		}
		if err := checkMigrationDirectories(parent); err != nil {
			return err
		}
		if err := unix.Renameat2(unix.AT_FDCWD, runtime, unix.AT_FDCWD, runtime+".v1", unix.RENAME_NOREPLACE); err != nil {
			return err
		}
		if err := unix.Renameat2(unix.AT_FDCWD, stage, unix.AT_FDCWD, source, unix.RENAME_EXCHANGE); err != nil {
			if restoreErr := unix.Renameat2(unix.AT_FDCWD, runtime+".v1", unix.AT_FDCWD, runtime, unix.RENAME_NOREPLACE); restoreErr != nil {
				return fmt.Errorf("msgnet v2 switch failed, preserved legacy runtime needs inspection: %w", restoreErr)
			}
			return err
		}
		// The checked v2 source is now live. Only the old source remains in stage.
		if err := unix.Renameat2(unix.AT_FDCWD, stage, unix.AT_FDCWD, source+".v1", unix.RENAME_NOREPLACE); err != nil {
			return fmt.Errorf("msgnet v2 switched, archive pending legacy source: %w", err)
		}
		return nasRotationSync(parent)
	}
	if _, err := os.Lstat(ops); os.IsNotExist(err) {
		return promote()
	}
	if err := nasRotationDirectory(ops, 0); err != nil {
		return err
	}
	return nasRotationLocked(&nasRotation{root: ops, lockWait: 30 * time.Second}, promote)
}
