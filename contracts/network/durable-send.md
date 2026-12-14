# 普通会话最小耐久单播

本入口支持同一 tenant、双方在线的 session→session 耐久原子单播，以及双方已开启节点收件的桌面自动首联。
human、group/subagent、离线目标首次提交和模型自动回复不在本轮入口范围。

## 提交与身份

插件向 gateway 的私有设备 HTTPS 路径 `POST /api/ai/v1/network/submit` 提交完整
`send.schema.json#/$defs/SubmitRequest`，成功为 HTTP 200 和完整 `SendResult`。
使用现有 device bearer；gateway 必须从设备的已登记、当前有效连接中选出唯一来源
`NetworkMailboxConnection`，不得接受 body/header 自报 tenant、owner、node、from 或连接 tuple。
JSON 中 `source.source_binding` 只是引用：collab 核它属于受验证来源连接，并只用已保存的
SOURCE_GET 有效观察构造身份、策略版本及 SourceContext。未知可选 Message 字段原样进入
冻结 Message 与 JCS 摘要，禁止客户端声明 origin/correlation_id/causation_id 或署名身份。

gateway 调 `NetworkMailboxService.Submit(connection,submit_json)`；connection 是来源连接。
collab 由目标 typed-local 与当前 READY 状态解析目标连接，事务外调
`AuthorizeNetworkDelivery`，该第五 RPC 的 connection **始终是目标连接**。
现有 svc:ai-gateway、服务 JWT、业务 tenant 委托、可信内部传输和 RLS 边界不变。
gateway/插件接线由后续工作线实施，本契约不宣称 HTTPS 入口已经上线。

## 发行、幂等与恢复

已登记设备的第一次 mailbox READY 为其 node 发行服务端 `producer_epoch`，在签名
READY_RESULT 中返回；数据库随 node 保存，后续 READY/连接 takeover/进程重启不重发。
插件须在第一次 SEND 前将其与原 SubmitRequest、producer key 一起耐久保存。
重连不能使用 connection_epoch 或新随机数替换 producer_epoch。

唯一键为 `(tenant, source_binding, producer_epoch, idempotency.key)`。
同键请求必须与冻结原请求 JCS 完全相同；变更正文、目标或任一字段返回 `network.conflict`。
仅 `kind=message` 可在原请求上附加 `lookup_only: true`。服务端剔除这个标记再比较全部原字段，
只返回已有结果。缺行、尚在 pending 或原请求不匹配均返回 `network.conflict`，不创建或推进预约。
客户端将未能确认的查询视作结果未知，不得换键补发。中断的首联只通过 contact_route 对账。

同键重提同时承担查询：已提交时返回保存的**完整原 SendResult 字节**，不重新分配标识、
刷新时间、修改状态或盖章；即使目标后来断线、来源后来停发，当前已验证的同 node 设备仍可对账。
跨 node/tenant 不得读取原结果。幂等 pending、完整原结果及 continuation 至少保留 7 天；
当前实现不自动清理，所以不会提前删除，也不能把过期查询 miss 当作安全重发依据。

短事务冻结原请求、完整 Message/SourceContext、稳定 message/delivery/recipient/thread 标识
及来源/接收快照；事务外核第五 RPC；最终短事务按固定顺序锁 node、来源与 typed-local，
重核 stop/permission fence、观察内容与期限、连接代际/boot、目标登记和 receive_version。
最终同事务保存正文、SourceContext、线程序号、邮箱序号、recipient、幂等终态和原 SendResult；
只有事务提交成功才返回 platform_stored。任何远程 IAM 调用都不持 PG 事务、同步器或连接资源。

同线程一次只冻结一个未完成请求，其独立持久预约最多持续30秒，且不超过 Message.expires_at；其他键在冻结前返回
`network.conflict`，不产生第二个 pending，调用方保留原键稍后重试。预约完成后才发行下一序号；
预约超时后，在同一线程锁内保存原键的确定失败终态并释放预约，再允许新键取得未消费的下一序号。
进程重启不延长预约；幂等记录及终态仍至少保留7天，预约释放不删除或改写原请求/标识。
冻结前与最终写入前均预检完整签名下行帧，包含 SourceContext、recipient、签名及带 continuation
的 FETCH 页头；按最大连接字段和计数宽度预算，超过 65536 字节返回 `network.protocol_error`，
不保存正文、邮箱项或 recipient；首次冻结预检失败也不保存 pending。

第五 RPC 明确拒绝时返回 `network.unauthorized`，桌面不自动重发。资源耗尽返回 `network.overloaded`。
两种情况下，如果冻结事实仍有效，服务端在原预约期限内保留原 pending，不写入正文、邮箱项或 recipient。
自动首联在冻结时同时记录发送节点与接收节点的收件版本，任一端关闭或更改版本都使旧请求失效。
最终检查确认来源/连接/登记/接收快照失效或消息到期时，在锁内保存 `network.conflict` 失败终态并释放预约，
事务提交后才抛出该错误。提交前的传输失败、请求取消也关闭未完成预约；已有成功终态始终优先，不被失败覆盖。
所有最终写入都在同一线程及幂等行锁下重查终态和预约期限，已关闭操作的迟到 IAM 回复不能落正文或消耗序号。
pending 重试复用原 Message/身份与期限，不续租；不得借新观察、新连接或新政策延长原许可。
确认丢失/超时/断线均保留原 key；绝不自动换 key 重发。冻结事实发生变化的 pending 保持
失败关闭；原键重放始终返回保存的失败终态，上层须明确创建新操作，不能把失败当作 platform_stored 或自动换键。

