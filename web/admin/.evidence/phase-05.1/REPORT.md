# Phase 05.1 — 运行环境 UI/UX 收尾与验收修正

日期：2026-11-28  
入口：http://127.0.0.1:18082  
静态目录：`D:\auriga-beta-state\beta-ui\static\admin`（`index-BWqrBTut.js` / `index-C7pBc_lw.css`）

范围：仅运行环境剩余 UI/UX 抛光；**未改**导航架构、业务模型、后端契约；不伪造数据、不吞异常。

## 门禁

| 检查 | 结果 |
|------|------|
| eslint（改动文件） | 通过 |
| vue-tsc | 通过 |
| vitest（placements + nodes） | **38** 通过（含迁移列表/向导拆分、`common.not_found` 仅进诊断详情） |
| vite build + beta-ui 部署 | 通过 |

## 本轮落地

1. **列表空状态**：成员实例 / 现场终端保留表头、空态文案与分页；搜索筛选左、刷新右；「仅筛选当前页」为次级说明。  
2. **运行节点**：Server 图标；工具栏顺序刷新 → 接入令牌 → 接入节点（主按钮）；分页文案统一；自动刷新与编辑保护保留。  
3. **节点详情**：头部图标/名称/主机名/状态；指标结构化；离线时效提示；`null`/`undefined` 显示「未知」而非 `null` 或 0；UUID 进技术信息可复制；排空为低强调 plain warning。  
4. **接入弹窗**：用途说明；备注/有效期分层字段；取消左、主操作右。  
5. **接入令牌抽屉**：标题「接入令牌」；「未使用且未过期」为说明；刷新在工具栏；标准空状态；不把令牌消失解释为接入成功。  
6. **维护管理**：org-segmented 二级 Tabs；池容量错误态 + 可展开诊断；维护重建展示失败/空/加载而非空白；迁移默认历史列表，创建进入独立五步向导（`?wizard=1`）。  
7. **总部 Agent**：RuntimeModuleShell + 图标/标题/未开放态/隔离说明，无假操作。

## 截图

| 文件 | 内容 |
|------|------|
| `phase-05.1-instances-empty.png` | 成员实例空表（表头+空态+分页） |
| `phase-05.1-devices-empty.png` | 现场终端空表 |
| `phase-05.1-nodes.png` | 运行节点列表 |
| `phase-05.1-nodes-detail.png` | 节点详情抽屉 |
| `phase-05.1-join-node.png` | 接入节点弹窗 |
| `phase-05.1-join-tokens.png` | 接入令牌抽屉 |
| `phase-05.1-capacity-error.png` | 池容量错误态 |
| `phase-05.1-rebuild.png` | 维护重建状态 |
| `phase-05.1-migration-list.png` | 迁移计划历史列表 |
| `phase-05.1-migration-wizard.png` | 独立五步向导 |
| `phase-05.1-headquarters.png` | 总部未开放 |

## `common.not_found` 诊断（未掩盖）

实测路径：`GET` 池容量 / 迁移 history / candidates（本机 beta）。

| 观察 | 结论 |
|------|------|
| 主文案 | 「请求未完成…」——**不含**错误码 |
| 技术详情 | `… (common.not_found)` |
| HTTP | `404`，body `code: common.not_found`，`instance: /api/workspace/v1/admin/placements/capacity`，文案「请求的资源不存在。」 |

**不得仅凭错误码推断原因。** 本机实测为 **HTTP 404**（路由或资源未挂载更像，而非 403 权限拒绝）。仍可能是：beta 未挂载 placement 管理路由、缺少 Mock、或路径与后端不一致。本轮 UI 只诚实展示失败与诊断详情，**不**伪造容量/计划/成员数，**不**改后端契约。

## 用户可见验收入口

- 成员实例 / 现场终端空状态：`/instances`、`/runtime/devices`  
- 节点详情 / 接入：`/nodes`  
- 池容量错误 / 重建 / 迁移列表与向导：`/runtime/maintenance`  
- 总部未开放：`/runtime/headquarters`  

## 结论

Phase 05.1 收尾项已落地，门禁通过并已部署本机 beta-ui；截图存证于本目录。后端 placement not_found 仍待环境/契约侧确认，前端不再误报成功或空白。
