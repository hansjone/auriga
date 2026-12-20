# Edge 接入网关

`infra/edge` 提供门户、管理台和云端客户端的统一入口。进程名为 `auriga-edge`。

IP1 增加受信入口模式：`--access-config <access.json>`（或基础配置 `accessConfigFile`、
`AURIGA_EDGE_ACCESS_CONFIG`）通过正式 `deploymentconfig.Load` 校验安装配置，再一次性绑定
portal/admin/instanceControl 三个独立 socket；任何一个失败都关闭此前绑定。开启后旧 listen、
host、secureCookies、trustedProxies 环境值不能覆盖安装身份。下文旧单 listener 配置仅适用于未启用此模式。

基础配置仍提供 upstream、静态目录、NATS、PKI。direct 根据实际 TLS 选择传输；HTTPS listener
使用现 `tls.certFile/keyFile`。trusted_proxy 的 portal/admin 强制实际 TLS+mTLS，额外固定
`proxyTLS.caFile` 与 `proxyTLS.identityUri`，同时校已验证证书的唯一 URI SAN 和实际 TCP peer CIDR；
Forwarded/X-Forwarded 不能决定角色、scheme 或租户。内控监听器只提供签名面板的公开静态文件，其余路由返回 404。

NAS 生成的 JSON 强制 `instanceControlIngress.denyLocalIPv4`，列出本安装的 LAN IPv4；该字段没有环境覆盖。启用时要求经验证的 wildcard 内控 listener、非空且不重复的规范 IPv4，并在任何服务绑定前核每个 LAN IP 在当前网络命名空间中唯一归属一个 UP 接口；不同活跃接口的 IPv4 直连前缀重叠则拒绝。

内控 Accept 使用内核 TCP 的本地／对端地址，统一 IPv4 映射，要求本地端口精确且目标仍是唯一非 LAN、非 loopback 接口的本机 IPv4；peer 必须属于该目标的同一直连私有前缀。LAN 接口上的目标、外部可路由源（包括经 LAN 投递到组件或实例私有目标）、IPv6、未知或多义上下文都在 HTTP／IAM 前关闭。每个新连接读取两次实际接口快照，只有一致且都通过才允许；动态 Docker 桥的新增无需重启，接口／地址删除、LAN 信息丢失、重叠或读取失败保守拒绝，客户端可重试。

拓扑前提是 NAS edge 只连接声明的 LAN、组件 internal bridge 及 owned 实例 internal bridge，私有链路是互不重叠的直连 L2 前缀，Docker／网络管理者受信。LocalAddr／RemoteAddr 与这些前缀的联校不是实际入接口或 L2 身份检测；两份快照也不使网络管理与 Accept 原子化。portal/admin 不受该过滤器影响，原 authority／AIT 校验继续强制；未启用此字段的其他配方保持原支持。

IAM 专用 mTLS hop、精确 cookie 白名单、标准服务 JWT 的 CSRF gRPC 配置，以及 SPA 公开
`auriga-access-mode` meta 的正式 wire 约束见
[edge-iam-hop.md](../../contracts/deployment/edge-iam-hop.md)。IAM hop 或管理 RPC 未装配时失败关闭；
IP admin 写每次在线核验，绝不退回旧 CSRF cookie/hash。管理 WebSocket 尚无正式握手协议，拒绝。
portal/domain OAuth authorize 仍由 IAM 原同意流程校当前 session/CSRF，IP admin 旧同意表单拒绝。
仅 provider 已登记表单 callback 的精确 POST 可按协议处理跨源 resume，不能整段跳过登录 Origin/CSRF。

受信入口浏览器请求在 KV 缺失或访问 JWT 剩余不超过 60 秒时，使用同一 `iamRpc`
调用 `IntrospectSession`；RPC 的 tenant/audience 来自实际安装入口。续换复核原 sid/account/tenant、
audience、绝对到期和认证时间，只有仍有效的响应才能供本请求转发；控制面错误不会退回旧 JWT。
未装配受信 RPC 或旧单 listener 模式不能续换，访问 JWT 临到期时失败关闭。

