# Phase 03.2 — 成员与权限最终精修验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082 （beta-ui `D:\auriga-beta-state\beta-ui\static\admin`）  
范围：OrgModuleShell 五页精修（成员 / 邀请 / 分组 / 角色与授权 / 配额）；**未进入资源治理**；未改后端契约与权限语义。

## 门禁

| 检查 | 结果 |
|------|------|
| lint（eslint max-warnings 0） | 通过 |
| typecheck（vue-tsc） | 通过 |
| vitest | **45 files / 717 tests 通过**（列宽修复后 org 相关 4 files / 144 再确认通过） |
| vite build | 通过 |
| 部署到 beta-ui static/admin | 已复制，列宽修复后 `index.html` **2026-11-28 17:45:44**（`index-DaQ2fQzR.js`） |

## 本轮完成项

1. **公共布局**：去掉页内重复子标题；工具栏与筛选同行；表格/表单间距统一。
2. **列宽比例**：`ElTableColumn` 去掉无效百分比 `width="N%"`（Element Plus 会当成约 N px）；主列用 `min-width`，状态/操作列用固定 px；去掉强制 `table-layout: fixed`。
3. **AdminStatus 仅真状态**：成员类型 / 角色类型 / 来源等用 `org-attr` / `org-attr-tag`；状态列继续用 `AdminStatus`。
4. **实体图标**：分组用人群图标（非 Plus）；角色用圆角盾牌。
5. **邀请**：ID 用 `AdminCopyableId compact`（`前8…后4`）；表单间距对齐公共弹窗。
6. **角色 Drawer 三 Tab**：基本信息 / 权限配置 / 授权绑定；授予改为折叠面板（授权绑定 → 确认授予）。
7. **PermissionSelector + PermissionGroupedList**：创建/编辑两步（基本信息 → 权限配置）；敏感标记共用 `permissionCatalog`。
8. **权限目录**：左右布局（分类导航 + 明细表）；搜索文案为「搜索权限标识或描述」。
9. **配额矩阵**：`ElSelect teleported` + 表格 overflow 放行，避免下拉裁切。

## 分页协议（相对 03.1 无协议变更）

| 列表 | 协议 | UI 默认 limit |
|------|------|---------------|
| 成员 / 邀请 / 分组成员 / 加成员候选 / 角色绑定 / 授权候选 | cursor | 20 |
| 分组列表 | 全量本地分页 | 20 |
| 角色列表 | 全量本地分页 | —（短目录） |
| 配额主体候选 | cursor | **50**（仍未改为 20） |

不发明总条数；摘要为「本页 N 条」+「第 P 页」。

## 已知缺口 / 风险

1. **配额候选 limit 仍为 50**：与其它页默认 20 不一致，功能正确。
2. **百分比 width 教训**：Element Plus 列宽不要写 `%` 字符串；只认数字像素或 `min-width` 弹性分配。
3. **未做**：资源治理；API / 权限语义；后端契约。

## 浏览器验收截图

目录：`web/admin/.evidence/phase-03.2/`

| 文件 | 内容 |
|------|------|
| `phase-03.2-members.png` | 成员列表、列宽、AdminStatus、工具栏同行 |
| `phase-03.2-invitations.png` | 邀请 compact ID、状态点 |
| `phase-03.2-groups.png` | 分组列表与实体图标 |
| `phase-03.2-roles.png` | 角色列表与圆角盾牌 |
| `phase-03.2-role-drawer.png` | 角色 Drawer：基本信息 Tab |
| `phase-03.2-role-permissions.png` | 权限配置（分组 + 敏感标记） |
| `phase-03.2-role-bindings.png` | 授权绑定 +「授予角色」 |
| `phase-03.2-permission-catalog.png` | 权限目录左右布局 |
| `phase-03.2-role-create.png` | 创建角色两步：基本信息 |
| `phase-03.2-quotas.png` | 配额矩阵与 teleported 下拉 |

实测入口：http://127.0.0.1:18082/members（及 invitations / groups / roles / quotas）。

## 结论

Phase 03.2 最终精修已落地，门禁通过，并已部署到本机 beta-ui；浏览器验收截图已存证。  
**到此停止 Phase 03，不进入资源治理。**
