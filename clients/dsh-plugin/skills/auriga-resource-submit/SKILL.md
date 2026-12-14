---
name: auriga-resource-submit
description: 用户说“发布到 Auriga”“帮我把这个技能送审”“把这版 DSH 插件提交到 Auriga”“帮我升级这个插件/技能”“查一下我提交的审核进度”“撤回刚才提交的审核”“删掉我的草稿版本/未发布包”时使用。支持首次发布、版本升级、查看版本与驳回原因、撤回待审核投稿以及删除本人未发布的草稿版本或空包。Use when the user asks to publish, submit, upgrade, check review status, cancel a pending submission, or delete their own unpublished draft/rejected versions or packages on Auriga.
---

# 桌面 DSH 资源发布与升级

用户说「把这个技能发布到 Auriga」「帮我把 plugins/example 提交送审」「帮我升级这个插件到新版本」时，按以下流程执行。提交成功后平台状态为「待审核」。审核通过并正式发布时，平台自动签发一份覆盖清单和制品摘要的发行签名。

> **身份说明**：提交人姓名与部门由 Auriga 平台根据当前登录认证信息自动记录，Agent **不需要也不允许**填写作者（`author`）字段。

## 名称、别名与简介（必读）

- **`name`（技术名）**：小写字母、数字和短横线的目录 ID（`^[a-z0-9]+(-[a-z0-9]+)*$`）。不要填 npm `@scope/`。首次发布可留空 `metadata.name`，由 `package.json` / `SKILL.md` 自动派生；**升级时 `name` 必须与已有包完全一致，不能改。**
- **“改名”只改别名**：用户说改名、换中文名、换英文展示名时，只改下面的中英别名；**不要改 `name`**。若必须换技术名，只能新建另一个包再发布，旧包另行下架，不算原地改名。
- **别名（`displayName`）必填中英两套**：`metadata.displayName.en` 与 `metadata.displayName.zh-CN` 都必须是非空可读名称（给人看的，可含空格与汉字）。市场按系统语言优先显示对应别名。
- **简介（`description`）必填中英两套**：`metadata.description.en` 与 `metadata.description.zh-CN` 都必须非空（各 1–1024 字符），写清用途与适用场景，不要模板占位。市场按系统语言显示对应简介。
- **标签（`localizedTags`）与使用说明（`usage`）从资源根目录的 `auriga-resource.json` 读取**。插件和技能首次上传与版本更新都需要 `en` 和 `zh-CN`。每种语言含 1–5 个不重复的标签，每个最多 32 字符。使用说明写清使用入口、操作步骤或调用示例，每种语言最多 4096 字符。
- **正文语言不要求双语**：`SKILL.md` 正文或插件源码用中文或英文均可，对模型执行无额外语言要求。技能 frontmatter 里仍须有单行 `description`，且与 `metadata.description.en` 一致（宿主校验用）；插件 `package.json` 的 `description` 建议与 `metadata.description.en` 一致。

## 一、标准流程（首次发布 / 版本升级）

1. **先查已有资源（尤其是升级场景）**：
   - 调用 `auriga_resource_list`（可按 `kind` 过滤），查看当前用户已拥有的资源、最新版本号与状态，获取目标 `packageId`。
   - 如果是**升级已有资源**：
     - 确认新版本号严格不同于且高于现有版本（插件修改 `package.json` 的 `version`，技能更新 `metadata.version`）；
     - **保持原 `name` 与插件 `packageName` 不变**；若只改展示文案，更新中英别名/简介并在 `changeNotes` 说明；
     - 整理本次升级的**变更说明（`changeNotes`）**，说明新增功能、修复内容、别名/简介或权限变化，方便审核员审查。
2. **准备同一份资源清单并核对必填信息**：
   - 填写完整的 `metadata.displayName.en` / `metadata.displayName.zh-CN` 与 `metadata.description.en` / `metadata.description.zh-CN`（见上一节），缺任一语言不得送审。
   - 技能同步 `SKILL.md` frontmatter 的 `description` 为英文简介；插件同步 `package.json` 的 `description` 为英文简介。
   - 读取资源的 `README`、`SKILL.md`、`package.json` 或现有用法说明，由 Agent 整理中英文标签和使用说明，并直接写入资源根目录的 `auriga-resource.json`。已有清单时原地更新，保留其他有效字段。升级时按当前版本的实际用法核对两种语言。
   - 用户已经提供资料或能从资源中确认用法时，直接准备清单，无需请用户在管理台重填。只有必要用法确实无法从已有资料确认时，才确认缺失的事实。
   - 预检会从这份清单读取双语内容，并将它们与实际制品摘要一起放入送审的 `auriga-resource.json`。归档只包含运行制品。
   - 如实声明实际所需权限 `permissions`（`tools`、`outboundHosts`、`dataAccess`），插件如 `package.json` 已有 `license` 可省略 `metadata.license`。
   - 插件填写 `metadata.os`。仅 Windows 写 `windows`，仅 Linux 写 `linux`，同一份制品可在两边运行时用 `any`（默认）。以插件实际能力为准，无需跟随当前执行预检的系统。npm `package.json` 的 Windows 值仍写 `win32`。技能省略此参数。
   - Windows 和 Linux 需要不同归档时，分别用不同的目录技术名创建资源包，例如 `example-windows` 与 `example-linux`。各包独立升级。
   - **不要把 npm 带 `@scope/` 的包名填进 `metadata.name`**；留空 `metadata.name` 即可自动派生合法的目录名（小写字母、数字和短横线）。
