package network

import (
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

// ProtocolSigningV2Config consumes the network component's protected projection.
// RootControlFile is separately refreshed by the installation's control reader.
type ProtocolSigningV2Config struct {
	MaterialFile    string `json:"materialFile"`
	RootControlFile string `json:"rootControlFile"`
	RootPublicFile  string `json:"rootPublicFile"`
	StateFile       string `json:"stateFile"`
	RootKeyID       string `json:"rootKeyId"`
	RootFingerprint string `json:"rootFingerprint"`
	InstallationID  string `json:"installationId"`
	Tenant          string `json:"tenant"`
	Realm           string `json:"realm"`
}

type v2ProtocolSigner struct {
	config    ProtocolSigningV2Config
	root      ed25519.PublicKey
	stateLock *os.File
	mu        sync.Mutex
	active    *errorSigner
	nextCheck time.Time
	closed    bool
}

type signingFloor struct {
	Scope         string `json:"scope"`
	Control       uint64 `json:"control"`
	ControlDigest string `json:"controlDigest"`
	Generation    uint64 `json:"generation"`
	Version       uint64 `json:"version"`
	KeysetDigest  string `json:"keysetDigest"`
}

var errV2Signer = errors.New("network: v2 protocol signing projection is unavailable or invalid")

func openV2ProtocolSigner(cfg ProtocolSigningV2Config) (*v2ProtocolSigner, error) {
	key, err := loadV2SigningRoot(cfg)
	if err != nil {
		return nil, err
	}
	stateLock, err := lockV2SigningState(cfg.StateFile)
	if err != nil {
		return nil, err
	}
	signer := &v2ProtocolSigner{config: cfg, root: key, stateLock: stateLock}
	if err := signer.refresh(time.Now()); err != nil {
		signer.close()
		return nil, err
	}
	return signer, nil
}

func loadV2SigningRoot(cfg ProtocolSigningV2Config) (ed25519.PublicKey, error) {
	if !uuidID.MatchString(cfg.Tenant) || !validNetworkNumber(cfg.Realm) ||
		!keyID.MatchString(cfg.RootKeyID) || !opaqueID.MatchString(cfg.InstallationID) || !filepath.IsAbs(cfg.StateFile) {
		return nil, errV2Signer
	}
	public, err := readSigningInput(cfg.RootPublicFile, 1024, false)
	if err != nil || v2Digest(public) != cfg.RootFingerprint {
		return nil, errV2Signer
	}
	return parseV2Public(public)
}

func (s *v2ProtocolSigner) encode(b liveBinding, requestID string, ae *AppError) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || b.Tenant != s.config.Tenant || b.Realm != s.config.Realm {
		return nil, errV2Signer
	}
	now := time.Now()
	if !now.Before(s.nextCheck) {
		if err := s.refresh(now); err != nil {
			return nil, err
		}
	}
	if s.active == nil {
		return nil, errV2Signer
	}
	return s.active.encode(b, requestID, ae)
}

func (s *v2ProtocolSigner) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.stateLock != nil {
		_ = s.stateLock.Close()
		s.stateLock = nil
	}
	if s.active != nil {
		s.active.close()
		s.active = nil
	}
}

func (s *v2ProtocolSigner) refresh(now time.Time) error {
	s.nextCheck = now.Add(5 * time.Second)
	if s.active != nil {
		s.active.close()
		s.active = nil
	}
	active, floor, err := s.load(now)
	if err != nil {
		return err
	}
	if err := commitSigningFloor(s.config.StateFile, floor); err != nil {
		active.close()
		return err
	}
	s.active = active
	return nil
}

type v2SignedDocument struct {
	Payload     json.RawMessage      `json:"payload"`
	RootAuth    *msgnetapi.Signature `json:"root_auth"`
	RuntimeAuth *msgnetapi.Signature `json:"runtime_auth"`
}

