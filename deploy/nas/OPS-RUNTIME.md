# 服务状态与 PostgreSQL 备份管理

安装租户中具备 `ops.inventory.read` 的有效组织所有者可以在 `/ops/inventory` 查看服务状态。拥有备份权限的管理员可在 `/ops/backups` 管理备份。这两项功能默认关闭，只向安装时指定的管理租户开放。服务接口复用 `/api/workspace/v1/admin/ops/**`。

先在 `stack.env` 设置 `AURIGA_OPS_RUNTIME_ENABLED=true`、安装租户 UUID `AURIGA_OPS_TENANT_ID`，按既有流程 render/start。平台容器只挂载 `$AURIGA_DATA_ROOT/ops-runtime` 状态和归档目录，没有 Docker socket 或 worker 配置。
### 容器安装的普通部署账号

Linux 容器安装可改用 `scripts/ops-isolated.sh`，与下方主机执行器二选一。使用本站安装目录与部署账号，要求本地 Docker Engine、Compose v2、Python 3.10+、已验证的工具镜像和同一安装租户。若系统的 python3 不适用，运行时可用 `AURIGA_OPS_PYTHON` 指定可信解释器绝对路径。从 `deploy-nas` 目录执行以下命令。将示例目录换成真实数据根，至少三层，目录名以 `auriga-` 开头。

```sh
export AURIGA_DATA_ROOT=/srv/container/auriga-test
sh scripts/ops-isolated.sh once
sh scripts/ops-isolated.sh start
sh scripts/ops-isolated.sh status
```

先在管理台的“运行镜像”页核对上报时间和镜像，再在备份页验证。启动后使用部署账号每分钟执行一次，长任务结束前不会并发。执行 `status` 查看最近一次结果，`starting` 表示尚无结果，`running_ok` 和 `running_failed` 分别表示上一次调度成功或失败，备份成败另看页面记录。执行 `sh scripts/ops-isolated.sh stop` 请求停止，等待在途操作结束并确认 `stopped`。调度锁写在数据根的受管父目录，按数据根区分，不写入发行目录。使用相同的 `AURIGA_DATA_ROOT` 管理调度。变更安装目录或更新脚本前先停止。没有写入系统计划，**NAS 重启后需要再次启动**。清单过期或未上报时应检查进程与部署配置。

宿主只在本机 Docker 上核对固定的 Compose 项目、安装路径及平台和 PostgreSQL 的实际挂载，使用容器 ID 执行限定的导出和取消操作。工具按本机镜像 ID 启动，固定使用 10001:10001，只读挂载两个脚本，仅运维目录可写。没有网络、Docker 接口、站点环境文件和数据库口令。每次备份沿用原有锁、存储保留策略和归档格式。固定覆盖 `auriga`、存在时的 `bifrost` 和去口令角色定义。需要自定义数据库或 Compose 配置的站点使用下方主机执行器。

### 从旧主机执行器切换

新安装跳过本节。若过去由 root 按示例运行过主机执行器，原来的 `worker.lock` 可能归 root 所有。先停原有计划，等备份、取消、排队都完成。原主机管理员确认旧配置的 ownerUid 和 ownerGid 均为 10001 后，从新版 `deploy-nas` 目录使用原有权限执行一次以下交接命令。使用前请先设置本安装的 `AURIGA_DATA_ROOT`。

```sh
python3 -I -S -B scripts/ops-runtime-worker.py --handoff-lock \
  --config "$AURIGA_DATA_ROOT/config/ops-runtime-worker.json" \
  --directory "$AURIGA_DATA_ROOT/ops-runtime"
```

工具在原文件上取得互斥锁，核对安装租户和任务状态后将同一个空锁文件交给 10001:10001。失败时先核对配置、在途操作和文件属主。不要删除正在使用的锁，不要同时运行两种调度。交接后由部署账号执行上方的单次检查，通过后再启动分钟调度。容器安装的工具没有提升权限的入口。

### 主机执行器

