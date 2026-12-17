# 独享 Linux DSH 客户端启动配方

独享实例从签名 Linux 安装镜像加载标准 `@deepseek-ai/dsh-base` 和 `@deepseek-ai/dsh-web-app`，沿用原生预设、工作区、会话、模型界面和插件管理界面。[dedicated-runtime-profile.example.yml](./dedicated-runtime-profile.example.yml) 保留为已批准的宿主配置与资源校验输入。启动器用其中的监听、目录、持久存储和沙箱配置约束标准客户端，并挂载同包的 `file:///opt/auriga-dsh/src/dedicated/plugin.js` 接入平台身份。系统角色与普通独享复用此启动入口，由平台分别授权。

公开解析代码位于 [profile-resolution.js](../../clients/dsh-plugin/src/dedicated/profile-resolution.js)。Node C 消费批准包内这个固定文件，无需新增 package export，也不能从 YAML 传 resolver。

## 源码安装时供入批准配方

新安装沿原 `scripts/shared-install.sh` 同时供应两份分别批准的完整 profile：

```sh
sh deploy/nas/scripts/shared-install.sh \
  --profile-file /approved/shared.yml --profile-sha256 "$SHARED_PROFILE_SHA256" \
  --dedicated-profile-file /approved/dedicated.yml --dedicated-profile-sha256 "$DEDICATED_PROFILE_SHA256" \
  --model auriga --expected-base-sha256 "$ORIGINAL_RECEIPT_SHA256" \
  --team-only
```

已有公司 adapter 的安装仍沿原 `--adapter-file/--adapter-sha256`，与 `--team-only` 互斥。DED 两参数必须成对，来源为 root-owned 普通单链接0644文件、可信父目录且 SHA256 匹配；安装端调用与 Agent 启动同一完整 DED validator，拒共享 profile、残缺基线、任意加载器或超限输入。不要把文件放入原 sealed materials，也不要直接编辑 Agent 配置。

原 stage 将批准字节存为 `public/dedicated-profile.yml`，其摘要同时纳入 Version1 receipt 的可选 `dedicatedProfile` 与原闭合 `files` 摘要；commit 后保持同一不可变 generation。原 role projection 仅向 Agent 投影 UID0/GID0、0444 的 `agent/dedicated-profile.yml`，并给原 `sharedDshRuntime.dedicatedProfileFile` 设置 `/etc/auriga/shared-runtime/dedicated-profile.yml`。正常恢复、重新 render 和签名 runtime 升级均重读同一批准来源；Host 不挂 source、平台私钥或 Agent 安装秘密。

未供应这对参数时，原 shared-only Version1 receipt 字节和投影不变，DED 仍明确不可用。已 committed 的 shared-only 安装不能通过再次 stage、删除收据或手改 sealed 文件隐式增加 DED；本入口不实现安装授权升级，也不重置 pool、凭据或 runtime 高水位。本次面向同时批准两份配方的新安装。配方默认模型须与安装批准的模型路由一致；本安装成功不等于真实 Host、资源市场或正常页面验收通过。

## 固定文件和持久目录

- `/opt/dsh/package.json`：只读 SDK 安装锚，对应正式套件 `payload/upstream/app`。
- `/opt/auriga-dsh`：只读 Auriga 插件；唯一 dedicated file URL 同公开 `./dedicated` export 目标，ClientModuleRegistry 能由此发现同包 `dsh.client`。裸 `auriga-dsh/dedicated` 不具备这个元数据发现效果。
- `/opt/auriga-tools/pnpm`：只读工具目录，对应正式套件 `payload/tools/pnpm`；真实 CLI 为 `node_modules/pnpm/bin/pnpm.cjs`，不在 upstream/app/node_modules。
- `/home/dsh/.host`：现有硬配额 home。工作目录 `/home/dsh/.host/workspace`，DSH home `/home/dsh/.host/.dsh`，私有 agents 根 `/home/dsh/.host/.agents`，可写持久 profile `/home/dsh/.host/.dsh/profiles/auriga-dedicated`。
- session、storage、profile、pnpm store/cache 与既有资源状态均写入该 quota home。SDK、Auriga、工具、Node 已验资源缓存保持只读。

profileContext 固定 name=`auriga-dedicated`、dir=上述 profile、installAnchor=`/opt/dsh/package.json`、patchPath=`<profile>/cordis.patch.yml`、home=`/home/dsh/.host/.dsh`、cwd=`/home/dsh/.host/workspace`。Node 控制启动环境和路径，清除可变 `DSH_BUNDLED_SKILL_DIR`。启动器用 `overlayPaths` 引用已校验的宿主配置，原生设置编辑器重载时复用同一份叠层。SDK 锚和 owner 由 Node 确定。

`profileContext.packageManager` 使用安装侧已校验的 `process.execPath`，参数固定为：

```js
{
  command: process.execPath,
  args: [
    '/opt/auriga-tools/pnpm/node_modules/pnpm/bin/pnpm.cjs',
    '--offline', '--ignore-scripts',
    '--store-dir', '/home/dsh/.host/.dsh/pnpm-store',
  ],
  env: {
    COREPACK_ENABLE_NETWORK: '0',
    PNPM_HOME: '/home/dsh/.host/.dsh/pnpm-home',
    XDG_CACHE_HOME: '/home/dsh/.host/.cache',
  },
}
```

该对象由 Node 安装代码构造，不能来自 browser/YAML 命令字段；Node 必须先校验运行中 Node executable 和 pnpm CLI 的只读安装映射。它沿现有资源归档契约：所有依赖须已完整 bundled，所有根及捆绑 package.json 禁止 lifecycle scripts，peer 仅批准 SDK。`--offline/--ignore-scripts` 不新增用户操作；缺依赖、工具或脚本要求明确失败，不临时联网下载。真实 pnpm 安装进程仍须由主控/Node 集成验收，本配方纯测试不代替它。