// Collab's projection uses JCS. The exact raw payload is the signed input, so
// re-encoding it with encoding/json would accept a different wire representation.
func verifyV2Document(raw []byte, root bool, domain, kid string, key ed25519.PublicKey, target any) bool {
	var document v2SignedDocument
	if json.Unmarshal(raw, &document) != nil || len(document.Payload) == 0 {
		return false
	}
	auth, unexpected := document.RuntimeAuth, document.RootAuth
	if root {
		auth, unexpected = document.RootAuth, document.RuntimeAuth
	}
	if auth == nil || unexpected != nil || auth.Alg != "Ed25519" || auth.Kid != kid {
		return false
	}
	signature, err := base64.RawURLEncoding.Strict().DecodeString(auth.Signature)
	return err == nil && ed25519.Verify(key, append([]byte(domain+"\x00"), document.Payload...), signature) &&
		json.Unmarshal(document.Payload, target) == nil
}

func (s *v2ProtocolSigner) verifyControl(control []byte, now time.Time) (msgnetapi.RootControl, signingFloor, error) {
	var floor signingFloor
	var latest msgnetapi.RootControl
	if !verifyV2Document(control, true, "Auriga.NetworkRootControl.v2", s.config.RootKeyID, s.root, &latest) ||
		!s.scope(latest.TenantId, latest.Realm) || latest.SchemaVersion != float64(2) || !validNetworkNumber(latest.ControlRevision) {
		return latest, floor, errV2Signer
	}
	controlIssued, err := time.Parse(time.RFC3339, latest.IssuedAt)
	if err != nil || controlIssued.After(now.Add(time.Minute)) {
		return latest, floor, errV2Signer
	}
	scope, _ := json.Marshal([]string{s.config.Tenant, s.config.Realm, s.config.RootFingerprint, s.config.InstallationID})
	floor = signingFloor{Scope: v2Digest(scope), Control: signingNumber(latest.ControlRevision), ControlDigest: v2Digest(control)}
	return latest, floor, nil
}

func (s *v2ProtocolSigner) load(now time.Time) (*errorSigner, signingFloor, error) {
	control, err := readSigningInput(s.config.RootControlFile, 1<<20, false)
	if err != nil {
		return nil, signingFloor{}, errV2Signer
	}
	latest, floor, err := s.verifyControl(control, now)
	if err != nil {
		return nil, floor, err
	}
	// Advance control independently of key material so revoked installations
	// cannot regain signing ability by replaying an earlier control after restart.
	if commitSigningFloor(s.config.StateFile, floor) != nil || slices.Contains(latest.RevokedInstallationIds, s.config.InstallationID) {
		return nil, floor, errV2Signer
	}
	raw, err := readSigningInput(s.config.MaterialFile, 1<<20, true)
	if err != nil {
		return nil, floor, errV2Signer
	}
	defer clear(raw)
	return s.verifyMaterial(raw, latest, floor, now)
}

type v2ProtocolPublication struct {
	Keyset    json.RawMessage `json:"keyset"`
	Authority json.RawMessage `json:"authority"`
	Control   json.RawMessage `json:"control"`
}

func (s *v2ProtocolSigner) verifyMaterial(raw []byte, latest msgnetapi.RootControl, floor signingFloor, now time.Time) (*errorSigner, signingFloor, error) {
	var material struct {
		Publication v2ProtocolPublication `json:"publication"`
		ActiveKid   string                `json:"active_kid"`
		Private     json.RawMessage       `json:"active_pkcs8"`
	}
	if json.Unmarshal(raw, &material) != nil {
		return nil, floor, errV2Signer
	}
	defer clear(material.Private)
	keys, until, floor, err := s.verifyPublication(material.Publication, latest, floor, now)
	if err != nil {
		return nil, floor, err
	}
	keyIndex := -1
	for index, entry := range keys.Keys {
		if entry.Purpose == "protocol_response" && entry.State == "active" {
			if keyIndex != -1 || entry.Kid != material.ActiveKid {
				return nil, floor, errV2Signer
			}
			keyIndex = index
		}
	}
	if keyIndex == -1 {
		return nil, floor, errV2Signer
	}
	active, err := parseV2SigningKey(keys.Keys[keyIndex], material.Private, keys.KeysetVersion, now, until)
	return active, floor, err
}

