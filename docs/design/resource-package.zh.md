# 统一资源包规范

本稿覆盖插件、skill和工具，skill作为首个按本规范接入的新类型。用户于2026-11-12确认D1–D11全部按推荐执行，第10节已固化为实现要求。契约草案与后续实现以此为依据。设计基线为主干 `0f7b2712329b9416260e755803dcb182a4ad1a5e`，现有实现依据为资源契约、services/resource、PR304管理台和PR308成员安装链路，客户端布局依据clients/installer。Skill原生格式与加载详见专项文档。[Skill类型专项](skill-market.zh.md)

## 1. 统一模型与存储

资源由packageId标识，kind为 `plugin | skill | tool`。`agent-preset`预留为后续类型，接入时补专属结构与权限。名称在租户和kind内唯一，packageId/versionId由服务端生成UUIDv7。owner、tenant、提交者与审核者来自可信认证上下文，清单author只描述展示作者。

每个资源拥有不可变版本，包含严格SemVer、一份UTF-8 `auriga-resource.json`清单、零至多个制品及发行声明。版本经历draft、pending_review、approved、published、deprecated/withdrawn，rejected恢复draft后重新送审。审核绑定清单摘要和版本修订，内容或清单变化清空审核。发布后字节冻结，修改任一项须创建新版本。作者不能自审或自发。

PostgreSQL保存资源、版本、清单索引、制品引用、审核证据、发行声明、分发意图和审计引用，沿用tenant隔离与RLS。制品按已验证的SHA-256内容寻址，逻辑对象键同时含tenant。物理去重可复用存储层，授权与保留引用独立计算。已知摘要不会授予下载权限。

统一关系为资源→版本→清单和制品引用→审核证据→签名发行→精确目标选择→应用回报。在线工具版本冻结端点配置，远端服务的实际内容由运营方维护。

## 2. auriga-resource.json 与签名

### 清单字段

公共字段含schemaVersion、kind、name、version、description、author.displayName、license、permissions、runtimes、artifacts、signature。name为1至64字符小写kebab-case。plugin.packageName保留npm原名，容纳scoped插件。目录 name 与 npm 名分离，新旧目录 ID 独立，不建立数据迁移关联。

permissions包含工具标识、外连主机与数据范围，供审核与授权展示。runtimes声明node/python/java版本范围，安装回执记录最终精确版本。artifacts每项含id、role、digest、sizeBytes、mediaType、os、arch。role为payload、source_snapshot、lockfile。kind专属段分别为plugin、skill、tool。tool.delivery按online、offline或git分支校验。

plugin段含packageName、dshVersionRange。skill段含entry=SKILL.md、contentProfile=text-only、dshVersionRange。offline工具含平台入口，git工具含固定仓库commit、源码/锁文件引用、packageManager、installScripts=false和入口。入口为相对工具根的path和argv数组，执行器直接启动进程，避免shell拼接。

JSON Schema草案在 `contracts/resource/package.schema.json`，根引用Manifest，定义PluginManifest、SkillManifest、OnlineManifest、OfflineManifest、GitManifest及Envelope。OpenAPI的UnifiedManifest与UnifiedEnvelope引用这一来源。

首次上传和更新插件或 Skill 时，同一份清单须含中英文标签 `localizedTags` 和使用说明 `usage`。市场从版本清单读取这些内容。

### 哈希与独立签名

清单放在被引用制品之外，防止自引用哈希。新UnifiedVersion.digest是清单原始UTF-8字节SHA-256，每个artifact.digest是制品全部原始字节SHA-256。signature字段为 `{ "mode": "detached", "algorithm": "Ed25519" }`，实际kid/value存独立发行声明。服务端保留原字节用于下载与重签，JSON键重排、文本换行和重打归档都会改变摘要。

上传使用multipart，metadata含version、expectedDigest和可选changeNotes，manifest为原始清单文件，artifacts为与清单数组顺序一致的二进制数组。在线工具提交空artifacts。全部制品核验通过后，事务登记不可变版本及引用。离线导出可把清单、发行声明和 `artifacts/<sha256-hex>` 放在同一传输容器，消费端逐项核验内部引用。

统一发行声明schemaVersion=2，statement.purpose=resource，绑定kind、name、version、manifestDigest、artifactDigests、issuedAt，外层绑定tenantId、packageId、versionId、releaseSequence、notAfter与signature。artifactDigests按去重后字典序排列并与清单精确相符。完整对象去除顶层signature后做RFC8785 JCS和Ed25519签名。

沿用独立发行/撤销/降级密钥根、UTC原时间文本和最长24小时有效期。统一目录插件仅使用 schemaVersion=2、purpose=resource 的清单签名。没有正式发行或需要保留的现场数据，不再实现 v1→v2 双摘要映射、迁移证明、跨协议摘要别名或续签截止。旧接口仅为分期保留，不与统一目录双写；开发栈由主控重置后重灌种子。

消费者仍逐项核对原始清单及制品摘要、可信撤销表和租约。恶意撤销按 packageId/versionId 及任一清单/制品摘要禁用；恶意制品跨版本复用时服务端逐一传播。高水位按 tenant/package 保存最高序号、版本和清单摘要，同序号不得换字节，降级仅沿独立授权且保留最高序号。

### 校验和预算

