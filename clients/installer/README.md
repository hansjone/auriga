# Auriga DSH installer (Windows test build)

现场离线构建、密钥、审阅签名与发布见根 `MAINTAIN.md` 的“客户端发布（Windows 开发机）”及[现场发行说明](../../scripts/client-release/README.md)。使用独立 `scripts/client-release/auriga-client.cmd build|sign|publish`，支持无 Git 的签名源码包；服务端 `./auriga` 仍仅运行于 Linux。

设计见 `docs/design/dsh-installer.zh.md`。包一层不 fork，上游 `@deepseek-ai/dsh`、自带 Node 与 pnpm 是可替换组件，我们的插件、首启配置与安装核心单独存放。

网络出口、系统级强制执行的支持条件和离线恢复见[桌面代理说明](STRICT-PROXY.md)。

```powershell
cd clients/installer
node scripts/build.mjs --exe                 # 默认上游版本见 upstream.json，同时出单文件安装器
node scripts/build.mjs --upstream 0.2.1-rc.4 # 换上游版本重新出开发包
node scripts/build.mjs --platform-origin <https地址> --without-libreoffice
pnpm test                                    # INSTALLER_STAGE=<包目录> 可额外校验成品
node scripts/e2e.mjs --old <包目录或setup.exe> --sandbox <目录> --disposable-windows-user true
```

本包是 pnpm 工作区成员 `@auriga/installer`，脚本只用 Node 内置模块。输出默认在已忽略的 `target/`。原生 E2E 会写入当前 Windows 用户的测试登记和快捷方式，请在一次性 Windows 测试用户或临时虚拟机中运行。

## Git 运行时

Windows x64 安装包包含官方 MinGit 2.56.1.windows.2，保留 HTTPS、SSH、CA、凭据助手和上游许可。两个平台都把内置 Git 安装在当前版本的 `runtime/git`。

Linux x64 使用 Git 2.56.1 的便携构建，包含本地 Git 命令、HTTP(S) 助手、仓库模板和 Mozilla CA。Git 和 HTTPS 助手静态链接 musl、zlib、libcurl 和 Mbed TLS 中各自用到的库。桌面子进程可直接在 PATH 中找到内置 Git。SSH 传输仍需可用的外部 SSH 客户端。

Linux 的二进制包和对应源码包在 Forgejo 软件包 `auriga-git-linux-x64` 同一版本下发布，现场套件按 `locks/git-linux-x64.json` 验证两者的字节数和 SHA-256。用户也可从安装目录直接取得源码归档、组件许可和每项上游来源。解开源码包，运行 `bash build.sh materials output` 可离线重建。构建机需要 Linux x86_64、GCC、GNU make、binutils、tar、gzip、Python 3、Perl、OpenSSL 命令及常用 POSIX 工具。烟测仅使用回环地址验证 HTTPS 证书。

公共执行接口位于 `runtime/git-runtime.mjs`。它先检查 `AURIGA_GIT_PATH` 指定的绝对路径，再检查内置 Git，最后查询 PATH 中的系统 Git。子进程使用明确的工作目录和参数数组。仓库定位变量和全局配置的隔离只应用于子进程。

Windows 内置 Git 可使用 Git Credential Manager。可信启动配置可用 `AURIGA_GIT_CREDENTIAL_HELPER`、`AURIGA_GIT_SSH`、`AURIGA_GIT_ASKPASS` 指定认证方式，也可用 `GIT_SSL_CAINFO` 提供 CA。TLS 校验保持开启。安装包内 `runtime/git/SOURCE.txt` 记录上游源码入口，`etc/package-versions.txt` 记录组件版本。发行方需要确认对应源码与二进制一同可取得。

## 安装共享技能时的重启提示

市场显示「已接受请求」只表示安装已开始。启用共享技能若需重启 DSH，资源页面会显示重启选项。选「稍后重启」可继续当前会话；准备好后先保存工作，再回到技能市场或「我的资源」选择「立即重启 DSH」。Auriga 会在当前桌面启动器内重启 DSH，技能是否生效以实际安装状态为准。权限撤销、身份变更等必须立即隔离的情况不等待此确认。

## 插件故障恢复与升级回归

启动分两阶段：`prepareForUpdate()` 只恢复可信写锁并确认受管进程全部停止；在持有版本/数据锁与桌面会话的前提下应用待更新包，再执行 `prepare()` 的共享技能资源对账。切换版本后先核对新包，再加载新版本的 Supervisor 和信任读取器。共享技能未完成隔离仍禁止业务启动，不可删除相关 `pendingIsolation` 或忽略异常绕过。

Auriga 观察本地插件，并允许用户显式从市场安装或更新同一市场插件。两者均经原生 DSH 安装接口，校验下载授权、签名、制品及持久反回滚高水位；市场更新不先卸载旧版，也不附带启停。其他插件生命周期操作交由 DSH。启动、身份变化、撤销与旧隔离待办均不清理或恢复第三方插件；Desktop 升级和回滚也不还原第三方插件树或依赖清单。共享技能的身份、授权、签名、租约及选择版本门禁独立保留，详见[插件管理决定](../../docs/dev/plugin-management.md)。

已安装旧启动器若在应用更新之前就失败，不能靠新包内代码反向修复旧进程。发布修复包后须验证完整安装器升级路径；不要原地修改签名目录或要求用户手动移除插件。

真实包管理器回归必须使用目标发行包的工具，且不得以 `--help` 成功替代实际操作：

