# Phase 03.1 — 成员与权限 UI 精修验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082 （beta-ui `D:\auriga-beta-state\beta-ui\static\admin`）  
范围：OrgModuleShell 五页（成员 / 邀请 / 分组 / 角色与授权 / 配额）；**未进入资源治理**。

## 门禁

| 检查 | 结果 |
|------|------|
| lint（eslint + prettier） | 通过 |
| typecheck（vue-tsc） | 通过 |
| vitest | **45 files / 717 tests 通过** |
| vite build | 通过 |
| 部署到 beta-ui static/admin | 已复制，`index.html` 2026-11-28 17:08 |

## 本轮完成项

1. **公共 Tabs**：`overflow-x: auto` + `overflow-y: hidden`；下划线改 `::after`，消除纵向滚动条与错位。
2. **AdminStatus**：`resources.css` 对带 `__dot` 的状态跳过 `::before`，去掉重复圆点。
3. **列宽**：成员/邀请/分组/角色表统一 `min-width` / 固定窄列 / `org-col-nowrap`。
4. **AdminPagination 重建**：图标上一页/下一页 + `aria-label`；每页 10/20/50/100，默认 **20**；OpenAPI Limit 上限 200；`hideWhenIdle` 仅在无翻页且可选时隐藏。
5. **成员 / 邀请**：列表与 Drawer 精修（实体头像、状态、可复制 ID、邀请对象列等）。
6. **分组**：详情 Drawer = 基本信息 + 分组成员；加成员改为独立 `AdminFormDialog`，确认按钮文案「确认加入」。
7. **配额矩阵**：表头与层配置展示精修。
8. **实体图标**：成员首字母 / 分组 / 邀请 / 角色 glyph（`AdminEntityCell`）。

## 分页协议审计

| 列表 | 协议 | UI 默认 limit | 说明 |
|------|------|---------------|------|
| 成员 | cursor | 20 | `orgApi.listMembers` + `AdminPagination` |
| 邀请 | cursor | 20 | `orgAdminApi.invitations` |
| 分组成员 | cursor | 20 | `orgAdminApi.groupMembers` |
| 加成员候选 | cursor | 20 | 独立对话框内分页 |
| 角色绑定 | cursor | 20 | `role-bindings?roleId=&limit=` |
| 授权候选（角色） | cursor | 20 | 成员/分组候选 |
| 分组列表 | **全量本地分页** | 20 | Groups API 无 cursor |
| 角色列表 | **全量本地分页** | — | 短目录，无底部分页条（数据少时） |
| 配额主体候选 | cursor | **50** | 仍用既有候选 limit=50，未改为 20（见缺口） |

不发明总条数；摘要文案为「本页 N 条」+「第 P 页」（由 cursor 历史推导）。

## 已知缺口 / 风险

1. **配额候选 limit 仍为 50**：`QuotasView` 候选列表未切到与其它页一致的默认 20；功能正确，观感不一致。
2. **`hideWhenIdle` + 页大小**：分组列表在条目 ≤ pageSize 时仍可能因「可改每页」显示分页条；无 cursor 时翻页按钮正确禁用。
3. **测试注意**：`disabled=""` 属性在 VTU 里要用 `element.disabled`，不能用 `!attributes('disabled')`（空字符串为 falsy）。
4. **Teleports**：`management.test.ts` 不再 stub `Teleport`，否则 `AdminPagination` 内 `ElSelect` 会递归更新。
5. **未做**：资源治理任何改动；无 API / 业务语义变更。

## 浏览器验收截图

目录：`web/admin/.evidence/phase-03.1/`

| 文件 | 内容 |
|------|------|
| `phase-03.1-members.png` | 成员列表、实体头像、单圆点状态、分页默认 20 |
| `phase-03.1-invitations.png` | 邀请对象列、状态筛选、分页 |
| `phase-03.1-groups.png` | 分组列表与实体图标 |
| `phase-03.1-group-drawer.png` | 分组 Drawer：基本信息 / 分组成员双 Tab |
| `phase-03.1-group-members-tab.png` | 分组成员 Tab +「加入成员」 |
| `phase-03.1-roles.png` | 角色列表与角色 glyph |
| `phase-03.1-quotas.png` | 配额矩阵表头与默认层 |

实测入口：http://127.0.0.1:18082/members（及 invitations / groups / roles / quotas）。

## 结论

Phase 03.1 精修已落地、测试与构建通过，并已部署到本机 beta-ui；浏览器五页与分组 Drawer 已截图存证。  
**到此停止，不进入资源治理。**
