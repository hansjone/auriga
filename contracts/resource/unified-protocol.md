# P1-K 统一资源协议

本文件和 unified.schema.json 冻结 P1 公共边界。新增公开 Schema 先查询 unified-registry.json，再集中登记。旧插件 HTTP、事件及 v1 消息继续遵循原语义。新增目录协议接收 plugin/skill，tool 的分支保留供后续期按下述矩阵开放。

## 版本、下载与回报

UnifiedResourceIdentity 绑定可信 tenant、kind、packageId、versionId、严格 SemVer 及原始 manifestDigest。所有 ID 必须由服务端解析归属并比较。UnifiedResourceRef 同时绑定发行声明、精确制品列表与租约。manifestDownloadPath 和 downloadPath 必须是同源平台 locator，每次请求重新核验可见性和归属，摘要知识不能授予访问。

成员票据绑定认证 tenant/owner、clientId、identity、installationRevision、制品范围及截止时间。下载同时验证当前身份、客户端绑定、安装修订、票据及租约，票据不放进 URL 或事件。直接清单/制品端点按当前版本 ACL 检查，草稿仅作者和获权审核人员可读，已发布仅可见成员可读，跨租户及旧插件 ID 返回404。管理员读取原始清单仍需当前审核权限。下载原始清单后先核验原字节摘要，再与已验证 envelope 比较后解析。

写操作带 If-Match 和 Idempotency-Key。幂等键绑定完整请求指纹，指纹变化返回冲突。installationRevision 是成员安装 CAS 代次，selectionRevision 是实例资源选择代次，generation 是实例规格代数。相同 selectionRevision 的重试锁定精确版本与字节，乱序选择不得覆盖新选择。续签只刷新同 identity/摘要/releaseSequence 的签名和租约，保留 selectionRevision，规格变更仍递增 generation。

202 表示接受意图。applied 要求报告 identity、installationRevision、selectionRevision 和 generation 与当前期望完全相等，observedGeneration 等于 generation，且宿主公开 catalog 已确认名称与实际来源。member 来源仅表示成员自报，node 来源只能由已认证调度节点上报，服务端从认证通道决定来源。失败状态包括 failed、pending_restart、superseded、overridden、expired、revoked。失败保留 errorCode 和原安装，禁止把未知来源/状态计为 applied。云端 C 仅观察和回报宿主来源，D 为共享内容唯一写者。

### installationRevision 的分配与传递

installationRevision 由 resource 服务（A）分配并持久化，是成员对某资源的安装 CAS 代次，首次为 1。每次成功安装、更新、启用、停用或卸载都在同一事务内以当前代次为 CAS 前置条件加 1；失败的 CAS 不改变代次，幂等重放不重复增加。卸载保留代次记录，重新安装继续递增，不能重置为 1。签名或租约续期只刷新可信声明，不改变 installationRevision，也不改变既有选择代次。它不等同于 releaseSequence、selectionRevision 或 generation，同一批中的不同资源可有不同 installationRevision。

期望值沿 UnifiedResourceRef.installationRevision（proto 字段 installation_revision=8）逐项传递：ResolveUnifiedResourcesResponse.resources → node InstanceSpec.unified_resources；UnifiedResourceWorkspace.Snapshot.resources 保存相同的期望条目。使用现有嵌套类型，不另造整批共用的 installationRevision，也不得从节点自报的 reports 推导期望值。JSON Schema/OpenAPI 只增加可选传输字段以保持既有结构兼容，但 A 的新下发必须填正整数；缺失字段或 proto 默认 0 都不能满足 applied 条件。

A 下发每个资源条目前必须通过 `unified.schema.json#/$defs/UnifiedResourceDispatchRef` 校验。该 Schema 复用 UnifiedResourceRef 的字段定义并要求 installationRevision，覆盖正常资源和 REMOVED 墓碑。旧数据读取继续使用 UnifiedResourceRef。Snapshot 保留原 8 参数构造器，resources 默认为空列表，期望资源仍须由新下发补齐。desiredState 继续使用可选字段和缺失时的旧 enabled 推导规则。

