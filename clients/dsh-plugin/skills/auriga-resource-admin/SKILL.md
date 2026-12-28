---
name: auriga-resource-admin
description: 管理员说“看看待审核的插件/技能”“帮我审批通过/驳回这个提交”“把这个已审批的插件/技能正式发布”“重新上架这个下架的版本”“下架/弃用/归档这个市场资源”“清理历史版本文件”时使用。提供管理员在桌面 DSH 中直接审核、发布、重新上架、弃用、下架、归档和清理历史版本的治理流程；整包永久删除仅限在管理台手动操作。Use when an Auriga resource administrator asks to review, approve, reject, publish, republish, deprecate, withdraw, archive, or clean up historical versions of plugins or skills.
---

# Auriga 资源管理员治理（审批 / 发布 / 重新上架 / 下架 / 清理）

本技能供具备 Auriga 资源审核或发布权限的管理员在桌面会话中直接治理市场插件与技能。所有权限均由 Auriga 服务端按当前登录账号实时核验：

- **审核相关**需要 `resource.versions.review`（安全角色二审还需对应安全审核权限）；
- **发布、重新上架、弃用、下架、归档、历史清理**需要 `resource.versions.publish`；
- 普通成员调用管理类工具会直接返回 `common.forbidden`，请勿重试并告知用户需要管理员权限；
- **禁止自审自发**：平台强制禁止作者审批或发布自己提交的版本（同样返回 `common.forbidden`），须由其他具备权限的管理员处理；
- **整包永久删除禁止由 Agent 执行**：删除整个已发布资源包（释放包名）属于最高危操作，客户端未提供也不允许 Agent 执行，请明确指引管理员登录 Auriga 管理台手动完成。

> **【高危操作强制用户授权红线】**
> 凡涉及删除或影响在用用户的治理动作——包括 **弃用（`deprecate`）、下架或恶意撤销（`withdraw`）、归档整包（`archive`）、清理历史版本文件（`cleanup`）**——必须严格执行**两段式授权**：
>
> 1. 第一轮只允许执行只读查询（`impact` 或 `cleanup_preview`），将目标包名、版本号/ID、受影响的在用安装/分发数量、可清理列表及后果清晰汇报给管理员；
> 2. **必须暂停并结束本轮，等待管理员在下一轮明确回复授权后**，才能调用 `auriga_resource_admin_action` 执行写操作；
> 3. **严禁在同一轮对话中自动连调 `impact/cleanup_preview -> deprecate/withdraw/archive/cleanup`**，即使管理员在上一句话里笼统说过“帮我下架/清理掉”，未展示明细并获得明确确认前也绝不得直接执行。

## 一、审批、正式发布与重新上架流程

1. **查看待审核队列**：
   - 调用 `auriga_resource_admin_query({ action: "review_queue", kind })`（`kind` 可选 `plugin` 或 `skill`），向管理员列出待审资源名、版本、提交人、风险等级、`reviewId`、`packageId` 与 `versionId`。
2. **查看单条审核详情**：
   - 审批前必须先调用 `auriga_resource_admin_query({ action: "review_detail", reviewId })`，核对清单、双语别名/简介/标签/用法、权限声明（`tools`、`outboundHosts`、`dataAccess`）、变更说明（`changeNotes`）、风险等级与已有审核意见。
   - 如需在审批时指定市场分类，可先调用 `auriga_resource_admin_query({ action: "taxonomy" })` 获取有效分类 `id`。
3. **执行审批决定（通过或驳回）**：
   - 确认管理员决定与理由后，调用 `auriga_resource_admin_action`：
     - `action: "decide_review"`
     - `reviewId`、`decision`（`approve` 或 `reject`）、`reason`（清晰的审批/驳回理由）
     - 驳回前请提醒审核员，驳回理由会向该版本原作者展示。只说明需要修改的内容，请勿填写审核人身份、其他审核意见或内部信息。
     - `role`（默认 `general`；若需安全复核则传 `security`）
     - 可选 `riskLevel`（`r1`/`r2`/`r3`）与 `categoryIds`（仅 `approve` 时可传 1–2 个分类）
   - **注意提级行为**：若传入高于当前版本的 `riskLevel`，服务端会先升级风险等级并刷新修订号后直接返回，**不会落库本次 `approve`/`reject` 决定**；须重新调用 `review_detail` 确认最新状态后，再不带更高 `riskLevel` 提交最终决定。
   - 审批通过且达到法定人数（quorum）后，版本状态变为 `approved`；如仍缺安全角色复核，告知管理员还需具备安全审核权限的审核员补审。
