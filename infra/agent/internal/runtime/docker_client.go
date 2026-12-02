package runtime

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// EngineClient talks to the Docker / Podman Engine API over HTTP
// (unix socket, named pipe, or TCP). It never shells out to the docker CLI.
type EngineClient struct {
	HTTP    *http.Client
	BaseURL string // e.g. http://docker or http://127.0.0.1:2375
}

// DialEngine builds a client for host.
// host forms: unix:///var/run/docker.sock, npipe:////./pipe/docker_engine, tcp://host:2375, http://host:2375
func DialEngine(host string, timeout time.Duration) (*EngineClient, error) {
	if timeout <= 0 {
		timeout = 60 * time.Second
	}
	u, transport, err := engineTransport(host)
	if err != nil {
		return nil, err
	}
	return &EngineClient{
		HTTP: &http.Client{
			Transport: transport,
			Timeout:   timeout,
		},
		BaseURL: u,
	}, nil
}

func engineTransport(host string) (baseURL string, rt http.RoundTripper, err error) {
	if host == "" {
		host = defaultDockerHost()
	}
	switch {
	case strings.HasPrefix(host, "unix://"):
		path := strings.TrimPrefix(host, "unix://")
		return "http://docker", &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", path)
			},
		}, nil
	case strings.HasPrefix(host, "npipe://"):
		path := strings.TrimPrefix(host, "npipe://")
		return "http://docker", &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return dialNamedPipe(ctx, path)
			},
		}, nil
	case strings.HasPrefix(host, "tcp://"):
		u, e := url.Parse(host)
		if e != nil {
			return "", nil, e
		}
		return "http://" + u.Host, http.DefaultTransport, nil
	case strings.HasPrefix(host, "http://") || strings.HasPrefix(host, "https://"):
		u, e := url.Parse(host)
		if e != nil {
			return "", nil, e
		}
		return u.Scheme + "://" + u.Host, http.DefaultTransport, nil
	default:
		return "", nil, fmt.Errorf("docker: unsupported host %q", host)
	}
}

func (c *EngineClient) doJSON(ctx context.Context, method, path string, in any, wantStatuses ...int) (out []byte, status int, err error) {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return nil, 0, err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, body)
	if err != nil {
		return nil, 0, err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet && method != http.MethodHead {
		if scope, ok := ctx.Value(activationKey{}).(*activationScope); ok {
			completed, beginErr := scope.execution.BeginAction()
			if beginErr != nil {
				return nil, 0, beginErr
			}
			defer func() { completed(err == nil) }()
		}
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (8<<20)+1))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if len(raw) > 8<<20 {
		return nil, resp.StatusCode, fmt.Errorf("docker: response exceeds limit")
	}
	ok := len(wantStatuses) == 0
	for _, s := range wantStatuses {
		if resp.StatusCode == s {
			ok = true
			break
		}
	}
	if !ok {
		return raw, resp.StatusCode, fmt.Errorf("docker: %s %s: status %d: %s", method, path, resp.StatusCode, truncate(string(raw), 200))
	}
	return raw, resp.StatusCode, nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

func (c *EngineClient) Ping(ctx context.Context) error {
	_, _, err := c.doJSON(ctx, http.MethodGet, "/_ping", nil, http.StatusOK)
	return err
}

func (c *EngineClient) PullImage(ctx context.Context, image string) (err error) {
	q := url.Values{}
	repo, digest, ok := strings.Cut(image, "@")
	if !ok || !strings.HasPrefix(digest, "sha256:") {
		return fmt.Errorf("docker: image must be repo@sha256:…")
	}
	// Local registry / preloaded images: skip pull when the pinned digest is already present.
	if insp, err := c.ImageInspect(ctx, image); err == nil && imageHasRepoDigest(insp, image, digest) {
		return nil
	}
	q.Set("fromImage", repo)
	q.Set("tag", digest)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/images/create?"+q.Encode(), nil)
	if err != nil {
		return err
	}
	// Pulls use a long timeout independent of short Engine ops.
	client := *c.HTTP
	client.Timeout = 30 * time.Minute
	if scope, ok := ctx.Value(activationKey{}).(*activationScope); ok {
		completed, beginErr := scope.execution.BeginAction()
		if beginErr != nil {
			return beginErr
		}
		defer func() { completed(err == nil) }()
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("docker: pull %s: status %d", image, resp.StatusCode)
	}
	dec := json.NewDecoder(resp.Body)
	for {
		var msg map[string]any
		if err := dec.Decode(&msg); err != nil {
			if err == io.EOF {
				break
			}
			return fmt.Errorf("docker: pull stream: %w", err)
		}
		if errMsg, _ := msg["error"].(string); errMsg != "" {
			return fmt.Errorf("docker: pull: %s", errMsg)
		}
		if detail, ok := msg["errorDetail"].(map[string]any); ok {
			if m, _ := detail["message"].(string); m != "" {
				return fmt.Errorf("docker: pull: %s", m)
			}
		}
	}
	// Inspect the full repo@sha256:… reference. Manifest digest ≠ image config Id.
	insp, err := c.ImageInspect(ctx, image)
	if err != nil {
		return err
	}
	if !imageHasRepoDigest(insp, image, digest) {
		return fmt.Errorf("docker: pulled image missing digest %s", digest)
	}
	return nil
}

