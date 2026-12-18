package main

import (
	"bytes"
	"fmt"
	"maps"
	"slices"

	"golang.org/x/net/html"
)

type sharedPortalPlacement struct {
	parentDomain     string
	portalOrigin     string
	incompatibleSite bool
}

// Both static login shells and UAC-generated pages must select the same
// entry. An explicit cloud directory supersedes legacy auto-placement.
func injectInstanceEntry(raw []byte, cloud, shared *sharedPortalPlacement) ([]byte, error) {
	if cloud != nil {
		mode := "1"
		if cloud.incompatibleSite {
			mode = "incompatible-site"
		}
		return injectEntryMetadata(raw, map[string]string{
			"auriga-cloud-agents":           mode,
			"auriga-cloud-portal-origin":    cloud.portalOrigin,
			"auriga-instance-parent-domain": cloud.parentDomain,
		})
	}
	if shared != nil {
		return injectPlacementOrigins(raw, shared.parentDomain, shared.portalOrigin)
	}
	return raw, nil
}

// Values come only from the validated installation and enabled server adapter.
// Query strings, browser headers, and pre-existing HTML never choose them.
func injectSharedPlacementMetadata(raw []byte, parent string) ([]byte, error) {
	return injectPlacementOrigins(raw, parent, "")
}

func injectPlacementOrigins(raw []byte, parent, portal string) ([]byte, error) {
	return injectEntryMetadata(raw, map[string]string{
		"auriga-shared-placement-enabled": "true",
		"auriga-instance-parent-domain":   parent,
		"auriga-placement-portal-origin":  portal,
	})
}

func injectEntryMetadata(raw []byte, values map[string]string) ([]byte, error) {
	document, err := html.Parse(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	var head *html.Node
	found := map[string]*html.Node{}
	ambiguous := false
	var visit func(*html.Node)
	visit = func(node *html.Node) {
		if node.Type == html.ElementNode && node.Data == "head" {
			head = node
		}
		if node.Type == html.ElementNode && node.Data == "meta" {
			for _, attribute := range node.Attr {
				if attribute.Key == "name" {
					if _, controlled := values[attribute.Val]; controlled {
						if found[attribute.Val] != nil {
							ambiguous = true
						}
						found[attribute.Val] = node
					}
				}
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			visit(child)
		}
	}
	visit(document)
	if head == nil || ambiguous {
		return nil, fmt.Errorf("ambiguous shared placement metadata")
	}
	// Stable order also makes the generated static shell straightforward to inspect.
	for _, name := range slices.Sorted(maps.Keys(values)) {
		tag := found[name]
		if tag == nil {
			tag = &html.Node{Type: html.ElementNode, Data: "meta"}
			head.AppendChild(tag)
		}
		tag.Attr = []html.Attribute{{Key: "name", Val: name}, {Key: "content", Val: values[name]}}
	}
	var output bytes.Buffer
	if err := html.Render(&output, document); err != nil {
		return nil, err
	}
	return output.Bytes(), nil
}