云端节点（D）和 Desktop 都原样回报下发的 installationRevision，不能自行分配或使用其他计数器代替。接收方按当前持久化的期望值比较 identity、installationRevision、selectionRevision、generation，四者全部相等且 observedGeneration 等于 generation 才可计为 applied；正常报告来源和宿主来源确认门禁继续生效。旧代次乱序回报不得覆盖新状态，不匹配返回 resource.state_conflict。续期后仍以原 installationRevision 接受回报，不能把续期误当安装更新。可复用夹具见 installation-revision-fixtures.json。

### 期望状态与卸载墓碑

UnifiedResourceRef 新增 desiredState，HTTP/JSON 枚举值为 ENABLED、DISABLED、REMOVED。proto 字段 desired_state=9 为 optional UnifiedResourceDesiredState，分别对应 UNIFIED_RESOURCE_DESIRED_STATE_ENABLED、UNIFIED_RESOURCE_DESIRED_STATE_DISABLED、UNIFIED_RESOURCE_DESIRED_STATE_REMOVED。ResolveUnifiedResourcesResponse.resources、InstanceSpec.unified_resources 和 Snapshot.resources 逐项保留该字段。消费方在字段存在时优先使用它。旧数据缺失时才按 enabled=true 推导 ENABLED、enabled=false 推导 DISABLED。显式 UNSPECIFIED、未知枚举或 null 均拒绝，不能回退。enabled 原字段继续保留，新生产者将 ENABLED 映射为 true，将 DISABLED/REMOVED 映射为 false。

卸载时 A 持久化新的 installationRevision，并在期望资源列表保留 desiredState=REMOVED 的墓碑，携带完整 identity 和该新代次。节点必须能够从当前规格取得它，不能在下发前删除条目。DISABLED 表示停用并保留安装，REMOVED 表示清除该安装内容。节点执行前核对当前规格的 identity、installationRevision、selectionRevision、generation，旧墓碑不得清除更新代次的安装。节点完成清除后原样回报四元组、observedGeneration 和 state=removed，正常认证来源检查继续适用。

卸载动作的成功应用确认以匹配当前期望的 removed 回报表示。仅有 state=applied 或 disabled 不能触发墓碑回收。A 在接受 removed 确认后，将已确认墓碑从下一 generation 的期望资源条目中移除，由 workspace 发布相应规格。当前 generation 内保留墓碑，失败、清除未完成、缺失或不匹配的回报均继续保留。不匹配返回 resource.state_conflict。回收时再次比较当前持久化的四元组，期间重新安装或其他变更已产生新代次时，旧 removed 回报不得删除新条目。墓碑回收继续保留安装 CAS 代次记录，不能因回收重置 installationRevision。可复用夹具见 desired-state-fixtures.json。

## 信任、迁移与撤销

所有签名按既有独立 release/revocation/downgrade 根验证，保留原 UTC 时间文本，JCS 去除顶层 signature 后验 Ed25519。v1 仅接受 schemaVersion=1/purpose=plugin，v2 仅接受 schemaVersion=2/purpose=resource。v2 artifactDigests 必须与原始清单集合精确一致、去重并按字典序排序。租约截止 expiresAt 必须等于 envelopeNotAfter 和 revocationsExpiresAt 的较早值，两个可信声明各自最多24小时。

统一目录插件仅用 v2，不创建旧 v1 迁移证明、双摘要关联或续签截止。旧接口在分期期间独立保留；旧迁移类型/夹具待第三期清理，不能作为新目录发布前置。

高水位按 tenant/package 保存最高 releaseSequence、versionId、manifestDigest，同序号须同字节。恶意撤销同时按版本身份及清单/制品摘要匹配，复用恶意制品的版本一并撤销。普通 withdrawn 不写恶意撤销表。

撤销后从已安装高版本回落到有效 required/default 规则时，resource 将单次 `UnifiedDowngradeAuthorization` 放入 `UnifiedResourceRef.downgradeAuthorization`；成员安装、下载票据、节点规格沿同一引用传递。`reason=revocation` 必须有 `ownerId`，消费端须同时核对可信成员、instanceId（Desktop 使用 clientId）、精确 identity、from/toReleaseSequence、独立 downgrade 根签名、最多10分钟有效期和已消费 authorizationId。普通下架、卸载或降低规则版本不自动签发。授权消费后仍保留最高高水位，重复准备只能延续同一已绑定安装，不得用于新修订重装。

