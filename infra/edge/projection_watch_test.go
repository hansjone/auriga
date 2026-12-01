package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	natsserver "github.com/nats-io/nats-server/v2/server"
	"golang.org/x/net/websocket"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

func projectionSocket(addr, origin, mount, cookie string) (*websocket.Conn, error) {
	config, err := websocket.NewConfig(strings.Replace(origin+mount+"ws", "http:", "ws:", 1), origin)
	if err != nil {
		return nil, err
	}
	config.Header.Set("Cookie", cookie)
	raw, err := net.DialTimeout("tcp", addr, 3*time.Second)
	if err != nil {
		return nil, err
	}
	_ = raw.SetDeadline(time.Now().Add(3 * time.Second))
	conn, err := websocket.NewClient(config, raw)
	if err != nil {
		_ = raw.Close()
		return nil, err
	}
	return conn, nil
}

// Two independent Edge listeners share the sessions bucket. The upstream keeps
// the response open until its request context is cancelled.
func TestUACProjectionDeleteClosesEveryEdgeInstanceStreamAndAllowsRecovery(t *testing.T) {
	// Load the deployed ACL template with only its literal test placeholders. The Edge
	// subscriber never uses the platform account that authors the KV transitions.
	opts, err := natsserver.ProcessConfigFile(filepath.Join("..", "..", "deploy", "nas", "nats", "nats.conf.tmpl"))
	if err != nil {
		t.Fatal(err)
	}
	opts.Host = "127.0.0.1"
	opts.Port = -1
	opts.HTTPPort = 0
	opts.StoreDir = t.TempDir()
	opts.NoLog = true
	opts.NoSigs = true
	server, err := natsserver.NewServer(opts)
	if err != nil {
		t.Fatal(err)
	}
	go server.Start()
	if !server.ReadyForConnections(5 * time.Second) {
		t.Fatal("NATS unavailable")
	}
	defer func() { server.Shutdown(); server.WaitForShutdown() }()
	url := fmt.Sprintf("nats://edge:__NATS_EDGE_PASSWORD__@%s", server.Addr())
	nc, err := nats.Connect(fmt.Sprintf("nats://platform:__NATS_PLATFORM_PASSWORD__@%s", server.Addr()))
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	js, err := jetstream.New(nc)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	_, err = js.CreateStream(ctx, jetstream.StreamConfig{Name: "AURIGA_EVENTS", Subjects: []string{"auriga.evt.>"}})
	if err != nil {
		t.Fatal(err)
	}
	kv, err := js.CreateKeyValue(ctx, jetstream.KeyValueConfig{Bucket: sessionsKVBucket})
	if err != nil {
		t.Fatal(err)
	}
	raw := testUACSecret(t)
	key := HashCookie(raw)
	var payload []byte
	var stores []*NATSSessionStore
	var requests []func() *http.Response
	var active []io.ReadCloser
	var pulses []chan struct{}
	var dial func() (*websocket.Conn, error)
	var openSocket *websocket.Conn
	for i := 0; i < 2; i++ {
		store, err := NewNATSSessionStore(url, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()
		stores = append(stores, store)
		pulse := make(chan struct{}, 1)
		pulses = append(pulses, pulse)
		var node *httptest.Server
		gw, addrs, mem := accessFixtureConfigured(t, false, http.NotFoundHandler(), func(cfg *Config, _ map[string]any) {
			node = testNode(t, cfg, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/ws") {
					ws := websocket.Server{Handshake: func(*websocket.Config, *http.Request) error { return nil }, Handler: func(c *websocket.Conn) {
						defer func() { _ = c.Close() }()
						for {
							var value string
							if websocket.Message.Receive(c, &value) != nil || websocket.Message.Send(c, value) != nil {
								return
							}
						}
					}}
					ws.ServeHTTP(w, r)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = w.Write([]byte("x"))
				w.(http.Flusher).Flush()
				for {
					select {
					case <-r.Context().Done():
						return
					case <-pulse:
						_, _ = w.Write([]byte("y"))
						w.(http.Flusher).Flush()
					}
				}
			}), testNodeID)
			t.Cleanup(node.Close)
		})
		gw.Sessions = store
		s := putPortalSession(mem, raw, testUACSecret(t), testUACSecret(t))
		s.TenantID = gw.Cfg.Access.TenantID()
		if i == 0 {
			payload, err = json.Marshal(s)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = kv.Put(ctx, key, payload); err != nil {
				t.Fatal(err)
			}
		}
		deadline := time.Now().Add(5 * time.Second)
		for {
			store.mu.RLock()
			ready := store.projectionWatch != nil
			store.mu.RUnlock()
			if ready {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("projection watch failed to start")
			}
			time.Sleep(10 * time.Millisecond)
		}
		id := "019a0000-0000-7000-8000-000000000001"
		gw.Routes.(*MemoryRouteStore).Put(&InstanceRoute{InstanceID: id, TenantID: s.TenantID, OwnerID: s.AccountID, NodeID: testNodeID, Ingress: node.URL, State: "running", Generation: 1, UpdatedAt: time.Now()})
		origin, mount := gw.Cfg.Access.PortalURL(), instanceMount(id)
		binding, err := gw.Tickets.BindInstance(s.SessionID, key, s.AccountID, s.TenantID, id, s.ExpiresAt, InstanceTarget{Origin: origin, Mount: mount})
		if err != nil {
			t.Fatal(err)
		}
		tr := &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, network, addrs["portal"])
		}}
		defer tr.CloseIdleConnections()
		client := &http.Client{Transport: tr, Timeout: 10 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
		request := func() *http.Response {
			req, err := http.NewRequest("GET", origin+mount+"stream", nil)
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Cookie", instanceCookieName(false, "/i/")+"="+binding.CookieRaw)
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			return res
		}
		if i == 1 {
			dial = func() (*websocket.Conn, error) {
				return projectionSocket(addrs["portal"], origin, mount, instanceCookieName(false, "/i/")+"="+binding.CookieRaw)
			}
			openSocket, err = dial()
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = openSocket.Close() }()
		}
		requests = append(requests, request)
		res := request()
		if res.StatusCode != 200 {
			_ = res.Body.Close()
			t.Fatalf("stream admission: %d", res.StatusCode)
		}
		defer func() { _ = res.Body.Close() }()
		if _, err = io.ReadFull(res.Body, make([]byte, 1)); err != nil {
			t.Fatal(err)
		}
		active = append(active, res.Body)
	}
	if err = kv.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	for _, body := range active {
		done := make(chan struct{})
		go func() { _, _ = io.Copy(io.Discard, body); close(done) }()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("old instance stream stayed open after projection deletion")
		}
	}
	var echo string
	err = websocket.Message.Receive(openSocket, &echo)
	var timedOut net.Error
	if err == nil || errors.As(err, &timedOut) && timedOut.Timeout() {
		t.Fatalf("old websocket did not close: %v", err)
	}
	if denied, err := dial(); err == nil {
		_ = denied.Close()
		t.Fatal("suspended websocket admitted")
	}
	for _, request := range requests {
		res := request()
		_ = res.Body.Close()
		if res.StatusCode == 200 {
			t.Fatal("instance admitted a suspended session")
		}
	}
	rev, err := kv.Put(ctx, key, payload)
	if err != nil {
		t.Fatal(err)
	}
	renewed, err := dial()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = renewed.Close() }()
	if err = websocket.Message.Send(renewed, "recovered"); err != nil {
		t.Fatal(err)
	}
	if err = websocket.Message.Receive(renewed, &echo); err != nil || echo != "recovered" {
		t.Fatalf("restored websocket: %v", err)
	}
	for i, request := range requests {
		store := stores[i]
		res := request()
		if res.StatusCode != 200 {
			_ = res.Body.Close()
			t.Fatalf("recovered stream admission: %d", res.StatusCode)
		}
		if _, err = io.ReadFull(res.Body, make([]byte, 1)); err != nil {
			_ = res.Body.Close()
			t.Fatal(err)
		}
		store.mu.RLock()
		w := store.projectionWatch
		store.mu.RUnlock()
		store.cancelOlderProjections(w, key, rev-1)
		pulses[i] <- struct{}{}
		next := make([]byte, 1)
		if _, err = io.ReadFull(res.Body, next); err != nil || string(next) != "y" {
			_ = res.Body.Close()
			t.Fatalf("replayed tombstone interrupted new stream: %v", err)
		}
		_ = res.Body.Close()
	}
}
