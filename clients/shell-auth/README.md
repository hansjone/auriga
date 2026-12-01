# Desktop 认证 broker

本目录由 C 维护。`build.mjs` 生成同一个自包含制品，含 Windows helper、冻结 schema、锁定 Ajv 闭包、NATS/WSS 与验签代码闭包，以及逐文件 SHA-256 清单。Desktop 放在 `auriga/shell-auth/`，独立插件由 D 负责引用及打包。网络闭包复用仓库现有协议实现，运行时无需插件源码目录；未增加或升级依赖。

**Desktop 以 Windows 为首发；`feat/linux-desktop-client` 正在补齐 Linux。** Linux 使用 Unix 套接字 IPC（能力令牌 + 受控子进程 `/proc` 校验）与目录内 AES-GCM 凭据封存（0600 密钥文件）；完整托盘与受管 Python 仍在推进。未就绪时平台认证仍失败关闭并保留本地 DSH。

`startDesktopAuth({root,dataHome})` 读取安装级 `desktop-origin.json`，启动本用户 broker、随机端口控制页及 OS IPC。平台未配置或 helper 不可用时保留本地 DSH。设备登录只打开 HTTPS 门户 `/device`，不创建云端实例。控制页同步显示本窗口尝试的用户码、期限和人工核对提示；其他窗口及插件快照不接收该尝试。设备码及平台令牌始终留在 broker。取消、跳过、完成和超时清除用户码；之后可重新登录。退出后仅附加减少自动行为的 `mode=manual`，不自动填码或批准设备。

Windows helper 使用当前 SID 的命名管道 DACL、禁远程标志、真实客户端 SID、受控子进程及其启动时刻和随机能力准入，每条请求和存活检查重核受控进程。客户端以 Identification 级别连接，并在发送能力前核实服务端 PID 的用户 SID 与本 helper 路径；服务端首实例独占管道名。能力经 DSH 的继承 fd3 交给插件后端，不写 argv、env、配置或页面。D 从 fd3 读取首行描述符后调用 `connectIpc(descriptor)`，可用 `call`、`subscribe`、`hostContext`、`enterprise`、`streamCommand` 和 `subscribeStream`。IPC 断开或订阅返回 null 时必须立即停用平台能力。真实跨用户账号拒绝尚未验收。

`hostContext(message)` 接收 K2 的 `ShellAuthHostContextCommand`，返回完整 `ShellAuthHostContextResult`。D 从可信宿主回调先登记 session，再登记携带父句柄的 tool；不能把模型或 skill 输入当宿主来源。owner 为 broker 按真实连接生成的 UUID，句柄不能跨连接使用。上下文最长 600 秒且不超过认证/来源期限；撤销 session 会撤其 tool 并关闭关联流。请求必须带当前 epoch/revision 和最多 30 秒的期限；相同请求不续期，时钟回拨不能恢复已到期请求。每连接最多保留 512 个未过期请求，到期自动释放，不累计历史请求总数。

`enterprise(message)` 接收 `ShellAuthHostCredentialsRequest`，返回完整 `ShellAuthHostCredentialsResult`，不再支持无上下文读取。D 先核本人任务能力和 raw/outbound scope，再提交当前句柄。C 每次向 IAM 读取权威当前凭据，校验来源绑定及 credentialVersion；相同 requestId 也重读。`allowRawAgentToken` 从受信安装配置实时读取，缺省 true，读取失败关闭 raw；提交前再次检查，outbound 不受该开关影响。凭据不缓存、广播或落盘；D 只将其用于对应本人 handler。版本更新不改变认证来源代次。

Desktop 工具调用按客户端当前已验证的登录账号读取凭据，通过 raw 权限和当前宿主工具句柄提供 `DSH_AURIGA_ID`（原样工号）和 `DSH_AURIGA_TOKEN`（UAC 上游令牌）。扫码或 SSO 完成且设备与来源会话已绑定后可用。令牌续期或到期重登后，当前会话和旧会话的下一次调用都读取当前凭据。已经启动的任务可以用自己的 `agent-credentials` 接口刷新。退出、撤销或重新登录后，原登录产生的任务能力失效。关闭 raw 后停止提供原始工号和令牌，授权的代发请求仍可用。仅本机 UAC 与平台账号分别认证。单独登录本机 UAC 不授予平台任务凭据。普通云端托管文件连接和多人共享实例沿各自原有准入。

正在运行的子进程保留它的启动环境。需要当前值时，用已有本人任务能力调用 `/dsh-team/agent-credentials`，例如用 `uds_skill_auth.resolve(apply_env_aliases=False)` 取得 `empNo`、`token`，在进程内直接使用。能力到期、退出或任务结束后调用失败；需要实时授权时优先使用 `request()` 代发。验收可在合成 UAC 测试账号下比较两次新任务与一个运行中任务的读取结果，仅报告是否一致，无需打印任何工号或令牌。

`Broker` 负责 epoch/revision、请求 ID 幂等、设备轮询、取消归属、晚结果撤销、立即本地退出、DPAPI 撤销队列和刷新单飞。页面只开放冻结的 snapshot/open_login/cancel_login/skip_login，不能读取凭据。控制页用 30 秒一次性票据和 15 分钟内存双令牌保护；每次 POST 同时核对 `X-Auriga-Shell-Nonce` 与交换时的 clientNonce，页面仅在内存保存它们；刷新需重新从启动器打开。启动时已认证则不自动弹出控制页。