```powershell
$env:AURIGA_TEST_NODE='<目标包>/upstream/node/node.exe'
$env:AURIGA_TEST_PNPM_CLI='<目标包>/tools/pnpm/node_modules/pnpm/bin/pnpm.cjs'
& $env:AURIGA_TEST_NODE --test clients/installer/test/desktop-pnpm-layout.test.mjs
```

以上命令从仓库根运行，在独立临时 HOME、配置、store 和 profile 中离线测试本地包 add、依赖重建和 remove。未指定工具时集成用例会明确 skip，发布验收不得把 skip 算通过。另运行 `launch-recovery*.test.mjs`、`plugin-maintenance-error.test.mjs`、`resource-plugins.test.mjs` 和 Supervisor 回归，确认写入者未停时拒绝更新、共享技能隔离失败不启动业务、第三方插件不被清理或恢复、篡改新运行时在导入前被拒绝，以及诊断不泄露子进程原始输出。

## 发布新版本

### 版本与发行钥

Desktop 使用自己的 semver，保存在 `clients/installer/desktop.json`。上游 DSH、Node、插件版本分别记入发行清单 `components` 和构建记录。上游或插件更新也递增 Desktop 版本，首版通道为 `stable`。`--desktop-version` 可覆盖开发构建版本。

发行清单使用独立 Ed25519 离线钥。运营者在本机私有目录生成，限制 ACL 为本人，并加密离线备份。以下命令将私钥直接写入文件。

```powershell
openssl genpkey -algorithm ED25519 -out <私有目录>/desktop-private.pem
openssl pkey -in <私有目录>/desktop-private.pem -pubout -out <公钥目录>/desktop-public.pem
```

在 GitHub 仓库变量 `DESKTOP_RELEASE_PUBLIC_KEY` 配置公钥 PEM，`DESKTOP_PLATFORM_ORIGIN` 可配置首启平台 HTTPS origin。私钥始终留在本机私有目录。消息网络、DSH runtime 和插件市场使用各自的钥。

构建时公钥固定到包内 `auriga/runtime/release-public-key.txt`，参与逐文件摘要和包 ID。缺少公钥的开发包会拒绝更新。签名脚本要求包内公钥与签名私钥匹配，当前发行流程更换发行钥须人工重新安装并同步平台信任配置。

### CI 构建

正式包由 `.github/workflows/installer.yml` 在 `windows-latest` 构建。递增 Desktop 版本并合入 main 后，在对应提交打 `desktop-v<版本>` tag，或手动运行 Installer 工作流并选择这个 tag，填写发行序号、最低可升级版本。工作流检查源码提交属于 main。手动选择分支只能用于验证，其制品不能签名发布。PR 构建不嵌生产公钥，也不上传发行制品。

发行序号为严格递增正整数，默认采用工作流 run number。重跑或下架后发行仍须选择比已发布最高序号更大的值。tag 的版本后缀作为构建版本。

CI 制品包含完整 EXE、内部 ZIP、`desktop.sha256`、`desktop-release.unsigned.json` 和 `desktop-build.json`。构建记录包含源码 commit、Desktop 和各组件版本、制品 SHA-256、EXE SHA-256、包 ID、workflow 路径、run、event、ref、main 祖先检查结果，以及包内公钥 SPKI DER 的 SHA-256 指纹。工作流执行安装器单测、包校验和隔离安装/启动/卸载验证后上传制品。

### 审阅与离线签名

主控下载 CI 制品，先核对工作流来源、源码 commit、版本和 CI 记录，并用 `Get-FileHash -Algorithm SHA256` 核对完整 EXE 的摘要。将 EXE、未签名清单及构建记录放到签名机。

从 `clients/installer` 运行审阅命令。

```powershell
node scripts/sign-release.mjs --review-only manifest=<制品目录>/desktop-release.unsigned.json buildRecord=<制品目录>/desktop-build.json archive=<完整EXE> output=<输出目录>/desktop-release.json
```

脚本核对 EXE 与 CI 清单/记录，实际解包并验证包内文件和公钥指纹，输出版本、包摘要、上游组件、序号、有效期、workflow、ref、commit、公钥指纹和 `reviewSha256`，并保存 `<output>.review.json` 本地审阅检查点。审阅阶段无需私钥。来源必须是通过 main 祖先检查的 `desktop-v<版本>` tag 构建，否则拒签。构建记录仍须与 GitHub 对应运行人工核对，记录本身不是 CI 来源的加密证明。

核对输出与 CI 记录一致后，使用刚审阅的 `reviewSha256` 确认。

```powershell
node scripts/sign-release.mjs manifest=<制品目录>/desktop-release.unsigned.json buildRecord=<制品目录>/desktop-build.json archive=<完整EXE> output=<输出目录>/desktop-release.json keyFile=<私有目录>/desktop-private.pem --confirm-sha256=<reviewSha256>
```

确认摘要绑定完整未签名清单与构建记录。审阅后改变版本、摘要、说明、有效期等参数会被拒绝，须重新审阅。签名私钥推导出的公钥必须与 EXE 内固定公钥指纹相同。输出文件须尚不存在。签名成功后清理检查点。私钥及其路径不会出现在脚本输出里。

### 同包续期

自动更新清单默认有效 30 天。到期前可从原 tag 构建的已核对制品复制未签名清单，仅将 `sequence` 改成高于平台已见最高序号的新整数，将 `notAfter` 延长。保留原 EXE、构建记录、Desktop 版本、包 ID、SHA、大小和组件版本。重新执行上述 `--review-only` 和 `--confirm-sha256` 两步，再在管理台上传新签名清单和原 EXE。平台要求同版本的包身份相同，拒绝同版本替包；同包策略调整和续期都使用更高序号重新签名。

