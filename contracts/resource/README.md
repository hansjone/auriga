# 成员客户端的资源安装与签名

云端 Linux DSH 与桌面客户端使用同一套资源目录和成员安装接口。租户、成员、客户端身份和签名校验规则在所有部署中相同。

## 资源流程、权限与对象存储

本节描述既有v1及原插件路径，只有 `kind=plugin/purpose=plugin`；Skill不能冒充plugin。
新增通用catalog草案见末节，plugin/skill 共用统一目录，旧接口仅在分期期间保留治理能力。
共享资源流程 `draft -> pending_review -> approved -> published -> deprecated/withdrawn`，
`rejected -> draft`。审核绑定 digest+versionRevision；变更草稿清空审核。
发布内容 `(tenant,package,version)` 不可覆盖；归档核验成功、审核与签名完成才能发布。
版本作者不得审核或发布自己的共享版本；审核者可与发布者相同。
L4 本人私有分支仍需平台完整签名，显示“未审核”，不能直接共享；没有隐含可信作者免审。

等级与可见范围都须通过：L0 随部署固定，资源 API 不改变门锁；L1 管理者统一，成员不能关闭/卸载；
L2 成员可关闭不可卸载；L3 审核发布后成员可安装/关闭/卸载；L4 仅本人、强制 private，
并受 WorkspacePolicy.allowPersonalPlugins 控制。`tenant` 含本租户 external，`members` 不含 external，
`groups` 只限当前组成员，`private` 仅owner。无跨租户/匿名公共发布；同摘要不授予ACL。
创建人/tenant/等级由服务端决定，不能由请求任意指定；等级管理只允许内置owner的显式权限+近期验证。
作者离职只按同租户 handoverTo 转交，无接手人先冻结，不自动公开私人包。

上传只整包 gzip，最大512 MiB，最大4096条目、解压总量512 MiB、压缩比100，
拒绝绝对路径、`..`、反斜杠/规范化逃逸、链接、设备、重复规范路径及脚本执行；
解析归档不执行 npm/install。先暂存核摘要/size/manifest，再提交不可变对象，
再在 resource 事务登记元数据/outbox。DB失败的孤儿对象保留24小时后由无引用清理器回收。
对象端口 `PutStaged(stream,maxBytes)->stagingId,digest,size; CommitIfAbsent; Open(digest); Stat; Abort;
DeleteUnreferenced`，对象key只由验证digest推导。物理去重不合并租户授权，首批不承诺S3/Range。
删除必须确认版本、分发和保留引用全部释放；下架不是立即删除对象。

创建/送审/发布/分配遵循24小时幂等，作用域与请求指纹规则见 `ai/README.md`。
ETag/If-Match 控制管理元数据和状态变更；相同幂等键异体 `common.conflict`，
版本唯一约束独立于幂等缓存。普通跨租户/不可见对象404，不泄漏名称/摘要。
审核、发布、撤回、等级、降级、重签、撤销记脱敏审计；事件不得带secret/prompt/token/任意bearer下载URL。

## D4 签名与精确 JCS 映射

`signatures.schema.json` 是JSON唯一来源；`trust.proto` 字段逐项映射为这里的lowerCamelCase。
算法 Ed25519，signature.value 为64字节签名的无填充base64url（严格解码并重编码比对）；
对**只去除顶层 signature 后的完整对象**执行 RFC8785 JCS，再以UTF-8签名。
禁止重复JSON key、无效UTF-8/孤立代理项、NaN/无穷、未知签名字段；
受签名schema的 `additionalProperties:false` 是安全规范的一部分，不能为“向前兼容”静默忽略被签名字段。
这类新字段必须新 schemaVersion，而不是跳过后继续验旧签名。

所有声明字段必须显式出现（包括空撤销数组）；字符串不做Unicode/时间规范化，按原值签名。
时间必须UTC `Z`，0–9位小数，禁止时区偏移和闰秒；验证真实日历与先后关系。
protobuf 时间用声明中的字符串，旧 `ArtifactStatement.issued_at` 按瞬间相等核对；
签名的原JSON时间字符串不能通过 Timestamp 往返重建后换精度。
整数必须[1,9007199254740991]且用JSON number，不能沿用protojson的uint64字符串。
JCS排序是UTF-16码元顺序、数组顺序不变、无多余空白；禁止默认protobuf JSON输出充当JCS。

