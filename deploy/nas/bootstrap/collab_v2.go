package main

import (
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/hansjone/auriga/deploy/bootstrap/collab"
	"github.com/hansjone/auriga/infra/gen/deploymentconfig"
)

type collabV2LeafRef struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type collabV2InstallationSpec struct {
	Version             int              `json:"version"`
	TenantID            string           `json:"tenantId"`
	Realm               string           `json:"realm"`
	RootKid             string           `json:"rootKid"`
	RootFingerprint     string           `json:"rootFingerprint"`
	KekID               string           `json:"kekId"`
	ProjectorIdentityID string           `json:"projectorIdentityId"`
	Authority           collabV2LeafRef  `json:"authority"`
	Control             collabV2LeafRef  `json:"control"`
	RuntimePrivate      collabV2LeafRef  `json:"runtimePrivate"`
	Kek                 collabV2LeafRef  `json:"kek"`
	Identities          collabV2LeafRef  `json:"identities"`
	NodeControlPins     *collabV2LeafRef `json:"nodeControlPins,omitempty"`
}

type collabV2Input struct {
	legacyApp, legacyOwner, legacySeed string
	Spec                               collabV2InstallationSpec
	InstallationID                     string
	GatewayID                          string
	ControlTargetID                    string
	ProjectorCN                        string
	RootPublicDER                      []byte
	IdentityKeyDER                     []byte
	SealingKeyDER                      []byte
	InstallationRaw                    []byte
	InstallationSHA                    []byte
	Files                              map[string][]byte
	HasNodePins                        bool
}

func (v *collabV2Input) Clear() {
	if v == nil {
		return
	}
	clear(v.IdentityKeyDER)
	clear(v.SealingKeyDER)
	for _, k := range []string{"runtime-private.der", "kek.bin"} {
		if b, ok := v.Files[k]; ok {
			clear(b)
		}
	}
}

func (v *collabV2Input) Digest() string {
	h := sha256.New()
	for _, part := range [][]byte{
		v.InstallationRaw,
		v.RootPublicDER,
		v.IdentityKeyDER,
		v.SealingKeyDER,
	} {
		sum := sha256.Sum256(part)
		_, _ = h.Write(sum[:])
	}
	return hex.EncodeToString(h.Sum(nil))
}

var (
	v2SHA256Re  = regexp.MustCompile(`^[0-9a-f]{64}$`)
	v2FpRe      = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
	v2TokenIDRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)
)

