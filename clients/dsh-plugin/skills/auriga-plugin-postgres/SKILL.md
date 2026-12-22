---
name: auriga-plugin-postgres
description: Use Auriga's embedded lightweight PostgreSQL 17 database when developing, debugging, or querying data for DSH plugins across Desktop and Cloud.
---

# Auriga 内置插件 PostgreSQL 使用指南

Auriga 在桌面端、云端独享和云端共享环境中统一内置了轻量级 PostgreSQL 17.5 实例，供所有插件直接读写。

## 核心规则

1. **只连当前用户专属库**：从环境变量 `AURIGA_PG_URL`（或标准 `PGHOST`/`PGPORT`/`PGUSER`/`PGDATABASE`）读取连接信息，默认已指向当前用户专属数据库 `u_<user_id>`（未登录兜底 `u_local`）。**禁止向默认 `postgres` 系统库建表或写数据**。
2. **每个插件自建独立 Schema**：连接后先执行幂等建 Schema：
   `CREATE SCHEMA IF NOT EXISTS "<plugin_schema>";`
   所有业务表必须放在插件自己的 Schema 下（不要全部堆进 `public`），命名统一小写下划线（如 `dsh_memwiki`、`ops_cron`）。
3. **控制连接池大小**：内置实例默认 `max_connections = 30`，单插件连接池建议 `max: 2~5`。
4. **认证方式**：仅监听 `127.0.0.1`，超级用户 `postgres` 本地 `trust` 直连（无需密码）。

## 快速接入代码

### Node.js（推荐使用 `auriga-dsh/library` Helper）

```js
import { getPluginPostgresConfig } from 'auriga-dsh/library';
import pg from 'pg';

const cfg = getPluginPostgresConfig('my-plugin');
if (!cfg) throw new Error('AURIGA_PG_URL unavailable');
const pool = new pg.Pool({ connectionString: cfg.url, max: 4 });
await pool.query(cfg.createSchemaSql);
```

若未依赖 `auriga-dsh`，直接读取 `process.env.AURIGA_PG_URL` 并 `CREATE SCHEMA IF NOT EXISTS my_plugin` 即可。

### Python

```python
import os, psycopg
with psycopg.connect(os.environ["AURIGA_PG_URL"], autocommit=True) as conn:
    conn.execute('CREATE SCHEMA IF NOT EXISTS "my_plugin"')
    conn.execute('SET search_path TO "my_plugin", public')
```

## 常用排查与查询命令（桌面端）

内置精简包不含 `psql`，请使用自带的 `auriga-pg` 快捷命令（走原生线协议）：

- 查看状态与端口：`<AurigaRoot>\bin\auriga-pg.cmd status`（Linux：`<AurigaRoot>/bin/auriga-pg status`）
- 打印连接串：`<AurigaRoot>\bin\auriga-pg.cmd url`
- 列出当前库插件 Schema：`<AurigaRoot>\bin\auriga-pg.cmd schemas`
- 执行 SQL：`<AurigaRoot>\bin\auriga-pg.cmd sql "SELECT current_database(), version();"`

若 `AURIGA_PG_URL` 为空，先执行 `auriga-pg status` 检查 `bundled` 和 `running` 状态，并查看 `<DataHome>/auriga/pgdata/auriga-pg.log`。