Introspect 不包含原 `csrfHash`，edge 必须重新取得绑定匹配的 KV 投影。真实有效的普通 API GET 可按同一
节流调用 Touch 重建投影；缺失 CSRF 投影的写请求返回 503，先通过 GET 恢复后再写。
IAM 的 NATS 投影可能异步可见，未取到投影的本次请求仍返回 503；不轮询等待、不自造 CSRF。
公共登录不会因旧 cookie 无效或续换 RPC 不可用而阻断重新登录。
打开客户端前须先取得完整的会话投影。缺失时返回 503，
先通过正常受保护 GET 恢复后，再打开实例。撤销标记只作用于同 sid 的已有限流项，
另一会话的撤销不会被缓存成当前会话五分钟 RPC 故障。

门户和管理 API 请求通过入口、会话、Origin 及适用的 CSRF 校验后才调用
`TouchSession`，按 tenant+audience+sid 合并并发、每 5 分钟最多尝试一次（失败也占用间隔）。
节流表上限 8192 项，只清理已过间隔且无在途 RPC 的项；满时新会话请求返回 503，
不会逐出仍在限流窗口内的项。表内无 cookie、JWT 或 CSRF；每次仍复查 KV，撤销事件继续取消原连接。
健康检查、匿名请求和实例 cookie 请求不续期。实例路径没有门户 cookie 原值时只校验原会话 KV，
不做反向 cookie 索引，因此仅实例活动不能延长门户闲置期限；原长连接的闲置截止不会因其他请求顺延。

门户/管理 index 注入经校验的 `domain|ip`，使用 no-store；静态资产不注入。
域名与 IP 模式都要检查独立来源、cookie 的作用路径、Location 和 Service Worker 范围。

详细契约见 `contracts/README.md`（鉴权、路由、KV）与 `contracts/plugin/README.md` §2（身份头）。
实例源隔离见 ADR 0020；令牌模型见 ADR 0014。

## 运行

```powershell
. D:\project\chatgpt\.agents\auriga-env.ps1   # 若在派活环境
Set-Location infra\edge
go run . -config path\to\edge.config.json
go run . -version
```

缺关键配置（`portalHost` / `adminHost` / 上游 / `identityKeysFile` 等）会拒绝启动。
日志为 JSON slog，字段含 `service=edge`。

## 配置

JSON 文件 + 环境变量覆盖。公开仓示例一律用 `example.com` / `192.0.2.x`。

| 字段 | 环境变量 | 说明 |
|---|---|---|
| `listen` | `AURIGA_EDGE_LISTEN` | 监听地址，如 `127.0.0.1:8080` |
| `portalHost` | `AURIGA_EDGE_PORTAL_HOST` | 门户 Host（决定 portal 会话 cookie） |
| `adminHost` | `AURIGA_EDGE_ADMIN_HOST` | 管理台 Host（独立源） |
| `instanceParentDomain` | `AURIGA_EDGE_INSTANCE_PARENT_DOMAIN` | 可选；`\<id\>.\<域\>` 实例 Host |
| `secureCookies` | `AURIGA_EDGE_SECURE_COOKIES` | `true` 用 `__Host-*` + Secure；纯 HTTP 部署设 `false` |
| `trustedProxies` | `AURIGA_EDGE_TRUSTED_PROXIES` | IP/CIDR 列表；仅这些对端可提供转发客户端 IP |
| `upstreams.iam/org/workspace` | `AURIGA_EDGE_UPSTREAM_*` | 业务上游 base URL |
| `static.portalRoot/adminRoot/panelRoot` | `AURIGA_EDGE_STATIC_*` | SPA 静态根；`/panel/` 未配置则 404 |
| `tls.mode` | `AURIGA_EDGE_TLS_MODE` | `off` \| `files` \| `certmagic` |
| `tls.certFile/keyFile` | `AURIGA_EDGE_TLS_*` | `files` 模式证书路径 |
| `tls.domains` | — | `certmagic` 需要域名列表 |
| `rateLimit.requestsPerSecond/burst` | `AURIGA_EDGE_RATE_*` | 按客户端 IP 令牌桶；超限 429 |
| `identityKeysFile` | `AURIGA_EDGE_IDENTITY_KEYS_FILE` | Ed25519 签名私钥 JWKS 文件 |
| `sessionStore` | `AURIGA_EDGE_SESSION_STORE` | `memory`（默认）或 `nats` |
| `natsUrl` | `AURIGA_EDGE_NATS_URL` | `sessionStore=nats` 时需要 |

