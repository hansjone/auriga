# 常驻共享 Node 安装与验收

【待审查】本批 Node 接线需要主控整合并行的 N 消息和 Host 消息来源交付。此处是部署配方，工位未执行部署、真实 PG、DSH、NAS 或供应商请求。普通门户入口由其作者交付；不能将合成夹具当成正常页面验收。

## 总部 DSH

已加载独享 profile 和批准模型的安装，在管理台「总部 Agent」页首次打开时创建唯一的总部实例。平台记录独立系统主体，浏览器票据引用管理员访问句柄。Edge 每次请求及流式响应期间重新核准入，Host 收到固定的系统执行标识。总部模型能力随受信安装投影启用，系统任务只领取独立的执行、模型和消息能力。

总部通过 Node 的消息入口完成 v2 Join。重启沿用收件地址、注册和持久游标，并前进连接代次。部署需同代启用下列 `sharedMessages` listener 和 Host `messageTrust`，再从实际总部和桌面交叉核正文、持久收件与回执。

## 安装材料与启动顺序

1. 沿现有安装流程准备 platform 的独立迁移/运行角色和 mTLS 服务认证。W、IAM、Resource 运行在 platform 原组合；加载 [公开开关样例](shared-runtime-platform.example.properties)，ticket/三用途签名文件由安装流程提供。Node 内部服务 JWT 的 principal 必须为 `svc:agent`、audience 为 `auriga.internal`，委托租户等于部署租户；按既有签发器续期并原子替换文件。每次 RPC 重新读取该文件，令牌不装到 Host。IAM 企业代发另按 [IAM 配置](../../services/iam/impl/SHARED-TASKS.zh.md) 设置私有 `sharedOutbound` 白名单；raw=false 仍可代发。

   同宿主 combined Linux 安装可显式启用 `auriga.iam.agent-token-export.enabled=true`，由原 `InternalTokenIssuer` 固定签发 `svc:agent`。先为 Agent 安装独立的 43 字符安装 secret，并将其 SHA256 注册到既有 `auriga.iam.internal-secret-hashes.agent`；不能复用 Edge/Gateway secret、JWT 或签名私钥。配置 `installation-secret-file`、`token-file` 两个绝对路径，其目录与其他服务以及彼此独立；秘密只给 IAM。若安装 secret 的属主与 IAM 进程不同，沿原受信安装配置显式设置 `installation-owner`，不得开放文件权限。输出目录固定0700、令牌固定0600，原子替换。只把专用输出目录整体只读挂给受信 Agent，使每次按路径读取可看到新 inode，不能只 bind 旧 token 文件；Host 不挂此目录，也不挂安装 secret。Agent 必须具备安装方批准的属主读取能力，不添加组或其他用户读权限。这里没有任意 service/filemode/reader-group 配置。

   导出器沿原60秒续签周期和300秒 JWT 有效期，每次重新核安装 secret。签发/文件检查失败保留旧文件与原到期时间；关闭/停用只停止续签，不删除旧 Agent 文件，也不延长旧票有效期。停止代次后的迟到结果不可重新发布。此新增 Agent 导出仅支持 POSIX 服务端，其他文件系统明确拒绝；原 Edge/Gateway 的组读取与 Windows ACL 行为保留。NAS 安装 secret/hash 的受控生成、Compose 投影和持久启用仍须由安装流程提供，此开关不等于全部共享材料已经安装。
