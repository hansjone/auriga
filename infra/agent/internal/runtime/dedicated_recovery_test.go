package runtime

import "testing"

func TestInitialDedicatedMountFailureRequiresNeverStartedHelper(t *testing.T) {
	live := map[string]any{
		"Status": "created", "Running": false, "Restarting": false, "Paused": false, "Dead": false,
		"Pid": float64(0), "StartedAt": "0001-01-01T00:00:00Z", "FinishedAt": "0001-01-01T00:00:00Z",
		"Error": `error during container init: error mounting "/cache": create mountpoint for /run/auriga/dedicated-resources mount: read-only file system`,
	}
	container := map[string]any{"State": live}
	if !neverStartedFailedHelper(container) {
		t.Fatal("specific pre-start mount failure was not recognized")
	}
	for field, value := range map[string]any{
		"Status": "exited", "Running": true, "Pid": float64(1),
		"StartedAt": "2026-12-05T00:00:00Z", "FinishedAt": "2026-12-05T00:00:01Z", "Error": "runtime timeout",
	} {
		t.Run(field, func(t *testing.T) {
			prior := live[field]
			live[field] = value
			defer func() { live[field] = prior }()
			if neverStartedFailedHelper(container) {
				t.Fatal("uncertain or already started helper qualified for initial recovery")
			}
		})
	}
}
