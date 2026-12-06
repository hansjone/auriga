package network

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

// Scope fields are ASCII identifiers and the control digest binds the exact
// root-signed bytes already verified and persisted by this projector.
func (p *protocolProjector) confirmInstallationControl(ctx context.Context, floor signingFloor, latest msgnetapi.RootControl) error {
	path := "/api/collab/v2/network/bootstrap/installation-control/" + p.config.ControlTargetID
	raw, err := p.requestWithEmpty(ctx, path, nil, true)
	if err != nil || raw == nil {
		return err
	}
	var pack struct {
		PackageID     string          `json:"package_id"`
		Tenant        string          `json:"tenant_id"`
		Realm         string          `json:"realm"`
		Target        string          `json:"target_id"`
		Challenge     string          `json:"challenge"`
		ControlDigest string          `json:"control_digest"`
		Control       json.RawMessage `json:"control"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&pack) != nil || pack.ControlDigest != floor.ControlDigest || v2Digest(pack.Control) != floor.ControlDigest ||
		pack.Tenant != p.config.Projection.Tenant || pack.Realm != p.config.Projection.Realm || pack.Target != p.config.ControlTargetID || !opaqueID.MatchString(pack.PackageID) {
		return errors.New("network projector: control package does not match local control")
	}
	challenge, err := base64.RawURLEncoding.Strict().DecodeString(pack.Challenge)
	if err != nil || len(challenge) != 32 {
		return errors.New("network projector: invalid control challenge")
	}
	fields := map[string]string{
		"package_id": pack.PackageID, "tenant_id": pack.Tenant, "realm": pack.Realm, "target_id": pack.Target,
		"challenge": pack.Challenge, "control_digest": pack.ControlDigest, "control_revision": latest.ControlRevision,
		"identity_id": p.config.Projection.InstallationID, "result": "installed",
	}
	file := filepath.Join(filepath.Dir(p.config.Projection.StateFile), "control-receipt.json")
	receipt, err := readSigningInput(file, 65536, true)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var previous map[string]json.RawMessage
	if err == nil && json.Unmarshal(receipt, &previous) != nil {
		return errors.New("network projector: invalid persisted control receipt")
	}
	if string(previous["package_id"]) != quoteASCII(pack.PackageID) {
		fields["persisted_at"] = time.Now().UTC().Truncate(time.Second).Format(time.RFC3339)
		canonical, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		signed := make(map[string]any, len(fields)+1)
		for name, field := range fields {
			signed[name] = field
		}
		signature := ed25519.Sign(p.identity, append([]byte("Auriga.NetworkControlReceipt.v2\x00"), canonical...))
		signed["identity_auth"] = map[string]string{"alg": "Ed25519", "kid": fields["identity_id"], "signature": base64.RawURLEncoding.EncodeToString(signature)}
		receipt, err = json.Marshal(signed)
		if err != nil {
			return err
		}
		if err = publishProtocolFile(file, receipt); err != nil {
			return err
		}
	} else {
		for name, value := range fields {
			if string(previous[name]) != quoteASCII(value) {
				return errors.New("network projector: persisted control receipt scope changed")
			}
		}
	}
	ack, err := p.request(ctx, path, receipt)
	if err != nil {
		return err
	}
	var state msgnetapi.IsolationRecord
	if json.Unmarshal(ack, &state) != nil || state.TenantId != pack.Tenant || state.Realm != pack.Realm || state.TargetId != pack.Target ||
		state.Challenge != pack.Challenge || state.ControlDigest != pack.ControlDigest || state.MinimumControlRevision != latest.ControlRevision ||
		state.IdentityCompromised || (state.State != "confirmed" && state.State != "ready") {
		return errors.New("network projector: control receipt acknowledgement mismatch")
	}
	return nil
}

func quoteASCII(value string) string {
	raw, _ := json.Marshal(value)
	return string(raw)
}
