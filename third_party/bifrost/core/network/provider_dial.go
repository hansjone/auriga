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

// DialProvider calls the complete target validation and TCP dial on each attempt.
// The callback must not negotiate a proxy or send any application data.
func DialProvider(ctx context.Context, dial func(context.Context) (net.Conn, error)) (net.Conn, error) {
	start := time.Now()
	delays := [...]time.Duration{150 * time.Millisecond, 650 * time.Millisecond}
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		conn, err := dial(ctx)
		if ctx.Err() != nil {
			if conn != nil {
				_ = conn.Close()
			}
			return nil, ctx.Err()
		}
		if err == nil || conn != nil || attempt >= len(delays) || !temporaryDialFailure(err) {
			return conn, err
		}
		// Slow attempts have already consumed the retry window.
		if time.Since(start)+delays[attempt] >= 2*time.Second {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delays[attempt]):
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