3. **预检（`auriga_resource_prepare`）**：
   - 调用 `auriga_resource_prepare`，工具会在本地打包 `.tar.gz` 归档并计算 `digest`（`sha256:...`），同时自动检测是 `create`（首次发布）还是 `upgrade`（命中当前用户同名资源，返回 `existingPackage`）。
   - 若返回的 `warnings` 提示版本号冲突，请先递增版本号再重新预检。
   - 若目录中存在不支持的文件类型或目录，预检会直接报错并指明路径，不会静默丢弃文件。
   - 若用户只要求预检，或资料尚待确认，向用户展示预检摘要（技术名、中英别名、版本、模式、中英简介、权限、变更说明、文件数、归档大小、`digest`、预估风险等级，插件再列出返回的 `os`）后再决定是否送审。目录文件有改动时须重新预检。
4. **提交送审（`auriga_resource_submit`）**：
   - 用户明确要求提交/升级且资料齐全时，用同一会话的句柄调用 `auriga_resource_submit`，填写清晰的 `reason`（送审理由）与 `changeNotes`（变更说明，升级强烈建议提供）。
   - 升级已有资源时，可显式传入 `packageId`（预检命中同名已有资源时也会自动关联该 `packageId`）。
   - 平台校验归档通过后返回 `state: "pending_review"` 与平台确认的 `digest`（与预检 `digest` 一致）。告知用户已进入审核队列，并提供 `packageId`、`versionId` 与 `digest` 供跟踪。

## 二、追踪审核、撤回投稿与删除草稿（本人权限内）

1. **查看版本明细与审核状态（`auriga_resource_versions`）**：
   - 先用 `auriga_resource_list` 找到 `packageId`，再调用 `auriga_resource_versions({ packageId })` 查看该包所有版本的 `versionId`、版本号、`state`（`draft` / `pending_review` / `approved` / `rejected` / `published` / `deprecated` / `withdrawn`）、`reviewId` 及变更说明。
   - 若版本状态为 `rejected`，向用户说明该版本已被审核驳回；修正代码或清单后递增版本号重新预检送审，或先删除被拒版本再重提。
2. **撤回待审核投稿（`auriga_resource_manage`，`action: "cancel_submission"`）**：
   - 仅当版本处于 `pending_review` 且属于当前用户时可撤回。
   - 调用 `auriga_resource_manage({ action: "cancel_submission", packageId, versionId, reason })`，撤回后版本退回 `draft` 状态并取消待审单。
3. **删除本人草稿/被拒版本（`auriga_resource_manage`，`action: "delete_version"`，高危不可逆）**：
   - 仅限本人拥有、状态为 `draft` 或 `rejected`、从未发布且无引用的版本。若版本仍在 `pending_review`，需先撤回为 `draft` 再删除。
   - **强制两段式用户授权**：严禁在同一轮对话中直接删除！必须先向用户明确列出目标包名、版本号、`versionId` 和当前状态，说明删除不可逆，**暂停并结束当前轮次，等用户在下一轮明确回复授权后**，才能调用 `auriga_resource_manage({ action: "delete_version", packageId, versionId })`。
4. **删除本人未发布过的包（`auriga_resource_manage`，`action: "delete_package"`，高危不可逆）**：
   - 仅限本人拥有、从未正式发布（无历史发布记录）、未归档、所有版本均为 `draft`/`rejected` 且无任何引用（安装/分配/收藏等）的包。
   - **强制两段式用户授权**：严禁未经用户逐项确认直接删除！必须先向用户明确列出包名、`packageId` 以及将一并删除的所有草稿/被拒版本，说明删除不可逆，**暂停并结束当前轮次，等用户在下一轮明确回复授权后**，才能调用 `auriga_resource_manage({ action: "delete_package", packageId })`。
