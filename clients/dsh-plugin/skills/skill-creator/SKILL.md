---
name: skill-creator
description: 当用户要求为自己创建、编辑或验证 Auriga DSH 技能，或将重复工作整理为可复用的技能时使用。Use to create, revise, or validate a personal Auriga DSH skill from a reusable workflow.
---

# 创建个人技能

## 确定用途

- 用用户给出的典型任务确认触发场景、输入、期望结果和需要遵守的限制。用途已明确时直接起草，只追问会改变行为的缺口。只执行一次的任务可直接完成。
- 更新技能前阅读原有 `SKILL.md` 和相关附件，保留技能名、调用选项和本次需求之外的行为。新建时先检查同名技能，包括当前会话可见的内置和已安装技能。找到冲突时确认要更新的个人副本，或选用新名称。

## 编写技能

- 在同名目录下编写 UTF-8 `SKILL.md`。开头使用 YAML frontmatter，至少包含 `name` 和 `description`，然后写 Markdown 正文。`name` 使用小写字母、数字与单个短横线分段，最多 64 个字符，并与目录名相同。避开 `con`、`nul` 等 Windows 保留名。`description` 用一两句话说明能力和触发场景。
- 正文只保留影响执行的资料，例如判断条件、必要步骤、输入输出和相关边界。把可变做法留给 AI 判断。文件默认保持简洁，有具体用途再加入 `references/`、`assets/` 或 `scripts/`，在正文中按需引用相对路径。脚本写明依赖和输入，先用样例验证。
- 只引用当前环境确实提供的工具和权限。使用占位值或合成样例，避免写入密码、令牌和个人敏感内容。发布、上传、发消息等外部操作需要相应授权。

```markdown
---
name: action-items
description: 从用户提供的会议记录中提取行动项、负责人和截止日期。
---

# 提取会议行动项

逐项列出行动、负责人和截止日期。原文缺少的字段标为待确认。保留有依赖关系的事项顺序。
```

## 桌面 Python（写带脚本的技能时）

Auriga Desktop 已为 DSH 会话内置只读 CPython 3.12 与办公/数据包；会话里的 `python` / `python3` 即指向该解释器，不必另装系统 Python。内置运行时**没有 pip**，不能往签名目录装包；额外依赖装到个人环境。

**开箱可 `import`（勿再装同名包）**：`numpy`、`pandas`、`python-dateutil`、`six`、`tzdata`、`docx`（`python-docx`）、`pptx`（`python-pptx`）、`openpyxl`、`PIL`（`Pillow`）、`lxml`、`xlsxwriter`（`XlsxWriter`）、`typing_extensions`、`et_xmlfile`。版本由客户端锁文件固定；与内置冲突的要求会安装失败。

写 `scripts/*.py` 时：

1. 优先用上面的内置包。
2. 需要额外包时，在本机 DSH 会话执行（装进个人 venv，客户端升级后一般仍保留）：
   ```text
   python -m pip --version
   python -m pip install 包名==版本
   python -m pip install --no-index --find-links <本地wheels目录> 包名==版本
   python -m pip check
   ```
3. 默认未配置索引时，按包名联网安装会快速失败；可用本地 wheel，或请管理员按 `MAINTAIN.md`「现场个人 Python 加包」配置现场索引后再装。
4. 在技能正文或根目录依赖清单中写明依赖；用合成数据先试跑脚本。
5. 个人环境坏了：托盘「设置 → 重置个人 Python 环境」（会清空已装个人包，索引设置保留）。内置运行时损坏则重装同版本客户端，不要手改 `runtime/python`。

向用户说明：内置包给技能脚本直接用；`pip` 只作用于个人环境，不影响客户端签名运行时。

## 保存和验证

1. 按用户指定的交付位置保存。为当前用户安装个人技能时，从当前 Auriga DSH 环境确认实际 `DSH_HOME`，目标为 `<DSH_HOME>/skills/<name>/SKILL.md`。Auriga Desktop 通常使用 `%LOCALAPPDATA%\AurigaDesktop\home`。如果无法确认数据目录或没有写权限，提供可导入的 `SKILL.md` 和必要附件。
2. 新建时以不覆盖已有文件的方式写入。遇到同名或目录指向其他位置，先确认目标。更新时只修改明确选中的个人技能。创建、编辑或安装个人技能不自动送审。
3. 回读文件，检查 YAML、名称、正文和引用文件。用输入样例检查能否得到预期结果，并选一个相近但无关的请求检查触发边界。有可执行附件时用合成数据试跑。确认技能在当前会话的 `/` 菜单或技能列表可发现后，再报告已加载。若当前会话尚未更新，可在新会话重新确认。

## 在桌面主会话投稿

用户要求上传或更新市场技能时，直接用 `auriga_resource_list` 核对本人资源。升级保留技术名并递增 `metadata.version`。根据实际用途填写中英文别名、简介，保持 `SKILL.md` 的单行简介与英文简介一致，在技能根目录的 `auriga-resource.json` 补齐双语 `localizedTags` 和 `usage`。如实声明工具、外连主机和数据访问，安装授权与分发由管理台处理。

用 `auriga_resource_prepare` 预检会话工作目录内的技能。只要求预检时展示摘要并停止。仅在用户明确要求送审且资料无误时，用同一账号、设备和会话的句柄调用 `auriga_resource_submit`。成功后报告待审核及资源和版本 ID，可用 `auriga_resource_versions` 追踪进度。