2. 在 N 原 `--bifrost-config` 配置中添加 [模型独立 listener](../../infra/ai-gateway/SHARED-DSH.zh.md)。同时整合 N 消息作者的 `sharedMessages` listener：固定 `listen,tenantId,allowedNodeIds,tlsCertFile,tlsKeyFile,clientCAFile,messagePublicKeys,collab`，`collab` 沿原 `team.RPCConfig` 的 mTLS/轮换服务 JWT。模型和消息使用独立监听地址；Node 配置各自固定 origin/CA，不能把成员入口当内部入口。证书必须具有唯一 `auriga://node/<Node UUID>` URI SAN，N 的专用 CA 和精确 allowlist 必须认可该 Node。N 使用原迁移、真实调用账本和 collab 邮箱，不另启内存实现。NAS 共享投影会自动从既有 Bifrost PG 凭据（角色 `auriga_bifrost` / `auriga_bifrost_owner`，库 `bifrost`）投影 `gateway/ai-relay.env` 并为 `ai-relay` 注入 `AURIGA_AI_PG_DSN` 与 `AURIGA_AI_MIGRATION_PG_DSN`（host 与 container 模式均自动生效）。
3. 启动 platform 原服务，再启动 N：`auriga-ai-gateway --bifrost-config /etc/auriga/shared-runtime/bifrost.json`。服务监听端口只向授权 Node 开放。普通 keyset 暂时过期时保留已安装消息 handler，调用真实失败；不移除 handler 令 Host/model 启动失败。

   Edge 的 `sharedDsh` 安装对象只接受固定字段；NATS 认证必须在原 `natsCredsFile`（账户 JWT 凭据文件）与 `natsSeedFile`（静态账户的专用 user NKey seed）中恰选一个，不能混用或回退其他用户。seed 路径必须绝对且规范，Linux要求受保护祖先及单链接、属主私有文件；每次重连按同一已解析 public user 回验并签 nonce，材料改变即拒绝。此专用连接去除旧 NATS URL 的用户名/密码，不改变其他连接。回复 inbox 固定 `_INBOX_auriga_shared_entry`，服务端只授予其回复订阅和 `auriga-shared-entry` 账本必要权限；W 的平台身份只需同桶读取。只生成种子或示例配置不代表服务器身份/账本已安装，必须沿受控安装快照及标准启动链启用。

   常驻 Edge NKey 不授予任何 STREAM.CREATE/UPDATE：同名 stream 的管理请求仍能在 JSON 中配置 Sources/Mirror，按请求 subject 限制到一个桶并不能隔离其他桶内容。桶须在受控安装阶段预建，Edge 只绑定已有桶，缺失时明确要求完成公开 shared-replay-prepare 安装步骤；该公开命令与标准启用链仍由安装闭包批接通，未完成前不能启用入口。绑定时核原始完整 StreamInfo，要求固定名称/唯一固定 KV subject、无 Sources/Mirror/subject transform/republish、文件存储、单份历史与复制，以及至少12小时或无限保留；不能仅凭同名 stream 或裁剪过的 KeyValueConfig 接受。旧密码用户及W仅读权限不增加。票据仍只用桶内 Create 的原子“仅首次成功”语义及 Get，不能让 Edge 自行创建或修改 stream 配置。
4. 将 [Agent 公开样例](shared-runtime-agent.example.json) 与既有 node enrollment 配置合并，安装到 `config/materials/shared-runtime/agent.json`；将 [服务样例](shared-runtime-services.example.json) 填为部署 tenant、真实固定 origins 和各 CA 的绝对路径。服务 token 文件只给 Agent，Unix 0600；各 CA/公开配置禁止组/其他人写入。已 enroll 的 `agent/node.crt`、私钥和 CA 沿既有存储加载，不重新生成身份。
5. 将批准的完整 `InstanceSpec`（`dsh` 内有原签名发行信封）装入 `runtime.json`，原始 M/C 证明装入 `runtime-proofs`。运行时必须导出 `auriga-dsh/shared-ports`；`profile.yml` 使用[冻结的完整 77 行 shared 配方](shared-runtime-profile.example.yml)，包含 74 行 SDK 组件（70 个公开根，预设包复用 4 次）和 ports、Host、browser 三个 Auriga 角色。Node 逐行核完整集合、唯一标识及精确 config，拒绝部分配方、额外字段、未批准的嵌套插件、任意导入和可执行 YAML。禁止凭空填写发行摘要、跳过发行校验或临时挂可变 ports 模块。Agent 渲染 launcher 并启动唯一常驻 Host，不手工另起第二个 DSH。
6. Resource 复用既有 `agent/resource-trust.json` 的 `schemaVersion:1,origin,keys`（其中 `keys[].publicKey` 为 32 字节原始 Ed25519 公钥的 base64，并包含 `notBefore`/`notAfter` 有效窗）、Node 客户端证书和 CA。`auriga install` 及共享投影（`shared-install.sh` / `render.sh`）会在 `<DATA>/resource-keys/resource-roots.json` 存在时自动将其投影到 `<DATA>/data/agent/agent/resource-trust.json`（默认 `origin=https://platform:18081`）；`preflight.sh` 会在共享模式下校验该文件存在且非空。origin 指向 Resource 直接 HTTPS 服务。每成员的 signed ref 仅直接 GET `/internal/resource/v1/catalog/downloads/<lease>/manifest` 和 `/artifacts/<artifactId>`；不再配置 `sharedResources`，不使用旧 POST 或成员 API。release/revocation/downgrade 用途公钥必须独立，沿原安装信任包与轮换流程更新。
7. 用原批准 Edge identity、IAM 三用途公开 JWKS 和企业公开策略渲染 Host 公开配置。`message-trust.json` 只含批准的 `{realm,roots:[{kid,public_key_spki}]}`，SPKI 为 Ed25519 DER 的无 padding base64url；不能从 context 回包复制任意公钥为根：