5. **权限边界说明**：
   - 普通成员只能管理自己的未发布资源，**不能**自行审批、正式发布、下架、弃用、归档或永久删除已发布的插件/技能；平台强制禁止作者自审自发。
   - 若当前用户具备管理员权限，需要进行审批、发布、下架、归档、历史清理或整包永久删除，请改用 `auriga-resource-admin` 技能流程。

## 双语发布字段

插件和 Skill 的首次上传及版本更新均使用资源根目录的 `auriga-resource.json`。以下字段写在同一个 JSON 对象中。

### 市场标签词库

只根据资源实际提供的功能，从下表直接复制中英词对。通常选 2–3 个，单一功能选 1 个即可，每种语言最多 5 个。两种语言逐项对应、顺序一致。无需查询市场或向用户索取标签。

- 先选用户会搜索的具体功能。制作 PPT 用“演示文稿”，不要再重复写 PPT、PPTX 或 PowerPoint。换肤用“主题”，联网搜索用“联网”和“搜索”。
- 同义词只保留一个。勿填作者、部门、版本、运行平台、资源类型或“必装”等宣传词。升级时保留仍准确的词对，删除已失效的词。
- 确实没有适用词时，补一个简短的中文功能名与小写英文标识，多词用短横线连接，每项不超过 32 字符。只写入原有的 `localizedTags`，无需额外文件或调用。

| 中文       | English               |
| ---------- | --------------------- |
| 演示文稿   | `presentation`        |
| 电子表格   | `spreadsheet`         |
| 主题       | `theme`               |
| 搜索       | `search`              |
| 图示       | `diagram`             |
| 排障       | `troubleshooting`     |
| 架构       | `architecture`        |
| 自动化     | `automation`          |
| 上下文     | `context`             |
| 验收       | `verification`        |
| 壁纸       | `wallpaper`           |
| 绘图       | `drawing`             |
| 画布       | `canvas`              |
| 视频       | `video`               |
| 重试       | `retry`               |
| 电脑操控   | `computer-use`        |
| 自动继续   | `auto-continue`       |
| 代码审查   | `code-review`         |
| 测试       | `testing`             |
| 构建       | `build`               |
| 调试       | `debugging`           |
| 部署       | `deployment`          |
| 监控       | `monitoring`          |
| 日志分析   | `log-analysis`        |
| 网络诊断   | `network-diagnostics` |
| 权限管理   | `permissions`         |
| 合规检查   | `compliance`          |
| 数据查询   | `query`               |
| 数据清洗   | `data-cleaning`       |
| 报表       | `reporting`           |
| 图表       | `chart`               |
| 文档转换   | `document-conversion` |
| 文字识别   | `ocr`                 |
| 写作       | `writing`             |
| 翻译       | `translation`         |
| 摘要       | `summary`             |
| 笔记       | `notes`               |
| 知识库     | `knowledge-base`      |
| 记忆       | `memory`              |
| 联网       | `web`                 |
| 资料调研   | `research`            |
| 消息       | `messaging`           |
| 邮件       | `email`               |
| 会议纪要   | `meeting-notes`       |
| 任务管理   | `task-management`     |
| 定时任务   | `scheduling`          |
| 批处理     | `batch`               |
| 工作流     | `workflow`            |
| 提示词     | `prompts`             |
| 模型管理   | `models`              |
| 智能体编排 | `agent-orchestration` |
| 图片处理   | `image-processing`    |
| PDF        | `pdf`                 |

例如，分析日志并定位故障的资源可以这样写：

```json
{
  "localizedTags": {
    "en": ["log-analysis", "troubleshooting"],
    "zh-CN": ["日志分析", "排障"]
  },
  "usage": {
    "en": "Attach a log file and ask the assistant to locate the first error.",
    "zh-CN": "附上日志文件，请助手定位首个错误。"
  }
}
```

## 技能目录示例

```text
<会话工作目录>/
  skills/example/SKILL.md
  skills/example/auriga-resource.json
  skills/example/requirements.txt      # 可选：根目录依赖清单（requirements.txt / pyproject.toml / package.json / uv.lock / poetry.lock）
  skills/example/scripts/run.py        # 可选：UTF-8 脚本（.py / .sh / .ps1 / .js / .ts 等）
  skills/example/references/guide.md   # 可选：参考文档与配置
  skills/example/assets/template.json  # 可选：文本模板与数据文件
```

`SKILL.md` 需要 YAML front matter，包含 `name` 和单行 `description`（与 `metadata.description.en` 一致）。如实说明脚本、依赖和权限，风险与审核要求以平台给出的结果为准。

