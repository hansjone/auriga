package main

import (
	"context"
	"io"
	"os"
)

// cloudWorkspace is display metadata for the already authorized network projection.
// A matching record is never evidence of a current grant, login or connection.
func (g *Gateway) networkWorkspaceLabels(ctx context.Context, rows []map[string]any, enabled bool) {
	clients := make([]map[string]any, 0)
	for _, row := range rows {
		delete(row, "cloudWorkspace")
		if !enabled || row["endpointType"] != "client" {
			continue
		}
		id, _ := row["id"].(string)
		account, _ := row["accountId"].(string)
		if cloudUUID.MatchString(id) && cloudUUID.MatchString(account) {
			clients = append(clients, row)
		}
	}
	if len(clients) == 0 || g.Cloud == nil || g.Cloud.root == "" || ctx.Err() != nil {
		return
	}
	tenant := g.Cfg.Access.TenantID()
	if !cloudUUID.MatchString(tenant) || !cloudRootAvailable(g.Cloud.root) {
		return
	}
	dir, err := os.Open(g.Cloud.root)
	if err != nil {
		return
	}
	// Read the registry at most once per list, inside the existing presence slot.
	// On overload or a missing registry the normal IAM representation still works.
	const maxEntries = 256
	names, err := dir.Readdirnames(maxEntries + 1)
	_ = dir.Close()
	if (err != nil && err != io.EOF) || len(names) > maxEntries {
		return
	}
	mains := make(map[string]bool)
	agents := make([]cloudAgent, 0, len(names))
	for _, id := range names {
		if ctx.Err() != nil {
			return
		}
		if !cloudUUID.MatchString(id) {
			continue
		}
		a, err := g.Cloud.readAgent(id, tenant)
		if err != nil {
			continue
		}
		mains[cloudNetworkDevice(a, "default")] = true
		agents = append(agents, a)
	}
	if len(agents) == 0 {
		return
	}
	// Bound the member comparisons. Do not derive workspace type from a name,
	// an administrator's query parameter or the presence of some other device.
	const maxComparisons = 65536
	matchMembers := len(clients) <= maxComparisons/len(agents)
	for _, row := range clients {
		if ctx.Err() != nil {
			return
		}
		id := row["id"].(string)
		if mains[id] {
			row["cloudWorkspace"] = "main"
			continue
		}
		if !matchMembers {
			continue
		}
		account := row["accountId"].(string)
		for _, a := range agents {
			if id == cloudNetworkDevice(a, account) {
				row["cloudWorkspace"] = "member"
				break
			}
		}
	}
}
