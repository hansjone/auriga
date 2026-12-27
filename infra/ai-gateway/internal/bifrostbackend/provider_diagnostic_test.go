package bifrostbackend

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

func TestProviderFailureProjectsOnlyEnumeratedDiagnostics(t *testing.T) {
	f := &schemas.BifrostError{StatusCode: schemas.Ptr(400), Error: &schemas.ErrorField{Code: schemas.Ptr("unsupported_parameter"), Param: "temperature", Message: "secret fixture is never retained"}}
	e := providerFailure(f)
	if e.Status != 400 || e.Reason != "unsupported_parameter" || e.Parameter != "temperature" {
		t.Fatalf("diagnostic=%+v", e)
	}
	f.Error.Code = schemas.Ptr("secret-fixture")
	f.Error.Param = "secret-fixture"
	e = providerFailure(f)
	if e.Reason != "other" || e.Parameter != "other" || e.Error() != "provider_rejected_request" {
		t.Fatalf("unrecognized diagnostic escaped: %+v", e)
	}
}

func TestRelayUnavailableDiagnosticsKeepClientStatusAndDropDetails(t *testing.T) {
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	const marker = "private-fixture"
	for _, tc := range []struct {
		name     string
		code     int
		internal bool
		cause    error
		stage    string
		upstream int
	}{
		{"upstream", 503, false, nil, "provider_http", 503},
		{"invalid status", 712, false, nil, "other", 0},
		{"internal", 500, true, errors.New(marker), "other", 0},
		{"lookup", 500, true, &net.OpError{Op: "dial", Err: &net.DNSError{Name: marker, Err: marker}}, "dns", 0},
		{"connect", 500, true, &net.OpError{Op: "dial", Net: marker, Err: errors.New(marker)}, "dial", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logs.Reset()
			f := &schemas.BifrostError{
				IsBifrostError: tc.internal, StatusCode: schemas.Ptr(tc.code),
				Error: &schemas.ErrorField{Message: marker, Code: schemas.Ptr(marker), Param: marker, Error: tc.cause},
			}
			got := loggedProviderFailure(t.Context(), f)
			if got.Status != 502 || got.Code != "provider_unavailable" {
				t.Fatalf("changed client response: %v", got)
			}
			var record map[string]any
			if json.Unmarshal(logs.Bytes(), &record) != nil || strings.Contains(logs.String(), marker) {
				t.Fatal("unsafe provider diagnostic")
			}
			if record["failure_stage"] != tc.stage || record["status"] != float64(502) {
				t.Errorf("stage=%v status=%v", record["failure_stage"], record["status"])
			}
			status, ok := record["upstream_status"]
			if ok != (tc.upstream > 0) || (ok && status != float64(tc.upstream)) {
				t.Errorf("unexpected upstream status: %v", status)
			}
		})
	}
}