端侧正式落盘路径：`UnifiedLedgerFile.installations[].resource.downgradeAuthorization` 保存安装所绑定的完整签名授权；`UnifiedInstallation.resource` 和 `UnifiedDownloadTicket.resource` 复用同一字段，无需允许 ledger 任意额外属性。`UnifiedTransactionFile.downgradeAuthorization` 保存正在执行事务核验过的同一授权。持有宿主变更锁时，先核对可信身份、精确目标及高水位，再将 authorizationId 原子写入 `UnifiedHighWatermarksFile.consumedDowngradeAuthorizationIds`，持久化事务后才能切换可执行内容。恢复只允许完成同一事务，不允许凭已消费授权新建安装；失败、回滚、卸载、ledger 清理和重启均不能撤销消费或降低高水位。ID 存储达到上限时拒绝新降级，禁止淘汰旧 ID 绕过防重放。Desktop 接线遵守此写入顺序；节点继续使用其受保护状态内的同等持久消费记录。

resource 的自动签发配置为 `auriga.resource.downgrade-kid` 与 `auriga.resource.downgrade-key-file`，必须使用独立于 release/revocation 的密钥，消费端信任同一 downgrade 公钥；缺失时回落失败并保留可重试错误。现有离线人工授权密钥的使用策略由部署方决定，不得将 release/revocation 密钥复用为自动授权根。

云端节点复用清单原始字节、v2发行、制品摘要与撤销/租约校验，plugin payload 以 tgz 只读提供给独立容器 supervisor，启动 DSH 前通过公开 `dsh plugin --profile web remove/add --ignore-scripts` 清理旧受管包并安装已核验 payload；不按 SKILL.md 解包。镜像须提供已锁定的 pnpm 和公开 CLI。加载状态由 `PluginManager.listBundles` 的版本、enabled、installed、error 与每行实际 entryId 联合观察，只有真实加载后才回报 applied。独立 guardian 到期先停整个实例，私有新会话启动前清理所有历史受管 npm 名称；清理、CLI 或观察失败均失败封闭。L0 核心包及 `@deepseek-ai/` 部署命名空间不由统一目录覆盖。

## 固定目录和 guardian

不覆盖或复制任何上游预设行，也不向预设的 customSkillDirs 追加目录。只通过 Cordis 的 insert 操作新增宿主级 `auriga-shared-skills` 行，插件为 `@deepseek-ai/dsh-skill-filesystem`，独立 providerName 固定为 `auriga-shared`，includeDefaultRoots=false、watch=true、customSkillDirs 仅包含由可信绝对 DSH_HOME 推导的 `auriga/skills-active/current/`。宿主注册到全局层，cordis/standard/ptc 各自保留原提供者并合并读取共享目录；DSH 升级继续加载新的上游预设，不被我方快照冻结。该根下一层直接为 `<name>/SKILL.md`，登录身份只在可信运行期记录中保存。真实 YAML 输入和期望输出由 cordis-upgrade-fixture.json 索引；原文、已有表达式和用户配置保持不变。同一我方行且配置相同则不重复添加；我方行重复、配置冲突、providerName 被占用或 YAML 错误时保持原文件并拒绝共享。D/E 必须逐项消费夹具，并在受支持的真实宿主上核实各预设的共享与原有 Skill 均可见。

身份根为 `<DSH_HOME>/auriga/resources/<tenant>/<owner>/<client或instance>/skills/`，内部包含 `cache/<sha256-hex>/`、`staging/<transactionId>/`、`ledger.json`、`receipts/<packageId>/<versionId>.json`、`transactions/<transactionId>.json`。五类文件都有必填 schemaVersion=1，拒绝未知版本、未知字段、符号链接和身份不匹配。

