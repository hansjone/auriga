package ingress

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// Explicitly opt in on the serial real-DSH test runner only. The child starts
// public WebServer and Connection on an ephemeral loopback port, no agent.
func officialBrowserCarrier(t *testing.T, key ed25519.PublicKey) *url.URL {
	t.Helper()
	root := os.Getenv("AURIGA_TEST_DSH_ORIGIN_ROOT")
	if root == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	t.Cleanup(cancel)
	cmd := exec.CommandContext(ctx, "node", "--expose-internals", "testdata/browser-origin.mjs", root, base64.RawURLEncoding.EncodeToString(key))
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = in.Close()
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	})
	scanner := bufio.NewScanner(out)
	for scanner.Scan() {
		if origin, ok := strings.CutPrefix(scanner.Text(), "AURIGA_TEST_ORIGIN "); ok {
			target, err := url.Parse(origin)
			if err != nil || target.Scheme != "http" || target.Hostname() != "127.0.0.1" || target.Port() == "" {
				t.Fatal("bad test origin")
			}
			t.Log("public DSH WebServer and Connection active")
			return target
		}
	}
	t.Fatal("official web carrier did not start")
	return nil
}