func (s *v2ProtocolSigner) verifyPublication(publication v2ProtocolPublication, latest msgnetapi.RootControl, floor signingFloor, now time.Time) (msgnetapi.KeysetPayload, time.Time, signingFloor, error) {
	var keys msgnetapi.KeysetPayload
	var authority msgnetapi.RuntimeAuthority
	var original msgnetapi.RootControl
	if !verifyV2Document(publication.Authority, true, "Auriga.NetworkRuntimeAuthority.v2", s.config.RootKeyID, s.root, &authority) ||
		!verifyV2Document(publication.Control, true, "Auriga.NetworkRootControl.v2", s.config.RootKeyID, s.root, &original) ||
		!s.scope(authority.TenantId, authority.Realm) || !s.scope(original.TenantId, original.Realm) ||
		authority.SchemaVersion != float64(2) || original.SchemaVersion != float64(2) ||
		authority.ExpiryPolicy != "no_hard_expiry" || !slices.Contains(authority.Capabilities, "keyset") {
		return keys, time.Time{}, floor, errV2Signer
	}
	authorityDigest := v2Digest(publication.Authority)
	if !permitsV2Authority(original, authority.AuthorityId, authorityDigest) || !permitsV2Authority(latest, authority.AuthorityId, authorityDigest) {
		return keys, time.Time{}, floor, errV2Signer
	}
	runtimeDER, err := base64.RawURLEncoding.Strict().DecodeString(authority.PublicKeySpki)
	if err != nil {
		return keys, time.Time{}, floor, errV2Signer
	}
	runtimeKey, err := parseV2Public(runtimeDER)
	if err != nil || !verifyV2Document(publication.Keyset, false, "Auriga.NetworkKeyset.v2", authority.RuntimeKid, runtimeKey, &keys) ||
		!s.scope(keys.TenantId, keys.Realm) || keys.SchemaVersion != float64(2) || keys.AuthorityId != authority.AuthorityId || keys.AuthorityDigest != authorityDigest ||
		keys.ControlRevision != original.ControlRevision || keys.Generation != latest.MinimumGeneration ||
		!validNetworkNumber(keys.KeysetVersion) || !validNetworkNumber(keys.Generation) ||
		!validNetworkNumber(latest.MinimumKeysetVersion) || !validNetworkNumber(latest.ControlRevision) || !validNetworkNumber(original.ControlRevision) {
		return keys, time.Time{}, floor, errV2Signer
	}
	keysetVersion, generation := signingNumber(keys.KeysetVersion), signingNumber(keys.Generation)
	originalControl := signingNumber(original.ControlRevision)
	if keysetVersion < signingNumber(latest.MinimumKeysetVersion) || originalControl > floor.Control ||
		(originalControl == floor.Control && v2Digest(publication.Control) != floor.ControlDigest) {
		return keys, time.Time{}, floor, errV2Signer
	}
	until, untilErr := time.Parse(time.RFC3339, keys.ValidUntil)
	issued, issuedErr := time.Parse(time.RFC3339, keys.IssuedAt)
	authorityStart, startErr := time.Parse(time.RFC3339, authority.NotBefore)
	if untilErr != nil || issuedErr != nil || startErr != nil || issued.After(now.Add(time.Minute)) ||
		authorityStart.After(issued) || !until.After(now) || !until.After(issued) ||
		until.Sub(issued) > time.Duration(authority.Limits.KeysetSeconds)*time.Second {
		return keys, time.Time{}, floor, errV2Signer
	}
	floor.Generation, floor.Version, floor.KeysetDigest = generation, keysetVersion, v2Digest(publication.Keyset)
	return keys, until, floor, nil
}

func permitsV2Authority(control msgnetapi.RootControl, authorityID, authorityDigest string) bool {
	return !slices.Contains(control.RevokedAuthorityIds, authorityID) &&
		slices.ContainsFunc(control.AllowedAuthorities, func(ref msgnetapi.AuthorityReference) bool {
			return ref.AuthorityId == authorityID && ref.AuthorityDigest == authorityDigest
		})
}

func (s *v2ProtocolSigner) scope(tenant, realm string) bool {
	return tenant == s.config.Tenant && realm == s.config.Realm
}

