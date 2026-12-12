//go:build linux

package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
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
	expected := f.String("expected-input", "", "preflight fingerprint from the activation controller")
	stageOnly := f.Bool("stage", false, "stage finalized v2 installation into config/message-network/installation")
	configDir := f.String("config", "", "NAS config directory (for -stage)")
	recoverSeedFrom := f.String("recover-unused-seed-from", "", "verified failed first-install source; write an independent recovered seal to -out")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	if *recoverSeedFrom != "" && (*stageOnly || *verifyInput || *check || *configDir != "" || !*stopped || *installation == "") {
		return fmt.Errorf("unused seed recovery requires a stopped installation, verified inputs, and an independent output")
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
		presentation, err := nasCollabOrigin(access, *origin, os.Getenv("AURIGA_LINKS_ALLOWED_ORIGINS"))
		if err != nil {
			return err
		}
		v, err := readCollabV2Input(*installation, *rootPublic, *identityKey, *sealingKey, access.TenantID())
		if err != nil {
			return err
		}
		defer v.Clear()
		baseHash, err := verifyNASCollabBase(*base)
		if err != nil {
			return err
		}
		fingerprint, err := v.preflight(filepath.Join(filepath.Dir(*base), "collab-source"), baseHash, presentation)
		if err != nil {
			return err
		}
		if *expected != "" {
			if fingerprint != *expected || !strings.HasPrefix(fingerprint, "migration:") {
				return fmt.Errorf("msgnet v2 migration changed after preflight")
			}
			if err := v.verifyMigrationProof(os.Stdin); err != nil {
				return err
			}
		}
		fmt.Println(fingerprint)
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
	var prior *nasCollabReceipt
	if strings.HasPrefix(*expected, "migration:") {
		if *check || !*stopped || *recoverSeedFrom != "" || *out != filepath.Join(filepath.Dir(*base), "collab-source") {
			return fmt.Errorf("msgnet v2 migration requires stopped original deployment")
		}
		prior, err = checkNASCollabSource(*out, baseHash)
		if err != nil {
			return err
		}
	} else if _, err := os.Lstat(*out); err == nil {
		if *recoverSeedFrom != "" {
			return fmt.Errorf("unused seed recovery requires a new output directory")
		}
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
	if *recoverSeedFrom == "" {
		fingerprint, err := v.preflight(*out, baseHash, presentation)
		if err != nil {
			return err
		}
		if fingerprint != *expected {
			return fmt.Errorf("msgnet v2 activation changed after preflight")
		}
	}
	if prior != nil {
		if err := v.verifyMigrationProof(os.Stdin); err != nil {
			return err
		}
	}
	stage := *out + ".pending"
	if err := os.Mkdir(stage, 0700); err != nil {
		return fmt.Errorf("NAS collab-v2 activation lock refused")
	}
	if *recoverSeedFrom != "" {
		if err := writeNASCollabV2RecoveredSeed(stage, *recoverSeedFrom, baseHash, inputHash, presentation, v.HasNodePins); err != nil {
			return err
		}
	} else if err := writeCollabV2From(stage, *base, v, access, presentation); err != nil {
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
	if prior != nil {
		return promoteMigratedV2(stage, *out, baseHash, prior)
	}
	if err := os.Rename(stage, *out); err != nil {
		return err
	}
	return nasRotationSync(filepath.Dir(*out))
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

// Create a separate candidate from the failed first seal without changing DB or trust bytes.
// The site runbook must independently establish zero message tables and stop the consumers
// before it can promote this candidate. This routine never promotes it or changes the old seal.
func writeNASCollabV2RecoveredSeed(dst, src, baseHash, inputHash, origin string, hasNodePins bool) error {
	if !filepath.IsAbs(src) || filepath.Clean(src) != src || src == dst {
		return fmt.Errorf("invalid prior v2 seal path")
	}
	if err := checkNASCollabParent(filepath.Dir(src)); err != nil {
		return err
	}
	receipt, err := checkNASCollabV2Source(src, baseHash)
	if err != nil || receipt.Origin != origin || receipt.Input != inputHash {
		return fmt.Errorf("prior v2 seal does not match current approved inputs")
	}
	const leaf = "network-platform/collab.secret"
	const props = "network-platform/platform.properties"
	old, err := collab.ReadFile(filepath.Join(src, leaf), 128, true)
	if err != nil {
		return err
	}
	defer clear(old)
	decoded, err := base64.RawURLEncoding.Strict().DecodeString(string(old))
	defer clear(decoded)
	if err != nil || len(decoded) != 24 || len(old) != 32 {
		return fmt.Errorf("prior v2 seal does not have the known 24-byte seed defect")
	}
	seed := make([]byte, 32)
	defer clear(seed)
	if _, err := rand.Read(seed); err != nil {
		return err
	}
	replacement := make([]byte, base64.RawURLEncoding.EncodedLen(len(seed)))
	defer clear(replacement)
	base64.RawURLEncoding.Encode(replacement, seed)
	binding := []byte(fmt.Sprintf("auriga.iam.internal-secret-hashes.collab=%x\n", sha256.Sum256(old)))
	updated := []byte(fmt.Sprintf("auriga.iam.internal-secret-hashes.collab=%x\n", sha256.Sum256(replacement)))
	original := sha256.New()
	for _, name := range nasCollabV2Files(hasNodePins) {
		data, err := collab.ReadFile(filepath.Join(src, filepath.FromSlash(name)), 1<<20, true)
		if err != nil {
			return err
		}
		_, _ = fmt.Fprintf(original, "%s:%x\n", name, sha256.Sum256(data))
		if name == leaf {
			clear(data)
			data = bytes.Clone(replacement)
		}
		if name == props {
			if bytes.Count(data, []byte("auriga.iam.internal-secret-hashes.collab=")) != 1 || bytes.Count(data, binding) != 1 {
				clear(data)
				return fmt.Errorf("prior v2 seal has inconsistent Collab seed binding")
			}
			fixed := bytes.Replace(data, binding, updated, 1)
			clear(data)
			data = fixed
		}
		target := filepath.Join(dst, filepath.FromSlash(name))
		err = os.MkdirAll(filepath.Dir(target), 0700)
		if err == nil {
			err = os.WriteFile(target, data, 0600)
		}
		clear(data)
		if err != nil {
			return err
		}
	}
	if hex.EncodeToString(original.Sum(nil)) != receipt.Materials {
		return fmt.Errorf("prior v2 seal changed while preparing recovery")
	}
	return nil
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