清单最多256 KiB、32个制品、8条runtime需求、32个工具/域名声明。每制品最多512 MiB，单次上传总量最多1 GiB。通用归档解压最多2 GiB、20000条目、压缩比100、深度16。插件归档上限为512 MiB压缩/512 MiB解压/4096条目（与单制品上限对齐，便于内嵌本地 ASR 模型等大文件），skill沿专项上限。接收与解压流式累计预算。

归档拒绝绝对路径、点段、链接、设备、重复条目、Windows保留名、尾点空格、大小写和Unicode规范化碰撞。二进制工具只给声明入口执行权限。JSON清单拒绝重复键、无效UTF-8和未知字段。服务端还须校验artifact id唯一、平台目标唯一、入口存在、版本一致、引用角色匹配、runtime范围可解析和实际兼容性。清单的工具/数据/网络声明须经过独立授权才转为可用权限。

RelativePath、URL和outboundHosts的Schema只作粗筛，不能替代A的语义校验：拒绝a//b、任何段尾点/空格，URL userinfo及带凭据查询；outboundHosts只接受规范化DNS名或IP字面量，不接受URL、userinfo、路径、端口或通配符。主机与重定向目标逐次授权，测试同时保留IP/HTTP合法部署。

## 3. 工具三种交付方式

### 在线和云端工具

delivery=online，声明HTTP/HTTPS页面或远程MCP端点、protocol为web/mcp、authentication为认证模式。客户端提供添加、打开或连接，artifacts与runtimes为空。默认推荐HTTPS，内网IP/HTTP部署沿现有访问授权与明文传输提示。凭据保存在凭据服务，清单仅含认证模式。MCP通过既有平台远程网关或公开远程能力接入，成员与会话身份来自可信上下文。

审核至少R2，核对运营主体、域名、重定向、授权范围、MCP工具清单与隐私说明。总部代访问逐次校验DNS目标与重定向，阻止metadata地址、回环和越权内网。成员内网端点依现有连接授权策略登记。页面采用独立来源，端点拒绝userinfo和带凭据查询。签名覆盖端点配置，运营期按周期复核，域名、认证域或工具清单变化触发重新审核。

### 离线预编译包

delivery=offline，每个平台发布payload和入口。客户端匹配os/arch，下载校验后装进受管目录。平台矩阵首期沿Linux/Windows、amd64/arm64，实际开放依赖构建与真实运行验证。工具可自包含，或声明受管runtime。

默认R2并审查构建来源、依赖、许可证和扫描结果。涉及特权或广泛敏感数据时升R3。进程沿成员身份及显式环境允许表运行，文件与网络另行授权。需要系统驱动或全局配置的安装动作进入专门运维授权流程。

### Git源码工具

delivery=git，repository为去凭据HTTPS地址，commit为完整40或64位十六进制对象ID。审核时平台取得精确commit，存不可变源码快照、依赖锁文件和来源证明。sourceArtifactId与lockArtifactIds解析到source_snapshot与lockfile制品。签名通过清单和制品摘要覆盖commit、快照、锁文件与runtime范围。默认拒绝浮动子模块、未解析LFS指针与浮动下载，审核前补实际字节或完整固定引用。

源码工具按R3审核，包含代码和构建行为。默认禁生命周期安装脚本。Node使用精确锁和禁脚本安装，Python优先带hash锁的预构建wheel，Java优先固定依赖和已核验构建产物。Python构建后端及Maven/Gradle插件可执行代码，需要构建时转隔离构建任务，采用已审核入口和网络允许表。构建结果登记为派生制品并签来源证明，客户端校验源码/锁文件与构建结果关系。

每工具版本独享node_modules、venv或classpath。下载缓存可共享，运行依赖不能引用另一工具的可写目录。依赖准备失败保持旧激活版本。仓库新增commit形成新版本重新送审。私有仓库凭据只授予受限抓取任务，日志脱敏。

## 4. 客户端runtime管理

`clients/installer/upstream.json`目前固定Node 24.21.0和DSH 0.2.1-rc.3，应用组件在安装根versions目录，用户数据在独立DataHome。Windows默认 `%LOCALAPPDATA%\AurigaDesktop\home`。runtime管理复用安装核心的事务、所有权标记、来源校验与崩溃恢复。

规划 `<DataHome>/auriga/runtimes/<kind>/<精确版本>/<os>-<arch>/`，每项runtime带平台签名、来源、许可证、归档摘要、文件清单和兼容性元数据。Node可导入随包已验证副本，或登记受保护安装版本引用。后者须参与应用升级/回滚清理的引用核对，避免删除正在使用的Node。

用户于2026-11-17修订D8：Windows x64 Auriga Desktop随安装包内置python-build-standalone CPython 3.12.14，开箱及离线可用；Node继续复用Desktop受管版本。Python固定release `20260901` 的 `x86_64-pc-windows-msvc-install_only` 归档，URL、SHA256、长度和13个wheel锁在 `clients/installer/locks/python-win-x64.json`。全部为cp312/win_amd64或兼容纯Python预构建wheel，先校验全部摘要再离线物化到site-packages，不运行pip、sdist、构建后端或安装脚本。包集合与上游桌面primary-runtime一致；保留Python和各wheel许可证原文，`runtime/python/runtime.json`记录版本、来源、wheel摘要、许可证路径及省略的CLI工具脚本。

