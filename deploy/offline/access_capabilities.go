package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type accessCapabilitiesReport struct {
	Mode             string
	PortalScheme     string
	CollabConfigured bool
}

func accessCapabilities(s state) accessCapabilitiesReport {
	report := accessCapabilitiesReport{
		Mode:         "unknown",
		PortalScheme: "unknown",
	}

	accessPath := strings.TrimSpace(s.Access)
	if accessPath == "" && s.Data != "" {
		accessPath = filepath.Join(s.Data, "config/materials/access.json")
	}
	if accessPath != "" {
		var access struct {
			Mode         string `json:"mode"`
			PortalOrigin struct {
				Scheme string `json:"scheme"`
			} `json:"portalOrigin"`
		}
		if err := readJSONLoose(accessPath, &access); err == nil {
			if m := strings.TrimSpace(access.Mode); m != "" {
				report.Mode = m
			}
			if sc := strings.ToLower(strings.TrimSpace(access.PortalOrigin.Scheme)); sc != "" {
				report.PortalScheme = sc
			}
		}
	}

	if s.Data != "" {
		receipt, err := os.Lstat(filepath.Join(s.Data, "config/collab-source/activation.receipt"))
		report.CollabConfigured = err == nil && receipt.Mode().IsRegular() && receipt.Size() > 0
	}
	return report
}

func (r accessCapabilitiesReport) DoctorLine() string {
	if !r.CollabConfigured {
		return "WARN " + r.StatusLine()
	}
	return "PASS " + r.StatusLine()
}

func (r accessCapabilitiesReport) StatusLine() string {
	collab := "未发现激活回执"
	if r.CollabConfigured {
		collab = "已找到激活回执"
	}
	return fmt.Sprintf("访问形态 mode=%s portal=%s，collab 消息网络%s", r.Mode, r.PortalScheme, collab)
}