示例（脱敏）：

```json
{
  "listen": "127.0.0.1:8080",
  "portalHost": "portal.example.com",
  "adminHost": "admin.example.com",
  "instanceParentDomain": "i.example.com",
  "secureCookies": true,
  "trustedProxies": ["127.0.0.1", "192.0.2.1"],
  "upstreams": {
    "iam": "http://192.0.2.10:8081",
    "org": "http://192.0.2.10:8082",
    "workspace": "http://192.0.2.10:8083"
  },
  "static": {
    "portalRoot": "./web/portal/dist",
    "adminRoot": "./web/admin/dist"
  },
  "tls": { "mode": "off" },
  "rateLimit": { "requestsPerSecond": 50, "burst": 100 },
  "identityKeysFile": "./var/identity-signing-keys.json",
  "sessionStore": "memory",
  "natsUrl": "nats://127.0.0.1:4222"
}
```

## Host 模型

- 请求 Host = `portalHost` → 读门户会话 cookie（`__Host-auriga_session` 或 `auriga_session`）。
- Host = `adminHost` → 读管理台会话（`__Host-auriga_admin_session` / `auriga_admin_session`）。
- `/api/*/v1/admin/**` **只**接受管理台 Host；门户访问返回 **403**（`edge.admin_host_required`）。
- 不接受客户端用头/查询覆盖 tenant 或 audience。
- 独立客户端使用网关生成的虚拟路由。域名模式通过实例子域名访问，IP 模式使用 `/i/<routeId>/`。路由按入口和客户端绑定，浏览器不得自行选择目标。
- 路由前会拒绝含 `..`、`//`、`;`、编码斜杠（`%2f`/`%5c`）等未规范化路径（400 `edge.bad_path`）。

## 会话与 CSRF

链路：cookie 原值 → SHA-256 hex → `SessionStore`（可注入；内存实现供测试；NATS KV `auriga-sessions` 适配预留，不可用时回退 memory）。

校验：audience、未过期、未吊销。写请求（POST/PUT/PATCH/DELETE）且非公开路径：要求 `X-Auriga-CSRF` = CSRF cookie，且其 SHA-256 = 会话 `csrfHash`。

转发业务 API：删除名字含 `auriga_` 的 cookie；设置 `Authorization: Bearer <accessToken>`（**公开路径上的写请求不注入**会话 Bearer）；传播/生成 `X-Request-Id` 与 `traceparent`（非法值会丢弃并重生成）；覆盖写入 `X-Auriga-Client-IP`。API 请求体上限 1 MiB。

公开前缀默认：`/oauth2/`、`/.well-known/`、`/userinfo`（精确，不含 `/userinfoXYZ`）、`/api/iam/v1/login/`。其余 API 无会话且无客户端 Bearer → **401** `application/problem+json`。

KV 未命中：预留 `SessionIntrospector`（默认失败，不假造成功）；待 iam gRPC Introspect 接线。

## 可信代理与客户端 IP

仅当 `RemoteAddr` ∈ `trustedProxies` 时采信 `X-Forwarded-For`：从右向左取第一个**不在**可信列表中的地址。
不采信客户端可带的 `X-Auriga-Client-IP` / `X-Real-IP`（前置代理须覆盖或剥离它们）。
非可信直连：用真实 RemoteAddr。发往后端时始终覆盖设置 `X-Auriga-Client-IP`。
`trustedProxies` 拒绝 `0.0.0.0/0` / `::/0`；`rateLimit.requestsPerSecond` 必须 `> 0`。

## 身份头密钥文件

网关从安装目录读取签名私钥。配置时只给客户端登记目录提供对应的公钥。

JWKS 子集（含 `d` 私钥种子，选 `state=CURRENT`）：

```json
{
  "keys": [
    {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "<base64url 公钥>",
      "d": "<base64url 32 字节种子>",
      "kid": "key-1",
      "alg": "EdDSA",
      "use": "sig",
      "state": "CURRENT"
    }
  ]
}
```

