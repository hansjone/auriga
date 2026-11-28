# Phase 05 — 运行环境管理模块 UI/UX 重构验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082  
实测路径：`/instances`、`/runtime/devices`、`/nodes`、`/runtime/maintenance`、`/runtime/headquarters`  
静态目录：`D:\auriga-beta-state\beta-ui\static\admin`（`index-ClFFMQxi.js` / `index-ChasqkCG.css`）

范围：仅运行环境模块前端信息架构与交互统一；**未改** API 契约、权限键、实例生命周期、迁移状态机、调度策略与审计逻辑。

## 门禁

| 检查 | 结果 |
|------|------|
| eslint（改动文件，max-warnings 0） | 通过 |
| vue-tsc | 通过 |
| vitest（nodes / placements / management / devices / home） | **103** 相关用例通过 |
| vite build | 通过 |
| beta-ui 部署 | 已复制到 `static/admin` |

## 信息架构

1. 统一标题「运行环境」+ 副标题  
2. 一级 Tab：成员实例 / 现场终端 / 运行节点 / 维护管理 / 总部 Agent · 系统 DSH  
3. `AdminLayout` 隐藏运行环境侧栏二级导航，避免与模块壳 Tabs 重复  
4. 维护管理二级：池容量 / 维护重建 / 迁移计划（query `panel=`）  
5. `/instances/migration` → `/runtime/maintenance?panel=migration`

## 公共组件复用

| 组件 | 用途 |
|------|------|
| `RuntimeModuleShell` + `AdminPageHeader` | 模块标题与一级 Tabs |
| `AdminTableToolbar` / `AdminRefreshIcon` | 左筛选右刷新/操作 |
| `AdminPagination` | 默认每页 20；节点/终端客户端分页；实例 cursor |
| `AdminDetailDrawer` | 实例 / 终端 / 节点详情；接入令牌管理 |
| `AdminFormDialog` | 接入节点弹窗 |
| `AdminStatus` / `AdminEntityCell` / `AdminCopyableId` / `AdminDateTime` | 状态点、名称图标、截断 ID、时间 |
| `AdminAsyncState` / `AdminEmptyState` | 加载骨架 / 空 / 错误 / 无权限 / 未开放 |

## 改动摘要

| 文件 | 作用 |
|------|------|
| `RuntimeModuleShell.vue` | 运行环境模块壳 |
| `InstancesView.vue` | 日常实例列表；迁出 PlacementAdministration；Drawer |
| `DevicesView.vue` | 表格密度、状态点、客户端分页、心跳进详情 |
| `NodesView.vue` | 统一列表/分页/Drawer；接入入口；编辑中轮询不覆盖 |
| `nodes/JoinMaterials.vue` | 接入弹窗 + 令牌抽屉，不再堆在列表下 |
| `MaintenanceView.vue` | 维护管理壳 + 二级面板 |
| `PlacementAdministration.vue` | `panel` 分段；容量结构化卡片；错误码进诊断详情 |
| `WorkflowUnavailableView.vue` | 总部入口复用 RuntimeModuleShell + 未开放态 |
| `navigation.ts` / `resourceMessages.ts` / `router.ts` / `AdminLayout.vue` | Tabs、文案、路由、去重导航 |

## 截图

| 文件 | 内容 |
|------|------|
| `phase-05-instances.png` | 成员实例列表（空数据） |
| `phase-05-devices.png` | 现场终端列表（空数据） |
| `phase-05-nodes.png` | 运行节点列表 |
| `phase-05-nodes-detail.png` | 节点详情抽屉 |
| `phase-05-join-node.png` | 接入节点弹窗 |
| `phase-05-join-tokens.png` | 接入令牌管理抽屉 |
| `phase-05-capacity.png` | 池容量 |
| `phase-05-rebuild.png` | 维护重建（全池影响） |
| `phase-05-migration.png` | 迁移计划 / 五步向导 |
| `phase-05-headquarters.png` | 总部 Agent 未开放 |
| `phase-05-empty.png` | 空数据（同实例页） |
| `phase-05-error.png` / `phase-05-error-capacity.png` | 池容量请求失败态 |

说明：当前 beta 环境成员实例/终端列表为空属真实数据；节点列表有 demo 数据。迁移向导与历史计划在本环境返回 `common.not_found`（见下）。

## 后端 / 环境问题（未掩盖）

1. **池容量 / 迁移 candidates·history** 在本环境返回 `common.not_found` — UI 展示失败态与诊断详情，不伪造容量或计划。  
2. **维护读取权限** 短暂提示「需要分配管理读取权限」后仍可进入面板并收到 not_found — 需后端确认 placement 管理 API 在 beta 是否挂载。  
3. **实例列表** 无服务端 `q` 时，搜索仅本页筛选并明示。  
4. **总部 Agent** 仍为预留入口，无业务操作。

## 尚未支持 / 已知限制

- 迁移五步向导 UI 已迁入维护管理；本环境因 API not_found 无法演示完整执行进度实况。  
- 节点状态概览统计未加（无可靠全量聚合接口）。  
- 接入材料仍遵循一次性展示与清除策略，不改敏感信息处理。

## 结论

Phase 05 运行环境模块信息架构、列表/抽屉/接入弹窗/维护分包与总部未开放态已落地，门禁通过并已部署本机 beta-ui；浏览器截图已存证。
