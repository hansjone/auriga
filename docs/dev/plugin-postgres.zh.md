# 插件内置 PostgreSQL 开发者接入指南

桌面端、云端独享 DSH 和云端共享 DSH 支持内置 PostgreSQL 17.5。使用前需确认安装包或镜像包含运行时，插件也应处理数据库不可用的情况。云端打包方式见[完整镜像的可选数据库输入](../../deploy/compose/real-dsh/README.md#可选的插件-postgresql)。

---

## 1. 两级数据模型（三端完全一致）

```text
内置 PostgreSQL 17.5（127.0.0.1，超级用户 postgres 直连）
 ├── Database: u_<user_id>       ← 宿主按当前用户自动创建并隔离（绝不使用默认 postgres 库）
 │    ├── Schema: my_plugin      ← 插件在当前用户库内自建 Schema 放自己的表
 │    ├── Schema: dsh_ops_cron
 │    └── ...
 └── Database: u_<other_user>
```

核心约定：

- **不要连接或写入默认 `postgres` 库**：直接使用宿主注入的 `AURIGA_PG_URL`（已默认指向当前用户的 `u_<user_id>` 库）。
- **每个插件必须建自己的 Schema**：首次启动时执行 `CREATE SCHEMA IF NOT EXISTS <plugin_schema>;`，所有表建在自己的 Schema 下，避免不同插件表名冲突；同时保留了跨插件 Schema 联查的能力。
- **跟随当前进程的连接配置**。桌面端未登录时使用 `u_local`，登录或切换账号后使用对应用户库。云端维护和个人独享共用主进程的 `u_maintenance`。团队共享为每位成员创建独立进程和成员库。请直接使用注入的连接地址，避免自行拼接库名。各成员共用容器和数据库服务，适用于彼此信任的团队。

---

## 2. 自动注入的环境变量

DSH 与所有插件/任务子进程会自动获得以下环境变量：

| 变量名          | 说明                                   | 示例                                                       |
| :-------------- | :------------------------------------- | :--------------------------------------------------------- |
| `AURIGA_PG_URL` | 当前用户专属库的完整连接串（含强密码） | `postgresql://postgres:<secret>@127.0.0.1:65432/u_009527`  |
| `PGHOST`        | PG 主机（固定本地回环）                | `127.0.0.1`                                                |
| `PGPORT`        | PG 端口（优先 `65432`，冲突自动回退）  | `65432`                                                    |
| `PGUSER`        | PG 用户                                | `postgres`                                                 |
| `PGPASSWORD`    | PG 强密码（宿主注入，勿打印或硬编码）  | `<64-hex-secret>`                                          |
| `PGDATABASE`    | 当前用户专属库名                       | `u_009527`                                                 |
| `AURIGA_PG_BIN` | 内置 PG 二进制目录（若存在）           | `<runtime>/postgres/bin`                                   |

---

## 3. 快速接入模板

### 3.1 使用 `auriga-dsh/library` 内置 Helper（推荐，Node.js）

```js
import { getPluginPostgresConfig } from 'auriga-dsh/library';
import pg from 'pg';

const cfg = getPluginPostgresConfig('my-plugin');
if (!cfg) throw new Error('Auriga 内置 PostgreSQL 未启用');

// cfg.url 已自动附带 ?options=-c search_path=my_plugin,public
const pool = new pg.Pool({ connectionString: cfg.url });

// 首次建 Schema（幂等）
await pool.query(cfg.createSchemaSql);

// 之后直接建表和读写，自动落在 my_plugin schema 下
await pool.query(`
  CREATE TABLE IF NOT EXISTS notes (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`);
```

### 3.2 纯环境变量接入（Node.js / `pg`）

```js
import pg from 'pg';

const SCHEMA = 'my_plugin';
const pool = new pg.Pool({ connectionString: process.env.AURIGA_PG_URL });

await pool.query(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`);
await pool.query(`
  CREATE TABLE IF NOT EXISTS "${SCHEMA}".items (
    id BIGSERIAL PRIMARY KEY,
    payload JSONB NOT NULL
  )
`);
```

### 3.3 Python（`psycopg` v3）

```python
import os
import psycopg

SCHEMA = "my_plugin"
conn_url = os.environ["AURIGA_PG_URL"]

with psycopg.connect(conn_url, autocommit=True) as conn:
    conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{SCHEMA}"')
    conn.execute(f'SET search_path TO "{SCHEMA}", public')
    conn.execute("""
        CREATE TABLE IF NOT EXISTS items (
            id BIGSERIAL PRIMARY KEY,
            payload JSONB NOT NULL
        )
    """)
```

### 3.4 Go（`pgx/v5`）

```go
package main

import (
	"context"
	"os"

	"github.com/jackc/pgx/v5/pgxpool"
)

func openPluginDB(ctx context.Context) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, os.Getenv("AURIGA_PG_URL"))
	if err != nil {
		return nil, err
	}
	_, err = pool.Exec(ctx, `CREATE SCHEMA IF NOT EXISTS my_plugin`)
	return pool, err
}
```

---

## 4. 配套调试工具

### 4.1 桌面端快捷命令 `auriga-pg`

安装完成后，`<安装目录>\bin\` 下自带 `auriga-pg.cmd`（Windows）和 `auriga-pg`（Linux），也可通过 `auriga-desktop pg ...` 调用，内置零依赖原生线协议客户端，**不依赖外部 `psql`**：

```powershell
# 查看内置 PG 运行状态、端口、数据目录与连接串
<安装目录>\bin\auriga-pg.cmd status

