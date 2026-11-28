# Phase 04.4 — 资源分发管理验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082  
实测路径：`/resources/plugins/distribution`、`/resources/skills/distribution`  
静态目录：`D:\auriga-beta-state\beta-ui\static\admin`（`index-CpkZOm7n.js` / `index-87z9SPUY.css`）

范围：仅资源治理「分发」阶段前端；插件与技能共用组件；工具继续预留。  
**未改**审核/发布/签名、分发优先级、版本限制、权限策略与后端契约。

## 门禁

| 检查 | 结果 |
|------|------|
| eslint（改动文件，max-warnings 0） | 通过 |
| vue-tsc | 通过 |
| vitest | **47 files / 723 tests** 通过 |
| vite build | 通过 |
| beta-ui 部署 | 已复制到 `static/admin` |

## 改动摘要

| 文件 | 作用 |
|------|------|
| `ResourceDistributionView.vue` | 分发轻量子视图：规则 / 实例记录分离；切换 kind 重置到规则 |
| `ResourceAssignments.vue` | 规则列表（ElTable + 分页）、创建 Dialog、详情 Drawer、目标选择器、治理方式卡片 |
| `ResourceDistributionRecords.vue` | 实例分发记录列表、登记精确版本 Dialog、详情 Drawer |
| `ResourceCatalogView.vue` | 功能切换工具栏置顶；分发阶段只挂 DistributionView，不再上下堆叠 |
| `orgApi.ts` | 封装 `members` 列表，供成员范围真实候选 |
| `resourceCatalogMessages.ts` | 空状态 / 本页筛选说明 / 登记语义文案 |

## 信息架构

1. 页面标题 → 插件/技能/工具 Tabs → 目录/审核/已发布/分发  
2. 进入分发后：子视图 **范围分发规则** | **实例分发**（互斥，不堆叠）  
3. 已修复原先 Assignments 在 phase toolbar 之前导致切换控件居中的问题

## 真实候选与分页

| 用途 | 数据来源 | 说明 |
|------|----------|------|
| 资源 / 版本 | `ResourcePicker` → `packages` + `versions`（publishedOnly） | 失败时高级 ID 输入 |
| 目标·组 | `orgAdminApi.groups()` | 名称优先 |
| 目标·成员 | `orgAdminApi.members()` | 需 `org.members.read`；失败则高级 ID |
| 目标·实例 | `adminApi.instances()` | 名称优先；失败则高级 ID |
| 目标·租户 | 当前 membership `tenant.id` | 只读 + 可复制 |
| 规则列表 | `GET .../admin/assignments` cursor | 前端按 kind 过滤；默认每页 20 |
| 实例记录 | `GET .../admin/distributions?kind=` cursor | 默认每页 20 |
| 列表名称富化 | `get(package)` / `group` / `member` / `instance` | 失败则缩略 ID + 复制 |

筛选：目标范围 / 治理方式**仅作用于本页**，工具栏有明确说明；不冒充全量搜索。

## API 能力缺口

1. **assignments 无服务端 q / scope / mode 查询** — 本页筛选 + 文案披露；记后续。  
2. **无 assignment GET by id** — 详情用列表行数据 + Drawer；无独立详情接口。  
3. **无 assignment 修改/停用以外能力** — 仅保留现有 `removeAssignment`（停用）+ 确认。  
4. **distributions 登记 ≠ 安装成功** — 文案与登记 Dialog 脚注保留服务端权威状态。

## 未修改业务边界

- 默认值 / 字段约束 / 服务端校验不变（required / default / optional；published 才可装）  
- 不新增后端接口  
- 不改审核人数、风险、签名发布、权限键  
- 工具类型仍预留

## 截图

| 文件 | 内容 |
|------|------|
| `phase-04.4-rules-empty.png` | 分发规则空状态（工具栏置顶 + 子视图） |
| `phase-04.4-rules-with-data.png` | 技能规则有数据（demo-network-skill） |
| `phase-04.4-create-rule.png` | 创建分发规则弹窗（租户范围） |
| `phase-04.4-create-scope-group.png` | 目标范围 = 组 + 选择器 |
| `phase-04.4-create-scope-member.png` | 目标范围 = 成员 + 选择器 |
| `phase-04.4-create-scope-instance.png` | 目标范围 = 实例 + 选择器 |
| `phase-04.4-records-empty.png` | 实例分发记录空状态 |
| `phase-04.4-register-dialog.png` | 登记精确版本弹窗 |
| `phase-04.4-skills-distribution.png` | 技能分发页面 |

## 停止

Phase 04.4 实现与门禁完成，已部署本机 beta-ui。  
**等待视觉验收**；未开 PR、未合并。