签发 `Auriga-Identity`：`iss=auriga-edge`，`exp≤iat+60`，含 `htm`/`htu`/`pv=1` 等（见 `identity-token.schema.json`）。
转发实例上游前删除客户端 `Auriga-Identity`、`Authorization`、含 `auriga_` 的 cookie。

## 独立客户端入口

平台首次启动时可以没有任何客户端。未设置 `AURIGA_CLOUD_AGENTS` 或值为 `0` 时，两个入口都先校验登录和权限，再返回空目录。独立部署见 [云端客户端 ADR](../adr/0024-independent-cloud-dsh.md)。

接入客户端后，把登记目录只读挂载至 `/run/auriga-cloud`，在 Edge 设置 `AURIGA_CLOUD_AGENTS=1`。网关运行身份须能读取和遍历该目录，目录与登记文件不可对组或其他用户开放写权限。不要挂载客户端数据目录或 Docker 套接字。挂载不可用时返回 503，单个客户端被撤下时只隐藏对应记录。

- 管理台使用 `/api/workspace/v1/admin/agents`，用于查看、授权和进入维护会话。
- 门户使用 `/api/workspace/v1/me/agents`，仅显示当前成员获准使用的个人和共享客户端。管理员在门户也使用成员身份。
- 页面向所选记录的 `/{id}/open` 发起 POST，携带当前授权版本。网关校验会话、来源及授权后签发有效期 60 秒的一次性票据。浏览器按响应中的兑换地址对 `/_auriga/cloud-ticket` 发起 JSON POST，票据不进 URL。
- 同一浏览器会话对同一虚拟目标最多保留 8 张待兑换票据。新的票据按签发顺序淘汰最早的一张。流标识错配不会消耗其他票据，已用票据不能再次兑换。
- 兑换后网关通过客户端的本地套接字接入对应进程。连接随身份和授权失效而撤销。入口与会话检查见 `cloud_api.go`、`cloud_access.go` 和 `cloud_proxy.go`。

平台会话和撤销事件继续使用 NATS。Edge 账号只需会话 KV 与固定撤销消费者的权限，部署配方见 `deploy/nas/nats/nats.conf.tmpl` 和 `deploy/compose/nats/nats.conf`。网关到平台的 IAM 通道使用独立 mTLS 材料。

## TLS

| 模式 | 用途 |
|---|---|
| `off` | 纯 HTTP；本地或外置反代终止 TLS |
| `files` | 证书/私钥路径 |
| `certmagic` | 配置校验需要 `domains`；本骨架**不**在 CI 外网申请证书。生产有域名时优先外置反代或安装器接入 CertMagic DNS-01；启用占位需 `AURIGA_EDGE_CERTMAGIC_ENABLE=1`（仍会提示未捆绑 ACME） |

## 测试

```powershell
Set-Location infra\edge
gofmt -l .
go vet ./...
go test -count=1 -timeout=10m ./...
go build ./...
```

覆盖双入口、可信代理、CSRF、独立客户端挂载、票据隔离和撤权。另用 `go test -count=1 ../../deploy/nas/test/nats_policy_test.go` 检查开发环境与 NAS 的会话权限。

## 中转站管理代理

门户 `/ai/v1` 保持数据入口。管理员来源 `/api/ai/v1/admin/relay` 经实时平台会话、权限、同源、CSRF 和近期二次验证代理到内网 Bifrost 服务；不再有独立 UI listener、relay 域名或 UI handoff。配置使用 `relay.origin` 和 `relay.adminPasswordFile`，由安装器生成。详见 [Bifrost 架构与部署](../architecture/relay-bifrost.zh.md)。

## 网络根签名清单的精确 GET

有效 Access 安装配置下，可在基础 edge JSON 中加入以下公开脱敏片段（原有
Access、IAM RPC、IAM/org/workspace 配置仍需提供）：

```json
{
  "upstreams": {
    "collab": "https://192.0.2.10:9443"
  },
  "collabHop": {
    "serverName": "collab.internal.example.com",
    "certFile": "/run/auriga/pki/edge-collab.crt",
    "keyFile": "/run/auriga/pki/edge-collab.key",
    "caFile": "/run/auriga/pki/collab-ca.crt"
  }
}
```