内置Python位于 `versions/<id>/runtime/python`，随Desktop完整包校验、升级切换、失败恢复和回滚；由启动器仅向DSH及其子进程前置PATH，`python`、`python3`解析到同一内置解释器，系统py仍按原PATH解析，不改系统PATH、注册表或用户Python。Lib与site-packages的unchecked-hash pyc由固定解释器预编译并纳入校验。安装后显式保护DACL拒绝普通文件访问的内容写入和新建目录项，保留Windows删除接口所需的删除/元数据属性权限。无pip/ensurepip，不支持向受管运行时装依赖。额外文件触发 `desktop.python_runtime_modified` 并提示重新运行同版本安装包。版本目录保留期间不得单独GC此运行时；不属于P3动态runtime缓存。Java仍采用Eclipse Temurin 21 LTS，其他Python版本及其他平台的runtime仍按P3经平台审核签名后按需下载。固定精确版本/构建号/平台，发布记录保存来源、许可证与摘要；runtime范围解析为允许的精确版本并写回执。多个工具共享只读runtime、工具依赖目录独立，GC核对活进程、回滚保留和开发者引用，失败保留已有runtime。

普通模式采用平台维护的兼容版本和安全更新策略，新runtime先安装再逐工具切换，保留有效旧版回滚。开发者可显式选择自装runtime的绝对路径并查看实际版本。进程工作目录与环境允许表来自工具安装记录，平台访问令牌不传给工具。

## 5. 普通与开发者模式

受管资源状态位于 `<DataHome或DSH_HOME>/auriga/resources/<tenant>/<owner>/<client或instance>/`，内部按kind/packageId/versionId分安装记录，缓存按摘要引用。浏览器只提交标识和动作，目录根来自可信配置。

安装流程依次完成精确选择、实时授权、验签/撤销检查、摘要核验、暂存解包、语义校验、runtime和依赖准备、原子激活、宿主观察、回报。ETag与安装修订防并发覆盖，幂等键绑定请求指纹。更新锁固定版本，降级沿独立授权并保留高水位，半完成切换通过事务日志恢复。卸载仅清理归属标记匹配的文件。

普通模式面向小白，提供已审核平台签名的资源，一键添加/安装、更新、关闭和卸载。显示变化、风险、授权及实际应用结果。私有skill继续在我的资源中创建，保持“仅当前DSH”的已确认范围。

开发者模式在本机显式开启，允许本地目录/Git侧载、链接调试、日志与runtime选择。界面标“未审核”，本地目录摘要随内容变化，不能显示为平台已审核版本。链接目标限用户选择的目录，运行沿本机工具与数据授权。侧载资源只在当前DSH使用。

一键提交送审先冻结快照，预览全部文件和凭据扫描结果，用户确认后创建统一目录共享草稿。链接目录后续编辑不影响审核对象。Git工作树未提交变化可先冻结，但正式Git交付要固定为可追溯commit。私有内容留在当前DSH，云端文件进入本人实例备份，管理员默认只看共享内容和授权回报。

## 6. 审核、离线和审计

治理由分发方式 required/default/optional 表达，风险另记 R1/R2/R3。当前产品策略（2026-12-01）：共享 plugin/skill 上传后最低与有效风险均固定为 R1，自动抬升暂缓；审核人仍可上调 risk.level，不能降低下限。契约仍保留命令型 Skill / 权限扫描升 R2、tool 至少 R2、git 为 R3 的预留规则，供后续重新启用。风险修改须提升修订并清空旧审核。

R1须至少一名非作者完整审核；R2/R3均须至少两名不同非作者且至少一名具备安全审核资格（人数门禁保留不变）。UnifiedRiskAssessment表达等级、下限、所需人数/安全人数；UnifiedReview及其列表给出reviewId、作者、版本和决定历史，UnifiedReviewDecision.role为general/security。安全职责由服务端核对审核者资格，不能由客户端自报获得；同一人多角色只计一人，作者不得审核或发布，人数与职责在审核和发布事务中再次核对。统一共享接收 plugin/skill。旧插件接口本期继续原规则，tool 后续开放。

共享租约截止为发行声明notAfter与撤销清单expiresAt较早值，各自最长24小时。缺失、过期、回滚清单或可信时间不可用时阻止新的受管启动/加载。普通下架阻止新下载/安装/启用，已应用版本在当前租约内保留，续签按下架策略重新授权。

恶意撤销立即禁用受影响资源。插件沿工作空间处置，工具停止受管进程树并撤销凭据，在线工具关闭受管入口和代理授权，外部页面配合服务端会话失效。Skill恶意撤销或租约到期时停止受影响DSH，重新授权并禁用被撤销内容后恢复，进入新会话并保留原历史。共享Skill首期仅在具备可信启动门禁/guardian的云端和Auriga Desktop开放，其他宿主提供私有技能。启动门禁在DSH进程启动前检查信任状态，guardian持续检查有效期，执行能力独立于可卸载的Auriga插件。

离线到期后允许以不含受管共享内容的安全视图重新启动DSH并新建会话，私有原生Skill照常使用。启动器须先由唯一落盘方确认共享挂载点已清空、受管插件/工具已禁用且无残留受管进程；无法证明隔离则拒绝启动。不得恢复曾载入失效共享正文的旧会话继续执行。原历史只保留供查看，恢复共享功能须联网取得有效租约、撤销清单并重验；不得通过重装、移目录或本机时钟回拨复活过期内容。此离线私有模式不改变旧v1受管插件的租约门禁。

审计记录资源/版本/制品摘要、固定commit、审核决策、发行/撤销修订、分发与回报，正文、令牌、私有文件和本机路径按脱敏规则处理。签名、扫描和运行隔离各自记录验证范围。