## 显式接收与最小收件包装

新登记 session 默认 receive_none（`receive_enabled=false`，receive_version=1）。会话所属成员
在插件设置/会话控制里开启“接收消息”后，插件经现有鉴权 mailbox 控制链发送
`receive_set`：当前 epoch/boot、六字段 typed-local 见证（realm/node 从认证连接补全）、enabled 和 expected_version。
gateway 转 `ReceiveSet`。collab 在当前连接和登记锁内 CAS，返回签名
`receive_set_result(enabled,state_version)`；同版本同值重试不重复增加版本。
关闭或关闭后重开均改变版本，已在途的旧发送不能越过这个 fence。
规则以当前同 tenant 接收许可为准，不另建好友/首联关系；不得直接改插件 ledger 或数据库开通。

桌面设备使用 `receive_set` 的 `scope=node` 读取或更新整个已认证节点的收件策略。
节点策略首次同步后，已有和后来登记的会话使用同一策略。服务端以签名的
`receive_set_result` 确认版本。客户端在确认前显示等待平台确认。每次改变收件开关都会保存新的偏好版本，
即使服务器只看到快速关开后的最终值，也会推进策略版本。提交和本地执行均核对已确认版本。
关闭和重新开启后，旧版本下提交的消息不能取得新的执行准入。
未同步节点策略的旧客户端仍使用原会话控制路径。

带节点策略的桌面首联先向对方系统地址提交短有效期的空正文 `first_contact`。
同租户两台普通桌面均已开启节点收件时，自动首联不需要逐会话 `FIRST_CONTACT` 授权。
IAM 复核双方设备身份、来源绑定、组织首联开关、节点互联和收发权限。系统节点仍需独立授权，共享目标不接受自动首联。
平台限制首联配额并记录双方的收件策略版本。任一端关闭再开启，旧请求都不能再分配会话。
此规则只适用于短时空正文握手，不改变广播、普通正文、旧式首联或模型执行的授权。
接收端验签后申请 `contact_assign`，持久创建并登记一个新会话，再确认系统收件。原发起端按
`contact_route` 得到经签名确认的目标会话地址和线程，随后用原普通消息路径发送正文。
续聊复用这个线程。首条正文持久化后，会话关联到接收工作区。关闭收件后不为新的首联分配会话。
首联的建会话许可不授予模型执行权。等待建会话超时返回 `network.contact_pending`，表示正文未提交，可显式重试。
重连只恢复已经保存的正文请求，不会单独重放首联控制帧。首联提交确认丢失且本地期限已过时，下次发件
凭原来源及幂等键只读查询已有会话；平台确认原首联未成功或已终止后，才重新开启首联。

`AttemptBegin` 搬运现有 attempt_begin，按 recipient/attempt_id 幂等计数；
`ExecutionAdmit` 搬运现有 execution_admit，稳定 host_request_id=recipient_id，首次准入获许可，
重试只返回 already_admitted。仅开放普通 session/process；两者均核当前 READY、boot、目标
typed-local、接收许可和 recipient。每次第五 RPC 在事务外完成，最终重核快照后才签名。
这些入口不自行调用宿主或模型，不证明宿主持久接受。

FETCH 返回的 continuation 是服务端保存的随机不透明位置，绑定 tenant/node/epoch、原始
resume_cursor、scan_after 和 snapshot_head；使用时不得篡改、跨节点或跨 epoch 搬用。
同一分页链排除快照之后的新邮件。held/paused/state_barrier 仍失败关闭，不能静默忽略。
FETCH delivery.recipients 的 `state_version` 为服务端 recipient.state_version；
RECEIPT 的 expected_state_version 必须取该值，不能取插件 ledgerRevision。
ADMIT_RESULT 同样输出服务端版本；RECEIPT 原有 CAS 与证明验证保持生效。

## 验证与交接

真实 PG 用例位于 `NetworkSourceControlPostgresTest#send*`，覆盖同键并发、回复丢失/重启重连
对账、第五拒绝零正文/邮箱、来源 stop/permission/观察/连接/接收/登记竞争，以及 FETCH
分页、attempt 幂等、准入版本；并覆盖同线程不同键并发的原键恢复、下行帧超限零写及完整
接收登记见证负例。非 PG 的 NetworkSubmitFrameBoundaryTest 检查完整帧 65536/65537 字节边界。
另外覆盖不可恢复快照失败后的同线程新键发送，以及超时/取消/到期关闭预约后的迟到提交隔离、连续序号和零重复写入。
主控从精确 HEAD 使用本模块测试资源内
`network-durable-send/verify-durable-send.ps1 -ExpectedHead <40位HEAD> -Run`，保留 Control
与 NoDedup 编译突变的独立 archive、哈希、命令、退出码和 Surefire 断言证据。
所有合并仍须非作者独审与精确 HEAD CI；本增量触及 contracts，标【待审查】。
