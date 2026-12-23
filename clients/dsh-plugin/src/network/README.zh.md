# N1 插件装配边界

> AUTH-D 已消费 K3 的受信注册投影。`network_open` 严格核对身份、执行上下文和认证代次，`created` 仅消费一次；固定流传输已挂接 READY、账本与原生来源／耐久能力。Desktop 从私有 broker 继承身份，Linux 托管实例从受信设备凭据文件认证，两者复用同一固定操作执行器和冻结 DTO 校验。

## 官方设备基础连接

安装具备完整 `network` pin 且身份认证成功后，`plugin.js → createConnectRuntime → createBrokerNetworkProvider → lifecycle → openNetworkRuntime(kind: device-connection) → openConnectionRuntime` 自动装配官方连接。C 的共享执行器持有设备 HTTP、票据和 NATS，插件消费固定操作与受限字节流。根只取安装 realm/SPKI；register、tickets、keys 和 announcement 拒绝 Cookie、重定向、超预算响应及迟到代际。票据严格核对设备身份与随机票派生的 ingress、含 shard 的 up、down/reply；每次新连接取新票。缺安装 pin 且缺完整原生 provider 时报告 unconfigured。

桌面插件用当前登录的 issuer、tenant 和 device ID 在 `network/devices/<sha256>/` 隔离信任缓存。服务端核验安装身份并返回注册结果后，插件按 issuer、tenant、member、realm 和 node 在 `network/nodes/` 查找原账本所在的设备分区。首次升级须以原登录身份成功入网，才能就地登记原账本。新登录设备在 `network/registrations/` 记录经验证的节点，供离线诊断。备份时保留整个 network 目录。

桌面端首次升级时，只有能核实原设备和账号的收件授权或能力名片才随原节点迁移。没有归属证明的旧设置需重新填写。迁移会清除旧版文件中的授权与名片，回退后也需重新开启。桌面设置保存在 `auriga-settings/desktop-node-<sha256>.json`，未完成节点验证时无法读取或保存，连接后再试。

普通退出保留会话地址，重登后须重新验证当前会话来源才能发信。明确关闭的会话不会复活。主动注销设备或重装取得新节点时不继承旧账本。普通设备只有实际注册返回 `created=true` 才可初始化缺失账本。旧节点丢库、缺少恢复索引或校验不通过时拒绝恢复，不能通过普通重登重置高水位。托管实例仍按设备分区。

基础分支不创建 consent，不注册发送工具，不 FETCH/ACK/SEND 或发布授权；consent 入口明确不可用。`connected` 仅代表基础认证连接，不能据此声称双 DSH 收发或业务能力已完成。完整可信 Cordis provider 可暂时替代官方默认项，撤销注入后恢复默认；替换/退出先失效旧状态，等旧实例停止、在途提交结束并释放锁后才允许下一实例开账本。完整业务模式的 allports 检查与原 session 路径保留。

## 第二能力阶段：显式登记当前会话

只有基础连接通过严格 READY，且公开 Host 的读取、活对象核验、归属和耐久能力齐备后，才注册零参数 `auriga_network_join`。参数必须是空对象；调用会话只取真实 `exec.agent.session`，并核对公开 registry、resolveAgent、inspect/stat、cwd、归档与子 agent 归属。缺能力只关闭登记入口，基础 connected 保持独立。登出、断线、换 epoch、密钥公告刷新及宿主卸载立即注销工具，在途调用逐边界检查原代际。

登记沿基础连接持有的同一个 writer handle 和账本进行，不重开、不另建账本。实际等待 `hasDurableProvider`、`sessions.flush`、provider flush 和公开 read-back，再将稳定原操作、宿主映射摘要和 local 预留耐久保存，沿既有 LOCAL_REGISTER 等待完整签名 REGISTER_RESULT。回包校验用途、受众、READY epoch/nonce、requestId 和原 op/type/revision；原 fingerprint 由已保存请求与 requestId 绑定，回包不含 fingerprint 字段。凭据及不可变 binding 完整提交后才返回 `{status:"registered",address:"aur1:…"}`；失败仅返回 `{status:"unavailable"}`。不会返回宿主 id/cwd、token 或来源信息。

