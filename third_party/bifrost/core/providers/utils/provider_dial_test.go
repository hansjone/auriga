// Auriga addition: request-scoped provider retry regression tests.
// See third_party/bifrost/UPSTREAM.md.

package utils

import (
	"context"
	"errors"
	"net"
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

func TestProviderDirectAcquisition(t *testing.T) {
	for _, stream := range []bool{false, true} {
		for _, mode := range []string{"cancel", "deadline", "budget", "connected", "retry-connected", "unmarked", "exhaust", "first-token"} {
			if !stream && mode == "first-token" {
				continue
			}
			name := "chat/"
			if stream {
				name = "stream/"
			}
			t.Run(name+mode, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					// The fasthttp host map is released on its one-second virtual clock tick.
					defer time.Sleep(2 * time.Second)
					ctx, cancel := context.WithCancel(t.Context())
					defer cancel()
					start := time.Now()
					const cutoff = 40 * time.Millisecond
					timeout := time.Second
					var abort *AttemptAbort
					switch mode {
					case "cancel":
						time.AfterFunc(cutoff, cancel)
					case "deadline":
						var stop context.CancelFunc
						ctx, stop = context.WithTimeout(ctx, cutoff)
						defer stop()
					case "budget":
						timeout = cutoff
					case "first-token":
						abort = NewAttemptAbort(cutoff)
						defer abort.Disarm()
						ctx = context.WithValue(ctx, schemas.BifrostContextKeyStreamAttemptAbort, abort)
					}

					left, right := net.Pipe()
					defer left.Close()
					defer right.Close()
					probe := &dialProbe{Conn: left}
					var n atomic.Int32
					client := &fasthttp.Client{
						ReadTimeout:        timeout,
						StreamResponseBody: stream,
						Transport:          NewContextTransport(),
						Dial: func(string) (net.Conn, error) {
							attempt := n.Add(1)
							if mode == "connected" || (mode == "retry-connected" && attempt == 2) {
								cancel()
								return probe, nil
							}
							dns := &net.DNSError{IsTemporary: true}
							if mode == "unmarked" {
								return nil, dns
							}
							return nil, &directDialFailure{dns}
						},
					}
					var req fasthttp.Request
					var resp fasthttp.Response
					req.Header.SetMethod("POST")
					req.SetRequestURI("http://provider.example/v1/chat/completions")
					req.SetConnectionClose()
					req.SetBodyString("{}")
					if stream {
						err := DoStreamingRequest(ctx, client, &req, &resp)
						if err == nil {
							t.Fatal("missing failure")
						}
						if mode == "first-token" && !errors.Is(err, ErrStreamFirstTokenTimeout) {
							t.Fatal(err)
						}
					} else {
						_, failure, wait := MakeRequestWithContext(ctx, client, &req, &resp)
						wait()
						if failure == nil {
							t.Fatal("missing failure")
						}
					}
					want := int32(1)
					switch mode {
					case "retry-connected":
						want = 2
					case "exhaust":
						want = 3
					}
					if n.Load() != want || probe.writes.Load() != 0 || probe.closed.Load() != (mode == "connected" || mode == "retry-connected") {
						t.Fatalf("dials=%d writes=%d closed=%t", n.Load(), probe.writes.Load(), probe.closed.Load())
					}
					if want == 1 && time.Since(start) > cutoff {
						t.Fatalf("cancellation was delayed: %v", time.Since(start))
					}
				})
			})
		}
	}
}