```sh
auriga-agent render-shared-host-config \
  --identity-keys /etc/auriga/public/identity.jwks.json \
  --enterprise-keys /etc/auriga/public/enterprise.jwks.json \
  --model-keys /etc/auriga/public/model.jwks.json \
  --message-keys /etc/auriga/public/message.jwks.json \
  --enterprise-config /etc/auriga/public/enterprise-policy.json \
  --message-trust /etc/auriga/public/message-trust.json \
  --model approved-model-id \
  --output /etc/auriga/shared-runtime/host.json
```

输出必须是新文件；在既有池上改变公开配置、信任根或发行须走显式维护，不覆盖运行中安装。`messageTrust` 可缺省，只使消息不可用，不影响模型/工具。Host 验证 context 返回的原 control/publication/announcement、SourceGet/page/item/admit 签名，不采信 `verified:true`。

8. 按现有环境装载批准镜像和变量，检查 Compose 渲染后只启动 Node：

```sh
docker compose -f deploy/nas/docker-compose.yml -f deploy/nas/shared-runtime-compose.yml config
docker compose -f deploy/nas/docker-compose.yml -f deploy/nas/shared-runtime-compose.yml up -d agent
```

入口最终为 `auriga-agent run --data-root /var/lib/auriga --config /etc/auriga/shared-runtime/agent.json`。服务端 NodeControl mTLS Welcome 提供可信时间，且在向 Node 下发每条非 `stop-pool` 的 `SharedDshRuntimeIntent`（包括首轮 `prepare-empty`）前必先下发与该 binding 一致的权威 `SharedDshResourceView`（含空资源快照）；认证、资源签名/撤销、真实字节、完整成员视图、配额和签名发行全部确认后才发 READY。主干的同执行分区 intent、高水位、实际执行身份围栏保留；未决 Engine 动作不因取消或重连被当成排空。

## Linux/NAS 存储与进程边界

NAS 原 ext4 不要求 project quota，也不重格式化。`ext4-image` 在 Node 私有 control 下预分配普通 backing file，以 loop 挂为独立 ext4/project quota，Docker 用同一 loop 设备建立受管 volume。镜像仅启用内核 5.10 兼容特性：关闭 orphan_file/metadata_csum_seed。任何设备、superblock、挂载 prjquota、工程配额或读回不符均拒绝 READY，不回退软配额。

若宿主内核不支持 ext4 `prjquota`（如 CentOS 7 `3.10.x`），可在 `shared-install.sh` 中启用 `--backend xfs`：要求宿主机将启用 `prjquota`（`Accounting: ON / Enforcement: ON`）的独立 XFS 文件系统（或写入 `/etc/fstab` 的 XFS loop 镜像）挂载到 `${AURIGA_DATA_ROOT}/data/agent/pools`，且 `agent` 镜像内具备可执行 `xfs_quota`（`xfsprogs` 已纳入 `Dockerfile.agent` 与离线装配清单）；`ext4-image` 后端不依赖 `xfsprogs`。

Agent overlay 明确要求 root、host user/PID namespace、loop 设备、CHOWN/DAC_OVERRIDE/FOWNER/SYS_ADMIN；Host 自身仍是私有 PID namespace、非 root、只读根、无 capabilities。host PID namespace 仅用于将 UDS SO_PEERCRED 的 PID/启动 tick 沿 `/proc` 父链绑定到已验签的真实容器进程；每次调用和结果前复核，不能用 body 的 boot/task/member 绕过。Docker endpoint 必须是同机 daemon。

20 成员各 5GiB/10万 inode，Host home 与 message-trust 各另占一份同等硬配额，共沿用 22 份预算；消息偏好与收件账本共享 Host home 配额。镜像最低 22×5GiB，样例 128GiB 只是起点。30天归档同样占镜像实际容量，须另加保留数据、文件系统元数据及余量，不能据配额总和声称容量充足。空间或项目号耗尽保持 blocked，不能清除活跃账本或挪动在途成员。