同会话并发与重试使用同一原操作，不重复分配。未知结果保留队首，重连首先按原操作对账；READY 只核对本地已有 pending 能解释的计数差异，不下载服务端事实或提升本地高水位。已登记但未绑定时须重新验证当前原生对象和原映射后恢复。新 binding 使用 receive_none/inbox_only，不建立消息关系、不授来源、SEND 或执行权。发送工具不会隐式登记，未登记时提示“请先调用 auriga_network_join”；完整发送能力仍受原有独立门禁约束。

测试分列公开 npm API 兼容、真实 NATS WSS 接缝和 Java/PG 服务端证据。夹具签名往返不等于全链路 Java/PG 验收，更不代表双 DSH 收发已通。

插件目录下运行 `node --test test/network/session-registration.test.js test/network/connection-runtime.test.js`。按 `deploy/compose/real-dsh/package-lock.json` 安装隔离基线后，运行 `node --test test/network/host/native/upstream-check.mjs test/network/session-registration-upstream.mjs`，核公开类型、真实工具 registry/SessionStore/JSONL/WSS 与文件账本。测试只使用临时目录和随机端口，controller 为公开 API 形状的最小适配，不调用模型。`node test/network/session-registration-mutations.mjs` 在独立临时副本中分别去掉 awaited flush 与旧代 fence，要求坏实现均通过 tsc、随后被特定断言检出；原生产文件保持原样。

`session/bootstrap-ready.js#bootstrapReady({registration,transport,trust,signal})` 由基础首建路径显式调用。helper 本身不接令牌、不发 register/tickets、不建/关闭 transport、不读写 ledger/host、不发 FETCH/RECEIPT/LOCAL_REGISTER/SEND，也不设置 session.ready 或 runtime.connected。原语测试或控制面夹具不替代真实 IAM/org 的跨服务验收。

### 登记后自动建立来源（NETN1-PLUGINSOURCE）

登记凭据与 binding 真正提交后，`session-registration` 内部通知 `source-control/controller`；重连会恢复已登记主会话。不会增加模型工具、来源选择、逐来源审批或 SEND。`auriga_network_join` 的成功仍只表示地址登记，不表示来源已可用。`connectionSourceClient` 经当前 NATS up/down subject 搬运 SOURCE_REGISTER/GET/REVOKE，完整验签后再核原 op、typed-local 六字段、映射二字段、requestId、epoch/boot、nonce、用途与受众。

来源记录与原 host ledger 共用 writer，首次来源写入将账本升为 v3；v1/v2 只有在完整登记证据仍在时可迁入，v3 缺来源部分失败关闭。同一提交保存稳定 Register op、不可变原业务体、原登记凭据、映射版本与 pending；每次真实 native resolver 成功后生成新的 opaque witness，并先落账再推送，最长 30 秒，不上传 sessionId/cwd/provider/正文。所有异步续体重核原生对象、provider identity、归档集、映射版本和连接世代。

Register 成功只保存原历史回执，随后重新见证并 Get；当前事实和原回执分开保存，Get 终态保留当前 revision，完全省略 valid_until。只有本账本当前 head 的自然 expired 观察允许以该 revision CAS 续代；revoked/stopped、已停发和已知非 head 拒绝续代。失败未知只用原 op/reconcile；只有已落账的 not_accepted/not_committed 才允许新 op，普通 ERROR/超时/断线不能换键。collab 的 not_accepted digest 复核原业务体；IAM 的 not_committed digest 仅作不透明证据保存。

见证 freshness 到期和单次请求超时只使当前观察不可使用，保留政策版本高水位，不推进停发 fence，也不撤销健康许可链；下一次必须重新实际 resolver、生成新 witness 再 Get。Register 的迟到历史回执仍耐久保存，但不能据此激活。宿主对象、provider、映射或停发 fence 的真实变化则继续耐久停链撤销，过期不能掩盖这些变化。存储屏障保留硬性 native/代际复核；纯 freshness 跨过落盘边界时丢弃观察，不把正常到期误作账本损坏。

