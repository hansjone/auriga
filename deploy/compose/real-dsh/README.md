# real-dsh 构建

## 独立部署 Linux 客户端

独立 Linux 客户端按 [ADR 0024](../../../docs/adr/0024-independent-cloud-dsh.md) 运维。完整与增量镜像的默认命令均为 `cloud`。使用 `./auriga dsh` 创建实例，命令会指定同一入口并设置必要的身份和挂载。实例从空目录开始，后续换版和回退继续使用本实例的数据目录。首次切换到单入口版本须完整构建。增量构建会核对基础镜像的 `start.mjs`，启动脚本不同会拒绝继续。

1. 按下文用匹配的开发套件与锁定源码在断网环境构建完整镜像。保留源码版本、套件与镜像摘要，以及 `--metadata-out` 记录。完整构建还会生成浏览器面板并带入内置技能。面板、技能、云端启动代码或其他基础输入变化时需重建完整镜像。
2. 同机开发可直接使用 `--local-only` 的本地镜像。跨机交付按原有签发和验签流程导入。可以用 `docker image load --input "$VERIFIED_TAR"` 载入已验归档，或用 `docker image pull "$APPROVED_REPO_DIGEST"` 拉取已核验的仓库摘要。Git 源码地址不能当作镜像地址。保留镜像仓库的原始摘要和本机的镜像 ID，两者可能不同。
3. 按[运维命令](../../offline/README-OFFLINE.md#单独运维云端-dsh-容器)依次部署、查询、手动换版和回退。备份应包含停止写入后的完整部署目录及独立留存的镜像。先验证恢复方法和数据格式兼容性。回退不会撤销已写入的数据。
4. 原生入口仅在容器内回环地址和私有 Unix 套接字可达。就绪前验证原生登录和首页，日常检查匿名访问仍需认证。健康结果不保证模型或其他插件可用。排障时先看 `status` 中的 `pending`、实际运行的 `imageId` 和 `logs`。切勿打印、复制给成员或记录原生临时登录链接。不要发布 7860 端口或对公网转发套接字。

仅在宿主机部署时，客户端不对外开放。要接入管理台和门户，先[绑定同机站点](../../nas/README.md#接入同宿主机的独立云端-dsh)，再从管理台的“运行环境 → Agent”进入维护界面，按需要指定独享使用人或启用多用户后授权多名成员。实例名、镜像和租户登记都不授予使用权。授权、维护和改派规则见 [ADR 0025](../../../docs/adr/0025-cloud-dsh-entry.md)。安装的原生插件能以本客户端身份执行代码，安装前需确认来源。

完整构建使用 `../scripts/build-real-dsh.mjs` 和匹配的已签 Linux 开发套件。Docker 构建固定 Node 镜像，断网运行，使用已缓存的 Corepack、pnpm 11.28.6 和 workspace lock 离线构建面板。云端 DSH 直接加载 Auriga 插件，身份由入口和成员会话确定。桌面版继续独立构建和校验本地凭据代理。

连接外网只发生在维护者准备固定输入时。现场缺缓存、签名、对应源码锁或实际镜像时明确失败，不回退到在线 npm/Corepack。运行镜像不带入面板构建目录、编译依赖或 npm/pnpm 内容缓存。Corepack 的 pnpm 11.28.6 保留既有 workspace 构建用途，云端客户端按下文的固定路径和版本调用运行工具。

固定 Node24.22.3 内的 Corepack0.36.0 使用 `install -g --cache-only` 时只导入缓存，不设置默认版本。toolchain 导入已验归档后，再用 `corepack install -g pnpm@11.28.6` 从该缓存激活精确构建版本，随后启用 shim 并核 `pnpm --version`。这一步保持 `COREPACK_ENABLE_NETWORK=0` 和 RUN 断网；缺缓存仍失败，不查询或采用 latest。仅导入缓存会让无项目目录下的裸 pnpm 命令尝试查询默认版本，不能据此判断归档未导入。

## 完整镜像的同锁开发输入

平台安装和客户端镜像独立构建。平台的 Compose 准备脚本不构建 DSH。需要制作客户端镜像时，从仓库根目录单独调用 `deploy/compose/scripts/build-real-dsh.mjs`，它使用本目录的 Dockerfile。

新增 `build.runtimeDependencies` 是固定四项 artifact，每项沿原 `{url,sha256}` 格式：`manifest`、`corepack`、`webCache`、`npmCache`，文件分别为 `runtime-dependencies.json`、`corepack.tgz`、`web-cache.tar.gz`、`npm-cache.tar.gz`。前两个归档直接复用现有 Web 输入原字节；npm cache 按当前 0.3.0-rc.3 和插件生产 lock 补齐，只封装 `_cacache`。系统依赖包和 SDK npm 缓存分别准备。

维护者在已核验的 Node24.22.3/npm11.19.1 Linux amd64 工具镜像中，把源码和旧 Web 输入只读绑定，输出绑定到独立空目录，执行：

```sh
export AURIGA_DSH_WEB_INPUTS_DIR=/approved/inputs/web
export AURIGA_DSH_NODE_IMAGE_CONFIG=sha256:bf02aa31cbbc82abe0aa534d4cb1be22ea108bd3afd9087dfac4deb691be30d0
# 可选续用已核 SHA256、根目录为 _cacache 的旧 npm 缓存归档：
# export AURIGA_DSH_PREPARE_NPM_CACHE_TAR=/approved/dsh-npm-cache.tar.gz
# export AURIGA_DSH_PREPARE_NPM_CACHE_SHA256=<已批准的完整原件SHA256>
sh deploy/nas/offline-build/dsh-inputs.sh prepare /absolute/empty/runtime-dependencies
```

prepare 先验 Web 的原 `SHA256SUMS` 和 pnpm lock，保留其旧 source-lock 原件，以新 envelope 登记当前九项依赖文件的原字节 SHA、旧 Web seed SHA、三个缓存归档 SHA/长度和原 Node manifest→config 对应。新增 exports 等 manifest 字节变化必须重封当前 envelope；缓存本身不变可复用。它只在连接外网的准备阶段运行现有锁的 npm ci、始终 ignore-scripts；node_modules、项目源码、npmrc、日志和预制程序 不进入输入。最终完整断网构建仍须证明两个管理器的缓存确实齐全，不能只凭 envelope 存在验收。

把输出四个原件及脚本打印的 SHA256 作为 `build.runtimeDependencies` 的四项输入。`build.tools.runtime` 登记同一受信 Node 镜像的原 manifest 引用（允许相同 digest 的镜像仓库）或已验 config `sha256:bf02a…`；原 source manifest pin `e0e98…` 不变。devkit 沿原签名/锁键/逐文件 blob 流程保存四项与 `images/tool-runtime.tar`，没有新的外层归档协议。源码和开发套件都必须使用本批新源码配方，不修改旧已签包。

现场沿原 `./auriga devkit verify <套件目录>` 绑定源码；在现有 Node 命令环境运行完整入口，例如：

```sh
node deploy/compose/scripts/build-real-dsh.mjs --local-only --image-tag 127.0.0.1:5000/auriga/real-dsh:site-build
```

入口从已签 standalone/cumulative 套件自动选对应缓存，并用已批准源码包的公钥验签、比源码锁和每个原件 SHA。Git checkout 维护构建可用 `AURIGA_REAL_DSH_VERIFY_KEY` 指定原独立批准公钥。基镜像从套件固定用途取受控派生 tag；镜像未加载时只加载已核摘要的套件 image tar，再核 Docker-save 中唯一 Config/RepoTags、config JSON SHA/OS/arch 和本地 inspect 身份。classic engine 的 config Id 与 containerd 的 manifest Id 分别核对，不互相推断，也不接受任意本地 tag。

维护者尚未打出已签 devkit 时，可显式使用 `AURIGA_REAL_DSH_DEPENDENCIES_DIR=<上述目录>`、`AURIGA_REAL_DSH_DEPENDENCIES_SHA256=<独立批准的manifest SHA>`、原固定 `NODE_IMAGE=<versions.json中的原manifest引用>` 和下一节的 runtime TGZ 输入。缺独立摘要不接受目录自证。context 只复制这四个固定文件，复制前后均验证，文件摘要流式读取；临时目录需要足够空间，可用现有 `TMPDIR` 指向专用 SSD 工作目录。

已核原始 Node Docker-save 归档但本地 daemon 未保留 canonical RepoDigest 时，维护阶段可改用显式 `AURIGA_REAL_DSH_NODE_ARCHIVE=<绝对路径/node-runtime-24.22.3-e0e989b9.tar>` 与 `AURIGA_REAL_DSH_NODE_ARCHIVE_SHA256=<独立批准的原件SHA256>`，并取消 `NODE_IMAGE`；仍必须同时提供上述显式依赖目录及其独立 manifest SHA。该入口先重核同一 envelope、源码固定 manifest/config，再核原件 SHA、文件名、唯一 Docker-save manifest/Config/RepoTag、实际 config 字节和平台；重复 tar 成员、重复 JSON 键或重复 tag 均拒。FROM 只能是按固定源码版本和原 manifest 前8位派生的 `auriga-input/node-runtime:24.22.3-e0e989b9`，加载后再次检查实际 config/manifest 身份。不能传任意 tag、用两种 base 输入并用或借此覆盖默认已签套件路径；它只是有独立摘要的开发输入，不是签名套件。本批原件为81,084,416B、SHA256 `a9b56ea5f261caa7e21f4734f706ca7926573d251ee970e225d2f1aebdbcc313`，对应 config `bf02a…`，没有修改原 source manifest `e0e98…`。

完整配方用原 corepack cache-only 恢复构建 pnpm；面板只从原 store/policy-cache 执行 offline frozen install，两次生产 npm ci 只从独立临时 `_cacache` 离线恢复。临时 cache 不进入最终镜像；保留缓存 envelope 进入 `/opt/fixture` 与运行镜像 manifest，绑定实际构建输入。没有更改任何依赖版本，也不在 source-only 发行增加我方预制安装包。

## 固定运行 pnpm 输入

云端客户端使用只读 `/opt/auriga-tools/pnpm/node_modules/pnpm/bin/pnpm.cjs`，由当前受信 Node executable 显式启动。`tooling/package.json` 与 `tooling/package-lock.json` 只封装安装器 `clients/installer/upstream.json` 已批准的 pnpm **11.28.5** 与同一 npm SHA512，不升级 Node/DSH/pnpm。正式 Linux 镜像仍固定 Node 24.22.3/npm 11.19.1，满足该 pnpm 的 `>=22.13` engine；Windows 安装器同步固定 Node 24.22.3。

维护者准备原始 `pnpm-11.28.5.tgz`：复用已批准的原始包缓存/Forgejo 原件，来源 URL 和 SHA512 均在上述 lock。不得重打包已安装的 `payload/tools/pnpm` 树冒充原始 npm TGZ。连网输入准备和现场断网构建分开；构建不会下载或运行 `pnpm install` 来补工具。纯字节验证及输出发行索引所需 SHA256：

```sh
node deploy/compose/real-dsh/tooling.mjs source-input /approved/auriga-source /approved/pnpm-11.28.5.tgz
```

Linux 发行索引 `build.runtimeTooling` 填 `{ "url": "<原始TGZ绝对路径或批准镜像URL>", "sha256": "<上述验证输出>" }`。新源码出 devkit 时该输入必需，原始包会保存为 `cache/runtime-tooling.tgz` 并进入签名清单、依赖锁键和累积套件 blob；不得修改旧已签包。现场先沿原命令 `./auriga devkit verify <套件目录>`，完整构建的 checked context 自动从 `.auriga-devkit.json` 对应版本取得该包，再核套件 SHA256 与源码固定 SHA512。源码 checkout 维护构建可显式设置 `AURIGA_REAL_DSH_TOOLING_TARBALL=/approved/pnpm-11.28.5.tgz`。缺输入或任一摘要不符在调用 Docker 前拒绝。

完整 Docker 配方在 `--network=none` 阶段将已验原始 TGZ 写入独立临时 npm cache，再按同一 lock 执行 `npm ci --offline --ignore-scripts --bin-links=false`，复制成固定 `/opt/auriga-tools/pnpm`。临时 cache 和原始 TGZ 不进入最终镜像。最终 manifest 覆盖完整工具树、锁、pin 和校验代码；构建沿原 bin/native 规则规范可执行 mode，并以运行 UID 用同一 Node + 固定 cjs 入口核精确版本。SDK/Auriga/工具层由实例只读 rootfs 提供，profile/store/cache 写本人 quota home。

固定运行工具与完整构建缓存分开核验。实际完整镜像、Linux 权限及正常市场页仍须串行验证；源码接线和纯 fixture 不代表真实冷构建已成功。

## 可选的插件 PostgreSQL

需要为插件提供内置数据库时，在**完整构建**前把 `AURIGA_REAL_DSH_POSTGRES_ARCHIVE` 设为本机 Linux x64 归档的绝对路径。使用与源码中 [PostgreSQL 锁文件](../../../clients/installer/locks/postgres-linux-x64.json) 一致的原件。构建只读离线文件，入包前和断网构建时分别核对大小和 SHA-256，解包后检查三个可执行文件的版本。路径不存在、有符号链接或内容不符会终止构建。构建记录中的 `runtime-tooling/postgres.tgz` 可用于核对输入摘要。

未设置此变量的完整构建沿用原有方式，镜像不内置插件数据库。增量构建保留基础镜像的运行时，若要新增、更换或移除数据库，请使用完整构建。更新时保留原实例数据目录。使用数据库的实例切换镜像前，需确认目标镜像仍提供兼容版本的数据库。

运行时只有一个 PostgreSQL 进程组。维护端和共享成员各有独立数据库，个人进程退出不会删除其数据。分库适合可信团队的日常使用，所有进程仍在同一容器中运行。验收时让两个已获授权的成员分别进入，在同名表中写入不同内容，撤销其中一人的授权，核对另一人仍可读写。重新授权后检查原内容。详细约定见[插件数据库说明](../../../docs/dev/plugin-postgres.zh.md)。

## 增量构建

仅更新插件源码时，可以用增量配方复用运行时、面板、技能和云端启动器。

构建器可能为 `FROM <仓库>@sha256:…` 重新向镜像仓库请求清单。即使本机已经有完整镜像，也要确认构建器能按摘要访问现场的 OCI 镜像仓库（例如 Gitea 的容器镜像库）。只有离线开发套件、仓库不可达时，使用上面的完整构建流程。已经导入的成品镜像仍可直接用于部署、升级和回退。

核验上一份签发包、镜像来源和摘要，确认镜像不含用户主目录、现场配置或秘密。下面以本机回环仓库为例。从仓库根目录执行，替换完整摘要。

```sh
node deploy/compose/scripts/build-real-dsh-incremental.mjs \
  --base-runtime-image "127.0.0.1:5000/auriga/real-dsh@sha256:<完整摘要>" \
  --image-tag 127.0.0.1:5000/auriga/real-dsh:plugin-update
```

增量入口在复制前检查工作树根、白名单输入的每级路径及源码树中的链接，然后交给 Docker 使用私有临时上下文。此前以仓库根为上下文直接运行 `docker build -f deploy/compose/real-dsh/Dockerfile.incremental .` 的调用需迁移到上面的脚本，配方的 `COPY` 路径现在以脚本生成的上下文为准。脚本构建并标记本地镜像，仍由运营者按下一步流程推送和签发。

增量构建先校验基础镜像清单和实际文件，检查 DSH、插件、运行工具的包与锁文件，核对 Node、npm、DSH、pnpm 的实际版本和构建脚本。插件的生产锁文件由原始输入重新推导并逐字比对。`client-source.sha256` 还覆盖构建配方、面板、技能、云端启动器、信任配置和参与构建的依赖声明。任一固定输入变化或缺少校验信息时，需要先完整构建一次。

增量构建会整体替换镜像内的插件 `src`，移除已删除的源码，重新生成文件清单。完整和增量构建都会以 UID/GID 200000 在断网环境校验运行工具、DSH 原生模块和 Auriga 插件公开入口。这里只加载入口，不启动 DSH，也不使用现场凭据。增量命令仅对已为 `0755` 的普通文件省略重复的 chmod，避免把未改动的大文件复制进新层。

若需要发布签发包，先推送镜像并固定新摘要。现有 `collect-runtime-proofs.mjs` 使用获准的本机回环仓库，不能直接读取远端 Gitea。按签发流程在该仓库核验实际制品，再签发和导入。向其他仓库分发时还要核对镜像摘要。构建或导入完成后，仍需单独执行 `./auriga dsh upgrade`，并从管理台和门户分别验证。

纯 fixture 验证：`node --test deploy/compose/real-dsh/incremental.test.mjs`。实际 Docker 构建、层复用、运行时证明和 NAS 验收另行串行执行。
