export interface paths {
  '/me/desktop-report': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Report the authenticated device installation and last update result
     * @description Platform device Bearer only, using the same authoritative identity/source checks as device-session. No device/account/tenant selectors. At most 30 requests per device per five minutes. Sequence is monotonic within installationId, stale retries are ignored and inconsistent same-sequence payloads return 409. Contains bounded installation facts and fixed reason codes only. Reported time is server assigned.
     */
    post: operations['reportDesktopDevice'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/device-profile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the current standard device account profile
     * @description Current platform device Bearer only. Rechecks the authoritative device, source and online permissions; accepts no identity selectors, never fabricates a browser Me.session.
     */
    get: operations['getStandardDeviceProfile'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/device-session': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * 读取当前标准设备的权威身份及来源绑定
     * @description 只接受aud=auriga、ptyp=ctx=device的标准设备Bearer，在线核client/tenant/account/member/device及来源状态；无查询/body选择器。UAC绑定必须由IAM生成且与JWT及权威grant一致。返回值不含平台凭据或浏览器session。契约补充见../auth/standard-device.md。
     */
    get: operations['getStandardDeviceSession'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/internal/uac/device-navigation-proofs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * edge以公开用户码解析权威设备事务并签发导航证明
     * @description 门户GET /device/{userCode}由edge取路径用户码；tenant/provider/Origin来自受信配置，剥离浏览器内部头。使用与navigation-proofs相同服务JWT/委派租户及分离部署mTLS。IAM原子解析租户内唯一有效设备事务并绑定证明；不得接受浏览器grant ID，不返回grant ID。无效、过期、已消费、跨租户或provider不匹配均404。设备用途禁止auto SSO。返回值仅context进入no-store HTML；transactionCookie由edge设HttpOnly。CSRF初始化见contracts/auth/navigation-cookie-policy.md。
     */
    post: operations['issueUacDeviceNavigationProof'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/internal/uac/navigation-proofs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * edge向IAM签发并登记SSO导航事务
     * @description 仅内部受认证传输：svc:edge的auriga.internal服务JWT（ptyp=internal_service、ctx=service）和auriga-tenant-id受委派tenant，分离部署必须mTLS，禁止公网或浏览器调用。B从真实门户导航读取完整Origin和Fetch Metadata，A核对受信门户入口/tenant/provider，自己计算autoEligible，原子登记120秒一次性proof哈希及事务cookie绑定；GET门户不建session。返回context由B放入no-store HTML，transactionCookie仅由B设置HttpOnly同入口cookie，不交脚本。本端点仅portal续接，拒绝deviceGrantId。设备用途仅调用device-navigation-proofs并传userCode。缺证据显示扫码。SSO POST由A核精确Origin/CSRF/cookie并CAS消费证明。requestId重放冲突；丢失响应由新页面签发新事务并作废旧证明。
     */
    post: operations['issueUacNavigationProof'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/providers/{providerId}/uac/diagnostics': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    /** 读取独立诊断设置 */
    get: operations['getUacDiagnosticSettings'];
    /**
     * 修改独立诊断设置
     * @description 仅管理会话，精确 Origin、CSRF；If-Match 必填且针对独立 revision；缺失或不匹配返回412。默认关闭，启用默认900秒自动关闭。所有副本逐次核权威修订及expiresAt，存储失败禁止详细输出；重启保持已有有效期。变更写审计，不修改 provider 认证修订。
     */
    put: operations['putUacDiagnosticSettings'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/uac/credentials': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 本人skill按调用读取当前企业登录信息草案
     * @description 复用现有本人会话认证与来源设备绑定。只接受当前user会话或绑定该用户UAC来源会话的device凭据，拒绝服务主体。IAM从认证上下文取tenant、member及sourceSessionId/authGeneration，校验来源会话、设备、成员与provider均有效后读取该凭据记录的最新版本。请求为空对象，不能指定工号、用户、其他session或provider。仅由插件既有凭据handler为本人DSH会话skill调用，插件沿用宿主执行上下文与owner核对。token换发提交后读取新值，退出/失效后不可读。响应含工号、最新有效token及更新时间，cookies仅为内部应用所需私有映射项。响应Cache-Control no-store，响应体/原始Cookie不进入访问日志、追踪、诊断、静态配置或工具会话记录，skill只在进程内使用并输出业务结果。
     */
    post: operations['readMyUacCredentials'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/uac/sso': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 门户服务端尝试SSO免扫码登录草案
     * @description 仅portal/login用途。门户顶层导航服务端签发120秒一次性navigationProof，绑定浏览器事务cookie、完整Origin、tenant/provider和导航资格；POST精确Origin、CSRF和CAS消费验证。auto须再次检查导航资格及退出抑制，continue仅由旧版可信页面明确按钮触发，不接受link/stepup或客户端UAC凭据。Cookie只由门户服务端读取，私有映射选Portal完整配对优先、其次UDS，禁止跨体系混配；前端不读取或转发Cookie。未开启、无Cookie、退出抑制或上游验证不通过返回scan_required；安全围栏失败403。成功保存验证返回的令牌（优先 other.token，仅字段缺失时读取 bo.token；显式非法字段不回退），执行既有准入，UAC校验通过后不追加平台验证器，轮换会话ID，SSO/扫码共用信息查询与复验。既有有效会话不被该接口静默切换；响应不含上游原文或token，Cache-Control no-store。合法待批准设备的顶层浏览器导航可自动完成门户SSO，批准设备仍需要本人核码与既有验证。按用户决定支持单IP单域名部署，SSO按既有开关与Cookie可用性生效。
     */
    post: operations['loginUacSso'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/providers/{providerId}/uac': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    /**
     * 读取 UAC 身份源配置草案
     * @description 返回UAC权威配置投影，与通用Provider读取使用相同修订。 尚未通过UAC接口配置的停用占位实例返回404，配置表单使用通用Provider读取的ETag并以默认关闭初始化。
     */
    get: operations['getUacProviderConfig'];
    /**
     * 配置已有 UAC 身份源草案
     * @description UAC enabled/config的唯一写入口，和通用Provider共用同一行及ETag。systemCode映射由受信企业适配器处理，真实主机、路径和其他系统标识仅来自私有配置。停用原子撤销挑战、源会话和关联设备授权。If-Match必填，缺失或不匹配均返回412。
     */
    put: operations['putUacProviderConfig'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/uac/challenges': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 创建绑定入口事务的 UAC 挑战草案
     * @description 精确 Origin 校验后设置现有 portal/admin 分名 HttpOnly 登录事务 cookie，tenant/audience 由可信入口解析。一次一事务，新事务取消旧挑战。只返回公开扫码坐标，不返回绑定证明。 purpose=login可匿名。purpose=link需要当前已认证入口会话且最近10分钟内完成认证，绑定已有账号的sessionId和认证代次，缺失401、过期或主体变化拒绝，禁止降级为匿名login。扫码所得另一身份必须新鲜，重复绑定遵循现有唯一约束。
     */
    post: operations['createUacChallenge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/uac/challenges/{challengeId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    /**
     * 读取挑战状态草案
     * @description 需要正确登录事务 cookie、受信 Host 与同源 Fetch Metadata，存在 Origin 时校验精确值。仅安装时已明确确认 insecureHttpAcknowledged 的 IP+HTTP 部署，在全部 Sec-Fetch-* 缺失时可用单值 Auriga-UAC-Poll:same-origin 作为非简单请求证明；该路由不授予 CORS，跨域预检拒绝。HTTPS、域名部署或存在任意 Fetch Metadata 时仍严格要求同源 Metadata，兼容头不覆盖它。客户端同时使用 fetch mode=same-origin。GET 仅读状态，上游轮询由 IAM 调度。未知或绑定失败统一404。响应 Cache-Control no-store。 purpose=login可匿名。purpose=link需要当前已认证入口会话且最近10分钟内完成认证，绑定已有账号的sessionId和认证代次，缺失401、过期或主体变化拒绝，禁止降级为匿名login。扫码所得另一身份必须新鲜，重复绑定遵循现有唯一约束。
     */
    get: operations['getUacChallenge'];
    put?: never;
    post?: never;
    /**
     * 取消本次挑战草案
     * @description 绑定 cookie + 精确 Origin。仅取消该事务，禁止撤销其他已登录会话。 purpose=login可匿名。purpose=link需要当前已认证入口会话且最近10分钟内完成认证，绑定已有账号的sessionId和认证代次，缺失401、过期或主体变化拒绝，禁止降级为匿名login。扫码所得另一身份必须新鲜，重复绑定遵循现有唯一约束。
     */
    delete: operations['cancelUacChallenge'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/uac/challenges/{challengeId}/complete': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 原子消费已验证挑战草案
     * @description 需要绑定 cookie + 精确 Origin。验证身份和成员策略后才设置现有入口会话 cookie。UAC purpose=login 校验通过后直接完成，不追加平台 TOTP 或首个验证器登记；其他用途继续既有验证要求。完成结果只在原事务发起端可重复读取，绝不重复创建会话。尚未 verified 返回409，过期返回404。 purpose=login可匿名。purpose=link需要当前已认证入口会话且最近10分钟内完成认证，绑定已有账号的sessionId和认证代次，缺失401、过期或主体变化拒绝，禁止降级为匿名login。扫码所得另一身份必须新鲜，重复绑定遵循现有唯一约束。
     */
    post: operations['completeUacChallenge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/uac/diagnostic-bundles': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 导出当前租户的脱敏UAC诊断包草案
     * @description 额外要求audit.events.read和ops.alerts.read，精确管理Origin及CSRF。IAM受信读取audit和Loki，先脱敏、校验、生成受保护临时zip，再重新核权并直接下载。禁止任意URL/查询输入。包含当前租户/可选provider，最大24小时/50MiB，部分来源缺失须在manifest及X-Auriga-Diagnostic-Partial中标明。导出动作写审计。随NAS默认部署包发布，管理台提供按钮。
     */
    post: operations['downloadUacDiagnosticBundle'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/credentials': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List credential metadata without secret values */
    get: operations['listCredentials'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/credentials/{instanceId}/revoke': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Revoke a managed credential and rotate its workspace version
     * @description Commits IAM device and session revocation before requesting workspace version rotation. Retries return the existing successor version. New material is issued on the existing startup or renewal reconciliation workflow.
     */
    post: operations['revokeCredential'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/devices': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List tenant terminals or the unified message network */
    get: operations['listAdminDevices'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/devices/{deviceId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        deviceId: string;
      };
      cookie?: never;
    };
    /** Read a terminal or network endpoint */
    get: operations['getAdminDevice'];
    put?: never;
    post?: never;
    /**
     * Revoke terminal credentials and network node
     * @description Requires recent step-up. Idempotent; committed revocation is authoritative for device access and refresh. Read the terminal afterwards to confirm.
     */
    delete: operations['revokeAdminDevice'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/network/realm': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Reserve the tenant network realm before offline signing
     * @description Repeated calls return the same IAM-assigned realm. Uses the tenant of the authenticated
     *     administrator. Creates no account, device, node, ticket or signing material.
     */
    post: operations['prepareNetworkRealm'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/network/config': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * @description 设备批准后，以与 register 相同的设备 Bearer 凭据和限流读取站点的公开消息网络配置。
     *     当前受验证设备与其租户的 IAM realm 决定返回范围，不要求已有消息节点，也不创建节点或票据。
     *     正常 TLS 的既有平台 Origin 提供配置，客户端仅对匹配当前设备和租户的同源响应采信。
     *     对既有安装只能继续使用同一组批准的网络 pin，根或入口迁移须走受控更新。
     *     成功表示找到已批准的安装配置，连接仍需通过 READY。
     */
    get: operations['readDeviceNetworkConfiguration'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/network/register': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * @description 设备接受 aud=auriga、ptyp=device、ctx=device、scope=auriga.connect 且有 auriga.connect.collab.use 的 Bearer 访问令牌。
     *     专享总部接受 NodeControl 经当前池宿主签租的 aud=auriga、ptyp=service_account、ctx=service、scope=auriga.system.network 短期令牌。
     *     系统令牌禁止 sid/did，IAM 按租户、系统主体、systemEndpoint、systemHost、placementEpoch、placementRevision、systemBootstrap 和当前放置在线复核。
     *     系统令牌只用于网络注册、发票、读取签名材料及初始化完成后的网络提交。配置接口仍只接受设备。
     *     不接受 cookie、刷新令牌、portal/admin、普通服务账号或 instance。租户与端点只取已验证凭据，系统端点 UUID 复用响应的 device 字段。
     *     桌面可提交绑定当前登录设备的 installation 签名，验证后同租户同账号同安装重登沿用原 node，device 始终取当前登录。空请求按原设备登记。
     *     同一设备重复注册返回同一 node；已吊销设备/节点、失效会话、停用账号、组织关闭网络均 common.forbidden。
     *     重新安装/克隆必须取得新设备凭据；客户端不能指定 node、系统地址或 audience。请求体省略时等同空对象。
     *     register/tickets 共用数据库固定五分钟窗口，单设备 30、单账号 120、单组织 3000 次；超限 common.rate_limited。
     *     所有响应禁止缓存；公网经 HTTPS，内部 edge→IAM 传输沿现有可信 hop 规则。
     *     created 表示本次提交事务实际 INSERT 新设备 node 或将预留的系统端点首次 UPDATE 为已注册。幂等重试或并发落败均为 false，不重放历史 true。
     *     true 仅供认证 HTTPS 当前 device/node、当前真实请求 generation 一次初始化；完整验签 READY 确认 incarnation 并原子落完整 ledger 后才开放业务。
     *     普通设备在 false 或缺 created 且无完整 ledger 时必须拒绝初始化。绑定安装后普通重登仍为原节点，账本丢失时需明确注销设备后再建立新节点。
     *     仅系统端点可凭当前 NodeControl 租约签发的首账本挑战恢复未完成的初始化。每次重租使上次未确认的挑战失效。
     *     完整验签 READY 和原子落盘后经同一受信通道一次确认，确认前不开放业务。确认后永久停止签发挑战，已有完整账本按原身份恢复，损坏或丢失仍须拒绝。
     *     created 不是授权令牌，不存为永久配置，不从缺目录/空 vault/零高水位/keyset 推断；不重置 local 或补造 operation 回执。
     */
    post: operations['registerNetworkClient'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/network/tickets': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * @description 与 register 相同的设备或系统租约准入、限流和无缓存要求。node 必须属于当前已登记端点，拒绝未知字段（含 serverAudience）。系统票据同时绑定宿主、放置代次与初始化挑战，兑换时重新验证。
     *     serverAudience 仅取服务端 auriga.iam.network.client-server-audience，且必须在 server-audiences 白名单中；
     *     仅一个白名单值时可自动选取，其他未配置情形 common.unavailable，绝不从请求/Host/查询参数取 audience。
     *     expiresAt 是最多 30 秒的一次性兑换窗口，connectionExpiresAt 是允许连接的绝对最晚截止，最长一小时且不超过当前设备背后的会话期限和组织限制。
     *     兑换时重核设备/会话/组织并可进一步缩短连接期限，不能因延迟兑换延长返回的截止。访问 JWT 到期需要刷新控制面凭据，但不自动把有效数据连接限制为五分钟。
     *     客户端将 identity.tenant/node/device 与 ticket 按 connect-token.schema.json 组装 NATS CONNECT auth_token。
     *     ingress 和精确 subject 从随机票据派生，不提供模型会话或额外授权；CONNECT 后仍须通过应用 READY。
     *     每设备最多 8 张未过期票据，达到上限返回 common.forbidden；票据只存摘要，响应丢失须重新申请。
     */
    post: operations['prepareNetworkClientTicket'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/providers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** 登录页可选的身份源 */
    get: operations['listLoginProviders'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/transactions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 开始一次登录（或绑定、补验证）
     * @description 返回第一步。按本入口下发 portal/admin 分名的登录事务cookie（见文首），绑定事务和浏览器，扫码类防转发。
     *     purpose=link / stepup 时需要已登录。
     *     nativeConnect 仅已显式登记的第一方public client在portal的team-account账号+TOTP或内置emergency账号登录使用；UAC经同名challenge创建字段发起，可信UAC校验完成后不追加平台验证器，
     *     purpose固定login、returnTo省略或/、不带invitationCode；拒绝任何外来设备码/主体/权限和未知字段。
     *     创建响应nativeDevice只回一次，GET/SSE/advance不回放；完成登录仅批准本事务自己的grant，
     *     token端点仍须S256 verifier兑换device-only凭据，不得自动调用人工核码或consent接口。
     */
    post: operations['createLoginTransaction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/transactions/{txId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    get: operations['getLoginTransaction'];
    put?: never;
    post?: never;
    delete: operations['cancelLoginTransaction'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/transactions/{txId}/events': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    /**
     * 订阅事务变化（SSE）
     * @description 每次步骤变化发一个 `event: step`，data 是 LoginTransaction 的 JSON；事务结束（完成、失败、过期、取消）后发
     *     `event: end` 并关闭。qr、device 步骤用它等待手机确认。
     */
    get: operations['streamLoginTransaction'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/transactions/{txId}/advance': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 提交输入，推进到下一步
     * @description 完成时 step.type=complete，按本事务的规范入口/audience下发对应会话cookie并清除本audience事务cookie。
     *     另一个入口的会话和事务不变；IP管理台不下发可读CSRF cookie，完成后调用管理CSRF登记接口。
     */
    post: operations['advanceLoginTransaction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/callback/{providerId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    /**
     * 跳转类身份源的固定回调地址
     * @description 用查询参数及本入口audience的登录事务cookie推进事务，然后302回本入口登录页（完成时回已验证的returnTo）。
     *     外部重定向的GET可缺Origin；只此精确回调允许，以固定provider回调、一次性state/nonce/PKCE、事务cookie及
     *     事务Origin/tenant/audience绑定代替普通写请求CSRF。不得推广到其它路径或其它方法。
     */
    get: operations['loginCallbackGet'];
    put?: never;
    /**
     * 回调（POST 绑定，例如 SAML、Apple）
     * @description 跨站 POST 不会带 SameSite=Lax 的事务 cookie：iam 把表单参数暂存（5 分钟、一次性，按随机 resume 键），
     *     然后 303 跳到同源的 GET /login/callback/{providerId}?resume=<键>，在 GET 里校验事务 cookie 后继续。
     *     这是精确协议例外：仅已登记provider固定POST回调，校验协议state/签名等，resume绑定原事务、
     *     tenant/audience/规范回调Origin，不产生会话或完成登录；最终GET还需对应audience事务cookie。
     */
    post: operations['loginCallbackPost'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/qr/{challengeId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    /**
     * 手机扫码后查看登录请求（内置扫码）
     * @description 手机端已登录；返回发起端信息，用户在手机上**输入**电脑上显示的两位比对码。
     *     purpose 为 link 或 stepup 时，手机端的账号必须等于事务所属的账号，否则 403。
     */
    get: operations['getQrChallenge'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/qr/{challengeId}/confirm': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['confirmQrChallenge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/login/qr/{challengeId}/reject': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['rejectQrChallenge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/logout': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * @description 校验本入口完整Origin和本会话CSRF，仅吊销实际消费的当前audience会话；清除该audience的session、
     *     登录事务及CSRF状态。门户登出使它关联的实例cookie/原WS失效，但不注销独立管理会话；管理登出反之。
     *     IP管理台清空全部已登记adminCsrfTokens；不能一并清除门户CSRF或另一入口的cookie。
     */
    post: operations['logout'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/session/csrf-tokens': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 为本人当前管理浏览器会话登记内存CSRF令牌（IP0，待IP1实现）
     * @description 仅IP模式管理入口启用。精确 POST /api/iam/v1/admin/session/csrf-tokens 是唯一免旧CSRF头的登记操作。
     *     edge必须验证可信admin listener、完整规范admin Origin、当前admin浏览器session、JSON及下列固定非简单头。
     *     普通同源POST fetch会自动带Origin；不使用可能没有Origin的GET恢复流程。缺失/null/多个/错scheme或端口Origin拒绝。
     *     固定头不是秘密，不能使其它路由免CSRF；不开放CORS/JSONP/重定向，不允许service/device或任意admin Bearer替代cookie。
     *     edge只向受信IAM hop换发绑定当前sid/tid的ctx=admin令牌；IAM按权威会话重查账号/tenant/audience/到期/吊销，
     *     实现使用AuthenticatedOnly+AdminOnly，不新增权限key，不允许请求指定目标会话。
     *
     *     每个tab/document先用crypto.getRandomValues生成32字节、无填充base64url token，仅保存在内存中并提交。
     *     IAM事务锁定当前会话，清理过期条目，只保存UTF-8 token的SHA-256小写十六进制hash及到期；不能从csrfHash还原原文。
     *     同一有效hash重试返回同一expiresAt且不延长；不同tab各有独立条目，不全局轮换或覆盖其它tab。
     *     每会话最多32个有效条目，满额返回429和Retry-After，不挤占有效条目；到期取min(当前时间+900秒,会话绝对/闲置到期)。
     *     响应回显本次提交的token，不需要持久化可逆明文；只有IAM事务提交成功才返回200，原文不进KV、日志或URL。
     *     刷新/新tab/丢失内存/到期使用新token；响应丢失只重试相同请求token。续期重发JWT不延长token期限。
     *     管理写请求的X-Auriga-CSRF由edge通过VerifyAdminSessionCsrf在线验证，失败关闭；IP模式不退回旧csrfHash/cookie比较。
     *     401回管理登录；403仅在确认会话仍有效且token过期/未知时登记新token，不自动重放已发出的非幂等业务写请求。
     *     登出、会话到期/吊销清空所有hash；并发登记与吊销锁同一权威会话，不能让KV延迟/旧续期写复活。
     *     响应仅同源JSON，Cache-Control:no-store、X-Content-Type-Options:nosniff；禁止持久化、URL、可读cookie和跨源postMessage。
     *     domain模式保留既有按源CSRF cookie流程，本操作不启用；完整规范及后续实测矩阵见deployment/README.md。
     */
    post: operations['registerAdminSessionCsrfToken'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getMe'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/sessions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listMySessions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/sessions/{sessionId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['revokeMySession'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/sessions/revoke-others': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['revokeMyOtherSessions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/identities': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description 绑定新身份用 POST /login/transactions（purpose=link）。 */
    get: operations['listMyIdentities'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/identities/{identityId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** @description 需要 10 分钟内做过二次验证，否则 403 iam.step_up_required；不能解绑最后一个身份（409 iam.last_identity）。 */
    delete: operations['unlinkMyIdentity'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/password': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** @description 只适用于团队账号身份。 */
    put: operations['changeMyPassword'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/mfa': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getMyMfa'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/mfa/totp/enrollment': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['beginTotpEnrollment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/mfa/totp/enrollment/{enrollmentId}/confirm': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['confirmTotpEnrollment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/mfa/totp': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** @description 需要近期二次验证；策略要求必须有多因素时不能删除最后一种（409 iam.mfa_required）。 */
    delete: operations['deleteTotp'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/passkeys': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listMyPasskeys'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/passkeys/registration': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['beginPasskeyRegistration'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/passkeys/registration/{registrationId}/complete': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['completePasskeyRegistration'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/passkeys/{passkeyId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        passkeyId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['deleteMyPasskey'];
    options?: never;
    head?: never;
    patch: operations['renameMyPasskey'];
    trace?: never;
  };
  '/me/devices': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listMyDevices'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/devices/{deviceId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        deviceId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /** @description 吊销设备凭据（刷新令牌），设备上的插件需要重新登录。 */
    delete: operations['revokeMyDevice'];
    options?: never;
    head?: never;
    patch: operations['renameMyDevice'];
    trace?: never;
  };
  '/device/{userCode}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    /** 门户 /device 页查看待确认的设备 */
    get: operations['getDeviceRequest'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/device/{userCode}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 要求 10 分钟内做过二次验证（否则 403 iam.step_up_required）；页面必须让用户手动输入或逐字核对 userCode，并显示发起端 IP。 */
    post: operations['approveDeviceRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/device/{userCode}/deny': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['denyDeviceRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/connectors': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listConnectorTypes'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/connectors/remote': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['registerRemoteConnector'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/connectors/remote/{type}/rotate-secret': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 生成新的共享密钥，只返回这一次。过渡期（默认 24 小时）内平台同时用新旧两个密钥签名，之后旧密钥作废。 */
    post: operations['rotateRemoteConnectorSecret'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/connectors/remote/{type}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['unregisterRemoteConnector'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/providers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listProviders'];
    put?: never;
    /** @description UAC类型创建须config={}满足ProviderInput必填，仅创建未配置占位实例，初始enabled=false，省略enabled按false。显式enabled=true或非空config返回400。占位创建跳过完整连接器configSchema校验，唯一UAC配置入口执行完整验证并启用。实现保留原JSON字段存在性以区分省略和显式值，非UAC沿用通用默认true。 */
    post: operations['createProvider'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/providers/{providerId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    get: operations['getProvider'];
    put?: never;
    post?: never;
    /** @description 应急账号不能删除（409 iam.provider_builtin）；还有账号只能用它登录时 409 iam.provider_in_use。 */
    delete: operations['deleteProvider'];
    options?: never;
    head?: never;
    /** @description JSON Merge Patch。config 里没给的机密字段保持原值。UAC类型禁止通过本入口修改enabled或config，含这些键即400 common.validation_failed，必须使用UAC配置入口，允许其余展示元数据更新。 */
    patch: operations['updateProvider'];
    trace?: never;
  };
  '/admin/providers/{providerId}/test': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** 校验配置并试连外部系统 */
    post: operations['testProvider'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/providers/{providerId}/directory/search': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    /** 在身份源的目录里搜人（邀请时用；连接器需支持 directory 能力） */
    get: operations['searchProviderDirectory'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listAccounts'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts/{accountId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    get: operations['getAccount'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts/{accountId}/mfa/reset': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 清除 TOTP 和 Passkey，下次登录要求重新设置；同时吊销全部会话。 */
    post: operations['resetAccountMfa'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts/{accountId}/identities/{identityId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
        identityId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['unlinkAccountIdentity'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts/{accountId}/sessions': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    get: operations['listAccountSessions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/accounts/{accountId}/sessions/revoke': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['revokeAccountSessions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/emergency': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getEmergencyAccount'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/emergency/rotate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 重新生成应急账号的口令和 TOTP 密钥。只返回这一次；通知所有超管。 */
    post: operations['rotateEmergencyAccount'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/service-accounts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listServiceAccounts'];
    put?: never;
    post: operations['createServiceAccount'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/service-accounts/{serviceAccountId}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    get: operations['getServiceAccount'];
    put?: never;
    post?: never;
    delete: operations['deleteServiceAccount'];
    options?: never;
    head?: never;
    patch: operations['updateServiceAccount'];
    trace?: never;
  };
  '/admin/service-accounts/{serviceAccountId}/secrets': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description 生成 client_credentials 用的密钥，只返回这一次。 */
    post: operations['createServiceAccountSecret'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/service-accounts/{serviceAccountId}/secrets/{secretId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete: operations['deleteServiceAccountSecret'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/keys/identity-header/rotate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * 轮换 edge 身份头签名密钥
     * @description mode=scheduled：生成新的 NEXT；只有在所有运行中实例的规格都已包含它（或超过固定传播期，默认 24 小时）之后，edge 才把它切成 CURRENT，旧的转为 RETIRING。
     *     mode=compromise：立即把当前密钥标为 REVOKED，edge 改用新密钥，下发规格让实例立即删除被吊销的 kid（来不及更新的实例会暂时 401，这是预期）。
     */
    post: operations['rotateIdentityHeaderKey'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    /** @description 表单解码后的单值结构；解析原始表单先拒绝重复参数。scope只可缩小授权范围，resource省略为平台刷新；AI resource必须使用标准设备lineage及在线来源绑定。 */
    StandardDeviceRefreshRequest: {
      /** @constant */
      grant_type: 'refresh_token';
      client_id: string;
      refresh_token: string;
      scope?: string;
      /** @constant */
      resource?: 'urn:auriga:ai-gateway';
    };
    /** @description 已登记平台公共RFC8628客户端，以本client token作为possession proof，只撤该device及所有refresh代际/派生连接；不能选择did或撤来源会话。未知、过期、重复token均200空对象。 */
    StandardDeviceRevokeRequest: {
      client_id: string;
      token: string;
      /** @enum {string} */
      token_type_hint?: 'access_token' | 'refresh_token';
    };
    /** @description GET /me/device-session由当前设备Bearer在线定位，不能传设备ID；UAC来源必须有IAM权威绑定且与JWT一致，其他来源省略。无需浏览器sid；不能捏造Me.session。 */
    StandardDeviceIdentity: {
      /** Format: uuid */
      accountId: string;
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      deviceId: string;
      /** Format: uuid */
      providerId: string;
      clientId: string;
      /** @enum {string} */
      authorizationMode: 'standard_device' | 'native_tx';
      /** Format: date-time */
      expiresAt: string;
      uacSessionBinding?: components['schemas']['UacSessionBinding'];
    };
    /** @description 标准设备AI票，不改变native_tx模型专票。IAM按当前授权交集签发，至少一种权限；实际验签、<=3天/来源期限、UAC来源必带绑定及在线检查见standard-device.md；schema不能替代这些运行时检查。 */
    StandardDeviceAiClaims: {
      /** Format: uri */
      iss: string;
      /** Format: uuid */
      sub: string;
      /** Format: uuid */
      tid: string;
      /** Format: uuid */
      did: string;
      jti: string;
      /** @constant */
      aud: 'auriga.ai-gateway';
      /** @constant */
      ptyp: 'device';
      /** @constant */
      ctx: 'device';
      scope: string;
      iat: number;
      nbf?: number;
      exp: number;
      auth_time?: number;
      /** @enum {string} */
      mtyp: 'member' | 'external';
      perms: ('auriga.connect.models.invoke' | 'auriga.connect.collab.use')[];
      roles?: unknown[];
      sid?: never;
      instanceId?: never;
      uacSessionBinding?: components['schemas']['UacSessionBinding'];
    };
    /** @enum {string} */
    UacRevalidationFailureClass:
      | 'business_rejected'
      | 'identity_mismatch'
      | 'upstream_fault'
      | 'retry_exhausted';
    /** @description 仅svc:edge使用。IAM在受委派tenant内规范化userCode（去连字符、大写），解析唯一、未过期且未消费的权威设备事务，核对provider和来源绑定；失败统一404。解析和导航证明绑定原子完成，不向浏览器返回grant ID。受信的顶层导航可自动验证浏览器SSO，设备批准仍需要本人核码及既有验证。 */
    UacDeviceNavigationIssueRequest: {
      /** Format: uuid */
      requestId: string;
      /** Format: uuid */
      providerId: string;
      /** Format: uri */
      origin: string;
      /** @constant */
      continuation: 'device';
      transactionCookie?: string;
      suppressionCookie?: string;
      fetchMetadata: {
        dest?: string;
        mode?: string;
        site?: string;
        user?: string;
      };
      userCode: string;
      /** @description edge转发本入口现有CSRF cookie供IAM验证及复用；不得信任浏览器自报绑定。 */
      csrfCookie?: string;
    };
    /** @description 仅可信edge签发门户导航；tenant来自内部授权，Origin与受信入口精确匹配。Fetch Metadata缺项不具备auto资格。设备续接只能调用device-navigation-proofs并传userCode；本端口拒绝device续接和任何deviceGrantId。 */
    UacNavigationIssueRequest: {
      /** Format: uuid */
      requestId: string;
      /** Format: uuid */
      providerId: string;
      /** Format: uri */
      origin: string;
      /** @enum {string} */
      continuation: 'portal';
      transactionCookie?: string;
      suppressionCookie?: string;
      fetchMetadata: {
        dest?: string;
        mode?: string;
        site?: string;
        user?: string;
      };
      /** @description edge转发本入口现有CSRF cookie供IAM验证及复用；不得信任浏览器自报绑定。 */
      csrfCookie?: string;
    };
    UacNavigationIssued: {
      context: components['schemas']['UacNavigationContext'];
      transactionCookie: string;
      /** @enum {integer} */
      ttlSeconds: 120;
      /** @description 仅受认证内部响应交edge设置可读CSRF Cookie；不得进入HTML或日志。已有有效CSRF时复用并返回同值。 */
      csrfCookie?: string;
    };
    UacRevalidationPolicy: {
      /**
       * @default token-verify
       * @enum {string}
       */
      strategy: 'token-verify' | 'department';
      /** @default 7200 */
      intervalSeconds: number;
      /** @default 30 */
      retryIntervalSeconds: number;
      /** @default 3 */
      maxRetries: number;
      /** Format: int64 */
      configRevision?: number;
    };
    /**
     * @description 兼容原名；语义为failureClass，新消费者使用UacRevalidationFailureClass
     * @enum {string}
     */
    UacRevalidationReason:
      | 'business_rejected'
      | 'identity_mismatch'
      | 'upstream_fault'
      | 'retry_exhausted';
    /** @enum {string} */
    UacFaultReason:
      | 'transport_error'
      | 'http_error'
      | 'invalid_json'
      | 'missing_code'
      | 'invalid_code'
      | 'invalid_success_payload';
    UacCredentialEnvelope: {
      keyId: string;
      /** @constant */
      algorithm: 'A256GCM';
      nonce: string;
      ciphertext: string;
      aad: {
        /** Format: uuid */
        tenantId: string;
        /** Format: uuid */
        providerId: string;
        /** @enum {string} */
        purpose: 'uac_credential';
      };
    };
    UacDecryptionKeyring: {
      activeKeyId: string;
      decryptKeyIds: string[];
      /** Format: int64 */
      revision: number;
      /** @description 仅兼容迁移旧无keyId密文的显式旧键映射 */
      legacyKeyId?: string;
    };
    UacDiagnosticSettings: {
      /** @default false */
      enabled: boolean;
      /** Format: date-time */
      expiresAt?: string;
      /** Format: int64 */
      revision: number;
    } & unknown;
    UacDiagnosticSettingsWrite: {
      enabled: boolean;
      /** @default 900 */
      ttlSeconds: number;
    };
    UacNavigationContext: {
      navigationProof: string;
      /** Format: date-time */
      expiresAt: string;
      /** Format: uuid */
      transactionId: string;
      /** @enum {string} */
      purpose: 'portal' | 'device';
      autoEligible: boolean;
      autoSuppressed: boolean;
    };
    UacNavigationProofBinding: {
      /** Format: uuid */
      transactionId: string;
      proofHash: string;
      /** Format: uri */
      origin: string;
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      providerId: string;
      /** @enum {string} */
      audience: 'portal';
      /** @enum {string} */
      purpose: 'login';
      /** @enum {string} */
      continuation: 'portal' | 'device';
      autoEligible: boolean;
      /** Format: date-time */
      expiresAt: string;
      consumed: boolean;
    };
    UacLogoutSuppression: {
      /** Format: uuid */
      browserSessionId: string;
      /** Format: uuid */
      tenantId: string;
      /** Format: uri */
      origin: string;
      /**
       * @description 退出抑制标记；显式继续不能清除
       * @default true
       */
      suppressed: boolean;
      /** Format: int64 */
      revision: number;
    };
    UacCredentialBinding: {
      /** Format: uuid */
      tenantId: string;
      /** Format: uuid */
      memberId: string;
      /** Format: uuid */
      deviceId: string;
      /** Format: uuid */
      sourceSessionId: string;
      /** Format: uuid */
      providerId: string;
      authGeneration: number;
      /** @description 可选凭据读取/CAS元数据，不参与设备或外壳准入；token轮换不使绑定失效 */
      credentialVersion?: number;
      /** Format: date-time */
      expiresAt: string;
    };
    UacDiagnosticManifest: {
      /** @constant */
      version: 1;
      /** Format: date-time */
      from: string;
      /** Format: date-time */
      to: string;
      redactorVersion: string;
      /** Format: uuid */
      exportAuditId: string;
      partial: boolean;
      missingSources: (
        'iam' | 'audit' | 'ops' | 'loki' | 'desktop' | 'plugin'
      )[];
      files: {
        /** @enum {string} */
        name:
          | 'uac-steps.jsonl'
          | 'audit.jsonl'
          | 'ops-alerts.json'
          | 'sanitized-config.json'
          | 'uds-detail.jsonl';
        sha256: string;
        /** Format: int64 */
        lines: number;
        /** Format: int64 */
        bytes: number;
        truncated: boolean;
      }[];
      installationVersion: string;
      componentVersions: {
        [key: string]: string;
      };
      sources: {
        /** @enum {string} */
        source: 'iam' | 'audit' | 'ops' | 'loki' | 'desktop' | 'plugin';
        available: boolean;
        /** @enum {string} */
        reason?:
          'available' | 'missing' | 'unreachable' | 'invalid_log' | 'truncated';
      }[];
    };
    UacEnterpriseCredentials: {
      /** @description 新broker读取必须提供IAM权威绑定；可选仅兼容旧消费者，不接受请求自报身份 */
      readonly binding?: components['schemas']['UacCredentialBinding'];
      /**
       * Format: int64
       * @description 当前材料换新/CAS元数据，不作为设备或外壳准入代次
       */
      readonly credentialVersion?: number;
      empNo: string;
      /** @description 最新有效企业token，skill进程内即时使用，禁止输出到工具结果、日志或会话记录 */
      token: string;
      /** Format: date-time */
      updatedAt: string;
      /** @description 仅内部应用需要的私有配置Cookie键值，token项随权威凭据版本更新 */
      cookies?: {
        [key: string]: string;
      };
    };
    UacSsoLogin: {
      /** Format: uuid */
      providerId: string;
      /** @description 门户服务端签发的32字节随机一次性导航证明，非UAC token */
      navigationProof: string;
      /**
       * @description 请求意图不构成用户操作证明，服务器核导航资格与抑制标记
       * @enum {string}
       */
      mode: 'auto' | 'continue';
      invitationCode?: string;
    };
    UacSsoLoginResult: {
      /** Format: uuid */
      transactionId: string;
      /** @enum {string} */
      state: 'authenticated' | 'additional_step_required' | 'scan_required';
    };
    /** @description 当前认证会话的展示资料。purpose固定login_info。available时必须具有department和updatedAt，pending/unavailable时省略department，由生产方执行状态关联校验。该资料不参与授权或复验截止计算。 */
    UacLoginInfo: {
      /** @constant */
      purpose: 'login_info';
      /** @enum {string} */
      status: 'pending' | 'available' | 'unavailable';
      /** @description 仅available时展示，禁止写入普通日志和诊断包 */
      department?: string;
      /**
       * Format: date-time
       * @description 该次信息查询状态持久化的时间，不作为复验时钟
       */
      updatedAt?: string;
    } & unknown;
    UacProviderConfig: {
      /** @default false */
      enabled: boolean;
      /** Format: uri */
      baseUrl: string;
      systemCode: string;
    };
    /** @description Native portal login only. IAM independently verifies the credential and requires an explicit authoritative subject. No session, account, tenant or clientIP assertion is accepted. Nonce is bound to provider/client/PKCE and retained beyond the 120-second issuedAt window (30-second future skew). Retries must send the exact same proof; verified UAC completes through the existing transaction without an additional platform authenticator. */
    UacNativeProof: {
      empNo: string;
      token: string;
      nonce: string;
      /** Format: date-time */
      issuedAt: string;
    };
    UacChallengeCreate: {
      uacProof?: components['schemas']['UacNativeProof'];
      /** @description First-party native login only; purpose=login, no invitationCode. S256 binds the created device grant. */
      nativeConnect?: components['schemas']['NativeConnect'];
      /** Format: uuid */
      providerId: string;
      invitationCode?: string;
      /**
       * @description login可匿名，link要求同入口现有会话及10分钟内新鲜认证，不能同时提交invitationCode
       * @default login
       * @enum {string}
       */
      purpose: 'login' | 'link';
    };
    UacChallenge: {
      nativeDevice?: components['schemas']['NativeDeviceGrant'];
      /** @enum {string} */
      state?: 'verified' | 'cancelled';
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      transactionId: string;
      qrContent?: string;
      /** Format: date-time */
      expiresAt: string;
      pollIntervalSeconds: number;
    };
    UacChallengeStatus: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      state:
        | 'waiting'
        | 'scanned'
        | 'verified'
        | 'expired'
        | 'denied'
        | 'unavailable'
        | 'cancelled'
        | 'failed';
      /** Format: date-time */
      expiresAt: string;
      /**
       * @description 仅failed/denied/unavailable时提供的安全分类，禁止携带原始上游响应
       * @enum {string}
       */
      failureCode?:
        | 'missing_token'
        | 'missing_emp_no'
        | 'upstream_rejected'
        | 'invalid_response'
        | 'transport_error';
    };
    UacCompleteResult: {
      /** Format: uuid */
      transactionId: string;
      /** @enum {string} */
      state: 'authenticated' | 'additional_step_required' | 'linked';
    };
    UacSessionBinding: {
      /** Format: uuid */
      sourceSessionId: string;
      authGeneration: number;
      /** Format: uuid */
      providerId: string;
    };
    UacDiagnosticExport: {
      /** Format: uuid */
      providerId?: string;
      /** Format: uuid */
      correlationId?: string;
      /** @default 7200 */
      sinceSeconds: number;
    };
    CredentialRevoke: {
      /** Format: int64 */
      version: number;
      /** @description Must be true to acknowledge revocation */
      confirm: boolean;
    };
    CredentialMetadata: {
      id: string;
      /** @enum {string} */
      type: 'managed' | 'signing' | 'service' | 'node' | 'keyset';
      /** @enum {string} */
      status:
        | 'active'
        | 'revoked'
        | 'expired'
        | 'next'
        | 'retiring'
        | 'instance_deleted';
      source?: string;
      versionLabel?: string;
      /** @description Instance absent in workspace; status still reflects the IAM credential */
      instanceDeleted?: boolean;
      /**
       * Format: int64
       * @description Authoritative workspace version scheduled for issuance
       */
      replacementVersion?: number;
      /** Format: uuid */
      instanceId?: string;
      /** Format: int64 */
      version?: number;
      /** Format: date-time */
      issuedAt?: string;
      /** Format: date-time */
      expiresAt?: string;
      expiringSoon: boolean;
    };
    CredentialSourceGap: {
      source: string;
      /** @enum {string} */
      reason:
        | 'not_configured'
        | 'not_reported'
        | 'issued_at_unavailable'
        | 'validity_unavailable'
        | 'key_validity_unavailable'
        | 'unavailable'
        | 'installation_scope';
    };
    CredentialList: {
      items: components['schemas']['CredentialMetadata'][];
      /** @description Whether service and node credential metadata is connected */
      serviceMetadataAvailable: boolean;
      sourceGaps?: components['schemas']['CredentialSourceGap'][];
    };
    DesktopDeviceReport: {
      /** Format: uuid */
      installationId: string;
      /** Format: int64 */
      sequence: number;
      clientVersion: string;
      /** @enum {string} */
      channel: 'stable' | 'beta';
      lastUpdate?: {
        /** Format: uuid */
        attemptId: string;
        targetVersion: components['schemas']['DesktopDeviceReport']['clientVersion'];
        /** @enum {string} */
        result: 'succeeded' | 'failed' | 'rolled_back';
        /** @enum {string|null} */
        stage:
          | null
          | 'verify-current'
          | 'verify-release'
          | 'check-release'
          | 'verify-input'
          | 'verify-archive'
          | 'extract'
          | 'verify-package'
          | 'install'
          | 'profile'
          | 'smoke'
          | 'download'
          | 'verify'
          | 'installation'
          | 'copy'
          | 'verify-copy'
          | 'commit';
        /** @enum {string|null} */
        reasonCode:
          | null
          | 'updateFailed'
          | 'ENOENT'
          | 'ENOTDIR'
          | 'EBUSY'
          | 'EPERM'
          | 'EACCES'
          | 'ENOTEMPTY'
          | 'desktop.pending_incomplete'
          | 'desktop.release_invalid'
          | 'desktop.release_withdrawn'
          | 'desktop.release_replaced'
          | 'desktop.archive_invalid'
          | 'desktop.package_invalid'
          | 'desktop.smoke_failed'
          | 'desktop.extract_failed'
          | 'desktop.install_cancelled'
          | 'desktop.in_use';
      };
    };
    DesktopDeviceReportSnapshot: {
      installationId: components['schemas']['DesktopDeviceReport']['installationId'];
      sequence: components['schemas']['DesktopDeviceReport']['sequence'];
      clientVersion: components['schemas']['DesktopDeviceReport']['clientVersion'];
      channel: components['schemas']['DesktopDeviceReport']['channel'];
      lastUpdate?: components['schemas']['DesktopDeviceReport']['lastUpdate'];
      /** Format: date-time */
      reportedAt: string;
    };
    AdminDevicesDevice: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      accountId: string;
      memberName: string;
      name: string;
      platform?: string;
      clientVersion?: string;
      desktopReport?: components['schemas']['DesktopDeviceReportSnapshot'];
      createdAt?: string;
      lastSeenAt?: string;
      /**
       * Format: date-time
       * @description Actual client PING/PONG observed on the edge WSS connection; absent until observed
       */
      lastHeartbeatAt?: string;
      revokedAt?: string;
      /** @enum {string} */
      endpointType?: 'field' | 'managed' | 'system' | 'client';
      /** Format: uuid */
      instanceId?: string;
      networkNode?: string;
      systemAddress?: string;
      /** @enum {string} */
      disconnectStatus?: 'pending' | 'confirmed';
      /** @enum {string} */
      accessMode: 'native_tx' | 'manual' | 'unknown';
      /** @enum {string} */
      status: 'active' | 'revoked';
      /**
       * @description Authoritative broker connection snapshot; unknown on edge monitoring outage; lastSeenAt is activity rather than heartbeat
       * @enum {string}
       */
      online: 'unknown' | 'online' | 'offline';
    };
    AdminCsrfTokenRegistration: {
      /** @description 每tab由crypto.getRandomValues生成32字节、规范无填充base64url。服务端校格式不能证明熵，客户端必须使用安全随机源。 */
      token: string;
    };
    AdminCsrfToken: {
      token: components['schemas']['AdminCsrfTokenRegistration']['token'];
      /** Format: date-time */
      expiresAt: string;
    };
    LoginProvider: {
      id: components['schemas']['Uuid'];
      connectorType: string;
      displayName: components['schemas']['LocalizedText'];
      buttonText?: components['schemas']['LocalizedText'];
      icon?: string;
      order: number;
      /**
       * @description 第一步的类型，登录页据此决定布局（例如直接显示二维码）。
       * @enum {string}
       */
      primaryStep: 'redirect' | 'qr' | 'form' | 'webauthn' | 'device';
    };
    CreateLoginTransaction: {
      providerId: components['schemas']['Uuid'];
      /**
       * @default login
       * @enum {string}
       */
      purpose: 'login' | 'link' | 'stepup';
      invitationCode?: string;
      nativeConnect?: components['schemas']['NativeConnect'];
      /** @description 完成后回到哪里；只接受本入口的绝对路径（不能以 // 或 /\ 开头），服务端另做规范化与路由白名单验证。会话audience由edge按受信listener和完整scheme/authority决定。 */
      returnTo?: string;
    };
    NativeConnect: {
      clientId: string;
      codeChallenge: string;
      /** @constant */
      codeChallengeMethod: 'S256';
      deviceName?: string;
    };
    NativeDeviceGrant: {
      /** @description 服务端自产256-bit明文，仅本创建响应一次回给Host内存。 */
      deviceCode: string;
      /** Format: date-time */
      expiresAt: string;
      /** @description token轮询间隔秒数，初始5。 */
      interval: number;
    };
    CreateLoginTransactionResult: components['schemas']['LoginTransaction'] & {
      nativeDevice?: components['schemas']['NativeDeviceGrant'];
    };
    LoginTransaction: {
      id: components['schemas']['Uuid'];
      /** @enum {string} */
      status: 'pending' | 'completed' | 'failed' | 'expired' | 'cancelled';
      /** @enum {string} */
      purpose: 'login' | 'link' | 'stepup';
      provider: {
        id: components['schemas']['Uuid'];
        connectorType: string;
        displayName: components['schemas']['LocalizedText'];
      };
      step: components['schemas']['ClientStep'];
      /** Format: date-time */
      expiresAt: string;
    };
    QrChallenge: {
      challengeId: string;
      initiator: {
        ip: string;
        userAgent?: string;
        /** @description 按 IP 粗略推断的位置，可能为空。 */
        location?: string;
      };
      /** @enum {string} */
      purpose: 'login' | 'link' | 'stepup';
      /** Format: date-time */
      expiresAt: string;
    };
    Me: {
      /** @description 当前会话的可选部门展示资料，身份或会话变更时清除 */
      readonly uacLoginInfo?: components['schemas']['UacLoginInfo'];
      account: components['schemas']['Account'];
      session: components['schemas']['SessionView'];
      identities: components['schemas']['IdentityView'][];
      mfa: components['schemas']['MfaStatus'];
    };
    Account: {
      id: components['schemas']['Uuid'];
      tenantId: components['schemas']['Uuid'];
      displayName: string;
      email?: string;
      /** @enum {string} */
      status: 'active' | 'disabled';
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      lastLoginAt?: string;
      /**
       * Format: uri
       * @description 仅 UAC 登录信息查询返回的 HTTPS 头像地址；缺省时前端显示姓名首字
       */
      readonly avatarUrl?: string;
    };
    AccountDetail: {
      account: components['schemas']['Account'];
      identities: components['schemas']['IdentityView'][];
      mfa: components['schemas']['MfaStatus'];
      activeSessions: number;
      devices: components['schemas']['Device'][];
    };
    SessionView: {
      /** @description 仅UAC来源时由IAM生成，刷新须核来源会话和认证代次仍有效 */
      readonly uacSessionBinding?: components['schemas']['UacSessionBinding'];
      id: components['schemas']['Uuid'];
      /** @enum {string} */
      audience: 'portal' | 'admin';
      /** @description 是否是发起本请求的会话。 */
      current: boolean;
      providerId: components['schemas']['Uuid'];
      mfa: boolean;
      ip?: string;
      userAgent?: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      lastSeenAt?: string;
      /** Format: date-time */
      expiresAt: string;
    };
    IdentityView: {
      id: components['schemas']['Uuid'];
      provider: {
        id: components['schemas']['Uuid'];
        connectorType: string;
        displayName: components['schemas']['LocalizedText'];
      };
      /** @description 部分遮挡的外部主体，便于用户辨认。 */
      subjectHint?: string;
      displayName?: string;
      email?: string;
      /** Format: date-time */
      linkedAt: string;
      /** Format: date-time */
      lastLoginAt?: string;
    };
    MfaStatus: {
      totp: boolean;
      passkeys: number;
      /** @description 策略是否要求本账号必须有多因素。 */
      required: boolean;
    };
    TotpEnrollment: {
      enrollmentId: components['schemas']['Uuid'];
      /** @description Base32。 */
      secret: string;
      otpauthUri: string;
      /** Format: date-time */
      expiresAt: string;
    };
    Passkey: {
      id: components['schemas']['Uuid'];
      name: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      lastUsedAt?: string;
      /** @description 是否是可同步的 Passkey。 */
      backedUp?: boolean;
    };
    Device: {
      /** @description 仅UAC来源时由IAM生成，刷新须核来源会话和认证代次仍有效 */
      readonly uacSessionBinding?: components['schemas']['UacSessionBinding'];
      id: components['schemas']['Uuid'];
      name: string;
      /** @enum {string} */
      kind: 'dsh_connect' | 'cli';
      /** @description 例如 `windows/amd64`。 */
      platform?: string;
      clientVersion?: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      lastSeenAt?: string;
      lastIp?: string;
    };
    DeviceRequest: {
      userCode: string;
      clientId: string;
      clientName: components['schemas']['LocalizedText'];
      scopes: string[];
      device: {
        name?: string;
        platform?: string;
        clientVersion?: string;
        ip: string;
        /** @description 按 IP 粗略推断的位置，可能为空。 */
        location?: string;
      };
      /** Format: date-time */
      expiresAt: string;
    };
    ConnectorType: {
      descriptor: components['schemas']['ConnectorDescriptor'];
      /** @enum {string} */
      source: 'builtin' | 'plugin' | 'remote';
      /** Format: uri */
      remoteUrl?: string;
      /** @description 插件加载失败或 SPI 版本不兼容时的原因。 */
      loadError?: string;
    };
    /** @description 身份源实例的准入策略（身份源设计第六节）。 */
    AdmissionPolicy: {
      /**
       * @default invite_only
       * @enum {string}
       */
      mode: 'invite_only' | 'auto_provision' | 'linked_only';
      /**
       * @description 是否信任连接器上报的 mfaPerformed；false 时平台按 mfa 设置自己补验证。
       * @default false
       */
      trustExternalMfa: boolean;
      /** @description mode=auto_provision 时，外部属性满足任一规则即自动开通。规则用到 email 时，ExternalProfile.emailVerified 不为 true 一律不匹配。 */
      autoProvisionRules?: {
        /** @description 外部属性路径，例如 `email`、`organization.department`、`attributes.groups`。 */
        attribute: string;
        /** @enum {string} */
        operator: 'equals' | 'suffix' | 'prefix' | 'in' | 'contains';
        value: string | string[];
        /**
         * @description attribute 有对应的"已验证"标记时（例如 email ↔ emailVerified），要求已验证。
         * @default true
         */
        requireVerified: boolean;
      }[];
      /**
       * @default member
       * @enum {string}
       */
      defaultMemberType: 'member' | 'external';
      /** @description 映射到组时，保存配置前检查组的有效权限是否在操作者权限之内（超管上限，org.grant_exceeds_own）。 */
      attributeMapping?: {
        from: string;
        /** @enum {string} */
        to: 'displayName' | 'email' | 'group';
        /** @description to=group 时，外部值等于它才映射。 */
        match?: string;
        groupId?: components['schemas']['Uuid'];
      }[];
      /**
       * @default new_device
       * @enum {string}
       */
      mfa: 'never' | 'always' | 'new_device';
      /** @default 604800 */
      sessionTtlSeconds: number;
      /** @default 86400 */
      idleTimeoutSeconds: number;
      /**
       * @description 0 表示不复核；需要连接器支持 session_check。
       * @default 0
       */
      externalSessionCheckSeconds: number;
    };
    ProviderDisplay: {
      name: components['schemas']['LocalizedText'];
      buttonText?: components['schemas']['LocalizedText'];
      icon?: string;
      /** @default 100 */
      order: number;
    };
    ProviderInput: {
      connectorType: string;
      display: components['schemas']['ProviderDisplay'];
      /** @description 按连接器的 configSchema 校验。 */
      config: Record<string, never>;
      /** @default true */
      enabled: boolean;
      admission?: components['schemas']['AdmissionPolicy'];
    };
    ProviderPatch: {
      display?: components['schemas']['ProviderDisplay'];
      config?: Record<string, never>;
      enabled?: boolean;
      admission?: components['schemas']['AdmissionPolicy'];
    };
    Provider: {
      id: components['schemas']['Uuid'];
      connectorType: string;
      /** @description 内置实例（应急账号）不能删除。 */
      builtin: boolean;
      display: components['schemas']['ProviderDisplay'];
      /** @description 机密字段不回显，只返回 `{"x-secret-set": true}` 占位。 */
      config: Record<string, never>;
      enabled: boolean;
      admission: components['schemas']['AdmissionPolicy'];
      /**
       * Format: uri
       * @description 填到外部系统里的回调地址。
       */
      callbackUrl: string;
      /** Format: date-time */
      createdAt: string;
      /** Format: date-time */
      updatedAt: string;
    };
    EmergencyAccount: {
      username: string;
      totpConfigured: boolean;
      /** Format: date-time */
      lastLoginAt?: string;
      /** Format: date-time */
      rotatedAt?: string;
    };
    /** @description 服务账号的角色在 org 用角色绑定管理（subject.type=service_account），这里不重复保存。 */
    ServiceAccountInput: {
      name: string;
      description?: string;
      /** @default true */
      enabled: boolean;
    };
    ServiceAccount: {
      id: components['schemas']['Uuid'];
      name: string;
      description?: string;
      enabled: boolean;
      clientId: string;
      secrets: {
        secretId: components['schemas']['Uuid'];
        /** Format: date-time */
        createdAt: string;
        /** Format: date-time */
        expiresAt?: string;
        /** Format: date-time */
        lastUsedAt?: string;
      }[];
      /** Format: date-time */
      createdAt: string;
    };
    FieldError: {
      /** @description JSON Pointer，例如 `/email`。 */
      field: string;
      code: string;
      message?: string;
    };
    /** @description RFC 9457 问题详情。 */
    Problem: {
      /**
       * Format: uri-reference
       * @default about:blank
       */
      type: string;
      /** @description 英文短标题。 */
      title: string;
      status: number;
      /** @description 按 Accept-Language 返回的说明。 */
      detail?: string;
      /** Format: uri-reference */
      instance?: string;
      /**
       * @description 机器可读的错误码，形如 `<域>.<snake_case>`。
       * @example iam.login_tx_expired
       */
      code: string;
      /** @description 错误文案里的参数。 */
      params?: Record<string, never>;
      /** @description 字段级错误（validation_failed 时）。 */
      errors?: components['schemas']['FieldError'][];
      traceId?: string;
    };
    /** @description Online standard-device account profile; no browser session, credentials or identity selectors. account.id is accountId/JWT sub, not a memberId alias. */
    StandardDeviceProfile: {
      account: {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        tenantId: string;
        displayName: string;
        /**
         * Format: uri
         * @description Optional safe absolute HTTP(S) avatar URL from the current account; unsafe values are omitted.
         */
        avatarUrl?: string;
      };
    };
    DeviceNetworkConfiguration: {
      /** @constant */
      schemaVersion: 1;
      /** Format: uuid */
      tenant: string;
      /** Format: uuid */
      device: string;
      platformOrigin: string;
      network: {
        realm: string;
        wssUrl: string;
        roots: {
          kid: string;
          public_key_spki: string;
        }[];
      };
    };
    /** Network register request */
    'register.schema': {
      installation?: {
        publicKey: string;
        signature: string;
      };
    };
    /**
     * Network register result
     * @description Authenticated HTTPS registration result, not a signed network frame or authorization token. created describes only this call's final committed transaction; never replay a historical true. See README.md#https-register-initialization for the one-use initialization boundary.
     */
    'register-result.schema': {
      /** Format: uuid */
      tenant: string;
      realm: string;
      node: string;
      /** Format: uuid */
      device: string;
      systemAddress: string;
      /** @description true only if this call actually INSERTed the authenticated device's new node in its final committed transaction. An existing node, idempotent retry or concurrent loser returns false; transaction retries cannot retain true from a rolled-back attempt. Only the current authenticated HTTPS request generation may consume true once, after fully verified signed READY confirms incarnation and the complete ledger is atomically committed. Never persist as reusable initialization permission. */
      created: boolean;
    };
    /** Network ticket request */
    'ticket-request.schema': {
      /** @description 当前设备已注册的 node，规范 uint64 十进制字符串，最大 18446744073709551615。 */
      node: string;
    };
    NetworkRegistration: {
      /** Format: uuid */
      tenant: string;
      realm: string;
      node: string;
      /** Format: uuid */
      device: string;
      systemAddress: string;
    };
    NetworkClientTicket: {
      identity: components['schemas']['NetworkRegistration'];
      ticket: string;
      serverAudience: string;
      /**
       * Format: date-time
       * @description 一次性兑换窗口截止。
       */
      expiresAt: string;
      /**
       * Format: date-time
       * @description 允许连接的绝对最晚截止，兑换时可进一步缩短。
       */
      connectionExpiresAt: string;
      ingress: string;
      upSubject: string;
      downSubject: string;
      /** @description 允许订阅的私有 reply 前缀，不含通配符。 */
      replyPrefix: string;
      /** @constant */
      protocolVersion: 1;
    };
    /** Format: uuid */
    Uuid: string;
    /**
     * @description 按语言给出的文案，键是 BCP 47 语言标签。至少要有 `en`；前端按当前语言选，没有就用 `en`。
     * @example {
     *       "en": "Password",
     *       "zh-CN": "口令"
     *     }
     */
    LocalizedText: {
      en: string;
    } & {
      [key: string]: string;
    };
    /** @description 跳转到外部地址（OIDC、OAuth、SAML、CAS、微信等），外部系统回调平台固定的回调地址后继续。 */
    RedirectStep: {
      /** @constant */
      type: 'redirect';
      /** Format: uri */
      url: string;
      /**
       * @default GET
       * @enum {unknown}
       */
      method: 'GET' | 'POST';
      /** @description method=POST 时用自动提交表单发送的字段（例如 SAML 的 SAMLRequest、RelayState）。 */
      params?: {
        [key: string]: string;
      };
    };
    /** @description 显示二维码和两位比对码；登录页订阅事务事件（SSE），手机确认后继续。比对码防止二维码被转发到别人的浏览器登录。 */
    QrStep: {
      /** @constant */
      type: 'qr';
      /** @description 要编码进二维码的字符串（通常是 URL）。 */
      content: string;
      /** @description 两位比对码。手机端确认时必须**输入**这两位数字（不是从候选里选）。 */
      matchCode: string;
      /**
       * @default waiting
       * @enum {unknown}
       */
      status: 'waiting' | 'scanned';
      /** Format: date-time */
      expiresAt: string;
      /**
       * @description 不支持 SSE 时的轮询间隔。
       * @default 2000
       */
      pollIntervalMs: number;
      hint?: components['schemas']['LocalizedText'];
    };
    FormField: {
      name: string;
      /** @enum {unknown} */
      kind:
        | 'text'
        | 'password'
        | 'email'
        | 'tel'
        | 'otp'
        | 'select'
        | 'checkbox'
        | 'hidden'
        | 'info';
      label?: components['schemas']['LocalizedText'];
      placeholder?: components['schemas']['LocalizedText'];
      help?: components['schemas']['LocalizedText'];
      /** @default false */
      required: boolean;
      /** @description HTML autocomplete 值，例如 `username`、`current-password`、`one-time-code`。 */
      autocomplete?: string;
      pattern?: string;
      minLength?: number;
      maxLength?: number;
      /** @description kind=select 时的选项。 */
      options?: {
        value: string;
        label: components['schemas']['LocalizedText'];
      }[];
      /** @description 默认值；kind=hidden 时原样提交。kind=info 时不用。 */
      value?: string | boolean;
    };
    StepError: {
      /** @description 错误码，例如 `iam.invalid_credentials`。 */
      code: string;
      message?: components['schemas']['LocalizedText'];
    };
    /** @description 按字段定义渲染表单（口令、LDAP、TOTP、注册资料等），提交后继续。 */
    FormStep: {
      /** @constant */
      type: 'form';
      /** @description 表单标识，提交时原样带回，例如 `password`、`totp`、`register`。 */
      formId: string;
      title?: components['schemas']['LocalizedText'];
      description?: components['schemas']['LocalizedText'];
      fields: components['schemas']['FormField'][];
      submitLabel?: components['schemas']['LocalizedText'];
      /** @description 上一次提交的错误（整表）。 */
      error?: components['schemas']['StepError'];
      /** @description 上一次提交的字段错误，键是字段名。 */
      fieldErrors?: {
        [key: string]: components['schemas']['StepError'];
      };
    };
    /** @description 调用浏览器 WebAuthn 接口（Passkey）。publicKey 是 WebAuthn Level 3 的 JSON 形式（PublicKeyCredentialRequestOptionsJSON / PublicKeyCredentialCreationOptionsJSON）。 */
    WebAuthnStep: {
      /** @constant */
      type: 'webauthn';
      /** @enum {unknown} */
      ceremony: 'get' | 'create';
      publicKey: Record<string, never>;
    };
    /** @description 设备码流程（RFC 8628）：显示用户码，在另一台已登录的设备上确认。 */
    DeviceStep: {
      /** @constant */
      type: 'device';
      userCode: string;
      /** Format: uri */
      verificationUri: string;
      /** Format: uri */
      verificationUriComplete?: string;
      /** Format: date-time */
      expiresAt: string;
      /** @default 5 */
      intervalSeconds: number;
    };
    /** @description 登录完成，会话 cookie 已下发。只出现在发给登录页的步骤里。 */
    CompleteStep: {
      /** @constant */
      type: 'complete';
      /** @description 只能是本平台的绝对路径（不能以 // 或 /\ 开头），服务端另做规范化。 */
      redirectTo: string;
    };
    /** @description 出错。登录页按 code 显示统一的错误文案；retryable=true 时提供重试按钮。 */
    FailStep: {
      /** @constant */
      type: 'fail';
      code: string;
      message?: components['schemas']['LocalizedText'];
      /** @default false */
      retryable: boolean;
    };
    /** @description 平台核心发给登录页的步骤。核心可能在连接器的步骤之后追加自己的步骤（多因素、绑定已有账号、注册资料）。 */
    ClientStep:
      | components['schemas']['RedirectStep']
      | components['schemas']['QrStep']
      | components['schemas']['FormStep']
      | components['schemas']['WebAuthnStep']
      | components['schemas']['DeviceStep']
      | components['schemas']['CompleteStep']
      | components['schemas']['FailStep'];
    /** @description 推进登录事务的输入。 */
    StepInput:
      | {
          /** @constant */
          type: 'callback';
          params: {
            [key: string]: string;
          };
        }
      | {
          /** @constant */
          type: 'form';
          formId: string;
          values: {
            [key: string]: string | boolean;
          };
        }
      | {
          /** @constant */
          type: 'webauthn';
          credential: Record<string, never>;
        }
      | {
          /** @constant */
          type: 'poll';
        }
      | {
          /** @constant */
          type: 'event';
          name: string;
          data?: Record<string, never>;
        };
    ConnectorDescriptor: {
      /** @description 连接器类型，全局唯一，例如 `team-account`、`emergency`、`oidc`、`example-sso`。远程连接器的类型必须以 `remote-` 开头，平台拒绝与内置或已有类型重名。 */
      type: string;
      /**
       * @description 实现的 SPI 主版本。平台拒绝加载不兼容的版本。
       * @constant
       */
      spiVersion: '1';
      /** @description 连接器自己的版本号。 */
      version?: string;
      displayName: components['schemas']['LocalizedText'];
      description?: components['schemas']['LocalizedText'];
      /** @description 图标：https 地址或 data URI（SVG / PNG，≤ 32 KB）。 */
      icon?: string;
      vendor?: string;
      /** Format: uri */
      docsUrl?: string;
      /** @description 可能返回的步骤类型（不含 done、fail）。 */
      steps: ('redirect' | 'qr' | 'form' | 'webauthn' | 'device')[];
      /** @description 可选能力：directory（搜人、离职同步）、session_check（复核外部会话）、credential（下游凭据）。 */
      capabilities?: ('directory' | 'session_check' | 'credential')[];
      /** @description 身份源实例配置的 JSON Schema（2020-12）。管理台按它生成表单；标了 `"x-secret": true` 的字段加密保存、不回显。 */
      configSchema: Record<string, never>;
      /**
       * @description 同一租户能否配置多个实例。
       * @default true
       */
      multipleInstances: boolean;
    };
    /** @description JSON Schema 校验之外的语义校验（例如 issuer 能否访问）。 */
    ValidateConfigResult: {
      ok: boolean;
      problems?: {
        /** @description JSON Pointer，例如 `/clientId`。 */
        path: string;
        code: string;
        message?: components['schemas']['LocalizedText'];
      }[];
    };
    organization: {
      company?: string;
      department?: string;
      departmentPath?: string[];
      employeeId?: string;
      title?: string;
    };
    DirectoryEntry: {
      subject: string;
      displayName?: string;
      email?: string;
      organization?: components['schemas']['organization'];
      /** @description 外部系统里是否在职 / 可用。 */
      active?: boolean;
    };
    DirectoryResult: {
      items: components['schemas']['DirectoryEntry'][];
    };
  };
  responses: {
    /** @description 请求无效（common.validation_failed 等）。 */
    BadRequest: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 没有登录或凭据无效（common.unauthenticated）。 */
    Unauthenticated: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 没有权限（common.forbidden 或更具体的码）。 */
    Forbidden: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 状态冲突（common.conflict 等）。 */
    Conflict: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 太频繁（common.rate_limited）。 */
    RateLimited: {
      headers: {
        'Retry-After': components['headers']['RetryAfter'];
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description 资源不存在（common.not_found）。 */
    NotFound: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
    /** @description If-Match 不匹配（common.precondition_failed）。 */
    PreconditionFailed: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/problem+json': components['schemas']['Problem'];
      };
    };
  };
  parameters: {
    TxId: components['schemas']['Uuid'];
    ProviderId: components['schemas']['Uuid'];
    AccountId: components['schemas']['Uuid'];
    ServiceAccountId: components['schemas']['Uuid'];
    /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
    UserCode: string;
    IdempotencyKey: string;
    /** @description 资源的 ETag；不匹配返回 412。 */
    IfMatch: string;
    Limit: number;
    /** @description 上一页响应里的 nextCursor。 */
    Cursor: string;
  };
  requestBodies: never;
  headers: {
    /** @description IAM生成的UUID；同一登录事务及其导航、SSO、挑战、状态轮询、取消和完成始终使用同值，重试不变，写入阶段日志并供页面展示；不采信客户端同名头。尚未绑定事务的失败生成独立ID。与transactionId语义独立，不含身份或凭据。 */
    UacCorrelationId: string;
    /** @description 多少秒后重试。 */
    RetryAfter: number;
    /** @description 资源版本。 */
    ETag: string;
  };
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  reportDesktopDevice: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['DesktopDeviceReport'];
      };
    };
    responses: {
      /** @description Recorded or already accepted */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      409: components['responses']['Conflict'];
      429: components['responses']['RateLimited'];
    };
  };
  getStandardDeviceProfile: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Bounded account profile; account id is the verified JWT sub. */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StandardDeviceProfile'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      /** @description Authoritative source unavailable; fail closed. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getStandardDeviceSession: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前设备只读身份投影 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StandardDeviceIdentity'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      /** @description 权威来源无法确认，失败关闭 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  issueUacDeviceNavigationProof: {
    parameters: {
      query?: never;
      header: {
        /** @description 沿既有内部租户委派语义；B从受信入口配置构造，剥离浏览器同名头。A仅在svc:edge位于委派白名单时绑定该租户；不能用内部JWT的平台tid替代。 */
        'auriga-tenant-id': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacDeviceNavigationIssueRequest'];
      };
    };
    responses: {
      /** @description 受信服务间响应；no-store，不记录凭据 */
      201: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacNavigationIssued'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 状态冲突（common.conflict 等）。 */
      409: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  issueUacNavigationProof: {
    parameters: {
      query?: never;
      header: {
        /** @description 沿既有内部租户委派语义；B从受信入口配置构造，剥离浏览器同名头。A仅在svc:edge位于委派白名单时绑定该租户；不能用内部JWT的平台tid替代。 */
        'auriga-tenant-id': string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacNavigationIssueRequest'];
      };
    };
    responses: {
      /** @description 受信服务间响应；no-store，不记录凭据 */
      201: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacNavigationIssued'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 状态冲突（common.conflict 等）。 */
      409: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getUacDiagnosticSettings: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前权威记录 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacDiagnosticSettings'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  putUacDiagnosticSettings: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
      };
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacDiagnosticSettingsWrite'];
      };
    };
    responses: {
      /** @description 当前权威记录 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          ETag?: string;
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacDiagnosticSettings'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description If-Match 不匹配（common.precondition_failed）。 */
      412: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  readMyUacCredentials: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': Record<string, never>;
      };
    };
    responses: {
      /** @description 当前本人企业凭据，仅交受控skill执行进程即时使用 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacEnterpriseCredentials'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 太频繁（common.rate_limited）。 */
      429: {
        headers: {
          'Retry-After': components['headers']['RetryAfter'];
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  loginUacSso: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacSsoLogin'];
      };
    };
    responses: {
      /** @description 登录结果或扫码降级，浏览器会话cookie仅按原入口规则设置 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacSsoLoginResult'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 太频繁（common.rate_limited）。 */
      429: {
        headers: {
          'Retry-After': components['headers']['RetryAfter'];
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getUacProviderConfig: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 草案响应 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          ETag: components['headers']['ETag'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacProviderConfig'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  putUacProviderConfig: {
    parameters: {
      query?: never;
      header: {
        'If-Match': string;
      };
      path: {
        providerId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacProviderConfig'];
      };
    };
    responses: {
      /** @description 草案响应 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          ETag: components['headers']['ETag'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacProviderConfig'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description If-Match 不匹配（common.precondition_failed）。 */
      412: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  createUacChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacChallengeCreate'];
      };
    };
    responses: {
      /** @description 草案响应 */
      201: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacChallenge'];
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 太频繁（common.rate_limited）。 */
      429: {
        headers: {
          'Retry-After': components['headers']['RetryAfter'];
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 请求失败，使用既有 common.* 错误码 */
      503: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getUacChallenge: {
    parameters: {
      query?: never;
      header?: {
        /** @description 浏览器同源 UAC 轮询标记；只在已确认 IP+HTTP 且无 Fetch Metadata 的部署作兼容证明，不替代 cookie、Origin 或入口绑定。 */
        'Auriga-UAC-Poll'?: 'same-origin';
      };
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 草案响应 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacChallengeStatus'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 太频繁（common.rate_limited）。 */
      429: {
        headers: {
          'Retry-After': components['headers']['RetryAfter'];
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  cancelUacChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已取消 */
      204: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content?: never;
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  completeUacChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 草案响应 */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UacCompleteResult'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 资源不存在（common.not_found）。 */
      404: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 状态冲突（common.conflict 等）。 */
      409: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 请求失败，使用既有 common.* 错误码 */
      503: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  downloadUacDiagnosticBundle: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UacDiagnosticExport'];
      };
    };
    responses: {
      /** @description 已完成脱敏校验的诊断zip */
      200: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          'X-Auriga-Diagnostic-Partial'?: boolean;
          'Content-Disposition'?: string;
          [name: string]: unknown;
        };
        content: {
          'application/zip': string;
        };
      };
      /** @description 请求无效（common.validation_failed 等）。 */
      400: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有登录或凭据无效（common.unauthenticated）。 */
      401: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 没有权限（common.forbidden 或更具体的码）。 */
      403: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description 太频繁（common.rate_limited）。 */
      429: {
        headers: {
          'Retry-After': components['headers']['RetryAfter'];
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      /** @description UAC或诊断数据源不可达，common.unavailable */
      503: {
        headers: {
          'X-Auriga-Correlation-Id': components['headers']['UacCorrelationId'];
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listCredentials: {
    parameters: {
      query?: {
        type?: 'managed' | 'signing' | 'service' | 'node' | 'keyset';
        status?:
          | 'active'
          | 'revoked'
          | 'expired'
          | 'next'
          | 'retiring'
          | 'instance_deleted';
        expiringSoon?: boolean;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Tenant devices and installation signing metadata; expiry window is seven days */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CredentialList'];
        };
      };
      400: components['responses']['BadRequest'];
      403: components['responses']['Forbidden'];
    };
  };
  revokeCredential: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        instanceId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CredentialRevoke'];
      };
    };
    responses: {
      /** @description Revoked metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CredentialMetadata'];
        };
      };
      400: components['responses']['BadRequest'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      409: components['responses']['Conflict'];
    };
  };
  listAdminDevices: {
    parameters: {
      query?: {
        /** @description Include current managed instances and registered system and client endpoints for network management */
        network?: boolean;
        member?: string;
        online?: 'unknown' | 'online' | 'offline';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Network endpoints with authoritative edge connection state; unknown on monitoring failure */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['AdminDevicesDevice'][];
          };
        };
      };
      403: components['responses']['Forbidden'];
    };
  };
  getAdminDevice: {
    parameters: {
      query?: {
        /** @description Include current managed instances and registered system and client endpoints for network management */
        network?: boolean;
      };
      header?: never;
      path: {
        deviceId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Terminal */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AdminDevicesDevice'];
        };
      };
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
    };
  };
  revokeAdminDevice: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        deviceId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Credentials revoked, connection closure pending confirmation */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** Format: uuid */
            id: string;
            credentialRevoked: boolean;
            /** @constant */
            disconnectStatus: 'pending';
          };
        };
      };
      /** @description Revoked */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
    };
  };
  prepareNetworkRealm: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Stable tenant and realm for the offline installer. */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** Format: uuid */
            tenant: string;
            realm: string;
          };
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
    };
  };
  readDeviceNetworkConfiguration: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前设备及站点公开安装配置。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DeviceNetworkConfiguration'];
        };
      };
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      404: components['responses']['NotFound'];
      429: components['responses']['RateLimited'];
      /** @description 已配置的安装材料暂无法验证。 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  registerNetworkClient: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['register.schema'];
      };
    };
    responses: {
      /** @description 稳定 DSH 身份及本次事务实际创建事实；初始化消费边界见 network/README.md 的 HTTPS 注册初始化事实。 */
      200: {
        headers: {
          /** @description 禁止缓存。 */
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['register-result.schema'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      429: components['responses']['RateLimited'];
    };
  };
  prepareNetworkClientTicket: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ticket-request.schema'];
      };
    };
    responses: {
      /** @description 一次性连接票据；不可重放，不得记录到日志。 */
      200: {
        headers: {
          /** @description 禁止缓存秘密。 */
          'Cache-Control'?: 'no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NetworkClientTicket'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      429: components['responses']['RateLimited'];
      /** @description 未配置可用的服务端 Broker audience。 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listLoginProviders: {
    parameters: {
      query?: {
        purpose?: 'login' | 'link';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已启用的身份源，按显示顺序 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['LoginProvider'][];
          };
        };
      };
    };
  };
  createLoginTransaction: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CreateLoginTransaction'];
      };
    };
    responses: {
      /** @description 已创建 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CreateLoginTransactionResult'];
        };
      };
      400: components['responses']['BadRequest'];
      429: components['responses']['RateLimited'];
    };
  };
  getLoginTransaction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前状态和步骤 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LoginTransaction'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  cancelLoginTransaction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已取消 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  streamLoginTransaction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 事件流 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/event-stream': string;
        };
      };
    };
  };
  advanceLoginTransaction: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        txId: components['parameters']['TxId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['StepInput'];
      };
    };
    responses: {
      /** @description 下一步 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LoginTransaction'];
        };
      };
      400: components['responses']['BadRequest'];
      404: components['responses']['NotFound'];
      /** @description 事务已结束或已过期（iam.login_tx_expired、iam.login_tx_finished） */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
      429: components['responses']['RateLimited'];
    };
  };
  loginCallbackGet: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 回到登录页 */
      302: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  loginCallbackPost: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/x-www-form-urlencoded': {
          [key: string]: string;
        };
      };
    };
    responses: {
      /** @description 跳到同源 GET 回调继续 */
      303: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  getQrChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 登录请求 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['QrChallenge'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  confirmQrChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          matchCode: string;
        };
      };
    };
    responses: {
      /** @description 已确认，发起端的事务继续 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      403: components['responses']['Forbidden'];
      /** @description 比对码不对（iam.qr_match_mismatch，挑战立即作废，发起端需重新扫码）或已过期 */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  rejectQrChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        challengeId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已拒绝 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  logout: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前入口已退出，其cookie已清除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  registerAdminSessionCsrfToken: {
    parameters: {
      query?: never;
      header: {
        /** @description 公开固定非简单头；仅此精确操作允许，不是秘密或其它路由的免检开关。 */
        'X-Auriga-CSRF-Bootstrap': 'admin-session-v1';
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AdminCsrfTokenRegistration'];
      };
    };
    responses: {
      /** @description 已登记或同hash重试；body的token严格等于提交值，不设任何CSRF cookie。 */
      200: {
        headers: {
          'Cache-Control'?: 'no-store';
          'X-Content-Type-Options'?: 'nosniff';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AdminCsrfToken'];
        };
      };
      400: components['responses']['BadRequest'];
      401: components['responses']['Unauthenticated'];
      403: components['responses']['Forbidden'];
      429: components['responses']['RateLimited'];
      /** @description IAM权威会话或原子登记不可用（common.unavailable），不返回token成功。 */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  getMe: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 当前账号 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Me'];
        };
      };
      401: components['responses']['Unauthenticated'];
    };
  };
  listMySessions: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 我的会话 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['SessionView'][];
          };
        };
      };
    };
  };
  revokeMySession: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        sessionId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已吊销 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  revokeMyOtherSessions: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 吊销了几个 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            revoked: number;
          };
        };
      };
    };
  };
  listMyIdentities: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 我绑定的身份 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['IdentityView'][];
          };
        };
      };
    };
  };
  unlinkMyIdentity: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        identityId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已解绑 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      403: components['responses']['Forbidden'];
      409: components['responses']['Conflict'];
    };
  };
  changeMyPassword: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          currentPassword: string;
          newPassword: string;
        };
      };
    };
    responses: {
      /** @description 已修改，其他会话被吊销 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['BadRequest'];
      403: components['responses']['Forbidden'];
    };
  };
  getMyMfa: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 多因素状态 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaStatus'];
        };
      };
    };
  };
  beginTotpEnrollment: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 新的 TOTP 密钥（只返回这一次），确认前不生效 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TotpEnrollment'];
        };
      };
    };
  };
  confirmTotpEnrollment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        enrollmentId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          code: string;
        };
      };
    };
    responses: {
      /** @description 已启用（替换旧的） */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['BadRequest'];
    };
  };
  deleteTotp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      403: components['responses']['Forbidden'];
      409: components['responses']['Conflict'];
    };
  };
  listMyPasskeys: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 我的 Passkey */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Passkey'][];
          };
        };
      };
    };
  };
  beginPasskeyRegistration: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description WebAuthn 注册参数 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            registrationId: components['schemas']['Uuid'];
            /** @description PublicKeyCredentialCreationOptionsJSON */
            publicKey: Record<string, never>;
          };
        };
      };
    };
  };
  completePasskeyRegistration: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        registrationId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name?: string;
          /** @description RegistrationResponseJSON */
          credential: Record<string, never>;
        };
      };
    };
    responses: {
      /** @description 已添加 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Passkey'];
        };
      };
      400: components['responses']['BadRequest'];
    };
  };
  deleteMyPasskey: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        passkeyId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Conflict'];
    };
  };
  renameMyPasskey: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        passkeyId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name: string;
        };
      };
    };
    responses: {
      /** @description 已改名 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Passkey'];
        };
      };
    };
  };
  listMyDevices: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 我的设备（连接模式插件、命令行） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Device'][];
          };
        };
      };
    };
  };
  revokeMyDevice: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        deviceId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已吊销 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  renameMyDevice: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        deviceId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          name: string;
        };
      };
    };
    responses: {
      /** @description 已改名 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Device'];
        };
      };
    };
  };
  getDeviceRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 设备请求 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DeviceRequest'];
        };
      };
      404: components['responses']['NotFound'];
      429: components['responses']['RateLimited'];
    };
  };
  approveDeviceRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': {
          deviceName?: string;
        };
      };
    };
    responses: {
      /** @description 已批准，设备轮询 /oauth2/token 即可拿到令牌 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      403: components['responses']['Forbidden'];
      409: components['responses']['Conflict'];
      429: components['responses']['RateLimited'];
    };
  };
  denyDeviceRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description 8 位、不含元音的大写字母，可带一个连字符，例如 BCDF-GHJK。 */
        userCode: components['parameters']['UserCode'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已拒绝 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  listConnectorTypes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 可用的连接器类型（内置、Java 插件、远程） */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ConnectorType'][];
          };
        };
      };
    };
  };
  registerRemoteConnector: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uri */
          baseUrl: string;
        };
      };
    };
    responses: {
      /** @description 已登记。sharedSecret 只返回这一次，填到远程连接器里 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            connector: components['schemas']['ConnectorType'];
            sharedSecret: string;
          };
        };
      };
      400: components['responses']['BadRequest'];
    };
  };
  rotateRemoteConnectorSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        type: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 新密钥 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            sharedSecret: string;
            /** Format: date-time */
            oldSecretExpiresAt: string;
          };
        };
      };
    };
  };
  unregisterRemoteConnector: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        type: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      /** @description 还有身份源实例在用（iam.connector_in_use） */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listProviders: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 身份源实例 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Provider'][];
          };
        };
      };
    };
  };
  createProvider: {
    parameters: {
      query?: never;
      header?: {
        'Idempotency-Key'?: components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ProviderInput'];
      };
    };
    responses: {
      /** @description 已创建 */
      201: {
        headers: {
          ETag: components['headers']['ETag'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Provider'];
        };
      };
      400: components['responses']['BadRequest'];
    };
  };
  getProvider: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 身份源实例（机密字段不回显） */
      200: {
        headers: {
          ETag: components['headers']['ETag'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Provider'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  deleteProvider: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Conflict'];
    };
  };
  updateProvider: {
    parameters: {
      query?: never;
      header?: {
        /** @description 资源的 ETag；不匹配返回 412。 */
        'If-Match'?: components['parameters']['IfMatch'];
      };
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/merge-patch+json': components['schemas']['ProviderPatch'];
      };
    };
    responses: {
      /** @description 已更新 */
      200: {
        headers: {
          ETag: components['headers']['ETag'];
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['Provider'];
        };
      };
      400: components['responses']['BadRequest'];
      412: components['responses']['PreconditionFailed'];
    };
  };
  testProvider: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 结果 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ValidateConfigResult'];
        };
      };
    };
  };
  searchProviderDirectory: {
    parameters: {
      query: {
        q: string;
        limit?: components['parameters']['Limit'];
      };
      header?: never;
      path: {
        providerId: components['parameters']['ProviderId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 结果 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DirectoryResult'];
        };
      };
      /** @description 连接器不支持 directory（iam.capability_unsupported） */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/problem+json': components['schemas']['Problem'];
        };
      };
    };
  };
  listAccounts: {
    parameters: {
      query?: {
        /** @description 按显示名、邮箱、外部主体搜索。 */
        q?: string;
        providerId?: components['schemas']['Uuid'];
        limit?: components['parameters']['Limit'];
        /** @description 上一页响应里的 nextCursor。 */
        cursor?: components['parameters']['Cursor'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 账号列表 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['Account'][];
            nextCursor?: string;
          };
        };
      };
    };
  };
  getAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 账号详情 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AccountDetail'];
        };
      };
      404: components['responses']['NotFound'];
    };
  };
  resetAccountMfa: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已重置 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  unlinkAccountIdentity: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
        identityId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已解绑 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Conflict'];
    };
  };
  listAccountSessions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 会话 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['SessionView'][];
          };
        };
      };
    };
  };
  revokeAccountSessions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        accountId: components['parameters']['AccountId'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': {
          /** @default false */
          includeDevices?: boolean;
        };
      };
    };
    responses: {
      /** @description 吊销了几个 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            revoked: number;
          };
        };
      };
    };
  };
  getEmergencyAccount: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 应急账号状态 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['EmergencyAccount'];
        };
      };
    };
  };
  rotateEmergencyAccount: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 新的凭据 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            username: string;
            password: string;
            totpSecret: string;
            otpauthUri: string;
          };
        };
      };
    };
  };
  listServiceAccounts: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 服务账号 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            items: components['schemas']['ServiceAccount'][];
          };
        };
      };
    };
  };
  createServiceAccount: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ServiceAccountInput'];
      };
    };
    responses: {
      /** @description 已创建 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ServiceAccount'];
        };
      };
    };
  };
  getServiceAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 服务账号 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ServiceAccount'];
        };
      };
    };
  };
  deleteServiceAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除，所有密钥失效 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  updateServiceAccount: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/merge-patch+json': components['schemas']['ServiceAccountInput'];
      };
    };
    responses: {
      /** @description 已更新 */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ServiceAccount'];
        };
      };
    };
  };
  createServiceAccountSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': {
          /** Format: date-time */
          expiresAt?: string;
        };
      };
    };
    responses: {
      /** @description 新密钥 */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            secretId: components['schemas']['Uuid'];
            clientId: string;
            clientSecret: string;
            /** Format: date-time */
            expiresAt?: string;
          };
        };
      };
    };
  };
  deleteServiceAccountSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        serviceAccountId: components['parameters']['ServiceAccountId'];
        secretId: components['schemas']['Uuid'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description 已删除 */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
  rotateIdentityHeaderKey: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @enum {string} */
          mode: 'scheduled' | 'compromise';
        };
      };
    };
    responses: {
      /** @description 已开始轮换 */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
    };
  };
}
