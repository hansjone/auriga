package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	iamv1 "github.com/hansjone/auriga/infra/gen/auriga/iam/v1"
	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
)

type cloudBridge struct {
	gw     *Gateway
	dial   func(context.Context, string) (net.Conn, error)
	mu     sync.Mutex
	leases map[cloudLeaseKey]*cloudLease
}

type cloudLeaseKey struct{ route, sid, image string }
type cloudNative struct {
	Restarted bool   `json:"restarted"`
	Ready     bool   `json:"ready"`
	Busy      bool   `json:"busy"`
	Paused    *bool  `json:"paused"`
	Cookie    string `json:"cookie"`
	Port      int    `json:"port"`
}
type cloudLease struct {
	done chan struct{}
	err  error
	ctx  context.Context
	stop context.CancelFunc
}

func newCloudBridge(g *Gateway) *cloudBridge {
	return &cloudBridge{gw: g, dial: dialCloud, leases: make(map[cloudLeaseKey]*cloudLease)}
}

type cloudHello struct {
	Restart      string   `json:"restart"`
	InstanceID   string   `json:"instanceId"`
	TenantID     string   `json:"tenantId"`
	DeploymentID string   `json:"deploymentId"`
	ImageID      string   `json:"imageId"`
	Challenge    string   `json:"challenge"`
	Keys         []string `json:"keys"`
	Sharing      string   `json:"sharing"`
	Network      string   `json:"network"`
	Paused       *bool    `json:"paused"`
	Uncertain    *bool    `json:"uncertain"`
}

type cloudProbe struct {
	restartCapable                                    bool
	ready, capable, networkCapable, paused, uncertain bool
}

func (p cloudProbe) available(audience string, shared bool) bool {
	if !p.ready {
		return false
	}
	if audience == "admin" {
		return true
	}
	if p.uncertain {
		return false
	}
	if !shared {
		return true
	}
	// New images declaring network:"v1" use isolated 1+N URLs and do not require
	// pausing the instance network; legacy sharing images still require paused.
	return p.capable && (p.networkCapable || p.paused)
}

func (h *cloudHello) probe() cloudProbe {
	return cloudProbe{
		restartCapable: h.Restart == "v1",
		ready:          true,
		capable:        h.Sharing == "v1" && h.Paused != nil && h.Uncertain != nil,
		networkCapable: h.Network == "v1",
		paused:         h.Paused != nil && *h.Paused,
		uncertain:      h.Uncertain != nil && *h.Uncertain,
	}
}

func readCloudLine(r *bufio.Reader, value any) error {
	line, err := r.ReadSlice('\n')
	if err != nil || json.Unmarshal(line, value) != nil {
		return errCloudUnavailable
	}
	return nil
}

// A fresh random challenge signs one Unix connection, for exactly one
// purpose, deployment, browser session, account, revision and audience.
func (c *cloudBridge) hello(ctx context.Context, a cloudAgent) (net.Conn, *bufio.Reader, *cloudHello, error) {
	probe, stop := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer stop()
	conn, err := c.dial(probe, a.Socket)
	if err != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	deadline, _ := probe.Deadline()
	_ = conn.SetDeadline(deadline)
	reader := bufio.NewReaderSize(conn, 8192)
	var hello cloudHello
	if readCloudLine(reader, &hello) == nil && hello.InstanceID == a.InstanceID && hello.TenantID == a.TenantID &&
		hello.DeploymentID == a.DeploymentID && hello.ImageID == a.ImageID && cloudHash.MatchString(hello.Challenge) {
		key := base64.RawURLEncoding.EncodeToString(c.gw.Signer.PublicKey())
		for _, x := range hello.Keys {
			if x == key {
				return conn, reader, &hello, nil
			}
		}
	}
	_ = conn.Close()
	return nil, nil, nil, errCloudUnavailable
}

func (c *cloudBridge) probe(ctx context.Context, a cloudAgent) cloudProbe {
	conn, _, hello, err := c.hello(ctx, a)
	if err != nil {
		return cloudProbe{}
	}
	_ = conn.Close()
	return hello.probe()
}

func (c *cloudBridge) messaging(ctx context.Context, b *InstBinding, a cloudAgent, paused bool, revision int64) error {
	if b.cloud.audience != "admin" || revision < 0 {
		return errCloudDenied
	}
	if err := c.activate(ctx, b, a); err != nil {
		return err
	}
	op := "RESUME"
	if paused {
		op = "PAUSE"
	}
	conn, _, _, err := c.handshake(ctx, b, a, op, strconv.FormatInt(revision, 10))
	if err != nil {
		return err
	}
	return conn.Close()
}