ResourceEnvelope 绑定 tenantId/packageId/versionId/releaseSequence/notAfter 和完整statement。
同时验证旧 PluginRef.signed.statement 与新statement的 purpose/name/version/os/arch/digest/issuedAt，
再逐项比较workspace期望引用；签名不能替代ACL或容许更换租户身份。
`statement.issuedAt <= now < notAfter`，有效期最多24小时；
重签只能延长有效期，不改变归档、versionId、releaseSequence，并需重新授权与审计。
每租户/包持久化最高 releaseSequence；同序号必须同versionId/digest，拒绝换字节。
普通SemVer降级不越过高水位；显式DowngradeAuthorization绑定客户端/版本/摘要、from/to安全序号、
一次性authorizationId、理由、有效期最多10分钟，from等于当前高水位且to更小。
授权使用后持久去重，保留高水位，后续启动仅允许已授权固定客户端/版本，不放开其他低版本。

发行、撤销、降级三类公钥独立用途，部署经受保护的**根信任配置**提供，不能从归档自证，
也不能让被撤销的发行key自行签一份撤销清单。`ResourceTrustKey` 是公钥配置形状，
不是允许workspace通过ApplySpec随意改根；保护部署根及未来根轮换另由AR1/部署流程实现。
客户端安装时按已批准的可信来源配置签名公钥。下载返回的目录和制品本身不能建立信任。

## 撤销与离线最迟24小时

签名清单绑定tenantId/revision/issuedAt/expiresAt/revokedKids/revokedArtifacts，最多2MiB，
2048个kid、8192个制品项，`0 < expiresAt-issuedAt <=24h`，拒绝未来签发或过期。
每租户持久化最高revision与签名正文摘要，同revision仅接受相同正文；更低revision拒绝。
跨清单续期也必须增加revision。spec中资源选择revision、generation及撤销revision相互独立，不能互代。
ApplySpec携带新清单而不替换根。缓存命中仍检查签名、身份、有效期、ACL、撤销与高水位。

普通 withdrawn 阻止新下载/安装/启用，已运行实例保留已应用版本并通知管理者。
恶意版本必须发布签名撤销清单。客户端收到有效清单后应立即停用受影响代码。无法热卸载时先停止受影响的运行进程，再安全移除。
离线或控制面不可达时，在当前可信清单expiresAt（最长24h）必须停止含受管资源的实例，
直到拿到有效清单并重验；不得无限使用旧缓存。空/缺失清单不代表未撤销。
这保证最迟24h停用，不能宣称全网即时清除。

## 分配、选择与下载

管理员可对租户、组或成员配置资源分配规则。成员在客户端登录后可以查看并操作本人的安装记录。
每次选择绑定客户端和精确版本。签发下载票据、获取清单和下载制品时均要检查当前授权。
清单与制品地址只允许资源服务的同源相对路径。路径本身不授予访问权。
续期使用当前成员和原安装修订，禁止直接延长客户端提交的过期时间。

收到请求只表示服务端接受了意图。只有当前成员客户端的安装版本、选择修订、期望代次和观察结果与目标一致时，才能标为已应用。
过期的回报不得覆盖后续的安装状态。共享客户端的成员使用各自的目录、安装记录和会话。

## 统一资源包契约

统一主文档为 `docs/design/resource-package.zh.md`，skill专项为
`docs/design/skill-market.zh.md`。本轮将第1轮Skill草案改成通用catalog命名空间，
新增 `/api/resource/v1/catalog/**`、`/api/resource/v1/admin/catalog/**`，
P1-K 已冻结 catalog 的目录、审核、原始清单、成员安装与范围规则接口，kind 筛选支持 plugin/skill/tool，实际写入开放 plugin/skill；具体操作以 OpenAPI 为准。
统一 plugin/skill 使用范围规则 required/default/optional，同一成员命中多条规则取最严格。L0 随部署交付，统一目录不接收；平台不提供 L4/private 未审核发行。