func parseV2SigningKey(entry msgnetapi.PublicKey, raw json.RawMessage, version string, now, until time.Time) (*errorSigner, error) {
	begin, beginErr := time.Parse(time.RFC3339, entry.NotBefore)
	end, endErr := time.Parse(time.RFC3339, entry.NotAfter)
	if beginErr != nil || endErr != nil || now.Before(begin) || !now.Before(end) || !keyID.MatchString(entry.Kid) || entry.Alg != "Ed25519" ||
		len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return nil, errV2Signer
	}
	private := make([]byte, base64.RawURLEncoding.DecodedLen(len(raw)-2))
	defer clear(private)
	n, err := base64.RawURLEncoding.Strict().Decode(private, raw[1:len(raw)-1])
	if err != nil {
		return nil, errV2Signer
	}
	parsed, err := x509.ParsePKCS8PrivateKey(private[:n])
	key, ok := parsed.(ed25519.PrivateKey)
	if err != nil || !ok {
		return nil, errV2Signer
	}
	public, err := x509.MarshalPKIXPublicKey(key.Public())
	if err != nil || base64.RawURLEncoding.EncodeToString(public) != entry.PublicKeySpki {
		clear(key)
		return nil, errV2Signer
	}
	return &errorSigner{key: key, begin: begin, end: minTime(end, until), cfg: ProtocolSigningConfig{KeyID: entry.Kid, KeysetVersion: version}}, nil
}

func parseV2Public(der []byte) (ed25519.PublicKey, error) {
	parsed, err := x509.ParsePKIXPublicKey(der)
	key, ok := parsed.(ed25519.PublicKey)
	if err != nil || !ok {
		return nil, errV2Signer
	}
	return key, nil
}

func v2Digest(raw []byte) string { return fmt.Sprintf("sha256:%x", sha256.Sum256(raw)) }

func signingNumber(value string) uint64 {
	number, _ := strconv.ParseUint(value, 10, 64)
	return number
}

func readSigningInput(path string, limit int64, private bool) ([]byte, error) {
	before, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !filepath.IsAbs(path) || !before.Mode().IsRegular() || before.Size() <= 0 || before.Size() > limit ||
		private && before.Mode().Perm()&0077 != 0 {
		return nil, errV2Signer
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || !os.SameFile(info, before) {
		return nil, errV2Signer
	}
	raw, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(raw)) > limit {
		clear(raw)
		return nil, errV2Signer
	}
	return raw, nil
}

func commitSigningFloor(path string, next signingFloor) error {
	dir := filepath.Dir(path)
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0022 != 0 {
		return errV2Signer
	}
	raw, err := readSigningInput(path, 4096, true)
	if err == nil {
		var prior signingFloor
		if json.Unmarshal(raw, &prior) != nil || prior.Scope != next.Scope || next.Control < prior.Control ||
			(next.Control == prior.Control && next.ControlDigest != prior.ControlDigest) {
			return errV2Signer
		}
		if next.Generation == 0 {
			next.Generation, next.Version, next.KeysetDigest = prior.Generation, prior.Version, prior.KeysetDigest
		}
		if next.Generation < prior.Generation ||
			(next.Generation == prior.Generation && (next.Version < prior.Version || next.Version == prior.Version && next.KeysetDigest != prior.KeysetDigest)) {
			return errV2Signer
		}
		if prior == next {
			return nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errV2Signer
	}
	file, err := os.CreateTemp(dir, ".protocol-floor-")
	if err != nil {
		return errV2Signer
	}
	defer func() { _ = os.Remove(file.Name()) }()
	writeErr := json.NewEncoder(file).Encode(next)
	syncErr := file.Sync()
	closeErr := file.Close()
	if errors.Join(writeErr, syncErr, closeErr) != nil || os.Rename(file.Name(), path) != nil {
		return errV2Signer
	}
	openedDir, err := os.Open(dir)
	if err != nil {
		return errV2Signer
	}
	defer func() { _ = openedDir.Close() }()
	if openedDir.Sync() != nil {
		return errV2Signer
	}
	return nil
}