func (c *EngineClient) ImageInspect(ctx context.Context, nameOrDigest string) (map[string]any, error) {
	raw, status, err := c.doJSON(ctx, http.MethodGet, "/images/"+url.PathEscape(nameOrDigest)+"/json", nil, http.StatusOK, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil, fmt.Errorf("docker: image not found after pull")
	}
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// imageHasRepoDigest binds the exact manifest reference independently of the
// Engine image ID, which may be the verified config or single-platform manifest.
func imageHasRepoDigest(insp map[string]any, imageRef, wantDigest string) bool {
	if insp == nil || wantDigest == "" {
		return false
	}
	repos, _ := insp["RepoDigests"].([]any)
	for _, r := range repos {
		s, _ := r.(string)
		if s == imageRef {
			return true
		}
	}
	return false
}

type containerCreateResponse struct {
	ID string `json:"Id"`
}

var containerIDPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (c *EngineClient) ContainerCreate(ctx context.Context, name string, body any, platform ...string) (string, error) {
	path := "/containers/create"
	if name != "" {
		path += "?name=" + url.QueryEscape(name)
	}
	if len(platform) > 0 {
		q := url.Values{}
		q.Set("name", name)
		q.Set("platform", platform[0])
		path = "/containers/create?" + q.Encode()
	}
	raw, _, err := c.doJSON(ctx, http.MethodPost, path, body, http.StatusCreated, http.StatusOK)
	if err != nil {
		return "", err
	}
	var out containerCreateResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	if !containerIDPattern.MatchString(out.ID) {
		return "", fmt.Errorf("docker: create returned invalid container ID")
	}
	return out.ID, nil
}

func (c *EngineClient) ContainerStart(ctx context.Context, id string) error {
	_, _, err := c.doJSON(ctx, http.MethodPost, "/containers/"+id+"/start", nil, http.StatusNoContent, http.StatusOK, http.StatusNotModified)
	return err
}

// A 304 means another caller already started this container. Only Docker's
// definite transition from stopped to running can issue a new recovery proof.
func (c *EngineClient) startStoppedContainer(ctx context.Context, id string) error {
	_, _, err := c.doJSON(ctx, http.MethodPost, "/containers/"+id+"/start", nil, http.StatusNoContent)
	return err
}

func (c *EngineClient) ContainerStop(ctx context.Context, id string, timeoutSec int) error {
	path := fmt.Sprintf("/containers/%s/stop?t=%d", id, timeoutSec)
	_, status, err := c.doJSON(ctx, http.MethodPost, path, nil, http.StatusNoContent, http.StatusOK, http.StatusNotModified, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil
	}
	return err
}

func (c *EngineClient) ContainerRemove(ctx context.Context, id string, force bool) error {
	return c.containerRemove(ctx, id, force, true)
}

func (c *EngineClient) containerRemove(ctx context.Context, id string, force, removeVolumes bool) error {
	path := fmt.Sprintf("/containers/%s?v=%t", id, removeVolumes)
	if force {
		path += "&force=true"
	}
	_, status, err := c.doJSON(ctx, http.MethodDelete, path, nil, http.StatusNoContent, http.StatusOK, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil
	}
	return err
}

func (c *EngineClient) ContainerInspect(ctx context.Context, id string) (map[string]any, error) {
	raw, status, err := c.doJSON(ctx, http.MethodGet, "/containers/"+id+"/json", nil, http.StatusOK, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *EngineClient) ContainerStats(ctx context.Context, id string) (map[string]any, error) {
	raw, status, err := c.doJSON(ctx, http.MethodGet, "/containers/"+id+"/stats?stream=false", nil, http.StatusOK, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *EngineClient) ContainerList(ctx context.Context, all bool, filters map[string][]string) ([]map[string]any, error) {
	q := url.Values{}
	if all {
		q.Set("all", "true")
	}
	if len(filters) > 0 {
		fb, _ := json.Marshal(filters)
		q.Set("filters", string(fb))
	}
	raw, _, err := c.doJSON(ctx, http.MethodGet, "/containers/json?"+q.Encode(), nil, http.StatusOK)
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (c *EngineClient) NetworkCreate(ctx context.Context, name string, internal bool, labels map[string]string) (string, error) {
	body := map[string]any{
		"Name":           name,
		"Internal":       internal,
		"Labels":         labels,
		"Driver":         "bridge",
		"CheckDuplicate": true,
	}
	raw, status, err := c.doJSON(ctx, http.MethodPost, "/networks/create", body, http.StatusCreated, http.StatusOK, http.StatusConflict)
	if status == http.StatusConflict {
		n, inspectErr := c.NetworkInspect(ctx, name)
		if inspectErr != nil {
			return "", inspectErr
		}
		if n == nil || n.Name != name || n.Internal != internal || n.Driver != "bridge" {
			return "", fmt.Errorf("docker: existing network does not match isolation policy")
		}
		for k, want := range labels {
			if n.Labels[k] != want {
				return "", fmt.Errorf("docker: existing network ownership mismatch")
			}
		}
		return name, nil
	}
	if err != nil {
		return "", err
	}
	var out struct {
		ID string `json:"Id"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	if out.ID == "" {
		return "", fmt.Errorf("docker: network create returned no ID")
	}
	return out.ID, nil
}

func (c *EngineClient) NetworkRemove(ctx context.Context, idOrName string) error {
	_, status, err := c.doJSON(ctx, http.MethodDelete, "/networks/"+idOrName, nil, http.StatusNoContent, http.StatusOK, http.StatusNotFound)
	if status == http.StatusNotFound {
		return nil
	}
	return err
}
