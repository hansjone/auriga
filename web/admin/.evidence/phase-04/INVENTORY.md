# Phase 04 — 资源治理现有能力与接口清单

日期：2026-11-28  
范围：`web/admin` 资源治理前端（实施前只读梳理）。

## 1. 路由与导航

| 路径 | 组件 | 说明 |
|------|------|------|
| `/resources` | redirect → plugins | |
| `/resources/plugins` | ResourceCenterView | kind=plugin, phase=directory |
| `/resources/plugins/{review\|published\|distribution}` | 同上 | 生命周期次级视图 |
| `/resources/skills`… | 同上 | kind=skill |
| `/resources/review?kind=` 等旧链 | redirect | 兼容 |
| `/resources/tools` | WorkflowUnavailableView | 预留未开放 |

主导航：`navigation.ts` 资源治理 → 插件 / 技能 / 工具托管。

## 2. 前端文件

| 文件 | 职责 |
|------|------|
| `ResourceCenterView.vue` | kind + phase Tabs 壳 |
| `ResourceCatalogView.vue` (~1700 行) | 四阶段列表、详情、审核、发布、下架、对比、预览 |
| `ResourceUploadPanel.vue` | 上传解析、确认、送审 |
| `ResourceAssignments.vue` | 范围分发规则 |
| `resourceCatalogApi.ts` | 统一目录 API |
| `resourceCatalogUpload.ts` / `resourceUploadParser.ts` / `resourceSkillPreview.ts` / `resourceHash.ts` | 上传打包与校验 |
| `resourceCatalogPolicy.ts` | 发布阻塞、风险选项、分发生效、文本 diff |
| `resourceCatalogMessages.ts` / `resourceMessages.ts` | 文案 |
| `resources.css` | 样式 |

## 3. API（`/api/resource/v1`）

| 能力 | 方法 | 分页 |
|------|------|------|
| 包列表 | GET catalog/packages?kind&limit&cursor | cursor；UI 默认 limit=20（API client 仍可传） |
| 包详情 | GET packages/{id} | ETag |
| 创建包 | POST packages | Idempotency + If-Match |
| 版本列表 | GET packages/{id}/versions | cursor limit=50 |
| 版本详情 | GET …/versions/{vid} | ETag |
| 上传版本 | POST …/versions (multipart) | |
| 送审 | POST …/submissions | |
| 待审列表 | GET admin/catalog/review | |
| 审核详情/决定 | GET/POST admin/reviews… | |
| 已发布 | GET admin/catalog/published | |
| 签名发布 | POST …/publications | |
| 下架/紧急撤销 | POST …/withdrawals {mode,reason} | withdrawn \| malicious |
| 分发规则列表/创建 | admin/distributions | |
| 精确登记/删除 | admin/assignments | |
| 制品预览 | GET …/artifacts/{aid} | 只读，不跟随跳转 |

无：服务端名称搜索、全量筛选、受影响实例计数、独立“文件树”专用 API（预览靠制品拉取）。

## 4. 权限键（前端使用）

- `resource.packages.read` / `upload`
- `resource.versions.submit` / `review` / `publish`（及安全审核相关）
- 分发相关读/写键由 CatalogView `permission` 按 phase 选择

策略（`resourceCatalogPolicy`）：作者不可自审/自发布；独立审核人数与安全审核人数；风险下限；插件默认更高门槛。

## 5. 上传差异

| | 插件 | 技能 |
|--|------|------|
| 包 | `.tgz` ≤64MiB | 文件夹 / tgz / tar.gz ≤5MiB |
| 清单 | plugin.packageName 等 | skill.entry=`SKILL.md` |
| 解析 | `parseResourceSource` / `finalizeResourceUpload` | 同，含 packSkillFolder |

上传 ≠ 自动送审（可草稿保存后再 submit）。

## 6. 已有业务能力（须保留）

目录列表、上传/上传新版本、版本历史、送审、独立/安全审核进度与决定、签名发布、下架与紧急撤销文案与模式、权限声明与 diff、包内文本预览、版本文本对比、范围分发规则、精确版本登记、cursor 分页、step-up、幂等与 CAS、工具托管未开放页。

## 7. UI 缺口（本阶段要改）

- 永久顶部上传区 → Dialog
- 详情/版本堆在列表下方 → 独立详情页（04.2）
- 手工 UUID 分发表单 → 对象选择器（04.4）
- 双层同款下划线 Tabs → 主 Tabs + Segmented
- 权限声明逗号长串 → 结构化（04.2）
- 分页未用 AdminPagination / 默认 50
- 缺统一模块页头文案

## 8. 子阶段

1. **04.1** 布局 + 目录 + 上传 Dialog  
2. **04.2** 独立详情 + 权限/文件/对比  
3. **04.3** 审核工作台 + 发布/下架/撤销  
4. **04.4** 分发 + 业务对象选择器  
