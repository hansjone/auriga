# NAS 离线制品的现场安装和重建

本说明供发布手册引用。平台为 Linux amd64，目标 Docker Engine 为 26.1.4。当前源码重建已在 Docker Engine 29.1.3 的断网容器中验证 Go 目标、改码后的 agent 镜像和前端三项构建。完整安装及发布组合须在目标 Engine、随包 Compose 和只允许 Forgejo 的网络中验收。

## 目录与版本

同一主机上分开存放安装数据、平台发行包、云端客户端数据和重建输出。记录精确源码提交、架构、工具链、依赖归档校验和，以及每个客户端当前和上一镜像 ID。

~~~text
/srv/auriga/releases/<release>/     服务端发布包、基镜像、工具及 SHA-256
/srv/auriga/clients/               独立 DSH 数据根，按实例持久化个人目录和运维记录
/srv/auriga/rebuild/<commit>/      锁定的源码重建输入
/srv/auriga/auriga-data/                  stack.env、持久数据、密钥和安装收据
/srv/auriga/backup/<checkpoint>/   可恢复的数据库与安装材料备份
~~~

从 Forgejo 制品索引下载实际发行单列出的文件。按 `PARTS.SHA256SUMS` 顺序复原分卷并核对整包 SHA-256，再解包到空发行目录。记录本机 `uname -m`、`docker version`、`docker compose version` 和 `docker buildx version`。Docker 26.1.4 上游打包带 Compose 2.27.1 和 Buildx 0.14.1。照发行单配置该发行已核验的 Compose 插件，使用独立 CLI 插件在目标 Engine 上验证。现场导入用 `docker image load -i`，按已核的单平台归档选择镜像。[Docker 26.1.4 说明](https://docs.docker.com/engine/release-notes/26.1/#2614) [Compose 插件安装](https://docs.docker.com/compose/install/linux/#install-the-plugin-manually)

发行单同时列出镜像运输摘要和目标 Engine 导入证据。不同存储驱动可能报告不同镜像 ID，以目标机校验后输出的值为准。

## 首装检查

1. 导入该发行的 PostgreSQL、NATS、registry 及其他经批准的基础镜像。在服务端包内运行已验摘要的 `load-images.sh`，保存它输出的目标 Engine 镜像 ID。
2. 选择 domain、ip 或 proxy 网络模式，填写 `stack.env` 中的镜像引用和数据根。新站点的数据根只预置 `stack.env`。访问配置放在数据根之外。
3. 按[站点首装说明](../../../docs/dev/nas.md#初始化启动停止)运行下列命令，随后通过私密终端取得应急凭据，登录管理台并验证成员邀请。在创建云端客户端前，门户中应无默认 Agent。记录脱敏的验收结果。
4. 需要云端客户端时，按[独立部署说明](../../offline/README-OFFLINE.md#单独运维云端-dsh-容器)运行 `dsh link --site` 登记独立数据根，再用 `dsh deploy` 部署实例。管理员从管理台维护，获授权成员从门户选择客户端。

~~~sh
release=/srv/auriga/releases/example-release
export AURIGA_DATA_ROOT=/srv/auriga/auriga-data
chmod 0755 "$release/deploy-nas/bin/auriga-nas-bootstrap"
sh "$release/deploy-nas/scripts/load-images.sh" "$release"
# 依据输出的镜像 ID 和已审核配置编辑 stack.env 后继续。
sh "$release/deploy-nas/scripts/init.sh"
sh "$release/deploy-nas/scripts/preflight.sh"
sh "$release/deploy-nas/scripts/network-preflight.sh"
sh "$release/deploy-nas/scripts/start.sh"
~~~

## 从源码重建

从 Forgejo 检出与依赖清单同版的源码，在自己的分支记录改动。用独立输出目录，按构建说明恢复和校验工具链镜像、依赖归档、系统包。源代码编译容器只挂只读源码和依赖，以及独立输出目录，使用 `--network none --pull never`。完全禁网前预装已审核的基镜像并核对身份。

- agent/bifrost 由 Go 程序及其系统包组装。edge 同时需要 Go 与前端输出。platform 需要 Maven 产生的平台 JAR 和系统包。operator 使用锁定 Python wheel。
- 修改锁文件或上游镜像配方时，制品维护机重新采集输入并发布新的清单。只改 `.go`、前端或 Java 源码时在原锁的依赖归档上重建，记录新提交、镜像摘要和正常使用入口的验证结果。
- 装配后按公开服务端工作流重新生成归档、`images/manifest.json` 和 SHA-256，走服务端 `image-check`、`load-images.sh` 和目标机验证。生产启动使用此次经审核的整套发行。[重建配方](README.zh.md)

## 升级及恢复

1. 平台升级前保留上一发行、访问配置、`stack.env` 和镜像 ID。在一致的检查点备份数据库、消息持久卷、安装收据和数据根，先在隔离环境演练恢复。
2. 加载平台镜像并核对目标 Engine 上的 ID，完成该版本规定的数据库变更并复验正常入口。若需恢复平台，按[服务端升级检查点](../scripts/upgrade-admin.md)恢复兼容版本，或一起恢复旧服务及同一检查点的数据库和数据根。
3. 单个 DSH 换版前备份其数据根。按[启停、升级与回退](../../offline/README-OFFLINE.md#启停升级与回退)选择新镜像升级，必要时手动退回上一镜像。镜像回退保留当前数据，不能代替数据恢复。再从管理台和门户核对配置、会话与访问范围。
