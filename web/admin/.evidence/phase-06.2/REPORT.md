# Phase 06.2 验收报告

入口：http://127.0.0.1:18082  
静态：`D:\auriga-beta-state\beta-ui\static\admin`（`index-DWa1L47t.js` / `index-CfmQanKK.css`）  
分支：`feat/admin-phase-06-merge-516`

## 门禁

| 项 | 结果 |
|----|------|
| vitest（models 相关） | 通过（本轮复核 46+；此前全套 models 100） |
| vite build + beta-ui 部署 | 通过 |
| 浏览器实测 | 通过 |

## 根因与修复摘要

### 1. API 密钥抽屉
- **根因**：`relayManagement.css` 中 `.relay-keys form fieldset` 强制双列 Grid，导致分区并排、Radio 窄列中文逐字换行、横向溢出。
- **修复**：密钥表单改单列 flex；抽屉 body `overflow-x: hidden` + header/footer 固定、内容区纵向滚动；名称 + ElSwitch 同行；预算/RPM/并发/在途 2×2 Grid；Radio 全宽水平排列；标题「签发对外 API 密钥」。
- **实测**：`scrollWidth === clientWidth`，无横向滚动；三分区纵向叠放；Radio `writing-mode: horizontal-tb`。

### 2. 模型池列表
- 添加按钮主色；图标统一 boxes；供应商第一行，模型 ID·路由数第二行；AdminStatus 状态；行高收紧。

### 3. 模型详情
- 面包屑：`模型与用量 / 模型池 / {id}`。
- 概览：全宽路由摘要 + 能力/计价等宽双卡；Token 单位；计价展示 USD / 百万 Token（不再用微单位标签冒充美元）。

### 4. 导入向导
- 第三步只读确认（无 Input/Select）；修改需返回第二步。
- 计价按 USD / 百万 Token 输入，精确换算整数微美元。
- 目录提示仅第一步低强调展示。

### 5. 用量统计
- 选择器与查询按钮紧凑同行；引导 EmptyState；无记录保留表格骨架；页内统计口径提示保留。

### 6. 网关概览
- 布局未改。核对 Base URL=`{origin}/ai/v1`，路径 `GET /models` · `POST /chat/completions`，统计口径文案与后端一致。

## 截图

| 文件 | 说明 |
|------|------|
| `phase-062-keys-drawer.png` | 签发抽屉布局 |
| `phase-062-pools.png` | 模型池列表 |
| `phase-062-pool-detail.png` | 详情概览 |
| `phase-062-usage.png` | 用量初始态 |
| `phase-062-overview.png` | 网关概览 |

## 试用入口

- 密钥：http://127.0.0.1:18082/models/keys
- 模型池：http://127.0.0.1:18082/models/manage?panel=pools
- 详情：http://127.0.0.1:18082/models/pools/deepseek-chat
- 用量：http://127.0.0.1:18082/models/usage
- 概览：http://127.0.0.1:18082/models/relay