func (c *cloudBridge) handshake(ctx context.Context, b *InstBinding, a cloudAgent, op, extra string) (net.Conn, *bufio.Reader, *cloudNative, error) {
	control := op == "PAUSE" || op == "RESUME"
	restart := op == "RESTART_SELF" || op == "RESTART_ALL"
	lease := op == "LEASE" || op == "SHARED"
	switch {
	case restart:
		if extra != "" || op == "RESTART_SELF" && b.cloud.audience != "portal" || op == "RESTART_ALL" && b.cloud.audience != "admin" {
			return nil, nil, nil, errCloudDenied
		}
	case control:
		n, err := strconv.ParseUint(extra, 10, 53)
		if b.cloud.audience != "admin" || err != nil || strconv.FormatUint(n, 10) != extra {
			return nil, nil, nil, errCloudDenied
		}
	case op == "CATALOG" || op == "NETWORK":
		if (b.cloud.audience != "portal" && b.cloud.audience != "admin") || !cloudHash.MatchString(extra) {
			return nil, nil, nil, errCloudDenied
		}
	case extra != "" || !lease && op != "PROXY" || op == "SHARED" && b.cloud.audience != "portal" || lease && b.cloud.shared != (op == "SHARED"):
		return nil, nil, nil, errCloudDenied
	}
	conn, reader, hello, err := c.hello(ctx, a)
	if err != nil {
		return nil, nil, nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = conn.Close()
		}
	}()
	state := hello.probe()
	if !state.available(b.cloud.audience, b.cloud.shared) || control && !state.capable || restart && !state.restartCapable {
		return nil, nil, nil, errCloudUnavailable
	}
	wait := 5 * time.Second
	if lease || control || restart {
		wait = 40 * time.Second
	}
	_ = conn.SetDeadline(time.Now().Add(wait))
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	revision := b.cloud.revision
	if b.cloud.audience == "admin" {
		revision = 0
	}
	path := fmt.Sprintf("/%s/%s/%d", hello.Challenge, b.InstanceID, revision)
	if op == "CATALOG" || op == "NETWORK" || control {
		path += "/" + extra
	}
	proof, err := c.gw.Signer.Sign(IdentityClaims{Iss: "auriga-edge", Aud: "cloud/" + a.InstanceID + "/" + a.DeploymentID,
		Sub: b.AccountID, Tid: b.TenantID, Sid: b.SessionID, Mtyp: b.cloud.audience, Htm: op,
		Htu: path, Pv: 1})
	if err != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	frame := map[string]string{"proof": proof}
	// Older images ignore the hint. A new image talking to an older Edge
	// must not send unsupported messages down the session control stream.
	if lease && (b.cloud.audience == "portal" || b.cloud.audience == "admin") && c.gw.resourceURL != nil {
		frame["catalog"] = "v1"
	}
	if lease && (b.cloud.audience == "portal" || b.cloud.audience == "admin") && c.gw.cloudNetworkReady() {
		frame["network"] = "v1"
	}
	if json.NewEncoder(conn).Encode(frame) != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	var reply cloudNative
	if readCloudLine(reader, &reply) != nil || ctx.Err() != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	if (control || restart) && reply.Busy {
		return nil, nil, nil, errCloudBusy
	}
	if !reply.Ready || restart && !reply.Restarted || control && (reply.Paused == nil || *reply.Paused != (op == "PAUSE")) {
		return nil, nil, nil, errCloudUnavailable
	}
	if op == "PROXY" {
		cookies, e := http.ParseCookie(reply.Cookie)
		if e != nil || len(cookies) != 1 || !strings.HasPrefix(cookies[0].Name, "dsh-auth-") || cookies[0].Value == "" || cookies[0].String() != reply.Cookie || reader.Buffered() != 0 || reply.Port < 1024 || reply.Port > 65535 {
			return nil, nil, nil, errCloudUnavailable
		}
	}
	// A restart acknowledgement is terminal. Its peer can already have
	// closed the one-shot connection when we consume the reply.
	if !restart && conn.SetDeadline(time.Time{}) != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	ok = true
	return conn, reader, &reply, nil
}

func (c *cloudBridge) activate(ctx context.Context, b *InstBinding, a cloudAgent) error {
	key := cloudLeaseKey{b.InstanceID, b.SessionID, a.ImageID}
	c.mu.Lock()
	if existing := c.leases[key]; existing != nil {
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-existing.done:
			if existing.err != nil {
				return existing.err
			}
			return existing.ctx.Err()
		}
	}
	lease := &cloudLease{done: make(chan struct{})}
	c.leases[key] = lease
	c.mu.Unlock()
	forget := func() {
		c.mu.Lock()
		if c.leases[key] == lease {
			delete(c.leases, key)
		}
		c.mu.Unlock()
	}
	err := c.startLease(ctx, lease, b, a, forget)
	lease.err = err
	close(lease.done)
	if err != nil {
		forget()
	}
	return err
}

