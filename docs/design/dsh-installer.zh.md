# Auriga Desktop 安装包设计（基于 DSH，内置 Auriga 插件、统一依赖环境）

状态：设计 + Windows 首版原型（任务 DSH-PKG）。路线图依据：`docs/plan/roadmap.zh.md` M4（D1 Windows 安装包、D2 Linux 安装包、P3 插件连接模式）。

目标：成员装一个包就得到“DSH + Auriga 插件（已启用、可填平台地址登录）+ 它需要的运行环境（Node 等）”；以后这个安装底座同时是工具市场“本地工具”和插件市场的本地落点。**上游 DSH 升级时，我们的包必须能跟着升级**（见第 5 节，用户硬性要求）。

## 本地插件边界修订（2026-11-30）

Auriga Desktop 的发行包更新与第三方插件生命周期分开。客户端可以维护自身发行包和首次基础初始化，但已有 profile、用户安装依赖与插件目录不是云端治理的执行目标；升级、回滚、身份变化和历史隔离恢复不得清理或重建第三方插件。缺少插件不构成自动恢复条件。

当前 installation-scope 发行通过安装目录的 runtime overlay 加载对应核心版本，升级不需要重建用户插件树。历史 mixed-scope 发行的核心位于 profile；为避免覆盖第三方依赖，本次不再在已有 profile 上复制整份依赖闭包，因此不承诺降回该历史发行后 profile 核心自动更新。这类历史兼容情形需要单独验证，不能恢复旧的整树修复逻辑。

市场仅在用户明确点击安装时调用 DSH 原生安装 API，其余仅只读查询和同步状态；更新、启停、卸载与配置交给 DSH。旧 Guardian 的插件清理、`plugin remove` 和受管插件快照恢复方案被本决定替代。云端下载权限丢失不等于本地插件卸载授权。详见[插件集成边界](../dev/plugin-management.md)。下文历史调研记录不应被用来重新引入本地插件管理。

## 1 调研结论（含证据）

调研只读：上游源码 `D:\project\chatgpt\DeepSeekHarness`（与本机 0.2.0-rc.2 同版本）、本机已装桌面版目录（未改动）、npm 注册表（只读查询）。

### 1.1 上游发布形态

| 形态 | 证据 | 要点 |
| --- | --- | --- |
| npm 包 `@deepseek-ai/dsh` | `npm view @deepseek-ai/dsh versions dist-tags license`：许可 MIT；`latest=0.2.2-rc.1`、`alpha=0.2.2-alpha.3`；已有 `0.2.1-rc.3/4/5` | 纯 Node 包，bin 为 `lib/bin.js`（`package.json` 的 `bin.dsh`）；依赖 `@deepseek-ai/dsh-*` 约 40 个同版本精确钉死的子包。需 Node `^22.19.0 \|\| >=24` |
| 桌面版（Electron + electron-builder NSIS） | `%LOCALAPPDATA%\Programs\DeepSeek Harness`：`DeepSeek Harness.exe`、`resources\app.asar`、`resources\runtime`；`apps\desktop\scripts\electron-builder-config.mjs`：`oneClick:false`、`perMachine:false`、`allowToChangeInstallationDirectory:false` | 每用户安装，不需管理员；卸载程序只删应用与 `%APPDATA%` 下数据，**不动 `~/.dsh`**（`apps/desktop/README.md` 卸载一节） |
| 桌面版自带运行时 | `resources\runtime\versions.json`：`node 24.21.0`、`pnpm 11.28.5`；`resources\runtime\primary-runtime`；`runtime\cli\bin\dsh(.cmd)` | 桌面版自带 Node 和 pnpm，插件管理用自带 pnpm，用户机器无需装 Node |
| 桌面版自动更新 | `resources\app-update.yml`：`provider: generic`、`url: https://download.deepseek.com/dsh-desk/feeds/win-x64/`、`channel: nightly`、`publisherName: CN=Hangzhou DeepSeek ...`（验证更新包签名） | 固定 nightly 通道，只升不降；README 另述“强制更新（mandatory update）”策略：平台可要求客户端必须更新，无法由插件/安装器关闭 |