```json
{
  "kind": "skill",
  "directory": "skills/example",
  "metadata": {
    "version": "1.0.0",
    "license": "MIT",
    "displayName": {
      "en": "Example checklist",
      "zh-CN": "示例排查清单"
    },
    "description": {
      "en": "Standard troubleshooting steps and checklist for field ops.",
      "zh-CN": "现场排障标准步骤与检查清单。"
    },
    "changeNotes": "首次发布：提供标准排查步骤与检查清单",
    "permissions": { "tools": [], "outboundHosts": [], "dataAccess": [] }
  }
}
```

## 技能脚本用的桌面 Python（写 skill 时才需要）

Auriga Desktop 已为 DSH 会话内置只读 CPython 3.12 与办公/数据包；会话里的 `python` / `python3` 即指向该解释器，成员不必另装系统 Python。内置运行时**没有 pip**，不能往签名目录里装包；额外依赖装到个人环境。

**开箱可 `import`（勿再装同名包）**：`numpy`、`pandas`、`python-dateutil`、`six`、`tzdata`、`docx`（`python-docx`）、`pptx`（`python-pptx`）、`openpyxl`、`PIL`（`Pillow`）、`lxml`、`xlsxwriter`（`XlsxWriter`）、`typing_extensions`、`et_xmlfile`。版本由客户端锁文件固定；与内置冲突的要求会安装失败。

**写带 `scripts/*.py` 的技能时**：

1. 优先用上面的内置包；能不装就不装。
2. 需要额外包时，在**本机 DSH 会话**执行（装进个人 venv，升级客户端后一般仍保留）：
   ```text
   python -m pip --version
   python -m pip install 包名==版本
   python -m pip install --no-index --find-links <本地wheels目录> 包名==版本
   python -m pip check
   ```
3. 默认未配置索引时，按包名联网安装会快速失败；可用本地 wheel，或请管理员按 `MAINTAIN.md`「现场个人 Python 加包」配置现场索引后再装。
4. 在技能根目录用 `requirements.txt` / `pyproject.toml` 等声明依赖。
5. 个人环境坏了：托盘「设置 → 重置个人 Python 环境」（会清空已装个人包，索引设置保留）。内置运行时损坏则重装同版本客户端，不要手改 `runtime/python`。

向用户解释时说清：内置包给技能脚本直接用；`pip` 只作用于个人环境，不影响客户端签名运行时。

## 插件目录示例

```text
<会话工作目录>/
  plugins/example/package.json
  plugins/example/auriga-resource.json
  plugins/example/cordis.patch.yml
  plugins/example/src/index.js
```

```json
{
  "kind": "plugin",
  "directory": "plugins/example",
  "metadata": {
    "displayName": {
      "en": "Example ops helper",
      "zh-CN": "示例运维助手"
    },
    "description": {
      "en": "Adds export helpers for operations workflows.",
      "zh-CN": "为运维流程提供导出辅助能力。"
    },
    "os": "windows",
    "changeNotes": "v1.1.0：新增导出能力，无新增外连域名或文件权限",
    "permissions": { "tools": [], "outboundHosts": [], "dataAccess": [] }
  }
}
```

`package.json` 声明 npm 名、版本、英文简介、许可证和 `dsh.bundle.patch`。将所声明的 patch 和运行时依赖一并放在目录内，交由工具核对归档。插件目录须符合统一资源的归档要求，包括移除包脚本与原生构建声明。插件版本取自 `package.json`，提供 `metadata.version` 时两者必须一致。技能的技术名和 frontmatter 简介须与清单一致；市场中英别名/简介走 `metadata.displayName` / `metadata.description`。插件已有 `engines.dsh` 时，它须与显式 DSH 版本范围一致。

实际声明中完整填写工具名、外连主机，以及适用的 `workspace_read`、`workspace_write` 或 `user_selected_files`。保留运行所需依赖，并如实说明权限。

## 提交参数与错误处理

`auriga_resource_submit` 接受 `handle`、1 至 1024 字符的非空 `reason`，以及可选的 `packageId` 与 `changeNotes`。句柄在同一登录、设备和会话中有效 15 分钟。

- `common.validation_failed` 时，按错误中指明的具体字段检查相对目录、种类、版本、清单中的双语标签和使用说明、别名、简介、权限和归档内容，修正后重新预检。
- `common.unauthenticated` 时，请用户确认 Auriga 已登录，再重新预检。遇到 `common.forbidden` 时，检查当前是否为有效桌面主会话、当前身份是否仍是租户内部成员以及目标资源是否属于当前用户。
- `common.not_found` 时，在当前会话重新预检。遇到 `common.conflict`（例如版本已存在或送审参数变化）时，递增版本号或重新预检后再提交。
- `common.unavailable` 时，待连接恢复后使用同一组提交参数重试。遇到 `common.rate_limited` 时，等待当前预检完成或旧句柄到期。
