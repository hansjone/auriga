package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"regexp"
	"strings"
)

var cloudAgentRoot = regexp.MustCompile(`^/[\pL\pM\pN_./-]+$`)

// 只有宿主 root 的 dsh link --site 会登记这个路径。installer 只验证本次站点的
// 登记和原始公开公钥，无需挂宿主 DSH 私有目录，也不接收外部指定的挂载源。
func nasCloudAgents(args []string, out io.Writer) error {
	refused := errors.New("invalid or foreign cloud agent registration")
	if len(args) != 1 {
		return refused
	}
	site := args[0]
	config := filepath.Join(site, "config")
	if !cloudAgentRoot.MatchString(site) || !strings.HasPrefix(filepath.Base(site), "auriga-") || strings.Count(site, "/") < 3 ||
		checkNASCollabParent(site) != nil || sharedRoleDirectory(site, 0, 0755) != nil || sharedRoleDirectory(config, 0, 0755) != nil {
		return refused
	}
	marker, err := sharedRoleReadLeaf(filepath.Join(site, ".auriga-initialized"), 0, 0644, 16<<10)
	if err != nil || !bytes.Contains(marker, []byte("\ndata_root="+site+"\n")) {
		return refused
	}
	raw, err := sharedRoleReadLeaf(filepath.Join(config, "cloud-agents.json"), 0, 0600, 16<<10)
	if err != nil {
		return refused
	}
	var record struct {
		SchemaVersion int    `json:"schemaVersion"`
		SiteRoot      string `json:"siteRoot"`
		DSHRoot       string `json:"dshRoot"`
		KeysSHA       string `json:"identityKeysSha256"`
	}
	if err := json.Unmarshal(raw, &record); err != nil {
		return refused
	}
	canonical, err := json.Marshal(record)
	data := record.DSHRoot
	if err != nil || !bytes.Equal(raw, append(canonical, '\n')) || record.SchemaVersion != 1 || record.SiteRoot != site ||
		!cloudAgentRoot.MatchString(data) || data == "/" || filepath.Clean(data) != data ||
		strings.HasPrefix(site+"/", data+"/") || strings.HasPrefix(data+"/", site+"/") {
		return refused
	}
	keys, err := sharedBasePublic(filepath.Join(config, "materials"), "identity-keys.json")
	if err != nil || len(keys) > 16<<10 {
		return refused
	}
	sum := sha256.Sum256(keys)
	if record.KeysSHA != hex.EncodeToString(sum[:]) {
		return refused
	}
	_, err = io.WriteString(out, data)
	return err
}
