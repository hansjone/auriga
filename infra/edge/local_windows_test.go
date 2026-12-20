//go:build windows

package main

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"strings"
	"testing"

	"github.com/Microsoft/go-winio"
)

func dialLocalIngress(ctx context.Context, u *url.URL) (net.Conn, error) {
	if u.Scheme != "npipe" {
		return nil, fmt.Errorf("unix sockets require Unix")
	}
	return winio.DialPipeContext(ctx, strings.ReplaceAll(u.Path, "/", `\`))
}

func localTestListener(t *testing.T) (net.Listener, string) {
	t.Helper()
	id, err := randomID(12)
	if err != nil {
		t.Fatal(err)
	}
	name := "auriga-test-" + id
	ln, err := winio.ListenPipe(`\\.\pipe\`+name, &winio.PipeConfig{SecurityDescriptor: "D:P(A;;GA;;;BA)(A;;GA;;;SY)(A;;GA;;;OW)"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	return ln, "npipe:////./pipe/" + name
}