1. 运维把 `ops-runtime-worker.example.json` 复制到数据目录的 `config/ops-runtime-worker.json`，填写同一租户的 UUID、实际路径和 Compose 命令参数。文件权限设为 0600，平台容器不能写入该文件及其父目录。
2. 由主机具备 Docker 权限的运维账户每分钟运行一次 `sh /absolute/deploy-nas/scripts/ops-runtime.sh`。采用主机已有任务计划器；本仓库不自动改写系统 crontab。等价 cron 项为 `* * * * * sh /absolute/deploy-nas/scripts/ops-runtime.sh`。先手动运行一次，再确认页面显示最新上报时间及实际 image ID。

主机任务和 API 共用 POSIX 文件锁，通过原子替换保存状态。主机只查询配置指定的 Compose 项目，从 `docker inspect` 读取实际镜像、容器名和运行状态。环境变量、挂载信息和命令输出不会写入清单。

此页面只展示运行信息。云端 DSH 单独部署和换版，维护命令见[独立容器说明](../offline/README-OFFLINE.md#单独运维云端-dsh-容器)。

备份计划间隔 1–720 小时，默认保留最近 7 份且不超过 30 天（成功归档份数或天数任一达到即删除最旧归档；失败尝试不会挤掉成功归档，失败历史最多保留 100 条），可配 1–365 份、1–3650 天。保底成功份数 `minimumSuccesses` 默认 1，可配 1 至保留份数；自动清理不受时间/份数条件影响，始终留下最近的保底数量，即使计划关闭或连续失败多年。经管理员明确确认的手动删除可以删除保底归档。保留天数×24必须不少于备份间隔小时数，API与页面都会拒绝不一致配置；旧无效计划会显示 backup_policy_invalid 并暂停自动清理，等待修正。最低剩余空间默认 1024 MiB，可配 64–1048576 MiB。每次 tick 先执行保留/用户删除，再排定时任务；满 1000 条或清理失败写明确告警，不静默停止。手动删除需确认、`ops.backups.write`。请求后立即撤销下载权限，主机下一 tick 删除仅 UUID 命名的本 worker 归档，其他文件不动。旧版 `.dump` 保留可下载，按相同保留策略清理。

worker 的 `databases` 默认 `auriga`、`bifrost`，另执行 `pg_dumpall --roles-only --no-role-passwords --no-password`。所有组件成功、custom dump 文件头正确后，才原子发布 `backups/<UUID>.tar`（各库 `<库名>.dump`、`roles.sql`），并记录覆盖清单、大小、SHA-256；已存在的任一库/角色导出失败，整份失败且不发布。仅旧实例确认没有 bifrost 库时，将它作为未安装组件跳过，回执的 databases 为实际导出库，skippedDatabases 标注 bifrost，页面记录中明确提示。主库和角色定义仍是必需组件；无法查询库是否存在不等于库缺失，超时/权限错误返回失败。不同库依次快照，不保证跨库事务同一时刻；需跨库业务一致性时先停写。通过原有容器本地认证或受控 pgpass，不在 argv/日志放口令。导出前和过程中检查可用空间；tar 打包需要同时容纳当前组件与包，空间不足中止并清理。告警在备份页与失败结果中显示；运维仍应配置宿主磁盘监控。

主机必须有 Linux/POSIX 文件锁、Python 3.10+ 与 Docker Compose，包含 container 安装模式；启用前先核 `python3 --version`，缺失时不启用此功能。权限更新仅对 nofollow 打开的 fd 操作；数据与备份目录通过固定目录 fd 锚定。备份用独立 PGAPPNAME；超时/恢复中断时取消同名数据库后端，清理仅该 UUID 的临时输出。外部取消命令不占 API 状态锁；psql/Docker 超时或取消未确认时记录 pg_cancel_failed/cancelPending 与告警，不让 tick 崩溃，后续 tick 重试取消。取消确认前保留该记录并阻止新增备份，避免并发遗留任务。导出超时返回 pg_dump_timeout。

读、执行、下载分别需要 `ops.backups.read/write/download`。查看服务状态需要 `ops.inventory.read`。备份权限默认授予 owner。管理员会话按现行授权规则免于再次验证时效，备份操作仍需对应权限。备份状态只附带主机上报时间。票据 60 秒、单次、绑定租户/账号/会话/归档，仅存摘要。票据响应以 no-store 回显已校验的浏览器 CSRF nonce；原生 POST 表单在 body 中携带 ticket/csrf，二者不进入 URL 或日志。edge 仅该精确端点允许从有界表单取 CSRF，继续执行原有 Origin、域名 cookie/IP 会话 nonce 校验，未放行任何 x-auriga 身份头。浏览器下载管理器直接流式保存，无整份 Blob/ArrayBuffer，也适用于 HTTP/IP。页面提示提交不代表下载完成；iframe 加载同源错误页、不可访问的错误文档或触发 error 时给出失败提示，忽略初始 about:blank，不读取/展示服务器错误正文。浏览器阻断通知或已开始下载后的传输错误仍以下载管理器与审计为准；离开页面后不再写入旧提示。

票据签发、下载开始、流关闭时的读出字节数/完成或失败，以及删除请求记入状态审计（actor、session、backupId、时间、结果），备份记录与审计独立分页，默认每页 10 条，最近记录排在最前。审计保留最近 1000 个事件，独立于归档清理，页面不返回审计中的 session。需长期取证的部署应定期只读导出状态至现有审计留存系统。完成表示服务器已读出完整流，不保证客户端已持久化；异常进程退出会保留 started，不能视为 completed。删除请求的“已受理”只表示排队，需等待清理并重新核对列表。

在“数据库备份”页找到成功的任务，选择“下载与保存”。下载完成后，在同一记录选择“校验本机文件”。浏览器会在本机分段读取文件，比对归档大小和 SHA-256，文件内容不会上传。只有具有下载权限、大小和摘要完整且未申请删除的归档才提供校验。通过校验后仍需按下文在隔离环境验证恢复。

页面在有进行中任务时每 6 秒重新读取一次状态，最多 30 次。上报过期、页面隐藏、正在核验、计划有未保存改动或等待确认时暂停。提交结果不确定时需先手动刷新，页面不会重发写请求。

恢复由运维在维护窗口完成：校验包 SHA-256，列出 tar 内容并仅提取预期库文件与 roles.sql；先在隔离新集群审阅 roles.sql，跳过目标已存在的 bootstrap 角色 CREATE 行，再用 psql ON_ERROR_STOP 导入角色；从原密钥管理恢复口令（归档刻意不含口令）。随后对各新空库分别执行 pg_restore --exit-on-error，核验角色/所有权、迁移、auriga 登录/实例与 bifrost 配置/用量。不要对生产库直接演练，不在页面执行恢复。成员卷、资源包、总部目录、部署密钥须分别备份；整包应离线加密留存。

备份终态历史随保留策略清理，幂等键的去重范围为仍保留的记录，不自动重试未知执行结果。配置与归档目录须一起纳入卷备份。部署后从正常管理页核对服务上报时间和实际镜像 ID，确认服务页只有刷新操作。另行验证设置计划、备份、原生下载、审计和删除后的清理，不能仅以容器 healthy 或本地测试宣称验收。

### 在另一台电脑校验与试恢复

在管理台的数据库备份页选择已成功的记录，先记下完整 SHA-256 和覆盖库，再下载到受控的本地目录。下载审计显示完成只说明服务器已读完归档。下载后在目标设备重新校验，文件不要放进代码仓库、共享盘或日志。跨设备传输使用受信通道，长期离线保留时使用加密介质。

仅处理自己从可信站点取得的归档。校验值要从已登录的备份页单独取得。归档包含可执行的数据库对象和角色定义，不能用自行计算的摘要替代来源核实。

以下命令从 `deploy/nas` 运行。第一条适用于有 Python 3.10+ 的电脑，包括 Windows。第二条在装有本地 Docker 的 Linux 或 WSL 中执行，要求已缓存可信的 PostgreSQL 17 Debian 镜像，传入其不可变摘要或本地镜像 ID。将示意路径和变量替换为实际值。

```sh
python3 -I -B scripts/ops-restore-check.py /secure/backup.tar --sha256 "$EXPECTED_SHA256" --archive-only
python3 -I -B scripts/ops-restore-check.py /secure/backup.tar --sha256 "$EXPECTED_SHA256" --image "$POSTGRES_IMAGE_ID"
```

第一条只查摘要、组件和格式，成功输出 `archiveVerified=true`、`restored=false`。第二条在无外部网络、无宿主目录挂载、无端口发布的临时容器内重验摘要，新建集群并导入角色，再以 `pg_restore --create --exit-on-error --dbname=postgres` 按归档建库，恢复库级授权与对象所有权。要求主库由 `auriga_bootstrap` 持有，模型库和 `ai` 模式由 `auriga_bifrost_owner` 持有，模型库对 PUBLIC 关闭，运行角色具备连接权限且没有库级 `CREATE` 和 `TEMPORARY` 权限。临时管理员使用随机角色名。完成后检查表数、所有者、关键业务表行数和各业务模式的 `flyway_schema_history` 和 `auriga_common_schema_history` 迁移结果，再关闭并销毁演练库。只有退出码 0 且 `restored=true` 表示通过。将输出中的聚合数与备份时的来源核对，仍需在正式切换前验证应用和密钥。

默认要求 `auriga.dump`、`bifrost.dump` 和不含口令的 `roles.sql`。仅确认未安装模型库的旧站可加 `--allow-missing-bifrost`。缺少组件、校验值不符、恢复中断或存在失败的迁移记录均不能视作演练通过。临时空间使用内存文件系统，默认整个容器限制 2048 MiB，可用 `--memory-mib` 调整。需容纳归档、还原数据、索引和数据库运行开销。演练不接受现有数据库地址，不能直接覆盖业务库。

从仓库根目录执行 `python3 -m unittest discover -s deploy/nas/test -p 'ops_runtime*_test.py' -v`，涵盖执行器与恢复检查单测。Linux 真实恢复演练需预先缓存镜像，并在命令前设置 `AURIGA_OPS_TEST_POSTGRES_IMAGE=postgres:17`。源库容器与逐个启动的恢复容器同时最多两个，均无外部网络和开放端口。测试完成后自动清理临时资源，不操作共享部署栈。容器安装链路测试还需指定 `AURIGA_OPS_TEST_OPERATOR_IMAGE` 为已缓存工具镜像，使用独立 Linux rootful Docker 测试机的 root 账号准备临时挂载属主。此用例另启隔离的模拟平台、样例库和单次工具容器，最多同时三个。

统一审计接线（2026-11-12 核实）：[PR306](https://github.com/hansjone/auriga/pull/306) 仍 open、未合并；本工位 services/audit/api 仅包说明，本轮保留已有状态审计，不宣称进入中央查询。接线位置是 `OpsBackupService.appendAudit`（ticket_issued/download/delete_requested）与 `recordAudit`（流关闭结果/字节数）。合入后应通过 ops 自己的持久 outbox 发布统一 `audit.recorded` / NATS `auriga.audit.ops`，使用已有 `auriga.common.audit.AuditLogger`、`AuditEntry` 和 `OutboxAuditLogger`。动作可映射为 ops.backup.ticket.issue / ops.backup.download / ops.backup.delete，target.type=backup、id=归档UUID，结果映射 success/failure；保留 actor/tenant 快照、字节数和稳定事件ID，不发送票据、CSRF或归档内容。当前是文件事务，没有 ops 数据库 outbox；不能在文件锁内直接调用要求业务数据库事务的 AuditLogger 来冒充可靠投递。主控接线时补持久队列、去重/确认重试与平台 EventPublisher 装配，再验证本地记录→中央查询；状态记录作为故障兜底保留。