# 获取当前用户库连接串（可直接复制给 DBeaver / Navicat / DataGrip）
<安装目录>\bin\auriga-pg.cmd url

# 列出当前用户库中所有插件已创建的 Schema
<安装目录>\bin\auriga-pg.cmd schemas

# 直接执行任意 SQL（自动连入当前用户库）
<安装目录>\bin\auriga-pg.cmd sql "SELECT version(), current_database();"

# 指定用户 ID 查看或初始化其专属库
<安装目录>\bin\auriga-pg.cmd ensure --user 009527
```

### 4.2 用 DBeaver / Navicat / DataGrip 图形化直连

1. 确保 Auriga 桌面端已运行（或先执行 `auriga-pg start`），再运行 `auriga-pg url` 获取当前含密码的连接串（例如 `postgresql://postgres:<secret>@127.0.0.1:65432/u_009527`）。
2. 在数据库客户端里按连接串中的主机 `127.0.0.1`、端口 `65432`（或实际回退端口）、数据库 `u_009527`、用户 `postgres` 与对应密码直连即可查看和管理所有插件 Schema。

---

## 5. 常见注意事项

- **连接池控制**：内置实例为轻量化调优（默认 `max_connections = 30`、`shared_buffers = 32MB`），单个插件建议将连接池 `max` 设为 `2~5`，避免占满连接数。
- **内置工具裁剪**：为将客户端增量压在 ~29 MB（Windows）/ ~22 MB（Linux），内置包只保留 `postgres`/`initdb`/`pg_ctl`，日常查库优先使用 `auriga-pg sql` 或图形化客户端。
- **Windows 关 UAC / 管理员环境**：内置运行时已自动为 `pgdata` 补齐当前用户 SID 权限并通过 `initdb`/`pg_ctl` 内置受限令牌降权启动，**无需修改系统 UAC 设置**。
- **数据保留位置**：桌面端数据位于 `<DataHome>\auriga\pgdata`，云端位于 `/home/dsh/pgdata`，客户端升级与回滚均不会删除用户数据。

---

## 6. 工具或内置 PG 不可用时怎么办

如果遇到 `AURIGA_PG_URL` 为空、`getPluginPostgresConfig()` 返回 `null`、`auriga-pg` 报错或连不上库，按以下顺序快速处理：

1. **先看状态**：运行 `<安装目录>\bin\auriga-pg.cmd status`（Linux：`auriga-pg status`）：
   - `bundled: false`：当前客户端/镜像版本未打包内置 PG 运行时（需升级到包含 PG 17.5 运行时的版本，或本地开发时自行启动一个 PG 并手动设置 `AURIGA_PG_URL`）。
   - `bundled: true` 但 `running: false`：查看 `<DataHome>\auriga\pgdata\auriga-pg.log`（云端看 `/home/dsh/pgdata/auriga-pg.log`）定位启动失败原因（如端口冲突、目录只读或被杀软拦截）。
2. **`auriga-pg` 快捷脚本不可用**（例如在老版本客户端、云端容器内或纯本地开发机上）：
   - 桌面端可直接调用底层 CLI：`node "<安装目录>\versions\<当前版本>\auriga\runtime\cli.mjs" pg status --root "<安装目录>"`；
   - 云端或有任意 PG 驱动/客户端时，直接读取环境变量 `AURIGA_PG_URL` 或 `<DataHome>/auriga/pg.json` 中的 `host`/`port` 连接即可。
3. **插件侧优雅降级**：
   - 插件初始化时应先判断 `process.env.AURIGA_PG_URL`（或 `getPluginPostgresConfig(...)`）是否存在；不可用时不要拖垮整个 DSH 启动，给出清晰中文提示（如“当前环境未启用 Auriga 内置 PostgreSQL，请升级客户端或手动配置 `AURIGA_PG_URL`”），或按需回退到插件本地文件/SQLite 存储。