归档位于镜像内 `members/node-archives/<operation>`，父目录 Node UID 0700，Host UID 不可读取；control journal 在镜像外、未挂入 Host。重试以持久的原 pool/member/epoch/operation 恢复 rename、归档配额、新空工作区，不跨设备移动、不覆盖原数据、不把已删除操作重跑。保留期删除先落墓碑，再删目录，确认内核已无使用/open inode 并清配额读回后才回收项目号。

Host 的固定 `/var/lib/auriga/pools/<pool>/host/message-trust/ledger.json` 映射到同一持久镜像内的 `members/message-trust/ledger.json`，独立硬配额并归属池 UID。重连、重启不重建或删账本，不借此绕过签名链防退。
Host 固定 `host/.host/message-preferences`、`host/.host/message-inboxes/<contextId>` 映射到 `members/.host` 下对应目录。Node 先安装并读回既有 `.host` 硬配额，再建子目录并赋予池 UID，不新增子项目。旧直属消息目录按 Host 冻结协议持旧锁、原子复制重写到配额目录并保留原件，不能 rename 旧 inode 携原 project ID 绕过祖先配额；不删除旧 receipts/highWater，也不把当前目录缺失当成清空旧邮箱的理由。

## Ordinary 任务准入候选及联合安装门槛

Node 的受信 UDS `beginTask` 在 IAM Begin 前，从当前签名执行记录、Engine 实际 `memory_stats.usage/limit/read` 与只读回验的容器硬限额采样，核持久进程 PID/启动时间及运行代次。缺计数、无硬限额、旧/未来样本、进程变化或达到整数 80% 边界均拒绝，不用 MB、节点总内存或模型提交值估计。普通任务先保留既有持久 20/4/1 槽，再沿当前 NodeControl 流实际发送 field12，发送前重新采样；发送完成仅证明流已发送，仍须 W `AdmitSharedDshTask` 的 `admitted:true` 和完整 binding/task echo 才能派发 IAM Begin。

W 准入与释放使用收到 Welcome 的 NodeControl **同一实际 mTLS ClientConn**，不走带服务 JWT 的 Workspace 连接，也不另建同证书连接。缺当前会话或流代次变化即拒；W 仍实际核其 holder/lease、当前归属、20/4/1 与新鲜可信内存。准入未知或回包不完整保持本地 closing/阻塞，由 Node 每5秒仅重试精确结束补偿，不重放 Begin 或业务。

企业、model、message 子 handle 的 `beginTask` 必须携 `parentCapability`：当前真实 native 私有执行持有的 Node ordinary `task.execute` opaque token。Node 核活父、同 socket peer、当前完整绑定及 IAM 授权；父与子保持独立 audience/scope，子不另占普通槽，父 Finish 先封闭全部子。父授权发出前记录本地 execution serial，授权晚回再次核当前性，子登记与父 closing 共用锁内边界，不能在已结束/替换父上登记未知子。不能拿浏览器 body 的 member/taskId 或同会话现有任务猜测父。Node 重启不认领持久在途槽；按原合作取消/必要停树和维护恢复协议处理。

结束先同步失权并清 token，等待在途 Begin 收束。子 Finish 只确认本子 IAM 墓碑并保留 ordinary 槽；根 Finish 必须确认所有 IAM 子/根 `FinishSharedTask` 的 `fenced:true`、完整 binding/task echo。已保留槽但尚未派发 IAM Begin 的根也须取得 absent-task 墓碑。之后确认 W `ReleaseSharedDshTask` 的同样完整 fenced echo，最后才清本地精确 UUID 槽；空成功、false、错绑定/任务、迟到或未知均不算确认。取消与平台会话失效不妨碍受认证的精确清理；连接丢失立即使旧任务失权，重连只可补偿结束，不认领旧 holder 权限。

UDS `finishTask` 只在上述确认后返回精确 `{fenced:true,binding,taskId}`。当前 Node 进程保留最多16384条同完整绑定/原 socket peer 的已确认回执缓存，用于丢失 UDS 响应后的幂等重取；它不提供权限或预算，持久结束权威仍是 IAM/W。重启或缓存淘汰后的未知回执不伪造成功，按原维护流程处理。

内存采样同时经原 NodeControl 字段12上报；15秒 Watch 周期与新准入均采样，发送前重采样，跨重连、过期、旧代次或倒退数据丢弃。W 仍须按节点 mTLS/当前代次与新鲜样本处理容量、准入和释放；此候选不会把本地门禁当作 W 权威。