本地 stop 先同步阻断续体，再在同一账本推进映射 fence、清当前观察并写稳定撤销 outbox；直接修改 binding 生命周期也在其提交内同时停发。公开 session/disposed、agent/disposed、workspace/session-stop 及宿主卸载触发停发，周期能力复核兜底归档/服务替换；没有当前 native 时不恢复冷会话。每条许可链只需一个原代锚点即可请求整链撤销。撤销不要求 native/Get/revision，独占保留名额，能越过在途 Register/Get；IAM 已提交且 lineage_stopped=true 才确认成功。连接丢失保留 outbox，下次严格 READY 恢复；插件关闭也落本地停发，存储结果不明保持失败关闭，不能承诺远端已撤销。

每 node 一个常规名额加一个撤销名额，请求自受理起最多 30 秒，超时释放名额并保留原 op/outbox。常规来源观察最多每 15 秒刷新，失败/未决最少间隔 1 秒，撤销未决间隔 30 秒；撤销优先。协议 limits 只冻结并发/期限，未给队列数值，本实现保守限制为最多 128 个活动或仍有未决操作/outbox 的来源，不能换 local/op 绕背压。原操作、终态回执及见证历史永久保留，磁盘使用随历史增长；尚未实现外部归档或恢复管理入口。无已提交确定结果的 op 可能长期 pending（backlog L30），插件不删除它来解锁。

验证：插件目录执行 `node --test "test/network/source-control/*.test.js"` 和 `node test/network/source-control/mutations.mjs`。WSS 测试使用真实随机端口 NATS/TLS WebSocket、正式 JSON 帧与文件账本，collab/IAM 为明确的契约 fixture，覆盖自动建立、关闭插队撤销、迟到 Get 和重开账本原键恢复；不能当作真实 collab/PG 或双 DSH 验收。mutation runner 只改本工位 cache 副本，去掉耐久 await 与旧代 fence 的两个坏实现均须编译成功，再由断言检出。服务端仍须先实现 IAM 无版本整链撤销、已提交拒绝回执/停链 presence 和 collab source schema 注册（L30/L31）；插件不会用夹具成功冒服务端已接线。未来 SEND 仍须独立实现签前第五 RPC 与业务版本复核。

调用方必须先经固定 IAM HTTPS register 校验本次 `{tenant,realm,node,device,created:true}`：tenant/device 等于当前真实设备 JWT，realm 等于受批准安装配置；transport 属于该设备新票建立的当前连接，trust 由安装根批准。helper 无法从这个普通对象证明来源，也不会从下行帧取得 created/tenant/device。信封没有 tenant/device，签名只直接证明 realm/node/incarnation/application epoch；tenant/device 的绑定依赖上述可信注册、票据和 transport 链。

每个 transport 同时只允许一次尝试；本次随机生成 requestId/channel_nonce/boot_id，捕获 transport.epoch 与 trust.version，恢复 hint 固定为空初值。候选 incarnation/正 uint64 epoch 先只作未可信验签参数，完整原对象（含未知可选扩展）交原严格 verifier 验签，固定 protocol_response、有效根批准业务键、realm/node、requestId/nonce/audience；再核正式 READY_RESULT 必需字段、恢复字段及 required_features，且 node_identity 与签名 audience 一致。应用 epoch 由签名接受，与客户端连接 epoch 无关。仅 ready 返回深冻结 `{identity:{tenant,realm,node,nodeIncarnation},readyResult}`；其他状态/ERROR/非 READY 均失败。超时默认 5 秒，取消、连接代际变化、异常、成功均退出自己的消息/abort 监听；刷新后及返回前重核当前尝试。

输出不赋业务权，也不是可持久保存或重复消费的初始化许可。基础 runtime 先取得原 host store 单写者 handle，再注册并在锁内 load 一次；已有完整账本先核结构、原身份及权威 tenant/realm/node，从原账本取 incarnation。普通设备缺账本仅当前真实 created=true 可以用 helper 验签结果，经原 emptyState/handle.commit 原子首建。写入未知消费本次许可并关闭，不能重复 initialize。

云端 DSH 若在注册后、首次握手前中断，后续从受控套接字得到 HTTP 200 和明确的 created=false 时，允许在原单写锁内探测首次连接。探测请求必须携带 first_connection_only=true，Collab 在节点行锁下确认没有旧连接和登记历史后才能接管，旧平台会拒绝未知字段，不降级为普通握手。只有当前请求的签名 READY_RESULT 证明连接代次为 1、提交游标和保留低位均为 0、地址高水位和登记修订均为 0 且无回执检查点，才可为同一身份一次性提交初始账本。已有未读消息不代表曾经消费。已有账本仍严格恢复；不会改写 created 或重置已使用节点。若平台已接受首轮握手但响应或写入丢失，无法证明首次连接，须保留现场排查。