func readCollabV2Input(installationDir, rootPublicFile, identityKeyFile, sealingKeyFile, expectedTenant string) (*collabV2Input, error) {
	instRaw, err := collab.ReadFile(filepath.Join(installationDir, "installation.json"), 1048576, false)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 installation.json: %w", err)
	}
	shaRaw, err := collab.ReadFile(filepath.Join(installationDir, "installation.sha256"), 4096, false)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 installation.sha256: %w", err)
	}
	instSum := sha256.Sum256(instRaw)
	expectedLine := hex.EncodeToString(instSum[:]) + "  installation.json"
	if strings.TrimSpace(string(shaRaw)) != expectedLine {
		return nil, fmt.Errorf("msgnet v2 installation.sha256 mismatch")
	}
	spec, err := decodeV2Manifest(instRaw)
	if err != nil {
		return nil, err
	}
	if expectedTenant != "" && spec.TenantID != expectedTenant {
		return nil, fmt.Errorf("msgnet v2 tenant mismatch")
	}

	leaves := map[string]struct {
		ref    collabV2LeafRef
		limit  int64
		secret bool
	}{
		"authority.json":      {spec.Authority, 1048576, false},
		"control.json":        {spec.Control, 1048576, false},
		"runtime-private.der": {spec.RuntimePrivate, 8192, true},
		"kek.bin":             {spec.Kek, 8192, true},
		"identities.json":     {spec.Identities, 1048576, false},
	}
	hasNodePins := spec.NodeControlPins != nil
	if hasNodePins {
		leaves["node-control-pins.json"] = struct {
			ref    collabV2LeafRef
			limit  int64
			secret bool
		}{*spec.NodeControlPins, 1048576, false}
	}
	files := make(map[string][]byte, len(leaves))
	for name, entry := range leaves {
		if entry.ref.Path != name || !v2SHA256Re.MatchString(entry.ref.SHA256) {
			return nil, fmt.Errorf("msgnet v2 leaf reference invalid: %s", name)
		}
		data, err := collab.ReadFile(filepath.Join(installationDir, name), entry.limit, entry.secret)
		if err != nil {
			return nil, fmt.Errorf("msgnet v2 leaf %s: %w", name, err)
		}
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != entry.ref.SHA256 {
			return nil, fmt.Errorf("msgnet v2 leaf checksum mismatch: %s", name)
		}
		files[name] = data
	}

	if rel, err := filepath.Rel(installationDir, rootPublicFile); err == nil && filepath.IsLocal(rel) {
		return nil, fmt.Errorf("msgnet v2 original root must be supplied independently of finalize")
	}
	rootPub, err := collab.ReadFile(rootPublicFile, 1024, false)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 root-public.der: %w", err)
	}
	rootSum := sha256.Sum256(rootPub)
	if "sha256:"+hex.EncodeToString(rootSum[:]) != spec.RootFingerprint {
		return nil, fmt.Errorf("msgnet v2 root-public.der fingerprint mismatch")
	}
	parsedRoot, err := x509.ParsePKIXPublicKey(rootPub)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 root-public.der invalid SPKI: %w", err)
	}
	if _, ok := parsedRoot.(ed25519.PublicKey); !ok {
		return nil, fmt.Errorf("msgnet v2 root-public.der must be Ed25519")
	}
	if err := verifyCollabV2Trust(spec, files, parsedRoot.(ed25519.PublicKey), time.Now()); err != nil {
		return nil, err
	}

	idKeyRaw, err := collab.ReadFile(identityKeyFile, 8192, true)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 projector identity key: %w", err)
	}
	parsedIDKey, err := x509.ParsePKCS8PrivateKey(idKeyRaw)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 projector identity key invalid PKCS#8: %w", err)
	}
	idPriv, ok := parsedIDKey.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("msgnet v2 projector identity key must be Ed25519")
	}
	idPubSPKI, err := x509.MarshalPKIXPublicKey(idPriv.Public())
	if err != nil {
		return nil, err
	}
	idPubB64 := base64.RawURLEncoding.EncodeToString(idPubSPKI)

	sealKeyRaw, err := collab.ReadFile(sealingKeyFile, 8192, true)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 projector sealing key: %w", err)
	}
	parsedSealKey, err := x509.ParsePKCS8PrivateKey(sealKeyRaw)
	if err != nil {
		return nil, fmt.Errorf("msgnet v2 projector sealing key invalid PKCS#8: %w", err)
	}
	sealPriv, ok := parsedSealKey.(*ecdh.PrivateKey)
	if !ok || sealPriv.Curve() != ecdh.X25519() {
		return nil, fmt.Errorf("msgnet v2 projector sealing key must be X25519")
	}
	sealPubSPKI, err := x509.MarshalPKIXPublicKey(sealPriv.PublicKey())
	if err != nil {
		return nil, err
	}
	sealPubB64 := base64.RawURLEncoding.EncodeToString(sealPubSPKI)

	var identitiesDoc struct {
		Pins []struct {
			IdentityID  string `json:"identity_id"`
			Component   string `json:"component"`
			GatewayID   string `json:"gateway_id"`
			TargetID    string `json:"target_id"`
			Subject     string `json:"subject"`
			SigningSPKI string `json:"signing_spki"`
			SealingSPKI string `json:"sealing_spki"`
		} `json:"pins"`
	}
	if sharedUniqueJSON(files["identities.json"]) != nil || json.Unmarshal(files["identities.json"], &identitiesDoc) != nil {
		return nil, fmt.Errorf("msgnet v2 identities.json invalid")
	}
	var gatewayID, targetID, projectorCN string
	matchedPin := false
	for _, pin := range identitiesDoc.Pins {
		if pin.IdentityID != spec.ProjectorIdentityID {
			continue
		}
		if matchedPin {
			return nil, fmt.Errorf("msgnet v2 multiple projector registrations")
		}
		if pin.Component != "network" {
			return nil, fmt.Errorf("msgnet v2 projector pin component must be network")
		}
		if pin.SigningSPKI == "" || pin.SigningSPKI != idPubB64 {
			return nil, fmt.Errorf("msgnet v2 projector identity key does not match identities.json signing_spki")
		}
		if pin.SealingSPKI == "" || pin.SealingSPKI != sealPubB64 {
			return nil, fmt.Errorf("msgnet v2 projector sealing key does not match identities.json sealing_spki")
		}
		if !v2TokenIDRe.MatchString(pin.GatewayID) {
			return nil, fmt.Errorf("msgnet v2 projector pin missing valid gateway_id")
		}
		gatewayID = pin.GatewayID
		if pin.TargetID != "" {
			if !v2TokenIDRe.MatchString(pin.TargetID) {
				return nil, fmt.Errorf("msgnet v2 projector pin invalid target_id")
			}
			targetID = pin.TargetID
		}
		projectorCN = "network-projector"
		if pin.Subject != "" {
			if !strings.HasPrefix(pin.Subject, "CN=") || strings.ContainsAny(pin.Subject[3:], ",/\\\r\n") || strings.TrimSpace(pin.Subject[3:]) == "" {
				return nil, fmt.Errorf("msgnet v2 projector pin subject must be canonical CN=<name>")
			}
			projectorCN = pin.Subject[3:]
		}
		matchedPin = true
	}
	if !matchedPin {
		return nil, fmt.Errorf("msgnet v2 projectorIdentityId %q not found in identities.json", spec.ProjectorIdentityID)
	}

	return &collabV2Input{
		Spec:            spec,
		InstallationID:  spec.ProjectorIdentityID,
		GatewayID:       gatewayID,
		ControlTargetID: targetID,
		ProjectorCN:     projectorCN,
		RootPublicDER:   rootPub,
		IdentityKeyDER:  idKeyRaw,
		SealingKeyDER:   sealKeyRaw,
		InstallationRaw: instRaw,
		InstallationSHA: shaRaw,
		Files:           files,
		HasNodePins:     hasNodePins,
	}, nil
}

