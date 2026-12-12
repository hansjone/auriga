# Windows 强制代理组件

本目录提供 x64 WFP 驱动源码、只读探测器和隔离虚拟机验证入口。桌面安装包只携带探测器。驱动须单独构建、签名、经管理员审核后安装。未安装或探测失败时拒绝启动强制模式。本版是供验证的候选实现，尚无专用虚拟机或现场验收结果。

## 范围

- 父进程打开设备文件，为下一次启动登记一次性随机标识和本地分流端口。标识绑定创建者进程对象，只有第一个参数准确携带标识的子进程会消费它。驱动不接收指定任意 PID 的操作。
- 内核创建通知在运行用户代码前登记进程及直接派生的后代。独立启动同一份 Node 不会因此入组。入口预加载模块核对内核登记，保留原进程 PID、命令参数和 IPC。
- [WFP ALE](https://learn.microsoft.com/windows/win32/fwp/ale-layers) 在 IPv4 和 IPv6 的连接及接收层对受管实例作出判定。仅允许连接本机分流器的 TCP 端口，以及来自回环的 TCP 入站。UDP 和其他直接网络连接被拒绝。代理协议、合法目标和应用授权由桌面分流器检查。系统浏览器和托盘继续由受管范围外的父壳启动。
- 关闭登记句柄会取消后代建立新连接的权限。进程退出时按 PID 和进程对象同时匹配清理。驱动不支持热卸载，WFP 会话使用动态规则。卸载独立组件需按管理员流程停止新启动并重启，确认动态规则和设备消失。
- 依赖 Windows 10 2004 及以上的内核 API，要求基础筛选引擎可用。驱动不修改系统 DNS、默认路由或系统代理。

## 构建与验证

在 Windows x64 的 Visual Studio 2022 C++ Build Tools、10.0.26100 系列 SDK 与 [WDK](https://learn.microsoft.com/windows-hardware/drivers/download-the-wdk) 环境中，从仓库根运行以下命令。若 SDK 与 WDK 分开部署，向脚本传入 `-WdkRoot` 指向包含 Include 和 Lib 的目录。

```powershell
.\clients\installer\windows\strict-proxy\driver\build.ps1
node --test clients/installer/test/strict-windows.test.mjs
```

脚本首先运行用户态纯策略断言，再输出未签名的 `clients/installer/target/strict-windows/AurigaStrictProxyV1.sys`，不注册服务或加载驱动。日常客户端构建只运行 `build.mjs` 提供的 C# 编译函数，使用原有 .NET Framework 4 工具链。

仅在具有快照的独立测试虚拟机中，由管理员完成签名驱动的受控部署后，再以普通用户运行下列命令。每次使用本地随机端口，测试受管 Node、后代、同一父进程另外启动的相同 Node、IPC 与浏览器回环访问。不访问外部网络。

```powershell
node clients/installer/windows/strict-proxy/verify-vm.mjs --isolated-vm
```

### 正式启用前的验证边界

在测试网络进一步验证双栈外联、代理失效与恢复、DSH 重启、进程号复用、浏览器登录与升级、现有 VPN 和安全工具兼容。以代理计数、目标计数、主机网络记录交叉确认。比较非受管应用在启用前后及卸载后的行为。

ALE 仅能据拥有连接的进程进行判断。系统 DNS 客户端等共享服务的代发、无进程归属的连接和已经打开的套接字未由这项判定证明。应以独立测试 DNS 与禁用缓存的随机测试名验证服务代发。基础筛选引擎状态改变或过滤规则被撤销后，驱动拒绝新登记，存量进程在过滤层不可用期间的行为尚待专项验证。不能据纯策略断言或回环验证宣称所有出站已被接管。
