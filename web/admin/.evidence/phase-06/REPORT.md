# Phase 06：模型与用量 UI/UX 重构

日期：2026-11-29  
入口：http://127.0.0.1:18082  
静态目录：`D:\auriga-beta-state\beta-ui\static\admin`（`index-Ds4VG4M5.js` / `index-Ca3fxSSh.css`）

## 门禁

| 检查 | 结果 |
|------|------|
| vitest `src/views/models/` | **115** 通过（8 文件） |
| vite build + beta-ui 部署 | 通过 |

本轮仅前端 UI/UX；未改后端 API、计费、预算、限流、密钥生命周期、路由权重语义。

## 信息架构

- 统一标题「模型与用量」+ 副标题
- 一级：网关概览 / 模型管理 / API 密钥 / 用量统计
- 模型管理二级 Segmented：模型池（默认）| 供应商（禁止上下堆叠）
- 兼容：`/models/providers` → manage?panel=providers；`/models/pools/:poolId` 详情；`/models/pools` → manage?panel=pools

## 主要改动

1. **ModelsModuleShell**：统一 PageHeader + Tabs，复用 org-module
2. **网关概览**：已启用/总数分清；统计卡跳转；独立 API 接入区（Base URL 复制、协议、认证、路径）
3. **供应商**：DataTable + 实体图标；Dialog 底栏取消/保存右对齐；密钥不回显
4. **模型池**：列表含路由摘要、能力、USD 易读计价；公开 ID 进详情页（概览/路由/能力/计价）
5. **导入**：AdminStepper 三步（选上游 → 配置公开模型 → 确认导入）；保留冲突/部分成功语义
6. **API 密钥**：来源筛选；抽屉分区（基本信息 / 预算与流量 / 模型授权）；仅计量仅成员密钥；ID 缩略+复制
7. **用量**：工具栏查询；明确当前页统计口径（`pageScopeHint`）

## 验收截图

| 文件 | 内容 |
|------|------|
| `phase-06-overview.png` | 网关概览统计卡 + API 接入 |
| `phase-06-pools.png` | 模型池列表（默认二级视图） |
| `phase-06-providers.png` | 供应商列表（非堆叠） |
| `phase-06-import-wizard.png` | 导入三步向导第一步 |
| `phase-06-pool-detail.png` | 模型池详情（资源详情布局） |
| `phase-06-pool-capabilities.png` | 详情 · 模型能力分区 |
| `phase-06-keys.png` | API 密钥列表与来源筛选 |
| `phase-06-keys-drawer.png` | 签发抽屉三分区表单 |
| `phase-06-usage.png` | 用量统计工具栏与口径说明 |

## 已知限制（未伪造）

- 用量页无密钥时仅「手动输入 ID」；无后端时间范围/趋势图能力，未新增虚假汇总
- 概览不展示全局用量聚合（当前接口未提供网关级全量聚合）
- 池详情「编辑」回到列表，不在详情内打开原弹窗
- NAS 全栈未本轮部署；本机 beta-ui 已可试用

## 阶段结论

**Phase 06 主线完成并已部署本机 beta-ui。**  
请从 http://127.0.0.1:18082/models/relay 起逐页试用。
