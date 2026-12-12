package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/hansjone/auriga/infra/gen/msgnetapi"
)

func canonicalPinKey(encoded string, signing bool) bool {
	data, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
	if err != nil || base64.RawURLEncoding.EncodeToString(data) != encoded {
		return false
	}
	parsed, err := x509.ParsePKIXPublicKey(data)
	if err != nil {
		return false
	}
	if signing {
		if _, ok := parsed.(ed25519.PublicKey); !ok {
			return false
		}
	} else if key, ok := parsed.(*ecdh.PublicKey); !ok || key.Curve() != ecdh.X25519() {
		return false
	}
	der, err := x509.MarshalPKIXPublicKey(parsed)
	return err == nil && bytes.Equal(data, der)
}

// NAS generates a single canonical CN for the projector. Other transport
// identities may carry ordinary multi-attribute distinguished names.
func validPinSubject(s string, projector bool) bool {
	if utf8.RuneCountInString(s) > 1024 || (projector && (!strings.HasPrefix(s, "CN=") || strings.ContainsAny(s, ",/"))) {
		return false
	}
	for _, part := range strings.Split(s, ",") {
		key, value, ok := strings.Cut(part, "=")
		switch key {
		case "CN", "OU", "O", "C", "ST", "L", "DC", "UID", "STREET":
		default:
			return false
		}
		if !ok || value == "" || strings.TrimSpace(value) != value || strings.HasPrefix(value, "#") || strings.ContainsAny(value, "\x00\r\n\\\"+;<>") {
			return false
		}
	}
	return true
}

// Match the closure checked by MsgnetInstallationOperator.validatePins and
// validateTransport. Targets and identities share one ledger across both files.
func selectV2Projector(spec collabV2InstallationSpec, files map[string][]byte) (*msgnetapi.InstallationPin, error) {
	invalid := errors.New("msgnet v2 installation pins, scope or identity binding refused")
	var authority msgnetapi.SignedRuntimeAuthority
	var doc msgnetapi.InstallationPins
	raw := files["identities.json"]
	if sharedUniqueJSON(raw) != nil || !utf8.Valid(raw) || json.Unmarshal(raw, &doc) != nil || len(doc.AdditionalProperties) != 0 || doc.SchemaVersion != float64(2) || doc.TenantId != spec.TenantID || doc.Realm != spec.Realm || len(doc.Pins) == 0 || len(doc.Pins) > 65536 || json.Unmarshal(files["authority.json"], &authority) != nil {
		return nil, invalid
	}
	allowed := map[string]string{}
	for _, s := range authority.Payload.TransportScope {
		if _, exists := allowed[s.IdentityId]; exists {
			return nil, invalid
		}
		allowed[s.IdentityId] = s.Component
	}
	targets, identities := map[string]bool{}, map[string]bool{}
	validID := func(s string) bool { return s != "" && utf8.RuneCountInString(s) <= 128 }
	register := func(target, id, spki string) bool {
		if !validID(target) || !validID(id) || targets[target] || identities[id] || !canonicalPinKey(spki, true) {
			return false
		}
		targets[target], identities[id] = true, true
		return true
	}
	var projector *msgnetapi.InstallationPin
	for i := range doc.Pins {
		pin := &doc.Pins[i]
		selected := pin.IdentityId == spec.ProjectorIdentityID
		if len(pin.AdditionalProperties) != 0 || !register(pin.TargetId, pin.IdentityId, pin.SigningSpki) || allowed[pin.IdentityId] != pin.Component ||
			(pin.Component != "network" && pin.Component != "edge" && pin.Component != "broker") ||
			!validID(pin.GatewayId) || !canonicalPinKey(pin.SealingSpki, false) || !validPinSubject(pin.Subject, selected) {
			return nil, invalid
		}
		delete(allowed, pin.IdentityId)
		if selected {
			if pin.Component != "network" || !v2TokenIDRe.MatchString(pin.GatewayId) || !v2TokenIDRe.MatchString(pin.TargetId) {
				return nil, invalid
			}
			projector = pin
		}
	}
	if projector == nil || len(allowed) != 0 {
		return nil, invalid
	}
	if spec.NodeControlPins != nil {
		var nodes msgnetapi.NodeControlPins
		raw := files["node-control-pins.json"]
		if sharedUniqueJSON(raw) != nil || !utf8.Valid(raw) || json.Unmarshal(raw, &nodes) != nil || len(nodes.AdditionalProperties) != 0 || nodes.SchemaVersion != float64(2) || nodes.TenantId != spec.TenantID || nodes.Realm != spec.Realm || nodes.Pins == nil || len(nodes.Pins) > 65536 {
			return nil, invalid
		}
		seen := map[string]bool{}
		for _, pin := range nodes.Pins {
			revision, err := strconv.ParseUint(pin.IdentityRevision, 10, 64)
			if err != nil || revision == 0 || strconv.FormatUint(revision, 10) != pin.IdentityRevision || len(pin.AdditionalProperties) != 0 || !validID(pin.NodeId) || seen[pin.NodeId] || !register(pin.TargetId, pin.IdentityId, pin.SigningSpki) {
				return nil, invalid
			}
			seen[pin.NodeId] = true
		}
	}
	return projector, nil
}
