# 本机登录适配 v1

本契约只覆盖安装者配置和当前 DSH 原生登录适配，不提供模型可调用的签会话接口。`local-login.schema.json` 是请求形状来源。接线不得将设备凭据当成门户 USER 凭据，或把账号、租户、源会话由模型参数指定。

安装者可在 loader row 的 `config.connect` 写 ConnectConfig 默认值。profile 已保存的设置是平台地址的生效来源，包括显式清空；没有保存值时才使用 loader 默认地址。保存后立即应用，不要求重启。设置与连接使用同一地址校验：HTTPS，或显式回环/RFC1918/ULA IP HTTP；loader HTTP 仍需 `allowLocalHttp=true`，公网 HTTP 与内网 DNS HTTP 拒绝。issuer 必须同 origin，JWKS 固定取 issuer + `/oauth2/jwks`，不消费 JWT 自带的远端 key URL。`clientId` 必须由 IAM 登记 nativeConnect 公共设备客户端，默认 `auriga-dsh`。同 loader 平台沿用其 issuer/providerId；其他平台 issuer 默认为该 origin，公开 `/api/iam/v1/login/providers` 必须恰有一个 team-account/form 身份源，否则连接不可用，需安装者配置该平台的 providerId。不猜测应急管理员或随机身份源。

可选 `config.connect.network` 是安装者提供的静态安装配置：`{realm,wssUrl,roots:[{kid,public_key_spki}]}`。存在时三项全部必需，各层拒绝未知字段。realm 是 1..18446744073709551615 的无前导零十进制字符串；roots 为 1..16 项，kid 使用 `[A-Za-z0-9._-]{1,128}` 且不得重复。公钥沿已有 `trust/keyset.js#publicKey` 导入、核对 Ed25519 算法并重导出比较，必须是规范无填充 base64url SPKI DER，拒绝坏 DER、非 Ed25519、私钥和 PEM。JSON Schema 检查形状，重复 kid 和公钥算法/DER 的语义检查由真实 parser 强制；SPKI 本身就是 pin，不另要求 fingerprint。

完整固定 `wssUrl` 默认例子为 `wss://portal.example.com/net/v1/ws`；支持安装自定义路径、独立主机和端口、HTTPS IP 部署，不限制为同 origin 或公网 DNS。拒绝 userinfo、query、hash 和非 wss；`allowLocalHttp` 适用于显式回环或内网 IP HTTP，不允许 ws 或关闭 TLS。platformOrigin/issuer 仍要求同 origin。

network 安装根的唯一权威来源是 loader row；保存的平台地址不同于 loader 平台时不启用其 network 配置，避免把旧平台的安装根套用到新平台。平台解析后复制并冻结 network、roots 和每项公钥，只由 `local/runtime → createNetworkLifecycle → 受信 provider.prepare({accessToken,signal,installation})` 传递。HTTP 登录输入、浏览器设置、模型、SDK、首次 keyset 或远端 rootUrl 均不能覆盖安装根，不接受 TOFU、skipVerify、initialize、created。静态 realm/root 不替代未来 IAM 登记、keyset 与 announcement 的在线一致性核验。缺省没有测试根；已有测试 provider 可继续不带 installation 工作。类型由 `scripts/gen-connect-config.mjs` 随 `gen:steps` 正常生成。

配置单独存在不 attach provider，不调用网络 register/tickets/keys、不打开 transport、不创建或初始化 network ledger、不注册 SEND 或产授权事件。无 provider 时仍为 unconfigured；本配置交付不实现生产 provider、runtime allports、首次 READY incarnation bootstrap 或真实双 DSH 通信。

本地路由前缀 `/auriga/local-login`：