普通设备 created=false 且缺 ledger、首次响应丢失、落盘前崩溃/写入未知、后来丢 ledger 始终失败关闭。普通重新登录不保证获得新 device/new node，不能承诺因此自动恢复。若保有完整原账本，只能在原身份与所有恢复证据校验通过后继续；若账本确实缺失，当前没有已验收的恢复入口，需主控另行完成平台侧设备退役/新设备登记恢复流程的验收。只有权威注册实际返回新 node 的 created=true 才能重新首建。插件不提供自动修复或重置入口，缺账本状态保持 unavailable。不能删除账本、缓存 true、刷新旧设备或重用 helper 输出恢复首次资格。现有完整 ledger 的重连仍取原 incarnation；C2 失败后重试可继续该账本，不用 bootstrap 覆盖。

官方基础连接只在 HTTP 401 或明确的 network.revoked 凭据吊销时终止本机登录。网络功能关闭、平台租户、未兑换票配额等普通 403 仅关闭网络，状态为 unavailable / reason=forbidden，保留模型登录和 DSH 会话。票据两个期限的本地合理性检查统一容忍 ±60 秒时钟差；服务器仍决定是否兑换成功。消息桥顺序处理，公告刷新期间最多排队 64 帧，超限才以 message_backpressure 关闭。健康连接的暂时取票网络错误/超时/429/503 交原 transport 做有上限的指数退避，原连接继续可用；凭据吊销、普通 403、非法票据和密钥硬截止仍失败关闭。

### 同锁 C1 → 原子落账 → 新票 C2

现服务端 `NetworkMailboxWireService.prepareReady` 将同一 ingress 绑定到第一次完整 READY；仅相同连接身份、完整请求及应用 epoch 的原样重放可通过。helper 返回后若在该连接换新 requestId、channel_nonce 或 boot_id，服务端返回 `network.conflict`。helper 也不返回可接管的 nonce/bootId/session，因此不能直接把其结果置为正常会话 ready。

因此首建在 C1 helper 成功后，仍持原 handle 原子提交完整账本；随后失效 C1 尝试、取消监听并真实关闭其 transport/socket，再申请新票 T2、建立新 ingress 的 C2，以原账本完整身份和全新 requestId/nonce/bootId 正常严格 READY。只有第二次验签、身份与恢复字段全核过才 connected。两阶段都持同一锁，不复用 T1 或伪装第二连接；transport.epoch 与服务端应用 epoch 分别验证。C2 失败保留完整账本，后续 created=false 只严格加载并走正常新票，不再 bootstrap。

完整 keys 与公告按安装根验证原始 JSON/JCS，公告本身无 realm 字段，其 realm 归属由安装根及匹配的完整清单绑定。更高有效公告立即阻断旧 keys，版本/摘要/硬截止匹配且完整清单持久后才解除；写入未知不降高水位或恢复撤销键。连接/重连与有界密钥刷新复核固定端点，不添加定时轮询；硬截止关闭基础连接。

业务账本的恢复仍受已合服务边界限制：ledger 没有独立持久 resume_cursor，服务端 receiptReady 当前不对非零 checkpoint/revision/evidence 直接 ready。新初始化的账本在同一文件、同一写锁下持久保存独立 `receiptRevision`：只有 recipients/inbox/results/bodies/audit 变化才递增，删除证据也递增，不能重置。local 登记和来源操作仍递增总 revision、保留原 registrationRevision/高水位/pending/完整来源操作，不把总 revision 冒充消息回执检查点。仅从初始化以来未有回执证据变动的账本能证明回执 revision 为零；缺少独立记录的旧账本保留原总 revision，不推断或补写零。含 recipient 证据而无可证明 cursor 的账本保持不可用；reconciling/recovery_conflict/identity_rollback 均不变成 connected。不下载服务端 cursor、不伪造 revision0、不清除 pending/receipt 求 READY；本项只承诺基础首建和可证明 ready 的恢复。

