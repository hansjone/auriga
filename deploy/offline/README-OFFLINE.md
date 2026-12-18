# Auriga 现场离线安装

包适用于 Linux amd64。现场预装 Docker Engine 和 Compose 2.29+，准备至少 4 GiB 可用内存与 20 GiB 可用磁盘。包不含 Docker 安装程序。

正式附件只在 Forgejo Release 用浏览器手动下载。未分卷时只部署需安装 tar 和 SHA256SUMS；改代码再下源码归档与累积 devkit，见根 DEPLOY.md / MAINTAIN.md。包自带静态 CLI 和公钥，`./auriga verify <文件或目录>` 全离线校验摘要与签名；必须使用独立批准公钥，例如 `--verify-key /secure/release-public.pem` 固定。分卷保留全部 `.part001…`、`.parts.json`、`.parts.json.sig`，用同页引导程序 `./auriga unpack <安装包.tar.part001> --out <全新目录>` 逐卷校验和读取，无须拼大 tar。未分卷 tar 也支持同一命令。

新基线发行提供完整 devkit。同一基线的后续版本提供精确上版可用的 delta，同页仍可下载完整套件。Windows 客户端开发需要签名源码和独立 Windows 输入套件。发行附件另带 `auriga.exe`（Windows amd64 薄壳，见 `SHA256SUMS`）：现场用它跑 `auriga deps … --client`、`deps baseline --client` 与 `auriga client build`，再转调 `scripts/client-release`。新发布者或未签名时 SmartScreen 可能提示已阻止——先用 `Get-FileHash` 对照 `SHA256SUMS` 中的 `auriga.exe` 摘要，核对无误后再在提示中选“更多信息”→“仍要运行”。DSH 上游源码归档、许可证及来源清单供只读参考。Windows 与 DSH 的附件选择、整包摘要及分卷说明见同页 `DOWNLOADS.txt`。

包含 dedicated 运行配方的新 Linux devkit 还必须携带 `build.runtimeTooling` 指定的原始 pnpm 11.28.5 TGZ，存入 `cache/runtime-tooling.tgz` 或对应累积 blob。它复用 installer 的同一固定版本/SHA512，并另以发行索引 SHA256、套件签名和依赖锁键登记；缺失或篡改明确失败。现场仍先运行 `./auriga devkit verify`，real-dsh checked context 会从对应版本自动定位此输入，按固定配方离线安装至只读 `/opt/auriga-tools/pnpm`。维护者输入准备、原始 TGZ 校验与镜像命令见 [real-dsh 配方](../compose/real-dsh/README.md)。旧已签套件不修改，使用与新源码锁匹配的新套件。

完整 DSH 冷构建还使用 `build.runtimeDependencies` 的四项固定 artifact（manifest/corepack/webCache/npmCache）及 `build.tools.runtime` 固定 Node 工具镜像。它们沿既有 devkit 签名、依赖 identity 和累积 blob 收录；缓存缺失或源码锁不符时不在线补包。DSH 权威入口仍是公开 `build-real-dsh.mjs`，默认从匹配已签套件离线构建，项目 broker 按当前源码重新生成；具体准备和使用见上述配方。原 source-only 的签名、版本选择和服务端五镜像装配流程不变。

已核验的发行引导程序可直接 `sudo ./auriga install --package <tar或part001> --address 192.0.2.10 --verify-key /secure/release-public.pem`。升级同样接受分卷并沿用固定公钥；其他维护命令请在解包安装目录使用。

> **⚠ 安装完成后立即按源码归档里的 `docs/site/keep-list.zh.md`（必备参数与保管清单）导出并离线保管：应急口令和 TOTP、资源公钥根、离线降级私钥、站点构建私钥和备份。** 该文档也列出安装前必须自己准备的输入。常见报错见 `docs/site/troubleshooting.zh.md`。

首次安装已有签名 Docker DSH 运行时，给同一命令同时加 `--runtime-bundle /media/runtime/release-1 --runtime-root /secure/operator-approved/root.pb --runtime-image '127.0.0.1:15000/auriga/dsh@sha256:<原manifest摘要>'`。三个参数完整提供，根由维护者独立批准，镜像先按[原运行时流程](../../docs/dev/runtime-release.md)导入精确 registry。安装器在已核外层发行信任后使用原 `runtime-release verify`，固定公开快照到 `<数据目录>.oneclick/runtime-inputs` 并将同一输入传给原 `init`；原资源密钥和对象目录继续自动装配。运行时路径要求已签名外层包，不能用 `--allow-unsigned` 绕过。

中断重跑可以省略三个参数复用固定快照；显式重传必须是相同路径、image 和字节。不同请求或固定配置漂移拒绝，不换根或清现场。原 `init` 因残缺目录拒绝时保留诊断，不覆盖材料。旧无 runtime 首装记录的安装不能通过此参数补根；升级仍用原受保护流程。此安装接线不代表镜像已导入、Node 已入网、共享 DSH 或资源市场已通过正常入口验收。

1. 从独立受信渠道取得外层 tar 的 SHA-256，核对后解包到 root 管理的物理目录。包内 `SHA256SUMS` 覆盖全部文件。必须独立核准发行方 Ed25519 SPKI PEM 公钥或 SHA256(SPKI DER) 指纹。
2. 在私密交互 TTY 执行 `sudo ./auriga install --address 192.0.2.10 --verify-key /secure/release-public.pem`。数据默认放 `/srv/auriga/auriga-data`。自定义父目录加 `--data /srv/auriga`。必须加 `--verify-key /secure/release-public.pem`，或从独立批准的Release正文核对的 `--trust-fingerprint <64位指纹>`。全程无下载、无构建。
3. 打开输出的管理台地址，导入 TOTP，用应急账号登录后邀请成员。应急凭据仅向 TTY 显示，重定向时按提示到私密 TTY 查看。

IP 模式使用 HTTP 8080/8084，沿用明确允许的可信团队弱隔离配置。域名模式用 `--domain example.com`，事先准备 `portal.example.com`、`admin.example.com` 与 `*.i.example.com` 到现场服务器的 DNS，默认同样使用 HTTP 8080/8084。
已有受信 HTTPS/mTLS 代理时用 `--proxy /secure/access.json` 提供批准的 proxy access 配置。代理证书、受信 peer 和浏览器 HTTPS 入口由现场代理管理者配置。doctor 的自动登录探针当前支持 direct HTTP，代理模式会明确报告待浏览器复核。

出现问题执行 `sudo ./auriga doctor`，把纯文本结果交给现场 AI。`status`、`logs`、`stop` 使用相同 `--data`。doctor 会执行真实密码/TOTP登录，可能消耗当前30秒TOTP窗口，人工登录请等待下一个验证码。

资源上传/发行使用独立的 Ed25519 发行、撤销私钥和 UID10001 独占对象目录。公钥根在 `<数据目录>/resource-keys/resource-roots.json`。把此文件原字节送回可信桌面构建机，使用 `node clients/installer/scripts/build.mjs --resource-trust-json <文件> ...`，或填 Installer workflow 的 `resource_trust_json`，核对 `resourceTrustSha256` 后再把安装包拷回现场。每个现场的根独立，通用桌面包需要按现场根重建后才能验证该现场资源。

`resource-keys/offline/downgrade.pk8` 由 root 独占，导出到受控离线介质保存，未挂载到在线服务。完整备份也包含私钥。可选 `optional/desktop.tar`、`optional/seeds.tar` 仅保存已核摘要的发行材料，按其发行说明经正常管理台导入。

