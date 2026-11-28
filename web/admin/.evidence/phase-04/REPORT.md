# Phase 04 — 资源治理中心重构验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082 （beta-ui `D:\auriga-beta-state\beta-ui\static\admin`）  
范围：仅 `web/admin` 资源治理前端重构；**未改后端契约、状态机、权限/风险/审核人数规则**。

## 门禁

| 检查 | 结果 |
|------|------|
| lint（改动相关文件，eslint max-warnings 0） | 通过 |
| typecheck（vue-tsc） | 通过 |
| vitest | **47 files / 721 tests** 通过 |
| vite build | 通过（`index-C0y6SzyG.js`） |
| 部署到 beta-ui static/admin | 已复制，`index.html` **2026-11-28 19:44:04** |

## 1. 现有业务能力清单

见同目录 [`INVENTORY.md`](./INVENTORY.md)。实施前只读梳理：路由、API、权限键、上传差异、须保留能力与 UI 缺口。

## 2. 主要改动与领域组件

| 组件 / 文件 | 作用 |
|-------------|------|
| `ResourceModuleShell.vue` | 统一模块页头 + 插件/技能/工具 Tabs |
| `ResourceCenterView.vue` | 生命周期 Segmented（目录/审核/已发布/分发） |
| `ResourceDetailView.vue` | 独立详情页（概览/版本/权限/文件/审核） |
| `ResourcePermissionView.vue` | 结构化权限声明（工具/网络/工作区） |
| `ResourcePicker.vue` | 资源+版本候选选择；高级 ID 输入兜底 |
| `AdminDialog.vue` | `:append-to-body="false"`（与注释一致，测试可挂载） |
| `ResourceCatalogView.vue` | 上传 Dialog、AdminPagination(默认 20)、审核工作台双栏、分发 Dialog |
| `ResourceAssignments.vue` | 范围规则列表优先；创建进 Dialog + Picker + 治理方式说明 |
| `router.ts` | `/resources/:kind/packages/:packageId` 详情路由 |

## 3. 四子阶段结果

### 04.1 资源目录与上传
- 模块头：资源治理 / 副标题
- 主 Tabs + Segmented，去掉双层同款下划线 Tabs
- 永久上传区 →「上传插件/技能」主按钮 + Dialog
- 列表：名称/简介、最新版本、最新状态、已发布版本、提交人、可见范围、操作
- AdminPagination，默认 pageSize=20

### 04.2 资源详情与版本
- 独立路由详情页，返回目录
- 版本选择器；切换后权限/文件/审核同步
- 权限结构化；原始清单折叠 JSON；高级 ID 可复制
- 包内文件：左侧列表 + 右侧只读预览；安全提示保留
- 版本对比：列表选择基准版本（高级 ID 仍可）

### 04.3 审核与发布
- 审核列表：独立审核与安全审核分列计数（不合并误导）
- 审核工作台：左材料 / 右决策面板（窄屏上下）
- 阻塞原因明文展示；作者自审/自发布限制保留
- 下架 vs 紧急撤销：文案分层 + 严重样式

### 04.4 分发管理
- 范围分发规则 / 实例分发分区
- 创建规则、登记精确版本进 Dialog，不再永久大表单
- ResourcePicker；无可靠候选时高级 ID + 说明

## 4. 路由与交互变化

| 路径 | 说明 |
|------|------|
| `/resources/plugins` 等 | 目录（不变） |
| `/resources/plugins/review\|published\|distribution` | 生命周期（不变） |
| `/resources/plugins/packages/:id?version=` | **新增**独立详情 |
| `/resources/tools` | 预留未开放（Shell 内说明） |
| 旧 `/resources/review?kind=` | 仍 redirect |

## 5. 安全规则保留情况

- 作者不可自审 / 自发布（前端策略 + 服务端仍为准）
- 独立审核人数 / 安全审核人数 / 风险下限未改
- 上传 ≠ 自动送审
- 权限声明 ≠ 平台授予 ≠ 验签
- 包内预览不执行、不跟跳转
- 紧急撤销高影响确认文案保留
- 未伪造受影响实例数

## 6. API 能力与缺口

| 能力 | 状态 |
|------|------|
| packages/versions/review/published/distributions/assignments/artifacts | 已接 |
| 服务端名称搜索 / 全量筛选 | **无** — 未做伪全量筛选 |
| 受影响实例计数 | **无** — 不虚构 |
| 专用文件树 API | **无** — 复用制品预览 |
| 实例候选远程搜索 | **弱/无统一入口** — 精确登记保留 ID；报告缺口 |

## 7. 测试与构建

- 定向：`resourceCatalog` / `resourceDetail` / `resourceAssignments` / `resourceRoutes` / `resourceUploadPanel` 通过
- 全量 vitest + vue-tsc + vite build 通过
- 修复：详情模板对残缺 `manifest.plugin` 使用可选链，避免 `dshVersionRange` 崩溃；模板内联 TS 注解改为脚本函数

## 8. 截图

| 文件 | 内容 |
|------|------|
| `phase-04-plugins-catalog.png` | 插件目录 + 上传按钮 + 分页 20 |
| `phase-04-resource-detail.png` | 独立详情 + 版本选择 + Tabs |
| `phase-04-review-list.png` | 审核列表分列进度 |
| `phase-04-distribution.png` | 范围规则 + 实例分发入口 |
| `phase-04-tools-reserved.png` | 工具托管未开放说明 |

## 9. 已知限制

1. AdminLayout 仍有一层资源子导航，与模块内 Tabs 并存（未改 Shell 架构）。
2. 审核/已发布仍可在列表页打开内联工作台；详情页覆盖目录深链，完整“仅详情页”收敛可后续再收。
3. 实例/成员/分组远程选择器受后端候选 API 限制，高级 ID 仍为兼容入口。
4. Demo 包清单可能缺 `plugin` 元数据字段；UI 已兜底显示「—」，不假装有完整 npm/兼容范围。
5. 未改后端、未开放工具托管业务、未重构运行环境等其他模块。

## 结论

Phase 04 四个子阶段已在现有 Vue 管理台落地，门禁通过并已部署到本机 beta-ui。  
**到此停止 Phase 04**，不提前重构其他管理模块。