2026-10-25 用户决定：同机隔离（含云端）整体推迟。`isolation.js` 是 runtime 与 HostPort adapter 共用的唯一隔离判定点，策略写在代码内，不读取工具参数、provider 配置或环境变量。local 与 managed 在登录、票据、信任根和真实宿主适配等条件满足后均可联网，无需先证明同机隔离。状态及 diagnostics 的 `isolation` 明确返回 `required:false / isolated:false / state:unisolated-development`；运行时首次启动记录一次“未隔离（开发阶段）”警告，重连不重复记录。

恢复隔离门禁前，须完成 local/managed 的进程、凭据、ledger 和 IPC 隔离验收并接入可信能力探测，再修改这一个代码判定点。profile 目录只用于耐久状态分区，不作为隔离证明；host 的去重、真实 flush、登录鉴权、授权及验签要求仍有效。本项策略变更不补齐下述生产 provider/managed 设备凭据缺口，也不代表真实双 DSH 验收通过。

## 可信注入的完整业务模式

`runtime.js` 的完整分支将生产 `ws` 工厂、NATS supervisor、根签名公钥清单、session、耐久 host ledger/local 分配器、防入侵策略及 consent 服务组合为一个 DSH 节点运行时。所有原生会话共享连接。发送工具的宿主参数为 `to/body/thread`，内部映射到已生成的 `AgentSendToolInput.target`，身份仅取 `exec.agent.session.id`。

`plugin.js` 在 connect 宿主中可选注入插件自有的 Cordis `aurigaNetwork` 完整 provider；它**不是 DSH 原生服务**，其业务/Host 端口仍由受信调用方提供。已有 Team MCP 登录/退出保持运行；基础官方 provider 不能补造这些业务端口。

provider 接口：

- `prepare({ accessToken, signal })`：沿原生登录设备凭据通道，完成权威 node 注册/准备并返回 `runtime-types.d.ts` 的 `PreparedNetwork`。只有权威首次安装结果可设置 `initialize=true`；本地 ledger 丢失不可据此重置 local 高水位。
- `ports`：`NetworkPorts` 定义了票据、固定可信端点公钥刷新、原生 HostPort、私有控制操作、来源绑定/目录、组织政策、提交及授权 outbox 发布端口。传入闭包或已绑定的方法，不接受浏览器/模型构造的端口。
- `prepareTicket`：每次连接与轮换请求新一次性票据，runtime 按 `connect-token.schema.json` 序列化 `auth_token`，按票据 SHA-256/base32 推导本次精确 up/down/reply subject。票据或访问令牌均不落盘、不进入 UI/诊断；普通失败由 supervisor 退避，401/403/吊销终止登录连接。
- `host`：必须实现固定 DSH 版本的真实 `HostPort`，包括 history/inbox 去重、显式 cwd/preset 创建与返回 true 的耐久 flush；不能将内存夹具注册为生产 provider。普通 prompt 不支持子 agent 的限制保持失败关闭。
- `network`：现有 host adapter 的登记、CONTACT_ASSIGN、在线 EXECUTION_ADMIT 端口。runtime 在 admit 外增加第二层 consent；同意对话不赋予自动执行权。ATTEMPT_BEGIN 直接通过已验签 session 发出，响应再次验签且核对 recipient/attempt。
- `submit/reconcileSubmission`：HTTPS 提交前将同一私有请求和幂等键耐久写入独立 outbound 文件；明确拒绝立即删除记录，结果未知保留最多 10 分钟，不盲目重放。全局最多 256 条、每个来源绑定最多 16 条，满时仅对此会话背压；恢复时对同一记录最多调用 3 次 reconcile，次数先落盘。没有 reconcile 端口时同样按操作/重启惰性清理过期记录。过期、重试耗尽或旧格式记录缺失年龄时记 outcome-unknown 诊断并释放元数据，不能宣称远端操作成功或重新发送。
- `publishConsent`：耐久 outbox 的幂等发布/重新核权端口，只有确认成功后才删除事件；每批仅附事件对应的 `requestId/digest/recipientIds`，不附其他来源、预览或原始签名帧。默认/撤销也须更新平台状态，不能只修改 UI。失败后事件保留，后续 snapshot/操作会重试。

