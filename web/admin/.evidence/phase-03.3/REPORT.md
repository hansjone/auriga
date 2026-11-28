# Phase 03.3 — 成员与权限最终收尾验收报告

日期：2026-11-28  
入口：http://127.0.0.1:18082 （beta-ui `D:\auriga-beta-state\beta-ui\static\admin`）  
范围：仅修复 03.2 截图中的剩余缺陷；**未进入资源治理 / Phase 04**；未改后端契约、权限规则与配额语义。

## 门禁

| 检查 | 结果 |
|------|------|
| lint（eslint max-warnings 0，改动文件） | 通过 |
| typecheck（vue-tsc） | 通过 |
| vitest | **46 files / 720 tests 通过**（含 `permissionCatalog` 单元测试） |
| vite build | 通过 |
| 部署到 beta-ui static/admin | 已复制，`index.html` **2026-11-28 18:55:07**（`index-DNS8j2OV.js`） |

## 本轮修改说明

1. **创建/编辑角色两步按钮**  
   - 页脚改为显式 `v-if`（不再依赖 `v-else`），`native-type="button"`。  
   - 第一步：取消、下一步（唯一 Primary）。  
   - 第二步：取消、上一步、创建角色 / 保存修改（唯一 Primary）。  
   - `AdminFormDialog` / `AdminDialog` 将 footer 接到 ElDialog 原生 footer，固定头/底，主体单一滚动。  
   - 关闭时若有未保存修改，弹出丢弃确认（不走写权限授权）。

2. **权限域国际化**  
   - 统一 `PERMISSION_DOMAIN_LABELS`（ai/audit/auriga/collab/iam/ops/org/resource/workspace + 中英文）。  
   - `permissionDomain` 优先用权限 key 前缀，避免 API `service` 本地化文案破坏分类。  
   - 未知域仍完整展示。

3. **权限展示**  
   - 描述优先、标识次要；无描述回退标识。  
   - 敏感：警告色 + ⚠ +「敏感」。  
   - 选择器默认展开首组及已选组；搜索时强制展开匹配组。  
   - 权限目录保留左右布局，表内改为描述主列。

4. **表格收尾**  
   - 角色列表：名称/类型/绑定数用 `min-width` 弹性分配，操作列固定。  
   - 邀请「撤销邀请」加宽 + nowrap，避免换行。  
   - 分组来源标签去掉伪元素圆点/裁切痕迹。  
   - 授权主体/授权人：批量读成员/分组名称（无逐行请求），否则缩略 ID + 复制。  
   - 刷新按钮统一 `AdminRefreshIcon` + 文案。

5. **配额矩阵**  
   - 常驻行并入同一外框；去掉双表拼接边；配置方式 Select 限宽；保存区右对齐。

## 已知业务限制（未在本轮解决）

1. 配额主体候选 limit 仍为 50（与其它页默认 20 不一致）。  
2. 服务账号绑定仍无权威候选，仅可查看已有绑定。  
3. 授权人/主体名称依赖成员/分组列表批量结果；超出当前可读集合时仍显示缩略 ID。  
4. 未改后端 API、认证、权限语义、配额计算。

## 结论

Phase 03.3 收尾缺陷已修复，门禁通过并已部署到本机 beta-ui。  
**正式结束 Phase 03**：不再对成员与权限模块做额外重构，也不提前实施 Phase 04。
