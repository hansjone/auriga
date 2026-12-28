# 插件内置 PostgreSQL 数据库设计

状态：已确认（2026-12-21）

## 1. 目标与原则

为 Auriga 体系下的各类 DSH 插件提供统一、极简、轻量化的内置 PostgreSQL 17（支持 `pgvector`）数据底座，覆盖**桌面端（Auriga Desktop）**、**云端独享 DSH** 和**云端共享 DSH** 三种宿主形态：

1. **三端统一模型（1 实例 + 按用户建库 + 按插件建 Schema）**：
   - 每个宿主（桌面端本机、云端独享容器、云端共享容器）仅运行 **1 个** 轻量 PostgreSQL 17 实例，避免多成员内存叠加。
   - **一级隔离（Database）**：按稳定用户 ID 建独立数据库 `u_<user_id>`（例如 UUID 去掉横杠后的小写十六进制；维护进程用 `u_maintenance`，桌面端未登录/离线模式兜底用 `u_local`）。**不向默认 `postgres` 系统库写入任何业务数据**。
   - **二级隔离（Schema）**：插件连接当前用户的数据库后，按插件名自行创建并管理二级命名空间（`CREATE SCHEMA IF NOT EXISTS <plugin_name>`），天然避免重名表冲突，同时支持插件间直接跨 Schema 联查。
2. **全员超级用户 + 强密码认证（由 Auriga 统一代登录）**：
   - 本实例**仅存放插件数据**，与 Auriga 平台核心 PG（`iam/org/workspace/audit`）完全物理隔离。
   - 所有插件均使用 `postgres` 超级用户直连本地回环地址（`127.0.0.1`），但**强制启用 `scram-sha-256` 密码认证**（拒绝免密 `trust`），首次初始化生成 256-bit 随机强密码并保存在仅属主可读的 `pg.secret` / `pg.json`（`0600`）中，由 Auriga 统一注入给受管 DSH、插件及 `auriga-pg` 工具，防止本机其他未授权应用直接连入。
3. **轻量化与离线友好**：
   - 二进制裁剪必含 `postgres`、`initdb`、`pg_ctl` 及核心 `lib/`、`share/`（`psql`/`pg_dump`/`pg_restore` 与 `pgvector` 为可选附加），去掉文档、头文件、pgAdmin 与调试符号，压缩包体积仅约 22~29 MB；建库、Schema 管理与 `pg sql` 查询由内置零依赖 PostgreSQL Wire Protocol v3 客户端（原生支持 `SCRAM-SHA-256` 与 `RowDescription` 列名解析）完成，无需强依赖 `psql` 二进制。
   - 默认轻量配置：`shared_buffers = 32MB`、`work_mem = 4MB`、`maintenance_work_mem = 16MB`、`max_connections = 30`、`max_wal_size = 128MB`、`listen_addresses = '127.0.0.1'`，空闲常驻内存约 30~50 MB。
   - 锁定主版本为 PostgreSQL 17，避免跨大版本二进制数据目录迁移成本。

## 2. 统一环境变量与配套操作工具

宿主在启动 DSH（及每个成员进程 / 任务上下文）时统一注入以下环境变量：

| 变量            | 说明                                                      | 示例                                                     |
| :-------------- | :-------------------------------------------------------- | :------------------------------------------------------- |
| `AURIGA_PG_URL` | 当前用户专属库的完整连接串（含强密码）                    | `postgresql://postgres:<secret>@127.0.0.1:65432/u_9f8e...` |
| `AURIGA_PG_BIN` | 内置 PG 客户端工具目录（`psql`/`pg_dump`/`pg_restore`）   | `<runtime>/postgres/bin`                                 |
| `PGHOST`        | PG 官方标准主机变量                                       | `127.0.0.1`                                              |
| `PGPORT`        | PG 官方标准端口变量（优先 `65432`，冲突自动回退空闲端口） | `65432`                                                  |
| `PGUSER`        | PG 官方标准用户变量                                       | `postgres`                                               |
| `PGPASSWORD`    | PG 官方标准密码变量（宿主生成并注入，勿打印或持久化）     | `<64-hex-secret>`                                        |
| `PGDATABASE`    | 当前用户专属库名（不指向默认 `postgres`）                 | `u_9f8e7d...`                                            |

配套操作能力：

- **免参 `psql` / `pg_dump`**：将内置 `postgres/bin` 加入受管 `PATH`，配合已注入的 `PGHOST/PGPORT/PGUSER/PGDATABASE`，用户、Agent 或插件直接执行 `psql` 默认即登录当前用户的专属库，执行 `pg_dump` 默认即备份当前用户的库。
- **桌面端 CLI 快捷命令**：`auriga-desktop pg <status|url|ensure|psql|dump>`，支持查看运行状态、打印连接串、手动确保用户库、打开当前用户 `psql` 终端和导出备份。
- **桌面端换号动态感知**：`auriga-dsh` 注册 `shellEnv` contributor，随当前登录账号（`accountId`/`empNo`）动态解析并按需建库，自动将任务环境的 `AURIGA_PG_URL` 与 `PGDATABASE` 切换到当前登录用户专属库。
- **插件侧约定辅助**：提供极简 helper（如 `ensurePluginSchema(name)`），方便插件一键创建/切换自身 Schema。

## 3. 生命周期与健壮性边界

1. **数据目录**：
   - 桌面端：`<DataHome>/auriga/pgdata`，运行态描述文件 `<DataHome>/auriga/pg.json`（含 `host`/`port`/`user`/`pid`/`binDir`/`pgvector`）。版本升级、回滚和重装均保留用户数据。
   - 云端：`/home/dsh/pgdata`（位于持久化卷内），运行态描述文件 `/home/dsh/pg.json`。
2. **首次初始化与旧库加固**：`initdb -U postgres --encoding=UTF8 --locale=C --auth=scram-sha-256 --pwfile=<tmp>`，规避 Windows 中文环境区域编码问题并强制密码认证；已有旧版 `trust` 数据目录升级启动时自动设置随机密码并重写 `pg_hba.conf` 为 `scram-sha-256` 后热重载，不丢数据。
3. **崩溃残留清理**：启动前检查 `pgdata/postmaster.pid`，若记录的 PID 已不存在则自动清理僵尸锁文件后再拉起。
4. **优雅停止**：桌面端退出或云端容器收到 `SIGTERM`/`SIGINT` 时执行 `pg_ctl stop -m fast` 并带超时兜底。
5. **Windows 管理员 / 关闭 UAC 兼容**：在 Windows 管理员权限或关闭 UAC（`EnableLUA = 0`）环境下，启动前自动为 `pgdata` 补齐当前用户自身 SID 的显式完全控制权限（`icacls <dataDir> /grant "*<SID>:(OI)(CI)F"`），随后由 `initdb.exe` 与 `pg_ctl.exe` 内置的 `CreateRestrictedToken` 自动降权启动，无需强求用户开启 UAC。
6. **pgvector 自动启用**：若内置运行时包含 `vector.control`，在为每个用户自动 `CREATE DATABASE` 时顺带执行 `CREATE EXTENSION IF NOT EXISTS vector;`。
