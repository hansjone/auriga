package main

import (
	"context"
	"net/http"
	"net/netip"
	"slices"
	"strings"

	"golang.org/x/net/publicsuffix"
)

// cloudSite is the browser-facing pair for a single accepted entry. The
// installed listeners, session audience and same-origin write checks do not
// change. A zero value keeps the installation's original entry behaviour.
type cloudSite struct {
	portal, admin string
}

// The presentation origin was selected by linkOrigin after checking the
// connection peer. Restrict path-mode aliases to an explicit HTTPS pair on
// the same site and port, with the same admin. convention as invitations.
func (c *Config) cloudSite(role, presentation string) cloudSite {
	if !c.Access.Valid() || c.Access.Mode() != "ip" || c.Access.InstanceParentDomain() != "" || len(c.LinkTrustedProxies) == 0 {
		return cloudSite{}
	}
	authority, ok := strings.CutPrefix(presentation, "https://")
	if !ok {
		return cloudSite{}
	}
	switch role {
	case "admin":
		authority, ok = strings.CutPrefix(authority, "admin.")
		if !ok {
			return cloudSite{}
		}
	case "portal":
	default:
		return cloudSite{}
	}
	pair := cloudSite{portal: "https://" + authority, admin: "https://admin." + authority}
	if !slices.Contains(c.LinkOrigins, pair.portal) || !slices.Contains(c.LinkOrigins, pair.admin) {
		return cloudSite{}
	}
	host, _, err := parseAuthority(authority, "https")
	if err != nil {
		return cloudSite{}
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return cloudSite{}
	}
	site, err := publicsuffix.EffectiveTLDPlusOne(host)
	other, adminErr := publicsuffix.EffectiveTLDPlusOne("admin." + host)
	if err != nil || adminErr != nil || site != other {
		return cloudSite{}
	}
	return pair
}

func requestCloudSite(ctx context.Context) cloudSite {
	entry, _ := ctx.Value(accessEntryKey{}).(accessEntry)
	return entry.cloudSite
}

func (g *Gateway) cloudOrigins(site cloudSite) cloudSite {
	if site.portal != "" {
		return site
	}
	p, a := g.Cfg.Access.PortalOrigin(), g.Cfg.Access.AdminOrigin()
	return cloudSite{portal: p.Scheme + "://" + originAuthority(p), admin: a.Scheme + "://" + originAuthority(a)}
}

func (s cloudSite) origin(role string) string {
	if role == "admin" {
		return s.admin
	}
	return s.portal
}

// The SPA metadata object belongs to the server. Do not overwrite it when
// parallel requests arrive through different registered sites.
func (m *cloudEntryMetadata) forRequest(r *http.Request) *cloudEntryMetadata {
	site := requestCloudSite(r.Context())
	if m == nil || site.portal == "" {
		return m
	}
	copy := *m
	copy.portalOrigin = site.portal
	return &copy
}

func (g *Gateway) cloudReturn(a *cloudAccess) string {
	pair := g.cloudOrigins(a.site)
	if a.audience == "admin" {
		return pair.admin + "/runtime/agents?instanceId=" + a.agent.InstanceID
	}
	return pair.portal + "/"
}
