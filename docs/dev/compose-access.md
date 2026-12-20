# M2 Compose 的正式入口与 IAM mTLS 装配

本页描述 Linux combined 的公开 M2 测试配方，配置生成器在 `deploy/compose/bootstrap`。
准备平台与部署 DSH 客户端分两步进行。本文配置只用于 Linux combined，NAS 安装使用自己的引导参数。

## 共享入口配置

从 `deploy/compose` 运行 `./scripts/prepare.sh`，公开 bootstrap 使用契约生成的
`deployment.Access`，序列化后调用生产 `deploymentconfig.Load`，通过后才写入
`var/access.json`。网关和平台只读挂载同一份入口配置。
固定租户为 dev seed 的 `00000000-0000-0000-0000-000000000001`。

- 门户及实例：`http://portal.example.com:8080`、`http://<instanceId>.i.example.com:8080`，
  edge portal socket 为 `0.0.0.0:8080`。
- 管理台：`http://admin.example.com:8084`，独立 admin socket 为 `0.0.0.0:8084`。
这些是本套 M2 的端口，不是产品硬编码。浏览器 HTTP 有明确
`insecureHttpAcknowledged=true`；issuer 固定为完整门户 Origin，包含 `:8080`。
生成的 `access.env` 将相同 issuer、team Origin、RP host、项目名及内外端口映射交给 Compose；
顶层 `edgeContainer` 用于核对 Compose 项目身份。
dev profile 用于 seed，Compose 显式覆盖其 Servlet TLS、监听地址和明文 hop 例外，
非回环 HTTP 不获放行。combined 的 JWT 解码使用 IAM 本地公开 JWKSource，
不为自取 JWKS 再开未认证 HTTP 监听。

`COMPOSE_PROJECT_NAME` 必须在 prepare 和 Compose 启动时一致；prepare 将实际
`<project>-edge` 传给 `-edge-container`，写入受信 edge 身份。直接调用 bootstrap 时
也应传这个参数。控制网络使用本套临时子网 `172.29.240.0/24`，固定 edge 地址 <!-- gitleaks:allow disposable M2 network -->
`172.29.240.10`。如果测试宿主已有冲突路由，应换干净测试环境或统一修改这套公开 <!-- gitleaks:allow disposable M2 network -->
装配后重验，不能只手改 peer 白名单。

测试使用独立的 `COMPOSE_PROJECT_NAME` 及新安装目录，避免与其他部署共用数据。

## WSL 的安装材料目录

在 WSL 部署时，源码副本及其 `deploy/compose/var` 应位于 Linux 原生文件系统，
不要直接在默认 `/mnt/c`、`/mnt/d` 等 Windows 挂载目录执行 prepare。
这些挂载可能把文件与目录统一呈现为 `0777`，无法满足 IAM 安装目录 `0700`、
秘密文件 `0600` 的校验；此时 prepare 会报 `invalid private IAM installation directory`。
不要修改校验或手工重写封存材料。保留失败现场，在新的 Linux 目录重新生成安装。

例如从已提交的工位导出源码，在 WSL 的新空目录展开，再按本页公开步骤准备：

```bash
mkdir -m 700 /tmp/auriga-cloud-ready-run
git -C /mnt/d/path/to/auriga-worktree -c tar.umask=0022 archive HEAD | tar -x -C /tmp/auriga-cloud-ready-run
cd /tmp/auriga-cloud-ready-run
```

`tar.umask=0022` 仅作用于这条命令，避免 Git archive 默认生成可被组写入的祖先目录；
安装校验也拒绝这种目录。不要修改系统 umask 或放宽校验。
该归档保留 Git 执行位，不带 Windows 的依赖目录或旧 `var`。生成材料后，
后续所有 compose 操作继续使用这个 Linux 副本；浏览器测试也读取同一份材料。
临时路径是本机测试示例，长期部署应选择持久的 Linux 目录并做好私密材料备份。

## 传入部署入口

从 `deploy/compose` 调用公开入口，只传一份文件：

```sh
export COMPOSE_PROJECT_NAME=auriga-demo
bash scripts/prepare.sh --access-file /absolute/path/access.json
# 后续所有 Compose 命令都使用生成的同一个私密 env 文件。
docker compose --env-file var/compose.env config --quiet
docker compose --env-file var/compose.env build
docker compose --env-file var/compose.env up -d
# 正常停机保留卷和密钥；不要加 -v。
docker compose --env-file var/compose.env down
```

