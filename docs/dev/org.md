# org 组织与权限

## 装配

`OrgModuleConfiguration` 导入 `OrgRuntimeConfiguration`；后者在
`auriga.service.schema=org` 时启用（见 `platform-app` 的 `org` profile：
`application-org.yaml`）。运行时角色与迁移角色分离，见 [common.md](common.md)。

```yaml
auriga:
  service:
    name: org
    schema: org
  errors:
    message-bundles: [messages/org-errors]
spring:
  flyway:
    schemas: org
    locations: classpath:db/org
```

合并部署时 org 与 iam 各用自己的 DataSource / schema / outbox；同进程本地装配时，
org 注册的 `PermissionResolver` 与 `IdentityPolicyHooks` 会替换 iam 的
`@ConditionalOnMissingBean` 默认空实现，令牌签发与 `invite_only` 登录走真实权限与邀请兑换。

## 表（schema `org`）

| 表 | 说明 |
|---|---|
| `tenant` | 租户；私有部署种子行 slug=`default`，id=`00000000-0000-0000-0000-000000000001` |
| `member` | 成员，id = iam 账号 id |
| `group` / `group_member` | 组与组员（可挂 parent） |
| `permission` | 权限目录（当前种子为 org 域） |
| `role` / `role_binding` | 角色（权限 key 集合）与绑定（member/group/service_account） |
| `policy` | 策略键 `workspace` / `egress` / `login` |
| `quota` | 默认 / 组 / 成员覆盖 |
| `invitation` / `invitation_redemption` | 邀请与兑换记录（幂等键 invitation+account） |

业务表均 `tenant_id` + FORCE RLS。登录前按 host 解析租户使用
`resolve_tenant_by_host` / `default_tenant`（SECURITY DEFINER，内部绑定默认租户以满足 RLS）。

## 权限模型

成员有效权限由直接授予账号的角色和直接加入的分组所绑定的角色合并得到。
`OrgStore.groupRoleKeys` 仅匹配直接成员关系。仅加入子组不会获得父组或其他祖先组的角色。
成员同时直接加入父组时，父组的角色也会计入。更换或解除父组本身不会改变成员的角色。

内置角色（不可改删）：`owner`、`admin`、`member`、`external`。
`owner` 含全部 `org.*` 管理权限；`admin` 不含 `org.tenant.write`。

分组操作的授权上限另行计算。`OrgStore.groupEffectivePermissions` 合并目标组和所有祖先组
绑定的角色权限。加人、移出成员、删除组和修改组时，操作者必须覆盖这组权限。创建子组
或指定新父组时还要覆盖所选父组及其祖先的权限。解除父组时仍检查原父链。
授予角色时操作者必须覆盖该角色的权限，向组授权还要覆盖该组及祖先组的权限。
修改自定义角色时同时检查旧、新权限，删除时检查旧权限。超出上限返回 `403 org.grant_exceeds_own`。撤销/停用最后一个 `owner` 绑定 → `409 org.last_owner`。

## 分组父链完整性

创建或更新分组指定父组时，服务端在当前租户内检查父组存在，并遍历完整祖先链。
自指、挂到自己的后代、已有循环链返回 `409 common.conflict`；不存在或其他租户的
父组，以及祖先链断裂，统一返回 `404 common.not_found`。查询带显式租户条件并受
FORCE RLS 约束，不探测其他租户。祖先查询使用递归 `UNION` 去重，坏链也会终止，
不依赖前端过滤或数据库超时来判环。

`createGroup`、`updateGroup`、`deleteGroup` 在读取结构和进行权限检查前，先在同一
事务内以 `UPDATE tenant SET id=id WHERE tenant_id=? AND id=?` 锁住当前租户行，直到提交或回滚。
同值写入保留租户字段不变，并使 PostgreSQL 建立新的行版本。PostgreSQL 默认
`READ COMMITTED` 下，等待者取得锁后的查询能看到上一笔已提交的结构；同租户并发
互挂只能有一笔成功，创建/重挂也不能与删除父组交错留下悬空引用。锁不会锁住其他
租户行。外层 `REPEATABLE READ` 事务持有旧快照时，同值写入产生的并发写冲突会
回滚为 `409 common.conflict`，不进行内部重试。当前迁移未对租户表安装业务触发器；
该写入不调用租户更新事件。

