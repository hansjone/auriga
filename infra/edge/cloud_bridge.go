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
	Ready  bool   `json:"ready"`
	Cookie string `json:"cookie"`
	Port   int    `json:"port"`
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
	InstanceID   string   `json:"instanceId"`
	TenantID     string   `json:"tenantId"`
	DeploymentID string   `json:"deploymentId"`
	ImageID      string   `json:"imageId"`
	Challenge    string   `json:"challenge"`
	Keys         []string `json:"keys"`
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
func (c *cloudBridge) hello(ctx context.Context, a cloudAgent) (net.Conn, *bufio.Reader, string, error) {
	probe, stop := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer stop()
	conn, err := c.dial(probe, a.Socket)
	if err != nil {
		return nil, nil, "", errCloudUnavailable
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
				return conn, reader, hello.Challenge, nil
			}
		}
	}
	_ = conn.Close()
	return nil, nil, "", errCloudUnavailable
}

func (c *cloudBridge) ready(ctx context.Context, a cloudAgent) bool {
	conn, _, _, err := c.hello(ctx, a)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func (c *cloudBridge) handshake(ctx context.Context, b *InstBinding, a cloudAgent, op, nonce string) (net.Conn, *bufio.Reader, *cloudNative, error) {
	if op == "CATALOG" && (b.cloud.audience != "portal" || !cloudHash.MatchString(nonce)) || op != "CATALOG" && nonce != "" {
		return nil, nil, nil, errCloudDenied
	}
	conn, reader, challenge, err := c.hello(ctx, a)
	if err != nil {
		return nil, nil, nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = conn.Close()
		}
	}()
	wait := 5 * time.Second
	if op == "LEASE" {
		wait = 40 * time.Second
	}
	_ = conn.SetDeadline(time.Now().Add(wait))
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	revision := b.cloud.revision
	if b.cloud.audience == "admin" {
		revision = 0
	}
	path := fmt.Sprintf("/%s/%s/%d", challenge, b.InstanceID, revision)
	if op == "CATALOG" {
		path += "/" + nonce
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
	if op == "LEASE" && b.cloud.audience == "portal" && c.gw.resourceURL != nil {
		frame["catalog"] = "v1"
	}
	if json.NewEncoder(conn).Encode(frame) != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	var reply cloudNative
	if readCloudLine(reader, &reply) != nil || !reply.Ready || ctx.Err() != nil {
		return nil, nil, nil, errCloudUnavailable
	}
	if op == "PROXY" {
		cookies, e := http.ParseCookie(reply.Cookie)
		if e != nil || len(cookies) != 1 || !strings.HasPrefix(cookies[0].Name, "dsh-auth-") || cookies[0].Value == "" || cookies[0].String() != reply.Cookie || reader.Buffered() != 0 || reply.Port < 1024 || reply.Port > 65535 {
			return nil, nil, nil, errCloudUnavailable
		}
	}
	if conn.SetDeadline(time.Time{}) != nil {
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
	conn, reader, _, err := c.handshake(ctx, b, a, "LEASE", "")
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
		for {
			var req struct {
				Request string `json:"request"`
				Catalog string `json:"catalog"`
			}
			if readCloudLine(reader, &req) != nil || b.cloud.audience != "portal" {
				return
			}
			if req.Catalog != "" {
				if req.Request != "" || !cloudHash.MatchString(req.Catalog) || c.gw.resourceURL == nil {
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
			if !cloudHash.MatchString(req.Request) {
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