`edge` 是边缘镜像的唯一构建服务，`egress` 使用同项目的同一份本地镜像；
两者不从 registry 拉取这个本地标签。完整的 `build` 后 `up` 或 `up --build`
会准备该镜像；若只启动 `egress`，先运行 `docker compose --env-file var/compose.env build edge`。
省略 `--access-file` 仍生成原回环绑定的 domain M2 配方。
直接调用 bootstrap 可用 `-access-file /absolute/path/access.json`；
`-validate-access` 仅执行原生产 loader 和本配方装配检查，不生成文件，也不要求镜像参数。
prepare 在生成材料前验证输入。加载器拒绝未知字段、重复键、非规范 authority、issuer 及端口冲突。

以下是可编辑的 direct HTTP domain 输入；`example.com` 及管理域名和实例通配子域必须由部署者的真实 DNS
解析到 Linux 宿主，文档示例不是已配置的站点。允许根门户与嵌套实例父域，并允许内外 NAT 端口不同：

```json
{
  "schemaVersion": 1,
  "mode": "domain",
  "tenantId": "00000000-0000-0000-0000-000000000001",
  "portalOrigin": { "scheme": "http", "host": "example.com", "port": 19080 },
  "adminOrigin": { "scheme": "http", "host": "admin.example.com", "port": 19084 },
  "issuerOrigin": { "scheme": "http", "host": "example.com", "port": 19080 },
  "insecureHttpAcknowledged": true,
  "listeners": {
    "portal": { "address": "0.0.0.0", "port": 18080, "tls": false },
    "admin": { "address": "0.0.0.0", "port": 18084, "tls": false }
  },
  "ingress": { "kind": "direct" },
  "instances": { "mode": "subdomain", "parentDomain": "i.example.com", "scheme": "http", "port": 19080 },
  "edgeContainer": "auriga-demo-edge"
}
```

纯 IPv4 输入如下；将文档保留地址 `192.0.2.10` 换成宿主实际可达的规范 IPv4，不需要域名、hosts 或伪 Host。
同一 IP 的门户与管理端口必须不同。`/i/<instanceId>/` 与门户同源，仅面向互信团队，不能宣称与 domain 分源等强：

```json
{
  "schemaVersion": 1,
  "mode": "ip",
  "tenantId": "00000000-0000-0000-0000-000000000001",
  "portalOrigin": { "scheme": "http", "host": "192.0.2.10", "port": 19080 },
  "adminOrigin": { "scheme": "http", "host": "192.0.2.10", "port": 19084 },
  "issuerOrigin": { "scheme": "http", "host": "192.0.2.10", "port": 19080 },
  "insecureHttpAcknowledged": true,
  "listeners": {
    "portal": { "address": "0.0.0.0", "port": 18080, "tls": false },
    "admin": { "address": "0.0.0.0", "port": 18084, "tls": false }
  },
  "ingress": { "kind": "direct" },
  "instances": { "mode": "path", "prefix": "/i/", "trustedTeamAcknowledged": true },
  "edgeContainer": "auriga-demo-edge"
}
```

本配方在原 schema 之后额外检查以下装配边界；这些不是通用 access 契约的限制：

- 本配方要求 direct 入口和 `0.0.0.0` 监听地址。门户与管理台的协议必须一致。使用 HTTPS 时，两个入口都要配置对应的 TLS 证书和私钥。
- 固定 dev seed 租户如上；edge 身份必须等于 `<COMPOSE_PROJECT_NAME>-edge`，项目名按 Compose 小写规则。
  `prepare` 与启动时必须使用同一项目名，不用宿主环境覆盖生成的入口变量。
- 门户/管理的宿主端口必须不同（domain 相同外部端口的配方尚未接线），且不得占用本栈固定 host 服务的
  `15432/4222/8222/8081/9091/8085/9092`。容器内的监听端口可以与宿主发布端口不同。
- 显式 domain 输入的浏览器端口发布在 `0.0.0.0`；显式 IP 输入只绑定声明的 IPv4，地址必须实际属于宿主。
  未传入口文件时只发布回环端口。HTTP 纯 IP 登录先用口令和 TOTP。