- GET `/status`：保持原生 DSH 启动 cookie/Peer 的认证，再创建当前进程的登录尝试。返回 Status，浏览器只得到会话 CSRF；尝试 cookie 为 HttpOnly/SameSite=Strict、300 秒。已登录页面刷新在通信未就绪时触发单飞 Team 重连；就绪状态不重复握手，不等待通信结果、不重新签发浏览器会话。
- POST `/login`：严格同 Origin、JSON、尝试/会话 CSRF。Begin 创建全新独立平台 jar 与 S256 verifier；Advance 只承接原 FormInput；Resume 仅在 Node 已有加密设备凭据时可用，重新 JWKS 验证身份后重新建立本地浏览器会话；Team 在后台独立连接，不参与身份登录成功条件。
- POST `/logout`：严格同 Origin、JSON、会话或本次尝试 CSRF。匿名尝试只取消自身并清除该 attempt cookie，不修改已有设备、Team、其他浏览器会话或 HTTP/WS 流，取消后可重新获取尝试。全局设备退出要求已认证本机浏览器会话的 sub/tid/did 与当前设备一致，并在原子持久更新时再次核对。先失效同一设备的本机浏览器会话和其 WS、共享原生 API 已绑定的 HTTP 响应，再原子持久退出状态与加密撤销补偿；不停止 DSH Agent、会话任务或进程。本地持久失败不报告成功。Node 随后 POST `/oauth2/revoke`，form-urlencoded `{client_id,token}`，只用本设备 refresh，不传 did/浏览器 cookie；远端不可达返回 `remoteRevocation=pending` 并重试，不能冒称撤销完成。成功/未知/重复幂等200后才持久移除补偿。重启只对相同平台 origin/clientId 重试，避免配置更换泄露旧凭据。
- GET `/` 与固定 `/assets/{adapter,index,styles}.js`：原生步骤视图与适配器，不接受任意文件路径、redirect、平台 URL、主体或令牌。

Host 独立内存 jar 保存平台事务 cookie/门户 backing session cookie，仅当前认证尝试可用。nativeDevice、verifier、access/refresh、平台 cookie 不进 UI、URL、日志。UI complete 只提示步骤；Host 还须兑换设备 token、校验 ES256/JWKS/iss/aud/ptyp/ctx/did/tid/sub/scope/到期、原子持久设备凭据，然后即发本机 cookie。Team 初始化与原生工具注册在后台独立执行。成功清 jar 不调用平台 logout；仅未持久的失败尝试可用本次 jar 尽力补偿。Team 失败保留已验证身份及 backing；`loggedIn` 表示身份已验证，当前 shell runtime 的 `connected` 表示实时平台认证有效且不处于恢复状态，与 Team 无关；可选 `communication` 为 idle/connecting/ready/unavailable，仅表示 Team 通信状态。云平台认证有效时显示“已连接”，Team 独立占位展示，不以 Team 的 401/403/网络失败降低云平台连接状态或消息网络状态；IAM 刷新与设备撤销仍失败关闭。设置“重新连接”须提交受 CSRF 保护的 reconnect 命令，经 shell broker 重新核验云端认证，不能以状态刷新或 Team 初始化替代，不自动清凭据或强制新登录。浏览器刷新在 loggedIn=true、connected=false 时仍进入当前 DSH。取消须等待 commit 结果再决定补偿；显式退出仍串行持久 tombstone/设备撤销，不声称跨 IAM/FS 两阶段提交。

本机会话独立驱动 IAM 续期：有有效浏览器会话时，每秒检查访问令牌剩余期限，在到期前 30 秒调用原刷新代理单飞续期，验签并持久成功后更新所有本机会话的访问期限；不等待 Team 就绪。刷新被拒、结果不确定或超过访问期限仍失败关闭，关闭所属 HTTP/WS；退出、卸载或不再有有效浏览器会话时不继续调度续期。浏览器会话本身的固定存活期限不因设备续期而延长。

换平台或清空平台时先使旧浏览器 bearer、绑定的 HTTP/WS 和在途登录尝试失效，沿退出路径持久 tombstone 与设备撤销补偿，再启用新地址；旧认证不得随设置迁移。保存已落盘而运行时应用失败时返回 503，activeOrigin 为空，界面提示重新保存，不冒称已生效。保存成功或失败后，界面重新读取权威设置及登录状态，旧身份与连接不保留为成功状态；同地址重试成功时以实际是否需要认证决定登录引导。补偿只向其原平台发送；切到新平台后保留旧补偿，重新配置原平台才继续重试。

浏览器 bearer 仅在进程内；重启不从磁盘恢复旧 bearer。设备凭据与通信投递映射放在 profile 私有目录 AES-GCM 文件，copy-on-write + 同目录原子 rename 后才发布内存快照。设备 refresh 单飞、检查同一 did/tid/sub 并先持久后发布；401/403 或到期关闭会话 WS 及共享原生 API 已绑定的 HTTP 响应，网络不可用显式显示断开。写操作不自动重放。

