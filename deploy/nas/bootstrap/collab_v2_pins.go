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
	"unicode"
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

// Read a textual X500Principal RFC2253 attribute up to the first unescaped
// separator. The decoded value is also the CN to put in the projector cert.
func pinAttributeValue(s string) (string, int) {
	var value strings.Builder
	i := 0
	for i < len(s) && s[i] != ',' && s[i] != '+' {
		if s[i] == '\\' {
			i++
			if i == len(s) {
				return "", -1
			}
		}
		value.WriteByte(s[i])
		i++
	}
	return value.String(), i
}

// Match the Java 25 RFC2253 spelling used by MsgnetControlLedger.pins.
// Only named textual attributes are supported. Reject binary/OID forms,
// control characters and non-canonical escapes before stopping services.
func validPinSubject(s string, projector bool) bool {
	if !utf8.ValidString(s) || utf8.RuneCountInString(s) > 1024 || strings.IndexFunc(s, unicode.IsControl) >= 0 {
		return false
	}
	for {
		key, rest, ok := strings.Cut(s, "=")
		switch key {
		case "CN", "OU", "O", "C", "ST", "L", "DC", "UID", "STREET":
		default:
			return false
		}
		value, n := pinAttributeValue(rest)
		if !ok || value == "" || (projector && (key != "CN" || n != len(rest) || strings.Contains(value, "/"))) {
			return false
		}
		// Java uses IA5String for domain components and escapes every
		// leading/trailing space, plus '#' and '=' even inside values.
		left := len(value) - len(strings.TrimLeft(value, " "))
		right := len(strings.TrimRight(value, " "))
		var canonical strings.Builder
		for i, r := range value {
			if key == "DC" && r > unicode.MaxASCII {
				return false
			}
			if i < left || i >= right || strings.ContainsRune(",=+<>#;\"\\", r) {
				canonical.WriteByte('\\')
			}
			canonical.WriteRune(r)
		}
		if canonical.String() != rest[:n] || strings.Contains(value, "\\,") || strings.Contains(value, "\\+") {
			return false
		}
		if n == len(rest) {
			return true
		}
		// X500Principal's treatment of a backslash immediately before an
		// RDN separator depends on earlier escapes. Refuse ambiguous forms.
		if strings.HasSuffix(value, "\\") {
			return false
		}
		s = rest[n+1:]
	}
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