本候选已消费冻结 W/IAM typed 权威实现、Host 整 turn ordinary 父接口和完整 rc.3 loader。普通 turn 的模型/工具/消息共父、后台有限 retain 与真实终点由 Host 私有原生生命周期提供；Node 不按 session 猜根。仍须合入原 Host 作者独立收口的生命周期修复，再由主控串行做完整组合与正常页面验收；不能把本工位合成 HTTP/gRPC/真实 loopback TLS 测试报作真实 DSH、数据库或最终 READY。

## 完整 shared 只读 loader

运行时只从固定 `/opt/dsh/package.json` 解析已批准 rc.3 SDK，从 `/opt/auriga-dsh` 读取同一只读 Auriga 包。launcher 启动前核 app-boot 的真实路径、`0.3.0-rc.3` 版本和公开根 export，以及 Auriga 的三个精确 export；SDK 解析不得逃出只读安装树。逻辑 profile 只允许冻结的 SDK 包名，唯一 file URL 例外为 `file:///opt/auriga-dsh/src/shared-browser/plugin.js`。browser 与 frontend-static 的 `distIndex` 均固定为 `/opt/dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html`。

Node 将逻辑 `pool-profile.yml`、空数组 `pool-entry.yml`、绑定和 launcher 一并写入原不可变摘要、以只读 `/run/auriga` 挂载。launcher 只从受信 OS 接口选择唯一非 loopback IPv4，把 YAML 的固定 listener 占位值替换为字面地址，再真实调用冻结的 `resolveSharedRuntimeProfile(rows)`。该 normalizer 将 70 个 SDK 根转换为同一只读 SDK 的公开入口，保留三 Auriga 角色和 client metadata。

rc.3 的真实 `boot` 第二参数是配置路径。launcher 使用公开调用 `boot('auriga-shared', '/run/auriga/pool-entry.yml', [{insert: normalizedRows}], prepare, 'file:///opt/dsh/package.json')`，以公开 insert 补丁将完整转换结果装入只读空根。`prepare` 仅提供既有 `profileContext`、`appReady` 元数据；服务由真实插件构造。没有可变 `/run/node_modules` 投影、环境 loader 或上游补丁。启动异常或缺 Host 权威端口不发布 health。

共享配置不加载 Shell、terminal、jobs、subagent、MCP、plugin-manager、私有 skill 或 owner 主入口。`shell-env` 仅为被动注册表，`credentials-local` 仅存内部 Connection 传输材料。dedicated 使用另一个入口及可写 native profile/bundle，不能借用本只读 shared launcher。可复核的真实渲染产物和公开 SDK 纯组合命令见[夹具说明](../../infra/agent/internal/renderer/testdata/README.md)；该检查不启动 DSH，不替代主控真实页面验收。

## 正常 shared 原生浏览器装配

须整合原生 browser 作者已冻结的 `auriga-dsh/shared-browser` export 及 Host 的 `admitBrowser/refresh/authorize/create/messagingSessions/messagingSettings` 实现后，才可安装该 profile。Node 不复制另一作者未提交源码，也不以现有 JSON carrier 当成聊天页面。在完整 shared Cordis profile 的 `auriga-dsh/shared` 行之后使用上节唯一固定 browser file URL；config 只允许固定 `distIndex`。该行进入原不可变配置摘要，不在运行中覆盖配置。

shared 正常 Open URL 是实例根 `/`（或 `/index.html`）。浏览器使用同源 POST `/auriga/shared/browser/rpc` 与 `/auriga/shared/browser/stream` 的有限原生操作和 NDJSON，消息设置 POST `/auriga/shared/messages` 同样经过当前身份。每次请求由 Edge 签当前完整 E 的精确方法/路径，Node 保留 W 当前归属、单次 JTI 与撤销 watcher，并剥除到 shared Host 的 Cookie/Authorization。

Node 对 shared 明确拒绝旧 `/api`、`/connect` 命名空间（包括转义别名）和所有 Upgrade；不能把原 `/api/remote.mux` owner WebSocket 加个 E 头就放行。Edge 也须同样拒绝，Host 监听地址只允许 Node 私有转发访问。dedicated 不加载 shared-browser，此批不将其既有 E/W 门锁降为 owner 票。仅 HTML、health 或 profile JSON 返回200都不足以证明可聊天，主控须用正常入口完成真实页面/会话/消息设置验收。

## 可回读验收

