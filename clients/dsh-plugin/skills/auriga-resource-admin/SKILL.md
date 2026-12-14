---
name: auriga-resource-admin
description: 管理员说“看看待审核的插件/技能”“帮我审批通过/驳回这个提交”“把这个已审批的插件/技能正式发布”“下架/弃用/归档这个市场资源”“清理历史版本文件”“永久删除这个插件/技能包”时使用。提供管理员在桌面 DSH 中直接审核、发布、弃用、下架、归档、清理历史版本和整包永久删除的完整治理流程。Use when an Auriga resource administrator asks to review, approve, reject, publish, deprecate, withdraw, archive, clean up, or purge plugins or skills.
---

# Auriga 资源管理员治理（审批 / 发布 / 下架 / 删除）

本技能供具备 Auriga 资源审核或发布权限的管理员在桌面会话中直接治理市场插件与技能。所有权限均由 Auriga 服务端按当前登录账号实时核验：

- **审核相关**需要 `resource.versions.review`（安全角色二审还需对应安全审核权限）；
- **发布、弃用、下架、归档、清理、永久删除**需要 `resource.versions.publish`；
- 普通成员调用管理类工具会直接返回 `common.forbidden`，请勿重试并告知用户需要管理员权限；
- **禁止自审自发**：平台强制禁止作者审批或发布自己提交的版本（同样返回 `common.forbidden`），须由其他具备权限的管理员处理。

## 一、审批与正式发布流程

1. **查看待审核队列**：
   - 调用 `auriga_resource_admin_query({ action: "review_queue", kind })`（`kind` 可选 `plugin` 或 `skill`），向管理员列出待审资源名、版本、提交人、风险等级、`reviewId`、`packageId` 与 `versionId`。
2. **查看单条审核详情**：
   - 审批前必须先调用 `auriga_resource_admin_query({ action: "review_detail", reviewId })`，核对清单、双语别名/简介/标签/用法、权限声明（`tools`、`outboundHosts`、`dataAccess`）、变更说明（`changeNotes`）、风险等级与已有审核意见。
   - 如需在审批时指定市场分类，可先调用 `auriga_resource_admin_query({ action: "taxonomy" })` 获取有效分类 `id`。
3. **执行审批决定（通过或驳回）**：
   - 确认管理员决定与理由后，调用 `auriga_resource_admin_action`：
     - `action: "decide_review"`
     - `reviewId`、`decision`（`approve` 或 `reject`）、`reason`（清晰的审批/驳回理由）
     - `role`（默认 `general`；若需安全复核则传 `security`）
     - 可选 `riskLevel`（`r1`/`r2`/`r3`）与 `categoryIds`
   - 审批通过且达到法定人数（quorum）后，版本状态变为 `approved`；如仍缺安全角色复核，告知管理员还需具备安全审核权限的审核员补审。
4. **正式发布签发**：
   - 版本进入 `approved` 状态后，若管理员明确要求同时发布，调用 `auriga_resource_admin_action({ action: "publish", packageId, versionId, reason })`。
   - 平台会自动签发覆盖清单与制品摘要的发行签名，并将该版本设为默认发布版本。返回结果后告知管理员发布成功。

## 二、弃用、下架与恶意撤销

执行任何下架或归档操作前，**先查影响面**：

1. **查询影响面**：
   - 调用 `auriga_resource_admin_query({ action: "impact", packageId, versionId })`，查看在用安装数、活跃分配数与已发布版本数，并向管理员汇报。
2. **弃用版本（`deprecate`）**：
   - 适用于温柔淘汰旧版本（标记 `deprecated`，若为默认版本且存在其他已发布版本会自动回退默认版本）。
   - 调用 `auriga_resource_admin_action({ action: "deprecate", packageId, versionId, reason })`。
3. **下架或恶意撤销（`withdraw`）**：
   - **普通下架（`mode: "withdrawn"`）**：撤回已发布/弃用版本；若当前是默认版本且想平滑回退，可传 `fallbackVersionId`（须为同包另一个正常 `published` 版本）。
   - **恶意撤销（`mode: "malicious"`，高危不可逆）**：永久封禁该版本清单与所有制品摘要，并联动下架租户内共享同一制品摘要的其他版本。**必须明确向管理员说明后果并取得二次确认后才可执行**。
   - 调用 `auriga_resource_admin_action({ action: "withdraw", packageId, versionId, mode, reason, fallbackVersionId })`。

## 三、归档、历史文件清理与整包永久删除

以下操作均属于**高危治理动作**，必须先预览/核对影响面并获管理员明确确认后再执行：

1. **归档整包（`archive`）**：
   - 先调用 `impact`；若包下仍有在用版本或活跃分配，不传 `cascade: true` 会返回 `common.conflict`。
   - 经管理员确认后调用 `auriga_resource_admin_action({ action: "archive", packageId, reason, cascade })`。
2. **清理历史版本文件（`cleanup`）**：
   - 第一步：调用 `auriga_resource_admin_query({ action: "cleanup_preview", packageId })`，获取可清理版本列表、可回收空间及 64 位 `token`。
   - 第二步：向管理员展示待清理版本与阻断原因，确认要清理的 `ids` 列表。
   - 第三步：调用 `auriga_resource_admin_action({ action: "cleanup", packageId, ids, token })`。
3. **整包永久删除并释放包名（`purge`，最高危不可逆）**：
   - 第一步：调用 `auriga_resource_admin_query({ action: "purge_preview", packageId })`。若返回 `reasons` 非空（仍有在用安装、活跃分配、待审单或有效下载票据），先告知管理员具体阻断项，无法直接删除。
   - 第二步：无阻断项时，向管理员展示完整技术名 `name`、版本数量与即将回收的制品，**要求管理员明确确认永久删除**。
   - 第三步：使用 preview 返回的 `token` 与完全一致的技术名 `name` 调用 `auriga_resource_admin_action({ action: "purge", packageId, name, token })`。

## 常见错误处理

- `common.forbidden`：当前账号缺少 `resource.versions.review` / `resource.versions.publish` / 安全审核权限，或试图自审/自发自己的提交。
- `common.precondition_failed`：目标审核单、版本或清理/删除预览令牌已被并发修改，重新查询最新详情或重新 preview 后再试。
- `common.conflict`：当前状态不允许该操作（例如未达审核人数不能 publish、存在在用版本未传 `cascade: true` 不能 archive、存在引用不能 purge），按前置条件检查后告知管理员。
- `common.unauthenticated` / `common.unavailable`：提示管理员确认桌面 Auriga 登录状态与网络连接正常。