维护命令如下，冷备份和升级会停止栈及已核实归属的实例。

```sh
sudo ./auriga backup
sudo ./auriga upgrade /media/auriga-offline-new.tar
sudo ./auriga doctor
```

备份保存在数据父目录的 `auriga-backups/`，权限0700，归档0600。升级先校验新包、加载镜像、冷备份，再更新发行和数据库。新发行写到数据父目录的 `auriga-releases/<序号>/`（占用新序号，记一条 upgrade 历史，镜像加打 `auriga/<服务>:r<序号>`）；旧布局的安装第一次升级前，原安装包（`<数据目录>.oneclick/release`）先登记为一条 install 历史并留在原处。启动/健康失败会恢复升级前完整数据库、原私钥和代码并删除本次写入的发行目录，失败现场以 `.failed-时间` 保留。之后 `rollback` 可以退回保留的任一历史（见“本机部署”）。升级进程中断后，再次执行相同 upgrade 会按升级记录恢复原版。install、upgrade、backup、stop、deploy、rollback 共用一把 `flock` 站点锁（`<数据目录>.oneclick-lock`，进程退出或被杀时自动释放），同时只能有一个在跑，第二个直接失败并说明正在进行的操作；旧版本留下的同名锁目录需确认没有 auriga 进程后手工删除。不要删除备份和 `.upgrade.json`。

默认 Docker 内部网段沿用配方的 `192.0.2.0/26` 与 `192.0.2.128/26`。冲突时保留错误与已有配置，交部署维护者选择不重叠网段并走原有手工路径。安装器不改宿主路由、DNS或防火墙。

verify/unpack/install 只用包内公钥时打印指纹与“仅完整性，未核验发行身份”并非零退出。缺签名/公钥默认拒绝，只有显式 --allow-unsigned 应急例外会警告并记入安装state、doctor持续FAIL；未知签名者/错误签名不得绕过。服务器固定发行与已登记站点公钥，升级不接受包内公钥替换。站点构建必须签名，keygen site / trust add-site-key 与轮换流程见MAINTAIN.md。

## 单独运维云端 DSH 容器

平台的安装、部署和升级不会创建或更换这里的容器。运维人员在 Linux amd64 宿主机上单独运行 `./auriga dsh`，需要 root 或非运行器管理员的 sudo 权限。除 `link` 外还需要本机 Docker Unix socket 和系统级 Compose 2.29+ 插件。命令不使用自定义 Docker context、用户 Docker 配置、工作目录里的 Compose 文件或 `.env`。

先用现有发布工具核验云端镜像的来源和签名，按现场流程拉取或离线导入。命令只检查本机已经存在的 `linux/amd64` 镜像和 `io.auriga.dsh.cloud=1` 标记，不拉取、不构建、不变更平台信任根。标记不能证明镜像来源。以下命令在 root 终端中运行，将示例 UUID 换成实际值，`APPROVED_IMAGE` 指向已核验的本地镜像。

```sh
data=/srv/auriga-cloud
id=01234567-89ab-7cde-8abc-1234567890ab
tenant=01234567-89ab-7cde-8abc-1234567890cd
image=$(docker image inspect --format '{{.Id}}' "${APPROVED_IMAGE:?请指定已核验的本地镜像}")

./auriga dsh deploy --data "$data" --id "$id" --tenant "$tenant" --name '工作台一' --image "$image"
./auriga dsh list --data "$data"
./auriga dsh status --data "$data" --id "$id"
```

- `--image` 可用完整的本机 `.Id`（`sha256:` 加 64 位小写十六进制），也可直接使用 `docker image inspect` 的 `RepoDigests` 中的完整 `仓库@sha256:…`。不要把本地 ID 拼到仓库名后面。标签和短 ID 一律拒绝。
- 首次部署指定独立的物理绝对路径，父目录须已存在、由 root 管理，路径中不允许符号链接。目录不存在时自动创建，也可以使用 root 所有的 0700 空目录。不要使用平台数据目录或将已登记的目录复制到另一位置接管。同一数据根下的操作共用目录锁，遇到并发冲突待前一命令结束后重试。
- 每个实例使用独立 Compose 项目和默认桥接网络，不发布端口。容器的根文件系统只读，另有私有临时目录和两个可写挂载。主目录位于 `<data>/homes/<id>`，套接字目录位于 `<data>/access/<id>/socket`，属主均为 `200000:200000`。只读实例资料在 `access/<id>/agent.json`，私有运维记录在 `.auriga-dsh/`。不要手动改名、调权限或混用其他项目的目录。
- 除 `logs` 外，成功输出为 JSON。`state`、`health` 和 `imageId` 来自实际容器，`current` 是最近验证成功的镜像，`previous` 是可回退版本，`pending` 表示尚未完成首次部署或升级。健康只说明运行时可达，业务验收仍须验证正常入口、登录和会话。排查故障时运行 `./auriga dsh logs --data "$data" --id "$id"` 查看最近 100 行原始日志，可能含敏感信息，请脱敏后再分享。

### 将一个独立数据根绑定到平台

不绑定也可以独立部署和启动多个实例。需要同宿主机的 NAS 平台接入时，先核实已初始化的站点及其身份公钥，在首次 `dsh deploy` 前或部署后以 root 执行一次。以下示例沿用上面的 `data`。将 `site` 改成平台实际的 `AURIGA_DATA_ROOT`，使用物理绝对路径，与独立根分开。登记期间避免同时升级或恢复平台。

```sh
site=/srv/container/auriga-test
./auriga dsh link --data "$data" --site "$site"
```