格式化参数使用 mke2fs 的 `-E lazy_itable_init=0,lazy_journal_init=0,quotatype=prjquota`，不使用其不支持的 `-Q`。固定 mkfs.ext4/mke2fs/losetup 失败时保留原错误链、参数及最多8KiB且已转义的 stderr，工具环境不含服务令牌。公开 CI/本机 Linux 可先执行只创建临时普通文件的真实工具回归：

```sh
cd infra/agent
GOMAXPROCS=2 go test -p 1 ./internal/storage \
  -run '^Test(Ext4FormatWithRealMke2fs|StorageCommandDiagnostics)' -count=1 -v
```

需已安装真实 e2fsprogs（Agent 镜像已包含）；测试以非 root 即可调用生产格式化函数并读回真实64MiB文件的 superblock/精确大小/特性，不连接 loop、不挂载或修改已有磁盘。工具缺失明确失败，不以 fake 录参通过代替。格式化通过仅证明 CLI/文件格式，不证明 NAS 的 project quota、继承、写满、重挂或整机恢复已验收；这些由主控另跑真实内核探针。

普通受控任务沿 enterprise 目的的独立 `task.execute`，不与 credentials/outbound 混发，不能在原 handle 上升级。Authorize 返回生成 enum 的正式字符串 enterpriseCredentialState：ABSENT 只在有效平台会话确无公司材料时可继续普通工具，AVAILABLE 才由 Host 同一真实 execution 开独立企业任务；0/未知状态拒绝。公司 token 轮换不改变普通任务版本，平台登录本身失效仍拒绝。该能力不增加 shared 的工具或插件白名单。

最终 messageContext 保留 mailbox 的 receiveEnabled/receiveVersion/headSeq/committedCursor 和原 messageTrust 三签名对象；Node 核当前完整 K、task/context、connection/boot/native/witness 与 canonical uint64，不初始化 Host inbox。只有 Host 原耐久账本规则允许时才首次建空收件箱，不能以 false 或丢账本清空历史。

主控先串行做纯合成 W/IAM/N/Node/Host 组合与非 root Linux CI，再按授权小批现场验收。Node 的真实安装 health 包含 enterpriseOutbound，以及按配置安装的 model/messageContext/send/receive。公开模型固定 call UUID，原 JSON/SSE 转 Host NDJSON；取消、断流和 unknown 不重放，不伪造 DONE。

消息 context bootstrap 只登记真实来源；send 的 platform_stored/pending 不等于投递/执行成功。receive 仅可信后台 `receiveSet/fetch/attemptBegin/executionAdmit/receipt`，初始不自动开启接收，Host 真正持久接收后才收据。当前 N 首批只承诺 shared↔shared，ordinary desktop 交叉明确拒绝。正常门户、实际供应商、真实磁盘配额与崩溃恢复仍须主控验收，不能以本工位 fixture 的通过替代。

## DSH 0.3.0-rc.3 浏览器请求与升级顺序

共享与独享浏览器请求在 Edge 校验公开来源。请求携带 `Origin` 时，必须与实例的公开来源精确匹配，或与路径挂载模式下既有可信代理确认的别名完全一致。通过身份和分配校验后，Edge 将已核验的来源与目标 Host 一起切换到 Agent。Agent 复核入站来源、签名、路径、方法和分配，再把 Origin 和 Host 一起切换到实际监听的实例地址。没有 Origin 的导航全程不补该头。跨站、重复或异常来源不转发。票据交换与探针仍使用原有规则。

滚动升级先部署所有 Edge，再部署 Agent，最后按池排空后切换到新版 DSH。旧 Edge 发来的公开来源与新版 Agent 的入站 Host 不匹配，旧 Agent 发给新版 DSH 的来源也与实例 Host 不匹配。两层代理都更新前，不要向新版 DSH 导入流量。回滚时先切回旧 DSH，再按相反顺序恢复代理。保持 DSH 的 `trustedHosts` 为空，无需登记外部域名。

主控可在 `infra/agent` 将 `AURIGA_TEST_DSH_ORIGIN_ROOT` 指向锁定的 SDK 根，用 Node 24.22.3 串行执行 `go test -p 1 ./internal/ingress -run '^TestSharedBrowserForwardsNativeHTTPAndFencesOwnerChannels$' -count=1 -v`。共享和独享各应出现一次 `public DSH WebServer and Connection active`。该检查在临时回环端口启动官方 HTTP 组件并验证签名，应用响应使用夹具。页面、静态资源、RPC 和流式请求仍需从实际门户验收。