## 7. 插件统一（2026-11-17 历史决定；本地生命周期已修订）

> **2026-11-30 修订：** 本地 DSH 插件生命周期以[插件集成边界](../dev/plugin-management.md)为准。Auriga 只在用户显式安装或更新同一市场插件时调用原生安装 API，其余仅只读状态监控与云端同步。下文 required/default 自动安装、原生卸载拦截、个人插件策略清理、撤销停用和安全 remove 意图属于旧治理设计，**不再授权 Auriga 对本地插件执行这些操作**；第6节及后续任务分工中的插件清理要求同样被此决定替代。云端目录审核、下载授权和制品校验保留，技能等非插件资源另按自身契约处理。用户原生卸载必须被尊重，查询失败为未知，不据旧记录重装。

插件、技能及以后工具共用上传、送审、审核、发布、下架/更新、安装/分发、续签和撤销。统一接口为 `/api/resource/v1/catalog/**`、`/api/resource/v1/admin/catalog/**` 和 `/api/resource/v1/catalog/member/**`，kind 增加 plugin。tool 仍待后续开放。旧插件 ID 与新目录 ID 独立，不双写或伪造迁移关联。

### 治理映射（2026-11-17 用户批准）

L0 核心插件随客户端安装包和云端镜像发布，由部署配置控制，作用于使用该安装包或镜像的客户端与云端实例；成员通过部署取得固定核心插件。统一资源目录不建模、不接收。包不再保存 level。原 L1/L2/L3 对应分发规则 installationMode，plugin 和 skill 采用相同规则。

| 原等级 | 分发方式 | 安装与成员操作 |
|---|---|---|
| L1 | required | 必须安装且启用，拒绝成员关闭、卸载 |
| L2 | default | 自动安装且首次默认启用，成员可关闭、卸载 |
| L3 | optional | 成员自行安装、更新、关闭、卸载 |
| L4/private | DSH 原生个人安装 | 平台取消私有未审核发行通道，租户 allowPersonalPlugins 决定能否在 DSH 原生管理中自行安装 |

管理员在统一 assignments 接口指定精确 identity、scope（tenant/member/group/instance）、targetId 和 installationMode。tenant 的 targetId 必须等于认证租户，其余目标必须在当前租户内有效。规则变更通过事务 outbox 发送 resource.catalog_assignment_changed。各目标成员仍须实时满足包可见性与读权限。tenant 规则要求 tenant 可见包，group 规则不能扩大包的组范围，成员/实例规则核对当前成员及实例 owner。分发不授予额外可见性。

同一成员命中多条规则时 installationMode 取 required > default > optional。required/default 表示版本下限，强制版本 = max(命中的 required/default 规则版本, 该成员/实例仍在安装且仍可用版本的高水位)，按 releaseSequence 比较。REMOVED 安装及已撤销、下架或失去可见性的版本不参与此目录下限；这些版本回落到仍可用规则版本是强制集合恢复，不算目录对账的隐式降级。optional 不参与强制版本计算，同序号以规则 ID 确定稳定顺序。仍可用、未移除的高版本不得被规则隐式降低。显式降级沿既有 UnifiedDowngradeAuthorization 独立签名通道，精确绑定 identity、instanceId、from/toReleaseSequence，授权最长10分钟并单次消费，节点独立验签且保留高水位。本期不新增降级界面。规则删除和版本撤销会从强制集合中排除相应规则。规则删除后仍可用的既有安装转为 optional 并保留启用选择，成员可自行卸载；不存在可用规则版本时，原强制版本已撤销、下架或失去可见性产生移除意图，已运行内容仍执行既有撤销停用流程。成员可选择不低于强制高水位的已发布版本，不能改变分发方式。

成员列举安装记录时对账 required/default 集合。required 始终启用，default 保留成员已关闭或卸载的状态（包括云端移除墓碑已回收后及规则版本更新后），optional 不自动安装。关闭或卸载 required 返回 resource.installation_required，选择低于强制高水位返回 resource.distribution_locked。安装修订随版本、意图或方式改变递增，重试保持同一代次。