续期会成为新的上架记录并写发布审计。已安装该版本的客户端只记住新的序号，不重复安装。错过续期后，latest 与匿名包下载仍提供已上架发行，供新用户下载安装。自动更新客户端严格拒绝过期清单，运营者须以更高序号续期后才能恢复自动更新。

### 平台接线和发布

resource 服务需要以下配置。

- `AURIGA_RESOURCE_DESKTOP_DIRECTORY=/var/lib/auriga/desktop`，独立持久卷，由服务账号独占写入。
- `AURIGA_RESOURCE_DESKTOP_PUBLIC_KEY_FILE=/run/auriga/desktop-public.pem`，与 CI 构建相同的发行公钥，只读挂载。
- `AURIGA_RESOURCE_DESKTOP_PUBLISHER_TENANT_ID=<发行管理员租户UUID>`，固定公开发行来源。仅该租户内具有发布权限的管理会话可以管理，匿名请求无需选择租户。

卷须支持 OS 文件锁和原子 rename。插件市场对象存储上限为 512 MiB，Desktop 使用独立卷存放大包。发行卷与 resource 数据库须纳入备份。反向代理允许上传实际包大小，产品上限 4 GiB，并设置足够超时。签名清单放在 base64url `X-Desktop-Manifest` 头中，代理和服务端头上限至少 44 KiB。

管理台进入“运维 → 客户端版本” `/ops/desktop`，完成近期身份验证，选择签名清单和 EXE 发布。管理操作要求有效 ADMIN 会话、`resource.versions.publish` 和 step-up。平台验证签名、有效期、SHA、大小、版本和序号后发布。

发布和下架先原子持久化发行状态及待投递审计，再经 resource outbox 向统一审计链路投递。数据库收据防止重试产生重复事件，审计暂不可用时每 30 秒补送。统一审计页可按 `resource.desktop.publish` 或 `resource.desktop.withdraw` 查询。

### 下载、更新和撤回

云端登录首页显示版本、大小、发布时间、SHA-256 和 Windows 下载按钮。以下两个 GET 接口允许匿名访问，返回公开签名清单和 EXE，复用 edge 的按客户端 IP 限速。

- `/api/resource/v1/desktop/latest`
- `/api/resource/v1/desktop/packages/{sequence}`

edge 精确放行这两种路径的 GET。客户端也使用相同匿名接口，启动检查一次，此后每 4–8 小时抖动检查，可在 Auriga 设置中关闭可选更新提示或手动检查。关闭后仍按同一周期联网检查最低版本要求，强制更新不能关闭。下载仅使用首启绑定并验证的 origin，IP 模式 HTTP 的限制见下文。

用户点击更新后下载并校验暂存，须退出整个 Desktop/DSH 进程，启动器随后运行原有安装事务，下次启动进入新版。仅关闭浏览器页不足以退出 DSH。失败由安装事务还原旧版客户端，用户数据及第三方插件现状保留。下载采用 60 秒无数据的空闲超时，持续接收数据不受总时长限制。一次更新最多自动尝试三次，中断后通过单个 `Range: bytes=<已下载长度>-` 续传，服务端返回 200 时安全重下，拼接后重新验证完整 SHA。重试耗尽或进程退出后，下次用户操作从相同签名摘要的持久残片续传。进程被杀时残留锁记录 PID 和创建时间，下次启动在 DSH 启动前清理锁及暂存目录；卸载也清理残留。

### 从混合插件目录升级

首次迁移到安装级核心时，退出托盘和 DSH，再运行新版签名安装包，沿用原安装目录和数据目录。旧版应用内更新器只识别混合布局，应由新版安装器执行跨布局迁移。升级保留用户配置、会话、凭据和原有插件依赖，不要求预先下载业务插件。迁移成功后，手动回滚只接受安装级核心版本。

旧版可能在插件清单中留下 `auriga-dsh` 指向 `file:./.auriga/auriga-dsh.tgz` 的声明。新核心已随客户端安装。下次通过资源市场安装或更新插件时，桌面会在 DSH 插件管理器持有写锁期间移除这项旧声明，保留原归档、启用配置和业务插件。仅当桌面归属标记、包名、私有属性和声明均匹配时才处理。普通启动、读取目录和非市场安装不触发此操作。

对于可完整核对的单项目 v9 锁文件，桌面分别从旧核心和业务插件追踪依赖，只移除旧核心独占的记录。业务插件的版本、校验值和共用依赖仍由 pnpm 离线校验。遇到无法确认的依赖关系，桌面将原锁文件交给 pnpm。缺少所需缓存时安装仍会失败，请保留诊断信息，不要手动删锁文件或启用联网回退。包管理失败时 DSH 会恢复原清单和锁文件，不保证删除缓存和所有未启用的包文件。

上面的真实包管理器回归使用同一发行版的 pnpm、YAML 解析器和 DSH 插件管理器，检查旧版升级后缓存为空、保留已有业务依赖、无效包回滚、拒绝占用核心名、重装和卸载。测试仅加载组件，不会启动桌面工作台。设置 `INSTALLER_STAGE` 时，测试优先使用该构建目录的工具，忽略手动指定的工具路径。

托盘的“诊断客户端启动”可以检查发行核心是否可加载、业务插件清单是否可读。升级会在修改已有插件目录前创建快照，保留业务插件和配置。升级不会停用业务插件，也不会自动从旧快照恢复它们。需要停用插件时，请在工作台的插件管理中操作。