func writeCollabV2From(out, base string, v *collabV2Input, cfg deploymentconfig.Config, publicOrigin string) error {
	if v == nil {
		return fmt.Errorf("missing msgnet v2 input")
	}
	if publicOrigin == "" {
		publicOrigin = cfg.PortalURL()
	}
	for _, dir := range []string{"collab-installation", "pki", "network", "network-platform", "projector"} {
		if err := os.Mkdir(filepath.Join(out, dir), 0700); err != nil && !os.IsExist(err) {
			return err
		}
	}
	caPEM, err := os.ReadFile(filepath.Join(base, "pki", "ca.crt"))
	if err != nil {
		return err
	}
	caKeyPEM, err := os.ReadFile(filepath.Join(base, "pki", "ca.key"))
	if err != nil {
		return err
	}
	defer clear(caKeyPEM)
	block, _ := pem.Decode(caPEM)
	if block == nil {
		return fmt.Errorf("collab CA refused")
	}
	ca, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return err
	}
	block, _ = pem.Decode(caKeyPEM)
	if block == nil {
		return fmt.Errorf("collab CA key refused")
	}
	rawKey, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return err
	}
	caKey, ok := rawKey.(*ecdsa.PrivateKey)
	if !ok {
		return fmt.Errorf("collab CA key type refused")
	}
	projectorCN := v.ProjectorCN
	if projectorCN == "" {
		projectorCN = "network-projector"
	}
	serverCRT, serverKEY := mustIssue(caKey, ca, "collab", "auriga://collab/nas", []string{"collab", "collab.network.internal"}, []net.IP{net.ParseIP("127.0.0.1")}, []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth})
	clientCRT, clientKEY := mustIssue(caKey, ca, "collab-iam", "auriga://collab/nas", nil, nil, []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth})
	edgeCRT, edgeKEY := mustIssue(caKey, ca, "edge-collab", "auriga://edge/collab-nas", nil, nil, []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth})
	projCRT, projKEY := mustIssue(caKey, ca, projectorCN, "auriga://network-projector/nas", nil, nil, []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth})

	writeFile(filepath.Join(out, "pki", "ca.crt"), caPEM, 0600)
	writeFile(filepath.Join(out, "pki", "edge-collab.crt"), edgeCRT, 0600)
	writeFile(filepath.Join(out, "pki", "edge-collab.key"), edgeKEY, 0600)

	secret := func() (string, error) {
		b := make([]byte, 24)
		if _, err := rand.Read(b); err != nil {
			return "", err
		}
		return base64.RawURLEncoding.EncodeToString(b), nil
	}
	ownerPass, err := secret()
	if err != nil {
		return err
	}
	appPass, err := secret()
	if err != nil {
		return err
	}
	if v.legacyOwner != "" {
		ownerPass, appPass = v.legacyOwner, v.legacyApp
	}

	var p strings.Builder
	p.WriteString("auriga.platform.combined=false\nauriga.service.name=collab\nauriga.service.schema=collab\n")
	for _, service := range []string{"iam", "org", "workspace", "resource", "knowledge", "audit", "ops"} {
		fmt.Fprintf(&p, "auriga.services.%s.enabled=false\n", service)
	}
	fmt.Fprintf(&p, "auriga.services.collab.enabled=true\nspring.datasource.url=jdbc:postgresql://postgres:5432/auriga\nspring.datasource.username=auriga_collab_app\nspring.datasource.password=%s\nspring.flyway.user=auriga_collab_owner\nspring.flyway.password=%s\nspring.flyway.schemas=collab\nspring.flyway.locations=classpath:db/collab\n", appPass, ownerPass)
	fmt.Fprintf(&p, "auriga.security.jwt.issuer=%s\nauriga.security.jwt.jwk-set-uri=https://platform:8081/oauth2/jwks\n", cfg.Issuer())
	p.WriteString("server.address=0.0.0.0\nserver.port=8085\nserver.ssl.enabled=true\nserver.ssl.certificate=/etc/auriga/collab/server.crt\nserver.ssl.certificate-private-key=/etc/auriga/collab/server.key\nserver.ssl.trust-certificate=/etc/auriga/collab/ca.crt\nserver.ssl.client-auth=need\nauriga.grpc.server.enabled=true\nauriga.grpc.server.host=0.0.0.0\nauriga.grpc.server.port=9092\nauriga.grpc.server.tls-cert-chain=/etc/auriga/collab/server.crt\nauriga.grpc.server.tls-private-key=/etc/auriga/collab/server.key\nauriga.grpc.server.tls-trust-cert-collection=/etc/auriga/collab/ca.crt\nauriga.grpc.server.tenant-delegates[0]=svc:ai-gateway\n")
	for _, prefix := range []string{"auriga.collab.network.", "auriga.collab.control-plane."} {
		fmt.Fprintf(&p, "%siam-target=platform:9091\n%sservice-token-file=/run/auriga-collab-token/collab/service.jwt\n%stls-cert-chain=/etc/auriga/collab/client.crt\n%stls-private-key=/etc/auriga/collab/client.key\n%stls-trust-cert-collection=/etc/auriga/collab/ca.crt\n", prefix, prefix, prefix, prefix, prefix)
	}
	p.WriteString("auriga.collab.control-plane.enabled=true\nauriga.collab.control-plane.org-target=platform:9091\n")
	p.WriteString("auriga.collab.network.key-operations.enabled=false\n")
	p.WriteString("auriga.collab.network.auto-renew.enabled=true\n")
	for _, kv := range []struct{ k, v string }{
		{"tenant-id", v.Spec.TenantID},
		{"realm", v.Spec.Realm},
		{"root-kid", v.Spec.RootKid},
		{"root-fingerprint", v.Spec.RootFingerprint},
		{"root-public-file", "/etc/auriga/collab/root-public.der"},
	} {
		fmt.Fprintf(&p, "auriga.collab.network.key-operations.%s=%s\n", kv.k, kv.v)
	}
	for _, kv := range []struct{ k, v string }{
		{"kek-secret-file", "/etc/auriga/collab/kek.bin"},
		{"kek-id", v.Spec.KekID},
		{"authority-source", "/etc/auriga/collab/authority.json"},
		{"control-source", "/etc/auriga/collab/control.json"},
		{"runtime-private-file", "/etc/auriga/collab/runtime-private.der"},
		{"identities-file", "/etc/auriga/collab/identities.json"},
		{"projector-identity-id", v.Spec.ProjectorIdentityID},
		{"projection-directory", "/run/auriga-network"},
	} {
		fmt.Fprintf(&p, "auriga.collab.network.auto-renew.%s=%s\n", kv.k, kv.v)
	}
	if v.HasNodePins {
		p.WriteString("auriga.collab.network.auto-renew.node-control-pins-file=/etc/auriga/collab/node-control-pins.json\n")
	}

	// browser.crt is the JWKS TLS trust leaf; NAS platform uses the internal CA.
	collabFiles := map[string][]byte{
		"collab.properties":   []byte(p.String()),
		"ca.crt":              caPEM,
		"server.crt":          serverCRT,
		"server.key":          serverKEY,
		"client.crt":          clientCRT,
		"client.key":          clientKEY,
		"browser.crt":         caPEM,
		"root-public.der":     v.RootPublicDER,
		"authority.json":      v.Files["authority.json"],
		"control.json":        v.Files["control.json"],
		"runtime-private.der": v.Files["runtime-private.der"],
		"kek.bin":             v.Files["kek.bin"],
		"identities.json":     v.Files["identities.json"],
		"installation.json":   v.InstallationRaw,
		"installation.sha256": v.InstallationSHA,
	}
	if v.HasNodePins {
		collabFiles["node-control-pins.json"] = v.Files["node-control-pins.json"]
	}
	for name, data := range collabFiles {
		writeFile(filepath.Join(out, "collab-installation", name), data, 0600)
	}

	sql := fmt.Sprintf(`DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='auriga_collab_owner') THEN
  CREATE ROLE auriga_collab_owner LOGIN PASSWORD '%s' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='auriga_collab_app') THEN
  CREATE ROLE auriga_collab_app LOGIN PASSWORD '%s' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('auriga_collab_owner','auriga_collab_app') AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolbypassrls OR NOT rolcanlogin))
 OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member IN (SELECT oid FROM pg_roles WHERE rolname IN ('auriga_collab_owner','auriga_collab_app'))) THEN
  RAISE EXCEPTION 'collab role attributes or memberships refused';
 END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS collab AUTHORIZATION auriga_collab_owner;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='collab' AND nspowner=(SELECT oid FROM pg_roles WHERE rolname='auriga_collab_owner')) THEN
  RAISE EXCEPTION 'collab schema owner refused';
 END IF;
END $$;
GRANT USAGE ON SCHEMA collab TO auriga_collab_app;
ALTER ROLE auriga_collab_owner SET search_path TO collab;
ALTER ROLE auriga_collab_app SET search_path TO collab;
ALTER DEFAULT PRIVILEGES FOR ROLE auriga_collab_owner IN SCHEMA collab GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO auriga_collab_app;
ALTER DEFAULT PRIVILEGES FOR ROLE auriga_collab_owner IN SCHEMA collab GRANT USAGE,SELECT ON SEQUENCES TO auriga_collab_app;
`, ownerPass, appPass)
	writeFile(filepath.Join(out, "roles.sql"), []byte(sql), 0600)

	gateway, err := os.ReadFile(filepath.Join(base, "network-platform", "gateway.secret"))
	if err != nil {
		return err
	}
	defer clear(gateway)
	// ServiceTokenFilePublisher requires an unpadded base64url encoding of
	// 32 bytes. Database passwords above have a separate format.
	collabSecretRaw := make([]byte, 32)
	if _, err := rand.Read(collabSecretRaw); err != nil {
		return err
	}
	defer clear(collabSecretRaw)
	collabSecret := base64.RawURLEncoding.EncodeToString(collabSecretRaw)
	if v.legacySeed != "" {
		collabSecret = v.legacySeed
	}
	writeFile(filepath.Join(out, "network-platform", "gateway.secret"), gateway, 0600)
	writeFile(filepath.Join(out, "network-platform", "collab.secret"), []byte(collabSecret), 0600)
	platform, err := os.ReadFile(filepath.Join(base, "network-platform", "platform.properties"))
	if err != nil {
		return err
	}
	var team strings.Builder
	team.Write(platform)
	team.WriteString("\nauriga.workspace.managed-network-installation-file=/etc/auriga/network/managed-network.json\nauriga.platform.team-token-export.enabled=true\nauriga.iam.ai-gateway-token-export.enabled=false\n")
	for _, svc := range []string{"ai-gateway", "collab"} {
		s, leaf, token, gid := gateway, "gateway.secret", "/run/auriga-network-token/gateway/service.jwt", 65533
		if svc == "collab" {
			s, leaf, token, gid = []byte(collabSecret), "collab.secret", "/run/auriga-collab-token/collab/service.jwt", 65534
		}
		hash := sha256.Sum256(s)
		fmt.Fprintf(&team, "auriga.iam.internal-secret-hashes.%s=%x\nauriga.platform.team-token-export.%s.installation-secret-file=/etc/auriga/network/%s\nauriga.platform.team-token-export.%s.token-file=%s\nauriga.platform.team-token-export.%s.reader-group=%d\nauriga.platform.team-token-export.%s.installation-owner=10001\n", svc, hash, svc, leaf, svc, token, svc, gid, svc)
	}
	writeFile(filepath.Join(out, "network-platform", "platform.properties"), []byte(team.String()), 0600)
	writeJSON(filepath.Join(out, "network-platform", "managed-network.json"), map[string]any{
		"platformOrigin": publicOrigin,
		"issuer":         publicOrigin,
		"network": map[string]any{
			"realm":  v.Spec.Realm,
			"wssUrl": strings.Replace(publicOrigin, "https://", "wss://", 1) + "/net/v1/ws",
			"roots": []map[string]string{{
				"kid":             v.Spec.RootKid,
				"public_key_spki": base64.RawURLEncoding.EncodeToString(v.RootPublicDER),
			}},
		},
	}, 0600)

	// Dedicated projector configuration and private keys (never mounted into network gateway).
	writeFile(filepath.Join(out, "projector", "ca.crt"), caPEM, 0600)
	writeFile(filepath.Join(out, "projector", "projector.crt"), projCRT, 0600)
	writeFile(filepath.Join(out, "projector", "projector.key"), projKEY, 0600)
	writeFile(filepath.Join(out, "projector", "identity.der"), v.IdentityKeyDER, 0600)
	writeFile(filepath.Join(out, "projector", "sealing.der"), v.SealingKeyDER, 0600)
	writeFile(filepath.Join(out, "projector", "root-public.der"), v.RootPublicDER, 0600)
	projConfig := map[string]any{
		"collabOrigin":    "https://collab:8085",
		"caFile":          "/etc/auriga/projector/ca.crt",
		"clientCertFile":  "/etc/auriga/projector/projector.crt",
		"clientKeyFile":   "/etc/auriga/projector/projector.key",
		"identityKeyFile": "/etc/auriga/projector/identity.der",
		"sealingKeyFile":  "/etc/auriga/projector/sealing.der",
		"gatewayId":       v.GatewayID,
		"projection": map[string]any{
			"materialFile":    "/run/auriga-network/protocol.json",
			"rootControlFile": "/run/auriga-network/control.json",
			"rootPublicFile":  "/etc/auriga/projector/root-public.der",
			"stateFile":       "/run/auriga-network/projector-state.json",
			"rootKeyId":       v.Spec.RootKid,
			"rootFingerprint": v.Spec.RootFingerprint,
			"installationId":  v.InstallationID,
			"tenant":          v.Spec.TenantID,
			"realm":           v.Spec.Realm,
		},
	}
	if v.ControlTargetID != "" {
		projConfig["controlTargetId"] = v.ControlTargetID
	}
	writeJSON(filepath.Join(out, "projector", "config.json"), projConfig, 0600)

	// Network gateway consumes the read-only v2 projection and keeps its own writable state file.
	var runtime map[string]any
	b, err := os.ReadFile(filepath.Join(base, "network", "runtime.json"))
	if err != nil || json.Unmarshal(b, &runtime) != nil {
		return fmt.Errorf("NAS gateway source refused")
	}
	rpc, ok := runtime["collab"].(map[string]any)
	if !ok {
		return fmt.Errorf("NAS collab RPC refused")
	}
	rpc["Target"] = "collab:9092"
	rpc["ServerName"] = "collab.network.internal"
	runtime["protocolSigning"] = map[string]any{
		"v2": map[string]any{
			"materialFile":    "/run/auriga-network/protocol.json",
			"rootControlFile": "/run/auriga-network/control.json",
			"rootPublicFile":  "/etc/auriga/network/root-public.der",
			"stateFile":       "/var/lib/auriga-network-state/signer-state.json",
			"rootKeyId":       v.Spec.RootKid,
			"rootFingerprint": v.Spec.RootFingerprint,
			"installationId":  v.InstallationID,
			"tenant":          v.Spec.TenantID,
			"realm":           v.Spec.Realm,
		},
	}
	writeJSON(filepath.Join(out, "network", "runtime.json"), runtime, 0600)
	writeFile(filepath.Join(out, "network", "root-public.der"), v.RootPublicDER, 0600)

	var edge map[string]any
	b, err = os.ReadFile(filepath.Join(base, "edge.config.json"))
	if err != nil || json.Unmarshal(b, &edge) != nil {
		return fmt.Errorf("NAS edge source refused")
	}
	upstreams, ok := edge["upstreams"].(map[string]any)
	if !ok {
		return fmt.Errorf("NAS edge upstreams refused")
	}
	upstreams["collab"] = "https://collab:8085"
	if publicOrigin != cfg.PortalURL() {
		wss, ok := edge["networkWss"].(map[string]any)
		if !ok {
			return fmt.Errorf("NAS WSS source refused")
		}
		wss["allowedOrigins"] = []string{cfg.PortalURL(), publicOrigin}
	}
	edge["collabHop"] = map[string]string{
		"certFile":   "/etc/auriga/collab-edge/edge-collab.crt",
		"keyFile":    "/etc/auriga/collab-edge/edge-collab.key",
		"caFile":     "/etc/auriga/collab-edge/ca.crt",
		"serverName": "collab.network.internal",
	}
	writeJSON(filepath.Join(out, "edge.config.json"), edge, 0600)
	writeFile(filepath.Join(out, "msgnet-v2.marker"), []byte("2\n"), 0600)
	return nil
}