真实 IAM 已提供设备 Bearer 专用的 `/api/iam/v1/network/register` 与 `/api/iam/v1/network/tickets`；固定根清单与公告端点分别为 `/api/collab/v1/network/keys`、`/api/collab/v1/network/keys/announcement`，官方基础 provider 使用这些正式端点。普通会话耐久登记沿上述第二阶段显式触发。managed 模式从 renderer 的 `AURIGA_DEVICE_CREDENTIAL_FILE` 读取独立托管设备凭据，经 IAM 专用 grant 换取短期设备 Bearer，复用同一 provider/lifecycle/runtime、宿主接线与 consent/接收控制。文件绑定 tenant/owner/instance，轮换先关旧代连接并按新 device 分区账本；停止、删除、成员移除与管理员吊销由在线实例/设备/成员权威核验。不会把 instance token 当设备令牌，真实入网与双端互发仍须独立验收。契约见 `contracts/auth/managed-device.md`。

本地 UI 通过 `/auriga/local-login/consent/{snapshot,decide,default,revoke}` 接真实 consent。路由先经过原生 admission/同源检查，再以当前 HTTP 请求绑定用户、检查本机登录与写请求 CSRF；浏览器不能声明主体或来源。视图沿用显式字段投影，不返回 ownershipRevision、授权证明、摘要、内部决策原因或 outbox。

浏览器固定使用上述认证 HTTP 桥，不读取同名 Cordis 服务，其他浏览器插件不能替换 consent 后端。授权元数据全局最多 256 条、每个已验签来源最多 8 条、最长 24 小时；普通 delivery 只保留当前页所需的临时指针，宿主回执确认后释放耐久暂存。容量/冲突属于单条拒收，返回统一 `network.target_unavailable` 回执并留本地审计，不能关闭整个运行时。contact_prompt 仅走 consent 的拒绝事件，由发布端驱动协议终态，不伪造宿主接受回执。

退出、凭据刷新失效、明确设备吊销、provider 卸载都会立即关闭发送入口、取消连接与订阅，晚到的 prepare/READY/验签结果不能恢复旧登录。文件写入结果不确定时保持失败关闭。密钥刷新统计在 runtime diagnostics；已知版本的缓存过期/写入失败仍可受限刷新；刷新成功后从 committed 游标重扫，不跳过暂时未知密钥的消息。

工具在 READY 成功后注册，断连、票据错误或握手失败时撤销。runtime 通过 `onClosed(reason)` 在存储清理结束后通知 lifecycle；意外停机显示 unavailable，并按 500ms 至 30s 的有界退避重建。退出/吊销会使 generation 失效，不触发旧身份重建。故障诊断只含固定原因计数与最多 64 条摘要。

首次连接尚未尝试账本提交时，socket 关闭/丢失、READY 超时等明确瞬时故障，允许在原运行时、原登记响应和原单写者句柄内退避重试。每轮先真实停止旧 transport，再取新票、建立新连接并重新验证新 nonce 的签名 READY；只有成功后才执行一次 initialize。退出、吊销、信任失效、协议/签名拒绝或写入未知不沿此路径重试。不持久缓存 created=true，也不把后续 created=false 改成 true；进程已退出且确实缺失账本的旧设备仍须权威恢复流程。

# v2 本地控制包与安装身份

日常公钥刷新以 12 小时为基准并加入抖动，始终受受签有效期限制；失败指数退避，不延长原截止时间。健康连接续票复用仍可用的信任快照，官方公告、未知钥提示及失效快照仍触发必要刷新。前驱与本地同代际同版本时必须摘要完全一致，落后前驱直接拒绝；跳过中间前驱只允许本地清单已过期的离线恢复。空缓存的 migration 模式同样要求已安装根签许可。

共同向量共 433 例：179 例调用生产 `verifyPublication`（包含 K3 重启恢复成熟期边界），13 个公告边界调用生产信任库的 `announce/assertUsable`，7 个签名域边界调用生产验签函数；K3 的 49 个运输授权转换、25 个离线追平、40 个全局确认证据向量分别调用生产 `verifyTransportTransition`、`verifyTransportCatchup`、`verifyTransportConfirmation`。合计 313 例走生产验证入口；另有 85 例为测试侧签发/投影/配置等策略夹具，不打入插件包。