## 启动、公开叠层与精确入口

Node 创建 quota 目录并验证文件归属，调用 SDK 的 `initProfile`，将 `@deepseek-ai/dsh-official-bundles` 公开导出的 `PROFILE_TEMPLATES.web.bundles` 写入原生 profile 的 bundle 配置。既有 profile 通过 `writeProfileBundles` 补齐标准 bundle，保留已批准的资源 bundle。准备阶段核验选中的资源、依赖与用户层。启动阶段调用 `loadProfileDirectory`，确认没有 `skippedBundles`，用 `readProfilePatches` 合成标准客户端、原生设置和宿主叠层，再由同一 SDK 启动。

原生预设从镜像只读安装树解析，包括标准模式、创造模式及分组中的依赖。浏览器经已鉴权的实例入口连接，无头部署关闭自动打开浏览器、HMR 和产品遥测。资源与部署配置变更由 Node 受控排空重启。原生偏好由 DSH 设置编辑器保存并重载。

总部管理员和用户独享的实例所有者均使用 DSH 原生设置配置模型、预设与工作区。自定义模型可填写供应商 HTTPS 地址、协议、模型 ID 与供应商 Key。Key 由该实例的原生凭据存储管理。总部和桌面的消息网络身份独立登记。启用标准部署出站代理时，独享进程通过该代理连接公网供应商，并使用原生 TLS 验证。

总部启动就绪以前，必须能读取默认 Agent 预设并通过 DSH 的激活诊断。镜像版本变更时，在现有受控验收环境从管理台进入总部，核对 Auriga 首页、默认工作区、原生设置和预设列表，并实际用默认预设新建会话。只有这些正常入口通过才能推广该版本。消息网络验收还需要分别核对桌面与总部收到的正文和对应回执。

`PluginPackages` 来自同 SDK 的公开 app-boot。它负责已验证 profile 依赖及其内部 SDK/携带依赖的正常解析；它不会让 SDK root 能解析另一个 profile 下新装的裸根包。因此资源新增行也必须精确解析成它自己的公开模块 file URL，不能仅设置 boot 第五 SDK 锚。

`approvedRows` 精确形状为 `[{id, packageName, specifier, version}]`，只能由 Node 从当前签名资源 manifest、已验证包/patch 字节及当前已选 bundle 行导出，不能把最终用户 YAML 自报的路径变成 approval。`resolveDedicatedResourceProfile` 会：

1. 核基线行全部仍在且逐项未改，拒第二个 SDK/Auriga provider。
2. 仅从固定可写 profile 的 node_modules 通过公开 `createRequire.resolve` 解析批准包名/子路径，核实际最近 manifest 的 name/version，realpath 必须留在该 profile 安装树内。
3. 拒未知行、版本/别包失配、SDK 替换、路径越界、任意 file URL、可执行 YAML 和未支持 group。已有 file URL 也必须精确等于当前批准 public module 的解析结果。

当前支持 flat literal 资源行；嵌套 group 或要覆盖基线的 bundle 明确拒绝。本函数不负责补齐 Node 的签名、租约、高水位、实际下载/安装字节或 W 归属权威。正常资源生命周期仍按原 Host receipt：PluginManager install/enable/remove 与实际 active entryId 观察；无 HMR 时报告 restart-required，新进程再读已启用 bundle、实际 active 后才 ready。

## 摘要与基线边界

`DEDICATED_BASELINE_DIGEST` 封存模板顺序、93 个 SDK 模块、专用 Auriga 入口、固定配置与唯一路径。仅 Node 受信 renderer 可替换 listener host/port、平台默认 model、pool UUID 对应的 dedicated-host.json。代码把这几项规范化为模板值后比较摘要；此模板摘要不能代替实际 binding 或启动配置摘要。Node 还须为实际 resolved 配置、已验证资源 view/intent 和本次完整 binding 分别保精确摘要及前后围栏。

`assertDedicatedBaselinePreserved` 保护准备阶段的固定输入。Node 继续核准用户资源，校验宿主入口、SDK、配额目录和工具策略。通过实例入口鉴权的使用者可读取和更新原生设置。宿主监听、凭据服务绑定和隔离配置由 Node 管理。

SDK 的 ui-jobs 引用 `dsh-client-ui-primitives`，它是已验 web-frontend 的静态模块，不是一个可加载的 Host 包；配方没有造这个不存在的包。纯测试从真实 dist 入口的 staticModules 映射验证此项，并检查其余全部 client inject 和资产闭包。

本批以真实公开 Config/inject/ClientModuleRegistry、私有 Skill、惰性 Shell/Jobs provider 组合、单一无副作用资源 service 的 profile/bundle 重启读取证明这些接口。未启动完整 DSH、真实 Shell、NAS、PG 或模型供应商；Linux bash/containment、工具镜像映射、真正包进程、正常资源市场页面和最终四cap/receipt 均由主控后续实测。

## DSH 0.3.0-rc.3 装配

独享模板共 94 行，其中 93 行来自公开 SDK。以官方 Web 组合加载应用，停用上游令牌登录与设备配对，成员访问仍由 Auriga 验签。启动器把校验后的部署覆盖层写入 Linux 进程私有的临时文件，以只读方式打开后立即取消目录链接。DSH 经 `overlayPaths` 重读该文件描述符，进程退出或启动失败即关闭。依赖容器的私有 /tmp 和 /proc/self/fd。