`AURIGA_EDGE_UPSTREAM_COLLAB` 可覆盖固定上游 Origin。HTTPS 使用独立 `collabHop`，
复用现有 IAM TLS helper 的 CA、客户端证书/私钥、固定 DNS SNI 和超时策略；即使
与 IAM 同地址也不共享 IAM 凭据。地址不允许 userinfo、路径前缀、query（含空 `?`）
或 fragment。配置缺失默认关闭，孤立 hop、旧单 listener 配置或坏 URL/材料启动失败。
仅显式 `collabHop.allowLoopbackHttp=true` 允许数值回环开发 HTTP；`localhost` DNS
和非回环 HTTP 不可用。运行时证书链、SAN、客户端证书校验失败均拒绝发送 HTTP。

只代理 `GET /api/collab/v1/network/keys` 与
`GET /api/collab/v1/network/keys/announcement`，要求字面精确路径、不带查询参数。
其他方法/近似路径/其他 collab API 返回 Problem 错误，缺配置也不落 SPA 200。
portal/admin 的实际域名或 IP listener、authority 和安装 tenant 映射沿 Access；
有 Origin 时必须完整匹配当前入口源。浏览器会话复用 IAM 内省/Touch 与现有访问令牌，
客户端设备 Bearer 原样传播，不兑换 AI/实例/服务票。所有 cookie、可伪造入口/租户头
及 `Auriga-Forwarded-*` 托管身份头剥离；后端仍负责真实令牌用途、签名及本安装 tenant
的认证授权。此入口不要求仅设备或仅管理浏览器身份，也不改变 AI 管理 API 的浏览器门禁。

后端状态、完整 root-signed body、版本、硬截止及 `Cache-Control: no-store` 原样透传，
edge 不解析、重签、续期或缓存。重定向响应失败关闭且不跟随；原有代理超时保持。
realm/root 由安装与后端配置固定，不从请求选择。根 pin 必须由独立可信安装流程提供，
这些 GET 不能为客户端建立首次根信任。

测试使用实际 Access socket、HTTP/mTLS 后端夹具及生成的临时根签名 bytes；IP 前台请求
使用真实 IP:port、不覆盖 Host。域名测试以 Host 映射本地 listener，不代表公网 DNS/TLS
部署验收；重定向/超时用 Gateway handler 夹具连接实际后端 socket。它们均不冒充真实
Java NetworkKeysController、真实 IAM、生产 provider 或双 DSH 验收。

## 远程 Team MCP 入口

安装配置可选 `upstreams["ai-gateway"]`：一个固定受信 HTTPS Origin，或同机数字回环 HTTP。
不能带用户信息、查询、片段或路径前缀。未配置时 Team 不可用，不回落到浏览器应用。

只有经正式安装配置校验的 portal 入口转发 `GET/POST /ai/mcp` 和
`POST /ai/team/node/{register,bind,pull,ack,revoke}`。后者仅供受信 Node，不是模型工具。
其他 `/ai` 路径和方法拒绝。每次转发只接收一个设备 Bearer，删除全部浏览器 cookie，
不会把门户或管理会话兑换成 Team 凭据。有 Origin 时须匹配完整门户源；远程网关仍须
逐次核凭据、当前成员权限和端点/会话参与关系，代理成功本身不代表已获授权。

`POST /oauth2/revoke` 只在 portal 入口经既有受认证 IAM hop 转发，保留协议认证，
不转发浏览器会话 cookie。IAM 负责 token/client 验证及设备撤销，不能凭任意 did 撤设备；
其他方法、子路径和 admin 入口没有新公共例外。退出不能停止 DSH 或任务。

本代码改动不等于网关已部署或双 DSH 已通；须用匹配制品验证真实登录、在线准入、
远程 MCP 和宿主投递的整条链。

托管实例内部入口向 IAM 转发时，受认证 hop 的 `Host` 与门户入口标识均使用部署的
规范门户来源；通过入口校验的内部 HTTPS 来源则保留在清洗后的 `X-Forwarded-Host/Proto`
中，供 IAM 按允许来源列表派生 issuer。内部入口不会成为新的浏览器入口，客户端自带的
转发头不能覆盖此来源，设备凭据及 IAM 在线授权检查保持不变。
