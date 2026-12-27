// Auriga addition: request-scoped provider retry regression tests.
// See third_party/bifrost/UPSTREAM.md.

package utils

import (
	"context"
	"errors"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/valyala/fasthttp"
)

type dialProbe struct {
	net.Conn
	writes atomic.Int32
	closed atomic.Bool
}

func (p *dialProbe) Write([]byte) (int, error) {
	p.writes.Add(1)
	return 0, errors.New("unexpected request write")
}

func (p *dialProbe) Close() error {
	p.closed.Store(true)
	return p.Conn.Close()
}

type providerLookup func(context.Context, string, string) ([]net.IP, error)

func (f providerLookup) LookupIP(ctx context.Context, kind, host string) ([]net.IP, error) {
	return f(ctx, kind, host)
}

func TestProviderDirectAcquisition(t *testing.T) {
	for _, stream := range []bool{false, true} {
		modes := []string{"cancel", "deadline", "budget", "connected", "retry-connected", "unmarked", "exhaust",
			"lookup-cancel", "lookup-budget", "lookup-deadline", "lookup-return-cancel", "tcp-cancel", "tcp-budget"}
		name := "chat/"
		if stream {
			modes = append(modes, "first-token", "lookup-first-token")
			name = "stream/"
		}
		for _, mode := range modes {
			t.Run(name+mode, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					// Release fasthttp's per-host cleanup worker on the virtual clock.
					defer time.Sleep(2 * time.Second)
					testAcquisition(t, stream, mode)
				})
			})
		}
	}
}

func testAcquisition(t *testing.T, stream bool, mode string) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	start := time.Now()
	cutoff := 40 * time.Millisecond
	waitLookup := strings.HasPrefix(mode, "lookup-")
	waitTCP := strings.HasPrefix(mode, "tcp-")
	if waitLookup || waitTCP {
		cutoff = 200 * time.Millisecond // During the second attempt.
	}
	timeout := time.Second
	switch mode {
	case "cancel", "lookup-cancel", "tcp-cancel":
		time.AfterFunc(cutoff, cancel)
	case "deadline", "lookup-deadline":
		var stop context.CancelFunc
		ctx, stop = context.WithTimeout(ctx, cutoff)
		defer stop()
	case "budget", "lookup-budget", "tcp-budget":
		timeout = cutoff
	}
	bc := schemas.NewBifrostContext(ctx, schemas.NoDeadline)
	defer bc.Cancel()
	firstToken := mode == "first-token" || mode == "lookup-first-token"
	if firstToken {
		abort := NewAttemptAbort(cutoff)
		defer abort.Disarm()
		bc.SetValue(schemas.BifrostContextKeyStreamAttemptAbort, abort)
	}

	left, right := net.Pipe()
	defer left.Close()
	defer right.Close()
	probe := &dialProbe{Conn: left}
	var n, connects atomic.Int32
	var stopped atomic.Bool
	waitStop := func(ctx context.Context) {
		select {
		case <-ctx.Done():
			stopped.Store(true)
		case <-time.After(250 * time.Millisecond):
		}
	}
	client := &fasthttp.Client{ReadTimeout: timeout, StreamResponseBody: stream}
	if mode == "unmarked" {
		client.Dial = func(string) (net.Conn, error) {
			n.Add(1)
			return nil, &net.DNSError{IsTemporary: true}
		}
	}
	lookup := providerLookup(func(ctx context.Context, _, _ string) ([]net.IP, error) {
		attempt := n.Add(1)
		if mode == "connected" || ((waitLookup || waitTCP || mode == "retry-connected") && attempt == 2) {
			if mode == "lookup-return-cancel" {
				// The Run is cancelled just before lookup returns, with no scheduling
				// point for the derived context's watcher.
				cancel()
			} else if waitLookup {
				// Even a resolver returning addresses after cancellation must not dial.
				waitStop(ctx)
			}
			return []net.IP{net.IPv4(192, 0, 2, 1), net.IPv4(192, 0, 2, 2)}, nil
		}
		return nil, &net.DNSError{IsTemporary: true}
	})
	tcp := func(ctx context.Context, _, _ string) (net.Conn, error) {
		connects.Add(1)
		if waitTCP {
			waitStop(ctx)
			return nil, context.Canceled
		}
		cancel()
		return probe, nil
	}
	configureProviderDialer(client, false, bc, lookup, tcp)
	var req fasthttp.Request
	var resp fasthttp.Response
	req.Header.SetMethod("POST")
	req.SetRequestURI("http://provider.example/v1/chat/completions")
	req.SetConnectionClose()
	req.SetBodyString("{}")
	if stream {
		err := DoStreamingRequest(bc, client, &req, &resp)
		if err == nil {
			t.Fatal("missing failure")
		}
		if firstToken && !errors.Is(err, ErrStreamFirstTokenTimeout) {
			t.Fatal(err)
		}
	} else {
		_, failure, wait := MakeRequestWithContext(bc, client, &req, &resp)
		wait()
		if failure == nil {
			t.Fatal("missing failure")
		}
	}
	synctest.Wait()
	wantLookup := int32(1)
	switch {
	case waitTCP || waitLookup || mode == "retry-connected":
		wantLookup = 2
	case mode == "exhaust":
		wantLookup = 3
	}
	connected := mode == "connected" || mode == "retry-connected"
	var wantTCP int32
	if connected || waitTCP {
		wantTCP = 1
	}
	wantStopped := (waitLookup || waitTCP) && mode != "lookup-return-cancel"
	if n.Load() != wantLookup || connects.Load() != wantTCP || stopped.Load() != wantStopped ||
		probe.writes.Load() != 0 || probe.closed.Load() != connected {
		t.Fatalf("lookups=%d connects=%d stopped=%t writes=%d closed=%t", n.Load(), connects.Load(), stopped.Load(), probe.writes.Load(), probe.closed.Load())
	}
	if mode != "exhaust" && mode != "retry-connected" && time.Since(start) > cutoff {
		t.Fatalf("cancellation was delayed: %v", time.Since(start))
	}
}
