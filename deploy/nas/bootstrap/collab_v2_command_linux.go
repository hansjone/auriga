//go:build linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"

	"github.com/hansjone/auriga/deploy/bootstrap/collab"
	"github.com/hansjone/auriga/infra/gen/deploymentconfig"
)

func nasCollabV2Command(args []string) error {
	f := flag.NewFlagSet("collab-v2", flag.ContinueOnError)
	base := f.String("base", "", "sealed NAS materials")
	out := f.String("out", "", "separate root-owned activation source")
	installation := f.String("installation", "", "staged msgnet v2 installation directory")
	rootPublic := f.String("root-public", "", "44-byte Ed25519 SPKI root public key file")
	identityKey := f.String("projector-identity-key", "", "Ed25519 PKCS#8 DER projector identity private key")
	sealingKey := f.String("projector-sealing-key", "", "X25519 PKCS#8 DER projector sealing private key")
	origin := f.String("public-origin", "", "approved HTTPS presentation origin")
	check := f.Bool("check", false, "verify existing v2 activation without writing")
	stopped := f.Bool("stopped-confirmed", false, "operator stopped platform, edge, network and collab")
	verifyInput := f.Bool("verify-input", false, "validate v2 materials against sealed base without stopping services or writing")
	stageOnly := f.Bool("stage", false, "stage finalized v2 installation into config/message-network/installation")
	configDir := f.String("config", "", "NAS config directory (for -stage)")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	if *stageOnly {
		if f.NArg() != 0 || *installation == "" || *configDir == "" || *base != "" || *out != "" || *rootPublic != "" || *identityKey != "" || *sealingKey != "" || *check || *stopped || *verifyInput || os.Geteuid() != 0 {
			return fmt.Errorf("collab-v2 -stage requires root, installation and config")
		}
		return stageCollabV2Installation(*installation, *configDir)
	}
	if *verifyInput {
		if f.NArg() != 0 || *base == "" || *installation == "" || *rootPublic == "" || *identityKey == "" || *sealingKey == "" || *out != "" || *check || *stopped || os.Geteuid() != 0 {
			return fmt.Errorf("collab-v2 -verify-input requires root, base, installation, root-public and projector keys")
		}
		accessRaw, err := os.ReadFile(filepath.Join(*base, "access.json"))
		if err != nil {
			return err
		}
		access, err := deploymentconfig.Load(accessRaw)
		if err != nil {
			return err
		}
		if _, err := nasCollabOrigin(access, *origin, os.Getenv("AURIGA_LINKS_ALLOWED_ORIGINS")); err != nil {
			return err
		}
		v, err := readCollabV2Input(*installation, *rootPublic, *identityKey, *sealingKey, access.TenantID())
		if err != nil {
			return err
		}
		v.Clear()
		return nil
	}
	if f.NArg() != 0 || *base == "" || *out == "" || os.Geteuid() != 0 {
		return fmt.Errorf("collab-v2 requires root, base and output")
	}
	if err := checkNASCollabParent(filepath.Dir(*out)); err != nil {
		return err
	}
	if !filepath.IsAbs(*out) || filepath.Clean(*out) != *out || strings.Contains(*out, "\\") {
		return fmt.Errorf("canonical collab-v2 output required")
	}
	if _, err := os.Lstat(*out + ".pending"); !os.IsNotExist(err) {
		return fmt.Errorf("interrupted NAS collab activation; inspect pending source")
	}
	accessRaw, err := os.ReadFile(filepath.Join(*base, "access.json"))
	if err != nil {
		return err
	}
	access, err := deploymentconfig.Load(accessRaw)
	if err != nil {
		return err
	}
	presentation, err := nasCollabOrigin(access, *origin, os.Getenv("AURIGA_LINKS_ALLOWED_ORIGINS"))
	if err != nil {
		return err
	}
	baseHash, err := verifyNASCollabBase(*base)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(*out); err == nil {
		receipt, err := checkNASCollabV2Source(*out, baseHash)
		if err != nil {
			return err
		}
		if receipt.Origin != presentation {
			return fmt.Errorf("NAS collab-v2 presentation changed")
		}
		if *check {
			if *installation != "" || *stopped {
				return fmt.Errorf("invalid collab-v2 check arguments")
			}
			return nil
		}
		v, err := readCollabV2Input(*installation, *rootPublic, *identityKey, *sealingKey, access.TenantID())
		if err != nil {
			return err
		}
		defer v.Clear()
		if v.Digest() != receipt.Input {
			return fmt.Errorf("NAS collab-v2 inputs changed")
		}
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	if *check {
		return fmt.Errorf("NAS collab-v2 activation is absent")
	}
	if !*stopped {
		return fmt.Errorf("stop NAS platform edge network collab before first activation")
	}
	v, err := readCollabV2Input(*installation, *rootPublic, *identityKey, *sealingKey, access.TenantID())
	if err != nil {
		return err
	}
	defer v.Clear()
	inputHash := v.Digest()
	stage := *out + ".pending"
	if err := os.Mkdir(stage, 0700); err != nil {
		return fmt.Errorf("NAS collab-v2 activation lock refused")
	}
	if err := writeCollabV2From(stage, *base, v, access, presentation); err != nil {
		return err
	}
	digest, err := nasCollabV2SourceDigest(stage, v.HasNodePins)
	if err != nil {
		return err
	}
	fresh, err := verifyNASCollabBase(*base)
	if err != nil || fresh != baseHash {
		return fmt.Errorf("NAS base changed during activation")
	}
	raw, err := json.Marshal(nasCollabReceipt{Version: 2, Base: baseHash, Input: inputHash, Materials: digest, Origin: presentation})
	if err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(stage, "activation.receipt"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = file.Write(raw)
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(stage, *out)
}

func nasCollabV2Files(hasNodePins bool) []string {
	files := []string{
		"collab-installation/authority.json",
		"collab-installation/browser.crt",
		"collab-installation/ca.crt",
		"collab-installation/client.crt",
		"collab-installation/client.key",
		"collab-installation/collab.properties",
		"collab-installation/control.json",
		"collab-installation/identities.json",
		"collab-installation/installation.json",
		"collab-installation/installation.sha256",
		"collab-installation/kek.bin",
		"collab-installation/root-public.der",
		"collab-installation/runtime-private.der",
		"collab-installation/server.crt",
		"collab-installation/server.key",
		"edge.config.json",
		"msgnet-v2.marker",
		"network-platform/collab.secret",
		"network-platform/gateway.secret",
		"network-platform/managed-network.json",
		"network-platform/platform.properties",
		"network/root-public.der",
		"network/runtime.json",
		"pki/ca.crt",
		"pki/edge-collab.crt",
		"pki/edge-collab.key",
		"projector/ca.crt",
		"projector/config.json",
		"projector/identity.der",
		"projector/projector.crt",
		"projector/projector.key",
		"projector/root-public.der",
		"projector/sealing.der",
		"roles.sql",
	}
	if hasNodePins {
		files = append(files, "collab-installation/node-control-pins.json")
	}
	sort.Strings(files)
	return files
}

func nasCollabV2SourceDigest(dir string, hasNodePins bool) (string, error) {
	fileList := nasCollabV2Files(hasNodePins)
	allowed := map[string]bool{".": true, "activation.receipt": true}
	for _, name := range fileList {
		allowed[name] = true
		allowed[filepath.ToSlash(filepath.Dir(name))] = true
	}
	if err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil || !allowed[filepath.ToSlash(rel)] {
			return fmt.Errorf("unknown NAS collab-v2 material")
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || st.Uid != 0 || st.Gid != 0 {
			return fmt.Errorf("NAS collab-v2 owner refused")
		}
		if entry.IsDir() {
			if info.Mode().Perm() != 0700 {
				return fmt.Errorf("NAS collab-v2 directory refused")
			}
		} else if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || st.Nlink != 1 {
			return fmt.Errorf("NAS collab-v2 leaf refused")
		}
		return nil
	}); err != nil {
		return "", err
	}
	h := sha256.New()
	for _, name := range fileList {
		raw, err := collab.ReadFile(filepath.Join(dir, filepath.FromSlash(name)), 1<<20, true)
		if err != nil {
			return "", err
		}
		sum := sha256.Sum256(raw)
		clear(raw)
		_, _ = fmt.Fprintf(h, "%s:%x\n", name, sum)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func checkNASCollabV2Source(out, baseHash string) (*nasCollabReceipt, error) {
	raw, err := collab.ReadFile(filepath.Join(out, "activation.receipt"), 65536, true)
	if err != nil {
		return nil, err
	}
	var receipt nasCollabReceipt
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&receipt) != nil || decoder.Decode(new(any)) != io.EOF || receipt.Version != 2 || receipt.Base != baseHash || len(receipt.Input) != 64 {
		return nil, fmt.Errorf("NAS collab-v2 receipt refused")
	}
	_, pinErr := os.Lstat(filepath.Join(out, "collab-installation", "node-control-pins.json"))
	hasNodePins := pinErr == nil
	digest, err := nasCollabV2SourceDigest(out, hasNodePins)
	if err != nil || digest != receipt.Materials {
		return nil, fmt.Errorf("NAS collab-v2 source changed")
	}
	return &receipt, nil
}