旧 Windows 脚本若使用 `-RecoverPluginProfile` 或运行时的 `--recover-plugin-profile` 请求停用插件，安装会在开始前返回 `desktop.plugin_recovery_removed`。确认要保留原有插件后，移除该参数再运行安装程序。安装包和运行时均接受显式关闭写法（例如 `--recover-plugin-profile false` 或 `--recover-plugin-profile=0`），安装包会在转交给原生安装器或 PowerShell 之前移除该选项和值。

设置页的更新操作等待后台完成下载、校验和排队，不套用普通状态读取的 15 秒超时；下载的空闲超时和校验规则仍由后台执行。默认冒烟失败时，启动器仅输出固定原因码 `desktop.smoke_failed`，不输出上游配置或错误详情。

下架当前记录后，登录首页和更新检查返回上一个仍上架的记录。续期会创建新记录，若要撤回某个坏包，应将该包的全部续期记录一并下架。已安装更高版本的客户端会拒绝未授权降级，管理台须以更高序号发布含精确 `rollbackFrom` 的签名回滚清单，或发布更高版本修复包。下架保留最高序号。同包重签使用新序号，调整策略可沿用仍有效的 `notAfter`，延长有效期时再更新该字段。第一代安装器需先人工安装一次带更新能力的包；0.1.3 起的包（含门户序号 106 的 0.1.3-e2e.2）已带更新器与发行公钥，可经应用内更新升级到带托盘的版本，无需重装。

隔离验证运行 `node --test test/update-e2e.test.mjs`，使用随机端口发布替身、真实 EXE、临时测试钥和安装事务，验证坏包拒绝、退出安装和数据保留。真实 DSH 宿主另按 `scripts/e2e.mjs` 验证。

# P1-E 集成状态

正常入口仍为 `bin/auriga-desktop.cmd`。启动器独立核验共享 Skill 的冻结 ledger、事务、回执、原始清单、归档及实际落盘字节，再持锁复核 revision 和字节后持久化高水位与激活许可。启动器单实例监督 DSH 子进程，记录 PID/创建时间和后代；撤销、最早租约截止、身份改变或回拨触发 `taskkill /T /F`，确认退出后隔离共享根并写停用回执。插件关闭或卸载不影响该监督。

C 正常持锁或在两次加锁间提交新 revision 时，E 有界退避重试，不把竞争当成信任失败。尚未激活且 current 为空时，缺公钥、陈旧信封或不认识的 ledger 只禁止共享，不阻止私有 Desktop 启动。K2 的 desiredState 存在时优先于 enabled。selectionRevision/generation 前进需要新的 prepared 证明和完整验签，不视为身份切换；回退拒绝。从 private_only 恢复共享先停机，在同一启动器 session 里自动重新拉起 DSH，并提示建议新建会话。

构建时以 `--resource-trust-json <可信公钥文件>` 固定独立的 release/revocation/downgrade Ed25519 公钥；文件按 `{release:{kid,publicKeySpkiBase64},revocation:{...},downgrade:{...}}` 提供，禁止测试钥用于部署。未固定资源公钥的包只能使用私有技能。构建同时带入冻结 JSON Schema，使用锁定上游 Ajv 完整校验。运行时不从插件、环境变量或制品读取公钥。