Team 的 pull 投递是迁移期适配路径。开线程前先持久记录可信源 endpoint/session/binding、目标端点、幂等键摘要、请求指纹和固定 60 秒期限；同键重试不续期。远端回包确认源映射后，在同一次原子更新中移除意图及其历史结果。网络结果不确定或重启后保留意图，需原始来源以相同幂等键及参数显式重试以恢复，不自动重放模型写操作，也不允许模型指定来源。包括 `isError` 在内的重试失败不能证明前一次请求未提交，因此不会提前移除意图。

意图在启动、pull 或入站处理时到期，转为 `result_unknown` 终态并释放未决容量；没有期限的旧版意图立即按结果未知迁移。未决意图及结果历史各最多 256 条，历史只保留最近记录。认证状态 `connection.pendingSourceOpens` 和 `connection.unknownSourceOpens` 分别提供未决及结果未知计数。终态只说明本地无法确认远端结果，不表示远端取消或投递成功。

未决意图不阻塞整个端点。协议只出租线程最早未 ACK 的消息，因此新的接收线程从服务端 `sequence=1` 开始，无论是否存在同一对端或其他对端的未决 open 都正常接收。未知线程的后续消息可能是未决源 open 的回复：只有目标端点与消息作者吻合的活跃意图会被视为该来源的待决保护；没有对应意图或意图已经到期时，也不能把后续消息猜作新会话首条，保持“源映射结果未知”并等待原来源显式恢复。到期不创建随机源映射，不影响其他独立线程的首条入站。

同一 pull 页逐项隔离失败：普通暂时错误保留重试机会，其余投递继续；401/403 或连接失效立即终止本轮。当前 ordinary 适配器对已知 subagent-origin 的发送与接收均明确拒绝；冷恢复后才发现该来源也保持拒绝。接收失败单独持久为本地 `unsupported` 终态及 `subagent_origin` 原因，不 prompt 重试、不 ACK，不改变远端投递状态；重复租约和重启不影响同页普通会话。已认证状态的 `connection.unsupported` 可观察终态数量，不公开会话或消息标识。此终态不自动恢复；需要普通会话重新发起新的线程，不支持绕过原生 ownership 或把子会话静默改绑为普通会话。

当前冻结协议的 ACK 只表示实际、持久的 `host_accepted`，没有拒绝终态、排除列表或 pull 游标。客户端不能用成功 ACK 清除 unsupported，也不能在收到一页后撤销已经由服务端发出的租约。因此本地终态不能保证远端重租次数有界；满页 unsupported 可能饿死尚未进入该页的普通投递。消除此限制需要独立契约及服务实现任务：增加受 endpoint/binding/delivery/lease 校验的幂等拒绝终态（例如 host_rejected），服务端租出逻辑排除终态，并验证超过一页拒收后普通线程仍能入站。本任务保持现有成功 ACK 语义，不私增服务路由或以停止整个端点接收替代修复。

真实 DSH HTTP/WS 继续使用 rc.3 原生 admission/Peer，叠加本机会话、精确 Host/Origin 与跨站限制。共享原生 /api 在 admission 后、HTTP bridge 前按本机会话绑定 ServerResponse，finish/close 释放索引；仅关闭已绑定该身份的 WS 和 HTTP 响应，退出路由自身、匿名尝试及其他会话不纳入该身份索引。父准入门锁先于 profile 设置读取安装：设置未知、读取失败、已有平台但工具依赖未齐或子运行时卸载时持续拒绝。平台设置读取独立于 tools/sessions/sessionController；只有确认无平台配置才恢复原生独立模式，仍保留 DSH 原生认证。读取结果晚于其 profile 生命周期结束时不得重新开放准入；依赖恢复不恢复旧浏览器会话。既有任务继续运行。JS、资源和管理权限仍各自校验，不以本机 gate 代替远端授权。

独立模式放行的原生 WebSocket 由父准入层登记，正常断开即移除；从独立模式进入平台模式（包括保存平台前的失效阶段、profile 状态重新变为未知）时，先关闭新准入再销毁这些传输连接，要求重新握手并完成平台登录，阻止旧多路复用 Peer 继续新开逻辑流。父准入层卸载也回收登记连接。此过程只关闭浏览器传输，不停止 DSH 后台任务。平台切回独立模式仍先按既有退出路径撤销旧身份、关闭其 HTTP/WS，再在保存空平台配置后恢复原生认证准入；旧平台连接不迁移为独立连接。
