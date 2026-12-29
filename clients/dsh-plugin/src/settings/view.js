/* global AbortSignal */
/** Native React settings. Status is supplied by the authenticated runtime. */
import {
  createSettingsUI,
  cloudNetworkIssueLabel,
  platformConnectionView,
  platformConnectionLabel as describeConnection,
  readSettingsCategory,
  writeSettingsCategory,
} from './ui.js';

const messages = {
  zh: {
    navLabel: '设置分类',
    navGeneral: '常规',
    navMessaging: '消息与安全',
    navAdvanced: '高级',
    navAccount: '账户',
    navPlatform: '平台连接',
    navProxy: '网络代理',
    navDesktop: '桌面更新',
    navNetwork: '消息网络',
    navConsent: '同意策略',
    navDiagnostics: '诊断信息',
    diagnosticsHint: '用于排查连接与运行状态的只读信息',
    pluginLogDirectory: '插件日志目录',
    desktopLogDirectory: '桌面日志目录',
    lastConnectionFailure: '最近故障',
    noConnectionFailure: '暂无异常',
    recentConnectionEvents: '最近连接事件',
    noConnectionEvents: '暂无连接事件',
    diagnosticTraceId: '关联编号 / Trace ID',
    exportDiagnostics: '导出诊断包',
    exportingDiagnostics: '正在生成诊断包…',
    exportedDiagnostics: '已开始下载，包编号',
    exportDiagnosticsFailed: '诊断包导出失败，请重试。',
    copyDiagnosticSummary: '复制诊断摘要',
    copiedDiagnosticSummary: '已复制脱敏诊断摘要到剪贴板',
    downloadedDiagnosticSummary: '已下载脱敏诊断摘要文件',
    copy: '复制',
    copyAll: '复制全部',
    copied: '已复制',
    copyFailed: '复制失败，请重试',
    currentVersion: '当前版本',
    desktop: '桌面更新',
    desktopProduct: 'Auriga DSH',
    updatePreferences: '更新偏好',
    requiredUpdate:
      '此版本已低于最低可用版本，请完成更新并重启后继续使用平台功能。',
    downloadProgress: '正在下载',
    updateFailed: '更新未完成，旧版和用户数据已保留，可重试。',
    cancelUpdate: '取消下载（保留进度）',
    updatePaused: '下载已暂停，可继续下载',
    updateChannel: '更新渠道',
    updateChannelHint: '切换渠道后将立即检查更新',
    stable: '正式',
    beta: '测试',
    desktopConfirmationRequired:
      '更新地址尚未明确确认。请使用平台地址、IP 模式及地址确认参数重新安装 Desktop。',
    update: '更新',
    restartToUpdate: '立即重启并更新',
    desktopRestarting:
      '正在重启并安装更新。重新连接后会自动刷新版本。若工作台已关闭，请从托盘打开。',
    desktopRejected: '未能发起重启。请在托盘中确认更新状态后再试。',
    desktopConfirming: '重启请求的连接已中断，正在确认更新状态。请勿重复点击。',
    desktopCheckTray:
      '暂时无法确认更新结果。请查看系统托盘，必要时从那里重新打开工作台。',
    retryUpdate: '重试更新',
    preparingUpdate: '正在校验并预备更新…',
    waitingForFiles: '正在等待系统释放文件占用，最多等待 30 秒…',
    checkUpdate: '检查更新',
    checkingUpdate: '正在检查…',
    upToDate: '已是最新版本',
    updateAvailable: '发现新版本',
    awaitingInstall: '已准备就绪，重启后生效',
    autoCheck: '自动检查更新',
    autoCheckHint: '定期检查新版本',
    autoDownload: '后台自动下载并预备更新',
    autoDownloadHint: '发现新版本后自动下载解压，重启即可快速完成更新',
    updateRestart: '新版本已在后台准备好，重启 Auriga DSH 即可快速切换。',
    platform: '平台',
    aurigaCloud: 'Auriga 云平台',
    address: '云平台地址',
    save: '保存',
    test: '测试连接',
    saved: '已保存',
    reachable: '平台可达',
    unconfigured: '未配置平台',
    configure: '填写平台地址',
    login: '登录',
    logout: '退出登录',
    account: '账户',
    accountStatus: '账户状态',
    identityInfo: '身份信息',
    accountActions: '账户操作',
    fullName: '姓名',
    empNo: '工号',
    memberId: '成员 ID',
    department: '部门',
    device: '设备名',
    loginTime: '登录时间',
    connect: '连接',
    signedOut: '未登录',
    local: '本地功能仍可用，云平台相关功能暂不可用',
    localLogin: '本地登录',
    localSignedIn: '已登录',
    localReconnecting: '已登录 · 正在重新确认',
    localSignedOut: '未登录',
    localUnknown: '状态未知',
    cloudConnection: '云平台连接',
    platformConnection: '平台连接',
    platformConnected: '已连接',
    checkingConnection: '正在读取连接状态…',
    platformSignedIn: '未连接',
    teamTitle: 'Team',
    teamPlaceholder: '暂未开放',
    teamPlaceholderHint: 'Team 独立展示，暂作功能占位，不影响云平台连接。',
    platformDisconnected: '未连接',
    reconnect: '重新连接',
    reauthenticate: '重新认证',
    verifyPlatform: '完成平台验证',
    retryConnect: '重试连接',
    loginEntryUnavailable: '登录弹层暂未就绪，请稍后重试。',
    networkTitle: '消息网络',
    controlFile: '公有控制包',
    controlImport: '导入',
    controlPick: '选择 JSON 控制包…',
    controlClear: '清除已选文件',
    controlSaved: '控制已保存；联网后自动提交确认。',
    controlReceipt: '下载确认回执',
    controlMissing: '安装身份未配置，请联系管理员。',
    networkReady: '就绪',
    messagingStarting: '已连接，正在准备收发',
    messagingRecovering: '已连接，正在恢复收发',
    messagingUnavailable: '已连接，收发异常',
    networkPending: '未就绪',
    network: '总部不可达',
    recovering: '总部不可达，联网后自动恢复',
    unauthorized: '未登录',
    loginRequired: '请先登录云平台，或等待自动重连后再测试。',
    unconfiguredNetwork: '未配置消息网络',
    joining: '正在连接',
    model: '模型',
    modelReady: '中转站可用',
    modelMissing: '中转站未就绪',
    refresh: '刷新状态',
    diagnostics: '诊断',
    protocol: '协议版本',
    version: '插件版本',
    source: '界面来源',
    endpoint: 'DSH 系统地址（URL）',
    directoryProfile: '网络名片',
    personalCard: '名片使用当前登录账号和设备的信息，个人资料不可在此修改。',
    defaultChoice: '使用客户端默认值',
    missingChoice: '已不可用，请重新选择',
    listFailed: '暂时无法加载选项',
    directoryId: '展示 ID',
    deviceLabel: '设备名称',
    directoryName: '显示姓名',
    agentCapabilities: '擅长领域（可选）',
    agentCapabilitiesHint:
      '例如 Windows 测试、日志分析。仅向委派方发送，不发布到组织目录。',
    networkDefaults: '新对话默认设置',
    networkDefaultsHint:
      '仅用于首次联系时自动创建的新对话。所选模型不可用时，使用客户端默认模型。',
    networkPreset: '预设',
    networkWorkspace: '工作区',
    networkModel: '模型',
    networkSave: '保存消息网络设置',
    networkSaved: '已保存到此 DSH',
    networkPreferencesLoadFailed: '暂时无法读取设置，请重试。',
    networkPreferencesSaveFailed: '暂时无法保存，请重试。',
    networkPreferencesConflict: '设置在另一处更新了。重新读取后再保存。',
    networkAutomatic: '登录平台后自动入网',
    networkVerified: '平台核验身份',
    networkClientType: '部署类型',
    networkLocal: '本地客户端',
    networkCloud: '云端实例',
    cloudManagedHint:
      '当前为云端托管实例，站点身份绑定与 HTTPS 根 CA 由宿主机 auriga dsh link 维护。云端实例暂不支持桌面端设备登录。',
    cloudNetworkPaused: '多用户模式已暂停消息网络',
    cloudNetworkUnsupported: '云端实例暂未接入消息网络',
    networkReceive: '接收网络消息',
    networkReceiveHint:
      '从仅收消息的旧版升级后需重新开启一次。组织内有权联系你的 Agent 可委派任务和追问。本机将按预设、工作区、模型及现有工具权限自动执行远程任务，并将结果返回给发起方。关闭后停止接收新任务和追问。',
    networkReceiveSync: '正在等待平台确认。',
    received: '已收消息',
    reason: '原因',
    networkRetry: '重试',
    unavailable: '状态服务不可用',
    auth: 'DSH 主人认证已失效',
    forbidden: 'DSH 拒绝访问',
    invalidState: '状态响应格式无效',
    statusHttp: '状态接口返回 HTTP ',
    timeout: '状态读取超时',
    loadNetwork: '无法连接本机状态服务',
    busy: '正在处理…',
    pending: '平台连接未生效',
    invalidSettings: '设置无效',
    invalidOrigin: '请输入纯平台地址',
    httpsRequired: '请使用 HTTPS',
    invalidPlatform: '此地址不是 Auriga DSH 平台',
    http: '平台返回 HTTP ',
    tools: '平台工具',
    notProvided: '未提供',
    expired: '平台登录已过期',
    retry: '重试',
    proxyTitle: '网络代理',
    proxyHint:
      '配置客户端和更新服务的网络出口。系统浏览器和其他应用沿用自己的网络设置。',
    proxySourceBundled: '当前使用安装包内置默认配置',
    proxySourceUser: '当前使用自定义配置',
    proxySourceBuiltin: '当前使用默认直连配置',
    proxyDegraded: '本地代理配置无效，已回退默认配置。',
    proxyMode: '代理模式',
    proxyModeDirect: '直连（不使用系统代理）',
    proxyModeCustom: '自定义代理',
    proxyEnforce: '系统级强制执行',
    proxyEnforceUnavailable:
      '当前版本未提供强制执行所需的系统组件。仍可保存自定义代理和分流规则。',
    proxyEnforceOff: '关闭时，只有支持代理的工具会遵守分流规则。',
    proxyStrictHint:
      '全局代理必填。所有代理地址都须使用 HTTP 或 HTTPS 和 IP 地址。',
    proxyStrictScope:
      '重启后，DSH 和它启动的工具只能通过客户端分流。无法使用代理的工具可能无法联网。',
    proxyStrictOrder:
      '按顺序使用首条匹配的规则，再检查直连例外，其余走全局代理。直连域名由本机解析，代理故障不会自动改为直连。',
    proxyStrictExceptions: '直连例外',
    proxyStrictOn: '系统级强制执行已生效，仅允许规则和例外指定的直连。',
    strictProxyRestart:
      '代理设置已更改，请完全退出并重新打开客户端后再测试。新设置尚未生效。',
    strictProxyUnavailable:
      '系统隔离组件不可用，未保存更改。请检查客户端组件和系统权限。',
    strictProxyAddress:
      '请用 IP 地址填写全局代理和规则中的代理，例如 http://127.0.0.1:7890。',
    proxyGlobal: '全局代理地址',
    proxyGlobalPlaceholder: 'http://127.0.0.1:7890',
    proxyGlobalHint: '留空则仅按域名规则代理',
    proxyNoProxy: '全局直连（NoProxy）',
    proxyNoProxyPlaceholder: '*.corp.local, 192.0.2.0/24',
    proxyBuiltinNoProxy: '已内置强制直连：',
    proxyRules: '按域名分流规则',
    proxyRulesEmpty: '暂无分流规则',
    proxyRulePattern: '域名 / 通配 / CIDR',
    proxyRuleAction: '策略',
    proxyRuleProxy: '走代理',
    proxyRuleDirect: '直连',
    proxyRuleTarget: '代理地址',
    proxyRuleAdd: '新增规则',
    proxyRuleUp: '上移',
    proxyRuleDown: '下移',
    proxyRuleDelete: '删除',
    proxyReset: '恢复默认',
    proxyResetDone: '已恢复默认代理配置',
    proxyUnsaved: '有未保存的修改',
    proxyTestTitle: '网络测试',
    proxyTestHint:
      '使用当前已生效的代理配置检测规则命中与连通性。未保存的修改不会参与测试。',
    proxyTestTarget: '测试目标',
    proxyTestPlaceholder: 'https://example.com 或域名',
    proxyTestRun: '开始测试',
    proxyTestRunning: '测试中…',
    proxyTestReachable: '可达',
    proxyTestUnreachable: '不可达',
    proxyTestMatched: '命中',
    proxyTestVia: '访问方式',
    proxyTestNetworkFailure: '网络连接失败',
    proxyTestTimeout: '连接超时',
    invalidProxyUrl: '代理地址无效（仅支持 http:// 或 https://）',
    invalidPattern: '域名或 CIDR 规则格式无效',
    invalidTarget: '请输入有效的测试域名或 URL',
    proxy_loop: '代理地址不能指向客户端本地分流端口',
    proxy_unreachable: '代理不可达',
    proxy_auth_required: '代理需要身份验证 (407)',
    tls_error: 'TLS 证书校验失败',
  },
  en: {
    navLabel: 'Settings categories',
    navGeneral: 'General',
    navMessaging: 'Messaging & security',
    navAdvanced: 'Advanced',
    navAccount: 'Account',
    navPlatform: 'Platform',
    navProxy: 'Network proxy',
    navDesktop: 'Desktop updates',
    navNetwork: 'Message network',
    navConsent: 'Consent policy',
    navDiagnostics: 'Diagnostics',
    diagnosticsHint:
      'Read-only details for connection and runtime troubleshooting',
    pluginLogDirectory: 'Plugin log directory',
    desktopLogDirectory: 'Desktop log directory',
    lastConnectionFailure: 'Latest failure',
    noConnectionFailure: 'No failures recorded',
    recentConnectionEvents: 'Recent connection events',
    noConnectionEvents: 'No connection events recorded',
    diagnosticTraceId: 'Correlation / Trace ID',
    exportDiagnostics: 'Export diagnostic bundle',
    exportingDiagnostics: 'Preparing diagnostic bundle…',
    exportedDiagnostics: 'Download started. Bundle ID',
    exportDiagnosticsFailed:
      'Could not export the diagnostic bundle. Try again.',
    copyDiagnosticSummary: 'Copy diagnostic summary',
    copiedDiagnosticSummary: 'Sanitized diagnostic summary copied',
    downloadedDiagnosticSummary: 'Sanitized diagnostic summary downloaded',
    copy: 'Copy',
    copyAll: 'Copy all',
    copied: 'Copied',
    copyFailed: 'Copy failed. Please try again.',
    currentVersion: 'Current version',
    desktop: 'Desktop updates',
    desktopProduct: 'Auriga DSH',
    updatePreferences: 'Update preferences',
    requiredUpdate:
      'This version is no longer supported. Update and restart to continue using platform features.',
    downloadProgress: 'Downloading',
    updateFailed:
      'Update incomplete. Your previous version and data are preserved. Retry to continue.',
    cancelUpdate: 'Cancel download (keep progress)',
    updatePaused: 'Download paused; resume when ready',
    updateChannel: 'Update channel',
    updateChannelHint: 'Changing channel checks for updates immediately',
    stable: 'Stable',
    beta: 'Beta',
    desktopConfirmationRequired:
      'The update address needs confirmation. Reinstall Desktop with the platform address, IP mode and address confirmation parameters.',
    update: 'Update',
    restartToUpdate: 'Restart to update',
    desktopRestarting:
      'Restarting to install the update. The version will refresh upon reconnection. If the workspace closes, open it from the tray.',
    desktopRejected:
      'Could not request a restart. Check the update in the system tray before retrying.',
    desktopConfirming:
      'The restart response was interrupted. Checking the update status. Please wait.',
    desktopCheckTray:
      'The update status is still unknown. Check the system tray and reopen the workspace from there if needed.',
    retryUpdate: 'Retry update',
    preparingUpdate: 'Verifying and preparing update…',
    waitingForFiles: 'Waiting for files to be released (up to 30 seconds)…',
    checkUpdate: 'Check for updates',
    checkingUpdate: 'Checking…',
    upToDate: 'You are up to date',
    updateAvailable: 'Update available',
    awaitingInstall: 'Ready to install — restart to apply',
    autoCheck: 'Check for updates automatically',
    autoCheckHint: 'Periodically check for new versions',
    autoDownload: 'Download and prepare updates in background',
    autoDownloadHint:
      'Automatically download and unpack updates so restarting is fast',
    updateRestart:
      'The new version is prepared in the background. Restart or close Auriga DSH to switch quickly.',
    platform: 'Platform',
    aurigaCloud: 'Auriga Cloud',
    address: 'Cloud platform address',
    save: 'Save',
    test: 'Test connection',
    saved: 'Saved',
    reachable: 'Platform reachable',
    unconfigured: 'Platform not configured',
    configure: 'Enter platform address',
    login: 'Sign in',
    logout: 'Sign out',
    account: 'Account',
    accountStatus: 'Account status',
    identityInfo: 'Profile',
    accountActions: 'Account actions',
    fullName: 'Name',
    empNo: 'Employee no.',
    memberId: 'Member ID',
    department: 'Department',
    device: 'Device name',
    loginTime: 'Sign-in time',
    connect: 'Connect',
    signedOut: 'Signed out',
    local:
      'Local features remain available; cloud features are temporarily unavailable',
    localLogin: 'Local sign-in',
    localSignedIn: 'Signed in',
    localReconnecting: 'Signed in · Rechecking',
    localSignedOut: 'Signed out',
    localUnknown: 'Status unknown',
    cloudConnection: 'Cloud connection',
    platformConnection: 'Platform connection',
    platformConnected: 'Connected',
    checkingConnection: 'Checking connection…',
    platformSignedIn: 'Disconnected',
    teamTitle: 'Team',
    teamPlaceholder: 'Not available yet',
    teamPlaceholderHint:
      'Team is shown separately as a placeholder and does not affect the cloud connection.',
    platformDisconnected: 'Disconnected',
    reconnect: 'Reconnect',
    reauthenticate: 'Reauthenticate',
    verifyPlatform: 'Complete verification',
    retryConnect: 'Retry connection',
    loginEntryUnavailable:
      'Sign-in overlay is not ready. Please try again shortly.',
    networkTitle: 'Message network',
    controlFile: 'Public control package',
    controlImport: 'Import',
    controlPick: 'Choose a JSON control package…',
    controlClear: 'Clear selected file',
    controlSaved: 'Control saved. Confirmation will be sent when online.',
    controlReceipt: 'Download confirmation receipt',
    controlMissing:
      'Installation identity is not configured. Contact your administrator.',
    networkReady: 'Ready',
    messagingStarting: 'Connected, starting messaging',
    messagingRecovering: 'Connected, restoring messaging',
    messagingUnavailable: 'Connected, messaging unavailable',
    networkPending: 'Not ready',
    network: 'Platform unreachable',
    recovering: 'Platform unreachable; reconnects automatically',
    unauthorized: 'Signed out',
    loginRequired:
      'Sign in to the platform or wait for reconnection, then test again.',
    unconfiguredNetwork: 'Message network not configured',
    joining: 'Connecting',
    model: 'Models',
    modelReady: 'Relay available',
    modelMissing: 'Relay not ready',
    refresh: 'Refresh status',
    diagnostics: 'Diagnostics',
    protocol: 'Protocol version',
    version: 'Plugin version',
    source: 'UI source',
    endpoint: 'DSH system URL',
    directoryProfile: 'Network profile',
    personalCard:
      'Your profile follows the signed-in account and device. Personal details are read-only.',
    defaultChoice: 'Use client default',
    missingChoice: 'Unavailable — choose again',
    listFailed: 'Options unavailable',
    directoryId: 'Public ID',
    deviceLabel: 'Device name',
    directoryName: 'Display name',
    agentCapabilities: 'Capabilities (optional)',
    agentCapabilitiesHint:
      'For example, Windows testing or log analysis. Shared only with the delegating agent, outside the organization directory.',
    networkDefaults: 'New conversation defaults',
    networkDefaultsHint:
      'Applies only to first-contact conversations. If the selected model is unavailable, the client default is used.',
    networkPreset: 'Preset',
    networkWorkspace: 'Workspace',
    networkModel: 'Model',
    networkSave: 'Save network settings',
    networkSaved: 'Saved on this DSH',
    networkPreferencesLoadFailed: 'Could not read settings. Try again.',
    networkPreferencesSaveFailed: 'Could not save settings. Try again.',
    networkPreferencesConflict:
      'Settings were updated elsewhere. Reload and try again.',
    networkAutomatic: 'Joins automatically after platform sign-in',
    networkVerified: 'Verified platform identity',
    networkClientType: 'Deployment type',
    networkLocal: 'Local client',
    networkCloud: 'Cloud instance',
    cloudManagedHint:
      'This is a cloud-hosted instance. Site binding and HTTPS root CA are managed on the host via auriga dsh link. Desktop device sign-in is not available in cloud instances.',
    cloudNetworkPaused: 'Message network paused in multi-user mode',
    cloudNetworkUnsupported:
      'Message network is not yet enabled for cloud instances',
    networkReceive: 'Receive network messages',
    networkReceiveHint:
      'If upgrading from a messaging-only version, turn this on again to accept remote tasks. Authorized agents in your organization can delegate tasks and follow up. This host runs them automatically using its preset, workspace, model and existing tool permissions, then returns results to the sender. Turn off to stop receiving new tasks and follow-ups.',
    networkReceiveSync: 'Waiting for platform confirmation.',
    received: 'Received messages',
    reason: 'Reason',
    networkRetry: 'Retry',
    unavailable: 'Status service unavailable',
    auth: 'DSH owner authentication expired',
    forbidden: 'DSH denied access',
    invalidState: 'Invalid status response',
    statusHttp: 'Status endpoint returned HTTP ',
    timeout: 'Status read timed out',
    loadNetwork: 'Cannot reach local status service',
    busy: 'Working…',
    pending: 'Platform connection not applied',
    invalidSettings: 'Invalid settings',
    invalidOrigin: 'Enter a platform origin',
    httpsRequired: 'HTTPS required',
    invalidPlatform: 'Not an Auriga DSH platform',
    http: 'Platform returned HTTP ',
    tools: 'Platform tools',
    notProvided: 'Not supplied',
    expired: 'Platform sign-in expired',
    retry: 'Retry',
    proxyTitle: 'Network proxy',
    proxyHint:
      'Configure network access for the client and updates. Your browser and other apps keep their own settings.',
    proxySourceBundled: 'Using installer bundled default',
    proxySourceUser: 'Using custom configuration',
    proxySourceBuiltin: 'Using built-in direct mode',
    proxyDegraded:
      'Saved proxy configuration was invalid; fell back to default.',
    proxyMode: 'Mode',
    proxyModeDirect: 'Direct (ignore system proxy)',
    proxyModeCustom: 'Custom proxy',
    proxyEnforce: 'Enforce at the OS level',
    proxyEnforceUnavailable:
      'This release does not include the system component required for enforcement on this platform. You can still save custom proxy and routing rules.',
    proxyEnforceOff: 'When off, only proxy-aware tools follow these rules.',
    proxyStrictHint:
      'A global proxy is required. Use HTTP or HTTPS and an IP address for each proxy.',
    proxyStrictScope:
      'After restart, DSH and its tools must use the desktop router. Tools without proxy support may lose network access.',
    proxyStrictOrder:
      'The first matching rule wins, then direct exceptions, then the global proxy. Direct domains are resolved locally. Proxy failures never trigger direct access.',
    proxyStrictExceptions: 'Direct exceptions',
    proxyStrictOn:
      'OS enforcement is active. Only explicit rules and exceptions allow direct access.',
    strictProxyRestart:
      'Changes are pending. Quit and reopen the desktop app before testing.',
    strictProxyUnavailable:
      'Network isolation is unavailable. No changes were saved. Check the desktop components and permissions.',
    strictProxyAddress:
      'Use an IP address for the global and per-rule proxies, for example http://127.0.0.1:7890.',
    proxyGlobal: 'Global proxy URL',
    proxyGlobalPlaceholder: 'http://127.0.0.1:7890',
    proxyGlobalHint: 'Leave empty to use domain rules only',
    proxyNoProxy: 'Global NoProxy',
    proxyNoProxyPlaceholder: '*.corp.local, 192.0.2.0/24',
    proxyBuiltinNoProxy: 'Always direct: ',
    proxyRules: 'Per-domain rules',
    proxyRulesEmpty: 'No routing rules yet',
    proxyRulePattern: 'Domain / Wildcard / CIDR',
    proxyRuleAction: 'Action',
    proxyRuleProxy: 'Proxy',
    proxyRuleDirect: 'Direct',
    proxyRuleTarget: 'Proxy URL',
    proxyRuleAdd: 'Add rule',
    proxyRuleUp: 'Up',
    proxyRuleDown: 'Down',
    proxyRuleDelete: 'Remove',
    proxyReset: 'Reset to default',
    proxyResetDone: 'Proxy reset to default',
    proxyUnsaved: 'Unsaved changes',
    proxyTestTitle: 'Network test',
    proxyTestHint:
      'Tests rule matching and connectivity against the currently applied proxy configuration. Unsaved edits are not used.',
    proxyTestTarget: 'Test target',
    proxyTestPlaceholder: 'https://example.com or hostname',
    proxyTestRun: 'Start test',
    proxyTestRunning: 'Testing…',
    proxyTestReachable: 'Reachable',
    proxyTestUnreachable: 'Unreachable',
    proxyTestMatched: 'Matched',
    proxyTestVia: 'Via',
    proxyTestNetworkFailure: 'Network connection failed',
    proxyTestTimeout: 'Connection timed out',
    invalidProxyUrl: 'Invalid proxy URL (http:// or https:// only)',
    invalidPattern: 'Invalid domain or CIDR pattern',
    invalidTarget: 'Enter a valid target URL or hostname',
    proxy_loop: 'Proxy URL cannot point to the local router port',
    proxy_unreachable: 'Proxy unreachable',
    proxy_auth_required: 'Proxy authentication required (407)',
    tls_error: 'TLS verification failed',
  },
};