npm 版实测体量：隔离目录 `npm install @deepseek-ai/dsh@0.2.1-rc.3`，`node_modules` 约 **834 MB**、锁文件 687 个包（78 个可选平台包）；其中 `@deepseek-ai/libreoffice-kit-win32-x64` 约 188 MB（办公文档功能）。证据：`agent-cache\dsh-pkg\probe\`（安装 `package-lock.json` 408 KB 已作为 `clients/installer/locks/` 提交）。

### 1.2 许可证与再分发

- `LICENSE`（上游仓库与 npm 元数据）均为 MIT：允许再分发、预置插件，须保留版权与许可文本。我们的包保留 `@deepseek-ai/dsh` 包内的 LICENSE，且不 fork、不改源码。
- `BRAND_GUIDELINES.md`：“DeepSeek Harness”是注册商标，**不要在项目名里直接使用全称**，推荐用缩写 **DSH** 命名；不得暗示官方背书。结论：产品名 **Auriga Desktop**（用户已定），不用 “DeepSeek Harness”；安装包不带上游品牌素材（图标、桌面版安装器），包内 `licensesNOTICE.txt` 注明基于开源 DSH、非 DeepSeek 官方产品，并保留上游 MIT 许可文本（`LICENSE.dsh.txt`）。
- 桌面版安装程序是上游签名二进制，再分发它在 MIT 范围内可行，但我们没有得到它的离线下载渠道（见 2.A），原型不采用。

### 1.3 插件预装机制（不改上游即可首启启用）

- profile 是目录 `$DSH_HOME/profiles/<名>/`：`package.json` 里 `dsh.profile.bundles` 列出启用的包（例：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`auriga-dsh`），`node_modules` 放插件，`cordis.patch.yml` 是用户补丁层（顺序：bundle 内置 patch → profile patch → `$DSH_HOME/cordis.patch.yml` → `--patch`）。证据：`apps/cli/README.md`；本机既有隔离 profile `agent-cache\auriga-client-rc3-qa\profiles\auriga-client-qa\{package.json,cordis.patch.yml,node_modules}`；桌面版 profile 同构（`~/.dsh/profiles/desktop`，只读查看）。
- 插件 `auriga-dsh` 自带 `dsh.bundle.patch=cordis.patch.yml`（`insert: id: auriga-dsh`），因此只要它在 profile 的 bundles 与 `node_modules` 里，首启即启用。DSH 只认 profile 依赖闭包，单个目录 symlink 不够（`docs/dev/m2.md` 真实 DSH 一节）；因此原型**复制**插件及其生产依赖进 profile `node_modules`（无需 pnpm、无需联网）。
- 平台地址：插件“connect”模式读 `config.connect.platformOrigin`（`clients/dsh-plugin/src/settings/host.js`），用户也可在 DSH 设置页 Auriga 项里改并保存（保存值优先）。安装器把 `- id: auriga-dsh / disabled:false / config:{connect:{platformOrigin}}` 写进 profile 的 `cordis.patch.yml`（形状同 `docs/dev/network-installation.md`），**只在文件不存在时写**，升级不覆盖用户改动。
- 上游命令：`dsh --profile <名> [--dump-config|--port|--no-open]`；`dsh plugin --profile <名> add <tgz>` 转调 pnpm（插件管理页同样需要 pnpm，见未完成项）。

### 1.4 依赖环境现状

- 运行 DSH 本体只需 Node（`engines`：22.19+/24+）；桌面版用 Electron 内置 Node 24.21 并带 pnpm 11.28.5。
- 用户2026-11-17决定：Windows x64客户端随包内置CPython 3.12.14及上游primary-runtime同版13个office/data包，成员不必预装Python，离线可用。来源为python-build-standalone release `20260901` install_only，归档与wheel的URL/长度/SHA256/许可证固定在 `clients/installer/locks/python-win-x64.json`；只接受cp312/win_amd64及兼容纯Python wheel，不运行sdist、构建后端、pip或安装脚本。移除构建自带pip、Lib/ensurepip及其内嵌wheel、头文件、静态库和PDB；wheel可选CLI脚本不安装，原许可证全部保留并在 `runtime/python/runtime.json`中列出。
- Python落在 `versions/<id>/runtime/python`，文件进入Desktop包清单/包ID及发行签名输入，随安装、完整包自动更新和回滚整体切换。启动器仅给DSH进程设置PATH前置此目录，清除全部继承的PYTHON*变量后设置PYTHONNOUSERSITE/PYTHONDONTWRITEBYTECODE；解释器从自身目录定位标准库；不改系统PATH、注册表或用户已有Python。两个exe入口 `python`、`python3`指向同一CPython。系统 `py` 启动器仍由原PATH解析。
- npm版DSH 0.2.1-rc.3通过公开子进程环境继承接入，无需桌面版 `resources/runtime/primary-runtime` 布局或私有配置。已按提交npm锁的integrity核对 `@deepseek-ai/dsh-subprocess` 的README/`scrubbedParentEnv()`：凭据和DSH_*清除，PATH/HOME等保留。shell-env只管理DSH_*，不替换Python路径。上游DSH保持原字节。Java、其他Python版本及平台的按需下载仍属P3，见资源包D8。
- git仍用于“从GitHub装插件”前的检查，基础包不预装git，缺失时相关功能明确失败。
- 本机开发机 Node 22.19.0 在 PATH（可作构建机），但**成员机器不能假设有 Node**，所以包内自带 Node。
- **包内 Node 选 24.21.0（与上游桌面版自带版本一致），不用 22.19.0**。实测证据：同一台机器上访问平台首页，Node 22.19.0 的 `fetch` 报 `ECONNRESET`（curl 也握手失败），Node 24.21.0 返回 HTTP 200；插件的平台能力探测在 22.19 下得到 `{"reachable":false,"reason":"network"}`。这是本机网络环境对 TLS 客户端指纹的过滤，换用 24.21 即通过。DSH `engines` 为 `^22.19.0 || >=24`，插件要求 Node>=22.12，24 均满足。

- 构建用固定解释器 `-I -S -B -m compileall --invalidation-mode unchecked-hash` 预编译Lib及site-packages，pyc纳入包清单。安装时以当前用户SID创建显式保护DACL，复制校验后拒绝普通文件访问的内容写入和创建文件/目录，保留删除与WriteAttributes以兼容Windows/libuv清理。更新、回滚和卸载沿版本事务执行。此环境无pip/ensurepip，不支持向受管运行时安装依赖。校验发现额外文件时报告 `desktop.python_runtime_modified`，托盘提示退出并重新运行同版本安装包修复。 管理员持有并启用SeRestorePrivilege、以备份语义访问时可绕过DACL。此时依靠启动校验和上述修复路径处理已修改字节。管理员测试同时严格断言原生普通访问拒写，以及特权备份写入后无法启动、同版本重装可修复。

#### 每用户 Python 加包环境

用户2026-11-17决定增加个人加包层。每个数据 home 在 `python-user/cp312/` 保存一个带 `--system-site-packages` 的 venv，pip 与新增包只安装到该环境。该目录位于版本目录和 profile 备份之外，用户文件不进入发行包清单或签名。升级与回滚刷新 venv 的基座引用，保留已装包。当前仅支持 Windows x64 / CPython 3.12，跨 ABI 的迁移需单独设计。

个人环境 marker 显式记录 `abi=cp312`，准备时先核对 runtime.json 的 Python ABI 与既有 marker。遇到其他 ABI 则停止准备个人环境并回退内置解释器，原有个人扩展保留。支持新 ABI 时须提供独立目录或显式迁移流程。

选择 venv 的原因是默认安装目标明确，pip 可识别内置发行包位于环境外，卸载时保留这些包。`PYTHONUSERBASE` 的用户站点默认排在系统站点之前，而且缺少 venv 的环境外卸载保护。个人 venv 的受信 `sitecustomize.py` 随只读标准库携带，将内置站点排在个人站点之前。同名模块和同名发行元数据均以内置版本优先，普通 pip 安装通过 `constraints.txt` 固定全部13个内置包及 pip 的版本，不兼容要求会明确报依赖冲突。需要更新这些版本时由维护者更新客户端锁文件。个人加包仅接受兼容 wheel。

重排包含 resolve 后位于个人 venv 内的全部路径，包括 `.pth` 追加或插入的路径。venv 的 `.pth` import 行会在 sitecustomize 之前执行个人代码，可产生导入和其他副作用，用户须自行承担所安装包的代码执行风险。

pip 26.3 的 wheel 单独固定在同一 Python 锁的 `pip` 字段，devkit 增加第15个输入 `python/pip/pip-26.3-py3-none-any.whl`，随客户端放在 `auriga/python/`。首次准备 DSH 的 Python 环境时，以内置解释器创建无 pip 的 venv，再核摘要并离线解包 wheel 到个人站点，保留 wheel 内许可证。内置运行时仍无可导入的 pip/ensurepip。准备失败时启动器提示重置，DSH 使用内置解释器继续启动。

DSH 的进程 PATH 前置个人环境 `Scripts`，提供真正的 `python.exe`/`python3.exe`，继而保留内置解释器路径。清除继承的全部 `PYTHON*` 与 `PIP_*` 后，仅设置本次会话的受管值。个人索引由本机 CLI 配置，保存在 `<home>/auriga/python.json` 并生成 `<home>/python-user/pip.conf`。未配置时明确 `no-index=true`，包名安装快速失败，本地 wheel 仍可安装。配置索引后重试为0、连接超时5秒并关闭版本探测和交互认证，具体操作见 `MAINTAIN.md`。配置改变后重新启动 DSH 生效。

托盘“设置 → 重置个人 Python 环境”先提示会删除个人包，再正常停止运行中的 DSH，取得安装与数据写锁后删除重建 venv，保留有效的索引设置，按重置前的运行状态恢复 DSH。个人环境损坏与内置运行时的重装修复分别有对应入口。默认卸载保留个人环境，明确清除数据时按现有专属 home 归属门禁清理。

重置会同时清理个人 pip 缓存。索引设置损坏时重写为离线模式，再删除重建环境。启动回退和重置失败日志只记录固定 reason code。HTTP 索引的传输可被中间人窃听或替换包内容，现场建议配置 HTTPS 索引并验证证书。

### 1.5 上游自动更新与我们插件更新的关系（概述，详见第 5 节）

桌面版自带 nightly 自更新且有强制更新策略；npm 版无自更新（升级即换版本号）。插件声明 `engines.dsh >=0.2.1-rc.3`，且用能力探测失败封闭（`_auriga-common.md` 核心原则），所以“上游新、插件旧”不会拖垮 DSH，只会让 Auriga 功能显示明确诊断。

## 2 方案比较

### 方案 A：包装上游桌面版安装器 + 首启注入插件与配置

做法：安装包先静默运行上游 NSIS 安装器（`/S`，每用户），再往 `~/.dsh/profiles/desktop` 写入 `auriga-dsh` 依赖与 bundles（桌面版需先启动一次并退出才初始化 profile，再用其自带 CLI `dsh plugin --profile desktop add <tgz>`）。

| 项 | 内容 |
| --- | --- |
| 安装/升级/卸载 | 安装：上游安装器 + 我们的注入器两步；升级：上游自更新自己走，我们只在插件版本不满足时重新注入；卸载：上游卸载器（不删 `~/.dsh`，插件留在 profile），我们须另清理 |
| 更新通道 | DSH：上游 nightly feed（我们无法关闭，强制更新策略由上游平台控制）；插件：我们自己的下发。两条通道互不协调，上游强升后可能先于我们适配 |
| 签名 | 上游二进制已由 DeepSeek 代码签名；我们的注入器/外壳仍需自己的签名才不触发 SmartScreen（**需花钱**） |
| 全局环境影响 | 写 `%LOCALAPPDATA%\Programs`、注册表卸载项、共享用户 `~/.dsh`（会话、设置、凭据与用户自己的其他插件同处）；插件注入碰用户 profile，有改坏用户配置风险 |
| 本地工具落点 | 无自有位置，只能借 `~/.dsh` 或自建目录；上游更新/卸载不感知 |
| Linux | 上游桌面版只有 mac/win 产物（`package:desktop:win:x64`、`mac-*`），Linux 无桌面包，方案不可延伸 |
| 可复现/CI | 依赖上游安装器的可得性：本任务未找到公开、带校验的离线下载源（feed 为 generic 更新通道，非文档化的下载接口）；无法在 CI 固定其摘要 |

优点：有桌面窗口、托盘等完整 GUI；自带 Node 24 + pnpm + Office 运行时。缺点：升级主权在上游，版本不可控；无法保证“rc.3 起”；安装与卸载都要碰用户全局 profile。

### 方案 B：自带 Node 运行时 + npm 版 DSH 的独立发行（“包一层不 fork”）

做法：包内含 ① 官方 Node（校验 SHA-256）② 用锁文件精确安装的 `@deepseek-ai/dsh@<版本>`（完整性与注册表一致）③ 我们的 `auriga-dsh` 插件及生产依赖 ④ 我们的安装核心 `core.mjs`（纯 Node，Windows/Linux 共用）。独立 `DSH_HOME`，独立 profile `auriga`，用 `dsh --profile auriga` 启动 Web 版，浏览器访问。

| 项 | 内容 |
| --- | --- |
| 安装/升级/卸载 | 安装：解压包运行 `install.cmd`，复制到 `<根>\versions\<id>\`，种 profile，冒烟校验，写 `current.txt` 切换；升级：同一命令装新包，旧版本保留一份，profile 先备份，冒烟失败自动回滚；`rollback.cmd` 手动回退；卸载：`uninstall.ps1`，默认保留用户数据，`-PurgeData` 才删我们 profile |
| 更新通道 | 上游 DSH 与我们的部分分开存放、分开版本号（`manifest.json` 记录 `upstream.version/integrity`、`plugin.version`、包 id `<插件版本>-dsh<上游版本>`）。统一由我们下发，我们决定何时跟进上游（与“DSH 版本由我们控制”的原则一致） |
| 签名 | 免费可做：SHA-256 清单。**需花钱**：Windows 代码签名证书（OV/EV 或云签名服务，数额与是否可用需用户核实采购）；未签名包会被 SmartScreen 提示，且从网络下载的 zip 带 Mark-of-the-Web。Node 官方二进制自带官方签名，随包保留。不擅自采购 |
| 全局环境影响 | 默认不改 PATH、不碰 `~/.dsh`；仅写当前用户的开始菜单/桌面快捷方式与 HKCU“应用和功能”卸载项（无需管理员，卸载时删除）；数据放 `%LOCALAPPDATA%\AurigaDesktop\home`。代价：与用户已有 `~/.dsh`（桌面版/CLI 的历史会话）不共享，需要共享时安装参数 `-DataHome` 指过去（风险自负，见未完成项） |
| 本地工具落点 | `<DataHome 同级>\tools\<工具id>\<版本>\`：独立于 `versions\`（应用升级/回滚不动它）、独立于 DSH profile（插件市场落点仍是 profile `node_modules`）。工具由 manifest + SHA-256 描述，以 DSH 子进程方式运行，只收到显式授予的环境变量，不继承平台令牌；共享 Node 运行时通过只读路径提供。 |
| Linux | 同一 `core.mjs` + `bin/node`（`nodeBin` 已区分平台），换 Node 的 linux tar.xz 与 `install.sh`/tar.gz，路径换 XDG；glibc 版本与 `real-dsh` 镜像的 Linux amd64 约束一致 |
| 可复现/CI | 全部输入可钉死：Node 校验和、npm 锁文件（已提交）、插件 tgz 校验；CI `windows-latest` 能完整重建 |

缺点：没有 Electron 桌面窗口（用浏览器打开本机 DSH Web）；体积大（约 0.8 GB 安装体量，主要在 DSH 依赖，见 1.1）；插件管理页需要 pnpm（首版未随包提供）。

### 方案 C：B 为底座，后续再叠加桌面外壳（可选的第二阶段）

等上游给出稳定、带校验的桌面版离线产物后，把 A 作为 B 之上的可选“桌面外壳”：外壳只负责窗口，DSH 与 profile 仍由 B 的核心管理，并通过 `app-update.yml` 之外的方式与上游强更新对齐。现在不做，因为上游强制更新策略无法关闭，且无可固定的下载源。

### 推荐

**推荐 B**（首版 Windows，随后同核心出 Linux）：

1. 满足“跟随上游升级”：上游是可替换组件，升级只换 `upstream.json` 版本与锁，我们的部分不动；用户端有备份、冒烟、回滚。
2. 可复现、可在 CI 构建与测试，没有对上游安装器可得性的依赖。
3. 对全局环境零侵入，隔离 `DSH_HOME`，卸载干净；符合“不碰用户已装的 DSH”。
4. Linux 延伸几乎免费（核心纯 Node）。
5. 作为工具市场与插件市场的底座：有固定的“版本化应用目录 + 用户数据目录 + 工具目录”三分结构。

代价（需用户知晓）：首版无桌面窗口；包体大；需自管签名与更新分发。

## 3 原型设计（`clients/installer/`）

```
clients/installer/
  package.json             纳入 pnpm 工作区（@auriga/installer），根级 lint/test 覆盖
  upstream.json            上游版本参数：dsh 版本 + 完整性、Node 版本 + SHA-256、pnpm 版本 + 完整性
  locks/dsh-<版本>.package-lock.json   已提交的上游依赖锁（npm ci 用）
  scripts/build.mjs        构建（参数：--upstream <版本> --plugin-tgz --out --cache --no-zip --exe --platform-origin <地址> --without-libreoffice）
  scripts/make-exe.mjs     单文件 exe 封装；scripts/e2e.mjs 隔离端到端
  scripts/lib/             semver-lite、文件清单与密钥扫描
  runtime/core.mjs cli.mjs 安装核心（纯 Node）：install / rollback / uninstall / launch
  windows/                 install.ps1、install.cmd、launcher\（auriga-desktop.cmd、rollback.cmd、uninstall.ps1）、sfx\Stub.cs（exe 存根）
  test/                    node --test