手动组 PATCH 省略 `parentId` 保留父组，显式传 `null` 解除父组，传 UUID 则指定父组。
映射组由身份源维护，拒绝人工修改、删除及增删成员。创建邀请和首次兑换邀请时也会检查目标组为手动组。

`OrgGroupHierarchyTest` 使用真实嵌入式 PostgreSQL 和非表所有者运行时角色验证三层
成环、自环、并发互挂、创建/删除竞争、跨租户与缺失父组、已有坏链及权限上限。
竞争测试用闩锁控制事务提交并检查数据库锁等待；坏链用例设置事务级
`statement_timeout`，防止回归使测试无限等待。

## 配额读写完整性

组和成员配额的 GET/PUT/DELETE 都在事务内核对当前租户目标。不存在、其他租户
以及只有历史孤儿覆盖而没有目标的情况，统一返回 `404 common.not_found`，不会
通过管理员连接或跨 schema 查询探测其他租户。目标已验证存在但未设置覆盖时，
GET/DELETE 保持既有 `404 org.not_found`，与缺失目标的错误码区分；默认覆盖缺省
返回 `{}`，默认 DELETE 保持既有 `409 org.conflict`。

PUT 和 DELETE 先取得上述租户结构锁，再校验目标及读写覆盖，与正式组删除采用
相同锁顺序。首次并发写同一覆盖会依序完成，避免 UPDATE→INSERT 唯一键竞争；
组删除与配额写入也不能交错留下孤儿覆盖。PUT 仍是没有 ETag 的整层替换，后提交
的合法写入可以覆盖前一层内容，不提供多管理员编辑冲突检测。

已知字段按正式 Quota schema 校验：根、`instance` 和 `model` 是 object；
`cpuMillis`、`memoryMb`、`diskGb` 是不小于 100、256、1 的整数，不能为 null；
`maxInstances`、`monthlyBudgetMicros`、`dailyTokens` 是非负整数或 null；
`alwaysOnAllowed` 是 boolean；`currency` 匹配三位大写字母。拒绝数值字符串与浮点
节点，不做截断或取整。省略、null、0、false 各自保留。schema 没有禁止额外属性，
根和 section 的未知字段原样往返，不使用全字段白名单。
多组间未知字段没有契约定义的放宽排序；混合类型值保留原节点，不尝试强转成
boolean 或整数，也不以转换失败产生 0/false。

HTTP 使用 JSON 树和 PostgreSQL jsonb 存取整数，不套用生成 DTO 的 Integer 范围，
也不套用 JavaScript 的 `2^53-1` 上限；大于 int64 的可存储整数仍能精确读写及比较。
多组有效配额按原数值节点作精确大小比较，保留成员→多组最宽松→默认的逐字段优先级，
null 表示不限并优先于组内具体数值。gRPC 的已知数值字段是 optional int64，超出
int64 的有效值明确返回 `common.validation_failed`，不会截断或当作不限，HTTP 数据
保持原值。历史非法根、section 或已知字段在读取时同样安全返回该校验错误，不改写
或清理原数据。

本服务没有可信的 gateway 部署币种输入，因此只核对 `currency` 形状；部署币种
一致性仍需后续接线，不新增跨服务调用或配置，也不在本批增加模型预算执行。

`OrgQuotaIntegrityTest` 使用真实 PostgreSQL、非表所有者运行角色及 tenant RLS，
覆盖目标隔离、合法整层替换、类型/最小值/null/0/false/未知字段、大整数与 gRPC
边界、有效合并、首次并发写入、组删除竞争及事务回滚。并发测试以闩锁与数据库锁
等待观察控制交错，不使用 sleep。

## 事件

经 common `EventPublisher`（outbox）：`user.created` / `user.updated` /
`user.disabled` / `user.enabled` / `user.offboarded` / `user.permissions_changed`，
payload 见 `contracts/events/user.schema.json`。