- ledger.json 使用 UnifiedLedgerFile，C 唯一写入，E 只读。revision 是文件 CAS，选择代次与规格代数独立保存。
- 安装回执使用 UnifiedReceiptFile 的 installation 分支，C 唯一写入，E 只读。E 的停用回执使用同一 Schema 的 disable 分支，位于 `<DSH_HOME>/auriga/guardian/disable-receipts/<receiptId>.json`，E 唯一写入，C 只读；不得覆盖 C 的安装回执。
- transactions/<transactionId>.json 使用 UnifiedTransactionFile，C 唯一写入，E 只读。C 激活前写 prepared，切换后写 switched，ledger/回执均持久化才写 committed。E 的隔离恢复日志放在自己的 state.json.pendingIsolation。
- `<DSH_HOME>/auriga/guardian/state.json` 使用 UnifiedGuardianStateFile，E 唯一读写，C 可只读观察。
- `<DSH_HOME>/auriga/guardian/high-watermarks.json` 使用 UnifiedHighWatermarksFile，E 唯一读写，C 只读。包含统一资源高水位和已使用降级授权；不为新插件创建迁移标记。C 暂存待激活数据，E 独立验签并原子持久化高水位后，C 重新获取锁核验 E 的 active 状态和完全相同的身份/代次/字节才切换 current；C 不直接写高水位，也不在等待 E 时占锁。

所有 C/E 文件和 current 切换共用 `<DSH_HOME>/auriga/guardian/host.lock.d/` 目录锁，不依赖原生 Node 模块或额外二进制。Node fs.mkdir(path) 必须不带 recursive，只有创建成功者获锁，EEXIST 表示竞争失败；不得把已存在目录当作自己获锁。Windows 使用本地 NTFS、Linux 使用本地支持原子目录创建的文件系统，所有竞争者使用同一个已核验的绝对路径、同一卷；拒绝网络盘、链接、重解析点、路径别名和不能保证原子 mkdir 的文件系统。guardian 必须单实例，所有写者共同遵守本协议。

获锁后写入 owner.json，格式为 UnifiedHostLockOwner：schemaVersion=1、随机 lockId、role=C/E、pid、processStartedAt、createdAt、bootId、monotonicMillis、leaseDurationMillis=30000。启动时间由当前进程记录，E 用自己可信的子进程启动记录核对，PID 存在并不能证明是原进程。owner.json 使用同目录临时文件原子替换；记录尚未完成、格式错误或进程身份无法确认时其他竞争者等待或放弃，不能进入临界区。租约从获锁时的单调计数开始，固定上限30秒，不续租；耗时下载、验签、停进程均在锁外，锁内只做最终复核及短持久化事务。

正常释放者在锁内核对 lockId 与自身记录后移除 owner.json 并 rmdir 锁目录；任何一步失败都保留失败状态并拒绝假称已释放。

**主动获取时的僵尸锁回收（市场 `host_busy` 自愈）**：C 与 E 在 `mkdir` 撞 `EEXIST` 时可调用同一套原子回收原语，仅在下列已证明陈旧条件下改名移出后重试一次获锁：

1. 宿主 bootId 已变（跨重启）；
2. 同 boot 下持锁 PID 已死且单调租约严格超过 `leaseDurationMillis=30000`（含崩溃残留的 `role:E`，但 **C 不得**回收同 boot 下仍属 E 角色的锁，保留 `foreign_role_active_boot`）；
3. `owner.json` 缺失/损坏且锁目录 mtime 距今 **>60000ms**（刚创建的无 owner 目录仍视为并发写入中，禁止回收）。
   获取与回收必须先争用同目录下的 `host.lock.gate.d`（不带 recursive 的 `mkdir`，并独占写入 `holder` 为 `UUID\\npid\\n`）串行化：持门闩期间完成 inspect→rename→二次核对→恢复或清理→重试 `mkdir host.lock.d`→写入 `owner.json`；退出时仅当 `holder` 仍是本进程原文才删除门闩。门闩超时按竞争失败处理。获取路径上仅当 `holder` **整文件**精确匹配 `UUID\\npid\\n`（含结尾换行、无多余字段）、年迈且记录 PID 已死时，才以 `host.lock.gate.reclaiming`（`wx`）串行化后原地 `unlink holder`+`rmdir`；**空门闩、空/截断/缺换行/多余字段的 holder 一律视为仍占用，禁止获取路径清理**；**禁止**对门闩目录 `rename` 换主。无 `host.lock.d` 时若仍残留 gate/`reclaiming`，E 的 `recoverLock` 仍须停写后清理；有主锁时同样在停写后清理这些标记。回收须：原子 `rename` 到同目录独占回收路径 → 二次核对 `lockId`（或确认仍无 owner 且目录仍年迈）→ 先完整校验目录条目的**名称与普通文件类型**再清理 `owner.json` 与已知 `owner.json.<uuid>.tmp` → `rmdir`。核对失败时仅在正式路径**完全不存在**时恢复；若并发者已 `mkdir`/写入，保留隔离目录、不得改动正式路径。除 `ENOENT` 外的文件系统错误码（含 `EMFILE` 等）视为仍占用、禁止回收；仅解析/schema 无效才按 corrupt 并用目录年迈判据。不得继承旧 lockId。持锁进程仍存活、租约未过期、或无法证明陈旧时，仍按竞争失败处理（C 保留 `hostLockOccupied`）。