受管插件无论 required/default/optional，DSH 原生入口均拒绝关闭和卸载，并提示前往门户或插件市场的统一资源目录操作；default 的成员关闭、卸载通过统一目录成员接口实现，required 在该接口继续拒绝。原生入口不直接改变受管插件状态，避免与服务端意图不一致后触发观察隔离。历史受管名即使已退役也不能经原生 registry 重装。allowPersonalPlugins=false 时，云端 supervisor 在 DSH 启动前通过公开 CLI 移除非 L0、非受管的个人插件依赖；L0（auriga-dsh、@deepseek-ai/*）由部署维护。

成员安装列表先无锁读，仅对确需变更的包按成员/客户端/包独立事务写入，沿包行先于安装行的锁顺序。单包失败记录 catalog_assignment_failure，既有安装标为 failed，列表以 assignmentFailures 暴露逐包错误，其余包继续并可独立恢复。云端部分失败通过 assignment_retry_required 单独重试，完成的目录门禁仍可放行其他包与规格。规则变更会取代旧 pending 计划，可信规则全量对账可跨过被取代的 selectionRevision，普通增量意图仍按连续修订执行。

撤销、下架及失去可见性的既有项产生安全停用和 remove 意图，停用后的 optional 项仍继续对账撤销移除。只有前代已核对，或前代本身是已获准下发的安全代次，才允许整份安全规格通过 catalog_safety_generation 旁路。若普通运行时、配置或资源变更仍未核对，只以最后获准规格为基础投影撤销清单与相同签名字节的停用/移除，单独分配安全代次下发；完整候选规格保留更高代次并继续受门禁约束，无已获准基础时不下发未核对内容。普通规格更新重新核对目录策略。逐包对账失败只保存在 catalog_assignment_failure，不改既有安装文档、状态或修订；相同错误不重复写失败记录，错误变化才更新，恢复后清除。

workspace 对所有已分配实例对账，包括空资源的新实例。创建、普通规格更新和规则事件会要求重新对账，运行规格在对账完成后才下发。对账沿可信资源解析端口产生精确分发意图，保留 installationRevision、selectionRevision、generation 和方式。租约更新不改变选择字节。allowPersonalPlugins 对策略对象或字段缺省统一取契约默认 true，显式 false 生效。allowPersonalPlugins 通过成员安装列表和实例规格下发，客户端与云端执行由第二期接线。

### 插件清单、制品与审核

plugin 段含 packageName（保留 npm 原名，含 `@scope/name`）和 dshVersionRange。目录 name 与 npm 名分离，version 为严格 SemVer。唯一 payload 是 `npm pack`/`pnpm pack` 产出的 .tgz，mediaType=application/gzip，os 支持 any、linux、windows，arch 为 any。any 表示通用。管理台从导入的清单预填，上传时可选择目标系统。安装与更新时核对目标宿主的操作系统，云端目标为 Linux。Windows 在市场清单中写 windows，npm 的 package.json 仍使用 win32。发布带平台限制的插件版本前，需要先更新管理台、平台服务和负责安装的客户端或云端 Agent。Windows 和 Linux 使用不同归档时，应分别建包并各自升级。平台专用插件由成员在兼容系统上手动安装。归档必须包含 `package/package.json`，其 name/version 精确匹配 plugin.packageName/manifest.version；如有 engines.dsh，须与 dshVersionRange 一致。

压缩上限512 MiB、解压512 MiB、4096条目、压缩比100，沿安全路径、规范化碰撞和流式预算规则；拒绝穿越、符号/硬链接、设备和重复条目。不执行 npm 或安装脚本，仅接受 POSIX ustar，不接受 PAX/GNU 扩展头与 sparse 条目，打包方须使用此子集。格式错误返回 common.validation_failed，附 archiveFormat=POSIX ustar 和 unsupportedExtensions=[PAX,GNU,sparse]。服务端与客户端以此节为归档规则说明。任意层级 package.json 不得声明非空 scripts，依赖及 optionalDependencies 必须列入 bundledDependencies/bundleDependencies（或 true）且在同层 node_modules/<dep>/package.json 实际存在。peerDependencies 仅允许 @deepseek-ai/dsh 或 @deepseek-ai/dsh-*。package.json 每份最多1 MiB，所有捕获元数据合计最多16 MiB且最多512份，在分配捕获缓冲前累计检查；此限制避免完整解压预算被元数据常驻内存占满。服务端另拒绝任意层级 binding.gyp（文件名忽略大小写）、gypfile 及 pnpm.onlyBuiltDependencies/allowBuilds/onlyBuiltDependenciesFile/dangerouslyAllowAllBuilds 构建声明。根 dsh.bundle.patch 必须是归档内实际存在的安全相对文件，npm 包名和作用域禁止以 . 或 _ 开头。插件包含可执行代码，最低 R2；R2/R3 至少两名不同非作者且含一名当前仍具安全审核资格者，发布重新核对，作者不得自审自发。

### v2 签名与成员/云端安装

仅用统一 v2 清单签名；版本 digest 是清单原始字节摘要，payload digest 是 tgz 摘要，分别核验。UnifiedVersion.manifest 仅展示，安装必须下载原始清单。发布/下架与分发沿 resource.catalog_* 事件，旧 resource.version_* 的归档摘要语义本期不变。

客户端通过统一 member installations、download-tickets、renewals、reports 选择/下载/续签/回报 kind=plugin；管理分发通过 UnifiedResourceRef 进入实例规格。核对签名、清单与制品摘要后，安装仍调用 DSH 公开 PluginManager 或 `dsh plugin add <tgz>`，不改上游 DSH。真实客户端与云端消费由第二期完成，后端已产生分发意图不等于宿主安装成功。

分期：第一期契约、范围分发治理、resource 后端、真实 PG 测试及统一 dsh-memwiki 种子发布路径；第二期管理台资源中心与 DSH/云端插件消费；第三期补齐治理能力后删除旧接口、表、事件、生成代码、页面、客户端旧路径与旧种子。本期迁移只追加。开发栈数据由主控重置重灌，部署后从正常页面验收。

## 8. 管理端与成员端

管理台沿审核、已发布、分发三个现有页面组成资源中心，按kind、风险、平台、状态筛选。共用名称、版本、作者、审核、可见范围和目标结果。详情按kind展示plugin权限/依赖、skill正文/资料差异、tool端点/平台矩阵/源码commit与锁文件。审核通过、已签发、目标已应用分别显示。

分发页显示当前/待更新版本、位置、失败原因、重试、待重启、已取代、被覆盖和已过期。成员回报保留reportSource语义。成员市场/我的资源共用kind筛选，online工具显示打开/连接，offline与git显示一键安装，开发者模式增加源码、runtime和日志。Auriga插件沿DSH原生UI与主题，独立管理台沿Vue。

## 9. 分期与工作线依赖

### P1 统一规范、插件纳入与Skill接入

以下条目是合并本设计后可分别派发的任务。主控在任务文件中固定共同契约HEAD与允许路径。跨线共享文件由指定负责人串行修改，新增跨服务字段交回P1-K统一生成。每条线交付针对性测试和可部署产物，由主控串行部署到开发环境并从正常页面验证。

依赖顺序为P1-K先完成契约，随后P1-A、P1-B、P1-C和P1-D可并行。P1-D的规格/事件能力必须先于P1-A分发联调和P1-C云端安装验收就绪，P1-D无需先于P1-A目录/存储/审核开发或P1-C私有技能开发全部完成。P1-E与上述实现并行；共享安装对用户开放前，云端须通过D的可信停用验收，Desktop须通过E的可信停用验收。P1-F随可独立验收的产物串行集成，小批部署持续进行，最终全链验收等待各线产物到齐。

#### P1-K 公共契约与生成产物

- 范围为冻结本轮已补的风险分级/审核详情/原始清单下载/新增统一事件，并补齐成员票据/制品下载、安装修订/回报、分发/续签/撤销、ResourceRef、实例规格。冻结 plugin v2 清单、npm tgz 与至少 R2 校验，保留高水位与制品撤销；固定kind、精确版本、selectionRevision/generation、租约、报告来源和失败状态。固定共享扫描根 `<DSH_HOME>/auriga/skills-active/current/` 与身份缓存/回执布局，不把登录后身份写进静态配置。
- 涉及目录为 `contracts/openapi/{resource,workspace}.yaml`、`contracts/resource/`、`contracts/proto/auriga/{resource,node,workspace}/v1/`、`contracts/events/`、`contracts/catalog/m3.json`、`contracts/test/`、`services/contracts/`，以及受影响的 `services/{resource,workspace}/api/` 公共端口声明。以新增消息/字段/接口承载通用模型。
- 依赖本稿、Skill专项、`contracts/resource/package.schema.json`、`contracts/resource/signatures.schema.json`、现行OpenAPI、resource/node/workspace proto和事件目录。P1-K须形成可定位的冻结契约提交，各线按此提交消费。
- 验收为三套生成器与编译、schema全量校验、OpenAPI lint、proto兼容检查通过。v2 向量覆盖协议互拒、清单/制品摘要绑定、恶意制品复用及高水位回滚负例；冻结挂载路径和配置保留夹具。审核下限/所需人数/角色、原始清单下载ACL、新旧事件digest不混用均须有机器可校验的表达与负例。
- 文件边界为独占上述公共契约、API端口和相关生成产物，包括 `web/shared/src/generated/`、`clients/dsh-plugin/src/generated/`、`infra/gen/`。其他线只消费这些产物。契约变化由K提交，主控通知消费线更新基线。

K另冻结按kind/delivery的服务端授权矩阵：现有resource.packages.upload仅是基础权限，不能据此允许所有tool或安全审核职责；P2开放工具前补细分权限与负例。新增公开Schema名统一用Unified前缀，本轮不批量重命名已生成的包格式$defs，避免无关跨语言接口变动；其名称由K集中登记，新增前查重。

#### P1-A resource后端与插件统一

- 范围为 plugin/skill 通用目录、原始清单/制品、tgz 校验、风险下限与 R1/R2/R3 审核、v2 发布、新事件/分发意图、续签/撤销。旧插件接口本期保留，不双写、不新建迁移证明。资源事务写意图/outbox，消费 workspace 公共 API。
- 涉及目录为 `services/resource/impl/` 的迁移、归档/对象存储、工作流、HTTP与测试，以及 `services/platform-app/src/main/java/auriga/platform/PlatformResourceConfiguration.java` 和对应resource装配测试。新增迁移保留旧数据、原始插件归档、审核证据、撤销事实与高水位。
- 依赖K冻结的resource OpenAPI、清单/签名schema、ResourceResolution与公共端口、resource事件。目录、上传和审核可先开发，分发联调依赖D的workspace接线。
- 验收为真实PG覆盖租户/作者分离、风险下限与安全审核资格/不同人数、ETag/幂等、多制品失败回收、不可变发布、旧插件各等级/private原接口照常。显式测name/kind/package、metadata.version/manifest.version、制品角色引用一致，Envelope制品摘要去重排序后与清单集合完全相同。负例含a//b、尾点空格、userinfo/凭据查询、非法outboundHosts、恶意制品复用/身份伪造/回滚。关闭Unified写入口后旧插件正常、新表与对象/高水位/撤销事实不丢。相同选择重试不解析latest，202不能当applied。
- 文件边界为独占resource impl及整个PlatformResourceConfiguration.java，D只能经公共端口交接所需接线，由A串行落该文件。API端口变更交K。PlatformResourceWorkspace适配器和workspace/节点归D，管理台归B，成员界面归C。

#### P1-B 管理台资源中心

- 范围为审核、已发布和分发页的kind导航与对应数据源：plugin/skill 共用统一目录；治理能力未统一前保留原治理入口，不伪造统一对象。Skill提供安全文本预览/差异、风险下限、审核人数/职责与历史、精确版本分发和下架/撤销反馈。实现中英文文案与冲突刷新。
- 涉及目录为 `web/admin/src/views/resources/`、`web/admin/src/views/ResourcesView.vue`、`web/admin/src/admin/resource*`、资源相关路由/导航配置及 `web/admin/test/`。共享路由文件由B单独修改，资源相关修改限定在本任务项。
- 依赖K冻结的resource管理OpenAPI、Problem/权限/step-up及生成类型，功能联调依赖A的管理API和D的分发回报。可先按契约做组件开发。
- 验收为组件测试覆盖kind 筛选与共用数据源、旧插件L0–L4/private完整显示、Skill审核队列可取reviewId/详情、命令型不能降R1、R2缺第二人/安全职责禁止发布、作者自审拒绝、ETag冲突、202与applied区分。部署后分别用旧插件和Skill入口完成上传到审核/发布/分发追踪。
- 文件边界为独占admin资源页面和对应路由接线，生成类型交K，成员界面归C，共享组件若需改变先交主控指定唯一负责人。

#### P1-C 成员侧与插件Skill安装

- 范围为资源市场/我的资源、私有Skill创建/导入/编辑/关闭/卸载和冻结送审。Desktop共享Skill由C完成原始清单/制品下载、验签、解包、ledger及固定挂载点内内容切换，身份子目录留扫描根外；C不改customSkillDirs配置。云端共享Skill由D唯一落盘，C只发选择/启停请求、显示和观察实际来源并回报，不下载解包或切换云端共享目录。插件安装沿公开PluginManager。
- 涉及目录为 `web/panel/src/resources.ts`、panel资源/成员页面与测试，`clients/dsh-plugin/src/resources/` 及其测试、宿主原生资源页/设置/插槽接线（`src/settings/` 和 `src/index.js` 的资源部分）。插件共享注册入口由C负责资源部分接线，E通过明确的进程控制端口消费租约状态。
- 依赖K冻结的成员资源API、统一清单/v2签名向量、身份通道和回报契约。私有技能独立于A/D可先验收，共享下载依赖A，云端规格与代数依赖D；共享功能开放分别依赖D证明云端guardian能力、E证明Desktop guardian能力。
- 验收为真实DSH公开发现/调用、上游预置技能仍可见、私有内容不上云、冻结送审、原始字节验签、同名覆盖、跨身份切换清空旧活跃内容、Windows占用/崩溃恢复及并发回报。云端确认仅D写共享目录，C不得并发落盘。两端正常页面跑安装/更新/卸载与私有创建，撤销/到期触发D/E停用，离线私有新会话可用。
- 文件边界为独占panel资源页面和插件资源逻辑。K独占生成代码和路径协议；customSkillDirs静态配置分别归D/E，云端共享落盘只归D。E独占Desktop guardian，C提供安装记录和原子停用操作端口，不能另写guardian或改节点驱动。

#### P1-D workspace规格与分发事件消费

- 范围为通用实例规格、消费新增分发事件、selectionRevision/generation与观察回报、续期对账和撤销停机。D是云端共享Skill唯一落盘方：下载原始清单/制品、验签解包、ledger、固定扫描根内容原子切换与身份隔离。D的renderer写customSkillDirs固定挂载配置，保留所有上游预置目录；C只观察。云端guardian与离线私有启动门禁也归D。
- 涉及目录为 `services/workspace/impl/`，platform-app下 `PlatformResourceWorkspace.java`、`PlatformWorkspaceConfiguration.java` 及对应测试；PlatformResourceConfiguration.java整个归A。节点侧限定 `infra/agent/internal/` 下 `reconciler/`、`runtime/`、`renderer/cordis.go` 及renderer资源部分、`artifacts/`、`state/`、`observer/observer.go` 与对应测试，装配限 `app/app.go` 资源部分。CPU/内存采集文件不属于本任务。
- 依赖K冻结的node InstanceSpec/观察消息、ResourceResolution、workspace/resource公共端口、resource事件、v2签名和撤销schema。D可用固定契约fixture验证规格与事件消费，随后接A的真实生产事件。
- 验收为重复/乱序事件不覆盖新选择、同selectionRevision锁定字节、generation匹配才applied、签名续期保持身份/摘要/序号、撤销失败重试最终停机。Linux/Windows节点验证固定扫描根、保留预置技能、唯一写者与身份清空、清单及制品撤销/制品复用/序号回滚、离线到期先停机再清空受管视图，以私有Skill启动新会话；无法清空则失败封闭。
- 文件边界为独占workspace impl、平台resource/workspace适配器与节点资源观察/执行路径。A只调用公共workspace端口，C消费回报，E负责Desktop安装器。K独占proto、事件、公共API和生成代码。D与E共用的guardian行为协议先在K冻结，两端执行实现各自归属。

#### P1-E Desktop可信启动门禁与guardian

- 范围为Desktop安装器写固定customSkillDirs挂载并保留上游预置目录；独立于可卸载插件的guardian、启动前信任核验、租约计时、恶意撤销/到期停DSH及新会话提示。E在停机后调用C的可信本地操作清空共享视图/禁用受管执行；C不可用时保守隔离受管目录并核验结果，不能依赖插件仍在运行。保留独立DSH_HOME、升级/回滚和Node引用，P1不实现Python/Java下载。
- 涉及目录为 `clients/installer/runtime/`、`clients/installer/windows/`、其构建脚本和测试。E负责Desktop guardian入口及进程树控制，云端执行归D。
- 依赖K冻结的租约/撤销/停用状态协议与v2向量、C提供的身份/安装记录观察端口。可与C并行做端口级验证，共享端到端验收等待C真实写入记录。
- 验收为插件关闭/卸载后仍执行有效期门禁，重启/时钟回拨不绕过信任，断网到最早租约截止停DSH。核验固定目录已隔离后允许离线只用私有Skill的新会话，原历史可查看但不恢复受污染上下文；无法清空则拒绝启动，联网重验才恢复共享。真实Desktop验证预置技能不丢、原历史保留、正常启动和身份切换。
- 文件边界为独占installer，C独占插件/panel，D独占节点。影响共同信任协议时交K，部署脚本与环境修改交主控。

#### P1-F 串行集成与开发部署

- 范围为主控收取K/A/B/C/D/E产物，组合版本、构建/部署收据与正常入口验证。涉及 `e2e/` 的资源集成用例及 `docs/dev/` 资源使用说明，NAS部署走既有主控部署工具。
- 依赖所有冻结契约和实现产物。验收包括旧插件接口回归和统一 plugin 目录、Skill私有/共享、分发/重试、清单及制品撤销/序号回滚、guardian到期/离线私有启动，覆盖云端/Desktop和公开IP/HTTP访问。执行关闭通用写入口的回滚演练，正常旧插件页面仍可用，迁移数据、撤销事实和高水位保留。
- 文件边界为各工人只交付可部署产物与证据，主控唯一执行真实PG/DSH全链和NAS部署。独立可验收改动经针对性测试可先小批部署，PR独审与完整CI沿现行合并门禁进行。

P2交付online与offline工具。端点/凭据绑定、平台payload和进程回报契约先行，后端制品/审核、客户端执行/终止、管理/成员页面并行。依赖P1的统一版本与发行模型。代理授权、独立来源页面、进程回收通过正常入口分别验收。

P3交付Git源码工具和Java、其他Python版本/平台的按需runtime；Windows内置3.12.14不依赖P3。commit/快照/锁文件、隔离构建契约先行，平台抓取/构建、客户端runtime/依赖、开发者侧载/日志并行。依赖P2工具生命周期与P1制品签名，验收runtime共享/GC、应用升级/回滚和活进程引用。

每期测跨身份/租户、篡改、过期、撤销、重放、并发、半完成恢复与卸载归属。P3额外测commit移动、锁文件篡改、构建脚本和GC竞争。云端/Desktop通过正常入口实测，各线交主控串行小批部署。真实PG/DSH全链由主控占唯一槽。

## 10. 已决定

用户于2026-11-12确认以下11项全部按推荐执行，作为各工作线实现与验收要求。

- D1，Skill首期采用text-only，禁止附带可执行脚本。工具源码和二进制按tool类型及对应风险等级审核，技能先以原生文本格式接入。
- D2，共享Skill使用独立customSkillDirs活跃根，私有Skill使用原生user根，以便身份切换、到期停用和清理时核对文件归属。
- D3，plugin/skill 共用范围分发方式 required/default/optional，按第7节执行最严格规则、成员操作限制和工作区补齐。包不携带治理等级。L0 属于部署配置，平台取消 L4 私有未审核发行。
- D4，共享资源采用最多24小时租约。Skill恶意撤销或租约到期时停止受影响DSH，恢复后新建会话并保留原历史。实现须明确提示可能中断该DSH其他任务，并验证停机和启动门禁。
- D5，共享Skill首期仅在具备可信guardian的云端和Auriga Desktop开放。其他DSH提供私有技能，开放共享须先具备同等可验证的启动与进程控制能力。
- D6，R1至少一名非作者完整审核，R2/R3至少两名非作者且含安全审核。服务端审核/发布均须强制核对，作者不得自审自发。
- D7，统一清单放在制品之外，使用独立发行声明，插件 payload 使用 npm tgz，分别验证清单和制品摘要；不进行旧 v1 双签迁移。
- D8（2026-11-17修订），Node复用Auriga Desktop受管版本；Windows x64客户端随包内置python-build-standalone CPython 3.12.14及上游primary-runtime同版13个带hash的wheel，离线开箱即用，随应用版本校验/升级/回滚。Java（Eclipse Temurin 21 LTS）、其他Python版本和其他平台的按需下载仍属P3，经平台审核签名。多工具共享只读runtime，工具依赖独立，回收核对活进程与回滚引用。
  每个用户另有 `<DSH_HOME>/python-user/cp312` venv，继承只读内置包且内置版本优先，个人包与版本目录分离，客户端升级/回滚保留。pip 26.3 wheel 固定版本/摘要随客户端携带，首次准备时离线引导到个人环境，内置运行时无 pip/ensurepip。默认 pip 安装目标为个人 venv，约束文件拒绝与内置包冲突的版本，卸载保护环境外包。索引从本机设置生成个人 pip.conf，无索引默认离线快速失败。托盘设置提供停止 DSH 后删除重建个人环境的修复入口，保留索引设置。细节与现场操作见 `dsh-installer.zh.md` 1.4 和根目录 `MAINTAIN.md`。
- D9，Git工具锁完整commit，保存源码快照和锁文件，默认禁安装脚本，必要构建在平台隔离环境执行并记录来源证明，保证普通用户安装固定已审核字节。
- D10，开发者模式由本机显式开启，侧载标未审核且仅在当前DSH可用，送审前冻结并预览快照，由用户明确提交共享。
- D11，在线工具配置变化重新审核，远端服务周期复核，域名、认证域和工具清单变化触发复核，保留实际探测与审核证据。
