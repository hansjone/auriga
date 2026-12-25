package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	workspacev1 "github.com/hansjone/auriga/infra/gen/auriga/workspace/v1"
	"golang.org/x/net/publicsuffix"
)

// Edge sees only --data/access mounted read-only. It has no client home,
// deployment state, Compose configuration or access to the Docker daemon.
type cloudAgent struct {
	InstanceID   string
	TenantID     string
	Name         string
	DeploymentID string
	ImageID      string
	Socket       string
}

type cloudCard struct {
	InstanceID      string   `json:"instanceId"`
	Name            string   `json:"name"`
	NetworkDeviceID string   `json:"networkDeviceId,omitempty"`
	DeploymentName  string   `json:"deploymentName,omitempty"`
	NameVersion     string   `json:"nameVersion,omitempty"`
	Mode            string   `json:"mode"`
	Status          string   `json:"status"`
	AccessVersion   string   `json:"accessVersion"`
	ImageID         string   `json:"imageId,omitempty"`
	MemberID        string   `json:"memberId,omitempty"`
	AllUsers        bool     `json:"allUsers,omitempty"`
	SharedMemberIDs []string `json:"sharedMemberIds,omitempty"`
}

func cloudRootAvailable(root string) bool {
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm()&0022 != 0) {
		return false
	}
	// Opening the directory itself only requires read access. Resolving a
	// literal dot also checks search permission, without enumerating agents.
	dir, err := os.Open(root + string(os.PathSeparator) + ".")
	if err != nil {
		return false
	}
	return dir.Close() == nil
}

func (g *Gateway) configureCloudAgents(mode string, rpc *iamRPC) error {
	// A new installation has an authenticated directory before any DSH
	// registration. An explicitly linked site must have its actual mount.
	root := ""
	switch mode {
	case "", "0":
	case "1":
		root = "/run/auriga-cloud"
		if runtime.GOOS != "linux" || g.Signer == nil || !cloudRootAvailable(root) {
			return errCloudUnavailable
		}
	default:
		return errCloudUnavailable
	}
	if !g.Cfg.Access.Valid() || rpc == nil {
		return errCloudUnavailable
	}
	g.Cloud = &cloudGateway{root: root, tickets: NewMemoryTicketStore(), authority: workspacev1.NewCloudDshServiceClient(rpc.conn), sessionContext: rpc.sessionContext, runtime: newCloudBridge(g)}
	for _, h := range []http.Handler{g.portalStatic, g.adminStatic} {
		if site, ok := h.(*spaFileServer); ok {
			site.cloudPortal = g.cloudEntry()
		}
	}
	return nil
}

func (g *Gateway) cloudEntry() *cloudEntryMetadata {
	if g.Cloud == nil {
		return nil
	}
	portal := g.Cfg.Access.PortalOrigin()
	return &cloudEntryMetadata{parentDomain: g.Cfg.Access.InstanceParentDomain(), portalOrigin: portal.Scheme + "://" + originAuthority(portal), incompatibleSite: !g.cloudSameSite()}
}

// The credentialed exchange and the following navigation both depend on
// schemeful same-site cookies. Compare registrable domains including private
// suffixes. Other platform functions remain available on incompatible sites.
func (g *Gateway) cloudSameSite() bool {
	access := g.Cfg.Access
	if !access.Valid() {
		return false
	}
	if access.Mode() == "ip" {
		// The validated IP pair already shares a scheme and IPv4 address.
		return true
	}
	p, a := access.PortalOrigin(), access.AdminOrigin()
	if p.Scheme != a.Scheme {
		return false
	}
	site, err := publicsuffix.EffectiveTLDPlusOne(p.Host)
	if err != nil {
		return false
	}
	for _, host := range []string{a.Host, "instance." + access.InstanceParentDomain()} {
		other, err := publicsuffix.EffectiveTLDPlusOne(host)
		if err != nil || site != other {
			return false
		}
	}
	return true
}