重复准备使用相同的安装目录、原始入口配置及身份输入。先正常停止测试栈。
bootstrap 在可信私密 `iam-installation` 中保存 0600 的小型完整性记录和两份 Java 加密 key，
核对完整生成文件、证书/key、模板、安装凭据及输入后原样复用，不重新签 CA、轮换身份或加密 key。
首次显式提供的两份 `AURIGA_*_ENCRYPTION_KEY` 必须为规范 base64 的 32 字节；重复运行显式不同值拒绝。
损坏、部分生成、缺少完整性记录的旧材料或输入变化均失败，不自动修补、迁移或轮换；使用新的安装目录/源码快照做新测试。
`compose.env` 由已验证的私密 key 与公开派生值写入同目录 0600 临时文件后原子替换，不执行旧 env 内容。
本 Linux 配方要求现成 `mktemp` 与支持 `-T` 的 `mv`，明确按文件替换目标；不据此声明 NAS shell 或其他平台兼容。
这只提供 M2 配方的幂等性，不是生产升级、密钥轮换或制品信任机制。

## 专用 IAM HTTP-hop 证书

bootstrap 复用现有测试 CA，额外生成以下两份独立证书和私钥：

- `pki/iam.crt`：仅 serverAuth，唯一 DNS SAN 为 `platform`。
- `pki/edge-iam.crt`：仅 clientAuth，唯一 DNS SAN 为 `edge.auriga.internal`。

IAM 通道使用独立的 `edge-iam.crt` 和 `edge-iam.key`。客户端入口通过只读登记目录及本地套接字接入。
IAM、org、workspace 三个 upstream 全部指向同一 `https://host.docker.internal:8081`，
edge `iamHop.serverName=platform` 固定验证服务证书 DNS。CA、EKU、有效期及客户端证书
校验保持启用；不使用 `-k`、代理环境或 `InsecureSkipVerify`。

Servlet connector 对 combined 三个 API 统一要求客户端证书，IAM 还同时核对固定
edge DNS SAN 与 TCP 对端精确白名单。M2 白名单为 edge 的 `172.29.240.10` 与本地 <!-- gitleaks:allow disposable M2 network -->
健康检查的 `127.0.0.1`，不使用整个 Docker 网段。prepare 仅对本轮生成的
`edge-iam.key` 设置 group 65532、模式 0640，供固定 distroless edge 组和拥有者读取。
这要求本机 root 或可非交互执行 `sudo chgrp`；失败就停止，不放宽为可写或改全局 ACL。
这是一次性测试材料权限方案，不代替正式安装的秘密分发设计。

生成器输出 `iam-client.json` 和 `iam-healthcheck.sh`。容器健康检查与 CI 调用后者。可在本地运行同一脚本。

```sh
cd deploy/compose
sh var/iam-healthcheck.sh
```

脚本使用 `--resolve platform:8081:127.0.0.1` 保持实际回环连接与正确 DNS 校验，
不会修改系统 hosts 或信任库。返回健康只证明进程健康，不替代登录、生命周期或隔离验收。

## 独立客户端

平台启动后按[云端客户端登记和访问](workspace.md)配置访问目录，单独部署客户端，再从管理台进入维护会话。门户只列出获权的客户端。同一用户可以同时拥有个人独享和团队共享两种访问权限。

## combined 安装侧持续发行

bootstrap 每次新安装生成独立随机的 32 字节凭据，写入 `var/iam-installation/edge.secret`，
并把与 `Secrets.hash` 相同 SHA-256 格式的哈希写入 `internal.properties`；目录 0700、文件 0600，
仅 platform 只读挂载。再次 bootstrap 保留原凭据，已有材料格式、哈希或权限异常就拒绝。
秘密与 JWT 均不写入公共 JSON、`access.env` 或日志。
私密 properties 同时固定生成者数值 UID 为 `installation-owner`，明确授权 root platform
读取该安装者的只读秘密；秘密目录/文件 owner 必须匹配，祖先只允许 root、当前进程或
这个显式可信安装者。未配置时默认为进程用户，不从每次读取的现场路径自推断信任。