func (c *cloudBridge) open(ctx context.Context, b *InstBinding, a cloudAgent) (net.Conn, *cloudNative, error) {
	if err := c.activate(ctx, b, a); err != nil {
		return nil, nil, err
	}
	conn, _, native, err := c.handshake(ctx, b, a, "PROXY", "")
	if err != nil {
		return nil, nil, err
	}
	return conn, native, nil
}

// The lifetime of this private control stream is also the grant lifetime
// inside the container. It is monitored even when no browser is connected.
func (c *cloudBridge) startLease(ctx context.Context, lease *cloudLease, b *InstBinding, a cloudAgent, forget func()) error {
	op := "LEASE"
	if b.cloud.shared {
		op = "SHARED"
	}
	conn, reader, _, err := c.handshake(ctx, b, a, op, "")
	if err != nil {
		return err
	}
	s, current, err := c.gw.liveCloud(ctx, b)
	if err != nil || current.ImageID != a.ImageID {
		_ = conn.Close()
		return errCloudUnavailable
	}
	lease.ctx, lease.stop, err = c.gw.attachCloudSession(context.Background(), s, b)
	if err != nil {
		_ = conn.Close()
		return errCloudUnavailable
	}
	context.AfterFunc(lease.ctx, func() { _ = conn.Close() })
	go func() {
		defer lease.stop()
		defer forget()
		catalog := make(chan struct{}, 8)
		networkHTTP := make(chan struct{}, 8)
		networkWS := make(chan struct{}, 2)
		for {
			var req struct {
				Request string `json:"request"`
				Catalog string `json:"catalog"`
				Network string `json:"network"`
			}
			if readCloudLine(reader, &req) != nil || (b.cloud.audience != "portal" && b.cloud.audience != "admin") {
				return
			}
			if req.Catalog != "" {
				if req.Request != "" || req.Network != "" || !cloudHash.MatchString(req.Catalog) || c.gw.resourceURL == nil {
					return
				}
				select {
				case catalog <- struct{}{}:
					go func() {
						defer func() { <-catalog }()
						c.serveCatalog(lease.ctx, b, a, req.Catalog)
					}()
				default:
					// Do not stall task identity requests behind a download.
				}
				continue
			}
			if req.Network != "" {
				if req.Request != "" || !cloudHash.MatchString(req.Network) || !c.gw.cloudNetworkReady() {
					return
				}
				select {
				case networkHTTP <- struct{}{}:
					go func() {
						c.serveNetwork(lease.ctx, b, a, req.Network, func() { <-networkHTTP }, networkWS)
					}()
				default:
				}
				continue
			}
			if b.cloud.audience != "portal" || !cloudHash.MatchString(req.Request) {
				return
			}
			result, err := c.gw.cloudMaterial(lease.ctx, b)
			if err != nil {
				return
			}
			result["request"] = req.Request
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if json.NewEncoder(conn).Encode(result) != nil {
				return
			}
		}
	}()
	go func() {
		ticker := time.NewTicker(3 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-lease.ctx.Done():
				return
			case <-ticker.C:
				_, latest, e := c.gw.liveCloud(lease.ctx, b)
				if e != nil || latest.ImageID != a.ImageID {
					lease.stop()
					return
				}
			}
		}
	}()
	return nil
}

func (g *Gateway) cloudMaterial(ctx context.Context, b *InstBinding) (map[string]any, error) {
	s, a, err := g.liveCloud(ctx, b)
	if err != nil || s.Audience != "portal" {
		return nil, errCloudDenied
	}
	call, cancel, err := g.Cloud.rpc(ctx, s)
	if err != nil {
		return nil, err
	}
	defer cancel()
	identity, err := g.Cloud.authority.TaskIdentity(call, &workspacev1.TaskIdentityRequest{Actor: cloudActor(s), Target: a.target(), Revision: b.cloud.revision})
	if err != nil || identity == nil || !identity.ExpiresAt.IsValid() || !identity.ExpiresAt.AsTime().After(g.Now()) || ctx.Err() != nil {
		return nil, errCloudDenied
	}
	switch identity.State {
	case iamv1.SharedEnterpriseCredentialState_SHARED_ENTERPRISE_CREDENTIAL_STATE_ABSENT:
		if identity.Token == "" && identity.EmpNo == "" {
			return map[string]any{"state": "absent", "expiresAt": identity.ExpiresAt.AsTime().UnixMilli()}, nil
		}
	case iamv1.SharedEnterpriseCredentialState_SHARED_ENTERPRISE_CREDENTIAL_STATE_AVAILABLE:
		if identity.Token != "" && identity.EmpNo != "" && !strings.ContainsAny(identity.EmpNo+identity.Token, "\x00\r\n") {
			return map[string]any{"state": "available", "empNo": identity.EmpNo, "token": identity.Token, "expiresAt": identity.ExpiresAt.AsTime().UnixMilli()}, nil
		}
	}
	return nil, errors.New("invalid cloud identity material")
}