// Read only the two small, root-owned records published by the CLI. Never
// walk the writable socket subdirectory or accept filesystem paths from JSON.
func cloudRecord(file string, dst any) error {
	info, err := os.Lstat(file)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0022 != 0) || info.Size() > 4096 {
		return errCloudUnavailable
	}
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	raw, err := io.ReadAll(io.LimitReader(f, 4097))
	if err != nil || len(raw) > 4096 || !utf8.Valid(raw) {
		return errCloudUnavailable
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(new(any)) != io.EOF {
		return errCloudUnavailable
	}
	canonical, err := json.Marshal(dst)
	if err != nil || !bytes.Equal(bytes.TrimSpace(raw), canonical) {
		return errCloudUnavailable
	}
	return nil
}
func (c *cloudGateway) readAgent(id, tenant string) (cloudAgent, error) {
	var a cloudAgent
	if c.root == "" || !cloudUUID.MatchString(id) {
		return a, errCloudMissing
	}
	if !cloudRootAvailable(c.root) {
		return a, errCloudUnavailable
	}
	dir := filepath.Join(c.root, id)
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return a, errCloudMissing
	}
	if err != nil || !info.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm()&0022 != 0) {
		return a, errCloudUnavailable
	}
	var meta struct {
		SchemaVersion int    `json:"schemaVersion"`
		InstanceID    string `json:"instanceId"`
		TenantID      string `json:"tenantId"`
		Name          string `json:"name"`
	}
	if err := cloudRecord(filepath.Join(dir, "agent.json"), &meta); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return a, errCloudMissing
		}
		return a, errCloudUnavailable
	}
	if meta.SchemaVersion != 1 || meta.InstanceID != id || !cloudUUID.MatchString(meta.TenantID) || meta.Name == "" || strings.TrimSpace(meta.Name) != meta.Name || utf8.RuneCountInString(meta.Name) > 128 || strings.IndexFunc(meta.Name, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return a, errCloudUnavailable
	}
	if meta.TenantID != tenant {
		return a, errCloudMissing
	}
	var rel struct {
		SchemaVersion int    `json:"schemaVersion"`
		DeploymentID  string `json:"deploymentId"`
		ImageID       string `json:"imageId"`
	}
	if err := cloudRecord(filepath.Join(dir, "release.json"), &rel); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return a, errCloudMissing
		}
		return a, errCloudUnavailable
	}
	if rel.SchemaVersion != 1 || !cloudHash.MatchString(rel.DeploymentID) || !strings.HasPrefix(rel.ImageID, "sha256:") || !cloudHash.MatchString(rel.ImageID[7:]) {
		return a, errCloudUnavailable
	}
	return cloudAgent{id, tenant, meta.Name, rel.DeploymentID, rel.ImageID, filepath.Join(dir, "socket", "gateway.sock")}, nil
}

func (c *cloudGateway) list(ctx context.Context, s *Session) ([]cloudCard, error) {
	call, cancel, err := c.rpc(ctx, s)
	if err != nil {
		return nil, err
	}
	reply, err := c.authority.ListAccess(call, &workspacev1.ListAccessRequest{Actor: cloudActor(s)})
	cancel()
	if err != nil {
		return nil, err
	}
	if reply == nil {
		return nil, errCloudUnavailable
	}
	grants := map[string]*workspacev1.CloudGrant{}
	ids := []string{}
	for _, grant := range reply.Grants {
		if !validCloudGrant(s, grant) {
			return nil, errCloudUnavailable
		}
		key := grant.Target.InstanceId + grant.Target.DeploymentId
		if grants[key] != nil {
			return nil, errCloudUnavailable
		}
		grants[key] = grant
		if s.Audience == "portal" {
			ids = append(ids, grant.Target.InstanceId)
		}
	}
	// An unlinked site still requires authorization for both audiences.
	if c.root == "" {
		return []cloudCard{}, nil
	}
	if !cloudRootAvailable(c.root) {
		return nil, errCloudUnavailable
	}
	if s.Audience == "admin" {
		entries, err := os.ReadDir(c.root)
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			if cloudUUID.MatchString(e.Name()) {
				ids = append(ids, e.Name())
			}
		}
	}
	cards := make([]cloudCard, 0, len(ids))
	agents := make([]cloudAgent, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		a, err := c.readAgent(id, s.TenantID)
		if errors.Is(err, errCloudMissing) {
			continue
		}
		if err != nil {
			return nil, err
		}
		current := grants[id+a.DeploymentID]
		if s.Audience == "portal" && current == nil {
			continue
		}
		card := cloudCard{InstanceID: id, Mode: "unpublished", Status: "unavailable", AccessVersion: a.version(current.GetRevision())}
		if current.GetMultiUser() {
			card.Mode = "shared"
		} else if current.GetMemberId() != "" {
			card.Mode = "personal"
		}
		card.Name = cloudDisplayName(a.Name, current.GetDisplayName(), card.Mode)
		if s.Audience == "admin" {
			card.NetworkDeviceID = cloudNetworkDevice(a, "default")
			card.DeploymentName = a.Name
			card.NameVersion = a.nameVersion(current.GetNameRevision())
			card.ImageID = a.ImageID
			card.MemberID = current.GetMemberId()
			card.AllUsers = current.GetAllUsers()
			card.SharedMemberIDs = current.GetSharedMemberIds()
		}
		cards = append(cards, card)
		agents = append(agents, a)
	}
	// A stopped or unreachable client must not block the whole list.
	probeCtx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	var wg sync.WaitGroup
	jobs := make(chan int)
	for range min(8, len(agents)) {
		wg.Go(func() {
			for i := range jobs {
				if c.runtime.probe(probeCtx, agents[i]).available(s.Audience, cards[i].Mode == "shared") {
					cards[i].Status = "ready"
				}
			}
		})
	}
	for i := range agents {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	sort.Slice(cards, func(i, j int) bool {
		if cards[i].Name == cards[j].Name {
			return cards[i].InstanceID < cards[j].InstanceID
		}
		return cards[i].Name < cards[j].Name
	})
	return cards, nil
}
