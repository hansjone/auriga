---
name: auriga-plugin-postgres
description: Use Auriga's embedded lightweight PostgreSQL 17 database when developing, debugging, or querying data for DSH plugins across Desktop and Cloud.
---

# Auriga 内置插件 PostgreSQL 使用指南

桌面端和云端客户端可选配 PostgreSQL 17.5。使用前先检查任务环境中是否有连接配置。

## 核心规则

1. **使用宿主分配的数据库**。从 `AURIGA_PG_URL` 或标准变量 `PGHOST`、`PGPORT`、`PGUSER`、`PGPASSWORD`、`PGDATABASE` 读取连接（默认优先端口 `65432`，冲突时自动回退）。桌面端未登录时使用 `u_local`，登录后随账号切换。云端维护和个人独享使用 `u_maintenance`，团队共享按成员分库。任务和插件沿用所在进程的库。**禁止向默认 `postgres` 系统库建表或写数据**。
2. **每个插件自建独立 Schema**：连接后先执行幂等建 Schema：
   `CREATE SCHEMA IF NOT EXISTS "<plugin_schema>";`
   所有业务表必须放在插件自己的 Schema 下（不要全部堆进 `public`），命名统一小写下划线（如 `dsh_memwiki`、`ops_cron`）。
3. **控制连接池大小**：内置实例默认 `max_connections = 30`，单插件连接池建议 `max: 2~5`。
4. **认证方式**：仅监听 `127.0.0.1`，超级用户 `postgres` 强制使用 `scram-sha-256` 强密码认证，由 Auriga 宿主自动生成并通过环境变量注入（切勿打印或持久化 `PGPASSWORD`）。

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

## 工具或内置 PG 不可用时

- **`AURIGA_PG_URL` 为空或 `getPluginPostgresConfig()` 返回 `null`**：
  - 说明当前宿主未内置或未拉起 PG（如旧版客户端、离线独立开发调试、或目录权限/杀软拦截）。
  - 插件必须**优雅降级**（不要抛未捕获异常拖垮 DSH），向用户明确提示“内置 PostgreSQL 不可用，请检查 `auriga-pg status` 或手动配置 `AURIGA_PG_URL`”，或在本地调试时允许通过外部 `AURIGA_PG_URL` 覆盖。
- **`auriga-pg` 命令不存在或报错**：
  - 桌面端可改用底层命令 `node "<AurigaRoot>\versions\<版本>\auriga\runtime\cli.mjs" pg status --root "<AurigaRoot>"`，或直接查看 `<DataHome>/auriga/pg.json` 获取 `host`/`port`；
  - 若 `bundled: false`，需升级到内置 PG 17.5 的客户端版本；若 `running: false`，查看 `pgdata/auriga-pg.log` 排查，不要盲目修改系统全局设置（如 UAC）。