`package.schema.json` 定义auriga-resource.json公共字段与kind专属段，tool覆盖
online/offline/git。清单位于制品外，制品按原字节SHA-256寻址，版本digest为清单原字节摘要。
清单signature字段声明detached/Ed25519协议，实际签名为独立Envelope v2，签名完整覆盖
租户、资源、版本、安全序号、清单及制品摘要和有效期。旧ResourceEnvelope v1与
旧Version.digest插件归档语义继续由原契约表达。新旧 ID 独立，不创建迁移关联；
保留撤销和高水位，原主干接口及schemas逐项保留。

没有正式发行数据，统一插件仅用 v2，不实施旧 v1 双签迁移、双摘要映射或续签截止。原迁移表和类型本期不删除，第三期统一清理。

统一清单严格区分plugin、text-only skill与三种工具，运行时支持Node/Python/Java声明。
Git锁完整commit并引用源码快照/锁文件制品，installScripts=false；在线工具无本地制品。
installScripts仍为必填且仅允许布尔false。Schema以boolean加not true表达，避开Java生成器
对布尔const/单值enum生成错误字符串字面量的问题；生成模型不能替代服务端Schema校验。
管理员按租户、组或成员设置资源规则。`allowPersonalPlugins` 控制客户端原生个人安装。
跨制品引用、归档路径、平台/入口关系、runtime兼容性与时间窗口需服务端语义校验。

UnifiedRiskAssessment为服务端只读风险下限/有效等级及审核人数。当前共享 plugin/skill
固定起步 R1（自动抬升暂缓）；契约仍保留命令型 Skill / 工具权限升 R2、Git 工具 R3 的预留规则。
审核只能上调。R1一名非作者，R2/R3两名不同非作者且含有资格的安全审核（人数门禁不变）。
UnifiedReviewPage/UnifiedReview提供reviewId、作者、版本风险和决定历史；UnifiedReviewDecision
必填general/security职责，身份与资格在服务端核对。审核和发布事务均复核人数，不采信客户端自报。

UnifiedVersion.manifest仅展示，安装端从manifestDownloadPath逐次鉴权下载原始清单字节，核对digest
及已验签Envelope后解析，禁止重序列化展示对象代替原字节。通用发布/下架使用新增
resource.catalog_version_published/catalog_version_withdrawn，带kind、signatureVersion、manifestDigest
和 artifactDigests。现有 resource.version_* 的 digest 只指插件归档。分配范围变更使用 `resource.catalog_assignment_changed`。

管理台使用 `/api/resource/v1/admin/catalog/assignments` 查询或创建规则，通过带有 `{assignmentId}` 的详情路径读取或删除规则。
这四个操作要求 `resource.distributions.manage` 权限和 600 秒内的二次验证，写入带 If-Match 与 Idempotency-Key。
每条规则记录精确 identity、scope、targetId 与 installationMode，删除返回停用的规则及新修订。
门户成员无需管理权限即可使用个人安装入口。

个人技能和插件保存在当前客户端的用户目录。变更本地安装时按统一协议核对签名、租约、修订与宿主来源。
超期离线时先停止受影响的 DSH 并隔离失效内容，确认清理后才允许新会话。
恢复受管资源前须联网重新授权与验签。

D8确定Node复用Desktop自带版本，Python采用python-build-standalone、Java采用Eclipse Temurin
21 LTS，经平台审核签名后按需下载。机器契约沿本轮已有定义，P1契约补齐与各实现线边界见主文档。

## P1-K 统一协议

统一类型登记在 `unified-registry.json`。完整信任、目录、锁与 guardian 行为见 `unified-protocol.md`，本地五类文件格式见 `unified.schema.json`。授权矩阵见 `unified-authorization.json`，跨语言输入及预期结果见 `unified-vectors.json`，真实 Cordis YAML 夹具由 `cordis-upgrade-fixture.json` 索引。

共享 Skill 通过独立的宿主级 `auriga-shared` 提供者挂载，不改写任何上游预设。Node 目录锁持有者格式为 `UnifiedHostLockOwner`，争锁、陈旧锁及越权清理夹具见 `host-lock-fixtures.json`。真实 DSH 验证脚本为 `services/contracts/scripts/unified-real-dsh-smoke.mjs`，须先按仓库 `deploy/compose/real-dsh/package-lock.json` 在隔离 target 目录安装宿主，再从仓库根目录运行。
