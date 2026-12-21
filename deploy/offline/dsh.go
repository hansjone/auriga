package main

import (
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

const dshHelp = `用法：./auriga dsh deploy --data <目录> --id <UUID> --tenant <UUID> --name <显示名> --image <本地镜像>
      ./auriga dsh link --data <目录> --identity-keys <公开 JWKS 绝对路径> [--ca-cert <站点 CA PEM 绝对路径>]
      ./auriga dsh link --data <目录> --site <已初始化的平台数据根> [--ca-cert <站点 CA PEM 绝对路径>]
      ./auriga dsh list --data <目录>
      ./auriga dsh status|logs|start|stop|restart|rollback --data <目录> --id <UUID>
      ./auriga dsh upgrade --data <目录> --id <UUID> --image <本地镜像>
独立运维云端 DSH，要求 Linux amd64 和 root 权限。除 link 外，需本机 Docker Compose 2.29+。运行器账户不可执行。
  --data    独立的规范绝对路径，直接使用该目录。首次部署或绑定用新目录或 root 的 0700 空目录。
  --id      实例的小写规范 UUID。--tenant 为租户的小写规范 UUID。--name 为 1 至 128 个可打印字符。
  --image   已验签并加载到本机的云端镜像，使用 docker image inspect 的 .Id（sha256:…）
            或 仓库@sha256:…，不接受标签。不会自动拉取、升级或回滚，请保留旧版镜像。
  deploy    同一实例只允许以相同参数重试。更换镜像用 upgrade，包括首次部署未成功的情况。
  link      可在部署前后绑定同一平台，只接受 config/materials/identity-keys.json 的公开密钥。
            --identity-keys 只绑定公钥。改用 --site 可同时登记到同宿主平台，下一次平台编排时生效。
            --ca-cert 可选，同步现场私有 HTTPS 根 CA（仅公开 CERTIFICATE PEM）供容器自动信任。
            不调用 Docker，不重启实例，不授予访问权限。只允许同一组公钥重试。
  rollback  切回上一版，换版未成功时恢复最近一次成功版本。只切镜像，不还原数据。
  logs      显示最近 100 行原始日志，可能含敏感信息，请勿直接分享。
其余命令成功时输出 JSON。健康仅代表运行时可达，仍须单独验证登录和业务功能。
`

type dshOptions struct{ action, data, id, tenant, name, image, identityKeys, site, caCert string }

type dshAgent struct {
	SchemaVersion int    `json:"schemaVersion"`
	InstanceID    string `json:"instanceId"`
	TenantID      string `json:"tenantId"`
	Name          string `json:"name"`
}

type dshImage struct {
	Ref string `json:"ref"`
	ID  string `json:"id"`
}

type dshState struct {
	dshAgent
	Data           string    `json:"data"`
	Owner          string    `json:"owner"`
	Current        *dshImage `json:"current"`
	Previous       *dshImage `json:"previous,omitempty"`
	Pending        *dshImage `json:"pending,omitempty"`
	releaseMissing bool      // 私有登记已确认，但公开版本文件尚未发布。只用于本次对账。
}

func (s dshState) deploymentID() string {
	return sha256Hex([]byte("auriga.cloud.v1:" + s.Owner))
}

func (s dshState) project() string {
	return "auriga-dsh-" + strings.ReplaceAll(s.InstanceID, "-", "") + "-" + s.Owner[:10]
}

var dshDataPath = regexp.MustCompile(`^/[\pL\pM\pN_./-]+$`)
var dshRepoPart = regexp.MustCompile(`^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$`)

func validDSHImageID(id string) bool {
	digest, ok := strings.CutPrefix(id, "sha256:")
	return ok && hex64.MatchString(digest)
}

func validDSHRef(ref string) bool {
	repo, id, hasRepo := strings.Cut(ref, "@")
	if !hasRepo {
		return validDSHImageID(ref)
	}
	if len(repo) > 255 || !validDSHImageID(id) {
		return false
	}
	if registry, rest, ok := strings.Cut(repo, "/"); ok && strings.ContainsAny(registry, ":.") {
		if checkRegistry(registry) != nil {
			return false
		}
		repo = rest
	}
	for part := range strings.SplitSeq(repo, "/") {
		if !dshRepoPart.MatchString(part) {
			return false
		}
	}
	return true
}

func (im dshImage) valid() bool {
	return validDSHImageID(im.ID) && validDSHRef(im.Ref) && (strings.Contains(im.Ref, "@") || im.Ref == im.ID)
}

func validDSHName(name string) bool {
	return name != "" && utf8.ValidString(name) && utf8.RuneCountInString(name) <= 128 &&
		strings.TrimSpace(name) == name && !strings.HasPrefix(name, "-") &&
		strings.IndexFunc(name, func(r rune) bool { return !unicode.IsPrint(r) }) < 0
}

func parseDSH(args []string) (dshOptions, error) {
	var o dshOptions
	if len(args) == 0 {
		return o, errors.New("缺少 dsh 子命令，请运行 ./auriga dsh --help")
	}
	o.action = args[0]
	required := map[string]*string{"--data": &o.data, "--id": &o.id}
	switch o.action {
	case "list":
		delete(required, "--id")
	case "link":
		delete(required, "--id")
		required["--identity-keys"] = &o.identityKeys
		required["--site"] = &o.site
		required["--ca-cert"] = &o.caCert
	case "deploy":
		required["--tenant"], required["--name"], required["--image"] = &o.tenant, &o.name, &o.image
	case "upgrade":
		required["--image"] = &o.image
	case "status", "logs", "start", "stop", "restart", "rollback":
	default:
		return o, fmt.Errorf("未知 dsh 子命令 %q，请运行 ./auriga dsh --help", o.action)
	}
	for i := 1; i < len(args); i++ {
		key, value, inline := strings.Cut(args[i], "=")
		dst, ok := required[key]
		if !ok || *dst != "" {
			return o, fmt.Errorf("dsh %s 不接受多余或重复参数 %q", o.action, key)
		}
		if !inline && i+1 < len(args) {
			i++
			value = args[i]
		}
		if value == "" || strings.HasPrefix(value, "-") {
			return o, fmt.Errorf("%s 缺少有效参数值", key)
		}
		*dst = value
	}
	if o.action == "link" {
		if (o.site == "") == (o.identityKeys == "") {
			return o, errors.New("dsh link 需要在 --identity-keys 和 --site 中选择一个")
		}
		delete(required, "--identity-keys")
		delete(required, "--site")
		delete(required, "--ca-cert")
	}
	for key, dst := range required {
		if *dst == "" {
			return o, fmt.Errorf("dsh %s 缺少 %s", o.action, key)
		}
	}
	if !dshDataPath.MatchString(o.data) || path.Clean(o.data) != o.data || o.data == "/" {
		return o, errors.New("--data 须为独立的规范绝对路径，仅允许文字、数字和 /._-")
	}
	if o.site != "" && (!dshDataPath.MatchString(o.site) || path.Clean(o.site) != o.site ||
		strings.Count(o.site, "/") < 3 || !strings.HasPrefix(path.Base(o.site), "auriga-") ||
		strings.Contains(o.site, "..") || strings.HasPrefix(o.site+"/", o.data+"/") || strings.HasPrefix(o.data+"/", o.site+"/")) {
		return o, errors.New("--site 须为已初始化的 auriga-* 平台数据根的规范绝对路径，不可与 --data 重叠")
	}
	if o.identityKeys != "" && (!path.IsAbs(o.identityKeys) || path.Clean(o.identityKeys) != o.identityKeys ||
		o.identityKeys == "/" || !utf8.ValidString(o.identityKeys) || strings.ContainsAny(o.identityKeys, "\\\x00\r\n")) {
		return o, errors.New("--identity-keys 须为公开 JWKS 文件的规范绝对路径")
	}
	if o.caCert != "" && (!path.IsAbs(o.caCert) || path.Clean(o.caCert) != o.caCert ||
		o.caCert == "/" || !utf8.ValidString(o.caCert) || strings.ContainsAny(o.caCert, "\\\x00\r\n")) {
		return o, errors.New("--ca-cert 须为公开 CA PEM 文件的规范绝对路径")
	}
	if o.id != "" && !desktopTenant.MatchString(o.id) || o.tenant != "" && !desktopTenant.MatchString(o.tenant) {
		return o, errors.New("--id 和 --tenant 须为小写规范 UUID")
	}
	if o.name != "" && !validDSHName(o.name) {
		return o, errors.New("--name 须为 1 至 128 个可打印字符，首尾不能是空白")
	}
	if o.image != "" && !validDSHRef(o.image) {
		return o, errors.New("--image 只接受完整 sha256:… 或 仓库@sha256:…，不接受镜像标签")
	}
	return o, nil
}
