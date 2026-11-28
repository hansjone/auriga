# Phase 05 最终缺陷修复（收口）

日期：2026-11-28  
入口：http://127.0.0.1:18082  
本轮仅最终缺陷；**不再**局部视觉重构；后续公共组件优化进全局 UI 验收。

## 门禁

| 检查 | 结果 |
|------|------|
| vitest placements + nodes | **39** 通过（含正常池容量快照、ErrorState 诊断码隔离） |
| vue-tsc / eslint | 通过 |
| vite build + beta-ui 部署 | `index-DkqQmXPB.js` / `index-CILzoKpb.css` |

## 最终截图

| 文件 | 内容 |
|------|------|
| `phase-05-final-devices-toolbar.png` | 终端工具栏同行 |
| `phase-05-final-nodes-detail.png` | 节点详情分区；未知非 null |
| `phase-05-final-capacity-error.png` | 池容量 ErrorState |
| `phase-05-final-migration-wizard.png` | 返回迁移计划 + Stepper |

## 修复项

1. **工具栏**：≥900px 宽屏 `nowrap`，搜索/筛选/刷新同行；实例提示垂直居中。  
2. **节点详情**：`null`/`undefined` →「未知」；真实 `0` 保留；分区：基本信息 / 资源容量 / 节点配置 / 维护操作 / 技术信息。  
3. **排空/退役**：深色主题 plain warning/danger 透明底，低强调描边。  
4. **接入弹窗**：footed dialog 去掉外层 footer 重复分割线。  
5. **维护 ErrorState**：复用 `AdminAsyncState`（标题、说明、重试、可折叠技术详情）。  
6. **迁移向导**：返回文案「返回迁移计划」；`AdminStepper`；分页与步骤操作区分。  
7. **分页**：实例 cursor 无每页切换；终端/节点客户端分页保留每页切换，文案与资源治理一致。

## 维护接口异常真实原因（未伪造）

| 项 | 实测 |
|----|------|
| 前端路径 | `/api/workspace/v1/admin/placement-capacity` 等（与 OpenAPI / `placementAdminApi` 一致） |
| beta 响应 | **HTTP 404** `common.not_found`（带 cookie） |
| 当前源码契约 | `SharedDshController#capacity` 故意抛 **UNAVAILABLE → 503**；路由在 edge 允许列表中 |
| 结论 | **不是** 前端写错路径，**不是** 403 权限，**不是** 空数据。本机 beta 的 workspace 进程/路由表**落后于**当前源码（未挂载这些 admin placement 端点），故网关/服务返回 404。 |
| 前端处理 | ErrorState 业务标题 + 说明；错误码仅在技术详情；单元测试覆盖**正常快照**与失败诊断，不造假数据。 |

## 阶段结论

**Phase 05（含 05.1 与最终缺陷修复）结束。**  
运行环境模块 UI/UX 收口完成；不再继续本模块局部视觉重构。