Linux bootstrap 在交给 Spring 导入前校验两份私密文件的完整内容、哈希与实际 owner。
安装 UID 固定为 bootstrap 有效 UID，并要求目录和两个文件的实际 owner 均与它一致；
不会仅凭文件中的 `installation-owner` 自授信任，也不会自动 chmod/chown 修复旧材料。
从根目录开始逐级通过目录句柄打开路径，禁止符号链接和 `..` 路径组件；祖先只能由 root
或该安装 UID 拥有，且禁止组/其他用户写入，唯一例外是 root 拥有的 sticky 公共目录（如 `/tmp`）。
私密目录严格 0700，两个普通文件严格 0600、单硬链接，打开前后及最终路径身份均须一致；
普通目录自然具有多个链接，不按文件链接数规则拒绝。重复安装保留原随机凭据。
通过校验后依赖上述可信宿主用户维护材料、原私密目录权限和 platform 独占只读挂载，
直到 Spring 消费配置；root 或安装 UID 主动修改其材料不属于该信任保证。
Windows bootstrap 仅保留开发材料生成/构建，不提供此 POSIX 元数据信任保证；发行器启用仍拒绝。
该 bootstrap 私密材料入口在 Linux/Windows 以外的平台明确拒绝，不能据此声明支持其他 POSIX 发行平台。

Compose 显式启用 `auriga.iam.edge-token-export`，只允许 combined/POSIX。
发行器固定调用 `InternalTokenIssuer.issue("edge", installationSecret)`，仍由 IAM 的权威
ES256 钥和既有五分钟协议签发。首次立即异步尝试、以后每分钟重新读取凭据并认证；签发或写入
失败只记无秘密的失败信息，旧 JWT 的到期时间保持不变。正常停机停止调度并移除导出文件；
异常退出留下的旧文件也会自然到期，重启重新发行，不需要重启 edge。
停机不等待不响应中断的发行器调用，代际保护会丢弃旧任务迟到结果；旧 daemon 线程在底层
调用退出后终止，不能声称 Java 可强杀任意底层阻塞。另有受控阻塞/stop→start 竞争测试。

输出到独立 named volume 的 `/run/auriga-internal/edge/service.jwt`。发行器仅为自己新建的
目录与临时文件设置 GID 65532、0750/0640，检查目录、祖先链接、普通文件、硬链接数、
所属组、权限与大小，再在同目录安全原子替换。已有不合规材料不自动修复，非 root 安装者
必须预先拥有所需组与写入权限。edge 按整个目录只读挂载，能看到新的 inode；不能换成
单文件 bind mount，否则热替换对消费者不可见。Windows 启用明确拒绝，不修改系统 ACL。

内部 RPC 固定为 `host.docker.internal:9091`、TLS serverName `platform`，复用专用 edge IAM
证书和 CA；combined gRPC 开启 mTLS 且仅授权 `svc:edge` 委托租户。首次 JWT 缺失时 edge
初始化失败关闭，platform 容器健康检查等待首次导出后才允许 edge 启动。每 RPC 仍读文件、
在线校验真实会话与 CSRF，无静态令牌/节点身份回退，也不缓存授权结果。

`AdminCsrfPostgresTest.installationIssuerFileRefreshFeedsExistingGoEdgeMutualTlsRpc` 在 Linux
通过 IAM 测试资源提供的 Go overlay 调用未修改的生产 edge 客户端，连接真实 IAM gRPC、
common 验证器和 PostgreSQL 会话；受控时钟跨初始五分钟、失败到期、恢复和停机/重启，
同一 edge 客户端持续重读文件。缺 Go/缺依赖会明确失败；Windows 分支只断言不支持的
启用被拒，不能算作 Linux 成功链证据。首次文件、原子 inode、权限/链接负例另有单元验证。

当前范围只补同机 combined 的发行与消费。split 跨主机分发、Introspect 的其他未接线部分，
以及完整 IP2/IP3 浏览器与实例链仍需独立完成，domain 合成客户端或健康检查不证明它们。
最终结果必须由包含冻结 JC1、IP1b、IP1c 前置的精确 CI 或审核后的全新独立栈提供。

## 针对性回归

在 `deploy/compose/bootstrap` 使用固定 Go 1.27.3，执行：

```sh
GOWORK=off go vet ./...
GOWORK=off go test -count=1 -v ./...
GOWORK=off go build ./...
```

测试运行引导工具，检查租户、issuer、门户和管理台的监听端口、网关容器身份与证书。端口冲突、issuer 不一致和缺少 HTTP 确认的配置都应在启动前被拒绝。

中转站的模型接入、外部 Key 签发与验收步骤见 [Bifrost 中转站](../architecture/relay-bifrost.zh.md)。