可信本机可运行 `node scripts/resource-keys/generate.mjs --out <仓库外的新目录> --kid-prefix <批次>`
生成平台私钥与公钥 JSON。平台仅部署 `platform/release.pk8`、`platform/revocation.pk8`，
`offline/downgrade.pk8` 留在离线受控介质。完整权限、只读挂载、properties 与轮换步骤见
[资源服务部署说明](../../services/resource/README.md#开发与现场资源签名初始化)。

Installer 的手动 workflow 输入 `resource_trust_json` 接受 `resource-roots.json` 文本或标准 base64，
仅传公钥。CI 将其写入临时文件并校验，随后以 `--resource-trust-json` 交给构建器。
留空时保持原行为。每次手动构建需要显式提供所需环境的根，标签触发仍沿用未提供输入的行为。
输入通过环境变量读取，JSON 内容不插入 shell 命令。
CI 日志与 `desktop-build.json.resourceTrustSha256` 记录包内 `resource-roots.json` 原字节 SHA-256，
可与生成器输出或本机文件摘要对比。未固定根时字段为 `null`。
手工改变 JSON 字段顺序或格式会影响文件摘要，核对时使用同一原字节文件。

构建器会拒绝 unified 向量的公开测试公钥，即使改换 kid 也不能作为部署根。启动时校验包内 runtime、公钥和配置的 manifest 摘要。相同 OS 用户仍可一并改写程序、manifest 或 guardian 数据；本实现没有服务账户或操作系统隔离，包内校验不能防御这种同用户主动篡改。Windows LastBootUpTime 也可能随系统校时变化而触发保守重验，不应当作不会变化的硬件开机编号。

每秒检查租约和轻量文件属性清单；文件、身份或代次变化时立即完整复核，稳定时最多每 30 秒完整复核一次，临近租约截止也复核。进程树每 15 秒枚举及停机前即时枚举；高水位只在变化时写入，时钟在完整核验时持久化。C 的已验证旧视图允许在新 prepared 集合等待切换期间保留，E 自有 authorized-ledger.json 只保存冻结格式的已授权账本，不能代替新集合的验签。

仅支持本地固定 NTFS 卷，拒绝网络盘、映射盘、UNC 与重解析路径。持久化以同目录临时文件、fsync、rename 为前提。已知陈旧锁必须在停止全部受管写者、复核 lockId 后回收；未知锁保留并失败封闭。进程崩溃后的下次启动先根据可信账本停止旧树并恢复隔离；高水位与停用证据放在独立 DSH_HOME，不随应用回滚删除。存在未隔离共享状态时禁止退回不带 guardian 的旧版本。

第 2 轮决定允许隔离后以 `private_only` 正常重启。原历史保留，也允许恢复旧会话；已载入旧上下文的影响是已知残余风险。guardian 崩溃至下次启动期间，DSH 可能继续运行。正常配置和预置技能均保留；本提交未经 NAS 部署，Linux 争锁、C 的真实安装联调及完整页面验收由 F 线执行。

本机 Windows 实测：先按 installer 锁在 `target/dsh` 安装隔离的 DSH，再在仓库根执行 `node clients/installer/scripts/guardian-real-dsh.mjs`；它只使用临时 DSH_HOME、随机端口，并在结束时停止自己的进程。缓存摘要目录内应有唯一匹配摘要的原字节文件；签名撤销表也以内容摘要缓存。prepared 内容位于 `staging/<transactionId>/<manifest.name>/`，applied 回执按 K 路径布局。C 只能在 E 许可的身份、代次和完整集合完全一致时切换 current，停用回执须先对账后才能重新申请共享。

## IP 模式 HTTP 更新的信任边界

域名模式仍只允许 HTTPS。HTTP 仅支持明确确认的内网或回环字面 IP：IPv4 为 RFC1918 私有网段和 127.0.0.0/8，IPv6 为 ULA（fc00::/7）和 ::1。公网 IP、域名、localhost、IPv4 映射 IPv6 和十进制等 IP 别名均拒绝，避免安装后无法登录。示例中的私有 IP 仅用于说明：

```powershell
node payload/auriga/runtime/cli.mjs install --payload payload --root <独立安装目录> --data-home <独立数据目录> --platform-origin http://192.168.2.10:8080 --platform-access-mode ip --confirm-platform-origin http://192.168.2.10:8080 # gitleaks:allow
```

构建器 build.mjs 也接受这三个参数作为安装配置。HTTPS 地址会规范化主机名、默认端口、末尾斜杠和路径，只保存 origin；拒绝带用户名或口令的地址。HTTP 地址和确认值先分别规范化后比较，允许末尾斜杠和默认端口，但拒绝路径、查询和片段。主机必须是上述私有或回环字面 IP。

首次绑定写入安装目录 desktop-origin.json。带明确确认参数重新安装时，安装器按本次确认结果重写该文件，不保留旧格式或多余字段。已有 HTTP 绑定缺少 ip 模式或确认标记时，必须使用上面的三个参数重新安装；不自动兼容或猜测同意，没有参数的重装会明确报错，客户端设置也会显示需要重新确认的提示。正常升级未带确认参数时保留已验证的绑定。Windows install.ps1 对应参数为 -PlatformOrigin、-PlatformAccessMode 和 -ConfirmPlatformOrigin。

更新的信任根始终是安装包内固定的发行 Ed25519 公钥，绝不从平台下载公钥。签名覆盖版本、序号、签发时间和包 SHA-256；客户端持久化已见最高版本、序号和签发时间，并拒绝版本回退、旧清单和篡改。下载完成先核对签名清单的包 SHA-256，再解包验证文件摘要和包 ID，最后执行安装事务及冒烟回滚。HTTP 仍会泄露下载元数据，也可被阻断；签名不能保证可用性或保密性。

首次下载的安装程序及公钥需要通过受信的独立渠道核验 SHA-256 或人工预置，不能把 HTTP 首次下载本身当作信任来源。门户 HTTP 下载入口可用不代表首次引导已经具备安全认证。

### Windows 升级等待与诊断

在客户端的「检查更新」中下载新版，保存工作后选择重启。更新由已安装的启动器执行。首次在线升到含优化的版本时，旧启动器仍可能等到历史清理完成。若旧版无法自动重启，先确认托盘和 DSH 已退出，再从受信来源获取该站点签发的完整安装包，按[旧版升级说明](#windows-旧版升级兼容性)核对并覆盖安装。

在工作台「设置」→「桌面更新」选择「立即重启并更新」后，侧栏和设置页会一起显示进度。本机启动器接受请求后，短暂断连时请保留页面等待。若只看到「正在确认」，请勿重复点击。页面只查询原地址的状态，连接恢复后自动核对运行版本，不会自动重发重启请求。若提示「请查看托盘」、原页面无法连接或工作台端口已变，请从系统托盘重新打开工作台，再核对版本。

安装器在切换版本前备份用户配置。提交两份版本指针并完成事务收尾后，只把过期版本和旧快照在原盘改名，保留当前版、回退版、已准备好的更新以及最近三份完整配置快照。新工作台运行后才逐项回收改名目录。退出时中断，下次成功启动继续。更新后磁盘空间可能稍晚释放，文件仍被占用时会保留下来重试。不要手工删除版本或备份目录。

诊断时分别记录点击重启、托盘退出、工作台恢复可用三个时间点。数据目录下的 `auriga/logs/desktop-update.log` 用 `operation=prepare` 和 `operation=apply` 区分准备和应用更新时的校验。各阶段的 `elapsedMs` 包括下载、校验、配置备份（`profile-backup`）、版本切换（`commit-pointers`）、历史改名（`history-retire`）与后台回收（`history-prune`）。总耗时包含子阶段，不能重复相加。`runtime-ready` 表示工作台运行时已启动，浏览器可用时间需另测。遇到 `EPERM` 时对照队列重命名的 `retrying` 和 `rename-complete`，确认实际等待和是否恢复。

工作台收到退出或重启更新的命令后，会断开与启动器的控制连接，结束仍在等回复的插件连接请求。Windows 启动器在本机连接准备和进程登记结束时就取消相应计时器，避免工作台刚打开就退出时还要等满 5 秒。启动器仍会等待工作台退出并检查清理结果。普通退出时等待工作台的上限为 5 秒，已批准的待安装更新为 20 秒。

托盘会区分停止超时、启动器异常退出和版本已切换但退出异常。若提示无法确认版本，先从开始菜单重新打开客户端核对版本，再决定是否重试。在托盘选择「打开日志目录」，查看 `desktop-launch.jsonl` 中的 `dsh_cleanup`，可核对旧工作台进程清理结果和耗时。Windows 仅在终止后仍观察到同一进程时短暂复核，进程仍在或无法可靠检查时中止更新。

旧版内置 PostgreSQL 首次从 `trust` 迁移到 `scram-sha-256` 时，Windows 写入认证规则后直接用新口令验证新连接，失败时可能重试。通过托盘「打开日志目录」，在 `desktop-tray.log` 中搜索 `auth-migration`，可查看阶段、验证结果和耗时。验证失败时保留数据和口令，不要删除数据目录或改回 `trust`。

### Windows 旧版升级兼容性

旧更新器通过清单签名和整包摘要检查后，仍可能在安装前遇到两种不兼容。

- 仅识别 `AURZIP01` 的更新器（如 0.1.9）读取带内嵌 ZIP 摘要的 `AURZIP02` 安装包时，会在解包前报 `invalid setup archive`。
- 仍按旧插件布局校验的更新器在解包后可能报 `desktop.package_invalid`。新版包 ID 将 `plugin.scope=installation` 纳入摘要，旧验证器无法验证。

确认是上述格式变化后，从受信来源取得完整安装包，用独立可信的发行清单核对版本、签名和整包 SHA-256。退出客户端，选择原安装目录覆盖安装，保留原数据目录和已有平台绑定。不要先卸载或关闭校验。摘要不符、签名失败或绑定不符时停止安装并联系管理员。完成后检查运行版本、原数据、平台绑定和再次检查更新的结果。

验收时从实际安装的上一稳定版发起在线更新，记录下载、安装和重启结果。完整安装器覆盖升级与旧更新器直接升级分别记录。

## Windows exe 安装向导

用户下载件：`AurigaDSH-Setup-<Desktop版本>.exe`。双击以当前用户权限运行（`asInvoker`），不自动请求管理员权限；安装向导支持 HiDPI：

1. 欢迎页：左侧品牌竖幅与版本信息；检测到已安装（HKCU 卸载登记的安装位置带 `.auriga-desktop-install` 标记）时说明“升级并保留配置、会话和登录信息”。
2. 许可协议与使用声明：展示 AGPL-3.0 / MIT / 商业许可、第三方运行时声明、管理员权限与系统变更说明、数据与签名更新安全声明及免责条款；需勾选“我已阅读并同意上述许可协议与使用声明”后方可继续。
3. 安装位置：新安装默认 `%LOCALAPPDATA%\Programs\AurigaDesktop`（也可选择可写的本地目录）；升级保留原位置。受保护的既有安装由管理员按组织策略维护，不自动提权或迁移。实时显示所需空间与目标盘可用空间，并展示独立用户数据目录。下一步前校验：完整本机路径、非盘根、非网络路径、空目录或我方安装、磁盘空间、写权限。
4. 附加任务：可选“创建桌面快捷方式”（默认勾选，升级沿用现有设置）、“开机时自动启动 Auriga DSH”；开始菜单快捷方式及卸载入口默认创建。
5. 准备安装：汇总展示安装模式、目标位置、用户数据目录、附加任务与预计所需磁盘空间，确认后开始安装。
6. 进度：分阶段显示步骤、百分比与实时操作明细——解包（按条目）、校验安装包、复制程序文件（按单元）、校验已复制文件、配置用户环境、启动自检、完成安装、快捷方式与登记。提交前任何阶段可取消：首次安装取消或失败后不留安装目录、数据目录、登记和快捷方式；升级取消或失败回到原版本。日志写 `%LOCALAPPDATA%\AurigaDesktop\logs\setup-<时间>.log`（令牌已遮蔽）。
7. 完成：勾选“立即启动 Auriga DSH”（默认勾选）时通过 `explorer.exe` 降权以标准用户权限启动托盘程序，避免日常托盘运行在管理员权限下。安装完成后，安装脚本为当前用户授予安装根目录与用户数据目录的维护权限（内置 Python 运行时目录保持独立只读防篡改 ACL），保证应用内更新与托盘设置可免提权正常工作。卸载时保留的用户数据在重装前会清除 profile 关键文件只读属性并探测 `cordis.yml` 可写，避免自检因旧 ACL/只读属性失败。

手动覆盖升级时，向导先创建并校验本次专用的暂存目录，再通过命名事件请求托盘退出（托盘停止 DSH 后释放单实例锁）。暂存失败时不停止旧客户端，也不修改现有安装；旧托盘无法配合退出时只清理本次新建的暂存目录。旧版无托盘的命令行窗口仍在运行时提示用户先关闭。应用内更新是另一条路径：由已安装的运行时校验发行清单签名和整包摘要，在安装目录内准备更新，不运行单文件 EXE 的自解包向导。
自动化安装用 `/VERYSILENT`。未显式给出 `-InstallDir` / `AURIGA_INSTALL_DIR` 时，先解析卸载登记或旧默认 `%ProgramFiles%\Auriga DSH` 既有安装，再回落到个人目录；升级沿用原安装根与数据目录。

“应用和功能”登记：显示名、版本、发布者、图标（`bin\auriga.ico`）、大小（KiB）、安装日期、卸载命令。
开始菜单建 `Auriga DSH` 与 `卸载 Auriga DSH` 两个快捷方式。

### 卸载

三个入口打开同一图形卸载程序：“应用和功能”（`bin\uninstall.ps1`）、开始菜单“卸载 Auriga DSH”、安装目录 `bin\uninstall.cmd`。
程序先复制到临时目录运行，确认框可勾选“同时删除用户数据”（默认保留）。随后请求托盘退出并等待 DSH、守护和子进程停止，显示进度，
删除所有版本、`bin`、快捷方式（`shell.json` 记录，含经自动更新后托盘补建的卸载快捷方式）、开机自启项和卸载登记，完成后提示。
选择删除数据只会同步清理该安装创建且仍有独占归属凭据的专用目录。预先存在、旧版缺少凭据、被其他安装复用、含外来内容或无法同步删除的数据会保留。
卸载先把已知程序文件移入本次独立的隔离目录。无法移入时卸载失败（`desktop.in_use`），可关闭占用程序再试。只有已移入的程序文件可通过本用户 RunOnce 在下次登录清理。
自动化卸载用 `bin\uninstall.ps1 -Quiet [-PurgeData]`。没有计划任务需要清理。

### 托盘程序

开始菜单入口仍是 `bin\auriga-desktop.cmd`；无参数时启动当前版本的 `auriga\tray\AurigaDesktop.exe`（带参数时保持原前台启动，供自动化与诊断）。
托盘按安装目录单实例（`Local\AurigaDesktop-<摘要>` 互斥体）；重复启动把“打开”请求交给已运行实例。托盘以 `cli.mjs launch --stdin-control -- --no-open --port 12721` 托管启动器；DSH Web UI 默认监听 `127.0.0.1:12721`（调用方已传 `--port` 时保留，不再改成上游默认 3080）。
stdin 一行 `stop` 或 stdin 关闭会通知 DSH 执行正常停止和持久化。超出宽限时间才强制清理进程树，该次停止不会应用排队更新。启动器在 stdout 输出不含令牌、身份和路径的 `@@auriga` 状态事件。

菜单：打开 Auriga、运行状态与版本、平台状态（已登录/未登录/不可达/未接入的具体原因码）、检查更新、立即更新（下载进度、可取消续传）、重启以完成更新、
设置（开机自启、自动检查更新、有更新时自动下载但安装前询问、平台地址）、打开日志目录（`<数据目录>\auriga\logs`，托盘日志 `desktop-tray.log`）、关于（Desktop 与 DSH/Node/插件/pnpm 版本）、退出。
发现新版本或下载完成时以气泡提示。默认由用户点“立即更新”，在批准重启安装前，托盘下载的更新保持待确认。

从开始菜单启动或在托盘选择“打开 Auriga”时，未登录会先打开壳认证的本机登录页。完成平台登录或选择跳过后打开 DSH 首页。选“本机登录”同样使用本地 DSH，由插件导航到 Auriga 面板。已登录或平台未接入时直接打开 DSH。开机自启只启动托盘与 DSH。
开机自启经 `bin/auriga-autostart.ps1` 按当时的版本指针分派。回退到无托盘的早期版本时暂停自启，仍可从开始菜单打开可见的控制台启动器。切回托盘版时恢复已保存的自启偏好。回退后仍使用支持归属校验的卸载入口。

### 旧启动器的就地更新

`cmd.exe` 在批处理命令返回后按原字节偏移重读已被替换的批处理文件。已发布 0.1.x 的 `auriga-desktop.cmd` 在偏移 244、`rollback.cmd` 在偏移 195 处续读，
因此新启动器在这两个偏移固定放置 `exit /b %ERRORLEVEL%`，前面用 `goto main` 跳过；新启动器的长命令都在同一行以 `& call exit /b %%ERRORLEVEL%%` 结束，以后不再重读文件。构建时把 `.cmd` 统一为 CRLF。

工具沿用 Windows 自带 .NET Framework C# 编译器与本仓库开源 WinForms 向导，
无需付费工具或额外下载。安装程序使用 `windows/sfx/app.manifest`（`asInvoker` + HiDPI），托盘程序独立使用 `windows/tray/app.manifest`（`asInvoker` + HiDPI）。
默认注入 `assets/brand/auriga-dsh.ico`；可用 `--installer-icon <ico>` 覆盖。
换图标须重新构建、计算摘要和离线签名。

CI 把 exe 作为 `make-release.mjs archive=` 输入，签名字段 `sha256`/`sizeBytes` 覆盖完整 exe。
zip 仅为内部诊断制品。latest JSON 字段结构不变，大小和摘要改指 exe，响应头
`X-Desktop-Filename` 返回文件名；下载响应 `Content-Disposition` 返回版本化 exe 文件名，支持 Range。
管理台选择 exe，服务端存储使用 exe 扩展名，不读取旧 zip 存储。
离线审阅从 exe 提取载荷验证包身份、公钥指纹和构建记录。
更新器先验签、下载并校验整个 exe 的 SHA，再读取内嵌 ZIP，绝不执行下载的 exe；
保留原有安装冒烟和失败回滚。旧更新器的格式限制见 [Windows 旧版升级兼容性](#windows-旧版升级兼容性)。

未购买或申请 Authenticode 证书。Ed25519 清单不能替代 Windows 发布者签名；
网络下载的未签名 exe 可能显示“Windows 已保护你的电脑”或“未知发布者”，具体受系统策略影响。
后续可选 Microsoft Artifact Signing：2026-11-15 核对官方 Basic 约 USD 9.99/月、5,000 次签名，
须先核对身份验证、地区资格及付费 Azure 订阅；或申请受信任 CA 证书，DigiCert 页面列出的
年订阅示例约 USD 696–972（配置不同，税费及密钥存储另核）。采购前须重新报价并经用户同意；
签名不保证立即获得 SmartScreen 信誉，企业策略也可能阻止运行未签名程序。
参考：[微软签名选项](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)、
[SmartScreen](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)、
[Artifact Signing 价格](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-change-sku)、
[DigiCert 订阅示例](https://www.digicert.com/signing/code-signing-certificates)。

## 桌面更新运营（清单 schema 2）

启动检查，之后每 4–8 小时随机检查一次。主界面与设置页均提示新版；点击更新后后台下载，刷新继续显示进度。
取消保留安装目录 `.desktop-resume` 的部分文件，重开后再次点击更新按 Range 续传。只复用相同签名 SHA 的字节。
包换版时删除旧残片，服务端不支持 Range 时安全重下。下载后重新确认发行仍未撤回，再排队；退出后安装并冒烟，失败自动恢复旧版客户端和受管配置，保留第三方插件现状。
下载完成和启动前的在线复核遇到网络错误、超时或服务暂不可用时，保留已验证包供下一次重试。明确返回 404、发行已被签名替代或包校验失败时清理缓存。
安装和回滚结果在下一次启动的状态中显示。安装器从不清理用户会话目录。

Windows 的 DSH 组件有时会在程序旁写入 `dsh-cua-windows.log`，导致旧目录的文件数量与发行清单不一致。同版重装或本机回退时，工作台停止后，安装器可将已登记版本中该固定位置的运行日志移到 `versions/<版本标识>.runtime-logs/`，再完整校验原目录。本机回退时如果原目录还有其他差异，会恢复日志并拒绝切换。归档日志与对应版本一起清理。

重装修复先校验新副本，在安装盘保留一份完整的原版本备份。请预留一个版本的空间，修复受保护的 Python 目录还需要该目录的临时副本。安装器保持启动器指向的版本目录可见，只替换有差异的文件。受保护的 Windows Python 目录如有损坏，会先在临时目录设置保护再整体换入。取消或启动检查失败时恢复原内容，已经归档的日志继续保留。在线更新遇到临时文件占用时，可用同一份完整解包文件重试。

启动时会根据事务记录完成清理或恢复。若原版已经缺少启动必需的文件、无法通过启动校验，请重新运行对应版本的正式安装包。绑定了站点信任的安装仍须先通过原有的站点校验。

在线更新的目标如果是本机当前或上一版本，后台保留更新包，清理临时解包文件，等工作台退出后再验包和切换。其他目标仍可提前准备版本目录。

`make-release.mjs` / `sign-release.mjs` 新增 `channel=stable|beta`、`rolloutPercentage=0..100`（默认100）、
`rollbackFrom=<精确来源版本>`（默认null）。这些字段与 `minimumVersion` 都属于离线签名，管理台不会修改签名后内容或持有发行私钥。
管理台上传签好的清单和 exe，预览并展示渠道、最低可用版本、灰度与回滚来源；调整策略需同包更高 sequence 重签发布。
客户端低于 minimumVersion 时强制提示、停用 Auriga 平台操作，不能关检查或切渠道绕过；强制更新不受灰度限制。
原生 DSH 的本地用户数据始终保留。灰度按本机随机安装 ID 与发行序号稳定分桶，不上传设备标识。

正式和测试渠道通过 `GET /api/resource/v1/desktop/latest?channel=stable|beta` 隔离，未传为正式。
防回退的最高版本、序号和签发时间按渠道保存。只有接受的更新或已安装版本的清单才推进水位，未命中灰度或已关闭的可选更新不推进。
无签名的 HTTP 响应只能阻断可用性，不能授权安装、变更最低版本或回滚。
实际降级只能由更高 sequence 的新签名授权，rollbackFrom 必须与受影响客户端的已装版本完全一致。
若客户端已接受来源高版本但尚未安装，或安装后冒烟失败回滚，也允许 rollbackFrom 精确匹配该渠道已接受最高版本的替代发行，
但替代版本不得低于本机实际已装版本；从未安装高版本的客户端不必先安装故障版才能恢复。
管理台发布时还校验它等于该渠道上一发行版本，操作记入 rollback 审计。撤回保留账本及最高序号，撤回后包不可下载。
过期清单仍可用于新用户匿名下载，客户端自动更新须等待更高序号的有效续期清单。

schema 1 清单仍可验签，用于先发一版包含本更新器的过渡包。既有旧更新器仅识别 schema 1，
运营者应先以 schema 1 发布过渡版本，再发布 schema 2 策略，不能让尚未升级的旧更新器直接解析 schema 2。
CI 对应 `release_schema=1`。桥接版的 `minimumVersion` 必须不高于目标旧客户端版本，否则旧更新器会拒收桥接版。
离线签名 CLI 的审阅摘要包含渠道/灰度/最低版本/回滚来源，确认摘要后才签名。