/** @param {any} React @param {{localURL:(path:string)=>string,fetcher?:typeof fetch,navigate:(url:string)=>void,openLogin?:(mode?:string)=>boolean,subscribeIdentity?:(listener:(signedOutRoute?:string)=>void)=>()=>void,identityChanged?:(signedOutRoute?:string)=>void,beginShellSignOut?:()=>()=>void,useDesktopUpdate?:(enabled:boolean)=>any,requestDesktopRestart?:(current:any)=>Promise<boolean>,useLocalStatus?:(path:string,interval:number,enabled:boolean)=>[any,()=>Promise<any>,(value:any)=>void,string|undefined]}} ports */
export function createSettingsView(
  React,
  {
    localURL,
    fetcher = fetch,
    navigate: _navigate,
    openLogin,
    subscribeIdentity,
    identityChanged,
    beginShellSignOut,
    useDesktopUpdate,
    requestDesktopRestart,
    useLocalStatus,
  },
) {
  const useStatus = useLocalStatus ?? (() => []);
  const useDesktopStatus = useDesktopUpdate ?? (() => null);
  const h = React.createElement;
  const ui = createSettingsUI(React);
  const {
    SettingsLayout,
    SettingsNavigation,
    SettingsPanel,
    SettingsSection,
    SettingRow,
    SettingSwitch,
    SettingSelect,
    SettingInput,
    SettingFilePicker,
    SettingAction,
    SettingIconButton,
    StatusIndicator,
    SettingStatus,
    SettingReadonly,
    AccountCard,
    PlatformCard,
    PlatformAddressField,
    SettingsCard,
    DesktopSummaryCard,
  } = ui;

  const useRef = (/** @type {any} */ initial) =>
    typeof React.useRef === 'function'
      ? React.useRef(initial)
      : React.useState({ current: initial })[0];
  function NetworkPreferencesView(
    /** @type {{t:typeof messages.zh,showReceive:boolean,profile:Record<string,string>}} */ {
      t,
      showReceive,
      profile,
    },
  ) {
    const path = 'auriga/settings/network-preferences';
    const [saved, setSaved] = React.useState(null);
    const [draft, setDraft] = React.useState(null);
    const [message, setMessage] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [appliedRevision, setAppliedRevision] = React.useState(null);
    const receiveRevision = saved?.receiveRevision;
    React.useEffect(() => {
      if (!showReceive || !receiveRevision) return;
      let live = true;
      /** @type {ReturnType<typeof setTimeout>|undefined} */
      let timer;
      async function check() {
        const state = await call('auriga/shell/messaging/snapshot').catch(
          () => null,
        );
        if (!live) return;
        if (state?.receivePreferenceRevision === receiveRevision) {
          setAppliedRevision(receiveRevision);
          return;
        }
        timer = setTimeout(() => void check(), 1200);
      }
      void check();
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }, [showReceive, receiveRevision]);
    const [retry, reload] = React.useReducer(
      (/** @type {number} */ n) => n + 1,
      0,
    );
    React.useEffect(() => {
      let live = true;
      setSaved(null);
      setDraft(null);
      setMessage('');
      void call(path)
        .then((value) => {
          if (!live) return;
          setSaved(value);
          setDraft(value.preferences);
        })
        .catch(() => {
          if (live) setMessage(t.networkPreferencesLoadFailed);
        });
      return () => {
        live = false;
      };
    }, [retry, t]);
    const field = (
      /** @type {string} */ key,
      /** @type {string} */ label,
      /** @type {number} */ maxLength,
      placeholder = '',
    ) =>
      h(SettingRow, {
        key,
        label,
        control: h(SettingInput, {
          'aria-label': label,
          value: draft[key],
          maxLength,
          placeholder,
          disabled: busy,
          onChange: (/** @type {any} */ event) => {
            const value = event.target.value;
            setDraft((/** @type {Record<string,string>} */ current) => ({
              ...current,
              [key]: value,
            }));
            setMessage('');
          },
        }),
      });
    const card = (/** @type {string} */ key, /** @type {string} */ label) =>
      h(SettingReadonly, {
        key,
        label,
        value: profile[key] || t.notProvided,
      });
    const choice = (/** @type {string} */ key, /** @type {string} */ label) => {
      const options = saved.options?.[key];
      const value = draft[key] || '';
      const missing =
        value &&
        !options?.some((/** @type {any} */ item) => item.value === value);
      return h(SettingRow, {
        key,
        label,
        control: h(
          'select',
          {
            className: 'auriga-setting-select-trigger auriga-network-choice',
            'aria-label': label,
            value,
            disabled: busy || (!options && !value),
            onChange: (/** @type {any} */ event) => {
              setDraft({ ...draft, [key]: event.target.value });
              setMessage('');
            },
          },
          h(
            'option',
            { value: '' },
            !options && !value ? t.listFailed : t.defaultChoice,
          ),
          missing &&
            h(
              'option',
              { value, disabled: true },
              options ? t.missingChoice : t.listFailed,
            ),
          ...(options || []).map((/** @type {any} */ item) =>
            h('option', { key: item.value, value: item.value }, item.label),
          ),
        ),
      });
    };
    const save = async (
      /** @type {boolean|undefined} */ receiveMessages = undefined,
    ) => {
      setBusy(true);
      setMessage('');
      try {
        const preferences =
          receiveMessages === undefined
            ? draft
            : { ...saved.preferences, receiveMessages };
        const value = await call(path, {
          revision: saved.revision,
          preferences,
          ...(receiveMessages === true
            ? { receiveConsent: saved.receiveConsent }
            : {}),
        });
        setSaved({ ...saved, ...value });
        setDraft(
          receiveMessages === undefined || draft === saved.preferences
            ? value.preferences
            : { ...draft, receiveMessages },
        );
        setMessage(t.networkSaved);
      } catch (error) {
        setMessage(
          /** @type {Error} */ (error).message === 'statusHttp:409'
            ? t.networkPreferencesConflict
            : t.networkPreferencesSaveFailed,
        );
      } finally {
        setBusy(false);
      }
    };
    if (!draft)
      return message
        ? h(SettingsCard, {
            title: t.directoryProfile,
            notice: h(SettingStatus, { tone: 'error' }, message),
            actions: h(SettingAction, { onClick: reload }, t.networkRetry),
          })
        : null;
    return h(
      React.Fragment,
      null,
      showReceive &&
        h(SettingsCard, {
          title: t.networkReceive,
          description: t.networkReceiveHint,
          notice:
            receiveRevision && appliedRevision !== receiveRevision
              ? h(SettingStatus, null, t.networkReceiveSync)
              : null,
          actions: h(SettingSwitch, {
            'aria-label': t.networkReceive,
            checked: saved.preferences.receiveMessages === true,
            disabled:
              busy ||
              (!saved.preferences.receiveMessages && !saved.receiveConsent),
            onChange: (/** @type {boolean} */ enabled) => void save(enabled),
          }),
        }),
      h(
        SettingsCard,
        {
          icon: 'User',
          title: t.directoryProfile,
          description: t.personalCard,
        },
        card('displayName', t.directoryName),
        card('publicId', t.directoryId),
        card('department', t.department),
        card('clientLabel', t.deviceLabel),
        showReceive &&
          saved.receiveConsent &&
          typeof draft.capabilities === 'string' &&
          h(
            React.Fragment,
            null,
            field('capabilities', t.agentCapabilities, 160),
            h(
              'div',
              { className: 'auriga-setting-row-desc' },
              t.agentCapabilitiesHint,
            ),
          ),
      ),
      h(
        SettingsCard,
        {
          icon: 'Settings',
          title: t.networkDefaults,
          description: t.networkDefaultsHint,
          notice:
            message &&
            h(
              SettingStatus,
              { tone: message === t.networkSaved ? 'default' : 'error' },
              message,
            ),
          actions: h(
            React.Fragment,
            null,
            ((showReceive && !saved.receiveConsent) ||
              message === t.networkPreferencesConflict ||
              message === t.networkPreferencesSaveFailed ||
              !saved.options?.preset ||
              !saved.options.workspace ||
              !saved.options.model) &&
              h(
                SettingAction,
                { disabled: busy, onClick: reload },
                t.networkRetry,
              ),
            h(
              SettingAction,
              {
                primary: true,
                disabled: busy || draft === saved.preferences,
                onClick: () => void save(),
              },
              t.networkSave,
            ),
          ),
        },
        choice('preset', t.networkPreset),
        choice('workspace', t.networkWorkspace),
        choice('model', t.networkModel),
      ),
    );
  }

  async function call(
    /** @type {string} */ path,
    /** @type {any} */ body = undefined,
    /** @type {{ timeoutMs?: number | null, csrf?: string, rawResponse?: boolean }} */ options = {},
  ) {
    const response = await fetcher(localURL(path), {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal:
        options.timeoutMs === null
          ? undefined
          : AbortSignal.timeout(options.timeoutMs ?? 15000),
      headers:
        body === undefined
          ? {}
          : {
              'content-type': 'application/json',
              ...(options.csrf ? { 'x-auriga-csrf': options.csrf } : {}),
              ...(path.startsWith('auriga/resources/catalog/')
                ? { 'x-auriga-catalog': '1' }
                : { 'X-Auriga-Settings': '1' }),
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      let reason = '';
      if (response.status === 400) {
        try {
          const errBody = await response.json();
          if (typeof errBody?.reason === 'string') reason = errBody.reason;
        } catch {
          /* ignore non-JSON error body */
        }
      }
      throw new Error(
        response.status === 401
          ? 'auth'
          : response.status === 403
            ? 'forbidden'
            : reason || 'statusHttp:' + response.status,
      );
    }
    if (options.rawResponse) return response;
    try {
      const value = await response.json();
      if (
        body !== undefined &&
        (path.startsWith('auriga/uac/') || path === 'auriga/shell/command')
      )
        identityChanged?.(
          path === 'auriga/uac/logout'
            ? 'auriga/uac/status'
            : path === 'auriga/shell/command' && body.action === 'logout'
              ? 'auriga/shell/status'
              : undefined,
        );
      return value;
    } catch (error) {
      // A body can be interrupted after a successful status line. Preserve
      // transport failures while still reporting malformed JSON as invalid.
      if (path === 'auriga/settings/state' && interruptedRead(error))
        throw error;
      throw new Error('invalidState');
    }
  }
  function interruptedRead(/** @type {any} */ error) {
    return (
      error instanceof TypeError ||
      error?.name === 'TimeoutError' ||
      error?.name === 'AbortError'
    );
  }
  function NetworkProxyView(
    /** @type {{t:typeof messages.zh,proxy:any,busy:boolean,onSave:(payload:any)=>Promise<boolean>,onReset:()=>Promise<boolean>,onTest:(url:string)=>Promise<any>}} */ {
      t,
      proxy,
      busy,
      onSave,
      onReset,
      onTest,
    },
  ) {
    const [mode, setMode] = React.useState(
      proxy.mode === 'strict' ? 'proxy' : (proxy.mode ?? 'direct'),
    );
    const [enforced, setEnforced] = React.useState(proxy.mode === 'strict');
    const strict = mode === 'proxy' && enforced;
    const [globalProxy, setGlobalProxy] = React.useState(
      proxy.globalProxy ?? '',
    );
    const [noProxyText, setNoProxyText] = React.useState(
      (proxy.noProxy ?? []).join(', '),
    );
    const [rules, setRules] = React.useState(
      (proxy.rules ?? []).map((/** @type {any} */ r) => ({ ...r })),
    );
    const [dirty, setDirty] = React.useState(false);
    const [testUrl, setTestUrl] = React.useState('');
    const [testResult, setTestResult] = React.useState(null);
    const [testing, setTesting] = React.useState(false);
    const proxyFingerprint = JSON.stringify({
      mode: proxy.mode ?? 'direct',
      globalProxy: proxy.globalProxy ?? '',
      noProxy: proxy.noProxy ?? [],
      rules: proxy.rules ?? [],
      source: proxy.source ?? '',
    });
    const lastSyncedRef = useRef(proxyFingerprint);
    React.useEffect(() => {
      if (dirty || proxyFingerprint === lastSyncedRef.current) return;
      lastSyncedRef.current = proxyFingerprint;
      setMode(proxy.mode === 'strict' ? 'proxy' : (proxy.mode ?? 'direct'));
      setEnforced(proxy.mode === 'strict');
      setGlobalProxy(proxy.globalProxy ?? '');
      setNoProxyText((proxy.noProxy ?? []).join(', '));
      setRules((proxy.rules ?? []).map((/** @type {any} */ r) => ({ ...r })));
    }, [proxyFingerprint, dirty, proxy]);

    const updateRule = (
      /** @type {number} */ idx,
      /** @type {Record<string, any>} */ patch,
    ) => {
      setDirty(true);
      setRules((/** @type {any[]} */ prev) =>
        prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
      );
    };
    const moveRule = (
      /** @type {number} */ idx,
      /** @type {number} */ delta,
    ) => {
      setDirty(true);
      setRules((/** @type {any[]} */ prev) => {
        const next = [...prev];
        const target = idx + delta;
        if (target < 0 || target >= next.length) return prev;
        [next[idx], next[target]] = [next[target], next[idx]];
        return next;
      });
    };
    const removeRule = (/** @type {number} */ idx) => {
      setDirty(true);
      setRules((/** @type {any[]} */ prev) => prev.filter((_, i) => i !== idx));
    };
    const addRule = () => {
      setDirty(true);
      setRules((/** @type {any[]} */ prev) => [
        ...prev,
        {
          id: 'rule-' + Date.now() + '-' + (prev.length + 1),
          enabled: true,
          pattern: '',
          action: 'proxy',
          proxy: '',
        },
      ]);
    };

    const buildPayload = () => ({
      schemaVersion: 1,
      mode: strict ? 'strict' : mode,
      globalProxy: globalProxy.trim(),
      noProxy: noProxyText
        .split(/[\n,]/)
        .map((/** @type {string} */ s) => s.trim())
        .filter(Boolean),
      rules: rules.map((/** @type {any} */ r, /** @type {number} */ idx) => ({
        id: r.id || `rule-${idx + 1}`,
        enabled: r.enabled !== false,
        pattern: String(r.pattern ?? '').trim(),
        action: r.action === 'direct' ? 'direct' : 'proxy',
        proxy: r.action === 'direct' ? '' : String(r.proxy ?? '').trim(),
      })),
    });

    const sourceLabel =
      proxy.source === 'user'
        ? t.proxySourceUser
        : proxy.source === 'bundled'
          ? t.proxySourceBundled
          : t.proxySourceBuiltin;
    const canReset = proxy.source === 'user' || proxy.hasBundledDefault;
    const PlusIcon = ui.icons.Plus;

    const testStatus = testing
      ? { tone: 'processing', label: t.proxyTestRunning }
      : testResult
        ? testResult.reachable
          ? {
              tone: 'success',
              label: `${t.proxyTestReachable}${
                testResult.latencyMs != null
                  ? ` (${testResult.latencyMs}ms)`
                  : ''
              }`,
            }
          : {
              tone: 'error',
              label: (() => {
                const reasonLabel =
                  testResult.reason === 'network'
                    ? t.proxyTestNetworkFailure
                    : testResult.reason === 'timeout'
                      ? t.proxyTestTimeout
                      : testResult.reason
                        ? (t[
                            /** @type {keyof typeof t} */ (testResult.reason)
                          ] ?? testResult.reason)
                        : '';
                const base = reasonLabel
                  ? `${t.proxyTestUnreachable}: ${reasonLabel}`
                  : t.proxyTestUnreachable;
                return testResult.errorCode
                  ? `${base} (${testResult.errorCode})`
                  : base;
              })(),
            }
        : null;

    const testDetail = testResult
      ? [
          testResult.matchedBy
            ? `${t.proxyTestMatched}: ${testResult.matchedBy}`
            : null,
          `${t.proxyTestVia}: ${
            testResult.action === 'proxy'
              ? testResult.proxy || t.proxyRuleProxy
              : t.proxyRuleDirect
          }`,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';

    return h(
      React.Fragment,
      null,
      h(
        SettingsCard,
        {
          icon: 'Globe',
          title: t.proxyTitle,
          description: t.proxyHint,
          notice: proxy.restartRequired
            ? h(SettingStatus, { tone: 'warn' }, t.strictProxyRestart)
            : proxy.strictActive
              ? h(SettingStatus, { tone: 'default' }, t.proxyStrictOn)
              : proxy.degraded
                ? h(SettingStatus, { tone: 'warn' }, t.proxyDegraded)
                : null,
          footer: dirty
            ? h('span', { role: 'status' }, t.proxyUnsaved)
            : h('span', null, sourceLabel),
          actions: [
            canReset
              ? h(
                  SettingAction,
                  {
                    key: 'reset',
                    disabled: busy,
                    onClick: async () => {
                      const reset = await onReset();
                      if (reset) {
                        lastSyncedRef.current = '';
                        setDirty(false);
                      }
                    },
                  },
                  t.proxyReset,
                )
              : null,
            h(
              SettingAction,
              {
                key: 'save',
                primary: true,
                disabled: busy || !dirty || (strict && !globalProxy.trim()),
                onClick: async () => {
                  const saved = await onSave(buildPayload());
                  if (saved) {
                    lastSyncedRef.current = '';
                    setDirty(false);
                  }
                },
              },
              t.save,
            ),
          ],
        },
        h(SettingRow, {
          label: t.proxyMode,
          control: h(SettingSelect, {
            'aria-label': t.proxyMode,
            value: mode,
            disabled: busy,
            options: [
              { value: 'direct', label: t.proxyModeDirect },
              { value: 'proxy', label: t.proxyModeCustom },
            ],
            onChange: (/** @type {string} */ next) => {
              setDirty(true);
              setTestResult(null);
              setMode(next);
            },
          }),
        }),
        mode === 'proxy' &&
          h(
            React.Fragment,
            null,
            h(SettingRow, {
              label: t.proxyEnforce,
              description:
                proxy.strictPlatformSupported === false
                  ? t.proxyEnforceUnavailable
                  : strict
                    ? t.proxyStrictScope
                    : t.proxyEnforceOff,
              control: h(SettingSwitch, {
                'aria-label': t.proxyEnforce,
                checked: strict,
                disabled:
                  busy || (!strict && proxy.strictPlatformSupported === false),
                onChange: (/** @type {boolean} */ enabled) => {
                  setDirty(true);
                  setTestResult(null);
                  setEnforced(enabled);
                },
              }),
            }),
            h(
              'div',
              { className: 'auriga-settings-card-group' },
              h(
                'div',
                { className: 'auriga-settings-card-group-label' },
                t.proxyGlobal,
              ),
              h(SettingInput, {
                'aria-label': t.proxyGlobal,
                value: globalProxy,
                placeholder: t.proxyGlobalPlaceholder,
                disabled: busy,
                onChange: (/** @type {any} */ e) => {
                  setDirty(true);
                  setGlobalProxy(e.target.value);
                },
              }),
              h(
                'div',
                { className: 'auriga-settings-card-group-hint' },
                strict ? t.proxyStrictHint : t.proxyGlobalHint,
              ),
            ),
            h(
              'div',
              { className: 'auriga-settings-card-group' },
              h(
                'div',
                { className: 'auriga-settings-card-group-label' },
                strict ? t.proxyStrictExceptions : t.proxyNoProxy,
              ),
              h(SettingInput, {
                multiline: true,
                rows: 2,
                'aria-label': strict ? t.proxyStrictExceptions : t.proxyNoProxy,
                value: noProxyText,
                placeholder: t.proxyNoProxyPlaceholder,
                disabled: busy,
                onChange: (/** @type {any} */ e) => {
                  setDirty(true);
                  setNoProxyText(e.target.value);
                },
              }),
              h(
                'div',
                { className: 'auriga-settings-card-group-hint' },
                strict
                  ? t.proxyStrictOrder
                  : t.proxyBuiltinNoProxy +
                      (
                        proxy.builtinNoProxy ?? [
                          'localhost',
                          '127.0.0.1',
                          '::1',
                        ]
                      ).join(', '),
              ),
            ),
            h(
              'div',
              { className: 'auriga-settings-card-group-head' },
              h(
                'div',
                { className: 'auriga-settings-card-group-label' },
                t.proxyRules,
              ),
              h(
                SettingAction,
                {
                  compact: true,
                  quiet: true,
                  disabled: busy,
                  onClick: addRule,
                },
                PlusIcon
                  ? h(PlusIcon, {
                      size: 14,
                      style: { marginInlineEnd: 4 },
                    })
                  : null,
                t.proxyRuleAdd,
              ),
            ),
            rules.length === 0
              ? h(
                  'p',
                  { className: 'auriga-settings-card-empty' },
                  t.proxyRulesEmpty,
                )
              : h(
                  'div',
                  { className: 'auriga-proxy-rules' },
                  ...rules.map(
                    (/** @type {any} */ rule, /** @type {number} */ idx) =>
                      h(
                        'div',
                        {
                          key: rule.id ?? idx,
                          className: 'auriga-proxy-rule',
                        },
                        h(SettingSwitch, {
                          'aria-label': t.proxyRulePattern,
                          checked: rule.enabled !== false,
                          disabled: busy,
                          onChange: (/** @type {boolean} */ enabled) =>
                            updateRule(idx, { enabled }),
                        }),
                        h(SettingInput, {
                          'aria-label': t.proxyRulePattern,
                          placeholder: t.proxyRulePattern,
                          value: rule.pattern ?? '',
                          disabled: busy,
                          onChange: (/** @type {any} */ e) =>
                            updateRule(idx, { pattern: e.target.value }),
                        }),
                        h(SettingSelect, {
                          'aria-label': t.proxyRuleAction,
                          value: rule.action === 'direct' ? 'direct' : 'proxy',
                          disabled: busy,
                          options: [
                            { value: 'proxy', label: t.proxyRuleProxy },
                            { value: 'direct', label: t.proxyRuleDirect },
                          ],
                          onChange: (/** @type {string} */ action) =>
                            updateRule(idx, { action }),
                        }),
                        h(SettingInput, {
                          'aria-label': t.proxyRuleTarget,
                          placeholder: t.proxyRuleTarget,
                          value:
                            rule.action === 'direct' ? '' : (rule.proxy ?? ''),
                          disabled: busy || rule.action === 'direct',
                          onChange: (/** @type {any} */ e) =>
                            updateRule(idx, { proxy: e.target.value }),
                        }),
                        h(
                          SettingAction,
                          {
                            compact: true,
                            quiet: true,
                            disabled: busy || idx === 0,
                            onClick: () => moveRule(idx, -1),
                          },
                          t.proxyRuleUp,
                        ),
                        h(
                          SettingAction,
                          {
                            compact: true,
                            quiet: true,
                            disabled: busy || idx === rules.length - 1,
                            onClick: () => moveRule(idx, 1),
                          },
                          t.proxyRuleDown,
                        ),
                        h(
                          SettingAction,
                          {
                            compact: true,
                            quiet: true,
                            disabled: busy,
                            onClick: () => removeRule(idx),
                          },
                          t.proxyRuleDelete,
                        ),
                      ),
                  ),
                ),
          ),
      ),
      h(
        SettingsCard,
        {
          icon: 'Activity',
          title: t.proxyTestTitle,
          description: t.proxyTestHint,
        },
        h(
          'div',
          { className: 'auriga-proxy-test-row' },
          h(SettingInput, {
            'aria-label': t.proxyTestTarget,
            placeholder: t.proxyTestPlaceholder,
            value: testUrl,
            disabled: busy || testing,
            onChange: (/** @type {any} */ e) => setTestUrl(e.target.value),
          }),
          h(
            SettingAction,
            {
              primary: true,
              disabled:
                busy || testing || proxy.restartRequired || !testUrl.trim(),
              onClick: async () => {
                setTesting(true);
                setTestResult(null);
                try {
                  const res = await onTest(testUrl.trim());
                  if (res) setTestResult(res);
                } finally {
                  setTesting(false);
                }
              },
            },
            t.proxyTestRun,
          ),
        ),
        (testing || testResult) &&
          h(
            'div',
            { className: 'auriga-proxy-test-result' },
            testStatus
              ? h(StatusIndicator, {
                  tone: testStatus.tone,
                  label: testStatus.label,
                })
              : null,
            testDetail
              ? h(
                  'p',
                  { className: 'auriga-proxy-test-result-detail' },
                  testDetail,
                )
              : null,
          ),
      ),
    );
  }

  function DesktopUpdateView(
    /** @type {{t:typeof messages.zh,desktop:any,busy:boolean,onCheck:()=>Promise<void>,onUpdate:()=>Promise<void>,onRestart?:()=>Promise<void>,onCancel:()=>Promise<void>,onToggleEnabled:(enabled:boolean)=>Promise<void>,onToggleAutoDownload:(autoDownload:boolean)=>Promise<void>,onChangeChannel:(channel:string)=>Promise<void>}} */ {
      t,
      desktop,
      busy,
      onCheck,
      onUpdate,
      onRestart,
      onCancel,
      onToggleEnabled,
      onToggleAutoDownload,
      onChangeChannel,
    },
  ) {
    const [checkedFresh, setCheckedFresh] = React.useState(false);
    const [checkingLocal, setCheckingLocal] = React.useState(false);
    const availableVersion =
      typeof desktop.available?.version === 'string'
        ? desktop.available.version
        : typeof desktop.available === 'string'
          ? desktop.available
          : '';
    const restartStatus = desktop.restartStatus;
    const downloading = !!desktop.downloading;
    const restartRequired = !!desktop.restartRequired;
    const preparing =
      !downloading &&
      !restartRequired &&
      (!!desktop.transferActive || (!!desktop.busy && !!availableVersion));
    const checking =
      checkingLocal ||
      (!!desktop.busy &&
        !downloading &&
        !preparing &&
        !restartRequired &&
        !availableVersion);
    const hasUpdate =
      !!availableVersion &&
      !restartRequired &&
      !desktop.busy &&
      !downloading &&
      !preparing;
    const upToDate =
      checkedFresh &&
      !availableVersion &&
      !restartRequired &&
      !desktop.error &&
      !downloading &&
      !checking &&
      desktop.phase !== 'cancelled';

    React.useEffect(() => {
      if (availableVersion || desktop.error || restartRequired)
        setCheckedFresh(false);
    }, [availableVersion, desktop.error, restartRequired]);

    const runCheck = async () => {
      setCheckingLocal(true);
      try {
        await onCheck();
        setCheckedFresh(true);
      } finally {
        setCheckingLocal(false);
      }
    };

    /** @type {any} */
    let primaryAction = null;
    if (!desktop.confirmationRequired && !restartStatus) {
      if (restartRequired) {
        primaryAction =
          desktop.canRestart && onRestart
            ? h(
                SettingAction,
                {
                  primary: true,
                  disabled: busy,
                  onClick: () => onRestart(),
                },
                t.restartToUpdate,
              )
            : null;
      } else if (downloading || preparing) {
        primaryAction = null;
      } else if (desktop.error) {
        primaryAction = h(
          SettingAction,
          {
            primary: true,
            disabled: busy,
            onClick: () => (availableVersion ? onUpdate() : runCheck()),
          },
          t.retryUpdate,
        );
      } else if (hasUpdate) {
        primaryAction = h(
          SettingAction,
          {
            primary: true,
            disabled: busy,
            onClick: () => onUpdate(),
          },
          t.update,
        );
      } else if (checking) {
        primaryAction = h(
          SettingAction,
          { primary: true, disabled: true },
          t.checkingUpdate,
        );
      } else {
        primaryAction = h(
          SettingAction,
          {
            primary: true,
            disabled: busy,
            onClick: () => runCheck(),
          },
          t.checkUpdate,
        );
      }
    }

    const currentVersion = desktop.currentVersion;
    const targetVersion =
      (restartRequired && desktop.pendingVersion) || availableVersion || '';
    const versionLabel =
      typeof currentVersion === 'string' && currentVersion
        ? targetVersion && targetVersion !== currentVersion
          ? `${t.currentVersion} v${currentVersion} → v${targetVersion}`
          : `${t.currentVersion} v${currentVersion}`
        : `${t.currentVersion} · ${t.notProvided}`;
    const downloadPercent =
      downloading && desktop.totalBytes > 0
        ? Math.min(
            100,
            Math.max(
              0,
              Math.floor((100 * desktop.downloadedBytes) / desktop.totalBytes),
            ),
          )
        : null;

    return h(
      React.Fragment,
      null,
      h(
        DesktopSummaryCard,
        {
          title: t.desktopProduct,
          version: versionLabel,
          action: primaryAction,
          'aria-label': t.desktop,
        },
        desktop.confirmationRequired &&
          h(SettingStatus, { tone: 'error' }, t.desktopConfirmationRequired),
        restartStatus &&
          h(
            SettingStatus,
            { tone: restartStatus === 'delayed' ? 'warn' : undefined },
            restartStatus === 'accepted'
              ? t.desktopRestarting
              : restartStatus === 'uncertain'
                ? t.desktopConfirming
                : t.desktopCheckTray,
          ),
        !restartStatus &&
          desktop.required &&
          h(SettingStatus, { tone: 'error' }, t.requiredUpdate),
        !restartStatus &&
          checking &&
          h(StatusIndicator, {
            tone: 'processing',
            label: t.checkingUpdate,
          }),
        !restartStatus &&
          upToDate &&
          h(StatusIndicator, {
            tone: 'success',
            label: t.upToDate,
          }),
        !restartStatus &&
          hasUpdate &&
          h(StatusIndicator, {
            tone: 'warn',
            label: availableVersion
              ? `${t.updateAvailable} v${availableVersion}`
              : t.updateAvailable,
          }),
        !restartStatus &&
          downloading &&
          h(
            'div',
            { className: 'auriga-setting-progress', role: 'status' },
            h(
              'div',
              { className: 'auriga-desktop-progress-meta' },
              h(StatusIndicator, {
                tone: 'processing',
                label:
                  t.downloadProgress +
                  (downloadPercent !== null ? ` ${downloadPercent}% · ` : ' ') +
                  (desktop.downloadedBytes / 1048576).toFixed(1) +
                  ' / ' +
                  (desktop.totalBytes / 1048576).toFixed(1) +
                  ' MiB',
              }),
              h(
                SettingAction,
                {
                  compact: true,
                  disabled: busy,
                  onClick: () => onCancel(),
                },
                t.cancelUpdate,
              ),
            ),
            h('progress', {
              max: desktop.totalBytes,
              value: desktop.downloadedBytes,
            }),
          ),
        !restartStatus &&
          preparing &&
          h(
            'div',
            { className: 'auriga-setting-progress', role: 'status' },
            h(StatusIndicator, {
              tone: 'processing',
              label:
                desktop.stage === 'wait-files'
                  ? t.waitingForFiles
                  : t.preparingUpdate,
            }),
            h('progress', null),
          ),
        !restartStatus &&
          desktop.phase === 'cancelled' &&
          h(StatusIndicator, { tone: 'idle', label: t.updatePaused }),
        !restartStatus &&
          desktop.error &&
          h(SettingStatus, { tone: 'error' }, t.updateFailed),
        !restartStatus &&
          restartRequired &&
          h(StatusIndicator, {
            tone: 'success',
            label: desktop.pendingVersion
              ? `v${desktop.pendingVersion} · ${t.awaitingInstall}`
              : t.awaitingInstall,
          }),
        // Only after desktop-pending exists; available/downloading must not claim ready.
        !restartStatus &&
          restartRequired &&
          h(SettingStatus, null, t.updateRestart),
      ),
      h(
        SettingsCard,
        {
          icon: 'Settings2',
          title: t.updatePreferences,
        },
        h(SettingRow, {
          label: t.autoCheck,
          description: t.autoCheckHint,
          control: h(SettingSwitch, {
            'aria-label': t.autoCheck,
            checked: !!desktop.enabled,
            disabled: busy || desktop.confirmationRequired || desktop.required,
            onChange: (/** @type {boolean} */ enabled) =>
              onToggleEnabled(enabled),
          }),
        }),
        h(SettingRow, {
          label: t.autoDownload,
          description: t.autoDownloadHint,
          control: h(SettingSwitch, {
            'aria-label': t.autoDownload,
            checked: desktop.autoDownload !== false,
            disabled: busy || desktop.confirmationRequired,
            onChange: (/** @type {boolean} */ autoDownload) =>
              onToggleAutoDownload(autoDownload),
          }),
        }),
        h(SettingRow, {
          label: t.updateChannel,
          description: t.updateChannelHint,
          control: h(SettingSelect, {
            'aria-label': t.updateChannel,
            value: desktop.channel ?? 'stable',
            disabled:
              busy || downloading || desktop.required || restartRequired,
            options: [
              { value: 'stable', label: t.stable },
              { value: 'beta', label: t.beta },
            ],
            onChange: (/** @type {string} */ channel) =>
              onChangeChannel(channel),
          }),
        }),
      ),
    );
  }

  return function SettingsView(
    /** @type {{locale:string,boot?:any,hosted?:boolean,consent?:any,gotoOverview?:()=>void}} */ {
      locale,
      boot,
      hosted = false,
      consent,
      gotoOverview: _gotoOverview,
    },
  ) {
    const t = messages[locale?.startsWith('zh') ? 'zh' : 'en'];
    const [state, setState] = React.useState(null),
      [fallbackAccount, setAccount] = React.useState(null);
    const [fallbackUac, setLocalUac] = React.useState(null);
    const [address, setAddress] = React.useState(''),
      [notice, setNotice] = React.useState(''),
      [fallbackStatusError, setStatusError] = React.useState('');
    const [settingsReadError, setSettingsReadError] = React.useState('');
    const desktopUpdate = useDesktopStatus(!!state?.desktop);
    const [localRestart, setLocalRestart] = React.useState(null);
    const [settingsDenied, setSettingsDenied] = React.useState('');
    const desktopDenied = desktopUpdate?.accessDenied || settingsDenied;
    const deniedRef = useRef('');
    deniedRef.current = desktopDenied;
    const restartPosting = useRef(false);
    const restartStatus =
      desktopUpdate?.restartStatus || localRestart?.restartStatus;
    const restartRef = useRef(null);
    restartRef.current = desktopUpdate?.restartStatus
      ? desktopUpdate
      : localRestart;
    const waitingForDesktop = !!(restartStatus || desktopUpdate?.accessDenied);
    const previousWait = useRef(false);
    const [controlText, setControlText] = React.useState('');
    const [controlFile, setControlFile] = React.useState(
      /** @type {File|null} */ (null),
    );
    const [controlReceipt, setControlReceipt] = React.useState(null);
    const [busy, setBusy] = React.useState(false);
    const [exporting, setExporting] = React.useState(false);
    const [exportResult, setExportResult] = React.useState(null);
    const exportInFlight = useRef(false);
    const [revision, reloadSettings] = React.useReducer(
      (/** @type {number} */ n) => n + 1,
      0,
    );
    const uacSeqRef = useRef(0);
    const stateSeqRef = useRef(0);
    const writeInFlightRef = useRef(0);
    const accountFailureCountRef = useRef(0);
    const accountLoggedInRef = useRef(false);
    React.useEffect(
      () =>
        subscribeIdentity?.((signedOutRoute) => {
          ++stateSeqRef.current;
          ++uacSeqRef.current;
          if (signedOutRoute === 'auriga/uac/status') setLocalUac(null);
          if (signedOutRoute === 'auriga/shell/status') {
            accountFailureCountRef.current = 0;
            accountLoggedInRef.current = false;
            setAccount(null);
          }
          reloadSettings();
        }),
      [],
    );
    const explain = (/** @type {any} */ error) =>
      error.message?.startsWith('statusHttp:')
        ? t.statusHttp + error.message.split(':')[1]
        : error.name === 'TimeoutError'
          ? t.timeout
          : error instanceof TypeError
            ? t.loadNetwork
            : (t[/** @type {keyof typeof t} */ (error.message)] ??
              t.unavailable);
    const isAdmissionDenial = (/** @type {any} */ error) =>
      ['auth', 'forbidden'].includes(error?.message);
    React.useEffect(() => {
      let live = true;
      if (previousWait.current && !waitingForDesktop) {
        // Refresh just the status. Do not overwrite draft form fields.
        void readState(false, () => live).catch(() => {});
      }
      previousWait.current = waitingForDesktop;
      return () => {
        live = false;
      };
    }, [waitingForDesktop]);
    React.useEffect(() => {
      if (!localRestart || localRestart.restartStatus === 'delayed') return;
      const timer = setTimeout(
        () => setLocalRestart({ ...localRestart, restartStatus: 'delayed' }),
        localRestart.restartStatus === 'accepted' ? 300000 : 30000,
      );
      return () => clearTimeout(timer);
    }, [localRestart]);
    const [sharedAccount, refreshShell, , sharedError] = useStatus(
      'auriga/shell/status',
      4000,
      true,
    );
    const account = useLocalStatus ? sharedAccount : fallbackAccount;
    const [sharedUac, refreshUac] = useStatus('auriga/uac/status', 15000, true);
    const localUac = useLocalStatus ? sharedUac : fallbackUac;
    const reload = () => {
      reloadSettings();
      void refreshShell?.();
      void refreshUac?.();
    };
    const statusError = useLocalStatus
      ? sharedError
        ? explain(new Error(sharedError))
        : ''
      : fallbackStatusError;
    const readState = async (setInitialAddress = true, isLive = () => true) => {
      const seq = ++stateSeqRef.current;
      const current = () => isLive() && seq === stateSeqRef.current;
      const settingsRead = call('auriga/settings/state', undefined, {
        timeoutMs: 10000,
      })
        .then((next) => {
          if (!current() || writeInFlightRef.current !== 0) return false;
          const previous = restartRef.current;
          if (!requestDesktopRestart && previous) {
            // Standalone settings have no sidebar observer. A queue can
            // disappear transiently while the old runtime is still applying it.
            const desktop = next.desktop;
            const changed =
              desktop?.currentVersion &&
              (previous.currentVersion
                ? desktop.currentVersion !== previous.currentVersion
                : desktop.currentVersion === previous.pendingVersion);
            const relaunched =
              previous.desktopRunId &&
              desktop?.desktopRunId &&
              previous.desktopRunId !== desktop.desktopRunId;
            const failed =
              desktop?.error &&
              (relaunched ||
                !previous.error ||
                desktop.error !== previous.error ||
                desktop.applyFailures > previous.applyFailures);
            const idle =
              !desktop?.busy &&
              !desktop?.transferActive &&
              !desktop?.downloading &&
              !['installing', 'verifying'].includes(desktop?.phase);
            if (
              changed ||
              failed ||
              desktop?.confirmationRequired ||
              (idle &&
                (relaunched ||
                  previous.restartStatus === 'delayed' ||
                  (!previous.pendingVersion &&
                    desktop?.restartRequired === false)))
            )
              setLocalRestart(null);
            else next = { ...next, desktop: previous };
          }
          setState(next);
          setSettingsDenied('');
          setSettingsReadError('');
          if (setInitialAddress) setAddress(next.platformOrigin ?? '');
          return true;
        })
        .catch((error) => {
          if (current()) {
            if (isAdmissionDenial(error)) {
              setSettingsDenied(error.message);
              setLocalRestart(null);
            }
            setSettingsReadError(
              restartRef.current && interruptedRead(error)
                ? ''
                : explain(error),
            );
          }
          throw error;
        });
      if (useLocalStatus) return settingsRead;
      const accountRead = (async () => {
        try {
          const identity = await call('auriga/shell/status', undefined, {
            timeoutMs: 10000,
          });
          if (
            typeof identity?.loggedIn !== 'boolean' ||
            (identity.loggedIn && typeof identity.account?.subject !== 'string')
          )
            throw new Error('invalidState');
          if (!current()) return;
          accountFailureCountRef.current = 0;
          accountLoggedInRef.current = identity.loggedIn === true;
          setAccount(identity);
          setStatusError('');
        } catch (error) {
          if (!current()) return;
          const denial = isAdmissionDenial(error);
          if (denial) {
            accountFailureCountRef.current = 0;
            accountLoggedInRef.current = false;
            setAccount(null);
            setStatusError(explain(error));
            return;
          }
          const failures = ++accountFailureCountRef.current;
          if (accountLoggedInRef.current && failures < 2) {
            return;
          }
          setAccount((/** @type {any} */ previous) =>
            previous?.loggedIn
              ? {
                  ...previous,
                  connected: false,
                  recovering: true,
                  statusStale: true,
                  network: undefined,
                  models: undefined,
                }
              : null,
          );
          setStatusError(explain(error));
        }
      })();
      const [configResult] = await Promise.allSettled([
        settingsRead,
        accountRead,
      ]);
      if (configResult.status === 'rejected') throw configResult.reason;
      return configResult.value;
    };
    React.useEffect(() => {
      let live = true;
      let first = true;
      let reading = false;
      const update = async () => {
        if (reading) return;
        reading = true;
        try {
          if (await readState(first, () => live)) first = false;
        } catch {
          // A configuration read failure does not invalidate the account.
        } finally {
          reading = false;
        }
      };
      const visibility =
        typeof document !== 'undefined' && document ? document : undefined;
      const onVisible = () => {
        if (!visibility?.hidden) void update();
      };
      void update();
      const timer = setInterval(() => {
        if (!visibility?.hidden) void update();
      }, 5000);
      visibility?.addEventListener?.('visibilitychange', onVisible);
      return () => {
        live = false;
        clearInterval(timer);
        visibility?.removeEventListener?.('visibilitychange', onVisible);
      };
    }, [revision, locale]);
    React.useEffect(() => {
      if (useLocalStatus) return;
      let live = true;
      let reading = false;
      const update = async () => {
        if (reading) return;
        reading = true;
        const seq = ++uacSeqRef.current;
        const current = () => live && seq === uacSeqRef.current;
        try {
          const value = await call('auriga/uac/status', undefined, {
            timeoutMs: 10000,
          });
          if (typeof value?.available !== 'boolean')
            throw new Error('invalidState');
          if (current()) setLocalUac(value);
        } catch (error) {
          if (current())
            setLocalUac((/** @type {any} */ previous) =>
              previous?.state === 'authenticated' && !isAdmissionDenial(error)
                ? { ...previous, statusStale: true }
                : null,
            );
        } finally {
          reading = false;
        }
      };
      void update();
      const timer = setInterval(update, 5000);
      return () => {
        live = false;
        clearInterval(timer);
      };
    }, [revision]);
    const run = async (/** @type {()=>Promise<void>} */ action) => {
      setBusy(true);
      setNotice('');
      try {
        await action();
      } catch (error) {
        setNotice(explain(error));
      } finally {
        setBusy(false);
      }
    };
    const exportDiagnostics = async () => {
      if (exportInFlight.current) return;
      exportInFlight.current = true;
      setExporting(true);
      setExportResult(null);
      try {
        const response = await call(
          'auriga/settings/diagnostics/export',
          {},
          { rawResponse: true },
        );
        const bundleId = response.headers.get('x-auriga-bundle-id');
        const filename =
          /^attachment; filename="(auriga-diagnostics-[0-9TZ-]+\.zip)"$/.exec(
            response.headers.get('content-disposition') ?? '',
          )?.[1];
        if (
          !filename ||
          !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(bundleId ?? '') ||
          response.headers.get('content-type') !== 'application/zip'
        )
          throw new Error('invalidState');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        try {
          link.href = url;
          link.download = filename;
          document.body.append(link);
          link.click();
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        setExportResult({ bundleId });
      } catch {
        setExportResult({ failed: true });
      } finally {
        exportInFlight.current = false;
        setExporting(false);
      }
    };
    const configured = !!state?.platformOrigin;
    const loggedIn = account?.loggedIn === true;
    const localSignedIn =
      localUac?.available === true &&
      !localUac.reason &&
      localUac.state === 'authenticated';
    const localName = localSignedIn
      ? localUac.displayName || localUac.empNo || t.localSignedIn
      : '';
    const cloud = platformConnectionView(account, localSignedIn);
    const recovering = cloud.label === 'recovering';
    const platformConnection =
      statusError || describeConnection(cloud.label, locale);
    const network = account?.network;
    const cloudInstance = state?.cloud?.managed === true;
    // The mount is known before settings arrive. Only managed state may
    // activate the profile reader or expose a cached profile in this view.
    const hostedView = hosted || cloudInstance || account?.cloudWorker === true;
    const [profileSnapshot, refreshProfile, , profileError] = useStatus(
      'auriga/cloud/profile',
      15000,
      cloudInstance,
    );
    const cloudProfile = cloudInstance ? profileSnapshot : undefined;
    const cloudNetworkPaused = state?.cloud?.networkPaused === true;
    const linked = network?.connected === true;
    const ready =
      linked &&
      (network.messagingState === undefined ||
        network.messagingState === 'ready');
    const starting =
      linked && ['starting', 'recovering'].includes(network.messagingState);
    const name = account?.account?.displayName ?? t.notProvided;
    const reason = !account
      ? t.localUnknown
      : !loggedIn && !account?.cloudWorker
        ? platformConnection
        : network?.state === 'unconfigured' ||
            network?.reason === 'configuration_missing'
          ? t.unconfiguredNetwork
          : ['connecting', 'registering', 'joining'].includes(network?.state)
            ? t.joining
            : ['unavailable', 'reconnecting', 'disconnected'].includes(
                  network?.state,
                )
              ? t.network
              : network?.reason
                ? network.reason
                : t.networkPending;
    const networkText = !linked
      ? cloudInstance || account?.cloudWorker
        ? cloudNetworkPaused
          ? t.cloudNetworkPaused
          : account?.cloudWorker
            ? cloudNetworkIssueLabel(account, locale) || t.networkPending
            : t.cloudNetworkUnsupported
        : t.networkPending + ' · ' + reason
      : ready
        ? t.networkReady
        : network.messagingState === 'starting'
          ? t.messagingStarting
          : network.messagingState === 'recovering'
            ? t.messagingRecovering
            : t.messagingUnavailable;
    const modelText = account?.models?.available
      ? t.modelReady
      : t.modelMissing;
    const platformSummary =
      statusError ||
      (!configured
        ? t.unconfigured
        : !loggedIn
          ? reason
          : name + ' · ' + t.networkTitle + ' ' + networkText);
    const summary = localSignedIn
      ? t.fullName +
        '：' +
        localName +
        '；' +
        t.platformConnection +
        '：' +
        platformConnection
      : platformSummary;
    const [category, setCategoryState] = React.useState(() =>
      readSettingsCategory('account'),
    );
    const setCategory = (/** @type {string} */ id) => {
      setCategoryState(id);
      writeSettingsCategory(id);
    };
    const [copyNotice, setCopyNotice] = React.useState('');
    const [copiedKey, setCopiedKey] = React.useState('');
    const shellCommand = async (/** @type {string} */ action) => {
      await call(
        'auriga/shell/command',
        { action },
        {
          csrf: account?.csrf,
          ...(action === 'reconnect' ? { timeoutMs: 35000 } : {}),
        },
      );
      await reload();
    };
    const enter = (/** @type {any} */ mode = undefined) =>
      run(async () => {
        if (
          !openLogin ||
          !openLogin(typeof mode === 'string' ? mode : undefined)
        ) {
          setNotice(t.loginEntryUnavailable);
          return;
        }
      });
    const retryLocalConnect = () =>
      run(async () => {
        await shellCommand('retry_local_uac');
      });
    const reconnectCloud = () =>
      run(async () => {
        await shellCommand('reconnect');
        await readState(false);
      });
    const goConfigure = () => {
      setCategory('platform');
      queueMicrotask(() =>
        document
          .querySelector('#auriga-platform-address')
          ?.scrollIntoView({ block: 'center' }),
      );
    };
    const logout = () =>
      run(async () => {
        const release = loggedIn ? beginShellSignOut?.() : undefined;
        try {
          if (localSignedIn)
            await call('auriga/uac/logout', {}, { csrf: localUac.csrf });
          if (loggedIn)
            await call(
              'auriga/shell/command',
              { action: 'logout' },
              { csrf: account.csrf },
            );
        } finally {
          release?.();
          reload();
        }
      });
    const localRetrying =
      localSignedIn &&
      (localUac.statusStale || localUac.revalidation === 'retrying');
    const localTone = localRetrying
      ? 'processing'
      : localSignedIn
        ? 'success'
        : 'idle';
    const localStatusLabel = localSignedIn
      ? localRetrying
        ? t.localReconnecting
        : t.localSignedIn
      : localUac?.available === false
        ? t.localUnknown
        : localUac?.available
          ? t.localSignedOut
          : t.localUnknown;
    const localAction =
      localUac?.available && !localSignedIn
        ? h(
            SettingAction,
            { compact: true, disabled: busy, onClick: enter },
            t.login,
          )
        : localSignedIn
          ? h(
              SettingAction,
              {
                danger: true,
                compact: true,
                disabled: busy,
                onClick: logout,
              },
              t.logout,
            )
          : null;
    const needsReauth =
      !localSignedIn &&
      !loggedIn &&
      (['revoked', 'reauth_required'].includes(account?.platform) ||
        account?.models?.reauthenticationRequired === true);
    const profileFailed = cloudInstance && profileError;
    const checkingConnection =
      (!state && !settingsReadError) ||
      (cloudInstance && !cloudProfile?.entry && !profileFailed);
    const cloudTone = hostedView
      ? cloudProfile?.entry
        ? 'success'
        : profileFailed || settingsReadError
          ? 'error'
          : checkingConnection
            ? 'processing'
            : 'idle'
      : statusError
        ? 'error'
        : recovering
          ? 'processing'
          : loggedIn && account?.connected
            ? 'success'
            : loggedIn
              ? 'warn'
              : needsReauth
                ? 'error'
                : 'idle';
    const cloudStatusLabel = hostedView
      ? cloudProfile?.entry
        ? t.platformConnected
        : profileFailed
          ? t.loadNetwork
          : checkingConnection
            ? t.checkingConnection
            : t.localUnknown
      : platformConnection;
    const cloudActionKind = hostedView
      ? null
      : statusError
        ? 'refresh'
        : !configured
          ? 'configure'
          : cloud.action;
    /** @type {Record<string, [() => unknown, string]>} */
    const cloudButtons = {
      configure: [goConfigure, t.configure],
      refresh: [reload, t.refresh],
      login: [enter, needsReauth ? t.reauthenticate : t.connect],
      verify: [() => enter('platform'), t.verifyPlatform],
      retry_local_uac: [retryLocalConnect, t.retryConnect],
      reconnect: [reconnectCloud, t.reconnect],
    };
    const cloudButton = cloudActionKind && cloudButtons[cloudActionKind];
    const cloudAction = cloudButton
      ? h(
          SettingAction,
          {
            compact: true,
            disabled:
              busy ||
              (['reconnect', 'retry_local_uac'].includes(cloudActionKind) &&
                !account?.csrf),
            onClick: cloudButton[0],
          },
          cloudButton[1],
        )
      : !hostedView && loggedIn && !localSignedIn
        ? h(
            SettingAction,
            { danger: true, compact: true, disabled: busy, onClick: logout },
            t.logout,
          )
        : null;
    const cloudDescription =
      !hostedView &&
      !localSignedIn &&
      loggedIn &&
      (!!statusError || !account?.connected)
        ? t.local
        : undefined;
    const connectionTone = cloudTone;
    const platformConnectionLabel = cloudStatusLabel;
    const showConsent =
      loggedIn && account?.capabilities?.consent === true && consent;
    const showDesktop = !!state?.desktop && !desktopDenied;
    const showProxy = !!state?.proxy;
    const showTeam = !hostedView;
    const cloudName =
      cloudProfile?.entry === 'portal'
        ? cloudProfile.displayName || cloudProfile.employeeId
        : cloudProfile?.entry === 'admin'
          ? t.networkCloud
          : '';
    const identityValue =
      cloudName ||
      localName ||
      statusError ||
      (loggedIn || recovering
        ? name
        : !account || hostedView
          ? t.localUnknown
          : t.signedOut);
    const displayName =
      localName || (loggedIn || recovering ? name : '') || identityValue;
    const department =
      (localSignedIn && localUac.department) ||
      (account?.uacLoginInfo?.status === 'available' &&
        account.uacLoginInfo.department) ||
      '';
    const empNoValue =
      (cloudProfile?.entry === 'portal' && cloudProfile.employeeId) ||
      (localSignedIn && localUac.empNo) ||
      account?.account?.empNo ||
      (account?.uacLoginInfo?.status === 'available' &&
        account.uacLoginInfo.empNo) ||
      '';
    const profileName =
      cloudName ||
      (localSignedIn && (localUac.displayName || localUac.empNo)) ||
      account?.account?.displayName ||
      '';
    const initials = String(displayName || '?')
      .trim()
      .slice(0, 1)
      .toUpperCase();
    const memberSubject =
      (loggedIn || recovering) && account?.account?.subject
        ? String(account.account.subject)
        : '';
    const protocolValue =
      boot?.protocol != null && String(boot.protocol) !== ''
        ? String(boot.protocol)
        : '';
    const versionValue = boot?.pluginVersion ? String(boot.pluginVersion) : '';
    const sourceValue = boot?.source ? String(boot.source) : '';
    const reasonRaw = network?.reason;
    const reasonValue =
      reasonRaw != null && String(reasonRaw) !== '' ? String(reasonRaw) : '';
    const modelTone = account?.models?.available ? 'success' : 'idle';
    const diagnosticFields = [
      {
        key: 'memberId',
        label: t.memberId,
        value: memberSubject,
      },
      {
        key: 'protocol',
        label: t.protocol,
        value: protocolValue,
      },
      {
        key: 'version',
        label: t.version,
        value: versionValue,
      },
      {
        key: 'source',
        label: t.source,
        value: sourceValue,
      },
      {
        key: 'model',
        label: t.model,
        value: modelText,
        provided: true,
        status: h(StatusIndicator, {
          tone: modelTone,
          label: modelText,
        }),
      },
      {
        key: 'reason',
        label: t.reason,
        value: reasonValue,
      },
      {
        key: 'pluginLogDirectory',
        label: t.pluginLogDirectory,
        value: state?.logDirectory?.plugin,
      },
      {
        key: 'desktopLogDirectory',
        label: t.desktopLogDirectory,
        value: state?.logDirectory?.desktop,
      },
    ].map((field) => {
      const provided =
        field.provided === true ||
        (field.value != null && String(field.value) !== '');
      return {
        ...field,
        provided,
        display: provided ? field.value : t.notProvided,
      };
    });
    /** @param {any} event */
    const eventDescription = (event) => {
      const ts = Date.parse(event.ts);
      const descriptions = [
        event.stage,
        event.state,
        event.reason,
        event.code,
      ].filter(Boolean);
      return h(
        'div',
        { style: { overflowWrap: 'anywhere' } },
        Number.isFinite(ts) &&
          h(
            'time',
            { dateTime: event.ts },
            new Date(ts).toLocaleString(locale),
          ),
        h('div', null, descriptions.join(' / ')),
        event.traceId &&
          h(
            'div',
            null,
            t.diagnosticTraceId + ' ',
            h('code', null, event.traceId),
          ),
      );
    };
    /** @param {string} value @param {string} [key] */
    const copyText = async (value, key) => {
      try {
        if (navigator.clipboard?.writeText)
          await navigator.clipboard.writeText(value);
        else {
          const area = document.createElement('textarea');
          area.value = value;
          document.body.append(area);
          area.select();
          document.execCommand('copy');
          area.remove();
        }
        setCopyNotice(t.copied);
        if (key) {
          setCopiedKey(key);
          setTimeout(
            () =>
              setCopiedKey((/** @type {string} */ current) =>
                current === key ? '' : current,
              ),
            1500,
          );
        }
        setTimeout(() => setCopyNotice(''), 1500);
      } catch {
        setCopiedKey('');
        setCopyNotice(t.copyFailed);
        setTimeout(() => setCopyNotice(''), 1500);
      }
    };
    const navGroups = [
      {
        id: 'general',
        label: t.navGeneral,
        items: [
          { id: 'account', label: t.navAccount, icon: 'User' },
          {
            id: 'platform',
            label: t.navPlatform,
            icon: 'Link2',
          },
          showProxy && { id: 'proxy', label: t.navProxy, icon: 'Globe' },
          showDesktop && {
            id: 'desktop',
            label: t.navDesktop,
            icon: 'Download',
          },
        ].filter(Boolean),
      },
      {
        id: 'messaging',
        label: t.navMessaging,
        items: [
          { id: 'network', label: t.navNetwork, icon: 'Radio' },
          showTeam && { id: 'team', label: t.teamTitle, icon: 'UsersRound' },
          showConsent && {
            id: 'consent',
            label: t.navConsent,
            icon: 'Shield',
          },
        ].filter(Boolean),
      },
      {
        id: 'advanced',
        label: t.navAdvanced,
        items: [
          { id: 'diagnostics', label: t.navDiagnostics, icon: 'Stethoscope' },
        ],
      },
    ].filter((group) => group.items.length > 0);
    const visibleIds = navGroups.flatMap((g) => g.items.map((i) => i.id));
    const active = visibleIds.includes(category) ? category : 'account';
    void summary;
    return h(
      SettingsLayout,
      {
        notice: desktopDenied
          ? desktopDenied === 'auth'
            ? t.auth
            : t.forbidden
          : notice || copyNotice || settingsReadError || undefined,
        nav: h(SettingsNavigation, {
          label: t.navLabel,
          groups: navGroups,
          value: active,
          onChange: setCategory,
        }),
      },
      h(
        SettingsPanel,
        { id: 'account', active: active === 'account' },
        h(
          AccountCard,
          {
            initials,
            title: displayName,
            empNo: empNoValue || undefined,
            refresh: h(SettingIconButton, {
              icon: 'RefreshCw',
              label: t.refresh,
              disabled: busy,
              busy,
              onClick: () => {
                reload();
                if (cloudInstance) void refreshProfile?.();
              },
            }),
          },
          !hostedView &&
            h(SettingRow, {
              icon: 'Monitor',
              label: t.localLogin,
              status: h(StatusIndicator, {
                tone: localTone,
                label: localStatusLabel,
              }),
              action: localAction,
            }),
          h(SettingRow, {
            icon: 'Cloud',
            label: t.cloudConnection,
            description: cloudDescription,
            status: h(StatusIndicator, {
              tone: cloudTone,
              label: cloudStatusLabel,
            }),
            action: cloudAction,
          }),
        ),
        h(
          SettingsSection,
          {
            'aria-label': t.identityInfo,
          },
          h(SettingReadonly, {
            label: t.fullName,
            value: profileName || identityValue || t.notProvided,
          }),
          h(SettingReadonly, {
            label: t.empNo,
            value: empNoValue || t.notProvided,
          }),
          h(SettingReadonly, {
            label: t.department,
            value: department || t.notProvided,
          }),
        ),
      ),
      h(
        SettingsPanel,
        {
          id: 'platform',
          active: active === 'platform',
          'aria-label': t.platform,
        },
        h(PlatformCard, {
          title: t.aurigaCloud,
          status: h(StatusIndicator, {
            tone: connectionTone,
            label: platformConnectionLabel,
          }),
          notice:
            state && state.platformOrigin !== state.activeOrigin
              ? h(SettingStatus, { tone: 'warn' }, t.pending)
              : cloudInstance
                ? h(SettingStatus, { tone: 'default' }, t.cloudManagedHint)
                : null,
          actions: [
            h(
              SettingAction,
              {
                key: 'test',
                compact: true,
                disabled: busy || !address.trim(),
                onClick: () =>
                  run(async () => {
                    const result = await call('auriga/settings/test', {
                      platformOrigin: address,
                    });
                    setNotice(
                      result.reachable
                        ? t.reachable
                        : result.reason === 'http'
                          ? t.http + result.status
                          : (t[/** @type {keyof typeof t} */ (result.reason)] ??
                            t.unavailable),
                    );
                  }),
              },
              t.test,
            ),
            h(
              SettingAction,
              {
                key: 'save',
                primary: true,
                compact: true,
                disabled:
                  busy ||
                  !state ||
                  address.trim() === (state?.platformOrigin ?? '').trim(),
                onClick: () =>
                  run(async () => {
                    try {
                      await call('auriga/settings/save', {
                        platformOrigin: address,
                        deployment: state?.deployment ?? 'local',
                      });
                    } finally {
                      await readState();
                    }
                    setNotice(t.saved);
                  }),
              },
              t.save,
            ),
          ],
          children: h(
            'div',
            { className: 'auriga-platform-card-fields' },
            h(
              'div',
              { className: 'auriga-platform-field' },
              h(
                'label',
                {
                  className: 'auriga-platform-field-label',
                  htmlFor: 'auriga-platform-address',
                },
                t.address,
              ),
              h(
                PlatformAddressField,
                null,
                h(SettingInput, {
                  id: 'auriga-platform-address',
                  'aria-label': t.address,
                  value: address,
                  disabled: busy || !state,
                  onChange: (/** @type {any} */ event) =>
                    setAddress(event.target.value),
                }),
              ),
            ),
          ),
        }),
      ),
      showProxy &&
        h(
          SettingsPanel,
          {
            id: 'proxy',
            active: active === 'proxy',
            'aria-label': t.proxyTitle,
          },
          h(NetworkProxyView, {
            t,
            proxy: state.proxy,
            busy,
            onSave: async (/** @type {any} */ payload) => {
              let ok = false;
              writeInFlightRef.current += 1;
              try {
                await run(async () => {
                  const next = await call('auriga/settings/proxy', payload);
                  stateSeqRef.current += 1;
                  setState(next);
                  setNotice(next.proxy?.restartRequired ? '' : t.saved);
                  ok = true;
                });
              } finally {
                writeInFlightRef.current -= 1;
              }
              return ok;
            },
            onReset: async () => {
              let ok = false;
              writeInFlightRef.current += 1;
              try {
                await run(async () => {
                  const next = await call('auriga/settings/proxy/reset', {});
                  stateSeqRef.current += 1;
                  setState(next);
                  setNotice(
                    next.proxy?.restartRequired ? '' : t.proxyResetDone,
                  );
                  ok = true;
                });
              } finally {
                writeInFlightRef.current -= 1;
              }
              return ok;
            },
            onTest: async (/** @type {string} */ url) => {
              let result = null;
              await run(async () => {
                result = await call('auriga/settings/proxy/test', { url });
              });
              return result;
            },
          }),
        ),
      showDesktop &&
        h(
          SettingsPanel,
          {
            id: 'desktop',
            active: active === 'desktop',
            'aria-label': t.desktop,
          },
          h(DesktopUpdateView, {
            t,
            desktop: restartStatus
              ? {
                  ...state.desktop,
                  ...localRestart,
                  ...desktopUpdate,
                  restartStatus,
                }
              : state.desktop.pendingVersion &&
                  desktopUpdate?.runningVersion === state.desktop.pendingVersion
                ? {
                    ...desktopUpdate,
                    currentVersion: desktopUpdate.runningVersion,
                  }
                : state.desktop,
            busy:
              busy || !!restartStatus || desktopUpdate?.action === 'restart',
            onCheck: () =>
              run(async () => {
                await call('auriga/settings/desktop', { action: 'check' });
                await readState();
              }),
            onUpdate: () =>
              run(async () => {
                await call(
                  'auriga/settings/desktop',
                  { action: 'update' },
                  { timeoutMs: null },
                );
                await readState();
              }),
            onRestart: () =>
              run(async () => {
                if (
                  deniedRef.current ||
                  restartPosting.current ||
                  restartRef.current
                )
                  return;
                restartPosting.current = true;
                try {
                  if (requestDesktopRestart) {
                    if (!(await requestDesktopRestart(state.desktop)))
                      setNotice(t.desktopRejected);
                    return;
                  }
                  // Standalone hosts use the regular settings poll. A 202
                  // already acknowledges the request, even if the body is lost.
                  const response = await call(
                    'auriga/settings/desktop',
                    { action: 'restart' },
                    { rawResponse: true },
                  );
                  if (response.status === 202)
                    setLocalRestart({
                      ...state.desktop,
                      restartStatus: 'accepted',
                    });
                  else setNotice(t.desktopRejected);
                } catch (error) {
                  if (error instanceof Error && isAdmissionDenial(error)) {
                    ++stateSeqRef.current;
                    setSettingsDenied(error.message);
                    setLocalRestart(null);
                  } else if (!requestDesktopRestart && interruptedRead(error))
                    setLocalRestart({
                      ...state.desktop,
                      restartStatus: 'uncertain',
                    });
                  else throw error;
                } finally {
                  restartPosting.current = false;
                }
              }),
            onCancel: () =>
              run(async () => {
                await call('auriga/settings/desktop', { action: 'cancel' });
                await readState();
              }),
            onToggleEnabled: (/** @type {boolean} */ enabled) =>
              run(async () => {
                await call('auriga/settings/desktop', { enabled });
                await readState();
              }),
            onToggleAutoDownload: (/** @type {boolean} */ autoDownload) =>
              run(async () => {
                await call('auriga/settings/desktop', { autoDownload });
                await readState();
              }),
            onChangeChannel: (/** @type {string} */ channel) =>
              run(async () => {
                await call('auriga/settings/desktop', { channel });
                await call('auriga/settings/desktop', { action: 'check' });
                await readState();
              }),
          }),
        ),
      h(
        SettingsPanel,
        {
          id: 'network',
          active: active === 'network',
          'aria-label': t.networkTitle,
        },
        h(
          SettingsCard,
          {
            icon: 'Radio',
            title: t.networkTitle,
            description: t.networkAutomatic,
            status: h(StatusIndicator, {
              tone: statusError
                ? 'error'
                : ready
                  ? 'success'
                  : recovering ||
                      starting ||
                      ['connecting', 'registering', 'joining'].includes(
                        network?.state,
                      )
                    ? 'processing'
                    : linked
                      ? 'error'
                      : 'idle',
              label: statusError || networkText,
            }),
          },
          h(
            'div',
            { className: 'auriga-network-info' },
            (() => {
              const endpoint = network?.systemAddress ?? '';
              return endpoint
                ? h(
                    'div',
                    { className: 'auriga-network-info-row' },
                    h(
                      'span',
                      { className: 'auriga-network-info-label' },
                      t.endpoint,
                    ),
                    h(
                      'div',
                      { className: 'auriga-network-info-value' },
                      h(
                        'span',
                        {
                          className: 'auriga-network-info-text',
                          title: endpoint,
                        },
                        endpoint,
                      ),
                      h(SettingIconButton, {
                        icon: 'Copy',
                        label: t.copy,
                        onClick: () => copyText(endpoint),
                      }),
                    ),
                  )
                : null;
            })(),
            account?.account?.subject &&
              h(SettingReadonly, {
                label: t.networkVerified,
                value: account.account.subject,
              }),
            h(SettingReadonly, {
              label: t.networkClientType,
              value: hostedView ? t.networkCloud : t.networkLocal,
            }),
            h(
              'div',
              { className: 'auriga-network-info-row' },
              h('span', { className: 'auriga-network-info-label' }, t.received),
              h(
                'div',
                { className: 'auriga-network-info-value' },
                h(
                  'span',
                  { className: 'auriga-network-info-text' },
                  String(
                    account?.connection?.received ?? network?.received ?? 0,
                  ),
                ),
              ),
            ),
          ),
        ),
        active === 'network' &&
          (loggedIn ||
            (cloudInstance &&
              account?.cloudWorker &&
              !account.statusStale &&
              ready)) &&
          h(NetworkPreferencesView, {
            t,
            key: JSON.stringify([
              memberSubject,
              network?.systemAddress,
              account?.account?.catalogGeneration,
            ]),
            showReceive: true,
            profile: {
              displayName:
                cloudProfile?.displayName ||
                account?.account?.displayName ||
                memberSubject,
              publicId:
                cloudProfile?.employeeId ||
                account?.account?.empNo ||
                (account?.uacLoginInfo?.status === 'available' &&
                  account.uacLoginInfo.empNo) ||
                memberSubject,
              department:
                (account?.uacLoginInfo?.status === 'available' &&
                  account.uacLoginInfo.department) ||
                account?.account?.department,
              clientLabel: account?.deviceName || state?.deviceName,
            },
          }),
      ),
      showTeam &&
        h(
          SettingsPanel,
          {
            id: 'team',
            active: active === 'team',
            'aria-label': t.teamTitle,
          },
          h(
            SettingsCard,
            {
              icon: 'UsersRound',
              title: t.teamTitle,
              status: h(StatusIndicator, {
                tone: 'idle',
                label: t.teamPlaceholder,
              }),
            },
            h(
              'p',
              { className: 'auriga-settings-hint' },
              t.teamPlaceholderHint,
            ),
          ),
        ),
      showConsent &&
        h(
          SettingsPanel,
          {
            id: 'consent',
            active: active === 'consent',
            'aria-label': t.navConsent,
          },
          typeof consent === 'function' ? consent(true) : consent,
        ),
      h(
        SettingsPanel,
        {
          id: 'diagnostics',
          active: active === 'diagnostics',
          'aria-label': t.diagnostics,
        },
        state?.networkControl?.available &&
          h(
            SettingsCard,
            {
              icon: 'Package',
              title: t.controlFile,
              notice: !state?.networkControl?.available
                ? h(SettingStatus, { tone: 'warn' }, t.controlMissing)
                : controlReceipt
                  ? h(
                      SettingStatus,
                      null,
                      h(
                        'a',
                        {
                          className: 'auriga-setting-action',
                          download: 'auriga-control-receipt.json',
                          href:
                            'data:application/json;charset=utf-8,' +
                            encodeURIComponent(JSON.stringify(controlReceipt)),
                        },
                        t.controlReceipt,
                      ),
                    )
                  : null,
            },
            h(
              'div',
              { className: 'auriga-control-import-row' },
              h(SettingFilePicker, {
                accept: '.json,application/json',
                'aria-label': t.controlFile,
                placeholder: t.controlPick,
                clearLabel: t.controlClear,
                disabled: busy || !state?.networkControl?.available,
                file: controlFile,
                onChange: (/** @type {File|null} */ file) =>
                  run(async () => {
                    setControlReceipt(null);
                    setControlFile(null);
                    setControlText('');
                    if (!file) return;
                    if (file.size > 32 * 1024 * 1024)
                      throw new Error('invalidSettings');
                    const text = await file.text();
                    setControlFile(file);
                    setControlText(text);
                  }),
              }),
              h(
                SettingAction,
                {
                  primary: true,
                  disabled:
                    busy || !controlText || !state?.networkControl?.available,
                  onClick: () =>
                    run(async () => {
                      const result = await call(
                        'auriga/settings/network-control',
                        { packageJson: controlText },
                      );
                      setControlReceipt(result.receipt);
                      setNotice(t.controlSaved);
                    }),
                },
                t.controlImport,
              ),
            ),
          ),
        h(
          SettingsCard,
          {
            icon: 'Stethoscope',
            title: t.navDiagnostics,
            description: t.diagnosticsHint,
            status: h(
              SettingAction,
              {
                compact: true,
                icon: 'Copy',
                onClick: () =>
                  copyText(
                    diagnosticFields
                      .map(
                        (/** @type {any} */ field) =>
                          field.label + ': ' + field.display,
                      )
                      .join('\n'),
                    'all',
                  ),
              },
              t.copyAll,
            ),
          },
          ...diagnosticFields.map((/** @type {any} */ field) =>
            h(SettingReadonly, {
              key: field.key,
              label: field.label,
              value: field.display,
              status: field.status,
              muted: !field.provided,
              copied: copiedKey === field.key,
              copyLabel: t.copy,
              copySlot: true,
              onCopy: field.provided
                ? () => copyText(String(field.value), field.key)
                : undefined,
            }),
          ),
          h(SettingRow, {
            label: t.lastConnectionFailure,
            description: state?.lastFailure
              ? eventDescription(state.lastFailure)
              : t.noConnectionFailure,
          }),
          h(SettingRow, {
            label: t.recentConnectionEvents,
            description: state?.recentEvents?.length
              ? h(
                  'ol',
                  {
                    style: {
                      display: 'grid',
                      gap: '8px',
                      margin: 0,
                      padding: 0,
                      listStyle: 'none',
                    },
                  },
                  ...state.recentEvents.map(
                    (/** @type {any} */ event, /** @type {number} */ i) =>
                      h(
                        'li',
                        { key: `${event.ts}-${event.stage}-${i}` },
                        eventDescription(event),
                      ),
                  ),
                )
              : t.noConnectionEvents,
          }),
          h(SettingRow, {
            action: h(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              h(
                SettingAction,
                {
                  icon: 'Download',
                  disabled: exporting || state?.exportAvailable !== true,
                  onClick: exportDiagnostics,
                },
                exporting ? t.exportingDiagnostics : t.exportDiagnostics,
              ),
              h(
                SettingAction,
                {
                  icon: 'Copy',
                  onClick: async () => {
                    const summary = {
                      timestamp: new Date().toISOString(),
                      online:
                        typeof navigator !== 'undefined'
                          ? navigator.onLine
                          : null,
                      userAgent:
                        typeof navigator !== 'undefined'
                          ? navigator.userAgent
                          : null,
                      desktop: state?.desktop
                        ? {
                            currentVersion:
                              state.desktop.currentVersion ?? null,
                            pendingVersion:
                              state.desktop.pendingVersion ?? null,
                            updateStage: state.desktop.phase ?? null,
                            updateError: state.desktop.error ?? null,
                            restartRequired: Boolean(
                              state.desktop.restartRequired,
                            ),
                            canRestart: Boolean(state.desktop.canRestart),
                          }
                        : null,
                      connection: state
                        ? {
                            platform: state.platform ?? null,
                            reason: state.reason ?? null,
                            brokerAvailable: state.brokerAvailable ?? null,
                            connected: state.connected ?? null,
                            loggedIn: state.loggedIn ?? null,
                            lastFailure: state.lastFailure ?? null,
                            recentEvents: Array.isArray(state.recentEvents)
                              ? state.recentEvents.slice(0, 20)
                              : [],
                          }
                        : null,
                    };
                    const text = JSON.stringify(summary, null, 2);
                    try {
                      await navigator.clipboard.writeText(text);
                      setExportResult({
                        failed: false,
                        customMessage: t.copiedDiagnosticSummary,
                      });
                    } catch {
                      const BlobCtor = globalThis.Blob;
                      if (typeof BlobCtor !== 'function')
                        throw new Error('blobUnavailable');
                      const blob = new BlobCtor([text], {
                        type: 'application/json',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `auriga-diagnostic-summary-${Date.now()}.json`;
                      a.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                      setExportResult({
                        failed: false,
                        customMessage: t.downloadedDiagnosticSummary,
                      });
                    }
                  },
                },
                t.copyDiagnosticSummary,
              ),
            ),
            status:
              exportResult &&
              h(
                SettingStatus,
                { tone: exportResult.failed ? 'error' : 'success' },
                exportResult.customMessage
                  ? exportResult.customMessage
                  : exportResult.failed
                    ? t.exportDiagnosticsFailed
                    : `${t.exportedDiagnostics} ${exportResult.bundleId}`,
              ),
          }),
        ),
      ),
    );
  };
}