- `--site` 读取站点的 `config/materials/identity-keys.json`，绑定成功后将两个根路径和原公钥文件的 SHA-256 登记在平台的 `config/cloud-agents.json`（root:root，0600）。成功输出 `{"linked":true,"registered":true}`。同一平台只登记一个独立根，可从零实例开始。保留两个目录的物理路径与权限，避免复制登记或手动改写公钥。已有登记只接受原值重试，包括原公钥文件的完整字节。
- 使用支持此功能的安装包，按原流程启动平台或执行 `./auriga deploy`。首次登记会改变编排摘要。只有 Edge 获得 `AURIGA_CLOUD_AGENTS=1` 并以 UID 65532 从 `/run/auriga-cloud` 只读访问 `<data>/access`。容器安装器仍可由原操作者执行。详见[平台接入说明](../nas/README.md#接入同宿主机的独立云端-dsh)。
- 若只需单向绑定公钥，改用 `./auriga dsh link --data "$data" --identity-keys "$site/config/materials/identity-keys.json"`。成功输出 `{"linked":true}`，不改平台配置。可在之后用 `--site` 对同站点补登记。两个选项互斥。
- 同一宿主可设置多个独立数据根。每个根下的所有实例共用一组平台公钥。首次绑定会初始化独立目录。独立根只接受同一组公钥重试，文件空白和排列顺序不影响公钥集合的比较。`link` 不支持换站或换钥，不会重启容器或分配访问权限。
- 使用安装器生成的公开文件（`10001:10001`）或 root 保护的公开副本，不要传入签名私钥。文件须为普通文件，路径不经过符号链接，文件没有硬链接，组和其他用户不可写。JWKS 最多 16 KiB，含 1 至 16 把公钥，每项仅含 `kty=OKP`、`crv=Ed25519`、`alg=EdDSA`、`use=sig`、`kid` 和 `x`。`kid` 采用 1 至 128 个 ASCII 字母、数字或 `._-`，`x` 使用无填充的规范 base64url。公钥与编号均不可重复。
- 新部署的实例将 `<data>/.auriga-dsh/edge/` 整个目录只读挂入 `/run/auriga/edge`。未绑定时目录为空。绑定后目录里有规范化的 `identity-keys.json` 和可选的 `resource-trust.json`。目录和文件分别由 root 以 0755 和 0644 管理。
- 要启用[门户个人市场](../../docs/adr/0025-cloud-dsh-entry.md#门户个人市场)，先部署支持该通道的站点，再用新版 CLI 重做相同的 `dsh link --data "$data" --site "$site"`，最后逐台明确升级客户端。站点已有 `resource-keys/` 时，命令检查其中的 `resource-roots.json`，只导出发布和撤销两把 Ed25519 **公钥**。不挂载站点目录、签发私钥或用户令牌。已有的公钥必须一致。异常文件、缺失的根清单或换钥会使绑定失败。
- 旧站点尚无 `resource-keys/` 或只执行 `--identity-keys` 时不会补充资源公钥。没有受信公钥时不能验签安装。回退客户端镜像仍使用新版 CLI，旧版 CLI 会拒绝含新公钥文件的目录。不要为回退删除公钥、主目录或授权记录。
- **旧 CLI 创建的实例需要显式执行下方的 `upgrade` 才会接入。** 绑定、普通启停和同参数重试部署均保留旧实例规格。若本机镜像已经支持网关，使用相同镜像 ID 执行 `upgrade` 也能重建旧容器、补齐只读挂载和环境变量。旧镜像本身不提供 `gateway.sock`，仍须换到支持该入口的镜像。平台侧的入口配置和访问授权另行完成。

### 启停、升级与回退

启停保留主目录。升级前单独备份实例数据和私有登记，保留上一版镜像在本机。平台备份不涵盖这个独立目录。

```sh
./auriga dsh stop --data "$data" --id "$id"
./auriga dsh start --data "$data" --id "$id"
./auriga dsh restart --data "$data" --id "$id"
```

只在需要换版时使用已核验并加载至本机的新镜像。

```sh
new_image=$(docker image inspect --format '{{.Id}}' "${APPROVED_NEW_IMAGE:?请指定已核验的新镜像}")
./auriga dsh upgrade --data "$data" --id "$id" --image "$new_image"
```

仅在确认要切回旧版且旧版能读取现有数据时执行回退。

```sh
./auriga dsh rollback --data "$data" --id "$id"
```

同一实例可按相同参数重复 `deploy`。首次部署未成功时，可重试原命令，或用 `upgrade` 指定修正镜像。升级失败不会自动回滚，可用相同参数重试升级，也可执行 `rollback` 恢复最近成功版本，即使新容器没有创建成功。成功升级后，`rollback` 切回上一版。回退只更换镜像，不恢复历史数据。

新版 CLI 为每个实例传入稳定的部署摘要 `AURIGA_CLOUD_DEPLOYMENT_ID` 和目标镜像的本机 ID `AURIGA_CLOUD_IMAGE_ID`。CLI 在确认容器的镜像、健康、挂载与身份后，先登记 `current`，再原子发布只读的 `access/<id>/release.json`（root 所有，0644），其中只有 `schemaVersion: 1`、`deploymentId` 和 `imageId`。原有 `agent.json` 保持不变。首启未确认时没有公开版本，升级待确认时仍以最近成功版为准。

命令中断后先检查 `status`。若镜像已经确认为 `current`，但版本文件未发布或仍是前一版，且原容器仍在或已存在版本文件，执行 `./auriga dsh start --data "$data" --id "$id"` 可重新核对并补发。已健康且规格一致的容器无需重建。若首次写入 `current` 后中断、`release.json` 尚未生成且原容器已丢失，`start` 会按旧规格处理。先核实数据目录、备份及带访问能力的镜像摘要，再显式执行 `upgrade`。回退中断后先核对 `current` 和 `previous`，避免再次执行 `rollback` 切回刚退掉的镜像。

## 站点配置与依赖缓存

统一现场部署（设计见源码 `docs/dev/site-deploy.zh.md`）的站点配置和依赖缓存，`deploy`、`rollback`、`history` 见下一节。

- **站点配置** 固定读 `/etc/auriga/site.json`，字段按设计 D9（另加 `server.runner`，见“经 sudo 调用”；第 8 步另加 `deps.sources.pypi`），`schemaVersion` 为 1，未知字段、重复键直接报错。文件必须 root 所有、权限 0600 或 0644，祖先目录不可被组或其他用户写。经 sudo 调用时不接受 `--config` 与 `--source`；root 直接运行时可用 `--config` 指向同样满足权限要求的文件。依赖源只允许 `https://` 与 `file://`，不能内嵌凭据，不能带查询、片段，也不能含 `,` 或 `|`（GOPROXY 列表分隔符，多个 Go 源写成数组元素）；只有 `deps.sources.go` 是数组，`npm`、`maven`、`pypi`、`files` 各一个地址；`deps.registry` 只写主机名[:端口]。
- **依赖缓存** `deps.cache` 必须 root 所有、组和其他用户不可写（Java/Python 已有锁哈希钉定后，可写缓存仍是导入与自动补的落点，不再是 Java 唯一保护边界）。布局为 `inputs/<生态>/<锁摘要>/`（生态 go、web、java、python、system；锁摘要是目录内 `source-locks.sha256` 的 SHA-256）和 `images/<用途>/<digest>/image.json`（可带 `image.tar`）。依赖输入按锁摘要整套选取：可写缓存 → `deps.kits` → 依赖源。
- **套件** 有两种布局，都直接可用、不需要转换：
  - 解包后的**发行开发套件**（单版本 `devkit.json`，或累积 `devkit-catalog.json`）。CLI 按当前源码各生态的锁摘要，在套件各版本的 `inputs.tar` 里找 `<生态>/source-locks.sha256` 匹配的输入；system 的锁清单由该版本 `recipes.tar` 里的 `system-inputs.sh` 摘要合成；python 与 go/web/java 一样走 `python/source-locks.sha256`（内容为 `admin-bootstrap-requirements.txt` 的摘要）；第 8 步前的套件没有 `python/`，改取布局相同的 `system/operator/`。工具镜像、基础镜像取最新版本的镜像记录。
  - 与缓存相同的布局，根目录另有覆盖全部文件的 `SHA256SUMS` 与 `SHA256SUMS.sig`。
  - 每项必须恰好带一种独立信任：`trustFingerprint`（独立核对过的发行公钥指纹，`SHA256:<64 位十六进制>`），或 `"trustState": true`（只用已安装站点 state 里钉定的发行/站点公钥验签，需要配置 `server.data`）。两者都没有、或两者都写，配置校验时就拒绝。套件自带的 `release-public.pem` 只是公钥载体，不能自证。
  - `trustState` 是本 CLI 新增的字段，设计 D9 只写了“或引用 state 已钉定的发行钥”。
  - 套件目录与 `deps.cache` 同为保护边界：必须 root 所有、组和其他用户不可写，祖先目录同样受信，否则该套件不可用。
  - 清单文件和用到的数据文件都必须受已验签的 `SHA256SUMS` 覆盖。签名清单、公钥和套件清单只读一次到内存，核验与解析用同一份字节；`inputs.tar`、`recipes.tar` 整档核对摘要后才取锁清单（所以打开发行开发套件会顺序读完各版本的 `inputs.tar`）；`deps fetch` 用套件里的镜像归档时先复制到缓存暂存目录，在副本上核对后再 `docker load`。
- **导入发行开发套件**：`deps import <套件目录或归档> --trust-fingerprint …`（或 `--trust-state`）。发行开发套件必须带独立信任，不接受人工未签名导入。CLI 按当前源码（`source.dir`，或 root 直接运行时的 `--source`）的锁摘要取出各生态输入，读的同时核对归档摘要，写进 `inputs/<生态>/<锁摘要>/`，再导入最新版本的镜像（`image.tar` 加镜像 ID）。每个条目的 `auriga-origin.json` 记录套件路径、版本和签名指纹。导入源（目录或归档文件）同样必须 root 所有、组和其他用户不可写；U 盘等介质请先复制到这样的目录再导入。
- **补依赖规则**：Go、Web，以及锁/哈希就绪后的 Java、Python，可用 `sudo ./auriga deps fetch` 从配置的依赖源自动准备。`allowPublic=false` 时 Go 不回落 `proxy.golang.org`，校验库只经配置的代理，取不到就失败；Web 拒绝没有 `integrity` 的 lock 条目。Java 须 `services/maven-deps.sha256` 非空且配置 `deps.sources.maven`（或 `allowPublic`）；Python 须 `admin-bootstrap-requirements.txt` 全部钉版本并带 `--hash=sha256` 且配置 `deps.sources.pypi`（或 `allowPublic`）。系统包、基础镜像与工具镜像只能 `sudo ./auriga deps import <目录或归档>` 或套件提供。导入 Java 时对照源码锁文件，构件不在锁内或摘要不符则拒绝。`acceptNewDeps=false`（且未加 `--accept-new-deps`）时 `deps fetch` 只打印新增依赖清单并以退出码 1 结束。新拉的依赖写回缓存，条目内 `site-dependencies.json` 列出新增项及 SHA-256，`auriga-origin.json` 记录来源。`deps.caFile` 必须 root 所有、组和其他用户不可写，只读挂进准备依赖的容器。
- **生成 Maven 锁 / pip 哈希**：在 JDK 25 linux/amd64 环境（如 `eclipse-temurin:25-jdk`）跑 `AURIGA_MAVEN_LOCK_UPDATE=1 deploy/nas/offline-build/java-inputs.sh prepare <空目录>`（只有该变量或空锁时 prepare 才跳过核对），再 `java-inputs.sh hash-lock <该目录>` 写出 `services/maven-deps.sha256` 并提交；锁文件属于 java 源码锁清单，改完后须再 prepare 一次（这次会核对）才得到可用的依赖输入。新增 Java 依赖时重复这三步。build 遇到空锁直接失败。Python：在 `python:3.13` linux/amd64 里对 `deploy/nas/test/admin-bootstrap-requirements.txt` 用 `pip download --require-hashes --only-binary=:all:` 核对；改依赖时钉版本并附上全部传递依赖的 `--hash=sha256`。

- **禁止访问公网时，空缓存准备 Java 所需的站点配置**。 `deps.sources.maven` 同时提供 Maven 构件和 Wrapper 发行 ZIP。 `deps.sources.npm` 提供 contracts npm 依赖。 `deps.sources.files` 提供 contracts 用的 Linux amd64 Node 归档，先查镜像下的 `dist/v<版本>/node-v<版本>-linux-x64.tar.gz`，文件不存在时再查镜像根下的同名文件。可用 HTTPS 镜像或受保护的 `file://` 目录。已验证的套件缓存可供复用。配置 `allowPublic=false` 时，缺少已验证 Node 归档和 files 源会报错，未配置 npm 源时用已有 npm 缓存。 `deps.caFile` 的 PEM 证书临时追加到 Java 和 Node 的信任配置。Wrapper ZIP 和 Node 归档保留源码钉定的 SHA-256。

```sh
sudo ./auriga deps status            # 逐生态列出命中位置（缓存/哪个套件）或缺失及补法；--json 输出机器可读结果
sudo ./auriga deps fetch             # 按规则准备缺失且允许自动补的生态
sudo ./auriga deps import /media/auriga-deps.tar --trust-fingerprint SHA256:<64位指纹>
sudo ./auriga deps import /srv/auriga/kits/auriga-devkit-0.2.0 --trust-state   # 直接导入解包后的发行开发套件
```

Linux x64 桌面客户端使用同版源码、独立签名的 `auriga-client-linux-<锁摘要>.tar` 和已核验的 Linux 引导 Node。按源码根目录 `MAINTAIN.md` 的「Linux x64 桌面客户端公测版」配置现场输入，运行 `./auriga deps status --client`。完全断网时运行 `./auriga client build --offline --channel beta --sequence <预留序号> --version <版本>`。

Windows 客户端（`auriga.exe`，在提权的管理员 PowerShell 里运行）。配置只读固定的 `%ProgramData%\Auriga\site.json`（不接受 `--config`）；该文件、所在目录 `%ProgramData%\Auriga` 与 `deps.cache` 必须由 Administrators 或 SYSTEM 所有、普通用户（Users、Authenticated Users、Everyone 等）没有任何写类权限，空 DACL 视为全开放而拒绝；更上层祖先（如 `C:\ProgramData`、`D:\`）允许普通用户新建子项，但不得能删除/改名子项或改权限。新建目录会继承 `C:\ProgramData` 中 Users 的“新建文件”权限，需要先收紧：

```powershell
icacls "$env:ProgramData\Auriga" /setowner *S-1-5-32-544 /T
icacls "$env:ProgramData\Auriga" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" /T
# deps.cache（例如 D:\auriga\cache）的父目录 D:\auriga 按同样方式收紧
```

```powershell
.\auriga.exe deps status --client
.\auriga.exe deps fetch --client --accept-new-deps   # 写入 deps.cache\inputs\client\<锁摘要>\，记录 site-dependencies.json（来源与清单 SHA-256）
.\auriga.exe deps import D:\kits\auriga-client-windows-<锁摘要> --client [--trust-fingerprint SHA256:<64位>]
.\auriga.exe deps baseline --client                  # 登记本机 csc/tar/PowerShell 系统工具基线
.\auriga.exe client build --version 1.0.2-site.1     # sequence 从 platformOrigin 公开桌面账本自动取；产出待签目录后人工 sign --review-only
```

- `deps.sources.files` 映射规则：锁定 URL 先试 `<files>/<URL 路径>`，再试 `<files>/<文件名>`；路径逐段百分号解码（如 `%2B` 存为 `+`），解码后含 `..`、`\`、`:` 等的拒绝。支持 `https://`（不得内嵌凭据，只跟随 https 重定向，`deps.caFile` 作为私有 CA）与 `file://`（离线介质）。摘要仍按锁核对，不符即失败；配置了 files 时不回落公网。`allowPublic=false` 时缺 files 或 npm 源都会失败并说明缺什么。
- `deps.kits` 只使用带 `trustFingerprint` 的发行签名客户端套件（先验签再用）；`trustState` 依赖 Linux state，客户端跳过。`deps import --client` 先把导入源复制到缓存内暂存目录、校验副本后再落位；导入源须同样由管理员受控。
- `client build`：现场缓存套件以写入时记录的清单摘要（`site-dependencies.json`）走 `--site-kit --devkit-sha256`，`client.verifyKey`/`trustFingerprint` 只用于核验签名源码；构建 Node 只执行套件内 `build-node\node.exe`，执行前核对其摘要等于套件清单登记值。sequence 取 stable、beta 两渠道 `latest` 可见最大序号 +1（都 404 时为 1，其他错误失败）；已撤回发行不可见，发布被拒时用 `--sequence` 指定更大值重建。系统工具按现场基线放行时，`offline-evidence.json` 的 `systemTools` 记录所用基线，`sign --review-only` 也会提示。

## 本机部署（deploy、rollback、history）

需要 root：root 直接运行，或经 sudo 的受限调用（工作流，见下面“经 sudo 调用”）。站点配置需要 `server.data`；首次安装还需要 `server.install`（`address`、`domain`、`proxy` 三选一）。

```sh
./auriga deploy --dry-run                 # 只打印计划：构建哪些镜像、只换容器还是完整启动、缺的依赖、镜像来源、迁移与格式版本
./auriga deploy <40 位提交号>              # 从 source.git 取该提交构建并部署
./auriga deploy                           # 用 source.dir（或 source.git 第一个 allowedRefs 的最新提交）
./auriga deploy --services edge,platform  # 只构建这两个镜像，其余沿用当前；编排未变时只换容器
./auriga adopt --stack-env <数据目录>/stack.env --deploy-nas <deploy-nas目录>  # 接管已有站点
./auriga history                          # 部署历史，* 为当前
./auriga rollback [--to <序号>]            # 编排未变时只换容器，否则完整启动
./auriga deploy <旧提交号> --allow-downgrade   # root 人工向旧提交部署（先做数据检查）
sudo auriga deploy <40 位提交号> --json        # 工作流：运行器账户经 sudo 的受限调用
```

- **经 sudo 调用（D12，CLI 侧规则）**：sudoers 片段见 `deploy/site/sudoers/auriga-runner`；示例工作流与运行器安装说明见 `deploy/site/workflows/`（入口 `README.md`）。
  - 环境里有 `SUDO_UID` 即为经 sudo 调用。`site.json` 新增 `server.runner`（运行器的本机账户名：小写字母、数字、`_`、`-`，以字母或 `_` 开头，不超过 32 位，不能是 `root`；未知字段规则不变）。调用者（`SUDO_UID`）是该账户时**一律受限**，不能用 `--operator`，而且只能运行 `deploy`、`rollback`、`status`、`history`（其余子命令与帮助参数都拒绝）。
  - 其他账户经 sudo（包括 `sudo -i` 的管理员，同样带 `SUDO_UID`）运行 `deploy`、`rollback` 默认也受限；显式加 `--operator` 才按人工 root 处理。`--operator` 要求 `site.json` 已登记 `server.runner` 且能解析为本机账户（否则无法证明调用者不是运行器，拒绝）；没登记时请以 root 登录直接运行。不经 sudo 时 `--operator` 无作用。`history` 与旧命令（install、upgrade、trust、deps 等）对非运行器账户保持原有行为；`status` 只要 `site.json` 存在，任何经 sudo 的调用都不收参数、数据目录取 `server.data`（`status` 会以 root 执行当前发行的 `status.sh`，不能让 `--data` 指向别人可写的 state；没有 `site.json` 的旧签名包站点照旧 `sudo ./auriga status --data …`）；`site.json` 存在但读不出来时经 sudo 的调用一律拒绝。给运行器放行 sudoers 之前必须先登记 `server.runner`，否则运行器不会被识别为运行器。
  - 受限时参数白名单（只认精确写法，不接受单横线、`=true`、重复参数与 `--`）：`deploy` 恰好一个 40 位小写十六进制提交号（放在第一个或最后一个参数），可选 `--full`、`--services <a,b>`、`--dry-run`、`--json`、`--backup-db`（构建完成后、打标签与切换前对 `auriga` / 若存在的 `collab-db`、`audit` 分别 `pg_dump`，不停服，写入数据目录同级 `auriga-backups/db-<时间>/`：备份根目录须 root 所有且组和其他用户不可写，转储目录 0700、文件 0600，收据 `dbBackups` 记路径与 sha256；任一库失败则不切换、退出码 1；不参与自动回滚）；`rollback` 只有 `--to <序号>` 与 `--json`；`history` 只有 `--json`；`status` 不接受参数（数据目录取 `server.data`）。`--config`、`--source`、`--allow-downgrade`、`--operator` 等一律拒绝。
  - **快进**：受限 `deploy` 只允许当前运行提交的后代（root 在自己 fetch 的 `auriga-source.git` 里 `merge-base --is-ancestor`，同一提交可重新部署）；当前发行没有可比较的提交（目录模式含未提交改动、旧签名包没有提交号）或该提交不在暂存仓库里时也拒绝，需 root 人工部署一次。首装不限。退出码 1。
  - **`--allow-downgrade`**（只限 root 人工）：目标不是当前运行提交的后代时必须加，并先做与 rollback 相同的数据检查：相对某条不晚于目标提交的成功历史「数据未触碰」，或通过 floor 与格式检查：目标提交不早于**当前发行及历史里每条比目标新的发行**的 `schemaCompatFloor`，且当前格式不高于**目标源码** `deploy/site/schema-compat.json` 的 `formatMax`；否则退出码 3。切换前再读一次版本，变了也退出码 3。
  - **工作流产物**：`--json` 时标准输出只打印已脱敏收据；`logs.dir` 仍为 root 所有，运行器不要也不该去读。sudoers 另放行精确的 `history --json`。工作流取消时，host 标签下的 forgejo-runner 对步骤进程组发 **SIGKILL**（不是先 SIGTERM），`sudo`/`auriga` 通常来不及写标准输出收据；`deploy`/`rollback` 若能收到 SIGINT/SIGTERM 则会取消上下文并仍经 `finish` 写 `logs.dir` 收据，切换失败收尾用独立 cleanup 上下文。细节见 `deploy/site/workflows/README.md`。

- **源码**：给了提交号时，root 把 `source.git.url` 的 `allowedRefs` fetch 到数据目录同级的裸仓库 `auriga-source.git`，提交必须在某个 `allowedRefs` 上（是其祖先或本身），否则拒绝；再用 `git archive` 导出提交的树，不在任何运行器目录里执行 git，也不读 root 的系统/全局 git 配置和继承的 `GIT_*` 环境变量。没有提交号时用 `source.dir`，root 直接运行时也可用 `--source <目录>`（两者都须 root 所有、组和其他用户不可写），此时记录工作区是否有未提交改动。收据记录提交号和快照摘要 `SnapshotSHA256`。
- **签名提交**：`source.git.requireSignedCommits: true` 时必须配置 `trustedSigners`（受信签名者公钥文件路径列表，每个文件 root 所有、组和其他用户不可写；内容是 ASCII 装甲的 PGP 公钥块，或若干行 `<类型> <base64> [注释]` 的 ssh 公钥）。导出前在 root 的隔离环境里校验该提交：用 `git cat-file` 从暂存裸仓库读出提交，ssh 签名用临时 allowed_signers 跑 `ssh-keygen -Y verify -n git`，gpg 签名把受信公钥导入临时 `GNUPGHOME` 后 `gpg --verify`（不用 root 的全局 keyring、`~/.ssh` 或 git 配置）。未签名、签名者不在列表里、签名无效或密钥过期吊销、x509（gpgsm）签名一律拒绝，退出码 1；收据的 `source.signature` 记录签名类型与签名者。要求签名时源码目录模式（`source.dir`、`--source`）也拒绝。`requireSignedCommits: false` 时不校验签名（即使配了 `trustedSigners`）。
- **配方**：一律使用源码快照里的 `deploy/nas/offline-build`。`deploy-recipe.json` 声明各镜像的暂存清单、工具镜像与基础镜像（以及 postgres、nats、registry）的固定 digest、CLI 能力版本；能力版本与本 CLI 不符时失败并提示先升级 CLI，deploy 不替换自身。CLI 自己按清单暂存产物，`docker build --network=none --pull=false` 装配，构建参数由 CLI 固定；Dockerfile 含 `syntax`/`escape` 解析器指令时拒绝（任意位置，包括 BOM、`//` 前缀、任意空白与 JSON 形式等变体），`FROM` 只能是固定 digest 的镜像、配方的 `${<服务>_BASE}`（只能用在同名阶段）或前面声明的阶段，拒绝 `ADD <URL>`、引用外部镜像的 `COPY --from`/`RUN --mount from=`、`ONBUILD` 与 heredoc；构建前逐字节比较源码锁清单与依赖输入的 `source-locks.sha256`。`bundle` 与 `assemble-image.sh` 不变。
- **依赖与镜像**：依赖输入沿用 `deps` 的解析（缓存 → 套件），使用前完整校验；缺失时只有 Go、Web 且 `acceptNewDeps`（或 `--accept-new-deps`）才自动补，否则退出码 1 并列出缺什么。镜像按配方 digest 依次找：缓存或套件记录（本机已有就不 load）→ 本机 Docker → `deps.registry` 按 digest 拉取。
- **输入指纹与按产物构建（2c）**：`deploy/site/services.json` 声明镜像→产物、产物→输入集。Go 由源码配方 `go-inputs.sh deps` 在断网的 tool-go 容器里跑 `go list -deps`（`GOFLAGS=-mod=readonly`，模块只来自已校验的 Go 依赖输入，GOOS/GOARCH 与构建一致），编译到的源码树内包目录整棵进指纹（嵌入文件在包目录之下），外加全部 `go.mod`/`go.sum`/`go.work`/`go.work.sum`；Web/Java 读 `deploy/site/input-sets/*-pack.list`（与 `*-inputs.sh` 共用的打包清单）；每个产物再加依赖锁摘要、工具镜像 digest 与对应 `*-inputs.sh` 构建脚本本身，装配输入取自配方暂存清单与 `source` 文件。因此每次 deploy 都需要 Go 依赖输入与 tool-go 镜像；`--dry-run` 不跑容器，Go 产物一律按“将重建”列出。指纹与当前发行一致的产物跳过构建，从上一版 `artifacts/` 复用：复用前按回滚同样的规则核对上一版发行目录（发行根属主与权限、`SHA256SUMS` 与 state 锚定的 `releaseSums` 一致、逐文件摘要、无符号链接）及各生态 `SHA256SUMS`，任何一步不过（包括 2c 之前没有 `artifacts/` 的旧发行）都打印警告并改为重建。只有本次发行 `artifacts/` 里真有的产物才记录指纹。`--full` 全部重建；`--services a,b` 会自动补上与所选服务共享输入且指纹已变的服务并提示。伪服务 `auriga-nas-bootstrap`、`runtime-release` 同样有指纹，变化时进入新发行目录。
- **装配摘要与切换**：装配摘要 = 产物树 + 基础镜像 digest + 系统输入（`inputs/system/<服务>`）+ `Dockerfile.assembly` 全局 ARG 段与目标段（目标段引用其它阶段时用整个文件）+ 暂存清单；任一项与当前不同才切换，收据写明触发项；与 2a 只记总摘要的旧记录比较时总摘要必然不同，一律切换。`provenance.json`（提交号、构建时间）写在发行根，不再打进 edge 镜像；`oneclick-compose.yml` 从 `${AURIGA_PACKAGE_ROOT}/provenance.json` 只读挂到 edge 的 `static/admin/provenance.json`，`AURIGA_PACKAGE_ROOT` 由 `lib.sh` 按 `NAS_ROOT` 的上一级导出，所以 deploy（`auriga-releases/<序号>/`）、签名包（`<数据目录>.oneclick/release`）、手工运行脚本与回滚后都指向当前所用发行；`bundle` 同样在发行根提供该文件。
- **构建缓存加速（D14）**：非 `--full` 时，Go 产物构建把 `<deps.cache>/build/go/<tool-go digest>/`（root 所有、0700）以读写方式挂进容器作 `GOCACHE`（环境变量 `AURIGA_GO_BUILD_CACHE`；未设置时 `go-inputs.sh` 仍用 scratch）；不持久化 `GOMODCACHE`。装配（仅 `deploy` 的 `assembleImage`）去掉 `--no-cache`，依赖 BuildKit 确定性层缓存；`bundle` 的 `assemble-image.sh` 仍默认 `--no-cache`。缓存只影响速度，切换仍只看装配摘要；怀疑缓存污染时用 `--full`（临时 GOCACHE + 装配 `--no-cache`）。收据与 `--dry-run` 记录是否使用及路径，日志不打印缓存内容。
- **编排摘要与只换容器（2d）**：编排摘要覆盖 `deploy-nas`（排除 `*.md`、`test/` 与发行标记 `.auriga-release`，含 `bin/` 程序）、`stack.env` 去掉 `AURIGA_IMAGE_*`/`AURIGA_INSTALLER_IMAGE`、注释与空行后按行排序的内容、access 文件、collab-source `activation.receipt`。摘要写入 `release.json`、state 与收据；上一版没有摘要（2d 之前的历史、签名包 install/upgrade）一律按编排变化处理。编排未变且仅 edge/platform 镜像变化时只换容器（compose 一律 `up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout <健康超时>`，先写 `stack.env` 再重建）：edge 重建 `edge`/`ai-relay`/`egress`/`panel-renew`/`network`（跳过 `panel-prepare`，不重建 `network-broker`）；edge 变且 `auriga-network-broker` 产物指纹也变（或缺指纹）则完整启动，否则收据写“混合版本：network-broker 仍为 r<序号>”（序号是 broker 容器实际所用镜像的那一版，跨多次只换容器保持不变，完整启动后清除）。之后照 `start.sh` 重启 agent 恢复实例网络端点；有 `config/collab-source` 时不直接 `up collab`，而像 `start.sh --network-offline` 一样以离线维护模式运行 `start-collab-network.sh`（失败不影响核心），`network` 属消息网络也交给它处理，不在 compose 重建集合里。仅 operator 变化：改 `stack.env` + `preflight`。agent/bifrost/编排变化或首装：完整 `render` → `preflight` → `start`。切换后 `waitHealthy`（默认 10 分钟，可配 `server.healthTimeout`），只读 `deploy-smoke.sh`（可 `server.smoke=false` 关闭）。镜像→服务表在代码里维护，单测离线解析仓库全部 compose 文件 `image:` 里的 `${AURIGA_*}` 插值双向核对（CI 无 docker，`docker compose config` 会把插值展开丢失来源）。
- **消息网络纳入正式部署（T1.1）**：`install` / `deploy` / `upgrade` / `rollback` 在切换途中仍 `--network-offline`（只换容器则离线调用 `start-collab-network.sh`）。核心健康后按站点意图自动恢复：读取 `site.json` 的 `server.install.messageNetwork`（`enabled` 区分未配置与显式 `false`、已验签 `materialsDir`、显式 `maintenanceOffline`；公开 WSS 仍来自受信 access，不设 `publicWssUrl`），同步到 `<data>/config/message-network/intent.json`。v2 finalize（`installation.json` 闭包）经 `verify-msgnet-installation.sh` / `stage-msgnet-installation.sh` 暂存；legacy 仅 `input.json` 才走 `activate-collab.sh`（停机前 `-verify-input`，停后任意失败路径恢复核心）。权威 tenant/realm 由 IAM `POST /api/iam/v1/admin/network/realm`（`iam.network.manage`）提供后再做离线 prepare/sign/finalize。只改 site.json、只切指针、仅 operator 也会同步意图。收据与 `auriga status` / `doctor` / NAS `status.sh` 共用六态；`message_ready`/`containers_ready` 须有 `evidenceAt`，过期或材料缺失不得继续显示就绪。普通消息失败只记状态与恢复命令；激活停机后核心恢复失败则正式部署失败。
- **collab 离线维护健康门禁**：deploy/rollback 的完整启动和只换容器路径保留主动离线保护；存在 collab-source 且本次明确执行离线维护时，核心健康门禁不等待已主动停止的 collab/network/network-broker，也不等待消息 profile 的 collab-db 初始化器。postgres/platform/edge 等核心服务仍必须存在并健康；默认 doctor/start 等严格检查不因此放宽。前向失败后自动回滚只尝试一次；回滚失败保留两次原因并退出码 3，不在两个发行之间反复切换。
- **发行目录与标签**：每次部署写 `<数据目录的父目录>/auriga-releases/<序号>/`（`deploy-nas/`、`bin/auriga-nas-bootstrap`、`bin/runtime-release`、`release.json`、`provenance.json`、`fingerprints.json`、`artifacts/`、`versions.txt`、与 `load-images.sh` 等价的 `deploy-nas/.auriga-release`、本地 `SHA256SUMS`），五个装配镜像加打 `auriga/<服务>:r<序号>`；发行目录 `SHA256SUMS` 的摘要记进 state，回滚前核对。state 的 `current` 原子切换。保留 `server.keepHistory` 份成功的发行（默认 3，失败记录不占名额），淘汰前确认没有容器在用对应镜像。
- **首次安装**：没有 state 时复用 install 的步骤，只是镜像来自本机构建。配置了带 `trustFingerprint` 的套件时用其发行公钥钉定，否则 state 标记未钉定（`auriga status`、`doctor` 会提示），之后第一次签名包 upgrade 前须先 `sudo ./auriga trust add-release-key <发行公钥.pem> --confirm-fingerprint <独立核对的指纹>`（或 `trust add-site-key` 登记站点构建公钥）。state 的 `source` 表示当前发行的来源：`local-deploy`（deploy 构建）、`signed-package`（签名包安装或 upgrade）、`adopted`（`adopt` 接管已有 deploy-nas 站点）。
- **adopt（接管已有 deploy-nas 站点）**：`./auriga adopt --stack-env <数据目录>/stack.env --deploy-nas <当前 deploy-nas 目录> [--dry-run]`。持统一站点锁，只读核查 `stack.env`（数据目录、安装模式、`AURIGA_ACCESS_FILE`、各 `AURIGA_IMAGE_*`）与固定 compose 项目 `auriga-nas-test`（与 `lib.sh` 一致，不读 `COMPOSE_PROJECT_NAME`）里每个运行中容器的镜像 ID（含 collab overlay 的 collab/collab-db/collab-renew；常驻服务未运行也算不一致）；不一致列出差异、退出码 3，什么都不写。已有 `.oneclick` 拒绝（退出码 1）。成功后建立 `source=adopted`、`trustUnpinned=true` 的 state（access 直接引用 `AURIGA_ACCESS_FILE`，不复制），把现有 `deploy-nas` 复制进 `auriga-releases/<序号>/`（序号接续已有目录），打装配镜像 `:r<序号>` 标签，写编排摘要与收据（镜像、编排摘要、数据目录、未钉定提示、未知项）；state 最后写，失败不留半成品。**不重启容器、不改数据目录、不改 stack.env**。提交号只在 `.auriga-release` 发行标记的镜像 ID 与运行镜像一致时采信，否则记“未知”；迁移版本读不到时不记迁移基线（之后回滚到 adopt 版不能按“数据未触碰”放行）。adopt 记录没有 floor/formatMax 声明。`--dry-run` 只核查并打印将写入的内容（不写 state、发行目录、标签，只写日志与收据）。支持 `AURIGA_INSTALL_MODE=host`、没有 `.oneclick` 的布局。须 root 直接运行；经 sudo 时运行器一律拒绝，其他管理员须加 `--operator`（同 deploy）。
- **NAS 测试栈从 deploy.mjs 切到 auriga deploy（运营说明，本步不在 NAS 上执行）**：现场仍是 `stack.env` + 某批次 `deploy-nas`（常为 host 模式）时，先以 root 跑 `./auriga adopt --stack-env <数据目录>/stack.env --deploy-nas <当前 deploy-nas> --dry-run` 看核查结果：`deploy.mjs` 只重建 edge/ai-relay/egress/panel-renew 并重启 agent，network、network-broker、collab 等可能仍跑旧镜像，adopt 会退出码 3 列出差异——先用该 `deploy-nas` 的 `start.sh` 让全部容器与 `stack.env` 一致，再去掉 `--dry-run` 正式 adopt 建立 state；然后配置 `site.json`（源码与依赖），由 root 人工跑第一次 `./auriga deploy <提交号>`（deploy.mjs 现场的发行标记与运行镜像对不上，adopt 记录的提交号通常是“未知”，受限的工作流 deploy 无法判定快进会拒绝；adopt 后第一次 deploy 一律完整启动），之后才交给工作流。不要继续用 `deploy.mjs` 改同一站点的镜像，以免与 state 脱节。实际 NAS 验收属实施第 11 步。
- **verifyStatePackage 与 doctor**：`local-deploy` / `adopted` 来源的当前发行按本地 `SHA256SUMS` 与 state 锚定的 `releaseSums` 核对（不要求签名，也不借用 `--allow-unsigned` 例外）；`doctor` 的“发行信任状态”“离线包完整性”“镜像摘要与层”三项按此判断（镜像项核对 `auriga/<服务>:r<序号>` 仍指向历史记录的镜像），`trust remove-site-key` 同样可用。
- **回滚（D8）**：切换失败时，先停掉新版本里会写库或改写数据目录的服务（platform、collab、collab-renew、edge 系列、agent、bifrost）并确认已停止，再读迁移版本与 `format-versions.json`；**数据未触碰**（切换前后相同）或 **floor+formatMax 通过**（上一版不早于新发行及其间失败记录的 `schemaCompatFloor`，当前格式不高于上一版的 `formatMax`）且上一份是成功记录、发行目录与 `releaseSums` 一致时才自动回滚（退出码 2；`AURIGA_IMAGE_*` 写回上一版并切回其发行目录完整启动——判定前已停掉全部写数据服务，只换容器“其余服务保持运行”的前提不成立）；否则退出码 3（会写数据的新容器保持停止）；回滚本身失败不重试（退出码 3）。首装失败退出码 1，保留现场。
- **手动 rollback（D2）**：当前迁移与格式与目标运行时记录相同（数据未触碰）则执行；否则检查（1）**当前运行发行以及历史里序号比目标大的每条发行**的 `schemaCompatFloor`——目标提交不得早于它们（只看当前不够：降级到 floor 较旧的提交后，之前破坏性迁移留下的结构仍在；比目标旧的提交不受限）；（2）**目标发行**的 `formatMax`——当前数据目录格式不得超过。缺声明或失败则退出码 3。编排未变时只换容器，否则完整启动。签名包 `offline-release.json` 同样携带这两字段（P6），否则 upgrade 历史只能人工回滚。注意：迁移版本没变不等于行数据语义没变；新版本运行越久风险越大，执行前请备份。破坏性迁移标记与格式键说明见 `docs/dev/schema-compat.zh.md`。
- **日志与收据**：每次 deploy/rollback 写 `<logs.dir>/<时间>-<命令>.log` 与同名 `.json` 收据（默认 `/var/log/auriga`，必须 root 所有、组和其他用户不可写），内容脱敏。`--json` 让标准输出只打印收据。退出码：0 成功；1 未切换就失败；2 切换失败已自动回滚；3 需要人工。
- **deploy 与 upgrade 互通**：签名包安装的站点可以直接 `deploy`——第一次 deploy 前，当前安装包（核验签名后）登记为一条 install 历史并打 `:r<序号>` 标签，切换失败时可以自动回滚到它；deploy / adopt 建立的站点可以接收签名包 `upgrade`（发行钥未钉定时先 `trust add-*`）。`history` 列出每条历史的种类（deploy、upgrade、install、adopt），`rollback` 能退回其中任一条，检查规则相同；切过去后 state 的 `source` 随之变化。

## 站点 DSH 运行时与 UAC 部署后置配置

- **在 `site.json` 中声明 DSH 运行时**：在 `server.install.runtime` 下提供 `bundle`、`root`、`image`（均须与 `install --runtime-*` 同等严格格式校验）：
  - `auriga deploy` 干净首装时自动调用 `runtime-release verify` 校验并登记运行时，将公开快照固定到 `<data>.oneclick/runtime-inputs` 并写入 `state.json`。
  - 对**已安装且尚未登记运行时**的站点，不会修改已封存的 `config/materials` 及其 `bootstrap.receipt`（避免 `unknown NAS source leaf`）：
    - 可直接执行 `sudo ./auriga runtime attach --bundle <目录> --root <root.pb> --image <repo@sha256:...> [--data <数据目录>]`；
    - 或在 `site.json` 的 `server.install.runtime` 中补充后运行 `auriga deploy`，CLI 会自动先经 `runtime-release verify` 校验，再通过 `auriga-nas-bootstrap runtime-upgrade -action attach` 写入独立的 `config/runtime-source`，同步持久化 `runtime-inputs` 与 `state.json` 并完整启动生效。
  - 已登记运行时的站点不能通过 `attach` 或 `deploy` 替换信任根，后续运行时升级继续使用受控 `runtime-upgrade.sh` 流程；**`auriga deploy` 不会自动升级 DSH 运行时**。
  - **运行时升级后的安装钉定同步（`runtime sync-pin`）**：通过 `runtime-upgrade.sh` 升级并提交后，实际生效运行时由 `<data>/config/runtime-source/active.json` 指向的新槽位决定，但 `site.json`（`server.install.runtime`）、`stack.env`（`AURIGA_RUNTIME_*`）与 `state.json` 仍保留首装钉定值（若直接改 `site.json` 会被下次 `deploy` 拒绝，若按旧 `site.json` 干净重装则会装回旧运行时）。升级提交完成后，可执行：
    ```sh
    sudo ./auriga runtime sync-pin --bundle <新发布目录> --root <root.pb> --image <新repo@sha256:...> [--data <数据目录>]
    ```
    该命令在站点锁内核对 `active.json` 已提交、生效镜像与 `--image` 一致且输入 `root.pb`/`runtime.pb` 同当前激活槽位逐字节一致（防止换根），经 `runtime-release verify` 严格验签后原子更新 `<data>.oneclick/runtime-inputs`、`state.json` 与 `stack.env`（保持权限与其它行不变）；执行完成后再将 `site.json` 的 `server.install.runtime` 更新为相同参数，使后续 `deploy` 与干净重装保持一致。
  - **运行时一致性体检（`doctor` / `status`）**：`sudo ./auriga doctor` 与 `sudo ./auriga status` 会清晰区分“安装钉定运行时（install pinned）”与“当前生效运行时（active runtime）”。离线发布包与 `auriga deploy` 发行目录会随包写入 `runtime-expected.json`（预期 DSH 与 `auriga-dsh` 插件版本）；当安装钉定与生效运行时不一致，或生效运行时的版本与预期版本（`runtime-expected.json`、`deploy/compose/real-dsh/versions.json`、`clients/dsh-plugin/package.json`）不一致时，输出明确 `WARN` 并提示运行 `runtime-upgrade.sh` 或 `runtime sync-pin`；历史旧包缺少预期版本清单时明确输出 `INFO` 说明未完成版本漂移比对，不静默报 `PASS`（无 runtime 站点优雅跳过）。`status` 仅做快速只读元数据检查（不启临时容器），内嵌 `auriga-dsh` 插件版本（从本地镜像 `/opt/fixture/manifest.json` 读取）的漂移核对以 `doctor` 为准。
- **部署时自动启用 UAC 身份源（`uacMaterialsDir` + `postDeployHook`）**：
  - `server.install.uacMaterialsDir`：可选规范绝对路径（root 所有、组和其他用户不可写，目录内仅允许 `uac.properties`、`adapter.json`、`members.json`）。`auriga deploy` 首次安装/干净重装时自动按 `10001:10001` `0640` 同步到 `<data>/config/materials/uac/`（不覆盖已有文件，满足 `nasMaterialGuard` 校验，不触发 `unknown NAS source leaf`）。
  - `server.postDeployHook`：可选规范绝对路径，指向部署后置脚本（普通文件、非符号链接、root 所有、不可被组或其他用户写、属主可执行如 `0700`、祖先目录受信）。`auriga deploy` 在首次安装与后续升级的服务健康检查通过后自动执行该脚本，并通过只读环境变量传入 `AURIGA_DATA`、`AURIGA_DEPLOY_PHASE`（`install` 或 `upgrade`）、`AURIGA_PACKAGE`、`AURIGA_ACCESS_FILE`（不向环境变量或日志泄露任何凭据）；脚本返回非零退出码时部署清晰报错。

配置示例（`/etc/auriga/site.json` 片段，使用占位域名 `uac.corp.example`）：

```json
{
  "server": {
    "data": "/srv/auriga/auriga-data",
    "postDeployHook": "/etc/auriga/hooks/post-deploy-uac.sh",
    "install": {
      "domain": "site.example",
      "uacMaterialsDir": "/etc/auriga/uac-materials",
      "runtime": {
        "bundle": "/srv/auriga/runtime/release-1",
        "root": "/etc/auriga/runtime/root.pb",
        "image": "127.0.0.1:15000/auriga/dsh@sha256:0000000000000000000000000000000000000000000000000000000000000000"
      }
    }
  }
}
```

后置钩子示例（`/etc/auriga/hooks/post-deploy-uac.sh`，`chown root:root && chmod 0700`）：

```sh
#!/bin/sh
set -eu
# 仅在首次安装后幂等启用 UAC 身份源（升级阶段可跳过或做状态核验）
[ "${AURIGA_DEPLOY_PHASE:-}" = "install" ] || exit 0
# 使用站点受控凭证获取 owner 会话（脚本自身只读 0700，凭据不打印到 stdout/stderr）
# 随后幂等调用平台管理接口启用 UAC 身份源，例如指向 https://uac.corp.example：
#   POST /api/iam/v1/admin/providers
#   PUT  /api/iam/v1/admin/providers/<providerId>/uac
```