```

包内布局：`<包>\install.cmd`、`payload\{manifest.json, licenses, upstream\{node, app}, tools\{pnpm, bin}, auriga\{plugin, runtime, launcher, defaults.json}}`。安装后：

```
<根>\versions\<id>\ (upstream\ + auriga\)   不可变，一个版本一个目录，保留“当前 + 上一版”
<根>\current.txt  <根>\install.json         当前/上一版指针
<根>\bin\{auriga-desktop.cmd,rollback.cmd,uninstall.ps1}   <根>\shell.json（快捷方式与注册表项清单）
<DataHome>\profiles\auriga\{package.json,cordis.patch.yml,node_modules\…}   用户数据区，永不在 <根> 内
<DataHome>\profile-backups\auriga\<上一版id>\   升级前的 profile 备份
```

#### Windows profile 快照的链接表示

Windows 快照不再要求进程具备创建符号链接权限：普通文件与目录复制到快照的 `profile/`，所有符号链接（包括 junction）只读取链接目标文字，记录到同级 `profile-snapshot-tree.manifest.json`（版本化清单），不跟随链接、不读取外部目标、不在备份中重建链接。必须将整个快照目录一起保留；单独复制其 `profile/` 不构成完整备份。Linux 保留原有复制行为。

`restoreProfileBackup(snapshotDirectory, destination)` 先检查最终快照目录和匹配的 `.complete` 标记，再调用底层 `restoreProfileSnapshotTree(snapshotProfile, destination)`；未发布的 `.partial` 不允许恢复。该接口仅支持新的 Windows 清单格式，不支持旧快照或 Linux 直接复制格式；完成标记不是防篡改签名。它是显式恢复辅助接口，不接入安装失败自动恢复或版本回滚；当前核心禁止自动回放旧 profile，以免覆盖用户管理的插件。恢复仅写入全新的目录，并先验证清单、路径和链接关系。当前支持的恢复策略为内部目录链接：Windows 将其建立为指向**恢复目录内**目标的 junction，不指向原 profile 或备份 `.partial`。恢复目录必须就是预定最终位置；完成后移动目录会使绝对 junction 目标失效。合法 pnpm 目录依赖环可恢复；外部、断开、无法解析至实体目录的纯链接环及文件链接的原始信息仍保存在快照中，但该受限恢复接口会拒绝不支持的链接，不能将“信息已保存”表述为所有 profile 均可无特权恢复运行。

验证边界：包内 Node 24.21 在测试中读取真实自指 junction 时出现长时间不返回，尚未解决；对应纯链接环解析测试使用注入链接目标，不代表原生自指 junction 已兼容。现场已知的正常 pnpm 目录链接及目录依赖环测试不依赖该注入。

快照仍只有在复制和清单写入全部成功、写出 `.complete` 并发布最终目录后才算完成；拒绝权限错误、特殊文件和不安全目录关系，不跳过插件或放宽 ACL。此格式与旧版直接可浏览的链接树不同，不应让旧工具把新快照的 `profile/` 当作完整可运行 profile。

安全与完整性：构建期校验 Node zip 的 SHA-256（`SHASUMS256.txt` 或 `upstream.json` 钉死值）；上游 `npm ci --ignore-scripts` 以提交的锁安装，并断言锁中 `@deepseek-ai/dsh` 的版本与完整性等于注册表值（非默认版本则记录 `pinnedInRepo:false`）；`engines.dsh` 门槛不满足则构建失败；`manifest.json` 对我们的每个文件给 SHA-256，并扫描 PEM 私钥、`sk-`、JWT、`Bearer`、`AURIGA_*TOKEN=` 与 `.env/*.pem/*.key` 文件名，命中即构建失败。

### 3.1 第 2 轮补齐项

- **产品名**：Auriga Desktop。包内 `licenses\NOTICE.txt` 说明基于开源 DSH（MIT）、非 DeepSeek 官方产品，另带 `LICENSE.dsh.txt`、`LICENSE.node.txt`、`LICENSE.auriga-dsh.txt`。
- **快捷方式与卸载项**：`install.ps1` 在安装成功后建开始菜单与桌面快捷方式（`Auriga Desktop.lnk`，指向 `bin\auriga-desktop.cmd`，最小化窗口），并写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\AurigaDesktop`（DisplayName/Version/InstallLocation/UninstallString，NoModify/NoRepair），“应用和功能”可卸载；清单记在 `<根>\shell.json`，`uninstall.ps1` 据此删除。目录与注册表键名可由参数/环境变量覆盖（测试用沙箱目录与专用测试键，测完删除），均不需管理员。
- **单文件 exe**：选用**自编 SFX 存根**（`windows/sfx/Stub.cs`，用 Windows 自带 .NET Framework 4 的 `csc.exe` 编译，免费、无需额外安装；包 zip 附加在存根后，带 16 字节尾标）。存根解包到临时目录、运行 `install.ps1`（参数透传）、转发退出码、清理临时目录，控制台输出进度。放弃 IExpress 的原因：实测 IExpress 生成的 exe 在本机静默不执行 AppLaunched 命令（无报错），无法诊断；NSIS/WiX 需另装工具，首版不采用。限制：无图形向导；exe 未签名，将来签名后“附加数据”的做法需在采购证书后复核；解包依赖系统 `tar.exe`（Windows 10 1803+ 自带）。
- **随包 pnpm**：`tools\pnpm`（npm 包 `pnpm@11.28.5`，版本与完整性写在 `upstream.json`，构建时与注册表比对），`tools\bin\pnpm.cmd` 垫片；启动 DSH 时 `PATH` 前置 `tools\bin` 与 Node 目录，并把 `npm_config_store_dir` 指到 `<DataHome>\pnpm-store`（包存储不落系统目录）。实测发现：profile 若把 `auriga-dsh` 依赖写成 `*`，插件管理页（pnpm）会因注册表无此包而失败，并把已复制的插件移到 `.ignored`；因此 profile 依赖写成 `file:./.auriga/auriga-dsh.tgz`，安装器把插件 tgz 放进 profile 的 `.auriga\`，pnpm 重装时从 tgz 恢复。
- **首启平台地址**：构建参数 `--platform-origin <https 地址>` 写入包内 `auriga\defaults.json`；安装时（也可用 `-PlatformOrigin` 覆盖）种进 profile 补丁的 `config.connect.platformOrigin`。公开仓库不含真实域名，具体地址只在构建命令行给出；用户之后可在插件设置页修改并保存。
- **体积裁剪**：`npm ci --os=win32 --cpu=x64`（只装 win-x64 平台包），构建后删除 `*.map`、`*.d.ts/.d.mts/.d.cts`、README/CHANGELOG/HISTORY 与其他平台的 `prebuilds\`，Node 只带 `node.exe`；可选 `--without-libreoffice` 去掉办公文档渲染包（约 188 MB，办公文档预览/导出功能不可用，默认保留）。前后大小见第 6 节。

## 4 安装、升级、卸载流程（原型实现）

- 安装：`install.cmd [-InstallDir] [-DataHome] [-PlatformOrigin]` → 包内 node 运行 `cli.mjs install`：复制 `payload` 到 `versions\<id>`（先 `.partial` 再改名）→ 种 profile（bundles 含 `auriga-dsh`，补丁只在缺失时写）→ 把插件闭包复制进 profile `node_modules` → 冒烟（`dsh --profile auriga --dump-config` 必须成功且含 `auriga-dsh`）→ 写 `current.txt`/`install.json`，更新 `bin\`。
- 升级：对已有安装再运行新包的 `install.cmd`，同一流程；profile 的 `package.json` 与 `node_modules` 先备份；任何一步失败：还原备份、删除新版本目录、指针不变。数据（会话、设置、登录态、`cordis.patch.yml`）不在被覆盖范围内。
- 回滚：`rollback.cmd`：恢复备份的插件文件，切回上一版，再冒烟。
- 卸载：`uninstall.ps1`：从临时拷贝运行 node（避免锁住安装根），删除安装根；默认保留 `<DataHome>`；`-PurgeData` 删除 profile 与备份。

### 4.1 事务、归属与完整性（第 3 轮返工）

- **目录关系与归属**：安装前校验——安装目录不是盘符/根；数据目录不在安装目录内，安装目录也不在数据目录内；安装目录必须为空，或已有我方标记文件 `.auriga-desktop-install`（否则拒绝，不写任何东西）。profile 与备份目录各有 `.auriga-desktop` 标记，`-PurgeData` 只删带标记的我方目录，遇到无标记目录直接拒绝。
- **卸载只删我方内容**：只删已知条目（`versions`、`bin`、`current.txt`、`install.json`、`shell.json`、`txn.json`、标记文件），不递归删除安装目录本身；目录里有用户文件就保留，目录非空则不删。`uninstall.ps1` 在核心成功后才删快捷方式与注册表项。
- **安装/升级/手动回滚都是事务**：先完整快照 profile（先写 `<标签>.partial`，写出 `.complete` 后改名；没有 `.complete` 的快照永不用于恢复）→ 写日志 `txn.json` → 修改 profile → 冒烟 → 提交（启动器不做目录替换：它们是只读 `current.txt` 的与版本无关的脚本，逐文件原子替换，旧套件存于 `bin.prev` 供失败时还原，任何时刻入口都存在；`install.json` 与 `current.txt` 各自“临时文件 + 改名”原子写入）→ 清理日志与旧版本。提交前任何一步失败：恢复启动器、整份 profile、指针，并删除新版本目录。进程崩溃/断电：每条命令开头 `recover()` 读日志，指针未全部落盘则回到升级前状态，两个指针都已落盘则确认完成；两个指针不一致的窗口只会被恢复到旧版，不会混用。
- **数据目录不可变**：已有安装再次安装时若指定了不同的数据目录，直接拒绝（不支持迁移），避免把指针改到新目录而旧数据“消失”。
- **手动回滚**：同样先快照当前 profile，只还原插件相关部分（`package.json`、`node_modules`、`.auriga`），不覆盖升级后用户改过的设置；冒烟或提交阶段失败整体还原（插件、指针、启动器）。
- **包 ID 含组件摘要**：`<插件版本>-dsh<上游版本>-<12位摘要>`，摘要覆盖我方所有文件（含 Node、安装核心、启动器）的哈希、上游锁与完整性、Node zip 与 pnpm 的校验值、插件 tgz；只更新 Node/pnpm/安装核心时 ID 也会变化，已安装的组件会被替换。
- **安装前校验清单**：核心在复制前、复制后都校验——清单结构与产品名、ID 与摘要一致、每个文件的大小与 SHA-256、包内不得有清单外文件（上游依赖与 pnpm 的 `node_modules` 不逐文件列入清单，而是在清单里各记一个目录摘要：对每个文件的路径、大小、SHA-256 求总摘要，安装时对复制后的副本重算，被改、被加、被删都会拒绝）、上游 dsh 实际版本与清单一致、锁中完整性一致、插件版本与 tgz 摘要一致、pnpm 版本一致、`engines.dsh` 范围被上游版本满足。已安装的同 ID 版本损坏时，重新安装会换成干净副本。
- **秘密扫描**：覆盖包内我方所有文件和展开后的插件 tgz；`auriga-dsh` 插件目录不跳过，大小不设跳过门槛（超过上限视为失败）；只跳过由注册表完整性/校验和钉死的第三方树（上游依赖、pnpm、官方 Node 二进制）与插件的第三方依赖。

## 5 上游升级跟随（用户硬性要求）

### 5.1 原则：包一层，不 fork

上游 DSH 是**可替换组件**：版本号 + 完整性写在 `upstream.json` 和包内 `manifest.json`，目录 `upstream\` 与我们的 `auriga\` 分开存放。构建脚本把上游版本做成参数：`node scripts/build.mjs --upstream <版本>`，换版本号即重新出包，无需改任何源码（若该版本没有已提交锁，构建会生成锁到 `out\locks\` 供评审后提交）。我们对 DSH 只用公开 API/扩展点（`_auriga-common.md` 核心原则），升级只触及插件适配层。

### 5.2 升级通道（上游出新版 → 用户端升级）

1. 检测：定时任务读 `npm view @deepseek-ai/dsh dist-tags versions`，发现新的 `rc/stable` 版本。（首版为人工/手动触发；自动化放 CI 定时工作流，不自动发布。）
2. 兼容性检查（均可脚本化）：
   - `engines.dsh` 范围：构建时 `satisfiesMin(<新版本>, 插件 engines.dsh)`，不满足则拒绝出包；
   - 插件测试与能力探测冒烟：`clients/dsh-plugin` 单测 + `deploy/compose/real-dsh` 真实 DSH 配方（`docs/dev/m2.md`）换新版本跑一轮；
   - 安装冒烟：新包在隔离目录跑 `install → dsh --dump-config` 与升级回滚测试（本原型的核心测试）。
3. 重新打包：通过则 `build.mjs --upstream <新版本>` 产出新包，包 id 形如 `0.1.15-dsh0.2.2-rc.1-<12位摘要>`，我们的版本与上游版本各自可见。**发布到成员前由用户/主控评审**（沿用“不自动追最新版，由用户定期评估”）。
4. 用户端升级：运行新包安装器（后续由启动器检查我们的签名清单并下载，非首版）。保留数据：profile、会话、`cordis.patch.yml`、插件设置与登录状态都在 `<DataHome>`，不在版本目录；升级前自动备份 profile；失败自动回滚；成功后 `rollback.cmd` 仍可退回上一版。
5. 回收：仅保留“当前 + 上一版”两个版本目录，避免体积翻倍。

### 5.3 与上游自带自动更新的关系

| 路线 | 做法 | 取舍 |
| --- | --- | --- |
| 关掉上游自更新，由我们统一下发 | 方案 B 天然如此：npm 版 DSH 没有自更新，升级只发生在我们的包里 | 版本由我们控制，兼容性可先验；代价是我们要承担跟进节奏与分发 |
| 允许上游自更新，我方插件事后自检修复 | 仅方案 A/C 外壳可行：桌面版有强制更新策略，无法也不应被我们关闭（改 `app-update.yml` 属于改动上游签名应用） | 用户总能拿到上游新版，但可能先于我们适配，需插件能力探测失败封闭 + 修复入口 |

**推荐**：B 路线下“关掉上游自更新”本就成立，统一由我们下发，以保证版本可验证；同时插件已有能力探测与 `engines.dsh` 门槛作为兜底（用户若自行换更新的 DSH 也不会崩）。若将来叠加桌面外壳（方案 C），则采用“允许上游自更新 + 我方自检修复”，并在包的启动检查里对比 `engines.dsh`，不满足就提示“请更新 Auriga 插件”。

## 6 原型实测（隔离环境）

隔离方式：安装根、`DSH_HOME`、`USERPROFILE/HOME/APPDATA/LOCALAPPDATA`、开始菜单与桌面目录全部指向 `agent-cache\dsh-pkg\r2\sandbox`；HKCU 卸载项使用专用测试键 `AurigaDesktop-e2e-test`，测完删除。不碰全局 DSH、`~/.dsh` 与桌面版安装目录。`clients/installer/scripts/e2e.mjs` 共 29 项检查全部通过（日志 `agent-cache\dsh-pkg\evidence-r2\e2e-r2-full.log`）。

| 步骤 | 结果 |
| --- | --- |
| 旧版 = **单文件 exe**（rc.3、完整版）安装 | 通过；开始菜单与桌面快捷方式已建；HKCU 卸载项含 DisplayName/UninstallString |
| 随包 pnpm | 启动 PATH 下 `pnpm --version` = 11.28.5；`dsh plugin --profile auriga add <tgz>` 经随包 pnpm 成功，Auriga 插件仍在 |
| 启动（随机端口） | `/auriga/` 未认证 401、未知路径 404（插件已注册）；平台地址 = 构建时给的默认地址，`mode:connect` |
| 平台能力探测与登录入口 | `POST /auriga/settings/test` 返回 `{"reachable":true}`；`/auriga/local-login/status` 返回 `available:true, loggedIn:false`（`platform:"signed_out"`） |
| 浏览器实看（不输凭据） | DSH 侧栏有 Auriga 入口；插件页“已安装插件”列出 auriga-dsh；设置 → Auriga 显示平台地址与“登录”；点登录进入 Auriga 登录页（用户名/口令表单），取消。截图 `evidence-r2\auriga-*.jpg` |
| **升级失败自动回滚**（真实 zip 解出的 rc.4 包，把 `dsh/lib/bin.js` 临时移走使冒烟失败） | 安装报错退出；指针不变；失败版本目录被删；profile 与登录态数据完好；旧版再启动通过（`broken-upgrade.log`） |
| 升级 rc.3 → rc.4（精简版，真实 zip 解出） | 成功；会话/登录态/插件设置保留；上游组件换成 0.2.1-rc.4；启动通过 |
| 回滚 | `rollback.cmd` 切回 rc.3，启动通过 |
| 卸载 | 删除安装根、快捷方式与注册表项；用户数据默认保留 |

### 实测中发现并已修复的问题

1. **首启补丁配置不完整**：第 1 轮只种 `connect.platformOrigin`，插件对“与 loader 同源”的配置要求 `issuer/clientId/providerId` 齐全，否则连接运行时不创建（登录入口 503、面板显示“平台连接暂不可用”）。现补全为 `{platformOrigin, issuer, clientId:'auriga-dsh', providerId:'discover'}`。
2. **Node 22.19 连不上平台、Node 24.21 可以**（见 1.4）：包内 Node 改为 24.21.0。
3. **插件管理页会破坏插件**：见 3.1“随包 pnpm”。
4. IExpress 生成的 exe 在本机不执行安装命令：改为自编 SFX 存根（3.1）。

### 体积（win-x64，实测）

| 项 | 大小 |
| --- | --- |
| 第 1 轮包（未裁剪，Node 22） | 解开约 922 MB |
| 上游依赖 + 插件闭包，裁剪前 | 740 MB |
| 同上，裁剪后（去 map/d.ts/readme/其他平台 prebuilds，24566 个文件） | 606 MB（-18%） |
| 完整版 payload 总计 / 单文件 exe | 787 MB / 232 MB |
| 精简版（`--without-libreoffice`）payload 总计 / zip | 594 MB / 163 MB |

办公文档渲染包（libreoffice-kit，188 MB）默认保留，成员不需要时用 `--without-libreoffice` 出精简版；精简版已在升级路径中实测可启动。

## 7 已定与待定事项

已定（用户）：产品名 Auriga Desktop；首版浏览器打开；数据目录独立；测试期不签名；采用方案 B。

待定：
1. 正式分发前是否采购代码签名证书（或云签名服务）；未签名 exe 会被 SmartScreen 警告，签名后“附加数据”式 SFX 需复核。
2. 分发渠道与清单签名（当前不发布公网）。
3. 完整版（含办公文档渲染包）还是精简版作为默认成员包。
4. 桌面外壳（方案 C）与启动器自动更新的时间点。

## 8 未完成与风险

- Linux 版（核心已跨平台，缺 Node linux 下载与 install.sh）。
- exe 无图形向导，仅控制台进度；解包依赖系统 `tar.exe`。
- 启动器自动检测/下载新包、定时检测上游新版本的 CI、用 0.2.2-rc.1 做兼容性冒烟。
- 构建依赖 nodejs.org 与 npm 注册表网络；包体较大，安装约 1–2 分钟（杀毒扫描影响）。
- 平台登录只验证到登录页（未用凭据），完整登录与双 DSH 通信未在本包上验证。