受管停写后的完整 E 恢复（阻止新启动、确认写者退出、串行清理）仍由 E/`supervisor` 负责；上述获取期自愈不取代该流程，也不允许仅凭墙钟、PID 重用或未知身份回收。超租约但写者仍运行时，E 必须先阻止新激活并确认退出才可清理；无法安全停写就 blocked。C/E 每次提交前重新核对自己的 lockId 和租约。策略与并发争锁预期见 host-lock-fixtures.json。

首次激活时，C 先持锁将精确 ResourceRef 写入 ledger 的 applying 安装项，并持久化 prepared 事务及 staging 字节，然后释放锁。E 从这些文件独立验证完整待激活集合，持久化高水位后将 guardian 写为对应 selectionRevision/generation 的 active，表示该集合已获可信激活许可。C 再持锁复核许可、ledger 修订、完整资源集合和 staging 字节，才切换 current 并写 applied 回执；许可本身不能当作安装成功。E 不等待 C 的 applied 回执才授权，避免双方互等。失败或修订变化均重新验证，不能沿用旧许可。

锁内重新读取并核验文件 revision、可信身份、待停用回执、guardian 状态和高水位，禁止依据加锁前快照写入。文件更新写同目录临时文件，flush/fsync 后原子替换并持久化父目录。Windows 使用等价的持久化替换 API。读者持同一锁，原子替换失败或状态未知时失败封闭。固定根和隔离目录禁止链接与跨文件系统移动。

Desktop 停用完全由 E 独立完成。E 先持锁将 guardian 状态设 stopping 并记录 pendingIsolation，释放锁停止整个 DSH 进程树，确认退出后重新持锁进入 isolating。C 此时已停止运行。E 重新核验归属，将 `skills-active/current/` 原子改名为 `skills-active/quarantine/<transactionId>/`，不原地遍历删除；确认 current 缺失或为空且隔离目录归属匹配后，先持久化 disable 回执，再把 state 写为 private_only。若 current 原已为空，也写同样回执。rename 后崩溃时按 pendingIsolation 恢复并补齐回执。隔离失败、进程未停或无法确认清空则 blocked，拒绝启动。

C 下次启动先持锁读取未处理 disable 回执，验证 tenant/owner/host 和路径归属，用 cleanup 事务清理隔离目录并标记 ledger.processedDisableReceiptIds。回执不得删除，高水位不得回退。清理失败保留回执和原状态。C 不得从旧安装记录自行恢复共享目录，必须等 E 联网重验并授权新激活。历史会话可查看，private_only 必须新建会话，原上下文不能恢复执行。

guardian 全部转移、守卫和动作见 guardian-transitions.json。未列转移默认拒绝。验证失败且进程仍运行则 stopping，已停止则 isolating；blocked 可重试清理，private_only 恢复共享须在线重验并先停进程。verifying → active 必须满足 noPendingIsolation：上次隔离日志已恢复，必要停用回执已持久化，遗留清理已对账完成；仅有新在线验签不能跳过恢复。active 的每次 tick 都要求租约、身份和时钟仍有效，任一失效立即停机。

防回拨字段固定在 UnifiedTrustedClock，持久化已见最大可信时间、最后可信时间及来源、bootId、最后单调毫秒数和当前租约的单调截止。相同 bootId 下以单调截止为租约主判据，计数不得降低；墙钟回拨有120秒有界容差，wallNow < maxObservedTime - 120000ms 才按回拨触发停机隔离，边界内正常校时可继续。有效时间仍按转移文件公式单调推进，同时核对 UTC 截止；容差不能重置 maxObservedTime、降低可信时间或延长任一租约截止。不同 bootId 的计数不可比较，离线重启不重开窗口，必须先停机隔离才能以私有新会话启动，恢复共享需要新的在线可信时间。D 在云端执行等价行为，C/E 的 Desktop 文件所有权约定由 D 映射到自己的可信执行器。