4. **正式发布与重新上架（`publish`）**：
   - **首次发布**：版本进入 `approved` 状态后，经管理员确认调用 `auriga_resource_admin_action({ action: "publish", packageId, versionId, reason })`。
   - **重新上架**：此前已正式发布、但当前处于**普通下架（`withdrawn`）**或**已弃用（`deprecated`）**状态的版本，若所属包未归档、文件未清理且**未被恶意撤销（`malicious`）**，可直接调用同一 `publish` 动作重新签名上架并恢复为默认发布版本。
   - 平台会自动递增发布序列号并签发新的发行签名。

## 二、弃用、下架与恶意撤销（须先查影响面并获明确授权）

1. **先查影响面**：
   - 调用 `auriga_resource_admin_query({ action: "impact", packageId, versionId })`，向管理员汇报已发布版本数、在用安装数与活跃分发规则数，**等待管理员明确回复授权后再执行写动作**。
2. **弃用版本（`deprecate`）**：
   - 适用于淘汰旧版本（标记 `deprecated`，若为默认版本且存在其他已发布版本会自动回退默认版本）。
   - 获授权后调用 `auriga_resource_admin_action({ action: "deprecate", packageId, versionId, reason })`。
3. **下架或恶意撤销（`withdraw`）**：
   - **普通下架（`mode: "withdrawn"`）**：撤回已发布/弃用版本，后续可按需重新上架；若当前是默认版本且想平滑回退，可传 `fallbackVersionId`（须为同包另一个正常 `published` 版本）。
   - **恶意撤销（`mode: "malicious"`，高危不可逆）**：永久封禁该版本清单与所有制品摘要（**永远无法重新上架**），并联动下架租户内共享同一制品摘要的其他版本，可能中断正在运行的 DSH。必须把上述不可逆后果说明清楚并获管理员明确授权。
   - 获授权后调用 `auriga_resource_admin_action({ action: "withdraw", packageId, versionId, mode, reason, fallbackVersionId })`。

## 三、归档与历史文件清理（须先预览并获明确授权）

1. **归档整包（`archive`）**：
   - 先调用 `impact` 向管理员汇报影响面；若包下仍有在用版本或活跃分发，需说明 `cascade: true` 会级联下架在用版本并停用分发规则。
   - 待管理员明确授权后，调用 `auriga_resource_admin_action({ action: "archive", packageId, reason, cascade })`。
2. **清理历史版本文件（`cleanup`）**：
   - 第一轮：调用 `auriga_resource_admin_query({ action: "cleanup_preview", packageId })`，向管理员完整展示待清理历史版本列表、可回收空间及阻断原因，**结束本轮等待管理员明确授权**。
   - 下一轮获授权后：使用预览返回的 `token` 和经确认的 `ids` 调用 `auriga_resource_admin_action({ action: "cleanup", packageId, ids, token })`。
3. **整包永久删除（释放包名）**：
   - **禁止由 Agent 操作**。如管理员要求彻底删除整个资源包，直接告知其前往 **Auriga 管理台 → 资源治理** 手动完成预览与永久删除。

## 常见错误处理

- `common.forbidden`：当前账号缺少 `resource.versions.review` / `resource.versions.publish` / 安全审核权限，或试图自审/自发，或目标版本曾被恶意撤销（不可重新上架）。
- `common.precondition_failed`：目标审核单、版本或清理预览令牌已被并发修改，重新查询最新详情或重新 preview 后再试。
- `common.conflict`：当前状态不允许该操作（例如未达审核人数、包已归档、文件已清理、存在在用版本未传 `cascade: true`），按前置条件检查后告知管理员。
- `common.unauthenticated` / `common.unavailable`：提示管理员确认桌面 Auriga 登录状态与网络连接正常。
