package bifrostbackend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maximhq/bifrost/core/network"
	"github.com/maximhq/bifrost/core/schemas"
)

func TestProviderDialRunScope(t *testing.T) {
	bc := schemas.NewBifrostContext(t.Context(), schemas.NoDeadline)
	defer bc.Cancel()
	a := account{routes: []Route{{ID: "test", Kind: "openai-compatible"}}, request: bc}
	cfg, err := a.GetConfigForProvider("test")
	if err != nil || cfg.RequestContext != bc {
		t.Fatalf("missing Run scope: %v", err)
	}
	withScope, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	cfg.RequestContext = nil
	withoutScope, err := json.Marshal(cfg)
	if err != nil || string(withScope) != string(withoutScope) {
		t.Fatalf("Run scope affected provider serialization: %v", err)
	}
}

func TestProviderDialBeforeRequest(t *testing.T) {
	var requests, attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	dial := func(ctx context.Context, protocol, address string) (net.Conn, error) {
		switch attempts.Add(1) {
		case 1:
			return nil, fmt.Errorf("lookup: %w", &net.DNSError{IsTemporary: true})
		case 2:
			return nil, &net.OpError{Op: "dial", Net: "tcp", Err: syscall.ECONNRESET}
		default:
			return (&net.Dialer{}).DialContext(ctx, protocol, address)
		}
	}
	transport := &http.Transport{DialContext: catalogDial(t.Context(), dial)}
	defer transport.CloseIdleConnections()
	_, err := readCatalogPages(t.Context(), Route{URL: server.URL, Kind: "openai"}, &http.Client{Transport: transport})
	if err != catalogFailure("upstream_auth_rejected") || requests.Load() != 1 || attempts.Load() != 3 {
		t.Fatalf("error %v, HTTP requests %d, dials %d", err, requests.Load(), attempts.Load())
	}
}

func TestProviderDialBounds(t *testing.T) {
	for _, tc := range []struct {
		name     string
		err      error
		attempts int
	}{
		{"temporary", &net.DNSError{IsTemporary: true}, 3},
		{"dns-timeout", &net.DNSError{IsTimeout: true}, 3},
		{"unknown-host", &net.DNSError{IsNotFound: true, IsTemporary: true}, 1},
		{"network", &net.OpError{Op: "dial", Net: "tcp4", Err: syscall.ENETUNREACH}, 3},
		{"read", &net.OpError{Op: "read", Net: "tcp", Err: syscall.ECONNRESET}, 1},
		{"write", &net.OpError{Op: "write", Net: "tcp", Err: syscall.ECONNRESET}, 1},
		{"cancelled", context.Canceled, 1},
		{"already-expired", context.DeadlineExceeded, 1},
		{"invalid-target", &net.AddrError{Err: "invalid address"}, 1},
		{"policy", errors.New("blocked connection"), 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				n := 0
				_, err := network.DialProvider(t.Context(), func(context.Context) (net.Conn, error) {
					n++
					return nil, tc.err
				})
				if !errors.Is(err, tc.err) || n != tc.attempts || time.Since(start) > time.Second || (n > 1 && time.Since(start) == 0) {
					t.Fatalf("got %v after %d attempts over %s", err, n, time.Since(start))
				}
			})
		})
	}
}

func TestProviderDialCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		caller, cancel := context.WithTimeout(t.Context(), 40*time.Millisecond)
		defer cancel()
		var n atomic.Int32
		// The HTTP transport may detach a dial from the request that initiated it.
		dial := catalogDial(caller, func(context.Context, string, string) (net.Conn, error) {
			n.Add(1)
			return nil, &net.DNSError{IsTemporary: true}
		})
		_, err := dial(t.Context(), "tcp", "provider.example:443")
		if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		if n.Load() != 1 {
			t.Fatalf("unexpected dial after cancellation: %d", n.Load())
		}
	})
}

func TestProviderDialPolicyRechecked(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		n := 0
		block := errors.New("unavailable by policy")
		_, err := network.DialProvider(t.Context(), func(context.Context) (net.Conn, error) {
			n++
			if n == 1 {
				return nil, &net.DNSError{IsTemporary: true}
			}
			return nil, block
		})
		if n != 2 || !errors.Is(err, block) {
			t.Fatalf("got %v, attempts %d", err, n)
		}
	})
}

func TestProviderDialSlowFailureDoesNotStartOver(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		_, err := network.DialProvider(t.Context(), func(context.Context) (net.Conn, error) {
			calls++
			time.Sleep(2 * time.Second)
			return nil, &net.DNSError{IsTimeout: true}
		})
		if err == nil || calls != 1 {
			t.Fatalf("got %v on %d attempts", err, calls)
		}
	})
}

func TestProviderDialDoesNotReplayChat(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"message":"unavailable","type":"server_error"}}`))
	}))
	defer server.Close()
	route := Route{ID: "provider", Kind: "openai-compatible", URL: server.URL, Model: "test", Secret: "fixture", Weight: 1}
	for _, stream := range []bool{false, true} {
		requests.Store(0)
		body := fmt.Sprintf(`{"model":"pool","messages":[{"role":"user","content":"check"}],"stream":%t,"max_tokens":16}`, stream)
		_, err := Run(t.Context(), []Route{route}, []byte(body), true, func([]byte) error { return nil })
		if err == nil || requests.Load() != 1 {
			t.Fatalf("stream %v, error %v, requests %d", stream, err, requests.Load())
		}
	}
}
