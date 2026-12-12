# Windows 强制代理组件

**本版 Windows 强制模式不可启用。** 生产入口固定报告不可用并拒绝启动强制模式。环境变量、命令行和预览驱动均不能开启此功能。基础筛选引擎中断期间的连续管控及共享 DNS 服务代发尚未验收。普通安装包不含探测助手、驱动或验证脚本。以下 V2 原型仅供源码树中的隔离虚拟机验证，不能通过桌面客户端调用。

## 范围

- 父进程打开设备文件，为下一次启动登记一次性随机标识、本机分流端口和本会话 DSH 端口。两个端口必须有效且互不相同。标识绑定创建者进程对象，只有第一个参数准确携带标识的子进程会消费它。驱动不接收指定任意 PID 的操作。
- 内核创建通知在运行用户代码前登记进程及直接派生的后代。独立启动同一份 Node 不会因此入组。入口预加载模块核对进程归属和本次登记，保留原进程 PID、命令参数和 IPC。继承预加载参数的 `fork` 子进程也须属于同一登记。
- [WFP ALE](https://learn.microsoft.com/windows/win32/fwp/ale-layers) 在 IPv4 和 IPv6 的连接及接收层对受管实例作出判定。受管进程只可通过 TCP 连接 `127.0.0.1` 上的分流端口及本会话 DSH 服务。仅 DSH 主进程的该端口可接收入站回环 TCP。UDP 和其他直接网络连接被拒绝。代理协议、合法目标和应用授权由桌面分流器检查。系统浏览器和托盘继续由受管范围外的父壳启动。
- `DSH_TEAM_BASE` 对应 `http://127.0.0.1:<DSH 端口>/dsh-team`。仅当观察到本次登记的 DSH 主进程监听匹配的回环地址和端口时，才允许连接该服务。按传输端点句柄跟踪关闭事件，关闭或主进程退出时撤回这项许可。该规则约束地址及端口，路径和请求授权仍由 DSH 检查。
- 关闭登记句柄会取消后代建立新连接的权限。进程退出时按 PID 和进程对象同时匹配清理。驱动不支持热卸载，WFP 会话使用动态规则。卸载独立组件需按管理员流程停止新启动并重启，确认动态规则和设备消失。
- 依赖 Windows 10 2004 及以上的内核 API，要求基础筛选引擎可用。驱动不修改系统 DNS、默认路由或系统代理。

## 构建与验证

在 Windows x64 的 Visual Studio 2022 C++ Build Tools、10.0.26100 系列 SDK 与 [WDK](https://learn.microsoft.com/windows-hardware/drivers/download-the-wdk) 环境中，从仓库根运行以下命令。若 SDK 与 WDK 分开部署，向脚本传入 `-WdkRoot` 指向包含 Include 和 Lib 的目录。

```powershell
.\clients\installer\windows\strict-proxy\driver\build.ps1
node --test clients/installer/test/strict-windows.test.mjs
```

脚本首先运行用户态纯策略断言，再输出未签名的 `clients/installer/target/strict-windows/AurigaStrictProxyV2.sys`，不注册服务或加载驱动。日常客户端构建不调用验证工具。独立 Node 测试调用 `build.mjs` 中的 `compileWindowsGuard`，使用 .NET Framework 4 编译 C# 探测助手，并在临时目录验证协议。助手仅接受 `probe-v2`，要求 `AurigaStrictProxyV2` 设备返回版本 2。缺失设备、旧版本或探测失败均禁止启动候选会话。

仅在具有快照的独立测试虚拟机中，由管理员完成签名驱动的受控部署后，再以普通用户运行下列命令。脚本在 `clients/installer/target/strict-windows/vm` 下单独编译并运行探测助手。它使用随机本机端口模拟分流器、DSH 与浏览器，测试受管 Node、`spawn` 和 `fork` 后代、同一父进程另行启动的相同 Node、IPC、回环 TCP 与 UDP。脚本检查本会话企业技能请求能到达模拟服务，关闭服务并由其他进程重新占用该端口后，受管连接应被拒绝。脚本不访问外部网络。

```powershell
node clients/installer/windows/strict-proxy/verify-vm.mjs --isolated-vm
```

### 正式启用前的验证边界

在测试网络进一步验证双栈外联、代理失效与恢复、DSH 重启、进程号复用、浏览器登录与升级、现有 VPN 和安全工具兼容。以代理计数、目标计数、主机网络记录交叉确认。比较非受管应用在启用前后及卸载后的行为。

ALE 仅能据拥有连接的进程进行判断。系统 DNS 客户端等共享服务的代发、无进程归属的连接和已经打开的套接字未由这项判定证明。应以独立测试 DNS 与禁用缓存的随机测试名验证服务代发。基础筛选引擎状态改变或过滤规则被撤销后，驱动拒绝新登记，存量进程在过滤层不可用期间的行为尚待专项验证。进程定时自检无法保证中断期间持续阻断。还须在目标系统确认监听、关闭事件携带的端点元数据、关闭与端口复用时序和真实企业技能请求。不能据纯策略断言或回环验证宣称所有出站已被接管。