## 与 iam 接线

| Bean | 说明 |
|---|---|
| `OrgPermissionResolver` | 实现 `iam.api.PermissionResolver`；签发访问令牌时写入真实 `perms` |
| `OrgIdentityPolicyHooks` | 实现 `consumeInvitation`；优先读 `PendingAccount` 或 `profile.accountId` |

当前 iam `LoginManager` 调用 hook 时未传入 pending account id。临时桥：

1. `org.api.PendingAccount.call(accountId, …)`（测试 / 将来 iam 包装），或  
2. 在调用前把 `accountId` 写进 ExternalProfile（建议主控改 iam 一行）。

gRPC：`TenantService`、`MemberService`、`AuthorizationService`、`InvitationService`、
`QuotaService`、`PolicyService`（契约 `contracts/proto/auriga/org/v1/org.proto`）。

HTTP：`/api/org/v1/**`，`/admin/**` 使用 `@AdminOnly` + `@RequiresPermission`；
`GET /invitations/preview/{code}` 为 `@PublicEndpoint`。

## 邀请链接与部署前提

创建邀请的正式 201 响应要求同时包含 `code` 和 `url`。必须恰好有一个经过
`DeploymentAccess.load` 校验的 `DeploymentAccess` Bean，且其 `tenantId()` 与当前租户一致。
邀请链接由门户来源、`/invite/` 和一次性码组成。管理台只展示和复制完整链接。
直接访问安装时的管理台时使用 `portalUrl()`，保留其协议和端口，支持域名及纯 IP 部署。
经受信代理访问时，只在[允许列表](nas.md#按访问来源生成对外链接)中匹配门户别名。
管理台与门户没有匹配关系时仍用安装门户，不把邀请指向当前管理台或任意其他服务。
combined 部署复用 iam 已发布的部署访问 Bean（其文件配置见 [iam.md](iam.md)）；
org 不增加请求可控的 URL 字段或另一套配置协议。

缺少配置、存在多个部署身份（即使其中一个标为 `@Primary`），或租户不匹配时，
创建邀请返回既有 `503 common.unavailable`，不会创建记录、生成并回显 code，
也不会返回占位链接。配置应在启用邀请创建前完成。请求体和未经校验的请求头不能指定门户。
原三参数 `OrgService` 构造器
和无配置的 org 装配仍可用，非邀请 API 及已有邀请的预检、预览和兑换不依赖此配置。

code 保持原有的 24 字节安全随机数，以无 padding 的 Base64URL 编码为固定 32 字符，
可直接作为 `/invite/` 后的单个路径片段。仅创建成功响应包含原始 code 和链接；
数据库仍只保存 SHA-256 哈希，列表、预览与兑换事件不增加原始 code 或 URL。
邀请用途限制、撤销、有效期、使用次数及同一账号兑换幂等保持原逻辑。

`OrgCoreTest` 使用真实 PostgreSQL、非表所有者运行角色及 tenant RLS 验证可信来源、
HTTP 纯 IP 与 HTTPS 非默认端口、跨租户配置拒绝、缺配置和歧义来源失败无新行、
恶意请求来源不影响链接、仅哈希持久化和原兑换流程，并覆盖可选 Bean 的运行时装配。

## 权限 key 清单（均在 OpenAPI）

`org.tenant.write`、`org.members.read|write|offboard`、`org.groups.read|write`、
`org.roles.read|write|grant`、`org.policies.read|write`、`org.quotas.read|write`、
`org.invitations.read|write`。


## 桌面设备的业务访问

Org 在处理持有设备令牌的业务请求前核验设备当前授权，包括个人资料、配额、租户和管理接口。服务在设备暂时挂起或无法核验时返回 503，已撤权设备返回 403。公开邀请预览保留原入口。合并部署直接使用 IAM；独立部署配置 `auriga.remote.iam.target` 及 `auriga.org.iam-client-certificate-file`、`auriga.org.iam-client-key-file`、`auriga.org.iam-ca-file`。Org 使用自身服务令牌和 mTLS，IAM 的 `auriga.grpc.server.tenant-delegates` 需包含 `svc:org`。