35 例明确跳过：8 个 `node_control_binding` 属于 K3“节点确认身份”，由 I 使用独立 NodeControlPins 核认证 node_id，插件仍用 InstallationPins；27 个 `projection_access` 属于 K3“UID 与材料权限”，由 N/I/D 验专属 projector 的 UID、SO_PEERCRED 和私有材料卷，插件不承担组件投影器职责。每个跳过例在测试输出附带对应理由；不把跳过例算作插件通过。

生产运输验证入口 `verifyTransport` 支持由调用者提供 `transport_transition` / `transport_catchup` 证明，以及 `transport_confirmation`。根、安装域、最高运输代际/版本/摘要和隔离事实从独立 context 绑定；运输版本独立于业务 keyset。确认证据中的 challenge、now 和 expected_selectors 必须由可信查询及台账端口提供，不能从响应回填。另有两个入口装配测试验证正常路径及安装域、根和最高代际拒绝。这些纯验证证据不代表插件运输热激活、真实 TLS 握手或 NAS 正常入口已验收。

管理员也可在释放该设备信任目录的写锁后，用 `node scripts/network/export-installation.mjs --import-control <manifest.json> [新回执文件.json]` 离线导入。外层 manifest 仅含 `controlManifestFile`（现有 `--control` 导出所用 manifest 的相对路径）及 `networkDirectory`（该 profile 的 `auriga-connect/network` 目录）；内层导出 manifest 仍指定独立安装文件、公有控制包与已核对的 tenant/realm/target。此命令复用下述受保护 pin/钥及正常设备缓存，拒绝绕过存储写锁，输出标准签名回执，不需要消息连接。不要将私钥路径放进控制包或浏览器请求。

0.1.17 使用 K2 生成的 v2 schema。原生 DSH 设置的“消息网络”提供“公有控制包”文件选择、导入和“保存确认回执”。此入口沿用 DSH 主人认证及同源写入限制；不要求平台登录或先建立消息连接，托管模式同样可用。只导入公有 `ControlPackage`，不能从页面上传 pin、私钥、选择服务 URL 或重置历史。

安装器通过可信进程配置提供以下文件位置，不写入浏览器偏好：

- `AURIGA_NETWORK_INSTALLATION_PINS_FILE`：K 的 `InstallationPins` JSON，必须含本机已纳管的 pin。七个字段直接采用冻结类型，Ed25519 signing_spki 与 X25519 sealing_spki 均校验规范 DER 和算法；不新增客户端 enrollment。
- `AURIGA_NETWORK_INSTALLATION_KEY_FILE`：与选中 pin 的 signing_spki 精确匹配的 Ed25519 PKCS8 DER 私钥文件。只用于固定控制回执域，不能作为通用签名端口。
- `AURIGA_NETWORK_INSTALLATION_TARGET_ID`：可选的安装目标选择。未设置时，已登录端绑定已验证设备 ID；离线且没有已存设备身份时，文件中必须恰有一条 pin。pin 的 tenant/realm/target 与当前设备不符时拒绝。
- `AURIGA_NETWORK_MIGRATION_PERMIT_FILE`：可选公有根签迁移许可，供已有 v1 缓存一次性切换；不长期兼容 v1 实时验签。

这些路径必须是独立安装管理通路配置的绝对路径。拒绝符号链接、硬链接和非普通文件；POSIX 文件 0600、父目录 0700，Windows 由安装器配置主人/运行身份专用 ACL。私钥和 pin 应经相同独立安装流程在 C/I 登记，不能把平台 JWT 或未登记的随机钥当作设备确认身份。

导入先暂停本机消息通路、释放唯一信任缓存写者，再校验安装根、scope、目标、控制摘要和 challenge；控制与签名回执持久保存于正常设备的信任目录，然后恢复原登录状态。导入期间退出登录不会被恢复成已登录。回执可离线保存交回独立管理机；在线后从固定控制端点补报，核对 `IsolationRecord` 的 scope/revision/digest/challenge 后才确认发送成功，失败保留队列且不会阻塞其他回执补报。回执发送成功不代表解除隔离：C/I 的新链 READY、身份泄露与隔离策略仍独立执行。
