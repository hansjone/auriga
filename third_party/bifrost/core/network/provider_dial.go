// Auriga addition: bounded pre-request retries for direct provider connections.
// See third_party/bifrost/UPSTREAM.md.

package network

import (
	"context"
	"errors"
	"net"
	"syscall"
	"time"
)

// ProviderDialRetry belongs to one connection acquisition, before any request bytes.
type ProviderDialRetry struct {
	start   time.Time
	attempt int
}

func NewProviderDialRetry() ProviderDialRetry {
	return ProviderDialRetry{start: time.Now()}
}

// Wait stops on either request cancellation or a streaming attempt timeout.
func (r *ProviderDialRetry) Wait(ctx context.Context, abort <-chan struct{}, err error) bool {
	delays := [...]time.Duration{150 * time.Millisecond, 650 * time.Millisecond}
	if r.attempt >= len(delays) || !temporaryDialFailure(err) {
		return false
	}
	delay := delays[r.attempt]
	if time.Since(r.start)+delay >= 2*time.Second {
		return false
	}
	r.attempt++
	select {
	case <-ctx.Done():
		return false
	case <-abort:
		return false
	case <-time.After(delay):
		return ctx.Err() == nil
	}
}

// DialProvider calls the complete target validation and TCP dial on each attempt.
// The callback must not negotiate a proxy or send any application data.
func DialProvider(ctx context.Context, dial func(context.Context) (net.Conn, error)) (net.Conn, error) {
	retry := NewProviderDialRetry()
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		conn, err := dial(ctx)
		if err == nil || conn != nil {
			return conn, err
		}
		if !retry.Wait(ctx, nil, err) {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, err
		}
	}
}

func temporaryDialFailure(err error) bool {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var op *net.OpError
	if errors.As(err, &op) && op.Op != "dial" {
		return false
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return !dns.IsNotFound && (dns.IsTemporary || dns.IsTimeout)
	}
	if op == nil || (op.Net != "tcp" && op.Net != "tcp4" && op.Net != "tcp6") {
		return false
	}
	return errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.ECONNREFUSED) ||
		errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH) ||
		errors.Is(err, syscall.ETIMEDOUT) || errors.Is(err, syscall.ECONNABORTED)
}