安装器中，认证尚未就绪或 unreachable 只暂停平台请求，不因这些状态清除现有共享视图或重启 DSH。主动退出、撤销和已认证身份变化仍停用共享视图并要求新 DSH 会话。资源本身的签名、租约及撤销验证独立保留，离线不会绕过这些门禁。

固定 JSON 代理直接读取 AUTH-K 操作清单，校验请求及响应，按 audience 内部取票、按操作白名单转发头，重核身份和期限后才交结果，不自动重放写请求。SSE、流额度控制和上传引用已实现。上传存于本用户私有目录，每块 fsync 后应答，结束核摘要，消费后删除。

Team 的 session 句柄依次执行 node register、bind，C 保存远端返回的 endpoint/binding；工具只接受同会话的 tool 句柄，由 C 构造 SessionMeta。输入中的 endpoint/binding/hostSession 只能作为权威记录的断言。MCP 初始化、工具调用和原始响应流保持现有协议。

网络安装信息通过受信配置的 `network: {realm,wssUrl,roots}` 提供。每连接 owner 的多个会话复用一条 NATS/WSS 链路，并发 open 合并；票据、subject 和平台凭据不交插件。上行仅接受冻结帧，下行校验根签名清单及公告、响应签名、连接 nonce/epoch/请求关联和 FETCH 页成员；原始字节经有界流转交。信任水位由同一设备的单写者持久保存。网络 submit 只接受当前宿主会话、已验签且未过期的 source GET 观察；创建回执不授予发送许可。撤销先停发，晚到观察不能恢复已停来源。连接过期、身份改变或宿主断线后关闭，业务写操作不自动重放。

随 Desktop 安装器导出诊断：

```text
auriga-desktop.cmd diagnostics export --output <目录> --tenant <UUID> --provider <UUID>
```

使用随包 Node，默认两小时、最大 24 小时。仅读取固定本地 broker/插件日志，使用与落盘相同的正向脱敏投影；不含 journal、vault、资源或完整环境。配置仅投影本地生效布尔值，调度信息仅取已脱敏日志，并标明 IAM 配置/调度材料是否可用。ZIP 清单含摘要和缺源；IAM/audit/ops/Loki 未接时明确 partial=true、退出码 3，不声称服务器观测链已验收。重解析路径拒绝，临时目录用户独享，原子发布且不覆盖。

工作树根目录验证：

```powershell
node --test clients/shell-auth/test/*.test.mjs
node node_modules/eslint/bin/eslint.js --config clients/shell-auth/eslint.config.mjs clients/shell-auth
node node_modules/prettier/bin/prettier.cjs --check clients/shell-auth
$f=Get-ChildItem clients/shell-auth -Filter '*.mjs' | Where-Object {$_.Name -ne 'network-core.mjs'} | Select-Object -ExpandProperty FullName
node node_modules/typescript/bin/tsc --allowJs --checkJs --noEmit --target es2024 --module nodenext --types node --skipLibCheck @f
node node_modules/typescript/bin/tsc -p clients/dsh-plugin/tsconfig.json --noEmit
node --test clients/installer/test/*.test.mjs
node clients/shell-auth/build.mjs clients/shell-auth/target/<空目录>
```

`network-core.mjs` 仅重导出现有 D 项目代码，由 D 项目 tsconfig 检查其实现，并由制品构建核实闭包。测试用运行时生成密钥和合成身份。已覆盖真实 Windows DPAPI/ACL/管道、K2 凭据与句柄、真实 NATS/WSS、用户码页面行为、独立打包后的签名设备流和凭据恢复；安装器另测随包 Node 的诊断命令。替身与页面组件测试不能代替正式 Desktop 启动器、门户 SSO/扫码及真实 DSH 的跨线正常入口验收，由主控串行安排。

AUTH-K3 发布接线：先 `node clients/shell-auth/build.mjs dist/broker` 构建一次。
插件打包传 `--broker-artifact dist/broker`，Desktop 从 clients/installer 执行时传 `--broker-artifact ../../dist/broker --plugin-tgz <本次插件tgz>`。
缺制品不再重新编译。完整契约及 D 接续见 `contracts/plugin/shell-auth-control.md` 的 AUTH-K3 节。

## 概览内平台登录

插件概览和原生登录入口使用 `inline_login`，默认显示平台 UAC 二维码，可切换团队账号或应急账号；后续步骤由 `inline_advance` 推进。平台 cookie、PKCE verifier、设备码和 OAuth 凭据仅留在 broker；页面只收到当前公开扫码/表单步骤，不打开外部浏览器。UAC 继续遵循门户的 MFA 策略，账号登录保留内置验证要求。

本机 UAC 有效时，桌面后台使用可信插件后端提供的当期凭据关联平台。平台暂时不可达或限流时，自动重试间隔逐步增加至五分钟。兑换前登录交易明确到期时重新申请交易。平台明确因上游复验不可达终止旧会话时，旧凭据立即停用；后台只为相同工号重新走完整平台校验。退出、明确撤销、含义不明的无效授权和兑换结果未知仍保留人工重新连接入口。平台错误详情显示预定义错误码和关联号，日志记录允许列出的错误码及状态。

平台登记两个公共客户端。`clientId` 默认 `auriga-dsh`，使用标准设备流且 `nativeConnect=false`。`nativeClientId` 默认 `auriga-dsh-native`，用于概览内登录且 `nativeConnect=true`。两者均支持设备兑换、刷新和 `auriga.connect`，分别保留各自凭据归属。旧会话的刷新、预填码入口继续使用标准客户端。公开 compose 和 bootstrap 已包含两项登记，NAS 更新时补原生客户端登记即可。完整边界见 `contracts/plugin/shell-auth-control.md`。
