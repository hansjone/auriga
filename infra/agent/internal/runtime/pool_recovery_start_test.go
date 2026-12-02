package runtime

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRecoveryStartRequiresDefiniteEngineTransition(t *testing.T) {
	prior := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	lastExit := prior.Add(time.Minute)
	encode := func(t time.Time) string { return t.Format(time.RFC3339Nano) }
	state := map[string]any{"Running": false, "Status": "exited", "StartedAt": encode(prior), "FinishedAt": encode(lastExit)}
	saves := 0
	proof := poolRecoveryStart{prior: poolProcess{Container: "pool", PID: 7, StartedAt: prior}, bind: func(_ context.Context, _ string, _ processLifetime) error { saves++; return nil }}
	witness, err := proof.stoppedExit("pool", state)
	if err != nil {
		t.Fatal(err)
	}
	state["Running"] = true
	if _, err := proof.stoppedExit("pool", state); err == nil {
		t.Fatal("new request adopted running process")
	}
	for _, status := range []int{http.StatusNotModified, http.StatusOK, http.StatusNoContent} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/containers/pool/start" {
				t.Error(r.Method, r.URL.Path)
			}
			w.WriteHeader(status)
		}))
		cli := &EngineClient{HTTP: server.Client(), BaseURL: server.URL}
		err := cli.startStoppedContainer(t.Context(), "pool")
		server.Close()
		if (err == nil) != (status == http.StatusNoContent) {
			t.Fatalf("start status %d: %v", status, err)
		}
	}
	process := processLifetime{pid: 9, startedAt: lastExit.Add(time.Minute)}
	state["FinishedAt"] = encode(lastExit.Add(time.Second))
	if err := proof.bindStarted(t.Context(), "pool", witness, state, process); err == nil || saves != 0 {
		t.Fatal("attributed an intervening process restart")
	}
	state["FinishedAt"] = encode(lastExit)
	if err := proof.bindStarted(t.Context(), "pool", witness, state, process); err != nil || saves != 1 {
		t.Fatal(err, saves)
	}
}
