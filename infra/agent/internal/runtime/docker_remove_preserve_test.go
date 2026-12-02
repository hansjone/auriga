package runtime

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDockerRemoveKeepingDataDoesNotDeleteVolumes(t *testing.T) {
	const instance = "legacy"
	id := strings.Repeat("a", 64)
	var present = true
	var volumes = "unset"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/json"):
			if !present {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_, _ = fmt.Fprintf(w, `{"Id":%q,"Config":{"Labels":{%q:"true",%q:%q}}}`, id, labelManaged, labelInstance, instance)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/stop"):
			w.WriteHeader(http.StatusNotModified)
		case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/containers/"+id):
			present = false
			volumes = r.URL.Query().Get("v")
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/networks/"):
			w.WriteHeader(http.StatusNotFound)
		default:
			t.Errorf("unexpected Engine request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer srv.Close()
	d, err := NewDocker(DockerConfig{Host: srv.URL, Timeout: time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.RemoveKeepingData(t.Context(), instance); err != nil {
		t.Fatal(err)
	}
	if present || volumes != "false" {
		t.Fatal(present, volumes)
	}
}