## 服务端授权矩阵

基础 resource.packages.upload 只授予上传基础能力。skill/text-only 还须 tenant/owner、L3共享、内容扫描及风险下限校验。plugin/npm-tgz 走统一 L3 流程，至少 R2；原 L0–L4/private 能力补齐前继续保留旧接口。tool/online、tool/offline、tool/git 在 P1 全部拒绝，后续分别启用细分授权、端点/凭据与网络检查、二进制来源/平台检查、固定commit和隔离构建授权后开放。未知 kind/delivery 默认拒绝。

审核/发布每次核验当前版本修订和原始摘要。R1 至少一名非作者，R2/R3 至少两名不同非作者且一名安全资格审核者。role=security 由服务端资格验证。同一人多个角色只计一次，作者禁止审核/发布。风险只可上调，内容或风险变更递增修订并清空旧审核。分发使用 resource.distributions.manage，且当前目标实例/主人/节点归属有效。原始清单和制品必须逐次授权，票据和 locator 均无法绕过 ACL。

## 安全审核资格与发布复核

安全审核资格唯一来源为权限 `resource.versions.security_review`。服务端从现有可信输入 `ResourceAccessInputs.permissions` 读取审核者在资源所属租户的当前有效权限，禁止从客户端请求、历史审核记录或其他租户权限推断资格。内置角色仅 owner 默认拥有，admin 不默认拥有。owner 权限由内置角色目录对齐，不能单独撤销其安全审核权限，移除 owner 角色才能撤掉这项来源。通过自定义角色授予的安全审核权限可以撤销。A、B 线按此范围实现撤销。此权限不替代普通审核所需的 `resource.versions.review` 或其他既有授权门禁，owner 身份仍须通过当前有效权限检查。

客户端 `role=security` 只是职责声明。提交审核决定时核验当前资格，无资格、跨租户或作者自审返回 `common.forbidden`，不能降格为普通审核后接受。发布时再次按资源租户解析每名审核者的当前可信权限；资格被撤销、无法解析或租户不匹配的安全审核不再计入审核人数和安全审核人数，不沿用提交时的资格快照。有效普通审核仍可单独计数，但不能替代安全资格。资格无法确认或人数不足均拒绝发布，返回 `resource.review_required`。

只计同一租户、当前修订与原始摘要一致的 approve 决定。作者不能审核自己的提交；按 tenantId + reviewerId 去重，同人同时具有 general/security 两种职责仅算一人，但有效 security 职责仍满足安全审核要求，记录顺序不影响结果。R1 至少一名不同于作者的审核者；R2/R3 至少两名不同的非作者，其中至少一名具有当前安全审核资格。发布的其他实时授权检查继续适用。

机器规则见 `unified-authorization.json`，可复用的服务端输入与期望结果见 `security-review-fixtures.json`；夹具中的 principal/currentPrincipals 均为测试注入的可信服务端输入，不是 HTTP 请求允许提交的字段。

## HTTP 条件写入与分页

所有 Unified 写操作必填 If-Match 和 Idempotency-Key，成功响应提供 ETag。初次创建使用 `"0"`，已有对象使用服务端当前修订的 ETag。缺失前置条件返回 common.validation_failed，旧 ETag 返回412 common.precondition_failed。票据/下载 POST 的 ETag 绑定当前安装修订，不能绕过撤销或实时授权。成员列表必填 clientId，可带 kind、limit、cursor；分发列表支持 instanceId、kind、limit、cursor。游标绑定认证租户、过滤条件和快照，拒绝换过滤条件复用。limit 默认50，范围1到200。

所有 Unified 下载 locator 必须满足 Schema 同源相对路径，客户端拒绝绝对URL、`//`、编码路径穿越、query、fragment及重定向，不向其他来源携带凭据。新增管理员分发创建、列表、详情都要求 resource.distributions.manage 和600秒内 step-up。
