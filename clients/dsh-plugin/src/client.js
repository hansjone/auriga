/** Native DSH main surface; Auriga settings live in its own tab. */
// @ts-nocheck — browser ModuleLoader globals
window.__ModuleLoader__.load({
  id: 'auriga-dsh',
  factory(require) {
    const NAV_NAME = 'Auriga';
    const BRAND_NAME = 'Auriga DSH';
    const React = require('react');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    const { IconUsersOutlineRegular, IconUsersOutlineMedium } = primitives;
    const probe = (name) =>
      typeof primitives?.[name] === 'function' ||
      (typeof primitives?.[name] === 'object' && primitives[name] !== null)
        ? primitives[name]
        : undefined;
    const HostModal = probe('Modal');
    const HostButton = probe('Button');
    const HostStateDot = probe('StateDot');
    const HostMenu = probe('Menu');
    const IconSettingsOutlineMedium = probe('IconSettingsOutlineMedium');
    const IconUserOutlineMedium = probe('IconUserOutlineMedium');
    const IconEllipsisOutlineMedium = probe('IconEllipsisOutlineMedium');
    const IconDownloadOutlineMedium = probe('IconDownloadOutlineMedium');
    const h = React.createElement;
    const NS = 'auriga.shell';
    const PANEL_ID = 'auriga-team';
    const ELEMENT = 'auriga-team-panel';
    const loadedPanels = new WeakMap();
    const zh = {
      remoteAgents: '远程子 Agent',
      remoteCopy: '复制',
      remoteCopied: '已复制',
      remoteCode: '代码',
      remoteWrap: '自动换行',
      remoteUnwrap: '取消换行',
      remoteFootnotes: '脚注',
      remoteInfo: '连接详情',
      remoteSeenOnline: '最近在线',
      remoteSeenOffline: '最近离线',
      remoteProfile: '对端自述',
      remoteLoad: '上次并发任务',
      remotePreview: '预览',
      remoteUpdating: '等待更新',
      remoteWork: '远程协作',
      remoteConfirm: '请求已发出，等待确认',

      agentsTitle: '子 Agent',
      localAgents: '本地子 Agent',
      agentIdle: '空闲',
      agentUnavailable: '暂不可用',
      remoteProgress: '执行进度',
      remoteQuestion: '等待回答',
      remoteAsk: '请求补充信息',
      remoteAnswer: '发送回答',
      remoteContinue: '继续对话',
      remoteContinueHint: '向这个远程智能体发送下一条消息',
      remoteSteer: '补充指令',
      remoteReplyHint: '回答远端的问题',
      remoteSteerHint: '向正在执行的任务补充指令',
      agentLocalHint: '向本地子 Agent 发送指令',
      remoteSteered: '补充指令已提交',
      remoteAnswered: '回答已提交',
      remoteAskAnswered: '已回答',
      remoteAskUnanswered: '未获回答',
      remoteDownloaded: '已下载',
      remoteTextLimit: '内容过长，请缩短后再发送。',
      remoteSendError: '未能确认送达，请核对任务进度后再决定是否重发。',
      remoteReason: '原因',
      remoteDenied: '对方未接受本次联系',
      remoteOffline: '暂时无法联系目标设备',
      remoteUnauthorized: '当前身份无权执行该操作',
      remoteQuota: '已达使用上限',
      remoteModel: '模型调用失败',
      remoteModelRoute: '模型请求返回 404，请检查模型和服务路由',
      remoteWorkspace: '工作区不可用',
      remoteOutput: '最终答复为空或超出长度限制',
      remoteUnknownHint: '仍在等待远端确认，请勿重复委派。',
      remoteAttach: '提交附件',
      remoteDownload: '下载',
      remoteDownloadError: '无法下载附件，请刷新任务后重试。',
      remoteContactPending: '等待建立远端会话',
      remoteOverload: '接收端繁忙',
      remoteConflict: '任务或会话状态已变化',
      remoteRegistration: '本机会话未就绪',
      remoteProtocol: '消息格式或协议不兼容',
      remoteSubmission: '任务提交失败',
      remoteModelOffline: '模型不可用',
      remoteModelBlocked: '模型请求被拒绝',
      remoteModelLimit: '模型已达使用上限',
      remoteMixedInput: '本轮包含其他输入，无法单独回传答复',
      remoteTask: '远程任务',
      remoteRequest: '委派远程任务',
      remoteList: '查看远程任务',
      remoteGet: '读取远程结果',
      remoteStop: '请求中止',
      remoteIncoming: '受托执行',
      remoteRound: '轮次',
      remoteError: '暂时无法读取远程任务，请重试。',
      remoteStopError: '未能确认中止请求，请先刷新状态。',
      remoteResult: '远端答复',
      remoteInspect: '查看调用详情',
      remoteEmpty: '本会话没有远程任务',
      remoteSending: '正在委派',
      remoteWaiting: '等待接收',
      remoteAccepted: '已接收',
      remoteRunning: '执行中',
      remoteStopping: '正在停止',
      remoteCancelled: '已停止',
      remoteCompleted: '已完成',
      remoteFailed: '执行失败',
      remoteUnknown: '结果待确认',
      remoteErrorCall: '调用失败',
      remoteRecorded: '已提交',
      remoteAtCall: '调用时状态',
      remoteTotal: '任务数',
      remoteElapsed: '用时',
      updateAvailable: '新版本',
      updateRequired: '需要更新',
      updateDownloading: '下载中',
      updatePreparing: '准备中',
      updateRestart: '安装并重启',
      updateRestarting: '正在重启',
      updateConfirming: '正在确认',
      updateCheckTray: '请查看托盘',
      updateReady: '待重启',
      updateReopen: '关闭并重新打开 Auriga DSH 以安装更新',
      updateFailed: '更新失败，点击重试',
      updateRetry: '重试更新',
      loginOtherWindow:
        '\u5df2\u5728\u5176\u4ed6\u7a97\u53e3\u767b\u5f55\u4e2d',
      loginWindowUnsupported:
        '\u5f53\u524d\u6d4f\u89c8\u5668\u4e0d\u652f\u6301\u5b89\u5168\u7684\u591a\u7a97\u53e3\u767b\u5f55\uff0c\u8bf7\u4f7f\u7528\u6258\u76d8\u5907\u7528\u767b\u5f55',
      panel: NAV_NAME,
      loading: '正在加载…',
      failed: '加载失败',
      retry: '重试',
      refresh: '刷新状态',
      authRequired: '需要重新登录平台',
      dismiss: '关闭',
      entryHelpTitle: '工作区仍未连上',
      entryHelpText:
        '入口检查已结束。如果仍在重连，请先复制未发送的草稿。成员从门户选择“进入工作台”，维护人员从管理台选择“打开管理界面”。新窗口连上后再关闭本页。',
      connection: '总部连接',
      tools: '工具',
      about: '关于',
      mode: '运行模式',
      standalone: '独立模式',
      connect: '连接模式',
      unconfigured: '尚未配置总部连接',
      connected: '平台已连接',
      disconnected: '平台连接暂不可用',
      endpoint: '本机通信端点',
      received: '已接受的消息',
      conversation: '在会话中使用 Team 工具',
      logout: '退出本机登录',
      connectHint:
        '接收消息会创建 DSH 会话。退出平台后，已启动的任务继续运行。',
      packageHint: '当前界面随插件安装包提供。尚未接通总部认证与资源服务。',
      uiSource: '界面来源',
      package: '插件安装包',
      protocol: '协议版本',
      pluginVersion: '插件版本',
      panelVersion: '界面版本',
      deployment: '默认部署位置',
      notWired: '尚未接入',
      toolsHint: '新建工具的默认部署位置将在工具创建能力接入后提供。',
      security: '账号、认证与安全',
      securityHint:
        '账号资料、认证关联、安全与协作偏好尚未接入 Auriga DSH 设置；需迁移原有功能。',
      auth: '登录状态已失效，请重新登录后重试。',
      forbidden: '没有读取客户端状态的权限。',
      missing: '当前宿主无法提供 Auriga 客户端状态。',
      unsupported: '协议不受支持，请升级插件。',
      verification: '界面清单验证未通过，请检查受信发行配置。',
      panelReload:
        '无法确认本页已加载的资源面板与当前发行清单一致。请保存工作后刷新页面。',
      reloadPage: '刷新页面',
      unavailable: '暂时无法加载，请稍后重试。',
      inbox: '邮件',
      consent: '首联授权',
      consentMissing: '首联授权尚未接入当前宿主。',
      external: '外部消息',
      previewHint: '仅供预览，不会发送给模型。允许建立对话不代表允许自动执行。',
      onceHint:
        '允许本次仅可使用一次；中断、超时或失败后也不能重复使用，请重新发起请求。',
      cooldownHint:
        '此来源处于拒绝冷却期，请等待冷却结束后再允许；不会自动重试批准，也不会保存未来允许规则。',
      verified: '经核实的来源（DSH / 用户）',
      conversationLayer: '建立对话',
      executionLayer: '自动执行',
      allow_once: '允许本次',
      allow_source: '总是允许',
      deny: '拒绝',
      block: '屏蔽',
      source_node: '此 DSH',
      source_user: '此用户的所有 DSH',
      scope: '持续规则范围',
      chooseScope: '请选择范围',
      ask_each: '每次询问（推荐）',
      ask_eachHint: '每次首联都需确认',
      same_org: '同组织自动允许',
      same_orgHint: '同组织来源自动放行',
      allowlist: '仅白名单自动允许',
      allowlistHint: '仅名单内来源自动放行',
      deny_all: '全部拒绝',
      deny_allHint: '拒绝全部首联请求',
      conversationLayerHint: '是否允许对方建立对话',
      executionLayerHint: '是否允许自动执行工具',
      defaultPolicy: '默认授权策略',
      allowLists: '授权名单',
      listOpen: '查看',
      listCount: '项',
      locked: '由组织政策锁定，来源版本：',
      persistent: '总是允许名单',
      blocked: '屏蔽名单',
      revoke: '撤销',
      empty: '暂无待处理请求',
      noRules: '暂无规则',
      revokeHint: '撤销后重新核权；已执行的动作无法撤回，拒绝冷却仍然有效。',
      listSearch: '搜索名单',
      tab_overview: '首页',
      tab_market: '资源市场',
      tab_market_short: '市场',
      tab_mine: '我的资源',
      tab_mine_short: '资源',
      nativeInventory: '本机资源',
      nativePlugins: '插件',
      nativeSkills: '技能',
      nativeRefresh: '刷新',
      nativeEnabled: '已启用',
      nativeDisabled: '已停用',
      nativeLoading: '正在读取本机资源…',
      nativeUnavailable: '未能读取本机资源，请重试。',
      nativeStale: '刷新失败，仍显示上次读取的本机资源。',
      nativePartial: '部分本机资源状态暂时无法确认。',
      nativeEmpty: '未发现已安装的资源。',
      platformManagementOffline: '平台资源暂不可用，当前仅显示本机资源。',
      tab_team: 'Team 工具',
      tab_team_short: '团队',
      tab_inbox: '邮件',
      tab_settings: '设置',
      gotoSettings: '前往设置',
      tab_appearance: '主题',
      tab_memwiki: '记忆',
      appearanceUnavailable: '主题暂不可用。',
      appearanceEnabled: '使用 Auriga 主题',
      nav_expand: '展开导航',
      nav_collapse: '收起导航',
      nav_label: 'Auriga 导航',
      signedOut: '未登录',
      localIdentity: '本机身份',
      uacMethod: 'UAC 扫码',
      uacPrompt: '使用公司 App 扫码登录本机，平台断开时也可登录。',
      uacStart: '获取二维码',
      uacRetry: '重新获取二维码',
      uacQr: '本机登录二维码',
      uac_waiting: '请扫码登录',
      uac_scanned: '已扫码，请在手机上确认',
      uac_verifying: '正在校验登录',
      uac_authenticated: '登录成功',
      uac_expired: '二维码已过期，请重新获取',
      uac_denied: '本次登录已被拒绝',
      uac_rejected: '登录未通过校验',
      uac_unavailable: '公司登录服务暂不可用，请稍后重试',
      uacSsoAppBound: '当前浏览器不支持静默 SSO，请直接扫码登录。',
      uacSsoUnreadable:
        '浏览器凭据库暂不可读（可能被占用）。可关闭浏览器后重启 Auriga，或直接扫码登录。',
      uacDestinationRejected:
        '公司登录地址与受控配置不一致，请管理员核对地址清单及 DNS 后重试。',
      uacDnsUnavailable: '公司登录域名暂时无法解析，请检查公司网络后重试。',
      uacSsoRejected: '浏览器登录凭据已失效，请扫码重新登录。',
      uac_cancelled: '已取消登录',
      uac_failed: '登录失败，请重新获取二维码',
      uacValidity: '剩余有效期',
      uacWarning: '请仅为本人扫码，不要转发二维码或共享屏幕。',
      uacExpiredRescan: '登录已失效，请重新扫码。',
      uacUnavailable: '暂时无法完成操作，请稍后重试。',
      uacConfigInvalid: '本机扫码配置不完整或无效，请联系管理员检查配置。',
      uacStorageUnavailable: '本机身份存储不可用，请联系管理员。',
      uacOwnerDomain:
        '本机工号绑定与当前企业登录配置不一致，请联系管理员核对。',
      uacSignedIn: '已登录本机',
      uacLocalHint:
        '本机身份只用于本机 DSH；资源市场、Team 工具等平台功能仍需登录平台。',
      uacLogout: '退出本机登录',
      ownerBound: '本机已绑定工号，只允许该工号登录。',
      ownerMismatch: '工号与本机绑定的主人不一致',
      empNo: '工号',
      department: '部门',
      uacTab: '公司扫码登录',
      teamTab: '团队账号登录',
      loginModalTitle: '登录 Auriga DSH',
      switchToTeamLogin: '使用团队账号登录',
      switchToUacLogin: '使用公司扫码登录',
      otherLoginMethods: '其他登录方式',
      skipLocalDsh: '暂不登录',
      uacRefresh: '点击刷新',
      launcherSettings: '设置',
      launcherSignIn: '未登录',
      launcherUnknown: '身份状态未知',
      launcherLocal: '本地身份已登录',
      launcherLocalSignedOut: '本地身份未登录',
      launcherLocalUnknown: '本地身份状态未知',
      launcherLocalUnconfigured: '本地身份未配置',
      launcherPlatform: '平台已连接',
      launcherPlatformSignedIn: '平台已登录，连接不可用',
      launcherPlatformUnknown: '平台状态未知',
      launcherPlatformOffline: '平台未连接',
      loginEntryUnavailable: '登录界面暂未就绪，请在设置中重试。',
      launcherSignOut: '退出登录',
      launcherSignOutFailed: '退出登录失败，请重试。',
      launcherMore: '更多',
      launcherSignedIn: '已登录',
      cloudEntryLabel: '访问入口',
      cloudEntryAdmin: '管理台维护',
      cloudEntryPortal: '门户用户',
      sharingTitle: '多用户',
      sharingOff: '未开启',
      sharingOn: '已开启',
      sharingCount: '授权人数',
      sharingAll: '所有用户',
      sharingNetwork: '消息网络已暂停',
      sharingUnconfirmed: '暂停状态待确认，请重试开启多用户或重启客户端。',
      sharingAssigned: '开启前请先撤销个人授权。',
      sharingCheck: '请在管理台确认变更。',
      sharingEnable: '开启多用户',
      sharingDisable: '关闭多用户',
      sharingResume: '恢复消息网络',
      sharingAccess: '门户访问',
      sharingFailed: '无法读取多用户设置，请刷新重试。',
      sharingUnsupported: '当前版本不支持多用户，请更新客户端与网关。',
      portalCatalogLabel: '个人市场',
      portalCatalogAccess: '使用门户身份',
      cloudBackAdmin: '返回管理台',
      cloudBackPortal: '返回门户',
      cloudRestart: '重启我的 DSH',
      cloudRestartNow: '立即重启',
      cloudRestartLater: '稍后重启',
      cloudRestartPending: '插件更改需要重启 DSH 才能生效。',
      cloudRestartCheck: '正在检查重启权限…',
      cloudRestartMember:
        '只会重启你在这台共享 Agent 上的 DSH，其他成员不受影响。你的连接会断开，正在运行的任务会中断。请先保存工作。确认重启吗？',
      cloudRestartPersonal:
        '将重启你的独享 DSH。当前连接会断开，正在运行的任务会中断。请先保存工作。确认重启吗？',
      cloudRestartBusy: '正在重启 DSH，请稍候…',
      cloudRestartReconnect: '正在重新连接 DSH，连接成功后页面会自动刷新…',
      cloudRestartUnavailable:
        '暂时无法重启。请从门户重新进入，若仍不可用，请联系管理员检查云端版本和权限。',
      cloudRestartUnknown:
        '未能确认重启结果。请从门户重新进入并检查插件状态，再决定是否重试。',
      cloudRestartReconnectFailed:
        '重启请求已完成，自动重连失败。请稍后刷新页面或从门户重新进入。',
      cloudRestartClose: '关闭提示',
      launcherMenu: '账号与设置菜单',
      loginTime: '登录时间',
      revalidation: '定期复验',
      revalidationOk: '正常',
      revalidationRetrying: '复验暂不可达，正在重试',
      platformMismatch:
        '平台账号与本机 UAC 工号不一致，请退出平台并用本人账号登录。',
      platformMatched: '平台账号和本机 UAC 工号一致。',
      platformLogout: '退出平台',
      reference: '关联编号',
      cancel: '取消',
      platformCard: '平台连接',
      platform_unconfigured: '未配置平台',
      platform_authenticating: '正在登录平台',
      platform_unreachable: '平台不可达',
      platform_recovering: '平台不可达，正在自动恢复',
      platform_reauth: '平台登录已过期',
      platform_clockSkew: '系统时间偏差',
      platform_signedOut: '未登录平台',
      platform_connected: '平台已连接',
      platform_degraded: '已登录，平台连接不可用',
      platformHint_unconfigured: '在“设置”中填写团队平台地址后即可登录平台。',
      platformHint_authenticating: '请完成当前登录和设备确认。',
      platformHint_unreachable: '本机 DSH 照常可用；网络恢复后可重新连接。',
      platformHint_recovering: '正在使用已有身份恢复平台连接。',
      platformHint_reauth: '请重新登录平台；本机 DSH 和已有任务不受影响。',
      platformHint_signedOut: '登录平台后可使用资源市场、Team 工具和云端互通。',
      platformHint_connected: '平台认证有效，可使用已获授权的平台资源。',
      platformHint_degraded: '平台登录信息已保留，请检查平台连接或稍后重试。',
      platformHint_brokerUnavailable:
        '本机平台认证服务未就绪（请查看系统托盘的平台状态提示，可能是本地凭据目录权限受限或安全软件拦截）。本机 DSH 仍可正常使用。',
      platformHint_accessDisabled:
        '平台已停用此登录来源或成员。请联系团队管理员。',
      loginBrowserHint: '请在系统浏览器完成本站登录，并核对当前设备的用户码。',
      loginLinking: '正在连接平台，请稍候。',
      automaticPlatformLink: '正在自动连接平台…',
      loginRateLimited: '平台请求过于频繁，请稍后再试。',
      loginProofBackoff: '平台暂不可达，稍后将自动重试身份验证。',
      loginProofRequired:
        '平台无法验证本机身份。可以重试，或请管理员核对平台配置。',
      loginClockSkew:
        '本机系统时间与云平台时间偏差过大，请同步系统时间后重新登录。',
      loginPlatformFailed: '平台连接需要重试',
      retryLocalUac: '用本机身份重新连接平台',
      homeTitle: '探索未至之境',
      homeTagline: '连接智能，拓展无限可能。',
      overviewLocal: '本地登录',
      overviewCloud: '云平台',
      marketWelcome: '发现团队共享资源',
      marketIntro: '连接云平台后即可安装插件和技能。本机资源仍可使用。',
      mailWelcome: '收发团队邮件',
      mailIntro: '连接云平台，查看来信、回复邮件和处理待办。',
      teamWelcome: 'Team 群聊暂未开放',
      teamIntro: '未来可在同一个会话中与多位团队成员协作。',
      teamMail: '前往邮件',
      cloudOff: '云平台未连接',
      cloudUnknown: '云平台状态未知',
      cloudOn: '云平台已连接',
      cloudBusy: '正在重新连接…',
      cloudFailed: '未能重新连接，请检查平台设置或稍后重试。',
      cloudVerify: '验证身份',
      cloudConfigure: '请先在设置中填写平台地址。',
      hostedCatalogUnavailable:
        '此工作区暂时无法访问平台资源。请从原入口重新进入，仍无法使用时请联系管理员。',

      completePlatformStep: '完成平台验证',
      overviewTeam: 'Team',
      overviewTeamPlaceholder: '暂未开放',
      overviewNetwork: '消息网络',
      overviewStatusOn: '已登录',
      overviewStatusOff: '未登录',
      overviewCloudOff: '未连接',
      overviewNetworkOn: '就绪',
      overviewNetworkOff: '未就绪',
      overviewNetworkPaused: '已暂停',
      overviewNetworkUnknown: '待确认',
      overviewMessagingStarting: '正在准备收发',
      overviewMessagingRecovering: '正在恢复收发',
      overviewMessagingUnavailable: '收发异常',
      overviewLocalOnly: '本地功能仍可用，部分云平台功能暂不可用。',
      loginDetails: '错误详情',
      loginCompare: '请核对门户预填的确认码与此处一致，仅确认自己发起的登录：',
      loginRejected: '平台拒绝了登录请求，请联系管理员检查客户端配置。',
      loginBadCredentials: '口令或验证码错误，请重试。',
      loginMethods: '扫码或使用团队账号登录平台。',
      platformLogin: '登录平台',
      platformInlineLogin: '扫码或团队账号登录',
      configurePlatform: '配置平台地址',
      reconnect: '重新连接',
      loginDone: '平台登录成功。',
      loginExpired: '设备登录已过期，请重新登录。',
      loginUnreachable: '暂时无法连接平台，请稍后重试。',
      loginCancelled: '已取消平台登录。',
      loginDenied: '登录已拒绝，可重新登录。',
      identityLabel: '成员',
      platformNeeded: '此功能需要平台身份。请先在“设置”登录平台或检查连接。',
    };
    const en = {
      remoteAgents: 'Remote agents',
      remoteCopy: 'Copy',
      remoteCopied: 'Copied',
      remoteCode: 'Code',
      remoteWrap: 'Wrap',
      remoteUnwrap: 'Unwrap',
      remoteFootnotes: 'Footnotes',
      remoteInfo: 'Connection details',
      remoteSeenOnline: 'Last seen online',
      remoteSeenOffline: 'Last seen offline',
      remoteProfile: 'Self-reported',
      remoteLoad: 'Last active tasks',
      remotePreview: 'Preview',
      remoteUpdating: 'Waiting for updates',
      remoteWork: 'Remote work',
      remoteConfirm: 'Request sent, awaiting confirmation',

      agentsTitle: 'Subagents',
      localAgents: 'Local agents',
      agentIdle: 'Idle',
      agentUnavailable: 'Unavailable',
      remoteProgress: 'Progress',
      remoteQuestion: 'Awaiting reply',
      remoteAsk: 'Ask for input',
      remoteAnswer: 'Send reply',
      remoteContinue: 'Continue',
      remoteContinueHint: 'Send the next message to this remote agent',
      remoteSteer: 'Steer',
      remoteReplyHint: 'Answer the remote agent’s question',
      remoteSteerHint: 'Add instructions to this running task',
      agentLocalHint: 'Send instructions to the local subagent',
      remoteSteered: 'Instructions submitted',
      remoteAnswered: 'Reply submitted',
      remoteAskAnswered: 'Answered',
      remoteAskUnanswered: 'No answer received',
      remoteDownloaded: 'Downloaded',
      remoteTextLimit: 'Shorten your message before sending.',
      remoteSendError:
        'Delivery unconfirmed. Check progress before sending again.',
      remoteReason: 'Reason',
      remoteDenied: 'Contact declined',
      remoteOffline: 'Target device unavailable',
      remoteUnauthorized: 'You do not have permission for this action',
      remoteQuota: 'Usage limit reached',
      remoteModel: 'Model request failed',
      remoteModelRoute:
        'Model request returned 404. Check the model and service route.',
      remoteWorkspace: 'Workspace unavailable',
      remoteOutput: 'The final answer was empty or too long',
      remoteUnknownHint: 'Waiting for confirmation. Do not resubmit the task.',
      remoteAttach: 'Attach file',
      remoteDownload: 'Download',
      remoteDownloadError: 'Download failed. Refresh the task and try again.',
      remoteContactPending: 'Waiting for a remote session',
      remoteOverload: 'Recipient busy',
      remoteConflict: 'Task or session state changed',
      remoteRegistration: 'Local session not ready',
      remoteProtocol: 'Incompatible message format or protocol',
      remoteSubmission: 'Task submission failed',
      remoteModelOffline: 'Model unavailable',
      remoteModelBlocked: 'Model request denied',
      remoteModelLimit: 'Model usage limit reached',
      remoteMixedInput:
        'Other input in this turn prevents sharing a separate result',
      remoteTask: 'Remote task',
      remoteRequest: 'Delegate a remote task',
      remoteList: 'List remote tasks',
      remoteGet: 'Read remote result',
      remoteStop: 'Request stop',
      remoteIncoming: 'Incoming task',
      remoteRound: 'Round',
      remoteError: 'Remote tasks are unavailable. Try again.',
      remoteStopError: 'Stop request unconfirmed. Refresh the status first.',
      remoteResult: 'Remote reply',
      remoteInspect: 'Inspect call',
      remoteEmpty: 'No remote tasks in this session',
      remoteSending: 'Sending',
      remoteWaiting: 'Awaiting receipt',
      remoteAccepted: 'Received',
      remoteRunning: 'Running',
      remoteStopping: 'Stopping',
      remoteCancelled: 'Stopped',
      remoteCompleted: 'Completed',
      remoteFailed: 'Failed',
      remoteUnknown: 'Outcome unknown',
      remoteErrorCall: 'Call failed',
      remoteRecorded: 'Submitted',
      remoteAtCall: 'Status at invocation',
      remoteTotal: 'Tasks',
      remoteElapsed: 'Elapsed',
      updateAvailable: 'New version',
      updateRequired: 'Update required',
      updateDownloading: 'Downloading',
      updatePreparing: 'Preparing',
      updateRestart: 'Install and restart',
      updateRestarting: 'Restarting',
      updateConfirming: 'Checking restart',
      updateCheckTray: 'Check the tray',
      updateReady: 'Restart pending',
      updateReopen: 'Close and reopen Auriga DSH to install the update',
      updateFailed: 'Update failed. Click to retry',
      updateRetry: 'Retry update',
      loginOtherWindow: 'Sign-in is active in another window',
      loginWindowUnsupported:
        'This browser cannot coordinate sign-in windows. Use browser sign-in from the tray.',
      panel: NAV_NAME,
      loading: 'Loading…',
      failed: 'Failed to load',
      retry: 'Retry',
      refresh: 'Refresh status',
      authRequired: 'Platform sign-in required',
      dismiss: 'Dismiss',
      entryHelpTitle: 'Workspace still disconnected',
      entryHelpText:
        'Entry checks have stopped. If reconnecting continues, copy unsent drafts first. Members can reopen the workspace from the portal. Maintainers can reopen it from the admin console. Close this tab once the new one connects.',
      connection: 'Headquarters connection',
      tools: 'Tools',
      about: 'About',
      mode: 'Runtime mode',
      standalone: 'Standalone',
      connect: 'Connect',
      unconfigured: 'Headquarters connection is not configured',
      connected: 'Platform connected',
      disconnected: 'Platform connection unavailable',
      endpoint: 'Local communication endpoint',
      received: 'Accepted messages',
      conversation: 'Use Team tools in a conversation',
      logout: 'Sign out locally',
      connectHint:
        'Incoming messages create DSH sessions. Existing tasks continue after you sign out of the platform.',
      packageHint:
        'This UI ships with the plugin package. Headquarters authentication and resource services are not connected yet.',
      uiSource: 'UI source',
      package: 'Plugin package',
      protocol: 'Protocol version',
      pluginVersion: 'Plugin version',
      panelVersion: 'UI version',
      deployment: 'Default deployment location',
      notWired: 'Not connected yet',
      toolsHint:
        'The default deployment location will be available when tool creation is connected.',
      security: 'Account, authentication and security',
      securityHint:
        'Account details, identity linking, security and collaboration preferences still require migration into Auriga DSH settings.',
      auth: 'Your sign-in has expired. Sign in again and retry.',
      forbidden: 'You do not have permission to read client status.',
      missing: 'Auriga client status is unavailable on this host.',
      unsupported: 'Unsupported protocol. Upgrade the plugin.',
      verification:
        'UI manifest verification failed. Check the trusted release configuration.',
      panelReload:
        'The loaded resources panel could not be matched to the current release. Save your work and reload the page.',
      reloadPage: 'Reload page',
      unavailable: 'Temporarily unavailable. Try again later.',
      inbox: 'Mail',
      consent: 'First-contact authorization',
      consentMissing:
        'First-contact authorization is not connected to this host.',
      external: 'External message',
      previewHint:
        'Preview only; never sent to a model. Opening a conversation does not permit automatic execution.',
      onceHint:
        'An allow-once permission can be used only once. Interruption, timeout or failure does not restore it; submit a new request.',
      cooldownHint:
        'This source is in a rejection cooldown; wait until it ends before allowing. Approval is never retried automatically and no future allow rule is saved.',
      verified: 'Verified source (DSH / user)',
      conversationLayer: 'Open conversation',
      executionLayer: 'Automatic execution',
      allow_once: 'Allow once',
      allow_source: 'Always allow',
      deny: 'Deny',
      block: 'Block',
      source_node: 'This DSH',
      source_user: 'All DSH nodes of this user',
      scope: 'Persistent rule scope',
      chooseScope: 'Choose a scope',
      ask_each: 'Ask each time (recommended)',
      ask_eachHint: 'Confirm every first contact',
      same_org: 'Automatically allow same organization',
      same_orgHint: 'Auto-allow sources from the same organization',
      allowlist: 'Automatically allow listed sources only',
      allowlistHint: 'Auto-allow listed sources only',
      deny_all: 'Deny all',
      deny_allHint: 'Deny every first-contact request',
      conversationLayerHint: 'Whether peers may open a conversation',
      executionLayerHint: 'Whether automatic tool execution is allowed',
      defaultPolicy: 'Default authorization policy',
      allowLists: 'Authorization lists',
      listOpen: 'View',
      listCount: 'items',
      locked: 'Locked by organization policy, source revision: ',
      persistent: 'Always-allow list',
      blocked: 'Block list',
      revoke: 'Revoke',
      empty: 'No pending requests',
      noRules: 'No rules',
      revokeHint:
        'Revocation requires authorization again. Completed actions cannot be undone; rejection cooldowns remain active.',
      listSearch: 'Search list',
      tab_overview: 'Home',
      tab_market: 'Marketplace',
      tab_market_short: 'Market',
      tab_mine: 'My resources',
      tab_mine_short: 'Library',
      nativeInventory: 'Local resources',
      nativePlugins: 'Plugins',
      nativeSkills: 'Skills',
      nativeRefresh: 'Refresh',
      nativeEnabled: 'Enabled',
      nativeDisabled: 'Disabled',
      nativeLoading: 'Reading local resources…',
      nativeUnavailable: 'Could not read local resources. Try again.',
      nativeStale: 'Refresh failed. Showing the last local inventory.',
      nativePartial: 'Some local resource states could not be confirmed.',
      nativeEmpty: 'No installed resources found.',
      platformManagementOffline:
        'Platform resources are unavailable. Showing local resources only.',
      tab_team: 'Team tools',
      tab_team_short: 'Team',
      tab_inbox: 'Mail',
      tab_settings: 'Settings',
      gotoSettings: 'Go to Settings',
      tab_appearance: 'Theme',
      tab_memwiki: 'Memory',
      appearanceUnavailable: 'Theme settings are unavailable.',
      appearanceEnabled: 'Use Auriga theme',
      nav_expand: 'Expand navigation',
      nav_collapse: 'Collapse navigation',
      nav_label: 'Auriga navigation',
      signedOut: 'Signed out',
      localIdentity: 'Local identity',
      uacMethod: 'UAC scan',
      uacPrompt:
        'Scan with the company app to sign in locally, even when the platform is offline.',
      uacStart: 'Get QR code',
      uacRetry: 'New QR code',
      uacQr: 'Local sign-in QR code',
      uac_waiting: 'Scan to sign in',
      uac_scanned: 'Scanned. Confirm on your phone',
      uac_verifying: 'Verifying sign-in',
      uac_authenticated: 'Signed in',
      uac_expired: 'QR code expired. Request a new code.',
      uac_denied: 'Sign-in was denied',
      uac_rejected: 'Sign-in did not pass verification',
      uac_unavailable: 'Company sign-in is unavailable. Try again later.',
      uacSsoAppBound:
        'This browser does not support silent SSO. Scan the QR code to sign in.',
      uacSsoUnreadable:
        'The browser credential store cannot be read and may be locked. Close the browser and restart Auriga, or scan the QR code.',
      uacDestinationRejected:
        'The company sign-in address does not match the approved configuration. Ask an administrator to check the address list and DNS.',
      uacDnsUnavailable:
        'The company sign-in hostname cannot be resolved. Check the company network and retry.',
      uacSsoRejected:
        'The browser sign-in has expired. Scan the QR code to sign in again.',
      uac_cancelled: 'Sign-in cancelled',
      uac_failed: 'Sign-in failed. Request a new code.',
      uacValidity: 'Expires in',
      uacWarning:
        'Scan only for yourself. Do not share this code or your screen.',
      uacExpiredRescan: 'Your sign-in expired. Scan again.',
      uacUnavailable: 'Temporarily unavailable. Try again later.',
      uacConfigInvalid:
        'Local QR sign-in configuration is invalid. Contact your administrator.',
      uacStorageUnavailable:
        'Local identity storage is unavailable. Contact your administrator.',
      uacOwnerDomain:
        'The local owner binding does not match this organization’s sign-in configuration. Contact your administrator.',
      uacSignedIn: 'Signed in locally',
      uacLocalHint:
        'The local identity applies only to this DSH. Marketplace, Team tools and other platform features still require platform sign-in.',
      uacLogout: 'Sign out locally',
      ownerBound:
        'This device is bound to its owner; only that employee can sign in.',
      ownerMismatch: 'Employee does not match the bound owner',
      empNo: 'Employee no.',
      department: 'Department',
      uacTab: 'Company QR sign-in',
      teamTab: 'Team account',
      loginModalTitle: 'Sign in to Auriga DSH',
      switchToTeamLogin: 'Sign in with team account',
      switchToUacLogin: 'Use company QR sign-in',
      otherLoginMethods: 'Other sign-in methods',
      skipLocalDsh: 'Not now',
      uacRefresh: 'Tap to refresh',
      launcherSettings: 'Settings',
      launcherSignIn: 'Signed out',
      launcherUnknown: 'Identity status unknown',
      launcherLocal: 'Local identity signed in',
      launcherLocalSignedOut: 'Local identity signed out',
      launcherLocalUnknown: 'Local identity status unknown',
      launcherLocalUnconfigured: 'Local identity not configured',
      launcherPlatform: 'Platform connected',
      launcherPlatformSignedIn: 'Platform signed in, connection unavailable',
      launcherPlatformUnknown: 'Platform status unknown',
      launcherPlatformOffline: 'Platform disconnected',
      loginEntryUnavailable: 'Sign-in is not ready. Retry from Settings.',
      launcherSignOut: 'Sign out',
      launcherSignOutFailed: 'Could not sign out. Try again.',
      launcherMore: 'More',
      launcherSignedIn: 'Signed in',
      cloudEntryLabel: 'Access',
      cloudEntryAdmin: 'Maintenance',
      cloudEntryPortal: 'Portal user',
      sharingTitle: 'Team access',
      sharingOff: 'Off',
      sharingOn: 'On',
      sharingCount: 'Members',
      sharingAll: 'All users',
      sharingNetwork: 'Messaging paused',
      sharingUnconfirmed:
        'The messaging stop is unconfirmed. Retry enabling team access or restart the client.',
      sharingAssigned: 'Revoke personal access before sharing.',
      sharingCheck: 'Confirm changes in the admin console.',
      sharingEnable: 'Enable team access',
      sharingDisable: 'Disable team access',
      sharingResume: 'Resume messaging',
      sharingAccess: 'Portal access',
      sharingFailed: 'Could not load team settings. Refresh to try again.',
      sharingUnsupported: 'Update the client and gateway to use team access.',
      portalCatalogLabel: 'Personal market',
      portalCatalogAccess: 'Using portal identity',
      cloudBackAdmin: 'Back to admin',
      cloudBackPortal: 'Back to portal',
      cloudRestart: 'Restart my DSH',
      cloudRestartNow: 'Restart now',
      cloudRestartLater: 'Restart later',
      cloudRestartPending: 'Restart DSH to apply plugin changes.',
      cloudRestartCheck: 'Checking restart permissions…',
      cloudRestartMember:
        'Only your DSH on this shared agent will restart. Other members are unaffected. Your connections will close and running tasks will stop. Save your work first. Restart now?',
      cloudRestartPersonal:
        'Your dedicated DSH will restart. Connections will close and running tasks will stop. Save your work first. Restart now?',
      cloudRestartBusy: 'Restarting DSH…',
      cloudRestartReconnect:
        'Reconnecting to DSH. The page will refresh automatically…',
      cloudRestartUnavailable:
        'Restart unavailable. Reopen from the portal. If this continues, ask an administrator to check the cloud version and access.',
      cloudRestartUnknown:
        'Restart outcome unknown. Reopen from the portal and check your plugins before retrying.',
      cloudRestartReconnectFailed:
        'Restart completed but reconnection failed. Refresh later or reopen from the portal.',
      cloudRestartClose: 'Dismiss',
      launcherMenu: 'Account and settings menu',
      loginTime: 'Signed in',
      revalidation: 'Revalidation',
      revalidationOk: 'OK',
      revalidationRetrying: 'Revalidation unreachable; retrying',
      platformMismatch:
        'The platform account differs from the local UAC employee. Sign out of the platform and sign in with your own account.',
      platformMatched: 'The platform account and local UAC employee match.',
      platformLogout: 'Sign out of the platform',
      reference: 'Reference',
      cancel: 'Cancel',
      platformCard: 'Platform connection',
      platform_unconfigured: 'Platform not configured',
      platform_authenticating: 'Signing in to platform',
      platform_unreachable: 'Platform unreachable',
      platform_recovering: 'Platform unreachable; reconnecting',
      platform_reauth: 'Platform sign-in expired',
      platform_clockSkew: 'System clock out of sync',
      platform_signedOut: 'Not signed in to platform',
      platform_connected: 'Platform connected',
      platform_degraded: 'Signed in; platform connection unavailable',
      platformHint_unconfigured:
        'Enter your team platform address in Settings, then sign in.',
      platformHint_authenticating:
        'Complete this sign-in and device confirmation.',
      platformHint_unreachable:
        'Local DSH keeps working. Reconnect when the network returns.',
      platformHint_recovering: 'Reconnecting with the existing identity.',
      platformHint_reauth:
        'Sign in to the platform again. Local DSH and running tasks are unaffected.',
      platformHint_signedOut:
        'Sign in to use Marketplace, Team tools and cloud interop.',
      platformHint_connected:
        'Platform authentication is valid. Authorized platform resources are available.',
      platformHint_degraded:
        'Platform sign-in is retained. Check the platform connection or retry shortly.',
      platformHint_brokerUnavailable:
        'Local platform sign-in service is unavailable (check the system tray status for permission or security software issues). Local DSH remains available.',
      platformHint_accessDisabled:
        'The platform disabled this member or sign-in method. Contact your team administrator.',
      loginLinking: 'Connecting to the platform. Please wait.',
      automaticPlatformLink: 'Connecting to the platform automatically…',
      loginRateLimited: 'Too many platform requests. Please try later.',
      loginProofBackoff:
        'Platform verification will retry automatically after a delay.',
      loginProofRequired:
        'The platform could not verify your local identity. Try again or ask your administrator to check the platform configuration.',
      loginClockSkew:
        'This device clock is too far out of sync with the platform. Sync your system time and sign in again.',
      loginPlatformFailed: 'Platform connection needs attention',
      retryLocalUac: 'Reconnect with local identity',
      homeTitle: 'Explore the uncharted',
      homeTagline: 'Connect intelligence. Expand what’s possible.',
      overviewLocal: 'Local sign-in',
      overviewCloud: 'Cloud platform',
      marketWelcome: 'Discover shared resources',
      marketIntro:
        'Connect to install plugins and skills. Local resources remain available.',
      mailWelcome: 'Team mail',
      mailIntro: 'Connect to read messages, reply and manage to-dos.',
      teamWelcome: 'Team chat is not available yet',
      teamIntro:
        'Collaborate with multiple team members in one conversation when this feature becomes available.',
      teamMail: 'Open mail',
      cloudOff: 'Cloud disconnected',
      cloudUnknown: 'Cloud status unknown',
      cloudOn: 'Cloud connected',
      cloudBusy: 'Reconnecting…',
      cloudFailed: 'Could not reconnect. Check platform settings or try again.',
      cloudVerify: 'Verify identity',
      cloudConfigure: 'Enter your platform address in Settings first.',
      hostedCatalogUnavailable:
        'Platform resources are unavailable in this workspace. Reopen it from the original entry. If the problem persists, contact your administrator.',

      completePlatformStep: 'Complete platform verification',
      overviewTeam: 'Team',
      overviewTeamPlaceholder: 'Not available yet',
      overviewNetwork: 'Message network',
      overviewStatusOn: 'Signed in',
      overviewStatusOff: 'Signed out',
      overviewCloudOff: 'Disconnected',
      overviewNetworkOn: 'Ready',
      overviewNetworkOff: 'Not ready',
      overviewNetworkPaused: 'Paused',
      overviewNetworkUnknown: 'Unconfirmed',
      overviewMessagingStarting: 'Starting messaging',
      overviewMessagingRecovering: 'Restoring messaging',
      overviewMessagingUnavailable: 'Messaging unavailable',
      overviewLocalOnly:
        'Local features remain available; some cloud features are temporarily unavailable.',
      loginDetails: 'Error details',
      loginBrowserHint:
        'Finish sign-in in your system browser and compare the code for this device.',
      loginCompare:
        'Check that the portal confirmation code matches. Only approve a login you started:',
      loginRejected:
        'The platform rejected sign-in. Ask your administrator to check the client configuration.',
      loginBadCredentials:
        'Incorrect password or verification code. Try again.',
      loginMethods:
        'Sign in with your system browser, or scan a code or use a team account here.',
      platformLogin: 'Sign in to platform',
      platformBrowserLogin: 'Sign in with system browser',
      platformInlineLogin: 'Scan or team account',
      configurePlatform: 'Configure platform',
      reconnect: 'Reconnect',
      loginDone: 'Signed in to the platform.',
      loginExpired: 'Device sign-in expired. Sign in again.',
      loginUnreachable: 'Cannot reach the platform. Try again later.',
      loginCancelled: 'Platform sign-in cancelled.',
      loginDenied: 'Sign-in was denied. You can try again.',
      identityLabel: 'Member',
      platformNeeded:
        'This feature needs a platform identity. Sign in or check the connection in Settings.',
    };
    const css = `
.auriga-entry-help{position:fixed;z-index:1000;top:calc(env(safe-area-inset-top,0px) + 48px);right:16px;display:flex;align-items:flex-start;gap:12px;box-sizing:border-box;width:min(440px,calc(100vw - 32px));max-height:calc(100dvh - 76px);overflow:auto;padding:14px 16px;border:1px solid var(--dsw-alias-border-secondary,GrayText);border-inline-start:3px solid var(--dsw-alias-state-warn-primary,#d97706);border-radius:10px;box-shadow:0 4px 20px #0002;background:var(--dsw-alias-bg-layer-2,Canvas);color:var(--dsw-alias-text-primary,CanvasText);font:inherit;font-size:14px;line-height:1.5;overflow-wrap:anywhere;user-select:text;pointer-events:auto}
.auriga-entry-help p{margin:4px 0 0}
.auriga-entry-help button{flex:none;padding:5px 9px;border:1px solid currentColor;border-radius:6px;cursor:pointer;font:inherit;color:inherit;background:transparent}
:where(.auriga-shell,.auriga-login-modal,.auriga-launcher-root){--auriga-line:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 16%,var(--dsw-alias-bg-layer-1,Canvas));--auriga-line-strong:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 28%,var(--dsw-alias-bg-layer-1,Canvas));--auriga-radius-sm:6px;--auriga-radius-md:8px;--auriga-radius-lg:12px;--auriga-radius-xl:16px;--auriga-shadow-card:0 2px 10px rgba(0,0,0,.04);--auriga-shadow-float:0 12px 32px rgba(0,0,0,.14)}
.auriga-login-modal{box-sizing:border-box;pointer-events:auto;position:fixed;inset:0;margin:auto;z-index:1000;width:min(368px,calc(100vw - 32px));max-height:85vh;overflow:auto;padding:22px;border:1px solid var(--auriga-line);border-radius:16px;background:var(--dsw-alias-bg-layer-1,Canvas);color:var(--dsw-alias-label-primary,CanvasText);font:inherit;box-shadow:0 20px 48px rgba(0,0,0,.22),0 0 0 100vmax rgba(0,0,0,.42)}

.auriga-shell{box-sizing:border-box;color:var(--dsw-alias-label-primary,inherit);font:inherit;min-width:0}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh,.auriga-home-carousel-controls button){font:inherit;padding:5px 10px;border:1px solid var(--auriga-line);border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);cursor:pointer}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):hover,.auriga-tabs-fallback button:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):focus-visible,.auriga-nav-item:focus-visible,.auriga-nav-toggle:focus-visible,.auriga-settings-nav-item:focus-visible,.auriga-setting-icon-btn:focus-visible,.auriga-tabs-fallback button:focus-visible,.auriga-login-switch:focus-visible,.auriga-login-skip:focus-visible,.auriga-login-link:focus-visible,.auriga-login-close:focus-visible,.auriga-login-uac-refresh:focus-visible,.auriga-shell summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):disabled{opacity:.5;cursor:default}
.auriga-shell-status{padding:14px 0;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.auriga-settings{box-sizing:border-box;height:100%;min-height:0;padding:0;font-size:14px;line-height:1.5;display:flex;flex-direction:column;overflow:hidden}
.auriga-settings>h2{font-size:22px;font-weight:600;margin:0 0 8px;padding:16px 24px 0;flex:none}
.auriga-settings-shell{flex:1;min-height:0;display:flex;overflow:hidden}
.auriga-settings-nav{box-sizing:border-box;flex:none;width:188px;height:100%;overflow:auto;padding:12px 10px;border:0;border-inline-end:1px solid var(--auriga-line);background:transparent}
.auriga-settings-search{box-sizing:border-box;width:100%;height:32px;margin:0 0 12px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-md);background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12.5px;transition:border-color .15s ease,box-shadow .15s ease}
.auriga-settings-search:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,currentColor);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary,#1f6feb) 18%,transparent)}
.auriga-settings-nav-group{margin-bottom:16px}
.auriga-settings-nav-group-label{padding:4px 10px 8px;font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));text-transform:uppercase}
.auriga-settings-nav-item{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;height:36px;margin:0 0 2px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:13px;text-align:start;cursor:pointer}
.auriga-settings-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-settings-nav-item[aria-current=page]{background:var(--dsw-alias-interactive-bg-selected,var(--dsw-alias-bg-layer-2,transparent));color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit));font-weight:600}
.auriga-settings-nav-icon{flex:none;display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center}
.auriga-settings-nav-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.auriga-settings-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.auriga-settings-main-inner{flex:1;min-height:0;min-width:0;overflow:auto;padding:clamp(12px,3vw,32px);width:100%;box-sizing:border-box;margin:0}
.auriga-settings-notice{flex:none;margin:0;padding:10px clamp(12px,3vw,32px) 16px;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-settings-panel[hidden]{display:none}
.auriga-settings-page-title{margin:0 0 20px;font-size:22px;font-weight:600;line-height:1.3}
.auriga-settings-section{margin:0 0 24px}
.auriga-settings-section-title{margin:0 0 8px;font-size:14px;font-weight:600}
.auriga-settings-section-desc{margin:0 0 12px;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-settings-section-body{display:flex;flex-direction:column;gap:0}
.auriga-setting-row{display:flex;align-items:center;justify-content:space-between;gap:16px;box-sizing:border-box;min-height:44px;padding:0;border-bottom:1px solid var(--auriga-line)}
.auriga-setting-row.is-readonly{display:grid;grid-template-columns:minmax(96px,140px) minmax(0,1fr);align-items:center;column-gap:12px;min-height:44px}
.auriga-setting-row.is-readonly.has-copy{grid-template-columns:minmax(96px,140px) minmax(0,1fr) 28px}
.auriga-setting-row.is-status{display:grid;grid-template-columns:minmax(0,1fr) auto 80px;align-items:center;column-gap:16px;min-height:44px;padding:0;border-bottom:1px solid var(--auriga-line)}
.auriga-setting-row-stack{flex-direction:column;align-items:stretch;min-height:0}
.auriga-setting-row-meta{min-width:0;flex:1;display:flex;align-items:center;gap:10px}
.auriga-setting-row-icon{flex:none;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-row-copy{min-width:0;flex:1}
.auriga-setting-row-label{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-row.is-status .auriga-setting-row-label{color:var(--dsw-alias-label-primary,inherit);font-weight:500}
.auriga-setting-row-desc{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-setting-row-control{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0}
.auriga-setting-row-stack .auriga-setting-row-control{width:100%;justify-content:stretch}
.auriga-setting-row-status{min-width:0;display:flex;align-items:center;justify-content:flex-end}
.auriga-setting-row-action{display:flex;align-items:center;justify-content:flex-end;width:80px;min-width:80px}
.auriga-setting-row-action-slot{display:block;width:100%;min-height:28px}
.auriga-setting-row-action-slot.is-icon{width:28px;min-width:28px;min-height:28px}
.auriga-setting-row-actions{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.auriga-setting-input{box-sizing:border-box;width:100%;min-width:180px;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit}
.auriga-setting-textarea{height:auto;padding:8px 10px;resize:vertical}
.auriga-setting-filepicker{position:relative;display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.auriga-setting-filepicker-input{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
.auriga-setting-filepicker-trigger{box-sizing:border-box;display:inline-flex;align-items:center;min-width:0;flex:1;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit;text-align:start;cursor:pointer}
.auriga-setting-filepicker-trigger:disabled{opacity:.5;cursor:default}
.auriga-setting-filepicker-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-filepicker-placeholder{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-setting-filepicker-clear{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}
.auriga-setting-filepicker-clear:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-filepicker-clear:disabled{opacity:.5;cursor:default}
.auriga-network-info{display:flex;flex-direction:column;gap:0;min-width:0}
.auriga-network-info-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px;border-bottom:1px solid var(--auriga-line)}
.auriga-network-info-row:last-child{border-bottom:0}
.auriga-network-info-label{flex:none;font-size:13px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-network-info-value{min-width:0;flex:1;display:flex;align-items:center;justify-content:flex-end;gap:6px;font-size:14px;color:var(--dsw-alias-label-primary,inherit)}
.auriga-network-info-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:end}
.auriga-control-import-row{display:flex;align-items:center;gap:8px;min-width:0}
.auriga-control-import-row .auriga-setting-filepicker{flex:1}
.auriga-control-import-row .auriga-setting-action{flex:none;min-width:88px}
.auriga-setting-action,.auriga-settings a.auriga-setting-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:0;min-height:32px;padding:0 12px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;cursor:pointer;text-decoration:none}
.auriga-setting-action.has-icon{gap:6px}
.auriga-setting-action-icon{flex:none}
.auriga-setting-action.is-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit)}
.auriga-setting-action.is-danger{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit));border-color:var(--dsw-alias-state-error-primary,currentColor);background:transparent}
.auriga-setting-action.is-quiet{border-color:transparent;background:transparent;padding-inline:8px}
.auriga-setting-action.is-compact{min-height:28px;padding:0 10px;border-radius:6px;font-size:12px}
.auriga-setting-action.is-danger.is-compact{border-color:var(--auriga-line);color:var(--dsw-alias-label-secondary,inherit);background:transparent}
.auriga-setting-action.is-danger.is-compact:hover{border-color:var(--dsw-alias-state-error-primary,currentColor);color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit));background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-setting-action:disabled{opacity:.5;cursor:default}
.auriga-setting-icon-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}
.auriga-setting-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-icon-btn:disabled{opacity:.5;cursor:default}
.auriga-setting-icon-btn.is-success{color:var(--dsw-alias-state-success-primary,#5f8f6a)}
.auriga-setting-icon-btn.is-busy svg{animation:auriga-settings-spin .8s linear infinite}
@keyframes auriga-settings-spin{to{transform:rotate(360deg)}}
.auriga-setting-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.auriga-setting-status{margin:8px 0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-setting-status.is-error{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit))}
.auriga-setting-status.is-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,inherit))}
.auriga-status-indicator{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:2px 10px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 5%,transparent);font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-status-indicator.is-success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 12%,transparent)}
.auriga-status-indicator.is-warn,.auriga-status-indicator.is-processing{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent)}
.auriga-status-indicator.is-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 12%,transparent)}
.auriga-status-indicator-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,currentColor))}
.auriga-status-indicator-label{line-height:1.3}
.auriga-status-indicator.is-success{color:var(--dsw-alias-state-success-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-success .auriga-status-indicator-dot{background:var(--dsw-alias-state-success-primary,#5f8f6a)}
.auriga-status-indicator.is-processing{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-processing .auriga-status-indicator-dot{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-status-indicator.is-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-warn .auriga-status-indicator-dot{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-status-indicator.is-error{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit))}
.auriga-status-indicator.is-error .auriga-status-indicator-dot{background:var(--dsw-alias-state-error-primary,currentColor)}
.auriga-status-indicator.is-idle{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-switch{position:relative;width:40px;height:22px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-bg-layer-2,transparent);cursor:pointer;flex:none}
.auriga-setting-switch::after{content:"";position:absolute;top:2px;inset-inline-start:2px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-layer-1,Canvas);transition:transform 150ms ease}
.auriga-setting-switch[aria-checked=true]{background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-setting-switch[aria-checked=true]::after{transform:translateX(18px)}
.auriga-setting-select{position:relative;min-width:140px}
.auriga-setting-select-trigger{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:140px;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit;cursor:pointer}
.auriga-network-choice{max-width:min(360px,48vw);text-overflow:ellipsis;color-scheme:inherit}
.auriga-setting-select-menu{position:absolute;z-index:5;inset-inline-end:0;top:calc(100% + 4px);min-width:100%;padding:4px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,Canvas))}
.auriga-setting-select-option{display:block;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}
.auriga-setting-select-option:hover,.auriga-setting-select-option[aria-selected=true],.auriga-setting-select-option.is-selected{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-setting-select.is-rich{min-width:220px}
.auriga-setting-select-option.is-rich{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.auriga-setting-select-option-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-setting-select-option-label{font-size:13px;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-select-option-desc{font-size:12px;line-height:1.35;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-select-check{flex:none;margin-top:2px;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit))}
.auriga-consent-settings{display:flex;flex-direction:column;gap:0;min-width:0}
.auriga-consent-settings>.auriga-settings-card{margin-bottom:24px}
.auriga-consent-settings>.auriga-settings-card:last-child{margin-bottom:0}
.auriga-consent-list-entry{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:8px 10px;margin:0 -10px;border-radius:var(--auriga-radius-md);border-bottom:1px solid var(--auriga-line);cursor:pointer;list-style:none;transition:background-color .15s ease}
.auriga-consent-list-entry:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.auriga-consent-list-entry:last-of-type{border-bottom:0}
.auriga-consent-list-entry-meta{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-consent-list-entry-title{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent-list-entry-count{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-list-panel{padding:8px 0 4px;display:flex;flex-direction:column;gap:0;max-height:320px;overflow:auto}
.auriga-consent-member{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:6px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-consent-member:last-child{border-bottom:0}
.auriga-consent-member-copy{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.auriga-consent-member-name{display:flex;align-items:baseline;gap:8px;min-width:0;flex-wrap:wrap}
.auriga-consent-member-primary{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent-member-secondary{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-member-desc{font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-consent-list-search{margin:0 0 8px}
.auriga-setting-readonly{display:flex;align-items:center;gap:8px;max-width:100%}
.auriga-setting-readonly-value-wrap{min-width:0;display:flex;align-items:center;justify-content:flex-end}
.auriga-setting-readonly-value{color:var(--dsw-alias-label-primary,inherit);overflow-wrap:anywhere;text-align:end;font-size:14px;line-height:1.35}
.auriga-setting-readonly-value.is-muted{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-account-card{box-sizing:border-box;margin:0 0 24px;padding:16px 18px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-account-card-header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.auriga-account-card-profile{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.auriga-account-avatar{flex:none;width:48px;height:48px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:16px;font-weight:600}
.auriga-account-card-identity{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.auriga-account-card-name{font-size:20px;font-weight:600;line-height:1.2;overflow-wrap:normal}
.auriga-account-card-empno{font-size:13px;line-height:1.2;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-account-card-refresh{flex:none;display:flex;align-items:center}
.auriga-account-card-status{margin-top:14px;padding-top:4px;border-top:1px solid var(--auriga-line)}
.auriga-account-card-status .auriga-setting-row.is-status:last-child{border-bottom:0}
.auriga-sidebar-footer{display:flex;align-items:center;gap:6px;flex:1;min-width:0}
.auriga-sidebar-footer[data-collapsed]{flex-direction:column-reverse;gap:4px}
.auriga-sidebar-update{--auriga-update-color:var(--dsw-alias-brand-primary,#6096f5);box-sizing:border-box;min-height:28px;max-width:60%;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:none;padding:0 7px;border:1px solid color-mix(in srgb,var(--auriga-update-color) 32%,transparent);border-radius:6px;background:color-mix(in srgb,var(--auriga-update-color) 8%,transparent);color:var(--auriga-update-color);font:inherit;font-size:12px;line-height:1.2;white-space:nowrap;font-variant-numeric:tabular-nums}
button.auriga-sidebar-update{cursor:pointer}
button.auriga-sidebar-update:hover{background:color-mix(in srgb,var(--auriga-update-color) 16%,transparent)}
button.auriga-sidebar-update:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.auriga-sidebar-update[data-ready]{--auriga-update-color:var(--dsw-alias-state-success-primary,#5f8f6a);border-color:color-mix(in srgb,var(--auriga-update-color) 48%,transparent);background:color-mix(in srgb,var(--auriga-update-color) 14%,transparent);font-weight:500}
.auriga-sidebar-update[data-error]{--auriga-update-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-secondary,CanvasText))}
.auriga-sidebar-update[data-collapsed]{width:36px;max-width:none;padding:0}
.auriga-remote-trigger,.auriga-remote-summary{font:inherit;background:transparent;color:var(--dsw-alias-label-secondary,inherit);border:0;display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;border-radius:var(--dsw-radius-md,6px);font-size:13px;padding:3px 6px}
.auriga-remote-trigger:hover,.auriga-remote-list summary:hover,.auriga-remote-summary:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-remote-list{min-width:0;width:min(100%,calc(100vw - 64px));max-height:min(64vh,560px);overflow:auto;overflow-wrap:anywhere;overscroll-behavior:contain;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}
.auriga-remote-list.auriga-remote-detail{width:100%;height:100%;max-height:none;box-sizing:border-box;padding:12px 16px}
.auriga-remote-list h4{margin:12px 0 2px;font-size:12px;font-weight:550;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-local{padding:6px 4px}
.auriga-remote-list summary>.auriga-remote-line{display:inline-flex;width:calc(100% - 22px);vertical-align:middle}
.auriga-remote-list summary>small{display:block;margin-inline-start:18px}
.auriga-remote-preview{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;margin:3px 0 0 18px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-list details[open] .auriga-remote-preview{display:none}
.auriga-remote-list summary [data-attention=true]{color:var(--dsw-alias-state-warn-primary,inherit)}
.auriga-remote-progress{padding-inline-start:20px;margin:4px 0 8px;max-height:11em;overflow:auto;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-question{padding:6px 10px;margin:8px 0;background:var(--dsw-alias-bg-layer-2,transparent);border-inline-start:2px solid var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-remote-compose{display:flex;flex-direction:column;gap:6px;margin:8px 0}
.auriga-remote-compose textarea{font:inherit;color:inherit;box-sizing:border-box;width:100%;resize:vertical;min-height:54px;padding:6px 9px;border:1px solid var(--dsw-alias-border-l4,currentColor);border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1,transparent)}
.auriga-remote-compose .auriga-remote-line{justify-content:flex-end}
.auriga-remote-file{margin-top:8px}
.auriga-remote-list [role=status]{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-list section+section{margin-top:6px;border-top:1px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-list .auriga-remote-line>*{min-width:0}
@media(max-width:480px){.auriga-remote-list .auriga-remote-line{gap:5px}.auriga-remote-list details section{padding-inline:4px}}
.auriga-remote-list details+details{border-top:1px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-list summary{cursor:pointer;padding:9px 4px}
.auriga-remote-list small,.auriga-remote-call small{font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}
.auriga-remote-list section{padding:6px 8px 10px 16px;overflow-wrap:anywhere}
.auriga-remote-line{display:flex;align-items:center;gap:9px;flex-wrap:wrap;overflow-wrap:anywhere}
.auriga-remote-line>strong{font-weight:510;margin-inline-end:auto}
.auriga-remote-list [role=alert],.auriga-remote-call [role=alert]{color:var(--dsw-alias-state-danger-primary,inherit)}
.auriga-remote-text{white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0 0;max-height:16em;overflow:auto;unicode-bidi:plaintext;user-select:text}
.auriga-remote-call{font:inherit;font-size:13px;color:var(--dsw-alias-label-secondary,inherit);min-width:0;overflow-wrap:anywhere}
.auriga-remote-call summary{cursor:pointer;padding:4px 0;user-select:none}
.auriga-remote-call>div{padding:6px 12px;border-inline-start:2px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-trigger:focus-visible,.auriga-remote-summary:focus-visible,.auriga-remote-call summary:focus-visible,.auriga-remote-list summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:2px}
.auriga-remote-list.auriga-remote-detail{display:flex;flex-direction:column;min-height:0;overflow:hidden;padding:0;font-size:14px;line-height:1.6}
.auriga-task-tab{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px;display:block}
.auriga-task-head{border-bottom:1px solid var(--dsw-alias-border-l4,#8883);padding:12px 18px 9px;max-height:34%;overflow:auto;flex:none}
.auriga-task-head strong{font-size:14px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.auriga-task-head .auriga-remote-line{gap:6px}
.auriga-task-info{font-size:12px;color:var(--dsw-alias-label-secondary,inherit);margin-inline-start:auto}
.auriga-remote-list .auriga-task-info summary{padding:0}
.auriga-task-info[open]{width:100%;user-select:text}
.auriga-task-history{overflow:auto;min-height:0;flex:1;padding:6px 18px 12px;overscroll-behavior:contain}
.auriga-task-history section{padding:10px 0 14px}
.auriga-task-history section+section{border:0;margin:0}
.auriga-task-history .auriga-remote-text{max-height:none;overflow:visible}
.auriga-task-history .auriga-remote-line>strong{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-task-history .auriga-task-out{background:var(--dsw-alias-bg-layer-2,color-mix(in srgb,currentColor 6%,transparent));padding:8px 14px;border-radius:16px 16px 4px 16px;width:fit-content;max-width:88%;box-sizing:border-box;margin:8px 0 12px auto}
.auriga-task-history .auriga-task-in{white-space:normal;margin:10px 0;user-select:text;overflow-x:auto}
.auriga-task-history .auriga-task-copy{display:block;background:transparent;color:var(--dsw-alias-label-secondary,inherit);border:0;font:inherit;font-size:12px;padding:4px 0;cursor:pointer}
.auriga-task-history .auriga-task-copy:hover{color:var(--dsw-alias-label-primary,inherit);text-decoration:underline}
.auriga-task-history .auriga-task-in>span{white-space:pre-wrap}
.auriga-task-history .auriga-task-in table{display:block;overflow:auto}
.auriga-task-history .auriga-task-in pre{overflow:auto}
.auriga-remote-detail .auriga-remote-compose{border:1px solid var(--dsw-alias-border-l4,#8885);border-radius:16px;margin:8px 14px 14px;padding:8px 10px;flex:none;box-shadow:0 2px 9px #00000008}
.auriga-remote-detail .auriga-remote-compose:focus-within{border-color:var(--dsw-alias-label-secondary,currentColor)}
.auriga-remote-detail .auriga-remote-compose textarea{border:none;outline:none;min-height:45px;max-height:24vh;padding:3px 5px;resize:none;background:transparent;line-height:1.55}
.auriga-remote-detail>[role]{margin:4px 16px;font-size:12px}
.auriga-task-links{display:flex;flex-direction:column;gap:2px;padding:4px 0;font-size:13px}
.auriga-task-links button{display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;border:none;border-radius:8px;background:none;color:var(--dsw-alias-label-primary,inherit);text-align:start;font:inherit}
.auriga-task-links button:hover{background:var(--dsw-alias-interactive-bg-hover,#8881)}
.auriga-task-links button span:nth-child(2){flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.auriga-task-links small{color:var(--dsw-alias-label-secondary,inherit);font-size:12px;flex:none;max-width:36%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.auriga-task-links [data-attention=true]{color:var(--dsw-alias-state-warn-primary,inherit)}
.auriga-file-preview{overflow:auto;max-height:240px;width:100%;white-space:pre-wrap;word-break:break-word;user-select:text;box-sizing:border-box;padding:8px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,#8881)}

/* DSH rc.3 reserves fixed status for Plugins. Its only unpin control is
   the sibling of the launcher. Hide it from pointer, keyboard and AT. */
nav button:has(.auriga-sidebar-launcher) + button:has([data-icon^="dsw-icon-pin-fill-"]){display:none}
.auriga-sidebar-update-label{overflow:hidden;text-overflow:ellipsis}
.auriga-sidebar-update-spinner{box-sizing:border-box;width:12px;height:12px;flex:none;border:1px solid currentColor;border-right-color:transparent;border-radius:50%;animation:auriga-sidebar-update-spin 1s linear infinite}
@keyframes auriga-sidebar-update-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.auriga-sidebar-update-spinner{animation:none}}
.auriga-platform-card{box-sizing:border-box;margin:0 0 24px;padding:20px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-platform-card-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.auriga-platform-card-brand{display:flex;align-items:center;gap:10px;min-width:0}
.auriga-platform-card-icon{flex:none;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-platform-card-title{font-size:16px;font-weight:600;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-platform-card-body{min-width:0}
.auriga-platform-card-fields{display:flex;flex-direction:column;gap:14px}
.auriga-platform-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.auriga-platform-field-label{font-size:12px;line-height:1.3;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-platform-address{position:relative;display:flex;align-items:center}
.auriga-platform-address-icon{position:absolute;inset-inline-start:12px;z-index:1;color:var(--dsw-alias-label-secondary,inherit);pointer-events:none}
.auriga-platform-address .auriga-setting-input{padding-inline-start:36px}
.auriga-platform-card-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:16px}
.auriga-platform-card .auriga-setting-status{margin:12px 0 0}
.auriga-settings-card{box-sizing:border-box;margin:0 0 20px;padding:20px 22px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-lg);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent));box-shadow:var(--auriga-shadow-card);transition:border-color .15s ease}
.auriga-settings-card-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:8px}
.auriga-settings-card-header>.auriga-setting-action,.auriga-settings-card-header>.auriga-status-indicator{flex:none;margin-top:0}
.auriga-settings-card-brand{display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1}
.auriga-settings-card-icon{flex:none;margin-top:2px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-settings-card-title{font-size:16px;font-weight:600;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-settings-card-desc{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-header+.auriga-settings-card-body{margin-top:8px}
.auriga-settings-card-body{min-width:0;display:flex;flex-direction:column;gap:0}
.auriga-settings-card-body>.auriga-setting-row:last-child{border-bottom:0}
.auriga-settings-card-group{display:flex;flex-direction:column;gap:6px;margin-top:16px;min-width:0}
.auriga-settings-card-group-label{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-group-hint{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-settings-card-group-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:16px;margin-bottom:8px}
.auriga-settings-card-group-head .auriga-settings-card-group-label{margin:0}
.auriga-settings-card-empty{margin:0;padding:12px 0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card .auriga-setting-status{margin:12px 0 0}
.auriga-settings-card-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:16px}
.auriga-settings-card-footer-left{min-width:0;flex:1;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-inline-start:auto}
.auriga-proxy-rules{display:flex;flex-direction:column;gap:0;min-width:0;container-type:inline-size}
.auriga-proxy-rule{display:grid;grid-template-columns:auto minmax(0,1.2fr) minmax(100px,0.8fr) minmax(0,1fr) auto auto auto;gap:6px;align-items:center;padding:8px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-proxy-rule:last-child{border-bottom:0}
.auriga-proxy-rule .auriga-setting-input{min-width:0;height:32px}
.auriga-proxy-rule .auriga-setting-select{min-width:100px}
.auriga-proxy-rule .auriga-setting-select-trigger{height:32px;min-width:100px}
@container (max-width:640px){
  .auriga-proxy-rule{display:flex;flex-wrap:wrap;row-gap:8px;padding:12px 0}
  .auriga-proxy-rule .auriga-setting-input:first-of-type{flex:1 0 calc(100% - 46px)}
  .auriga-proxy-rule .auriga-setting-select{flex:0 0 100px}
  .auriga-proxy-rule .auriga-setting-input:last-of-type{flex:1 0 calc(100% - 106px)}
  .auriga-proxy-rule .auriga-setting-action{white-space:nowrap}
  .auriga-proxy-rule .auriga-setting-action:nth-last-child(3){margin-inline-start:auto}
}
.auriga-proxy-test-row{display:flex;align-items:center;gap:8px;min-width:0}
.auriga-proxy-test-row .auriga-setting-input{flex:1;min-width:0}
.auriga-proxy-test-row .auriga-setting-action{flex:none;min-width:96px}
.auriga-proxy-test-result{margin-top:12px;display:flex;flex-direction:column;gap:6px;min-width:0}
.auriga-proxy-test-result-detail{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-desktop-summary-card{box-sizing:border-box;margin:0 0 24px;padding:20px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-desktop-summary-header{display:flex;align-items:center;justify-content:space-between;gap:16px}
.auriga-desktop-summary-brand{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.auriga-desktop-summary-logo{flex:none}
.auriga-desktop-summary-copy{min-width:0;display:flex;flex-direction:column;gap:4px}
.auriga-desktop-summary-title{font-size:20px;font-weight:600;line-height:1.2;color:var(--dsw-alias-label-primary,inherit)}
.auriga-desktop-summary-version{font-size:13px;line-height:1.3;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-desktop-summary-action{flex:none;display:flex;align-items:center}
.auriga-desktop-summary-body{margin-top:16px;display:flex;flex-direction:column;gap:10px;min-width:0}
.auriga-desktop-summary-body .auriga-setting-status{margin:0}
.auriga-desktop-progress-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.auriga-setting-progress{display:grid;gap:8px;margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-progress progress{width:100%;height:6px}
.auriga-setting{padding:14px 0;border-bottom:1px solid var(--auriga-line);display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.auriga-setting>span:first-child{flex:1}.auriga-setting-value{color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-settings-content{width:100%}
.auriga-status-card{border:1px solid var(--auriga-line);border-radius:10px;padding:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.auriga-status-card p:first-child{font-size:14px;font-weight:600;flex:1;min-width:220px;color:inherit}.auriga-status-card p{margin:0}.auriga-status-card p+ p{flex-basis:100%;order:2}
.auriga-consent{padding:16px 0;min-width:0;overflow:auto}
.auriga-consent.auriga-consent-settings{padding:0}
.auriga-consent article{padding:16px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-consent pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-height:12em;overflow:auto;unicode-bidi:plaintext}
.auriga-consent select{font:inherit;max-width:100%;padding:6px 9px;border:1px solid var(--auriga-line);border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent select:focus-visible{outline:2px solid var(--dsw-alias-label-secondary,currentColor)}
.auriga-consent-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.auriga-consent p{overflow-wrap:anywhere}.auriga-consent small{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-list>summary{list-style:none}
.auriga-consent-list>summary::-webkit-details-marker{display:none}
.auriga-app{height:100%;display:flex;flex-direction:row;gap:0;padding:0;overflow:hidden;min-height:0}
.auriga-activity-bar{box-sizing:border-box;flex:none;width:64px;height:100%;min-height:0;display:flex;flex-direction:column;padding:8px 6px;border-inline-end:1px solid var(--auriga-line);background:var(--dsw-alias-bg-layer-1,transparent);transition:width 180ms ease;overflow:hidden}
.auriga-app[data-nav-expanded=true] .auriga-activity-bar{width:176px}
.auriga-activity-bar-top{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;display:flex;flex-direction:column;gap:4px}
.auriga-activity-bar-bottom{flex:none;display:flex;flex-direction:column;gap:4px;margin-top:8px;padding-top:8px;border-top:1px solid var(--auriga-line)}
.auriga-nav-toggle,.auriga-nav-item{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;cursor:pointer;transition:background-color 150ms ease,color 150ms ease}
.auriga-nav-toggle{flex:none;height:36px;margin-bottom:4px;gap:8px}
.auriga-app[data-nav-expanded=true] .auriga-nav-toggle{justify-content:flex-start;padding:0 10px}
.auriga-nav-item{position:relative;flex-direction:column;gap:4px;min-height:52px;padding:8px 4px;text-align:center}
.auriga-app[data-nav-expanded=true] .auriga-nav-item{flex-direction:row;justify-content:flex-start;gap:10px;min-height:36px;height:36px;padding:0 10px;text-align:start}
.auriga-nav-item:hover,.auriga-nav-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-nav-item[aria-current=page]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#1f6feb) 10%,var(--dsw-alias-bg-layer-2,transparent));color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit))}
.auriga-nav-item[aria-current=page]::before{content:"";position:absolute;inset-inline-start:0;top:50%;transform:translateY(-50%);width:3px;height:18px;border-radius:0 3px 3px 0;background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-nav-item[aria-current=page] .auriga-nav-label{color:inherit;font-weight:600}
.auriga-nav-item:disabled{opacity:.45;cursor:default}
.auriga-nav-icon{display:inline-flex;flex:none;width:20px;height:20px;align-items:center;justify-content:center}
.auriga-nav-label{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:1.2;color:inherit}
.auriga-app[data-nav-expanded=true] .auriga-nav-label{font-size:13px;line-height:1.3}
.auriga-nav-badge{position:absolute;top:4px;inset-inline-end:4px;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-state-business-primary,currentColor);color:var(--dsw-alias-bg-layer-1,Canvas);font-size:10px;line-height:16px;font-weight:600;font-variant-numeric:tabular-nums}
.auriga-app[data-nav-expanded=true] .auriga-nav-badge{position:static;margin-inline-start:auto}
.auriga-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.auriga-main-body{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;padding:20px 24px 0}
@keyframes auriga-toast-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}
.auriga-banner{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;border:1px solid var(--auriga-line);border-inline-start:3px solid var(--dsw-alias-state-business-primary,#1f6feb);border-radius:var(--auriga-radius-md);background:var(--dsw-alias-bg-layer-2,Canvas);box-shadow:var(--auriga-shadow-card);font-size:13px;flex:none;margin:12px 24px 0;animation:auriga-toast-in .18s ease-out}
.auriga-banner[data-level=success]{border-inline-start-color:var(--dsw-alias-state-success-primary,#16a34a)}
.auriga-banner[data-level=warning]{border-inline-start-color:var(--dsw-alias-state-warn-primary,#d97706)}
.auriga-banner[data-level=error]{border-inline-start-color:var(--dsw-alias-state-error-primary,#dc2626)}
.auriga-main>.auriga-banner{margin-inline:24px}
.auriga-tabs-scroll{box-sizing:border-box;flex:none;min-width:0;width:100%;overflow-x:auto}
.auriga-tabs{box-sizing:border-box;min-width:max-content;width:100%;white-space:nowrap}
.auriga-tabs button{flex:none;white-space:nowrap}
.auriga-tabs-fallback{display:flex;gap:4px;border-bottom:1px solid var(--auriga-line)}
.auriga-tabs-fallback>button{font:inherit;cursor:pointer;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:8px 12px;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-tabs-fallback>button[aria-selected=true]{color:var(--dsw-alias-label-primary,inherit);border-bottom-color:var(--dsw-alias-state-business-primary,currentColor);font-weight:600}
.auriga-tabpanel{min-width:0;min-height:0;flex:1;overflow:auto}.auriga-tabpanel[hidden],.auriga-panel-mount>auriga-team-panel[hidden]{display:none!important}
.auriga-tabpanel:has(>.auriga-panel-mount>auriga-team-panel):not([hidden]){display:flex;flex-direction:column;overflow:hidden}
.auriga-panel-mount{display:contents}.auriga-panel-mount>auriga-team-panel{flex:1;min-height:0}
.auriga-home {
  box-sizing: border-box; height: 100%; min-height: 0; min-width: 0; overflow: auto;
  container-type: size;
  --home-ink: var(--dsw-alias-label-primary, CanvasText);
  --home-muted: var(--dsw-alias-label-secondary, var(--home-ink));
  --home-accent: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, var(--home-ink)));
  --home-surface: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, Canvas));
  --home-base: var(--dsw-alias-bg-base, Canvas);
  --home-line: var(--dsw-alias-border-l3, var(--auriga-line));
  --home-art-base: color-mix(in oklab, var(--home-base) 93%, var(--home-accent));
  --home-art-panel: color-mix(in oklab, var(--home-surface) 76%, var(--home-accent));
  --home-art-edge: color-mix(in oklab, var(--home-accent) 66%, var(--home-ink));
  --home-art-detail: color-mix(in oklab, var(--home-ink) 57%, var(--home-accent));
  --home-art-highlight: color-mix(in oklab, var(--home-ink) 88%, var(--home-accent));
  --home-art-halo: color-mix(in oklab, var(--home-art-edge) 20%, transparent);
}
.auriga-home-inner {
  --home-inset: clamp(14px, 3cqi, 32px);
  --home-radius: calc(var(--auriga-radius-xl) + 4px);
  box-sizing: border-box; width: 100%; max-width: 1264px; margin-inline: auto;
  padding: clamp(12px, 4cqh, 28px) clamp(12px, 3.2cqi, 40px);
  display: grid; gap: clamp(10px, 2.4cqh, 18px);
}
.auriga-home-header, .auriga-home-carousel {
  min-width: 0; border: 1px solid var(--auriga-line); border-radius: var(--home-radius);
  color: var(--home-ink);
}
.auriga-home-header {
  padding: clamp(10px, 2.5cqh, 18px) var(--home-inset);
  background: color-mix(in oklab, var(--home-surface) 65%, Canvas);
}
.auriga-home-masthead {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px;
}
.auriga-home-sharing {
  display:flex; align-items:center; flex-wrap:wrap; gap:10px 16px;
  margin-top:16px; padding-top:14px; border-top:1px solid var(--home-line);
  font-size:13px; line-height:1.55;
}
.auriga-home-sharing>div:first-child { flex:1 1 200px; min-width:0; overflow-wrap:anywhere; }
.auriga-home-sharing strong { margin-right:.75em; font-size:14px; }
.auriga-home-sharing small { display:block; margin-top:3px; color:var(--home-muted); font-size:12px; }
.auriga-home-sharing>div:last-child { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; }
.auriga-home-sharing a { font-weight:550; color:var(--home-ink); text-decoration:underline; text-underline-offset:3px; }
.auriga-home-sharing a[data-action] {
  text-decoration:none; padding:6px 12px; border-radius:var(--auriga-radius-md);
  border:1px solid var(--home-line); background:var(--home-surface);
}
.auriga-home-sharing a[data-action=enable] { background:var(--home-ink); color:var(--home-base); }
.auriga-home-sharing a:hover { text-decoration:underline; }
.auriga-home-brand { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 680; }
.auriga-home-brand svg { flex: none; }
.auriga-brand-mark { --auriga-mark-color: #000; }
@media (prefers-color-scheme: dark) { .auriga-brand-mark { --auriga-mark-color: #fff; } }
body[data-ds-dark-theme] .auriga-brand-mark { --auriga-mark-color: #fff; }
html[data-auriga-brand-scheme="dark"] .auriga-brand-mark { --auriga-mark-color: #fff; }
html[data-auriga-brand-scheme="light"] .auriga-brand-mark { --auriga-mark-color: #000; }
html[data-dsh-dream-skin-scheme="dark"] .auriga-brand-mark { --auriga-mark-color: #fff; }
html[data-dsh-dream-skin-scheme="light"] .auriga-brand-mark { --auriga-mark-color: #000; }
.auriga-home-version {
  padding: 4px 8px; border: 1px solid var(--auriga-line); border-radius: var(--auriga-radius-md);
  background: var(--dsw-alias-bg-layer-2, transparent); color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.auriga-home-header h1 {
  margin: clamp(8px, 1.8cqh, 14px) 0 0;
  font-size: clamp(24px, min(4.4cqi, 6.8cqh), 46px); font-weight: 720;
  line-height: 1.14; letter-spacing: -.035em; overflow-wrap: anywhere;
}
.auriga-home-header p {
  margin: 5px 0 0; color: color-mix(in oklab, var(--home-ink) 78%, var(--home-muted));
  font-size: clamp(13px, 1.6cqi, 16px); line-height: 1.5;
}
.auriga-home-states {
  display: flex; flex-wrap: wrap; gap: 6px; padding: 0; margin: 10px 0 0; list-style: none;
}
.auriga-home-state {
  box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
  padding: 3px 8px; border: 1px solid var(--auriga-line); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, transparent); font-size: 12px; line-height: 1.45;
  overflow-wrap: anywhere;
}
.auriga-home-state-label { color: var(--dsw-alias-label-secondary, inherit); }
.auriga-home-state strong { font-weight: 600; }
.auriga-home-state-dot {
  flex: none; width: 6px; height: 6px; border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, currentColor);
}
.auriga-home-state-dot[data-tone="success"] { background: var(--dsw-alias-state-success-primary, #5f8f6a); }
.auriga-home-state-dot[data-tone="warn"] { background: var(--dsw-alias-state-warn-primary, currentColor); }
.auriga-home-carousel {
  position: relative; display: grid; grid-template-rows: 1fr auto;
  box-sizing: border-box; min-height: clamp(210px, min(35cqi, 52cqh), 350px);
  padding: 0 var(--home-inset) 10px; background: var(--home-surface);
}
.auriga-home-poster {
  display: grid; grid-template-columns: minmax(0, 53fr) minmax(0, 47fr);
  align-items: center; min-width: 0; gap: 12px; padding-block: 12px 6px;
}
@keyframes auriga-home-poster-enter {
  from { opacity: .55; transform: translateY(3px); }
  to { opacity: 1; transform: translateY(0); }
}
.auriga-home-poster-text { min-width: 0; overflow-wrap: anywhere; }
.auriga-home-poster-copy { animation: auriga-home-poster-enter .24s ease-out both; }
.auriga-home-poster-sizer { display: none; }
.auriga-home-poster-label {
  display: flex; flex-wrap: wrap; align-items: center; gap: 7px 11px;
  color: var(--home-ink); font-size: clamp(12px, 1.55cqi, 16px); font-weight: 650; line-height: 1.35;
}
.auriga-home-poster-label::before {
  content: ""; flex: none; width: 15px; height: 2px; border-radius: 1px; background: var(--home-art-edge);
}
.auriga-home-poster-badge {
  padding: 3px 7px; border: 1px solid var(--home-line); border-radius: 999px;
  background: color-mix(in oklab, var(--home-surface) 84%, var(--home-accent)); font-size: 11px;
}
.auriga-home-poster h2 {
  margin: 8px 0 0; max-width: 12em; font-size: clamp(21px, min(4cqi, 6cqh), 42px);
  font-weight: 720; line-height: 1.14; letter-spacing: -.033em; text-wrap: balance;
}
.auriga-home-poster p {
  margin: 8px 0 0; max-width: 30em; color: var(--home-muted);
  font-size: clamp(13px, 1.53cqi, 16px); line-height: 1.55; text-wrap: pretty;
}
.auriga-home-art {
  display: block; width: 100%; height: clamp(128px, min(25cqi, 41cqh), 240px);
  pointer-events: none;
  animation: auriga-home-poster-enter .27s ease-out both;
}
.auriga-home-carousel-controls {
  display: flex; align-items: center; justify-content: space-between; gap: 4px;
}
.auriga-home-pages, .auriga-home-arrows { display: flex; align-items: center; gap: 5px; }
.auriga-home-carousel-controls button {
  display: grid; place-items: center; box-sizing: border-box; cursor: pointer;
  font: inherit; color: var(--home-ink);
}
.auriga-home-pages button {
  width: 25px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent;
}
.auriga-home-pages button::before {
  content: ""; width: 7px; height: 7px; border-radius: 999px; background: var(--home-muted);
}
.auriga-home-pages button:hover::before { background: var(--home-ink); }
.auriga-home-pages button[aria-current="true"]::before { width: 18px; background: var(--home-art-edge); }
.auriga-home-arrow {
  width: 32px; height: 32px; padding: 0; border: 1px solid var(--home-line);
  border-radius: 50%; background: var(--home-surface);
}
.auriga-home-arrow:hover { background: var(--home-art-panel); }
.auriga-home-carousel-controls button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--home-art-edge)); outline-offset: 2px; }
.auriga-home-announcement {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
@container (max-width: 520px) {
  .auriga-home-carousel { min-height: 0; }
  .auriga-home-poster {
    grid-template-columns: minmax(0, 1fr); gap: 8px;
  }
  /* Reserve the tallest wrapped caption so the navigation stays in place. */
  .auriga-home-poster-text { display: grid; align-items: center; }
  .auriga-home-poster-copy, .auriga-home-poster-sizer { grid-area: 1 / 1; }
  .auriga-home-poster-sizer { display: block; visibility: hidden; }
  .auriga-home-poster h2 { max-width: none; font-size: clamp(21px, 5.4cqi, 29px); }
  .auriga-home-art { height: clamp(90px, min(36cqi, 27cqh), 176px); }
}
@container (max-width: 290px) {
  .auriga-home-carousel-controls { flex-wrap: wrap; }
  .auriga-home-pages, .auriga-home-arrows { gap: 2px; }
  .auriga-home-pages button { width: clamp(16px, 7.6cqi, 22px); }
  .auriga-home-pages button::before { max-width: 100%; }
  .auriga-home-arrow { width: 30px; height: 30px; }
}
@container (min-width: 521px) and (max-height: 540px) {
  .auriga-home-inner { padding-block: 10px; gap: 8px; }
  .auriga-home-header { padding-block: 10px; }
  .auriga-home-carousel { min-height: clamp(180px, 48cqh, 220px); }
  .auriga-home-art { height: clamp(100px, 35cqh, 160px); }
}
@media (prefers-reduced-motion: reduce) {
  .auriga-home-poster-copy, .auriga-home-art { animation: none; }
}
.auriga-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px;width:100%;padding-bottom:24px}
.auriga-card{border:1px solid var(--auriga-line);border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;gap:10px;min-width:0;background:var(--dsw-alias-bg-layer-1,transparent)}
.auriga-card header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.auriga-card h3{font-size:15px;font-weight:600;margin:0}
.auriga-card p{margin:0;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-card dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0;font-size:13px}
.auriga-card dt{color:var(--dsw-alias-label-tertiary,inherit)}.auriga-card dd{margin:0;overflow-wrap:anywhere}
.auriga-badge{font-size:12px;padding:2px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-secondary,inherit)}
.auriga-row{display:flex;align-items:center;gap:8px;font-size:14px}
.auriga-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary,currentColor)}
.auriga-dot[data-tone=done]{background:var(--dsw-alias-state-success-primary,currentColor)}
.auriga-dot[data-tone=warning]{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-dot[data-tone=error]{background:var(--dsw-alias-state-error-primary,currentColor)}
.auriga-dot[data-tone=ongoing]{background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.auriga-shell button.auriga-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit)}
.auriga-scan{display:flex;gap:20px;align-items:flex-start;flex-wrap:wrap}
.auriga-scan-side{flex:1;min-width:200px;display:flex;flex-direction:column;gap:8px}
.auriga-lead{color:var(--dsw-alias-label-primary,inherit)!important;font-size:14px!important;font-weight:600}
.auriga-qr{position:relative;width:168px;height:168px;margin:0;flex:none;border:1px solid var(--auriga-line);border-radius:8px;overflow:hidden}
.auriga-qr svg{display:block}
.auriga-qr-empty{display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2,transparent);text-align:center;font-size:12px;padding:12px;box-sizing:border-box;color:var(--dsw-alias-label-tertiary,inherit)}
.auriga-qr-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:12px;text-align:center;font-weight:600;background:var(--dsw-alias-bg-layer-1,transparent);opacity:.92;color:var(--dsw-alias-label-primary,inherit)}
.auriga-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,inherit))!important}
.auriga-muted{color:var(--dsw-alias-label-tertiary,inherit)!important}
.auriga-ref{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}

.auriga-tabpanel:has(.auriga-cloud-page):not([hidden]){overflow:auto}
.auriga-tabpanel>.auriga-mail-host:has(>.auriga-cloud-page){height:100%}
.auriga-cloud-page{box-sizing:border-box;min-height:100%;display:flex;flex-direction:column;padding-bottom:16px}
.auriga-cloud-head,.auriga-cloud-foot,.auriga-cloud-strip,.auriga-cloud-state{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.auriga-cloud-head,.auriga-cloud-strip{justify-content:space-between}
.auriga-cloud-head strong{font-size:16px;font-weight:600}
.auriga-cloud-state,.auriga-cloud-strip{font-size:13px;color:var(--dsw-alias-label-secondary,inherit);gap:7px}
.auriga-cloud-strip{margin:12px 0;padding:10px 14px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2563eb) 7%,transparent)}
.auriga-cloud-body{margin:auto;text-align:center;padding:24px 0 clamp(32px,9vh,110px);max-width:100%;overflow-wrap:anywhere}
.auriga-cloud-body svg.auriga-cloud-art{display:block;width:min(244px,100%);height:auto;margin:0 auto 14px;color:var(--dsw-alias-state-business-primary,#2563eb);--paper:color-mix(in srgb,currentColor 10%,var(--dsw-alias-bg-layer-1,Canvas))}
.auriga-cloud-body h2{font-size:22px;font-weight:600;line-height:1.4;margin:0}
.auriga-cloud-body p{max-width:380px;margin:9px auto 0;line-height:1.8;font-size:14px;color:var(--dsw-alias-label-secondary,inherit);text-wrap:balance}
.auriga-cloud-body .auriga-cloud-foot{justify-content:center;margin-top:22px}
.auriga-cloud-foot button{min-height:34px;min-width:96px}
.auriga-shell .auriga-cloud-foot button.auriga-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,#2563eb));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,white)}
.auriga-shell .auriga-cloud-foot button.auriga-primary:hover{filter:brightness(.94)}
@media(max-height:540px),(max-width:540px){.auriga-cloud-body svg.auriga-cloud-art{width:min(164px,100%)}.auriga-cloud-body{padding:14px 0}.auriga-cloud-body h2{font-size:19px}}
.auriga-blocked{max-width:520px;margin:32px auto;padding:24px 26px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-lg);background:var(--dsw-alias-bg-layer-2,transparent);box-shadow:var(--auriga-shadow-card);display:flex;flex-direction:column;gap:12px}
.auriga-blocked p{margin:0;color:var(--dsw-alias-label-secondary,inherit);font-size:13px}
.auriga-blocked button{align-self:flex-start}
.auriga-brand-name{display:inline-flex;align-items:baseline;font-size:16px;font-weight:700;letter-spacing:.02em;color:var(--dsw-alias-label-primary,inherit);white-space:nowrap}
.auriga-launcher-root{flex:1;min-width:0;position:relative}.auriga-launcher-anchor{width:100%}.auriga-launcher-trigger{user-select:none;display:flex;align-items:center;width:100%;height:44px;gap:8px;padding:6px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:14px;cursor:pointer;text-align:left}.auriga-launcher-trigger[data-collapsed="true"]{box-sizing:border-box;width:36px;height:36px;justify-content:center;gap:0;padding:0}.auriga-launcher-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}.auriga-launcher-trigger[data-signed-out="true"]:not([data-collapsed="true"]){height:36px;padding:6px}.auriga-launcher-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;border-radius:50%;background:var(--dsw-alias-brand-primary,#1f6feb);color:#fff;font-size:12px;font-weight:600;line-height:1;overflow:hidden}.auriga-launcher-avatar[data-signed-out="true"]{background:var(--dsw-alias-bg-skeleton,rgba(128,128,128,.18));color:var(--dsw-alias-label-secondary,inherit)}.auriga-launcher-text{display:flex;flex-direction:row;align-items:baseline;gap:8px;min-width:0;flex:1;line-height:1.25}.auriga-launcher-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}.auriga-launcher-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none;font-size:12px;font-weight:400;color:var(--dsw-alias-label-primary,inherit);opacity:.82}.auriga-launcher-fallback-menu{position:absolute;left:0;bottom:calc(100% + 6px);min-width:168px;padding:4px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--auriga-line-strong);background:var(--dsw-alias-bg-elevated,#fff);box-shadow:0 8px 24px rgba(0,0,0,.16);z-index:100;display:flex;flex-direction:column;gap:2px}.auriga-launcher-fallback-item{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;cursor:pointer;text-align:left}.auriga-launcher-fallback-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.auriga-tools{margin:0;padding-left:18px;font-size:13px;display:grid;gap:4px}
.auriga-app>.auriga-settings,.auriga-tabpanel .auriga-settings{padding:0;height:100%;min-height:0}
.auriga-tabpanel:has(>.auriga-settings):not([hidden]){overflow:hidden;display:flex;flex-direction:column}
.auriga-tabpanel>.auriga-settings{flex:1;min-height:0}
.auriga-tabpanel:has(>.auriga-home):not([hidden]){overflow:hidden;display:flex;flex-direction:column;padding:0}
.auriga-tabpanel>.auriga-home{flex:1;min-height:0}
.auriga-appearance-page{box-sizing:border-box;height:100%;min-height:0;overflow:auto;padding:16px 20px 24px;display:flex;flex-direction:column;gap:12px}
.auriga-appearance-page>:first-child{min-width:0}
.auriga-appearance-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:0 12px;border:1px solid var(--auriga-line);border-radius:8px;font-size:14px}
.auriga-appearance-toggle .auriga-setting-switch:not([aria-checked=true]){background:color-mix(in srgb,var(--dsw-alias-label-secondary,CanvasText) 30%,var(--dsw-alias-bg-layer-1,Canvas));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-label-secondary,CanvasText) 45%,transparent)}
.auriga-appearance-toggle .auriga-setting-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,currentColor);outline-offset:2px}
.auriga-appearance-toggle .auriga-setting-switch:disabled{opacity:.5;cursor:default}
.auriga-memory-page{height:100%;min-height:0;overflow:auto;padding:clamp(12px,3vw,32px);box-sizing:border-box;container-type:inline-size}
.auriga-memory-content{max-width:1024px;margin-inline:auto;font-size:14px;line-height:1.5}
.auriga-memory-content .auriga-settings-card{margin-bottom:16px}
.auriga-memory-content .auriga-settings-card-header{flex-wrap:wrap;align-items:center}
.auriga-memory-content .auriga-settings-card-title{margin:0}
.auriga-memory-content .auriga-setting-row{padding-block:8px}
.auriga-memory-content .auriga-setting-row-label{overflow-wrap:anywhere}
.auriga-memory-content .auriga-setting-row-control,.auriga-memory-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;max-width:100%}
.auriga-memory-content .auriga-setting-input{min-width:0}
.auriga-memory-content :is(.auriga-setting-action,.auriga-setting-input,.auriga-setting-switch):focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}
.auriga-memory-toggle{display:inline-flex;align-items:center;gap:6px;font-size:13px}
.auriga-memory-toggle .auriga-setting-switch:not([aria-checked=true]){background:var(--dsw-alias-bg-layer-3,GrayText)}
.auriga-memory-toggle .auriga-setting-switch:disabled{opacity:.5;cursor:default}
.auriga-memory-content .auriga-setting-action:not(:disabled):not(.is-primary):hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-memory-path,.auriga-memory-secret-value{display:block;overflow-wrap:anywhere;white-space:pre-wrap}
.auriga-memory-form{display:grid;gap:8px;margin-top:12px;min-width:0}
.auriga-memory-form label{font-weight:500}
.auriga-memory-list{margin:4px 0 0;padding-inline-start:20px;overflow-wrap:anywhere}
.auriga-memory-diagnostic{margin-top:12px}
.auriga-memory-summary{display:flex;align-items:baseline;gap:8px 20px;flex-wrap:wrap}
.auriga-memory-summary strong{font-variant-numeric:tabular-nums}
@container (max-width:560px){.auriga-memory-content .auriga-setting-row{flex-direction:column;align-items:stretch;gap:8px}.auriga-memory-content .auriga-setting-row-control{justify-content:flex-start}}

@keyframes auriga-qr-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
.auriga-platform-login-dialog{width:min(368px,calc(100vw - 32px));max-width:calc(100vw - 32px);border-radius:16px;box-shadow:0 20px 48px rgba(0,0,0,.18)}
.auriga-login-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px}
.auriga-login-title{margin:0;font-size:16px;font-weight:600;letter-spacing:-.01em;line-height:1.35;color:var(--dsw-alias-label-primary,inherit);text-align:left}
.auriga-login-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-size:18px;line-height:1;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-content{display:flex;flex-direction:column;gap:14px;min-width:0}
.auriga-login-stage{min-height:248px;display:flex;flex-direction:column;justify-content:center;min-width:0}
.auriga-login-content .auriga-login-card{margin:0;padding:0;border:0;background:transparent;box-shadow:none;gap:12px}
.auriga-login-uac-panel{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;width:100%;min-height:248px;padding:4px 0}
.auriga-login-uac-frame{box-sizing:border-box;position:relative;width:184px;height:184px;padding:12px;flex:none;display:flex;align-items:center;justify-content:center;background:#fff;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 12%,transparent);border-radius:14px;box-shadow:0 6px 20px rgba(0,0,0,.07);overflow:hidden;transition:border-color .2s ease,box-shadow .2s ease}
.auriga-login-uac-frame[data-state="scanned"],.auriga-login-uac-frame[data-state="verifying"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 55%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 18%,transparent),0 6px 20px rgba(0,0,0,.06)}
.auriga-login-uac-frame svg{display:block;width:100%;height:100%}
.auriga-login-uac-placeholder{width:100%;height:100%;border-radius:8px;background:linear-gradient(90deg,rgba(128,128,128,.08) 25%,rgba(128,128,128,.16) 50%,rgba(128,128,128,.08) 75%);background-size:200% 100%;animation:auriga-qr-shimmer 1.4s ease-in-out infinite}
.auriga-login-uac-refresh{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;width:100%;height:100%;margin:0;padding:12px;border:0;border-radius:10px;background:rgba(15,23,42,.04);color:#334155;font:inherit;font-size:13px;font-weight:500;line-height:1.35;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-uac-refresh svg{width:22px;height:22px;transition:transform .25s ease}
.auriga-login-uac-refresh:hover{background:rgba(15,23,42,.08);color:#0f172a}
.auriga-login-uac-refresh:hover svg{transform:rotate(90deg)}
.auriga-login-uac-refresh:disabled{opacity:.6;cursor:default}
.auriga-login-uac-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:14px;text-align:center;font-size:13px;font-weight:600;line-height:1.45;background:rgba(255,255,255,.88);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);color:#0f172a}
.auriga-login-ttl{width:184px;height:3px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 10%,transparent);overflow:hidden}
.auriga-login-ttl>span{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb));transform-origin:left center;transition:transform .2s linear}
.auriga-login-uac-caption{margin:0;font-size:13px;font-weight:500;line-height:1.45;color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-uac-ttl{margin:-4px 0 0;font-size:12px;font-weight:400;line-height:1.4;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-login-error{margin:0;padding:8px 12px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 10%,transparent);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit);text-align:center;max-width:296px}
.auriga-login-card .auriga-scan{display:flex;flex-direction:column;align-items:center;gap:14px;width:100%}
.auriga-login-card .auriga-qr{align-self:center;width:auto;height:auto;margin:0;border:0;border-radius:0;overflow:visible;background:transparent;display:flex;flex-direction:column;align-items:center}
.auriga-login-card .auriga-qr-frame{position:relative;display:inline-flex;padding:12px;border-radius:14px;background:#fff;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 12%,transparent);box-shadow:0 6px 20px rgba(0,0,0,.07);overflow:hidden}
.auriga-login-card .auriga-qr svg{display:block}
.auriga-login-card .auriga-qr figcaption{position:static;margin-top:10px;padding:0;text-align:center;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-login-card .auriga-qr .auriga-qr-overlay{position:absolute;inset:0;margin:0;border-radius:14px;background:rgba(255,255,255,.88);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);color:#0f172a;font-size:13px;font-weight:600}
.auriga-login-card .auriga-scan form{width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:10px}
.auriga-login-card .auriga-scan form h4{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-card .auriga-scan form label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-login-card .auriga-scan form input:not([type=checkbox]),.auriga-login-card .auriga-scan form select{box-sizing:border-box;width:100%;padding:8px 11px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;transition:border-color .15s ease,box-shadow .15s ease}
.auriga-login-card .auriga-scan form input:not([type=checkbox]):focus,.auriga-login-card .auriga-scan form select:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb)) 20%,transparent)}
.auriga-login-card .auriga-scan form button[type=submit]{width:100%;min-height:38px;margin-top:4px;border-radius:8px;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit);font-weight:500;cursor:pointer;transition:filter .15s ease}
.auriga-login-card .auriga-scan form button[type=submit]:hover:not(:disabled){filter:brightness(1.06)}
.auriga-login-card>.auriga-actions{justify-content:center;margin-top:4px}
.auriga-login-switch-wrap{display:flex;justify-content:center;flex-wrap:wrap;gap:8px}
.auriga-login-footer{display:flex;align-items:center;justify-content:center;gap:6px;padding-top:10px;border-top:1px solid var(--auriga-line)}
.auriga-login-footer-sep{width:1px;height:10px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 18%,transparent);flex:none}
.auriga-login-link,.auriga-login-switch,.auriga-login-skip{margin:0;padding:4px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;line-height:1.4;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-link:hover,.auriga-login-switch:hover,.auriga-login-skip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-link:disabled,.auriga-login-switch:disabled,.auriga-login-skip:disabled{opacity:.5;cursor:default}
`;
    function failure(reason = 'unavailable') {
      if (
        ![
          'auth',
          'forbidden',
          'missing',
          'unsupported',
          'verification',
          'panelReload',
          'unavailable',
        ].includes(reason)
      )
        reason = 'unavailable';
      return Object.assign(new Error('Auriga DSH surface unavailable'), {
        reason,
      });
    }
    // Only local categories reach UI state. Server detail/code can contain private data.
    function responseFailure(response, body) {
      if (response.status === 401) return failure('auth');
      if (response.status === 403) return failure('forbidden');
      if (response.status === 404) return failure('missing');
      if (
        response.status === 426 ||
        body?.code === 'plugin.protocol_unsupported'
      )
        return failure('unsupported');
      if (
        [
          'common.unauthenticated',
          'common.validation_failed',
          'common.precondition_failed',
        ].includes(body?.code)
      )
        return failure('verification');
      return failure();
    }
    function localURL(path) {
      const base = new URL(document.baseURI);
      const url = new URL(path, document.baseURI);
      if (
        url.origin !== base.origin ||
        url.protocol !== base.protocol ||
        url.host !== base.host ||
        url.username ||
        url.password
      )
        throw failure('verification');
      return url;
    }
    // Reserved Edge mount. Only controls presentation. The browser cannot
    // select an audience or turn a local profile into an administrator.
    function cloudMount() {
      try {
        const base = new URL(document.baseURI);
        return (
          base.origin === window.location.origin &&
          (/^\/i\/ffffa7[a-f0-9]{2}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/$/.test(
            base.pathname,
          ) ||
            (base.pathname === '/' &&
              /^ffffa7[a-f0-9]{2}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\./.test(
                base.hostname,
              )))
        );
      } catch {
        return false;
      }
    }
    function bootstrapView(body) {
      if (!['standalone', 'connect'].includes(body?.mode))
        throw failure('missing');
      if (body.protocol !== 1) throw failure('unsupported');
      const version = (value) =>
        typeof value === 'string' &&
        /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
      const panel = body.localPanel;
      if (
        !['unconfigured', 'connected', 'disconnected'].includes(body.status) ||
        (body.status !== 'unconfigured' &&
          typeof body.connection?.connected !== 'boolean') ||
        panel?.source !== 'package' ||
        panel.entry !== 'auriga/local-panel.js' ||
        !version(body.pluginVersion) ||
        !version(panel.version) ||
        !/^sha384-[A-Za-z0-9+/=]+$/.test(panel.integrity)
      )
        throw failure('verification');
      return {
        mode: body.mode,
        protocol: body.protocol,
        pluginVersion: body.pluginVersion,
        panelVersion: panel.version,
        source: 'package',
        entry: localURL(panel.entry).href,
        integrity: panel.integrity,
        connection: body.connection,
        memberResourcesAvailable: body.memberResourcesAvailable === true,
        portalCatalog:
          cloudMount() &&
          ['admin', 'portal'].includes(body.cloudEntry) &&
          body.mode === 'connect' &&
          typeof body.portalCatalog?.ownerId === 'string' &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
            body.portalCatalog.ownerId,
          ) &&
          typeof body.portalCatalog.generation === 'string' &&
          /^[a-f0-9]{64}$/.test(body.portalCatalog.generation)
            ? Object.freeze({
                ownerId: body.portalCatalog.ownerId,
                generation: body.portalCatalog.generation,
                portal: true,
              })
            : undefined,
        cloudMessagingPaused:
          cloudMount() &&
          body.cloudEntry === 'portal' &&
          body.cloudMessagingPaused === true,
        cloudEntry:
          cloudMount() && ['admin', 'portal'].includes(body.cloudEntry)
            ? body.cloudEntry
            : undefined,
        fetch:
          body.mode === 'connect'
            ? makeFetch({ fetchBase: localURL('auriga/resources/').href })
            : undefined,
      };
    }
    function makeFetch(boot) {
      const base = new URL(boot.fetchBase);
      return (path, init) => {
        if (
          typeof path !== 'string' ||
          /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(path)
        )
          return Promise.reject(
            new TypeError('context.fetch only accepts platform API paths'),
          );
        const url = new URL(path.replace(/^\/+/, ''), base);
        if (
          url.origin !== base.origin ||
          url.protocol !== base.protocol ||
          url.host !== base.host
        )
          return Promise.reject(
            new TypeError('context.fetch only accepts same-origin paths'),
          );
        return fetch(url, {
          ...init,
          credentials: 'same-origin',
          redirect: 'manual',
        });
      };
    }
    // Uses only the public rc.3 Connection observables. Entry recovery never
    // replaces the native transport or replays a lifecycle/API write.
    function installEntryRecovery(ctx, showEntryHelp) {
      const connection = ctx.connection;
      if (
        !['state', 'generation'].every(
          (name) =>
            typeof connection?.[name]?.getSnapshot === 'function' &&
            typeof connection?.[name]?.subscribe === 'function',
        )
      ) {
        console.warn(
          'Auriga DSH entry recovery unavailable: Connection observables missing',
        );
        return () => {};
      }
      let base;
      try {
        base = new URL(document.baseURI);
      } catch {
        return () => {};
      }
      if (
        window.top !== window ||
        !['http:', 'https:'].includes(base.protocol) ||
        base.origin !== window.location.origin ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        !(
          /^\/i\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/$/.test(
            base.pathname,
          ) || base.pathname === '/'
        ) ||
        !window.location.pathname.startsWith(base.pathname)
      ) {
        console.info(
          'auriga.entry_recovery ' +
            JSON.stringify({
              event: 'scope_skipped',
              reason: 'unsupported_location',
            }),
        );
        return () => {};
      }
      const key = 'auriga.entry-recovery:' + base.pathname;
      let closed = false,
        navigated = false,
        epoch = 0,
        attempts = 0,
        settled = false;
      let generation = connection.generation.getSnapshot();
      // Timers are cancellable resources; deadlines are facts about this loss
      // cycle and must survive document visibility and browser wake events.
      let request, retryTimer, cycleTimer, deadline, lossStartedAt;
      let availability = false,
        qualifiedShortReads = 0;
      let nextProbeAt = 0;
      const now = () => window.performance.now();
      const trace = (event, reason, status) => {
        try {
          const state = connection.state.getSnapshot();
          console.info(
            'auriga.entry_recovery ' +
              JSON.stringify({
                event,
                reason,
                attempt: attempts,
                phase: availability ? 'availability' : 'short',
                state: ['connected', 'connecting', 'disconnected'].includes(
                  state,
                )
                  ? state
                  : 'initial',
                elapsedMs:
                  lossStartedAt === undefined
                    ? 0
                    : Math.max(0, Math.round(now() - lossStartedAt)),
                ...(Number.isInteger(status) && status >= 100 && status < 600
                  ? { status }
                  : {}),
              }),
          );
        } catch {
          /* diagnostics cannot change recovery or authorization */
        }
      };
      const cleanups = [];
      const cancel = () => {
        epoch++;
        if (request)
          nextProbeAt = Math.max(
            nextProbeAt,
            now() + (availability ? 10000 : 2000),
          );
        request?.abort();
        request = undefined;
        clearTimeout(retryTimer);
        retryTimer = undefined;
        clearTimeout(cycleTimer);
        cycleTimer = undefined;
      };
      const blocked = () => {
        try {
          return window.sessionStorage.getItem(key) !== null;
        } catch {
          return true;
        } // no automatic navigation without the loop fence
      };
      const pending = () =>
        ['connecting', 'disconnected'].includes(
          connection.state.getSnapshot(),
        ) && connection.generation.getSnapshot() === undefined;
      const current = (version) =>
        !closed &&
        !navigated &&
        epoch === version &&
        pending() &&
        deadline !== undefined &&
        now() < deadline &&
        !document.hidden;
      const scheduleProbe = (delay) => {
        const version = epoch;
        const timer = setTimeout(() => {
          if (closed || epoch !== version || retryTimer !== timer) return;
          retryTimer = undefined;
          void probe();
        }, delay);
        retryTimer = timer;
      };
      const stopAtLimit = (status) => {
        trace('cycle_stopped', 'attempt_limit', status);
        settled = true;
        cancel();
        showEntryHelp(true);
      };
      async function probe() {
        if (
          closed ||
          navigated ||
          request ||
          retryTimer ||
          settled ||
          blocked() ||
          !pending() ||
          document.hidden
        )
          return;
        if (deadline === undefined || now() >= deadline) {
          trace('cycle_stopped', 'deadline');
          settled = true;
          cancel();
          showEntryHelp(pending());
          return;
        }
        // Hiding cancels the pending timer and read, but a started read
        // has spent its allowance. On return, surface the stop once.
        if (attempts >= (availability ? 6 : 3)) {
          stopAtLimit();
          return;
        }
        // Returning from a hidden tab must restore the absolute deadline
        // even when the next permitted read would start after that deadline.
        const version = epoch;
        if (cycleTimer === undefined) {
          const until = deadline;
          cycleTimer = setTimeout(() => {
            if (closed || epoch !== version || deadline !== until) return;
            trace('cycle_stopped', 'deadline');
            settled = true;
            cancel();
            showEntryHelp(pending());
          }, deadline - now());
        }
        if (now() < nextProbeAt) {
          scheduleProbe(nextProbeAt - now());
          return;
        }
        const readDeadline = Math.min(deadline, now() + 6000),
          controller = new AbortController();
        request = controller;
        attempts++;
        trace('probe_started', 'read_only');
        let abort;
        const cancelled = new Promise((_, reject) => {
          abort = () => reject(new Error('entry probe cancelled'));
          controller.signal.addEventListener('abort', abort, { once: true });
        });
        let readTimedOut = false;
        const readTimer = setTimeout(() => {
          if (request !== controller) return;
          readTimedOut = true;
          trace('probe_timed_out', 'read_deadline');
          controller.abort();
        }, readDeadline - now());
        let outcome = 'stop';
        let status;
        try {
          outcome = await Promise.race([
            (async () => {
              // The existing exact health route bypasses interaction activity;
              // probing the native document would incorrectly touch idle time.
              const response = await fetch(
                new URL('_auriga/health', base).href,
                {
                  method: 'GET',
                  credentials: 'same-origin',
                  redirect: 'error',
                  cache: 'no-store',
                  headers: { Accept: 'application/problem+json' },
                  signal: controller.signal,
                },
              );
              status = response.status;
              // A revoked cloud route has its own terminal page at this
              // exact origin. No ticket, login redirect or auto-provisioning.
              if (
                [401, 403, 404].includes(status) &&
                response.headers.get('X-Auriga-Instance-Entry') ===
                  'cloud-expired' &&
                response.headers
                  .get('Content-Type')
                  ?.startsWith('application/problem+json')
              )
                return 'recover';
              if (
                [502, 503].includes(response.status) ||
                (!availability && response.status === 504)
              )
                return 'retry';
              if (
                response.status !== 401 ||
                response.headers.get('X-Auriga-Instance-Entry') !==
                  'required' ||
                !response.headers
                  .get('Content-Type')
                  ?.startsWith('application/problem+json')
              )
                return 'stop';
              const problem = await response.json().catch(() => null);
              return problem?.code === 'edge.unauthorized' &&
                problem.status === 401 &&
                problem.detail === 'instance cookie required'
                ? 'recover'
                : 'stop';
            })(),
            cancelled,
          ]);
        } catch (error) {
          outcome =
            controller.signal.aborted || error?.name === 'AbortError'
              ? 'stop'
              : 'retry';
        } finally {
          clearTimeout(readTimer);
          // Browser timers may run after a response continuation. The deadline
          // remains authoritative for HTTP, body and network-error completion.
          if (readTimedOut || now() >= readDeadline) {
            readTimedOut = true;
            outcome = 'stop';
            if (!controller.signal.aborted) {
              trace('probe_timed_out', 'read_deadline');
              controller.abort();
            }
          }
          controller.signal.removeEventListener('abort', abort);
          if (request === controller) request = undefined;
        }
        trace('probe_completed', outcome, status);
        if (!current(version)) return;
        // A timed-out read consumes its start without qualifying for
        // another phase. Other aborts and definitive replies stay quiet.
        if (readTimedOut && attempts >= (availability ? 6 : 3)) {
          stopAtLimit(status);
        } else if (
          outcome === 'recover' &&
          !controller.signal.aborted &&
          !blocked()
        ) {
          navigated = true;
          trace('navigation', 'edge_entry_required');
          cancel();
          // The top-level GET receives edge's fixed normal-open recovery page.
          // That page owns the tab marker and trusted cross-origin portal hop.
          window.location.replace(base.href);
        } else if (outcome === 'retry') {
          if (
            !availability &&
            !controller.signal.aborted &&
            (status === undefined || [502, 503].includes(status))
          )
            qualifiedShortReads++;
          // A missing edge is not an authentication verdict. Only three
          // completed availability failures admit the three low-frequency reads.
          // Their absolute cap remains anchored to the original connection loss.
          if (!availability && attempts === 3 && qualifiedShortReads === 3) {
            availability = true;
            trace('availability_wait', 'edge_unavailable', status);
          }
          if (attempts < (availability ? 6 : 3)) {
            const delay = availability ? 10000 : 2000;
            nextProbeAt = now() + delay;
            scheduleProbe(delay);
          } else {
            stopAtLimit(status);
          }
        } else {
          trace('cycle_stopped', 'non_entry_reply', status);
          settled = true;
          clearTimeout(cycleTimer);
          cycleTimer = undefined;
        }
      }
      const changed = (trigger = 'connection') => {
        if (closed) return;
        trace('trigger', trigger);
        const next = connection.generation.getSnapshot();
        if (next !== generation || !pending()) showEntryHelp(false);
        if (next !== generation) {
          cancel();
          generation = next;
          attempts = 0;
          settled = false;
          deadline = undefined;
          lossStartedAt = undefined;
          availability = false;
          qualifiedShortReads = 0;
          nextProbeAt = 0;
        }
        if (connection.state.getSnapshot() === 'connected' && next) {
          cancel();
          attempts = 0;
          settled = false;
          deadline = undefined;
          lossStartedAt = undefined;
          availability = false;
          qualifiedShortReads = 0;
          nextProbeAt = 0;
          try {
            window.sessionStorage.removeItem(key);
          } catch {
            /* retain fail-closed loop fence */
          }
        } else if (!pending()) cancel();
        else {
          lossStartedAt ??= now();
          deadline ??= lossStartedAt + 60000;
          if (document.hidden) cancel();
          else void probe();
        }
      };
      const resume = (trigger) => {
        if (!closed && !request) {
          changed(trigger);
        }
      };
      const stop = () => {
        if (closed) return;
        closed = true;
        trace('disposed', 'lifecycle');
        cancel();
        showEntryHelp(false);
        cleanups
          .splice(0)
          .reverse()
          .forEach((cleanup) => cleanup());
      };
      cleanups.push(
        connection.state.subscribe(() => changed('state')),
        connection.generation.subscribe(() => changed('generation')),
      );
      for (const event of ['focus', 'online']) {
        const wake = () => resume(event);
        window.addEventListener(event, wake);
        cleanups.push(() => window.removeEventListener(event, wake));
      }
      const visibility = () => changed('visibility');
      document.addEventListener('visibilitychange', visibility);
      cleanups.push(() =>
        document.removeEventListener('visibilitychange', visibility),
      );
      window.addEventListener('pagehide', stop);
      cleanups.push(() => window.removeEventListener('pagehide', stop));
      trace('installed', 'public_connection');
      changed('initial');
      return stop;
    }
    return {
      inject: ['slots', 'locale', 'theme'],
      apply(ctx) {
        // Resolve optional RPC services by their full names. Reading a property
        // on the remote namespace still requires a Cordis inject declaration.
        const getPluginManager = () => ctx.get?.('remote.pluginManager');
        const listInstalled = async () => {
          try {
            const result = await ctx.get?.('remote.pluginInventory')?.list();
            if (result?.ok === true) {
              try {
                const bundles = await getPluginManager()?.listBundles?.({});
                if (bundles?.ok === true && Array.isArray(bundles.value))
                  return {
                    ...result.value,
                    bundles: bundles.value.map((row) => ({
                      name: row.name,
                      version: row.version,
                      rows: row.rows?.map((entry) => ({
                        moduleName: entry.moduleName,
                      })),
                    })),
                  };
              } catch {
                /* Public inventory remains usable when management metadata is unavailable. */
              }
              return result.value;
            }
          } catch {
            /* Host errors must not cross the panel boundary. */
          }
          throw failure();
        };
        const pluginResult = (value) => {
          const restartRequired = value?.application === 'restart-required';
          if (restartRequired && cloudMount()) {
            nativeRestartPending = true;
            emit();
          }
          return { restartRequired };
        };
        const createNativePluginManager = () => {
          const managementErrorZh = {
            'management-required': '插件管理所需，无法停用或卸载。',
            unaddressable: '该组件没有可管理的配置项。',
            'unknown-plugin': '找不到该插件。',
            'invalid-spec': '插件名称或版本格式无效。',
            'ambiguous-install': '安装请求匹配了多个插件。',
            'not-bundle': '此包未声明为插件组合包。',
            'not-removable': '此插件无法卸载。',
            'stop-profile': '请先关闭当前运行环境。',
            'bundle-in-use': '此插件仍在使用中。',
            'stale-approval': '确认已过期，请重新操作。',
            'incompatible-version': '此插件与当前 DSH 版本不兼容。',
            'operation-error': 'DSH 报告了插件操作错误。',
          };
          function nativeVersionDetail(error) {
            if (
              error?.code !== 'incompatible-version' ||
              !Array.isArray(error.incompatible)
            )
              return '';
            const lines = [];
            for (const issue of error.incompatible) {
              if (
                !issue ||
                typeof issue.runtimeVersion !== 'string' ||
                !issue.runtimeVersion.trim() ||
                typeof issue.name !== 'string' ||
                typeof issue.version !== 'string' ||
                !issue.requirements ||
                typeof issue.requirements !== 'object' ||
                Array.isArray(issue.requirements)
              )
                continue;
              const ranges = Object.entries(issue.requirements)
                .filter(
                  ([key, range]) =>
                    (key === 'engines.dsh' ||
                      /^@deepseek-ai\/dsh(?:-[\w.-]+)?$/.test(key)) &&
                    typeof range === 'string' &&
                    range.trim(),
                )
                .map(([key, range]) => `${key} ${range}`);
              if (ranges.length)
                lines.push(
                  `DSH ${issue.runtimeVersion} · ${issue.name}@${issue.version} (${ranges.join(', ')})`,
                );
            }
            return [...new Set(lines)].join('\n').slice(0, 4000);
          }
          const formatNativeError = (error) => {
            if (error == null || error === '') return undefined;
            if (typeof error === 'string') return error;
            if (typeof error === 'object') {
              const message =
                nativeVersionDetail(error) ||
                (typeof error.message === 'string' && error.message.trim()) ||
                (typeof error.diagnostic === 'string' &&
                  error.diagnostic.trim()) ||
                '';
              const code =
                typeof error.code === 'string' ? error.code.trim() : '';
              if (
                !ctx.locale.getLocale().active.startsWith('en') &&
                Object.hasOwn(managementErrorZh, code)
              ) {
                const status = managementErrorZh[code];
                return message && message !== code
                  ? `${status} ${message}`
                  : status;
              }
              if (message && code && message !== code)
                return `${message} (${code})`;
              if (message) return message;
              if (code) return code;
            }
            return String(error);
          };
          const unwrap = (res) => {
            if (res?.ok !== true)
              throw new Error(
                formatNativeError(res?.error) || 'plugin_rpc_failed',
              );
            if (res.value?.error)
              throw new Error(
                formatNativeError(res.value.error) || 'plugin_rpc_failed',
              );
            return res.value;
          };
          const unwrapList = (res, label) => {
            if (res?.ok !== true)
              throw new Error(
                formatNativeError(res?.error) || `${label}_failed`,
              );
            if (!Array.isArray(res.value)) throw new Error(`${label}_invalid`);
            return res.value;
          };
          return {
            async inspect(packageName) {
              const api = getPluginManager();
              if (!api || typeof api.listBundles !== 'function') return null;
              const [bundlesRes, pluginsRes] = await Promise.all([
                api.listBundles({}),
                typeof api.listPlugins === 'function'
                  ? api.listPlugins()
                  : Promise.resolve({ ok: true, value: [] }),
              ]);
              const bundles = unwrapList(bundlesRes, 'list_bundles');
              const plugins =
                typeof api.listPlugins === 'function'
                  ? unwrapList(pluginsRes, 'list_plugins')
                  : [];
              const row = bundles.find((item) => item?.name === packageName);
              if (!row) return null;
              const byEntryId = new Map();
              for (const entry of plugins) {
                if (entry?.entryId) byEntryId.set(entry.entryId, entry);
              }
              const members = Array.isArray(row.rows) ? row.rows : [];
              const seen = new Set();
              const components = [];
              for (const member of members) {
                const live = member?.entryId
                  ? byEntryId.get(member.entryId)
                  : undefined;
                const entryId = live?.entryId ?? member?.entryId;
                const identity =
                  entryId ||
                  member?.rowId ||
                  live?.moduleName ||
                  member?.moduleName;
                if (!identity || seen.has(identity)) continue;
                seen.add(identity);
                components.push({
                  entryId: entryId || undefined,
                  moduleName:
                    live?.moduleName ?? member?.moduleName ?? row.name,
                  title:
                    live?.title ?? member?.title ?? live?.name ?? member?.name,
                  description: live?.description ?? member?.description,
                  meta: member?.meta ?? live?.meta,
                  enabled: Boolean(live?.enabled ?? member?.enabled),
                  fiberPhase: live?.fiberPhase ?? member?.fiberPhase,
                  error: formatNativeError(live?.error ?? member?.error),
                });
              }
              return {
                name: row.name,
                version: row.version,
                description: row.description,
                meta: row.meta,
                enabled: Boolean(row.enabled),
                installed: Boolean(row.installed),
                removable: row.removable !== false,
                source: typeof row.source === 'string' ? row.source : undefined,
                error: formatNativeError(row.error),
                components,
              };
            },
            async setBundleEnabled(name, enabled) {
              const api = getPluginManager();
              if (!api || typeof api.setBundleEnabled !== 'function')
                throw new Error('plugin_manager_unavailable');
              // Host PluginManager uses positional args, not an options object.
              const value = unwrap(await api.setBundleEnabled(name, enabled));
              return pluginResult(value);
            },
            async setPluginEnabled(entryId, enabled) {
              const api = getPluginManager();
              if (!api || typeof api.setPluginEnabled !== 'function')
                throw new Error('plugin_manager_unavailable');
              const value = unwrap(
                await api.setPluginEnabled(entryId, enabled),
              );
              return pluginResult(value);
            },
            async removeBundle(name) {
              const api = getPluginManager();
              if (!api || typeof api.removeBundle !== 'function')
                throw new Error('plugin_manager_unavailable');
              const value = unwrap(await api.removeBundle(name));
              return pluginResult(value);
            },
          };
        };
        const nativePluginManager = createNativePluginManager();
        const memberRequest = async (action, input, signal) => {
          let csrf;
          if (input !== undefined) {
            const status = await fetch(localURL('auriga/shell/status'), {
              signal,
              credentials: 'same-origin',
              redirect: 'error',
              cache: 'no-store',
            });
            if (!status.ok) throw failure('auth');
            const state = await status.json();
            if (!state.loggedIn || !state.csrf) throw failure('auth');
            csrf = state.csrf;
          }
          const response = await fetch(
            localURL('auriga/resources/local/' + action),
            {
              signal,
              credentials: 'same-origin',
              redirect: 'error',
              cache: 'no-store',
              ...(input === undefined
                ? {}
                : {
                    method: 'POST',
                    headers: {
                      'content-type': 'application/json',
                      'X-Auriga-CSRF': csrf,
                    },
                    body: JSON.stringify(input),
                  }),
            },
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok) {
            const code = body.code;
            const reason = [
              'resource.signature_invalid',
              'resource.digest_mismatch',
            ].includes(code)
              ? 'verification'
              : code === 'resource.storage_unavailable'
                ? 'setup'
                : ['common.conflict', 'common.precondition_failed'].includes(
                      code,
                    )
                  ? 'conflict'
                  : response.status === 401
                    ? 'auth'
                    : response.status === 403
                      ? 'forbidden'
                      : 'unavailable';
            throw Object.assign(failure(reason), {
              reason,
              resourceReason: body.reason,
              trace: /^[a-f0-9]{32}$/.test(body.trace_id)
                ? body.trace_id
                : undefined,
            });
          }
          return body;
        };
        const memberResources = {
          list: (signal) => memberRequest('installations', undefined, signal),
          apply: (input, signal) => memberRequest('actions', input, signal),
        };
        let disposed = false;
        const cleanups = [];
        const own = (cleanup) => {
          if (typeof cleanup !== 'function') return undefined;
          let active = true;
          const once = () => {
            if (active) {
              active = false;
              cleanup();
            }
          };
          cleanups.push(once);
          return once;
        };
        // Both Cordis disposal and an explicit host disposal are idempotent.
        const effect = (install, label) => {
          const cleanup = own(install());
          ctx.effect?.(() => cleanup, label);
        };
        effect(
          () => ctx.locale.register(NS, { zh, en }),
          'auriga-shell: dictionaries',
        );
        const t = ctx.locale.bind(NS);
        // Only the managed cloud shell has a known normal entry. This notice
        // observes the bounded check. It has no URL, draft or network access.
        let entryHelp = false;
        const entryListeners = new Set();
        const showEntryHelp = (next) => {
          if (entryHelp === next) return;
          entryHelp = next;
          entryListeners.forEach((notify) => notify());
        };
        function EntryHelp() {
          const [, notify] = React.useReducer((value) => value + 1, 0);
          React.useEffect(() => {
            entryListeners.add(notify);
            // The first read can finish between render and subscription.
            notify();
            return () => entryListeners.delete(notify);
          }, []);
          if (!entryHelp) return null;
          return h(
            'aside',
            {
              className: 'auriga-entry-help',
              'aria-label': t('entryHelpTitle'),
            },
            h(
              'div',
              { role: 'status' },
              h('strong', null, t('entryHelpTitle')),
              h('p', null, t('entryHelpText')),
            ),
            h(
              'button',
              { type: 'button', onClick: () => showEntryHelp(false) },
              t('dismiss'),
            ),
          );
        }
        if (cloudMount())
          effect(() => {
            try {
              return ctx.slots.inject('shell.overlay', () =>
                ctx.slots.register(
                  {
                    name: 'shell.overlay',
                    id: 'auriga-entry-help',
                    locale: NS,
                  },
                  EntryHelp,
                ),
              );
            } catch {
              // Older hosts may not have this public slot.
            }
          }, 'auriga-shell: entry help');
        effect(
          () =>
            ctx.inject?.(['connection'], (scope) => {
              scope.effect(
                () => installEntryRecovery(scope, showEntryHelp),
                'auriga-shell: entry recovery',
              );
            }),
          'auriga-shell: entry connection',
        );
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        own(() => style.remove());
        const hostScheme = (snapshot) =>
          ['dark', 'light'].includes(snapshot?.active?.colorScheme)
            ? snapshot.active.colorScheme
            : undefined;
        const listeners = new Set();
        const state = {
          locale: ctx.locale.getLocale().active,
          theme: hostScheme(ctx.theme?.getTheme()),
          toast: undefined,
        };
        // DSH can override the OS theme without enabling the optional skin.
        // Feed all brand slots from the same live host snapshot.
        const syncBrandScheme = (scheme) => {
          const root = document.documentElement;
          if (scheme) root?.setAttribute('data-auriga-brand-scheme', scheme);
          else root?.removeAttribute('data-auriga-brand-scheme');
        };
        syncBrandScheme(state.theme);
        own(() => syncBrandScheme(undefined));
        const emit = () => {
          if (!disposed) listeners.forEach((fn) => fn());
        };
        effect(
          () =>
            ctx.on('locale/change', (snapshot) => {
              state.locale = snapshot.active;
              emit();
            }),
          'auriga-shell: locale',
        );
        effect(
          () =>
            ctx.on('theme/change', (snapshot) => {
              state.theme = hostScheme(snapshot);
              syncBrandScheme(state.theme);
              emit();
            }),
          'auriga-shell: theme',
        );
        const controllers = new Set();
        const timers = new Set();
        const scripts = new Set();
        const later = (fn, delay) => {
          const timer = setTimeout(() => {
            timers.delete(timer);
            fn();
          }, delay);
          timers.add(timer);
          return timer;
        };
        const clearTimer = (timer) => {
          clearTimeout(timer);
          timers.delete(timer);
        };
        // Profile-local presentation only. No receipts, platform identity or
        // mutation capability is stored or inferred from these native rows.
        let nativeSnapshot;
        let nativePending;
        let nativeFailed = false;
        let nativeReadAt = 0;
        const readNativeInventory = (refresh = false) => {
          if (disposed || nativePending) return nativePending;
          const complete =
            !nativeFailed &&
            nativeSnapshot?.availability.plugins === 'available' &&
            nativeSnapshot?.availability.skills === 'available';
          if (
            !refresh &&
            nativeReadAt &&
            Date.now() - nativeReadAt < (complete ? 30_000 : 2_000)
          )
            return;
          const controller = new AbortController();
          controllers.add(controller);
          const timeout = later(() => controller.abort(), 10_000);
          nativePending = Promise.resolve()
            .then(async () => {
              const response = await fetch(
                localURL('auriga/resources/catalog/local-inventory'),
                {
                  credentials: 'same-origin',
                  redirect: 'error',
                  cache: 'no-store',
                  signal: controller.signal,
                  ...(refresh
                    ? { headers: { 'X-Auriga-Inventory-Refresh': '1' } }
                    : {}),
                },
              );
              if (!response.ok) {
                if ([401, 403].includes(response.status))
                  nativeSnapshot = undefined;
                throw failure();
              }
              const value = await response.json();
              if (
                !Array.isArray(value?.localResources) ||
                value.localResources.length > 10000 ||
                !['plugins', 'skills'].every((kind) =>
                  ['available', 'unknown'].includes(
                    value.localInventory?.[kind],
                  ),
                )
              )
                throw failure();
              const rows = new Map();
              for (const row of value.localResources) {
                if (
                  !['skill', 'plugin'].includes(row?.kind) ||
                  typeof row.name !== 'string' ||
                  !row.name ||
                  row.name.length > 1024
                )
                  throw failure();
                const id = row.kind + ':' + row.name;
                rows.set(id, {
                  id,
                  kind: row.kind,
                  name: row.name,
                  enabled:
                    typeof row.enabled === 'boolean' ? row.enabled : undefined,
                  version:
                    typeof row.version === 'string'
                      ? row.version.slice(0, 128)
                      : '',
                });
              }
              // A partial observation does not prove a previous row was removed.
              for (const row of nativeSnapshot?.rows ?? []) {
                if (
                  !rows.has(row.id) &&
                  value.localInventory[
                    row.kind === 'plugin' ? 'plugins' : 'skills'
                  ] === 'unknown'
                )
                  rows.set(row.id, row);
              }
              if (!disposed && !controller.signal.aborted) {
                nativeSnapshot = {
                  rows: [...rows.values()],
                  availability: value.localInventory,
                };
                nativeFailed = false;
              }
            })
            .catch(() => {
              nativeFailed = true;
            })
            .finally(() => {
              nativeReadAt = Date.now();
              nativePending = undefined;
              clearTimer(timeout);
              controllers.delete(controller);
              emit();
            });
          emit();
          return nativePending;
        };
        const requestBootstrap = async (signal) => {
          const controller = new AbortController();
          controllers.add(controller);
          const abort = () => controller.abort();
          signal.addEventListener('abort', abort, { once: true });
          const timer = later(abort, 15_000);
          try {
            if (disposed || signal.aborted) throw failure();
            // An abort race also settles non-cooperative host fetch implementations.
            return await Promise.race([
              (async () => {
                const response = await fetch(localURL('auriga/bootstrap'), {
                  credentials: 'same-origin',
                  cache: 'no-store',
                  redirect: 'error',
                  signal: controller.signal,
                });
                const body = await response.json().catch(() => ({}));
                if (!response.ok) throw responseFailure(response, body);
                return bootstrapView(body);
              })(),
              new Promise((_, reject) =>
                controller.signal.addEventListener(
                  'abort',
                  () => reject(failure()),
                  { once: true },
                ),
              ),
            ]);
          } catch (error) {
            throw failure(error?.reason);
          } finally {
            clearTimer(timer);
            signal.removeEventListener('abort', abort);
            controllers.delete(controller);
          }
        };
        let panelPending;
        const ensurePanel = (boot, signal) => {
          if (disposed || signal.aborted) return Promise.reject(failure());
          const identity = `${boot.source}:${boot.entry}:${boot.integrity}`;
          let pending = panelPending;
          if (pending && pending.identity !== identity)
            return Promise.reject(failure('verification'));
          let script;
          if (!pending) {
            const existing = customElements.get(ELEMENT);
            // An interrupted module can register after its loader was cancelled.
            // A registered element cannot be replaced in the current document.
            // Never reuse it without proof of the exact identity.
            if (existing)
              return loadedPanels.get(existing) === identity
                ? Promise.resolve()
                : Promise.reject(failure('panelReload'));
            // A fresh URL fragment isolates this attempt in the browser module map.
            // The network resource and its manifest SRI remain unchanged.
            const moduleURL = new URL(boot.entry);
            moduleURL.hash =
              'auriga-' +
              Array.from(
                window.crypto.getRandomValues(new Uint32Array(4)),
                (n) => n.toString(16),
              ).join('-');
            const el = document.createElement('script');
            el.type = 'module';
            el.src = moduleURL.href;
            el.integrity = boot.integrity;
            el.crossOrigin = 'anonymous';
            el.dataset.aurigaPanel = '';
            const waiters = new Set();
            const finish = (error) => {
              if (!scripts.delete(el)) return;
              panelPending = undefined;
              clearTimer(timer);
              el.onload = null;
              el.onerror = null;
              el.remove();
              for (const settle of waiters) settle(error);
            };
            const cancel = () => finish(failure());
            const timer = later(cancel, 10_000);
            scripts.add(el);
            el.onload = async () => {
              try {
                // onload proves this exact URL passed browser SRI. Import the same
                // cached module namespace, never a second unverified module URL.
                const module = await import(moduleURL.href);
                if (!scripts.has(el) || disposed) return;
                const Constructor = module.AurigaTeamPanel;
                if (
                  typeof Constructor !== 'function' ||
                  !(Constructor.prototype instanceof window.HTMLElement) ||
                  customElements.get(ELEMENT) !== Constructor
                )
                  throw failure('verification');
                loadedPanels.set(Constructor, identity);
                finish();
              } catch {
                finish(failure('verification'));
              }
            };
            el.onerror = cancel;
            el.cancel = cancel;
            panelPending = pending = { identity, waiters, cancel };
            script = el;
          }
          return new Promise((resolve, reject) => {
            const settle = (error) => {
              signal.removeEventListener('abort', abort);
              pending.waiters.delete(settle);
              if (error) reject(error);
              else resolve();
            };
            const abort = () => {
              settle(failure());
              if (pending.waiters.size === 0) pending.cancel();
            };
            pending.waiters.add(settle);
            signal.addEventListener('abort', abort, { once: true });
            if (script) document.head.append(script);
          });
        };

        const useHostState = () => {
          const [, bump] = React.useReducer((n) => n + 1, 0);
          React.useEffect(() => {
            listeners.add(bump);
            return () => listeners.delete(bump);
          }, []);
          return state;
        };
        let readyBoot;
        let selectedTab = 'overview';
        let panelElement;
        let detachPanel;
        const useBootstrap = (panel = false) => {
          const [phase, setPhase] = React.useState(() =>
            readyBoot
              ? { status: 'ready', boot: readyBoot }
              : { status: 'loading' },
          );
          const [attempt, setAttempt] = React.useState(0);
          React.useEffect(() => {
            if (readyBoot && attempt === 0) {
              setPhase((current) =>
                current.boot === readyBoot && current.status === 'ready'
                  ? current
                  : { status: 'ready', boot: readyBoot },
              );
              return;
            }
            let alive = true;
            let currentBoot;
            const controller = new AbortController();
            setPhase({ status: 'loading' });
            requestBootstrap(controller.signal)
              .then(async (boot) => {
                currentBoot = boot;
                if (panel && alive && !disposed) {
                  setPhase({ status: 'loading', boot });
                  await ensurePanel(boot, controller.signal);
                  if (alive && !disposed) readyBoot = boot;
                }
                if (alive && !disposed) setPhase({ status: 'ready', boot });
              })
              .catch((error) => {
                if (alive && !disposed)
                  setPhase({
                    status: 'error',
                    reason: error?.reason ?? 'unavailable',
                    boot: currentBoot,
                  });
              });
            return () => {
              alive = false;
              controller.abort();
            };
          }, [attempt]);
          return [phase, () => setAttempt((n) => n + 1)];
        };
        const notice = (phase, retry, refresh = false) =>
          h(
            'div',
            {
              className: 'auriga-shell-status',
              role: phase.status === 'error' ? 'alert' : 'status',
              'aria-live': 'polite',
            },
            h(
              'span',
              null,
              t(
                phase.status === 'loading'
                  ? 'loading'
                  : phase.status === 'ready'
                    ? phase.boot.connection
                      ? phase.boot.connection.connected
                        ? 'connected'
                        : 'disconnected'
                      : 'unconfigured'
                    : phase.reason,
              ),
            ),
            phase.reason === 'panelReload'
              ? h(
                  'button',
                  { type: 'button', onClick: () => window.location.reload() },
                  t('reloadPage'),
                )
              : phase.status !== 'loading' &&
                  h(
                    'button',
                    { type: 'button', onClick: retry },
                    t(
                      refresh && phase.status === 'ready' ? 'refresh' : 'retry',
                    ),
                  ),
          );
        // A worker's admitted messaging scope never becomes a desktop account.
        function cloudMessagingSession(state) {
          return (
            cloudMount() &&
            state?.cloudWorker === true &&
            !state.statusStale &&
            !!state.csrf &&
            typeof state.cloudGeneration === 'string' &&
            /^[a-f0-9]{64}$/.test(state.cloudGeneration)
          );
        }
        function messagingScope(state) {
          if (!state?.csrf || state.statusStale || shellSignOutFence) return;
          if (state.cloudWorker) {
            if (
              !cloudMessagingSession(state) ||
              state.network?.connected !== true ||
              (state.network.messagingState &&
                state.network.messagingState !== 'ready')
            )
              return;
            return { owner: 'cloud-worker', generation: state.cloudGeneration };
          }
          if (state.loggedIn)
            return {
              owner: state.account?.subject,
              generation: catalogGenerationOf(state.account),
            };
        }
        const consentRequest = async (action, input) => {
          const write = input !== undefined;
          let csrf;
          {
            const channel = statusChannels[shellStatusPath];
            let state = channel.get().value;
            if (write || !state) state = await channel.read();
            if (!state) throw failure();
            if (state.capabilities?.consent !== true) {
              if (!write) return null;
              throw failure('auth');
            }
            if (write && (!state.loggedIn || !state.csrf))
              throw failure('auth');
            csrf = state.csrf;
          }
          const response = await fetch(
            localURL('auriga/shell/consent/' + action),
            {
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              ...(write
                ? {
                    method: 'POST',
                    headers: {
                      'content-type': 'application/json',
                      ...(csrf ? { 'X-Auriga-CSRF': csrf } : {}),
                    },
                    body: JSON.stringify(input),
                  }
                : {}),
            },
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok)
            throw Object.assign(failure(), {
              reason: body.reason === 'cooldown' ? 'cooldown' : 'unavailable',
            });
          return body;
        };
        const consentBridge = {
          snapshot: () => consentRequest('snapshot'),
          decide: (input) => consentRequest('decide', input),
          setDefault: (layer, mode) =>
            consentRequest('default', { layer, mode }),
          revoke: (input) => consentRequest('revoke', input),
        };
        function ConsentSection({ settings = false, receiveAtNode = false }) {
          useHostState();
          const api = consentBridge;
          const readSnapshot = async () => {
            const snapshot = await api.snapshot();
            if (snapshot === null) return null;
            if (
              !snapshot ||
              !Array.isArray(snapshot.pending) ||
              !Array.isArray(snapshot.rules) ||
              !Number.isSafeInteger(snapshot.policyRevision) ||
              !snapshot.defaults ||
              !['conversation', 'execution'].every((layer) =>
                ['ask_each', 'same_org', 'allowlist', 'deny_all'].includes(
                  snapshot.defaults[layer],
                ),
              ) ||
              snapshot.organization?.available !== true ||
              typeof snapshot.organization.revision !== 'string' ||
              !['conversation', 'execution'].every((layer) =>
                ['allow', 'ask_each', 'deny_all'].includes(
                  snapshot.organization[layer],
                ),
              )
            )
              throw failure();
            return snapshot;
          };
          const [view, setView] = React.useState(null);
          const [status, setStatus] = React.useState('checking');
          const [revision, reload] = React.useReducer((n) => n + 1, 0);
          const [scopes, setScopes] = React.useState({});
          const [listQuery, setListQuery] = React.useState({
            allow_source: '',
            block: '',
          });
          const [openSelect, setOpenSelect] = React.useState('');
          const active = React.useRef(false);
          const busy = React.useRef(false);
          const generation = React.useRef(0);
          React.useEffect(() => {
            generation.current++;
            active.current = true;
            let current = true;
            setView(null);
            setStatus('checking');
            setOpenSelect('');
            if (api) {
              Promise.resolve()
                .then(() => readSnapshot())
                .then(
                  (snapshot) => {
                    if (current) {
                      setView(snapshot);
                      setStatus(snapshot === null ? 'unsupported' : 'ready');
                    }
                  },
                  () => {
                    if (current) setStatus('failed');
                  },
                );
            }
            return () => {
              current = false;
              active.current = false;
            };
          }, [api, revision]);
          React.useEffect(() => {
            if (!openSelect) return;
            const close = () => setOpenSelect('');
            const timer = setTimeout(() => {
              document.addEventListener('click', close);
            }, 0);
            return () => {
              clearTimeout(timer);
              document.removeEventListener('click', close);
            };
          }, [openSelect]);
          const change = async (operation) => {
            if (busy.current || !active.current) return;
            const attempt = generation.current;
            const current = () =>
              active.current && generation.current === attempt;
            busy.current = true;
            setStatus('loading');
            setView(null);
            try {
              await operation();
              if (!current()) return;
              const snapshot = await readSnapshot();
              if (current()) {
                setView(snapshot);
                setStatus(snapshot === null ? 'unsupported' : 'ready');
              }
            } catch (error) {
              // A rejected or uncertain write is never replayed automatically.
              if (current()) {
                setView(null);
                setStatus(error?.reason === 'cooldown' ? 'cooldown' : 'failed');
              }
            } finally {
              busy.current = false;
            }
          };
          const layerName = (layer) =>
            t(
              layer === 'conversation' ? 'conversationLayer' : 'executionLayer',
            );
          const layers = receiveAtNode
            ? ['execution']
            : ['conversation', 'execution'];
          const sourceName = (source) =>
            `${source.realm}.${source.node} / ${source.userId}`;
          const memberPrimary = (source) => {
            for (const key of ['displayName', 'name', 'userId']) {
              const value = source?.[key];
              if (typeof value === 'string' && value.trim())
                return value.trim();
            }
            return '';
          };
          const memberSecondary = (source) => {
            for (const key of ['empNo', 'employeeNo']) {
              const value = source?.[key];
              if (typeof value === 'string' && value.trim())
                return value.trim();
            }
            const node = [source?.realm, source?.node]
              .filter((v) => typeof v === 'string' && v.trim())
              .join('.');
            return node;
          };
          const memberDepartment = (source) => {
            const value = source?.department;
            return typeof value === 'string' && value.trim()
              ? value.trim()
              : '';
          };
          const modeOptions = [
            'ask_each',
            'same_org',
            'allowlist',
            'deny_all',
          ].map((mode) => ({
            value: mode,
            label: t(mode),
            description: t(mode + 'Hint'),
          }));
          const iconSvg = (paths, size = 18) =>
            h(
              'svg',
              {
                width: size,
                height: size,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.8,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                'aria-hidden': true,
                className: 'auriga-settings-card-icon',
              },
              ...paths.map((d, i) => h('path', { key: i, d })),
            );
          const settingsContent =
            status === 'ready' &&
            h(
              React.Fragment,
              null,
              h(
                'section',
                { className: 'auriga-settings-card' },
                h(
                  'div',
                  { className: 'auriga-settings-card-header' },
                  h(
                    'div',
                    { className: 'auriga-settings-card-brand' },
                    iconSvg([
                      'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
                      'm9 12 2 2 4-4',
                    ]),
                    h(
                      'span',
                      { className: 'auriga-settings-card-title' },
                      t('defaultPolicy'),
                    ),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'auriga-setting-action is-quiet is-compact',
                      onClick: () => reload(),
                    },
                    t('refresh'),
                  ),
                ),
                h(
                  'div',
                  { className: 'auriga-settings-card-body' },
                  ...layers.map((layer) => {
                    const locked = view.organization[layer] !== 'allow';
                    const value = locked
                      ? view.organization[layer]
                      : view.defaults[layer];
                    return h(
                      'div',
                      { key: layer },
                      h(
                        'div',
                        { className: 'auriga-setting-row' },
                        h(
                          'div',
                          { className: 'auriga-setting-row-meta' },
                          h(
                            'div',
                            { className: 'auriga-setting-row-copy' },
                            h(
                              'div',
                              { className: 'auriga-setting-row-label' },
                              layerName(layer),
                            ),
                            h(
                              'div',
                              { className: 'auriga-setting-row-desc' },
                              t(
                                layer === 'conversation'
                                  ? 'conversationLayerHint'
                                  : 'executionLayerHint',
                              ),
                            ),
                          ),
                        ),
                        h(
                          'div',
                          { className: 'auriga-setting-row-control' },
                          (() => {
                            const open = openSelect === layer;
                            const selected =
                              modeOptions.find((o) => o.value === value) ??
                              modeOptions[0];
                            return h(
                              'div',
                              {
                                className:
                                  'auriga-setting-select is-rich' +
                                  (open ? ' is-open' : ''),
                              },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'auriga-setting-select-trigger',
                                  'aria-label': layerName(layer),
                                  'aria-haspopup': 'listbox',
                                  'aria-expanded': open,
                                  disabled: !!locked,
                                  onClick: (event) => {
                                    event.stopPropagation();
                                    if (!locked)
                                      setOpenSelect(open ? '' : layer);
                                  },
                                },
                                selected?.label ?? value ?? '',
                                h(
                                  'span',
                                  {
                                    className: 'auriga-setting-select-chevron',
                                    'aria-hidden': true,
                                  },
                                  '▾',
                                ),
                              ),
                              open &&
                                h(
                                  'div',
                                  {
                                    className: 'auriga-setting-select-menu',
                                    role: 'listbox',
                                  },
                                  ...modeOptions.map((option) => {
                                    const active = option.value === value;
                                    return h(
                                      'button',
                                      {
                                        key: option.value,
                                        type: 'button',
                                        role: 'option',
                                        className:
                                          'auriga-setting-select-option is-rich' +
                                          (active ? ' is-selected' : ''),
                                        'aria-selected': active,
                                        onClick: (event) => {
                                          event.stopPropagation();
                                          setOpenSelect('');
                                          if (option.value !== value && !locked)
                                            return change(() =>
                                              api.setDefault(
                                                layer,
                                                option.value,
                                              ),
                                            );
                                        },
                                      },
                                      h(
                                        'span',
                                        {
                                          className:
                                            'auriga-setting-select-option-copy',
                                        },
                                        h(
                                          'span',
                                          {
                                            className:
                                              'auriga-setting-select-option-label',
                                          },
                                          option.label,
                                        ),
                                        option.description
                                          ? h(
                                              'span',
                                              {
                                                className:
                                                  'auriga-setting-select-option-desc',
                                              },
                                              option.description,
                                            )
                                          : null,
                                      ),
                                      active
                                        ? h(
                                            'svg',
                                            {
                                              className:
                                                'auriga-setting-select-check',
                                              width: 14,
                                              height: 14,
                                              viewBox: '0 0 24 24',
                                              fill: 'none',
                                              stroke: 'currentColor',
                                              strokeWidth: 1.8,
                                              strokeLinecap: 'round',
                                              strokeLinejoin: 'round',
                                              'aria-hidden': true,
                                            },
                                            h('path', {
                                              d: 'M20 6 9 17l-5-5',
                                            }),
                                          )
                                        : null,
                                    );
                                  }),
                                ),
                            );
                          })(),
                        ),
                      ),
                      locked &&
                        h(
                          'p',
                          { className: 'auriga-settings-card-group-hint' },
                          t('locked') + view.organization.revision,
                        ),
                    );
                  }),
                ),
              ),
              h(
                'section',
                { className: 'auriga-settings-card' },
                h(
                  'div',
                  { className: 'auriga-settings-card-header' },
                  h(
                    'div',
                    { className: 'auriga-settings-card-brand' },
                    iconSvg([
                      'm3 17 2 2 4-4',
                      'm3 7 2 2 4-4',
                      'M13 6h8',
                      'M13 12h8',
                      'M13 18h8',
                    ]),
                    h(
                      'span',
                      { className: 'auriga-settings-card-title' },
                      t('allowLists'),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'auriga-settings-card-body' },
                  ...['allow_source', 'block'].map((choice) => {
                    const rules = view.rules.filter(
                      (rule) =>
                        rule.choice === choice &&
                        (!receiveAtNode || rule.layer === 'execution'),
                    );
                    const query = (listQuery[choice] || '')
                      .trim()
                      .toLowerCase();
                    const visible = query
                      ? rules.filter((rule) => {
                          const hay = [
                            memberPrimary(rule.source),
                            memberSecondary(rule.source),
                            memberDepartment(rule.source),
                            sourceName(rule.source),
                            layerName(rule.layer),
                            t(rule.scope),
                          ]
                            .filter(Boolean)
                            .join(' ')
                            .toLowerCase();
                          return hay.includes(query);
                        })
                      : rules;
                    return h(
                      'details',
                      { key: choice, className: 'auriga-consent-list' },
                      h(
                        'summary',
                        { className: 'auriga-consent-list-entry' },
                        h(
                          'div',
                          { className: 'auriga-consent-list-entry-meta' },
                          h(
                            'div',
                            { className: 'auriga-consent-list-entry-title' },
                            t(choice === 'block' ? 'blocked' : 'persistent'),
                          ),
                          h(
                            'div',
                            { className: 'auriga-consent-list-entry-count' },
                            `${rules.length} ${t('listCount')}`,
                          ),
                        ),
                        h(
                          'span',
                          { className: 'auriga-consent-list-entry-count' },
                          t('listOpen'),
                        ),
                      ),
                      h(
                        'div',
                        { className: 'auriga-consent-list-panel' },
                        rules.length > 8 &&
                          h('input', {
                            className:
                              'auriga-setting-input auriga-consent-list-search',
                            'aria-label': t('listSearch'),
                            placeholder: t('listSearch'),
                            value: listQuery[choice] || '',
                            onChange: (event) =>
                              setListQuery((old) => ({
                                ...old,
                                [choice]: event.target.value,
                              })),
                          }),
                        rules.length === 0 &&
                          h(
                            'p',
                            { className: 'auriga-settings-card-empty' },
                            t('noRules'),
                          ),
                        ...visible.map((rule) => {
                          const primary = memberPrimary(rule.source);
                          const secondary = memberSecondary(rule.source);
                          const department = memberDepartment(rule.source);
                          return h(
                            'div',
                            {
                              key: rule.id,
                              className: 'auriga-consent-member',
                            },
                            h(
                              'div',
                              { className: 'auriga-consent-member-copy' },
                              h(
                                'div',
                                { className: 'auriga-consent-member-name' },
                                h(
                                  'span',
                                  {
                                    className: 'auriga-consent-member-primary',
                                  },
                                  primary || sourceName(rule.source),
                                ),
                                secondary
                                  ? h(
                                      'span',
                                      {
                                        className:
                                          'auriga-consent-member-secondary',
                                      },
                                      secondary,
                                    )
                                  : null,
                              ),
                              h(
                                'div',
                                { className: 'auriga-consent-member-desc' },
                                [
                                  layerName(rule.layer),
                                  t(rule.scope),
                                  department,
                                ]
                                  .filter(Boolean)
                                  .join(' · '),
                              ),
                            ),
                            h(
                              'button',
                              {
                                type: 'button',
                                className:
                                  'auriga-setting-action is-compact is-quiet',
                                onClick: () =>
                                  change(() =>
                                    api.revoke({
                                      layer: rule.layer,
                                      ruleId: rule.id,
                                    }),
                                  ),
                              },
                              t('revoke'),
                            ),
                          );
                        }),
                      ),
                    );
                  }),
                  h(
                    'p',
                    { className: 'auriga-settings-card-group-hint' },
                    t('revokeHint'),
                  ),
                ),
              ),
            );
          const pending =
            status === 'ready'
              ? view.pending.filter(
                  (row) => !receiveAtNode || row.request.layer === 'execution',
                )
              : [];
          const pendingContent =
            status === 'ready' &&
            (!settings || (receiveAtNode && pending.length > 0)) &&
            h(
              'div',
              null,
              h('p', null, t('previewHint')),
              h('p', null, t('onceHint')),
              pending.length === 0 && h('p', null, t('empty')),
              ...pending.map((row) => {
                const { layer, requestId } = row.request;
                const key = JSON.stringify([layer, requestId]);
                const scope = scopes[key] ?? '';
                return h(
                  'article',
                  { key },
                  h('h4', null, layerName(layer)),
                  h('p', null, t('verified') + ': ' + sourceName(row.source)),
                  h('strong', null, t('external')),
                  // Text child only: no markdown, HTML or automatic link handling.
                  h(
                    'pre',
                    { dir: 'auto' },
                    String(row.preview ?? '').slice(0, 1000),
                  ),
                  h(
                    'label',
                    null,
                    t('scope'),
                    h(
                      'select',
                      {
                        'aria-label': t('scope') + ' · ' + layerName(layer),
                        value: scope,
                        onChange: (event) =>
                          setScopes((old) => ({
                            ...old,
                            [key]: event.target.value,
                          })),
                      },
                      h('option', { value: '' }, t('chooseScope')),
                      ...['source_node', 'source_user'].map((value) =>
                        h('option', { key: value, value }, t(value)),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'auriga-consent-actions' },
                    ...['allow_once', 'allow_source', 'deny', 'block'].map(
                      (choice) =>
                        h(
                          'button',
                          {
                            key: choice,
                            type: 'button',
                            disabled:
                              (choice === 'allow_source' ||
                                choice === 'block') &&
                              !scope,
                            onClick: () => {
                              if (
                                (choice === 'allow_source' ||
                                  choice === 'block') &&
                                !scope
                              )
                                return;
                              return change(() =>
                                api.decide({
                                  layer,
                                  requestId,
                                  choice,
                                  ...(choice === 'allow_source' ||
                                  choice === 'block'
                                    ? { sourceScope: scope }
                                    : {}),
                                  expectedRevision: view.policyRevision,
                                }),
                              );
                            },
                          },
                          t(choice),
                        ),
                    ),
                  ),
                );
              }),
            );
          const content = !api
            ? h('p', { role: 'status' }, t('consentMissing'))
            : status !== 'ready'
              ? h(
                  'div',
                  { role: 'status' },
                  t(
                    status === 'loading'
                      ? 'loading'
                      : status === 'cooldown'
                        ? 'cooldownHint'
                        : 'unavailable',
                  ),
                  status !== 'loading' &&
                    h(
                      'button',
                      { type: 'button', onClick: () => reload() },
                      t('retry'),
                    ),
                )
              : settings
                ? h(React.Fragment, null, settingsContent, pendingContent)
                : pendingContent;
          if (status === 'checking' || status === 'unsupported') return null;
          return h(
            'section',
            {
              className:
                'auriga-consent' + (settings ? ' auriga-consent-settings' : ''),
              'aria-label': t(
                settings
                  ? receiveAtNode
                    ? 'executionLayer'
                    : 'consent'
                  : 'inbox',
              ),
            },
            !settings && h('h3', null, t('inbox')),
            !settings &&
              api &&
              status === 'ready' &&
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => reload(),
                },
                t('refresh'),
              ),
            content,
          );
        }
        function Settings({ embedded = false, gotoOverview } = {}) {
          const host = useHostState();
          const [phase, retry] = useBootstrap();
          const boot = phase.status === 'ready' ? phase.boot : undefined;
          const [View, setView] = React.useState(null);
          const [loadFailed, setLoadFailed] = React.useState(false);
          React.useEffect(() => {
            let live = true;
            import(localURL('auriga/settings/view.js'))
              .then((module) => {
                if (live && !disposed)
                  setView(() =>
                    module.createSettingsView(React, {
                      localURL,
                      fetcher: fetch,
                      openLogin: (mode) => openPlatformLogin(mode),
                      subscribeIdentity,
                      identityChanged,
                      useLocalStatus,
                      useDesktopUpdate,
                      requestDesktopRestart: async (current) => {
                        const accepted = await desktopAction(
                          'restart',
                          current,
                        );
                        if (desktopSnapshot?.accessDenied)
                          throw new Error(desktopSnapshot.accessDenied);
                        return accepted;
                      },
                      beginShellSignOut,
                      navigate: (url) => window.location.assign(url),
                    }),
                  );
              })
              .catch(() => {
                if (live && !disposed) setLoadFailed(true);
              });
            return () => {
              live = false;
            };
          }, []);
          return h(
            'section',
            {
              className: 'auriga-shell auriga-settings',
              'aria-label': t('panel'),
            },
            !embedded && h('h2', null, t('panel')),
            // Keep a stable sibling slot so loading notice mount/unmount does
            // not remount the settings view (and drop in-flight state reads).
            h(
              'div',
              {
                className: 'auriga-settings-phase',
                hidden: phase.status === 'ready' || undefined,
              },
              phase.status !== 'ready' ? notice(phase, retry, true) : null,
            ),
            View
              ? h(View, {
                  locale: host.locale,
                  boot,
                  hosted: cloudMount(),
                  consent: (receiveAtNode) =>
                    h(ConsentSection, { settings: true, receiveAtNode }),
                  gotoOverview,
                })
              : h(
                  'p',
                  { role: 'status' },
                  t(loadFailed ? 'unavailable' : 'loading'),
                ),
          );
        }
        const navigate = (to) => {
          if (to === 'session:new') ctx.get('uiWorkspace')?.startSession?.();
          else if (/^https?:\/\//i.test(to))
            window.open(to, '_blank', 'noopener,noreferrer');
        };
        let toastTimer;
        const notify = (detail) => {
          if (disposed) return;
          state.toast = {
            level: detail?.level ?? 'info',
            message: String(detail?.message ?? ''),
          };
          emit();
          clearTimer(toastTimer);
          toastTimer = later(() => {
            state.toast = undefined;
            emit();
          }, 4000);
        };
        // Shared by Overview and both resource tabs. A deferred change stays
        // deferred across catalog refreshes and tab switches for this page.
        let restartStatus,
          nativeRestartPending = false;
        let pendingPlugins = [];
        const deferredPlugins = new Set();
        const onCloudPluginsPending = (keys) => {
          if (disposed || keys.join(',') === pendingPlugins.join(',')) return;
          pendingPlugins = keys;
          for (const key of deferredPlugins)
            if (!keys.includes(key)) deferredPlugins.delete(key);
          emit();
        };
        const cloudRestartBusy = () =>
          [
            'cloudRestartCheck',
            'cloudRestartBusy',
            'cloudRestartReconnect',
          ].includes(restartStatus);
        const setRestartStatus = (status) => {
          restartStatus = status;
          emit();
        };
        const restartRequest = async (path, timeout, body) => {
          const controller = new AbortController();
          controllers.add(controller);
          const timer = later(() => controller.abort(), timeout);
          try {
            const response = await fetch(localURL(path), {
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal: controller.signal,
              ...(body
                ? {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                  }
                : { method: 'GET' }),
            });
            if (response.status !== 200) throw new Error();
            return await response.json();
          } finally {
            clearTimer(timer);
            controllers.delete(controller);
          }
        };
        const restartCloud = async () => {
          if (disposed || !cloudMount() || cloudRestartBusy()) return;
          setRestartStatus('cloudRestartCheck');
          const path = '_auriga/restart';
          try {
            const { token, scope } = await restartRequest(path, 6000);
            if (disposed) return;
            if (
              !['member', 'personal'].includes(scope) ||
              typeof token !== 'string' ||
              !/^[0-9a-f]{64}$/.test(token)
            )
              throw new Error();
            if (
              !window.confirm(
                t(
                  scope === 'member'
                    ? 'cloudRestartMember'
                    : 'cloudRestartPersonal',
                ),
              )
            ) {
              setRestartStatus();
              return;
            }
            // The ticket is single-use. Never repeat a write after a lost reply.
            setRestartStatus('cloudRestartBusy');
            const result = await restartRequest(path, 45000, { token, scope });
            if (disposed) return;
            if (result?.restarted !== true) throw new Error();
            setRestartStatus('cloudRestartReconnect');
            // The supervisor may be ready before a shared member process is
            // running. Read through the real proxy to acquire a fresh worker.
            for (let attempt = 0; attempt < 3; attempt++) {
              if (disposed) return;
              try {
                const boot = await restartRequest('auriga/bootstrap', 15000);
                if (disposed) return;
                if (
                  boot?.protocol === 1 &&
                  ['portal', 'admin'].includes(boot.cloudEntry)
                ) {
                  window.location.reload();
                  return;
                }
              } catch {
                // Only this read is retried.
              }
              if (attempt < 2 && !disposed)
                await new Promise((resolve) => later(resolve, 1000));
            }
            setRestartStatus('cloudRestartReconnectFailed');
          } catch {
            if (!disposed)
              setRestartStatus(
                restartStatus === 'cloudRestartCheck'
                  ? 'cloudRestartUnavailable'
                  : 'cloudRestartUnknown',
              );
          }
        };
        const restartBanner = () => {
          const pending =
            nativeRestartPending ||
            pendingPlugins.some((key) => !deferredPlugins.has(key));
          if (!restartStatus && !pending) return null;
          const busy = cloudRestartBusy();
          return h(
            'div',
            {
              key: 'cloud-restart',
              className: 'auriga-banner',
              role: restartStatus && !busy ? 'alert' : 'status',
              'data-level': !restartStatus
                ? 'warning'
                : busy
                  ? 'info'
                  : 'error',
            },
            t(restartStatus || 'cloudRestartPending'),
            !restartStatus &&
              h(
                'button',
                { type: 'button', onClick: restartCloud },
                t('cloudRestartNow'),
              ),
            !busy &&
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    if (!restartStatus) {
                      nativeRestartPending = false;
                      pendingPlugins.forEach((key) => deferredPlugins.add(key));
                    }
                    setRestartStatus();
                  },
                },
                t(restartStatus ? 'cloudRestartClose' : 'cloudRestartLater'),
              ),
          );
        };
        const desktopListeners = new Set();
        let desktopSnapshot = null;
        let desktopPolling, rescheduleDesktop, restartTimer;
        let desktopActionPending = false;
        const setDesktopSnapshot = (value) => {
          // The launcher observes this local-only updater even when Main has
          // never mounted. Warm native reads once, never the cloud catalogue.
          const firstDesktop =
            (!desktopSnapshot || desktopSnapshot.accessDenied) &&
            value &&
            !value.accessDenied;
          desktopSnapshot = value;
          if (firstDesktop && !value.required) void readNativeInventory();
          for (const listener of desktopListeners) listener(value);
        };
        const readDesktopUpdate = async (action, signal) => {
          const response = await fetch(localURL('auriga/settings/desktop'), {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            signal,
            ...(action
              ? {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Auriga-Settings': '1',
                  },
                  body: JSON.stringify({ action }),
                }
              : {}),
          });
          // Both controls must drop stale actions after a definite denial.
          // Only an authenticated status read may enable them again.
          if ([401, 403].includes(response.status))
            return {
              accessDenied: response.status === 401 ? 'auth' : 'forbidden',
            };
          if (action === 'restart') return response.status === 202;
          if (!response.ok) throw failure();
          const result = await response.json();
          if (action) return result;
          const runningVersion =
            result.desktopVersion ?? result.desktop?.currentVersion;
          if (runningVersion) return { ...result.desktop, runningVersion };
          return result.desktop;
        };
        // A 202 acknowledges the request only. Hold both controls on the
        // same snapshot until a read from the relaunched workspace settles it.
        // Never repeat the POST or try a different origin after a disconnect.
        const watchRestart = (accepted) => {
          clearTimer(restartTimer);
          setDesktopSnapshot({
            ...desktopSnapshot,
            action: 'restart',
            restartStatus: accepted ? 'accepted' : 'uncertain',
          });
          restartTimer = later(
            () => {
              if (disposed || !desktopSnapshot?.restartStatus) return;
              setDesktopSnapshot({
                ...desktopSnapshot,
                restartStatus: 'delayed',
              });
            },
            accepted ? 300000 : 30000,
          );
        };
        const desktopAction = async (action, current) => {
          if (
            desktopActionPending ||
            desktopSnapshot?.accessDenied ||
            desktopSnapshot?.restartStatus ||
            disposed
          )
            return false;
          const restart = action === 'restart';
          desktopActionPending = true;
          // Settings can see a queued version before the next sidebar poll.
          const snapshot = current
            ? {
                ...current,
                runningVersion:
                  current.currentVersion ?? desktopSnapshot?.runningVersion,
              }
            : desktopSnapshot;
          setDesktopSnapshot({ ...snapshot, action });
          const controller = new AbortController();
          controllers.add(controller);
          const timeout = restart
            ? later(() => controller.abort(), 15000)
            : undefined;
          try {
            const value = await readDesktopUpdate(action, controller.signal);
            if (disposed) return false;
            if (value?.accessDenied) {
              setDesktopSnapshot(value);
              return false;
            }
            if (restart) {
              if (value) watchRestart(true);
              else
                setDesktopSnapshot({
                  ...desktopSnapshot,
                  action: undefined,
                  error: 'updateFailed',
                });
              return value;
            }
            setDesktopSnapshot({
              ...value,
              runningVersion: desktopSnapshot?.runningVersion,
            });
            return true;
          } catch {
            if (disposed) return false;
            if (restart) {
              // Losing the response before headers arrived is ambiguous.
              watchRestart(false);
              return true;
            }
            setDesktopSnapshot({
              ...desktopSnapshot,
              action: undefined,
              error: 'updateFailed',
            });
            return false;
          } finally {
            clearTimer(timeout);
            controllers.delete(controller);
            desktopActionPending = false;
            if (restart && !disposed) rescheduleDesktop?.();
          }
        };
        function useDesktopUpdate(enabled = true) {
          const [desktop, setDesktop] = React.useState(desktopSnapshot);
          React.useEffect(() => {
            if (!enabled) return;
            desktopListeners.add(setDesktop);
            setDesktop(desktopSnapshot);
            if (!desktopPolling) {
              let lastRequest;
              let stopped = false,
                updating = false;
              const refresh = async () => {
                if (stopped || updating || desktopActionPending || disposed)
                  return;
                const previous = desktopSnapshot;
                updating = true;
                const request = new AbortController();
                lastRequest = request;
                const timeout = later(() => request.abort(), 10000);
                try {
                  const value = await readDesktopUpdate(
                    undefined,
                    request.signal,
                  );
                  if (
                    !request.signal.aborted &&
                    !disposed &&
                    previous === desktopSnapshot
                  ) {
                    if (previous?.restartStatus) {
                      const changed =
                        value?.runningVersion &&
                        (previous.runningVersion
                          ? value.runningVersion !== previous.runningVersion
                          : value.runningVersion === previous.pendingVersion);
                      const relaunched =
                        previous.desktopRunId &&
                        value?.desktopRunId &&
                        previous.desktopRunId !== value.desktopRunId;
                      const failed =
                        value?.error &&
                        (relaunched ||
                          !previous.error ||
                          value.error !== previous.error ||
                          value.applyFailures > previous.applyFailures);
                      const idle =
                        !value?.busy &&
                        !value?.transferActive &&
                        !value?.downloading &&
                        !['installing', 'verifying'].includes(value?.phase);
                      const settled =
                        idle &&
                        (relaunched ||
                          previous.restartStatus === 'delayed' ||
                          (!previous.pendingVersion &&
                            value?.restartRequired === false));
                      if (
                        value !== null &&
                        !value?.accessDenied &&
                        !failed &&
                        !value?.confirmationRequired &&
                        !changed &&
                        !settled
                      )
                        return;
                      clearTimer(restartTimer);
                    }
                    setDesktopSnapshot(value);
                  }
                } catch {
                  // Keep the last display on transient failures.
                } finally {
                  clearTimer(timeout);
                  updating = false;
                }
              };
              let timer;
              const nextDelay = () =>
                desktopSnapshot?.restartStatus === 'delayed'
                  ? 15000
                  : desktopSnapshot?.downloading ||
                      desktopSnapshot?.transferActive ||
                      desktopSnapshot?.busy ||
                      desktopSnapshot?.action
                    ? 1000
                    : 15000;
              const schedule = () => {
                if (stopped || disposed) return;
                clearTimeout(timer);
                timer = setTimeout(async () => {
                  await refresh();
                  schedule();
                }, nextDelay());
              };
              rescheduleDesktop = schedule;
              void refresh().finally(schedule);
              desktopPolling = () => {
                rescheduleDesktop = undefined;
                stopped = true;
                lastRequest?.abort();
                clearTimeout(timer);
              };
            }
            return () => {
              desktopListeners.delete(setDesktop);
              if (!desktopListeners.size) {
                desktopPolling?.();
                desktopPolling = undefined;
              }
            };
          }, [enabled]);
          return enabled ? desktop : null;
        }
        const identityListeners = new Set();
        const subscribeIdentity = (listener) => {
          identityListeners.add(listener);
          return () => identityListeners.delete(listener);
        };
        const identityChanged = (signedOutRoute) => {
          for (const [path, channel] of Object.entries(statusChannels))
            channel.invalidate(path === signedOutRoute);
          for (const listener of identityListeners) listener(signedOutRoute);
        };
        let desktopCatalog;
        let catalogSuspended = false;
        // Local logout fence: ignore authenticated status/catalog while the
        // explicit sign-out round-trip is outstanding (hang or 503).
        let shellSignOutFence = 0;
        const verifiedPanel = () => {
          const panel = customElements.get(ELEMENT);
          return panel && loadedPanels.has(panel) ? panel : undefined;
        };
        const suspendDesktopCatalog = () => {
          if (!desktopCatalog || catalogSuspended) return;
          catalogSuspended = true;
          cancelCatalogWarmup();
          verifiedPanel()?.suspendCatalog?.(desktopCatalog);
          emit();
        };
        const panelContext = (boot, catalogSession) => ({
          mode: boot.mode,
          protocol: boot.protocol,
          locale: state.locale,
          theme: state.theme,
          apiBase: '',
          fetch: boot.fetch,
          listInstalled,
          ...(boot.cloudEntry && catalogSession?.portal
            ? { onCloudPluginsPending }
            : {}),
          nativePluginManager:
            typeof getPluginManager()?.listBundles === 'function'
              ? nativePluginManager
              : undefined,
          memberResources:
            boot.mode === 'connect' && boot.memberResourcesAvailable
              ? memberResources
              : undefined,
          catalogSession,
        });
        let prefetchTimer;
        let prefetchController;
        let warmedScope;
        const cancelCatalogWarmup = () => {
          clearTimer(prefetchTimer);
          prefetchTimer = undefined;
          prefetchController?.abort();
          prefetchController = undefined;
          warmedScope = undefined;
        };
        const warmCatalog = () => {
          const scope = desktopCatalog;
          if (
            !scope ||
            catalogSuspended ||
            prefetchTimer ||
            prefetchController ||
            warmedScope === scope
          )
            return;
          prefetchTimer = later(async () => {
            prefetchTimer = undefined;
            const controller = new AbortController();
            prefetchController = controller;
            try {
              const boot =
                readyBoot ?? (await requestBootstrap(controller.signal));
              if (
                boot.mode !== 'connect' ||
                controller.signal.aborted ||
                disposed
              )
                return;
              await ensurePanel(boot, controller.signal);
              if (
                controller.signal.aborted ||
                disposed ||
                desktopCatalog !== scope ||
                catalogSuspended
              )
                return;
              readyBoot ??= boot;
              const status = await verifiedPanel()?.prefetchCatalog?.(
                panelContext(readyBoot, scope),
              );
              if (
                !controller.signal.aborted &&
                !disposed &&
                desktopCatalog === scope
              ) {
                warmedScope = scope;
                if (status === 401 || status === 403) suspendDesktopCatalog();
              }
            } catch {
              // The next authenticated status can retry an interrupted warmup.
            } finally {
              if (prefetchController === controller)
                prefetchController = undefined;
            }
          }, 600);
        };
        const destroyPanelState = () => {
          cancelCatalogWarmup();
          if (panelElement?.context?.catalogSession && panelElement.destroy)
            panelElement.destroy();
          else {
            if (desktopCatalog) verifiedPanel()?.clearCatalog?.(desktopCatalog);
            if (panelElement?.destroy) panelElement.destroy();
            else if (panelElement) panelElement.context = undefined;
          }
          desktopCatalog = undefined;
          catalogSuspended = false;
        };
        const catalogGenerationOf = (account) =>
          typeof account?.catalogGeneration === 'string' &&
          /^[0-9a-f]{64}$/.test(account.catalogGeneration)
            ? account.catalogGeneration
            : undefined;
        const updateDesktopCatalog = (status) => {
          if (readyBoot?.portalCatalog) return;
          if (
            typeof status?.loggedIn !== 'boolean' ||
            (shellSignOutFence && status.loggedIn)
          )
            return;
          // Explicit session termination discards the scoped presentation.
          if (
            !status.loggedIn ||
            ['signed_out', 'revoked', 'reauth_required'].includes(
              status.platform,
            )
          ) {
            if (desktopCatalog || panelElement?.context?.mode === 'connect') {
              destroyPanelState();
              emit();
            }
            return;
          }
          const ownerId = status.account?.subject;
          if (typeof ownerId !== 'string' || !ownerId) return;
          const generation = catalogGenerationOf(status.account);
          if (
            desktopCatalog?.ownerId === ownerId &&
            desktopCatalog?.generation === generation
          ) {
            if (
              catalogSuspended &&
              !status.statusStale &&
              !status.recovering &&
              (status.platform === undefined ||
                status.platform === 'authenticated')
            ) {
              catalogSuspended = false;
              verifiedPanel()?.resumeCatalog?.(desktopCatalog);
            }
            if (
              !status.statusStale &&
              !status.recovering &&
              (status.platform === undefined ||
                status.platform === 'authenticated')
            )
              warmCatalog();
            return;
          }
          // Real generation change (identity/device fence) replaces the scope.
          if (desktopCatalog) destroyPanelState();
          desktopCatalog = Object.freeze({ ownerId, generation });
          if (
            !status.statusStale &&
            !status.recovering &&
            (status.platform === undefined ||
              status.platform === 'authenticated')
          )
            warmCatalog();
          emit();
        };
        const cloudProfilePath = 'auriga/cloud/profile';
        const shellStatusPath = 'auriga/shell/status';
        const uacStatusPath = 'auriga/uac/status';
        const handoffDuration = 12000;
        // Track one foreground handoff per local login across all view subscribers.
        let localLogin;
        let handoffTimer;
        const reportHandoffExit = (reason) => {
          void fetch(localURL('auriga/settings/handoff/' + reason), {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              'x-auriga-settings': '1',
            },
            body: '{}',
          }).catch(() => {});
        };
        const reconcilePlatformHandoff = (path, value) => {
          const wasLinking = handoffTimer !== undefined;
          const now = Date.now();
          if (path === uacStatusPath) {
            if (
              value?.available &&
              value.state === 'authenticated' &&
              !value.reason &&
              !value.statusStale &&
              (!localLogin || localLogin.loginAt !== value.loginAt)
            ) {
              const loginAt = Date.parse(value.loginAt);
              const observedLogin = localLogin === null;
              clearTimer(handoffTimer);
              handoffTimer = undefined;
              localLogin = {
                loginAt: value.loginAt,
                freshUntil:
                  (observedLogin
                    ? now
                    : Math.min(now, Number.isFinite(loginAt) ? loginAt : 0)) +
                  handoffDuration,
                used: false,
              };
            } else if (
              value === null ||
              value?.available === false ||
              value?.state === 'signed_out'
            ) {
              localLogin = null;
            }
          }
          const shell =
            path === shellStatusPath
              ? value
              : statusChannels[shellStatusPath].get().value;
          const eligible =
            localLogin &&
            shell?.configured &&
            !shell.statusStale &&
            shell.brokerAvailable !== false &&
            !shell.loggedIn &&
            !shell.connected &&
            !shell.loginError &&
            !['unreachable', 'reauth_required', 'revoked'].includes(
              shell.platform,
            ) &&
            (shell.localUacProof ||
              (!shell.inlineLogin && !shell.deviceAttempt));
          if (!eligible) {
            clearTimer(handoffTimer);
            handoffTimer = undefined;
            if (wasLinking)
              reportHandoffExit(
                shell?.loggedIn && shell?.connected
                  ? 'exchange_completed'
                  : shell?.loginError ||
                      shell?.brokerAvailable === false ||
                      ['unreachable', 'reauth_required', 'revoked'].includes(
                        shell?.platform,
                      )
                    ? 'exchange_failed'
                    : 'followup_cancelled',
              );
          } else if (!localLogin.used) {
            const remaining = localLogin.freshUntil - now;
            // A page opened mid-exchange can see proof before it sees a fresh login.
            if (remaining > 0 || shell.localUacProof) {
              localLogin.used = true;
              handoffTimer = later(
                () => {
                  handoffTimer = undefined;
                  reportHandoffExit('followup_elapsed');
                  statusChannels[shellStatusPath].handoffChanged();
                },
                remaining > 0 ? remaining : handoffDuration,
              );
            }
          }
          return wasLinking !== (handoffTimer !== undefined);
        };
        const uacPending = (value) =>
          value?.state === 'signed_out' &&
          ['waiting', 'scanned', 'verifying'].includes(value.challenge?.state);
        const createStatusChannel = (path) => {
          const shell = path === shellStatusPath;
          const subscribers = new Map();
          let snapshot = { value: undefined, error: undefined };
          let projectedSnapshot;
          let failures = 0;
          let revision = 0;
          let refreshAgain = false;
          let timer;
          let request;
          let pending;
          let cadence;
          let paused = false;
          const notifyStatus = () => {
            for (const listener of subscribers.keys()) listener();
          };
          const publish = (value, error) => {
            snapshot = { value, error };
            projectedSnapshot = undefined;
            if (
              path !== cloudProfilePath &&
              reconcilePlatformHandoff(path, value) &&
              !shell
            )
              statusChannels[shellStatusPath].handoffChanged();
            notifyStatus();
          };
          const set = (value) => {
            revision++;
            failures = 0;
            if (shell && value) updateDesktopCatalog(value);
            publish(value);
          };
          const delay = () => {
            const interval = Math.min(...subscribers.values());
            if (!Number.isFinite(interval)) return interval;
            if (document.hidden) return 15000;
            return shell && handoffTimer !== undefined ? 800 : interval;
          };
          const schedule = () => {
            clearTimer(timer);
            timer = undefined;
            cadence = delay();
            if (!disposed && Number.isFinite(cadence) && !pending)
              timer = later(read, cadence);
          };
          const read = () => {
            if (disposed) return Promise.resolve();
            if (pending) return pending;
            clearTimer(timer);
            timer = undefined;
            const started = revision;
            const active = new AbortController();
            request = active;
            const timeout = later(() => active.abort(), 5000);
            const readStatus = async () => {
              const response = await fetch(localURL(path), {
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'error',
                signal: active.signal,
              });
              if (!response.ok) return { status: response.status };
              const value = await response.json();
              const valid =
                path === cloudProfilePath
                  ? ['admin', 'portal'].includes(value?.entry)
                  : shell
                    ? typeof value?.loggedIn === 'boolean'
                    : typeof value?.available === 'boolean';
              return valid ? { value } : { error: 'invalidState' };
            };
            const cancelled = new Promise((resolve) =>
              active.signal.addEventListener(
                'abort',
                () => resolve({ error: 'timeout' }),
                { once: true },
              ),
            );
            pending = Promise.race([readStatus(), cancelled])
              .catch(() => ({ error: 'loadNetwork' }))
              .then((result) => {
                if (disposed || started !== revision) return;
                const { status, error } = result;
                let { value } = result;
                if (status === 401 || status === 403) {
                  failures = 0;
                  if (shell) suspendDesktopCatalog();
                  publish(null, status === 401 ? 'auth' : 'forbidden');
                  return;
                }
                if (value) {
                  if (shell && shellSignOutFence && value.loggedIn) return;
                  if (
                    shell &&
                    ['signed_out', 'revoked', 'reauth_required'].includes(
                      value.platform,
                    )
                  )
                    value = {
                      ...value,
                      loggedIn: false,
                      connected: false,
                      account: null,
                    };
                  failures = 0;
                  if (shell) updateDesktopCatalog(value);
                  if (
                    !shell &&
                    value.available &&
                    value.state === 'signed_out' &&
                    !value.challenge &&
                    !value.reason &&
                    !value.lastOutcome &&
                    uacPending(snapshot.value)
                  )
                    value = { ...value, challenge: snapshot.value.challenge };
                  publish(value);
                  return value;
                }
                const previous = snapshot.value;
                if (shell && ++failures < 3 && previous) return;
                const stale = shell
                  ? previous?.loggedIn
                    ? {
                        ...previous,
                        connected: false,
                        recovering: true,
                        statusStale: true,
                        platform: 'unreachable',
                      }
                    : previous && { ...previous, statusStale: true }
                  : previous?.state === 'authenticated'
                    ? { ...previous, csrf: undefined, statusStale: true }
                    : previous?.available
                      ? { available: true, reason: 'status_unavailable' }
                      : null;
                publish(stale ?? null, error ?? 'statusHttp:' + status);
              })
              .finally(() => {
                pending = request = undefined;
                clearTimer(timeout);
                const refresh = refreshAgain;
                refreshAgain = false;
                if (!disposed && Number.isFinite(delay()) && refresh)
                  void read();
                else schedule();
              });
            return pending;
          };
          return {
            get() {
              if (!shell || handoffTimer === undefined) return snapshot;
              return (projectedSnapshot ??= {
                ...snapshot,
                value: { ...snapshot.value, automaticPlatformLink: true },
              });
            },
            handoffChanged() {
              projectedSnapshot = undefined;
              schedule();
              notifyStatus();
            },
            read,
            set,
            invalidate(signedOut) {
              revision++;
              refreshAgain = !!pending;
              request?.abort();
              if (signedOut) set(null);
              if (Number.isFinite(delay())) void read();
            },
            visibility() {
              if (!Number.isFinite(delay())) return;
              if (document.hidden) schedule();
              else void read();
            },
            subscribe(listener, interval) {
              const wasPolling = Number.isFinite(delay());
              subscribers.set(listener, interval);
              if (
                !wasPolling &&
                Number.isFinite(delay()) &&
                (paused || snapshot.value === undefined)
              ) {
                paused = false;
                if (request?.signal.aborted) refreshAgain = true;
                void read();
              } else if (cadence !== delay() || !timer) schedule();
              return () => {
                subscribers.delete(listener);
                const nextDelay = delay();
                if (cadence === nextDelay && Number.isFinite(nextDelay)) return;
                if (!Number.isFinite(nextDelay) && Number.isFinite(interval)) {
                  paused = true;
                  if (request) {
                    revision++;
                    request.abort();
                  }
                }
                schedule();
              };
            },
            dispose() {
              subscribers.clear();
              clearTimer(timer);
              request?.abort();
              snapshot = {};
            },
          };
        };
        const statusChannels = {
          [cloudProfilePath]: createStatusChannel(cloudProfilePath),
          [shellStatusPath]: createStatusChannel(shellStatusPath),
          [uacStatusPath]: createStatusChannel(uacStatusPath),
        };
        effect(() => {
          let lastOnlineReconnect = 0;
          const changed = () => {
            for (const channel of Object.values(statusChannels))
              channel.visibility();
          };
          const onOnline = () => {
            for (const channel of Object.values(statusChannels))
              channel.invalidate(false);
            const currentShell = statusChannels[shellStatusPath]?.get?.().value;
            const now = Date.now();
            if (
              now - lastOnlineReconnect > 5000 &&
              currentShell &&
              (currentShell.platform === 'unreachable' ||
                currentShell.recovering ||
                (currentShell.loggedIn && !currentShell.connected))
            ) {
              lastOnlineReconnect = now;
              void fetch(localURL('auriga/shell/command'), {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  ...(currentShell.csrf
                    ? { 'x-auriga-csrf': currentShell.csrf }
                    : {}),
                },
                body: JSON.stringify({ action: 'reconnect' }),
              })
                .then(() => statusChannels[shellStatusPath]?.read?.())
                .catch(() => {});
            }
          };
          document.addEventListener('visibilitychange', changed);
          window.addEventListener('online', onOnline);
          return () => {
            document.removeEventListener('visibilitychange', changed);
            window.removeEventListener('online', onOnline);
            for (const channel of Object.values(statusChannels))
              channel.dispose();
          };
        }, 'auriga-shell: local status');
        const useLocalStatus = (path, interval, enabled) => {
          const channel = statusChannels[path];
          const [, bump] = React.useReducer((n) => n + 1, 0);
          React.useEffect(() => {
            const stop = channel.subscribe(bump, enabled ? interval : Infinity);
            bump();
            return stop;
          }, [channel, interval, enabled]);
          const { value, error } = channel.get();
          return [value, channel.read, channel.set, error];
        };
        const beginShellSignOut = () => {
          shellSignOutFence++;
          const channel = statusChannels[shellStatusPath];
          channel.set({
            ...channel.get().value,
            loggedIn: false,
            connected: false,
            recovering: false,
            account: null,
            platform: 'signed_out',
          });
          return () => {
            shellSignOutFence--;
            if (!disposed) channel.invalidate(false);
          };
        };
        const postLocal = async (path, csrf, body = {}, signal) => {
          const release =
            path === 'auriga/shell/command' && body.action === 'logout'
              ? beginShellSignOut()
              : undefined;
          try {
            const response = await fetch(localURL(path), {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal,
              headers: {
                'content-type': 'application/json',
                ...(csrf ? { 'X-Auriga-CSRF': csrf } : {}),
              },
              body: JSON.stringify(body),
            });
            if (!response.ok)
              throw Object.assign(failure(), { status: response.status });
            const value = await response.json();
            let signedOutRoute;
            if (path === 'auriga/shell/command' && body.action === 'logout') {
              signedOutRoute = 'auriga/shell/status';
            } else if (path === 'auriga/uac/logout') {
              signedOutRoute = 'auriga/uac/status';
            }
            // The modal consumes pending QR results directly. Waking every
            // identity subscriber on each waiting poll only duplicates status GETs.
            if (!path.startsWith('auriga/uac/') || !uacPending(value))
              identityChanged(signedOutRoute);
            return value;
          } finally {
            release?.();
          }
        };
        // Native host controls when the public primitives expose them;
        // plain semantic elements otherwise (capability probe, no version pin).
        const Action = ({ primary = false, className, children, ...props }) =>
          HostButton
            ? h(
                HostButton,
                {
                  variant: primary ? 'primary' : 'outline',
                  size: 'sm',
                  ...props,
                  className: ['auriga-host-control', className]
                    .filter(Boolean)
                    .join(' '),
                },
                children,
              )
            : h(
                'button',
                {
                  type: 'button',
                  ...props,
                  className:
                    [primary ? 'auriga-primary' : '', className]
                      .filter(Boolean)
                      .join(' ') || undefined,
                },
                children,
              );
        const Dot = ({ tone }) =>
          HostStateDot
            ? h(HostStateDot, { state: tone, size: 8 })
            : h('span', {
                className: 'auriga-dot',
                'data-tone': tone,
                'aria-hidden': true,
              });
        const NAV_EXPANDED_KEY = 'auriga.activityBar.expanded';
        const AURIGA_NAV_ENTRIES = [
          {
            id: 'overview',
            labelKey: 'tab_overview',
            shortLabelKey: 'tab_overview',
            icon: 'House',
            route: 'overview',
            group: 'workspace',
            order: 10,
            placement: 'top',
          },
          {
            id: 'market',
            labelKey: 'tab_market',
            shortLabelKey: 'tab_market_short',
            icon: 'Store',
            route: 'market',
            group: 'workspace',
            order: 20,
            placement: 'top',
          },
          {
            id: 'mine',
            labelKey: 'tab_mine',
            shortLabelKey: 'tab_mine_short',
            icon: 'LibraryBig',
            route: 'mine',
            group: 'workspace',
            order: 30,
            placement: 'top',
          },
          {
            id: 'team',
            labelKey: 'tab_team',
            shortLabelKey: 'tab_team_short',
            icon: 'UsersRound',
            route: 'team',
            group: 'workspace',
            order: 40,
            placement: 'top',
          },
          {
            id: 'inbox',
            labelKey: 'tab_inbox',
            shortLabelKey: 'tab_inbox',
            icon: 'Inbox',
            route: 'inbox',
            group: 'system',
            order: 10,
            placement: 'bottom',
          },
          {
            id: 'appearance',
            labelKey: 'tab_appearance',
            shortLabelKey: 'tab_appearance',
            icon: 'Palette',
            route: 'appearance',
            group: 'system',
            order: 15,
            placement: 'bottom',
          },
          {
            id: 'settings',
            labelKey: 'tab_settings',
            shortLabelKey: 'tab_settings',
            icon: 'Settings',
            route: 'settings',
            group: 'system',
            order: 20,
            placement: 'bottom',
          },
        ];
        function createAurigaNavigationRegistry(seed = AURIGA_NAV_ENTRIES) {
          const entries = seed.map((entry) => ({ ...entry }));
          const sortEntries = () =>
            entries.sort(
              (a, b) =>
                (a.order ?? 0) - (b.order ?? 0) ||
                String(a.id).localeCompare(String(b.id)),
            );
          sortEntries();
          return {
            register(entry) {
              const index = entries.findIndex((item) => item.id === entry.id);
              if (index >= 0) entries.splice(index, 1, { ...entry });
              else entries.push({ ...entry });
              sortEntries();
              return this;
            },
            list(placement, ctx = {}) {
              return entries.filter((item) => {
                if (item.placement !== placement) return false;
                if (item.visible === false) return false;
                if (typeof item.visible === 'function' && !item.visible(ctx))
                  return false;
                if (
                  item.permission &&
                  typeof ctx.can === 'function' &&
                  !ctx.can(item.permission)
                )
                  return false;
                return true;
              });
            },
            get(id) {
              return entries.find((item) => item.id === id);
            },
          };
        }
        const aurigaNavRegistry = createAurigaNavigationRegistry();
        let Memory;
        try {
          ({ Memory } = require('auriga-dsh/memwiki'));
        } catch {
          /* The local memory module ships with Auriga Desktop. */
        }
        if (Memory) {
          aurigaNavRegistry.register({
            id: 'memwiki',
            labelKey: 'tab_memwiki',
            icon: 'Notebook',
            route: 'memwiki',
            group: 'system',
            order: 17,
            placement: 'bottom',
          });
        }
        function lucideIcon(children, props = {}) {
          return h(
            'svg',
            {
              xmlns: 'http://www.w3.org/2000/svg',
              width: 20,
              height: 20,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.8,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': true,
              focusable: 'false',
              ...props,
            },
            ...children,
          );
        }
        const AurigaIcons = {
          Notebook: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'cover',
                  x: 5,
                  y: 3,
                  width: 15,
                  height: 18,
                  rx: 2,
                }),
                h('path', { key: 'binding', d: 'M3 7h4m-4 5h4m-4 5h4' }),
                h('path', { key: 'label', d: 'M11 8h5m-5 4h5' }),
              ],
              props,
            ),
          ScanQrCode: (props) =>
            lucideIcon(
              [
                h('path', { key: 'a', d: 'M17 12v4a1 1 0 0 1-1 1h-4' }),
                h('path', { key: 'b', d: 'M17 3h2a2 2 0 0 1 2 2v2' }),
                h('path', { key: 'c', d: 'M17 8V7' }),
                h('path', { key: 'd', d: 'M21 17v2a2 2 0 0 1-2 2h-2' }),
                h('path', { key: 'e', d: 'M3 7V5a2 2 0 0 1 2-2h2' }),
                h('path', { key: 'f', d: 'M7 17h.01' }),
                h('path', { key: 'g', d: 'M7 21H5a2 2 0 0 1-2-2v-2' }),
                h('rect', {
                  key: 'h',
                  x: '7',
                  y: '7',
                  width: '5',
                  height: '5',
                  rx: '1',
                }),
              ],
              { width: 28, height: 28, ...props },
            ),
          House: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'house',
                  d: 'm3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm6 11v-7h6v7',
                }),
              ],
              props,
            ),
          Store: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'm2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7',
                }),
                h('path', {
                  key: 'b',
                  d: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8',
                }),
                h('path', {
                  key: 'c',
                  d: 'M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4',
                }),
                h('path', { key: 'd', d: 'M2 7h20' }),
                h('path', {
                  key: 'e',
                  d: 'M22 7v3a2 2 0 0 1-2 2 2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7',
                }),
              ],
              props,
            ),
          LibraryBig: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '8',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '1',
                }),
                h('path', { key: 'b', d: 'M7 3v18' }),
                h('path', {
                  key: 'c',
                  d: 'M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z',
                }),
              ],
              props,
            ),
          UsersRound: (props) =>
            lucideIcon(
              [
                h('path', { key: 'a', d: 'M18 21a8 8 0 0 0-16 0' }),
                h('circle', { key: 'b', cx: '10', cy: '8', r: '5' }),
                h('path', {
                  key: 'c',
                  d: 'M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3',
                }),
              ],
              props,
            ),
          Inbox: (props) =>
            lucideIcon(
              [
                h('polyline', {
                  key: 'a',
                  points: '22 12 16 12 14 15 10 15 8 12 2 12',
                }),
                h('path', {
                  key: 'b',
                  d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
                }),
              ],
              props,
            ),
          Settings: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
                }),
                h('circle', { key: 'b', cx: '12', cy: '12', r: '3' }),
              ],
              props,
            ),
          PanelLeftOpen: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '18',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '2',
                }),
                h('path', { key: 'b', d: 'M9 3v18' }),
                h('path', { key: 'c', d: 'm14 9 3 3-3 3' }),
              ],
              props,
            ),
          PanelLeftClose: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '18',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '2',
                }),
                h('path', { key: 'b', d: 'M9 3v18' }),
                h('path', { key: 'c', d: 'm16 15-3-3 3-3' }),
              ],
              props,
            ),
          RefreshCw: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
                }),
                h('path', { key: 'b', d: 'M21 3v5h-5' }),
                h('path', {
                  key: 'c',
                  d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
                }),
                h('path', { key: 'd', d: 'M8 16H3v5' }),
              ],
              { width: 20, height: 20, ...props },
            ),
          Palette: (props) =>
            lucideIcon(
              [
                h('circle', { key: 'a', cx: '13.5', cy: '6.5', r: '.5' }),
                h('circle', { key: 'b', cx: '17.5', cy: '10.5', r: '.5' }),
                h('circle', { key: 'c', cx: '8.5', cy: '7.5', r: '.5' }),
                h('circle', { key: 'd', cx: '6.5', cy: '12.5', r: '.5' }),
                h('path', {
                  key: 'e',
                  d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z',
                }),
              ],
              props,
            ),
        };
        function readNavExpanded() {
          try {
            return localStorage.getItem(NAV_EXPANDED_KEY) === '1';
          } catch {
            return false;
          }
        }
        function writeNavExpanded(expanded) {
          try {
            localStorage.setItem(NAV_EXPANDED_KEY, expanded ? '1' : '0');
          } catch {
            /* private mode */
          }
        }
        function AurigaNavigationItem({
          item,
          active,
          expanded,
          badge,
          onSelect,
          onKeyNav,
        }) {
          const label = t(item.labelKey);
          const shortLabel = t(item.shortLabelKey || item.labelKey);
          const Icon = AurigaIcons[item.icon];
          const disabled =
            item.disabled === true ||
            (typeof item.disabled === 'function' && item.disabled());
          const shown = expanded ? label : shortLabel;
          return h(
            'button',
            {
              type: 'button',
              id: 'auriga-tab-' + item.id,
              className: 'auriga-nav-item',
              'aria-current': active ? 'page' : undefined,
              'aria-controls': 'auriga-panel-' + item.id,
              'aria-label': label,
              title: expanded ? undefined : label,
              disabled: disabled || undefined,
              tabIndex: active ? 0 : -1,
              onClick: () => !disabled && onSelect(item.route),
              onKeyDown: onKeyNav,
            },
            h('span', { className: 'auriga-nav-icon' }, Icon && h(Icon)),
            h('span', { className: 'auriga-nav-label' }, shown),
            badge
              ? h(
                  'span',
                  { className: 'auriga-nav-badge', 'aria-hidden': true },
                  badge > 99 ? '99+' : String(badge),
                )
              : null,
          );
        }
        function AurigaActivityBar({
          value,
          onChange,
          expanded,
          onToggle,
          badges = {},
          showTeam = true,
          showInbox = true,
        }) {
          const top = aurigaNavRegistry
            .list('top')
            .filter((item) => showTeam || item.id !== 'team');
          const bottom = aurigaNavRegistry
            .list('bottom')
            .filter((item) => showInbox || item.id !== 'inbox');
          const items = [...top, ...bottom];
          const focusNav = (event, index) => {
            const next = {
              ArrowUp: (index + items.length - 1) % items.length,
              ArrowDown: (index + 1) % items.length,
              ArrowLeft: (index + items.length - 1) % items.length,
              ArrowRight: (index + 1) % items.length,
              Home: 0,
              End: items.length - 1,
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = items[next];
            onChange(target.route);
            event.currentTarget
              .closest('.auriga-activity-bar')
              ?.querySelector('#auriga-tab-' + target.id)
              ?.focus();
          };
          const ToggleIcon = expanded
            ? AurigaIcons.PanelLeftClose
            : AurigaIcons.PanelLeftOpen;
          return h(
            'nav',
            {
              className: 'auriga-activity-bar',
              'aria-label': t('nav_label'),
            },
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-nav-toggle',
                'aria-label': t(expanded ? 'nav_collapse' : 'nav_expand'),
                'aria-expanded': expanded,
                title: t(expanded ? 'nav_collapse' : 'nav_expand'),
                onClick: onToggle,
              },
              h('span', { className: 'auriga-nav-icon' }, h(ToggleIcon)),
              expanded
                ? h(
                    'span',
                    { className: 'auriga-nav-label' },
                    t('nav_collapse'),
                  )
                : null,
            ),
            h(
              'div',
              { className: 'auriga-activity-bar-top', role: 'list' },
              ...top.map((item, index) =>
                h(AurigaNavigationItem, {
                  key: item.id,
                  item,
                  active: value === item.route,
                  expanded,
                  badge: badges[item.id],
                  onSelect: onChange,
                  onKeyNav: (event) => focusNav(event, index),
                }),
              ),
            ),
            h(
              'div',
              { className: 'auriga-activity-bar-bottom', role: 'list' },
              ...bottom.map((item, index) =>
                h(AurigaNavigationItem, {
                  key: item.id,
                  item,
                  active: value === item.route,
                  expanded,
                  badge: badges[item.id],
                  onSelect: onChange,
                  onKeyNav: (event) => focusNav(event, top.length + index),
                }),
              ),
            ),
          );
        }
        function AurigaLayout({
          tab,
          onTabChange,
          expanded,
          onToggleExpanded,
          showTeam,
          showInbox,
          badges,
          banners,
          children,
        }) {
          return h(
            'div',
            {
              className: 'auriga-shell auriga-app',
              'data-nav-expanded': expanded ? 'true' : 'false',
            },
            h(AurigaActivityBar, {
              value: tab,
              onChange: onTabChange,
              expanded,
              onToggle: onToggleExpanded,
              showTeam,
              showInbox,
              badges,
            }),
            h(
              'div',
              { className: 'auriga-main' },
              ...(banners || []),
              h('div', { className: 'auriga-main-body' }, children),
            ),
          );
        }
        // One empty/blocked state for every tab: what happened and the next step.
        const Blocked = ({ tone = 'idle', title, detail, action }) =>
          h(
            'div',
            { className: 'auriga-blocked', role: 'status' },
            h(
              'div',
              { className: 'auriga-row' },
              h(Dot, { tone }),
              h('strong', null, title),
            ),
            detail && h('p', null, detail),
            action,
          );
        // Platform session projection from the shell status route.
        const platformView = (boot, shell) => {
          if (boot?.mode === 'standalone' || shell?.configured === false)
            return { kind: 'unconfigured', tone: 'idle' };
          if (!shell) return { kind: 'unreachable', tone: 'warning' };
          if (
            !shell.loggedIn &&
            (shell.statusStale || shell.brokerAvailable === false)
          )
            return { kind: 'unreachable', tone: 'warning' };
          if (
            shell.automaticPlatformLink ||
            shell.platform === 'authenticating'
          )
            return { kind: 'authenticating', tone: 'ongoing' };
          if (!shell.loggedIn)
            return {
              kind:
                shell.platform === 'unreachable' || !shell.brokerAvailable
                  ? 'unreachable'
                  : ['revoked', 'reauth_required'].includes(shell.platform)
                    ? 'reauth'
                    : 'signedOut',
              tone: shell.platform === 'unreachable' ? 'warning' : 'idle',
            };
          // Only unreachable is soft-recovering; terminal states offer sign-in.
          if (
            shell.platform === 'revoked' ||
            shell.platform === 'reauth_required'
          )
            return { kind: 'reauth', tone: 'warning' };
          if (shell.recovering || shell.platform === 'unreachable')
            return { kind: 'recovering', tone: 'warning' };
          return shell.connected
            ? { kind: 'connected', tone: 'done' }
            : { kind: 'degraded', tone: 'warning' };
        };
        function LocalIdentityCard({
          uac,
          setUac,
          reload,
          active,
          modal = false,
        }) {
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const opened = React.useRef(false);
          const operation = React.useRef(0);
          const mounted = React.useRef(true);
          const requestAbort = React.useRef(null);
          React.useEffect(() => {
            mounted.current = true;
            return () => {
              mounted.current = false;
              requestAbort.current?.abort();
            };
          }, []);
          const challenge =
            uac.challenge?.state === 'authenticated'
              ? undefined
              : uac.challenge;
          const diagnosticKey = {
            v20_app_bound: 'uacSsoAppBound',
            browser_store_unreadable: 'uacSsoUnreadable',
            destination_not_allowed: 'uacDestinationRejected',
            dns_address_mismatch: 'uacDestinationRejected',
            dns_unavailable: 'uacDnsUnavailable',
            token_rejected: 'uacSsoRejected',
          }[
            uac.configurationDiagnostic ??
              challenge?.failureCode ??
              uac.ssoDiagnostic
          ];
          const pending =
            challenge &&
            ['waiting', 'scanned', 'verifying'].includes(challenge.state);
          React.useEffect(() => {
            if (!active || !pending || busy) return undefined;
            let live = true;
            let timer;
            const controller = new AbortController();
            const poll = () => {
              const started = operation.current;
              postLocal(
                'auriga/uac/poll',
                uac.csrf,
                { id: challenge.id },
                controller.signal,
              )
                .then((next) => {
                  if (
                    live &&
                    mounted.current &&
                    !disposed &&
                    started === operation.current
                  )
                    setUac(next);
                })
                .catch(() => {
                  if (live && mounted.current && !disposed) reload();
                })
                .finally(() => {
                  if (live && mounted.current && !disposed)
                    timer = setTimeout(poll, 2000);
                });
            };
            timer = setTimeout(poll, 2000);
            return () => {
              live = false;
              controller.abort();
              clearTimeout(timer);
            };
          }, [active, pending, busy, challenge?.id, uac.csrf]);
          const run = (path, body) => {
            operation.current++;
            requestAbort.current?.abort();
            const controller = new AbortController();
            requestAbort.current = controller;
            setBusy(true);
            setError('');
            postLocal(path, uac.csrf, body, controller.signal)
              .then((next) => {
                if (disposed) return;
                if (!mounted.current || controller.signal.aborted) {
                  if (
                    path === 'auriga/uac/start' &&
                    next?.challenge?.id &&
                    ['waiting', 'scanned', 'verifying'].includes(
                      next.challenge.state,
                    ) &&
                    (next.csrf || uac.csrf)
                  ) {
                    postLocal('auriga/uac/cancel', next.csrf || uac.csrf, {
                      id: next.challenge.id,
                    }).catch(() => {});
                  }
                  return;
                }
                setUac(next);
              })
              .catch(() => {
                if (!disposed && mounted.current && !controller.signal.aborted)
                  setError(t('uacUnavailable'));
              })
              .finally(() => {
                if (!disposed && mounted.current && !controller.signal.aborted)
                  setBusy(false);
              });
          };
          const signedIn = uac.state === 'authenticated';
          const challengeStarted = React.useRef(null);
          const [, setTtlTick] = React.useState(0);
          React.useEffect(() => {
            if (!active || opened.current || uac.reason) return;
            opened.current = true;
            if (!signedIn && !challenge && (modal || !uac.lastOutcome))
              run('auriga/uac/start', { automatic: true });
          }, [active, signedIn, challenge, uac.reason, modal, uac.lastOutcome]);
          React.useEffect(() => {
            if (!modal || !pending || !challenge?.expiresAt) return undefined;
            if (challengeStarted.current?.id !== challenge.id) {
              challengeStarted.current = {
                id: challenge.id,
                at: Date.now(),
                expiresAt: Date.parse(challenge.expiresAt),
              };
            }
            const timer = setInterval(() => setTtlTick((n) => n + 1), 200);
            return () => clearInterval(timer);
          }, [modal, pending, challenge?.id, challenge?.expiresAt]);
          if (uac.reason)
            return h(Blocked, {
              tone: 'warning',
              title: t('localIdentity'),
              detail: diagnosticKey
                ? t(diagnosticKey)
                : t(
                    {
                      invalid: 'uacConfigInvalid',
                      storage: 'uacStorageUnavailable',
                      owner_domain: 'uacOwnerDomain',
                    }[uac.reason] ?? 'uacUnavailable',
                  ),
              action: h(Action, { onClick: reload }, t('refresh')),
            });
          const seconds = challenge
            ? Math.max(
                0,
                Math.round(
                  (Date.parse(challenge.expiresAt) - Date.now()) / 1000,
                ),
              )
            : 0;
          if (modal && !signedIn) {
            const needsRefresh =
              !pending &&
              !!challenge &&
              ['expired', 'denied', 'rejected', 'failed', 'cancelled'].includes(
                challenge.state,
              );
            const blockingError =
              error ||
              (needsRefresh && challenge.failureCode === 'owner_mismatch'
                ? t('ownerMismatch')
                : '') ||
              (uac.lastOutcome && uac.lastOutcome.startsWith('revalidation')
                ? t('uacExpiredRescan')
                : '');
            const started = challengeStarted.current;
            const expiresAt = challenge?.expiresAt
              ? Date.parse(challenge.expiresAt)
              : NaN;
            const totalMs =
              started?.id === challenge?.id &&
              Number.isFinite(expiresAt) &&
              expiresAt > started.at
                ? expiresAt - started.at
                : Number.isFinite(expiresAt)
                  ? Math.max(expiresAt - Date.now(), 1)
                  : 1;
            const remainingMs = Number.isFinite(expiresAt)
              ? Math.max(0, expiresAt - Date.now())
              : 0;
            const ttlRatio = pending
              ? Math.max(0, Math.min(1, remainingMs / totalMs))
              : 0;
            const overlayText =
              challenge?.state === 'scanned'
                ? t('uac_scanned')
                : challenge?.state === 'verifying'
                  ? t('uac_verifying')
                  : '';
            const showRefresh =
              needsRefresh ||
              (!pending && !busy && !challenge && !!blockingError);
            return h(
              'section',
              {
                className: 'auriga-card auriga-login-card',
                'aria-label': t('uacTab'),
              },
              h(
                'div',
                { className: 'auriga-login-uac-panel' },
                h(
                  'div',
                  {
                    className: 'auriga-login-uac-frame',
                    'data-state':
                      challenge?.state || (busy ? 'loading' : 'idle'),
                  },
                  showRefresh
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'auriga-login-uac-refresh',
                          disabled: busy,
                          onClick: () => run('auriga/uac/start'),
                        },
                        h(AurigaIcons.RefreshCw, { 'aria-hidden': true }),
                        t('uacRefresh'),
                      )
                    : challenge?.qr && pending
                      ? [
                          h(
                            'svg',
                            {
                              key: 'qr',
                              viewBox: `0 0 ${challenge.qr.size} ${challenge.qr.size}`,
                              width: 160,
                              height: 160,
                              role: 'img',
                              'aria-label': t('uacQr'),
                            },
                            h('rect', {
                              width: challenge.qr.size,
                              height: challenge.qr.size,
                              fill: '#fff',
                            }),
                            h('path', {
                              d: challenge.qr.path,
                              fill: '#000',
                            }),
                          ),
                          overlayText &&
                            h(
                              'div',
                              {
                                key: 'overlay',
                                className: 'auriga-login-uac-overlay',
                                role: 'status',
                              },
                              overlayText,
                            ),
                        ]
                      : pending && overlayText
                        ? h(
                            'div',
                            {
                              className: 'auriga-login-uac-overlay',
                              role: 'status',
                            },
                            overlayText,
                          )
                        : h('div', {
                            className: 'auriga-login-uac-placeholder',
                            'aria-hidden': true,
                          }),
                ),
                h(
                  'div',
                  {
                    className: 'auriga-login-ttl',
                    role: 'progressbar',
                    'aria-valuemin': 0,
                    'aria-valuemax': 100,
                    'aria-valuenow': Math.round(ttlRatio * 100),
                    'aria-hidden': !pending,
                  },
                  h('span', {
                    style: { transform: `scaleX(${ttlRatio})` },
                  }),
                ),
                h(
                  'p',
                  {
                    className: 'auriga-login-uac-caption',
                    role: 'status',
                    'aria-live': 'polite',
                  },
                  t('uacTab'),
                ),
                blockingError &&
                  h(
                    'p',
                    { role: 'alert', className: 'auriga-login-error' },
                    blockingError,
                  ),
              ),
            );
          }
          return h(
            'section',
            {
              className: modal
                ? 'auriga-card auriga-login-card'
                : 'auriga-card',
              'aria-label': t('localIdentity'),
            },
            !modal &&
              h(
                'header',
                null,
                h('h3', null, t('localIdentity')),
                h('span', { className: 'auriga-badge' }, t('uacMethod')),
              ),
            !signedIn &&
              diagnosticKey &&
              h('p', { role: 'status' }, t(diagnosticKey)),
            signedIn
              ? h(
                  'div',
                  { className: 'auriga-facts' },
                  h(
                    'div',
                    { className: 'auriga-row' },
                    h(Dot, { tone: 'done' }),
                    h('strong', null, t('uacSignedIn')),
                  ),
                  h(
                    'dl',
                    null,
                    h('dt', null, t('empNo')),
                    h('dd', null, uac.empNo),
                    uac.displayName && h('dt', null, t('identityLabel')),
                    uac.displayName && h('dd', null, uac.displayName),
                    uac.department && h('dt', null, t('department')),
                    uac.department && h('dd', null, uac.department),
                    h('dt', null, t('loginTime')),
                    h(
                      'dd',
                      null,
                      new Date(uac.loginAt).toLocaleString(state.locale),
                    ),
                    h('dt', null, t('revalidation')),
                    h(
                      'dd',
                      null,
                      t(
                        uac.statusStale || uac.revalidation === 'retrying'
                          ? 'revalidationRetrying'
                          : 'revalidationOk',
                      ),
                    ),
                  ),
                  uac.platformLink === 'mismatch' &&
                    h(
                      'p',
                      { role: 'alert', className: 'auriga-warn' },
                      t('platformMismatch'),
                    ),
                  uac.platformLink === 'matched' &&
                    h('p', null, t('platformMatched')),
                  h('p', null, t('uacLocalHint')),
                  h(
                    'div',
                    { className: 'auriga-actions' },
                    h(
                      Action,
                      {
                        disabled: busy || uac.statusStale,
                        onClick: () => run('auriga/uac/logout'),
                      },
                      t('uacLogout'),
                    ),
                  ),
                )
              : h(
                  'div',
                  { className: 'auriga-scan' },
                  pending && challenge.qr
                    ? h(
                        'figure',
                        {
                          className: 'auriga-qr',
                          'data-state': challenge.state,
                        },
                        h(
                          'svg',
                          {
                            viewBox: `0 0 ${challenge.qr.size} ${challenge.qr.size}`,
                            width: 168,
                            height: 168,
                            role: 'img',
                            'aria-label': t('uacQr'),
                          },
                          h('rect', {
                            width: challenge.qr.size,
                            height: challenge.qr.size,
                            fill: '#fff',
                          }),
                          h('path', { d: challenge.qr.path, fill: '#000' }),
                        ),
                        challenge.state === 'scanned' &&
                          h(
                            'figcaption',
                            { className: 'auriga-qr-overlay' },
                            t('uac_scanned'),
                          ),
                      )
                    : h(
                        'div',
                        {
                          className: 'auriga-qr auriga-qr-empty',
                          'aria-hidden': true,
                        },
                        h(
                          'span',
                          null,
                          challenge ? t('uac_' + challenge.state) : '',
                        ),
                      ),
                  h(
                    'div',
                    { className: 'auriga-scan-side' },
                    h(
                      'p',
                      {
                        role: 'status',
                        'aria-live': 'polite',
                        className: 'auriga-lead',
                      },
                      challenge
                        ? t('uac_' + challenge.state) +
                            (challenge.failureCode === 'owner_mismatch'
                              ? ' · ' + t('ownerMismatch')
                              : '')
                        : uac.lastOutcome &&
                            uac.lastOutcome.startsWith('revalidation')
                          ? t('uacExpiredRescan')
                          : t('uacPrompt'),
                    ),
                    pending &&
                      h('p', null, t('uacValidity') + ' ' + seconds + 's'),
                    h('p', null, t('uacWarning')),
                    uac.ownerBound && h('p', null, t('ownerBound')),
                    error &&
                      h(
                        'p',
                        { role: 'alert', className: 'auriga-warn' },
                        error,
                      ),
                    h(
                      'div',
                      { className: 'auriga-actions' },
                      pending
                        ? h(
                            Action,
                            {
                              disabled: busy,
                              onClick: () =>
                                run('auriga/uac/cancel', { id: challenge.id }),
                            },
                            t('cancel'),
                          )
                        : h(
                            Action,
                            {
                              primary: true,
                              disabled: busy,
                              onClick: () => run('auriga/uac/start'),
                            },
                            t(challenge ? 'uacRetry' : 'uacStart'),
                          ),
                    ),
                    challenge?.correlationId &&
                      h(
                        'small',
                        { className: 'auriga-ref' },
                        t('reference') +
                          ' ' +
                          challenge.correlationId.slice(0, 8),
                      ),
                  ),
                ),
          );
        }
        const launchLoginFragment = [
          '#auriga=login',
          '#auriga=platform-login',
        ].includes(window.location.hash);
        let loginOverlayAvailable = false;
        const loginRequests = new Set();
        const openPlatformLogin = (action) => {
          if (!loginRequests.size) return false;
          loginRequests.forEach((open) => open(action));
          return true;
        };
        function PlatformLogin() {
          const local =
            !cloudMount() &&
            ['127.0.0.1', '[::1]', 'localhost'].includes(
              window.location.hostname,
            );
          const [open, setOpen] = React.useState(false);
          const [settled, setSettled] = React.useState(false);
          const [ownsLogin, setOwnsLogin] = React.useState(false);
          const [request, setRequest] = React.useState(0);
          const [loginTab, setLoginTab] = React.useState('uac');
          const attempted = React.useRef(false);
          const openedManually = React.useRef(false);
          const loginAction = React.useRef('inline_login');
          const manual = React.useRef(false);
          const manualPlatform = React.useRef(false);
          const cancellation = React.useRef(null);
          const uacAuthenticated = React.useRef(false);
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            open && ownsLogin ? 2000 : 15000,
            local &&
              (!settled || (open && ownsLogin) || uacAuthenticated.current),
          );
          const [uac, reloadUac, setUac] = useLocalStatus(
            'auriga/uac/status',
            open ? 2000 : 15000,
            local &&
              (!settled || (open && ownsLogin) || uacAuthenticated.current),
          );
          const hasLocalUac = !!uac?.available;
          const hasLocalUacRef = React.useRef(hasLocalUac);
          hasLocalUacRef.current = hasLocalUac;
          const uacSignedIn = hasLocalUac && uac.state === 'authenticated';
          // A failed status read cannot establish that the company session ended.
          // This ref only governs polling and the automatic dialog.
          if (uac?.available === false || uac?.state === 'signed_out')
            uacAuthenticated.current = false;
          else if (uacSignedIn) uacAuthenticated.current = true;
          const platformAvailable =
            !!shell?.configured && !!shell?.brokerAvailable;
          // A completed interactive failure also reports offline. It carries
          // loginError and may have no saved session to revalidate.
          const offlineStartup =
            !hasLocalUac &&
            platformAvailable &&
            !shell.loggedIn &&
            shell.platform === 'unreachable' &&
            shell.reason === 'offline' &&
            !shell.loginError;
          const closeDialog = () => {
            openedManually.current = false;
            setOpen(false);
          };
          const show = (action) => {
            loginAction.current = 'inline_login';
            manual.current = true;
            openedManually.current = true;
            manualPlatform.current = action === 'platform';
            setLoginTab(
              action !== 'platform' && hasLocalUacRef.current
                ? 'uac'
                : 'platform',
            );
            setSettled(false);
            reloadShell();
            reloadUac();
            setRequest((n) => n + 1);
          };
          const cancelLocalLogin = () => {
            if (!uac?.available || !uac.csrf || uac.state !== 'signed_out')
              return;
            // Even a failed or expired QR can coexist with a startup retry.
            // Before the QR arrives, suppress only automatic recovery.
            const id = uac.challenge?.id;
            postLocal(
              'auriga/uac/cancel',
              uac.csrf,
              id ? { id } : { automatic: true },
            )
              .then((next) => {
                if (!disposed) setUac(next);
              })
              .catch(() => {});
          };
          const cancelPlatformIfActive = () => {
            if (
              !shell?.csrf ||
              !(
                ownsLogin ||
                shell.inlineLogin ||
                shell.platform === 'authenticating'
              )
            )
              return;
            cancellation.current = postLocal(
              'auriga/shell/command',
              shell.csrf,
              { action: 'cancel_login' },
            ).catch(() => {});
          };
          const skip = () => {
            attempted.current = true;
            manual.current = false;
            manualPlatform.current = false;
            try {
              window.sessionStorage.setItem('auriga.login.skipped', '1');
            } catch {
              /* The in-memory attempt also suppresses automatic reopening. */
            }
            cancelPlatformIfActive();
            cancelLocalLogin();
            closeDialog();
            setSettled(true);
          };
          const switchMode = (next) => {
            if (next === 'platform') {
              cancelLocalLogin();
              attempted.current = false;
              openedManually.current = true;
              manualPlatform.current = true;
              setLoginTab('platform');
              return;
            }
            cancelPlatformIfActive();
            attempted.current = false;
            manualPlatform.current = false;
            setLoginTab('uac');
          };
          React.useEffect(() => {
            loginRequests.add(show);
            const onHash = () => {
              if (window.location.hash !== '#auriga=platform-login') return;
              window.history.replaceState(
                null,
                '',
                window.location.pathname + window.location.search,
              );
              // A tray navigation is automatic: it must respect the session skip.
              setSettled(false);
              reloadShell();
              reloadUac();
            };
            window.addEventListener('hashchange', onHash);
            onHash();
            return () => {
              loginRequests.delete(show);
              window.removeEventListener('hashchange', onHash);
            };
          }, []);
          React.useEffect(() => {
            if (!local || (shell === undefined && uac === undefined)) return;
            if (uac === undefined && !manualPlatform.current) return;
            // shell must be loaded before readiness: !shell?.configured is true
            // when shell is still undefined and would freeze status polling.
            if (shell === undefined) return;
            // An offline desktop may still be revalidating its saved login.
            // Poll until the broker has a decision, including a status change
            // while this window was waiting to own the login dialog.
            if (
              offlineStartup &&
              !attempted.current &&
              !openedManually.current
            ) {
              setSettled(false);
              closeDialog();
              return;
            }
            setSettled(
              hasLocalUac ||
                (!!shell && (!shell.configured || !!shell.brokerAvailable)),
            );
            const needsPlatform =
              platformAvailable &&
              !shell?.loggedIn &&
              (!shell.automaticPlatformLink ||
                shell.inlineLogin?.step?.type === 'form');
            if (
              !manualPlatform.current &&
              !manual.current &&
              (uacAuthenticated.current ||
                (!open &&
                  uac?.state === 'signed_out' &&
                  [
                    'revalidation_rejected',
                    'revalidation_unreachable',
                    'user_logout',
                  ].includes(uac.lastOutcome)))
            ) {
              closeDialog();
              return;
            }
            if (hasLocalUac) {
              if (uacSignedIn && !needsPlatform) {
                manualPlatform.current = false;
                closeDialog();
                return;
              }
              if (manualPlatform.current && !needsPlatform) {
                manualPlatform.current = false;
                closeDialog();
                return;
              }
            } else if (!needsPlatform) {
              if (
                !shell?.loggedIn &&
                (manual.current ||
                  (openedManually.current &&
                    shell?.configured &&
                    !shell.brokerAvailable))
              ) {
                if (manual.current) attempted.current = false;
                manual.current = false;
                setOpen(true);
                return;
              }
              manualPlatform.current = false;
              closeDialog();
              return;
            }
            let skipped = false;
            try {
              skipped =
                window.sessionStorage.getItem('auriga.login.skipped') === '1';
            } catch {
              /* Storage is optional; attempted still guards this mount. */
            }
            if (manual.current || (!attempted.current && !skipped)) {
              const wasManualPlatform = manualPlatform.current;
              manual.current = false;
              attempted.current = false;
              const targetTab =
                wasManualPlatform || (uacSignedIn && needsPlatform)
                  ? 'platform'
                  : hasLocalUac
                    ? 'uac'
                    : 'platform';
              setLoginTab(targetTab);
              setOpen(true);
            }
          }, [
            shell,
            uac,
            request,
            hasLocalUac,
            uacSignedIn,
            platformAvailable,
            offlineStartup,
          ]);
          React.useEffect(() => {
            if (!open || loginTab !== 'platform' || !platformAvailable) return;
            const controller = new AbortController();
            let live = true,
              release;
            const locks = window.navigator?.locks;
            if (typeof locks?.request !== 'function') return;
            locks
              .request(
                'auriga-platform-login',
                { signal: controller.signal },
                async () => {
                  if (!live) return;
                  // Refresh after obtaining the lock: a previous window may have
                  // authenticated or cancelled while this window was waiting.
                  const current = await reloadShell();
                  if (!live) return;
                  if (
                    !current?.configured ||
                    !current?.brokerAvailable ||
                    current.loggedIn
                  )
                    return;
                  setOwnsLogin(true);
                  await new Promise((resolve) => {
                    release = resolve;
                  });
                },
              )
              .catch(() => {});
            return () => {
              live = false;
              controller.abort();
              setOwnsLogin(false);
              Promise.resolve(cancellation.current).finally(() => release?.());
            };
          }, [open, loginTab, platformAvailable]);
          React.useEffect(() => {
            if (
              !open ||
              loginTab !== 'platform' ||
              !ownsLogin ||
              (offlineStartup && !openedManually.current) ||
              attempted.current ||
              !shell?.csrf ||
              !shell.configured ||
              !shell.brokerAvailable ||
              shell.automaticPlatformLink ||
              shell.loggedIn
            )
              return;
            attempted.current = true;
            if (shell.inlineLogin || shell.platform === 'authenticating')
              return;
            if (uacSignedIn && !manualPlatform.current) return;
            postLocal('auriga/shell/command', shell.csrf, {
              action: loginAction.current,
            })
              .catch(() => {})
              .finally(reloadShell);
          }, [open, loginTab, ownsLogin, shell, uacSignedIn, offlineStartup]);
          if (!open) return null;
          const activeTab =
            hasLocalUac && (loginTab === 'uac' || !platformAvailable)
              ? 'uac'
              : 'platform';
          const showSwitch = hasLocalUac && platformAvailable;
          const content = h(
            'div',
            { className: 'auriga-shell auriga-login-content' },
            !HostModal &&
              h(
                'header',
                { className: 'auriga-login-header' },
                h(
                  'h3',
                  { className: 'auriga-login-title' },
                  t('loginModalTitle'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-login-close',
                    'aria-label': t('cancel'),
                    onClick: skip,
                  },
                  '×',
                ),
              ),
            h(
              'div',
              { className: 'auriga-login-stage' },
              activeTab === 'uac'
                ? h(LocalIdentityCard, {
                    uac,
                    setUac,
                    reload: reloadUac,
                    active: open && activeTab === 'uac',
                    modal: true,
                  })
                : ownsLogin || !platformAvailable
                  ? h(PlatformCard, {
                      boot: { mode: 'connect' },
                      localSignedIn: uacSignedIn,
                      shell,
                      reloadShell,
                      modal: true,
                    })
                  : h(
                      'p',
                      { role: 'status', className: 'auriga-login-error' },
                      t(
                        typeof window.navigator?.locks?.request === 'function'
                          ? 'loginOtherWindow'
                          : 'loginWindowUnsupported',
                      ),
                    ),
            ),
            h(
              'div',
              { className: 'auriga-login-footer' },
              showSwitch &&
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-login-link',
                    onClick: () =>
                      switchMode(activeTab === 'uac' ? 'platform' : 'uac'),
                  },
                  t(
                    activeTab === 'uac'
                      ? 'otherLoginMethods'
                      : 'switchToUacLogin',
                  ),
                ),
              showSwitch &&
                h('span', {
                  className: 'auriga-login-footer-sep',
                  'aria-hidden': true,
                }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'auriga-login-link auriga-login-skip',
                  onClick: skip,
                },
                t('skipLocalDsh'),
              ),
            ),
          );
          return HostModal
            ? h(
                HostModal,
                {
                  open: true,
                  className: 'auriga-platform-login-dialog',
                  onClose: skip,
                  title: t('loginModalTitle'),
                  closeLabel: t('cancel'),
                },
                content,
              )
            : h(
                'dialog',
                {
                  ref: (dialog) => {
                    if (!dialog || dialog.open) return;
                    if (typeof dialog.showModal === 'function')
                      dialog.showModal();
                    else dialog.open = true;
                  },
                  className: 'auriga-login-modal',
                  'aria-modal': true,
                  'aria-label': t('loginModalTitle'),
                  onCancel: (e) => {
                    e.preventDefault();
                    skip();
                  },
                },
                content,
              );
        }
        function PlatformCard({
          boot,
          shell,
          reloadShell,
          gotoSettings,
          localSignedIn = false,
          modal = false,
        }) {
          const [busy, setBusy] = React.useState(false);
          const [outcome, setOutcome] = React.useState('');
          const [inlineFallback, setInlineFallback] = React.useState(false);
          const intent = React.useRef(null);
          const mounted = React.useRef(true);
          const commandAbort = React.useRef(null);
          React.useEffect(() => {
            mounted.current = true;
            return () => {
              mounted.current = false;
              commandAbort.current?.abort();
            };
          }, []);
          const view = platformView(boot, shell);
          const resident = shell?.loggedIn || shell?.resumeAvailable === true;
          const proofBackoff =
            shell?.localUacProof && shell.platform === 'unreachable';
          const canRetryLocal =
            !shell?.automaticPlatformLink &&
            !proofBackoff &&
            (shell?.canRetryLocalUac === true ||
              (view.kind === 'unreachable' && !resident && localSignedIn));
          const clockSkew = shell?.loginError?.code === 'clock_skew';
          const proofFailed = canRetryLocal && !!shell?.loginError;
          const previous = React.useRef(view.kind);
          React.useEffect(() => {
            const before = previous.current;
            previous.current = view.kind;
            if (before !== 'authenticating' || view.kind === 'authenticating')
              return;
            setOutcome(
              view.kind === 'connected' || view.kind === 'degraded'
                ? 'loginDone'
                : view.kind === 'reauth'
                  ? !clockSkew && shell?.reason === 'expired'
                    ? 'loginExpired'
                    : ''
                  : view.kind === 'unreachable'
                    ? 'loginUnreachable'
                    : intent.current === 'cancel'
                      ? 'loginCancelled'
                      : 'loginDenied',
            );
            intent.current = null;
          }, [view.kind, clockSkew, shell?.reason]);
          const command = (action, input) => {
            intent.current = action === 'cancel_login' ? 'cancel' : action;
            setBusy(true);
            setOutcome('');
            let controller;
            if (action !== 'logout' && action !== 'cancel_login') {
              commandAbort.current?.abort();
              controller = new AbortController();
              commandAbort.current = controller;
            }
            postLocal(
              'auriga/shell/command',
              shell?.csrf,
              {
                action,
                ...(input ? { input } : {}),
              },
              controller?.signal,
            )
              .catch((error) => {
                if (
                  !disposed &&
                  mounted.current &&
                  !controller?.signal.aborted &&
                  error.status !== 409
                )
                  setOutcome('loginUnreachable');
              })
              .finally(() => {
                if (disposed) return;
                if (!mounted.current || controller?.signal.aborted) return;
                setBusy(false);
                reloadShell();
              });
          };
          const inline = shell?.inlineLogin;
          React.useEffect(() => {
            if (
              (!modal && loginOverlayAvailable && !inlineFallback) ||
              !inline ||
              inline.step.type !== 'qr' ||
              busy
            )
              return;
            const timer = setTimeout(
              () => command('inline_advance', { operation: 'poll' }),
              2000,
            );
            return () => clearTimeout(timer);
          }, [inline, busy, modal, inlineFallback]);
          const localized = (text) => text?.[state.locale] ?? text?.en ?? '';
          const altProviders = (inline?.providers ?? []).filter(
            (provider) => provider.id !== inline?.providerId,
          );
          const inlineView =
            inline &&
            h(
              'div',
              { className: 'auriga-scan' },
              !modal &&
                inline.providers.length > 1 &&
                h(
                  'div',
                  { className: 'auriga-actions' },
                  ...inline.providers.map((provider) =>
                    h(
                      'button',
                      {
                        key: provider.id,
                        type: 'button',
                        disabled: busy,
                        onClick: () => {
                          if (provider.id !== inline.providerId)
                            command('inline_advance', {
                              operation: 'select',
                              providerId: provider.id,
                            });
                        },
                      },
                      localized(provider.displayName),
                    ),
                  ),
                ),
              inline.step.type === 'qr' &&
                inline.qr &&
                h(
                  'figure',
                  { className: 'auriga-qr', 'data-state': inline.step.status },
                  h(
                    'div',
                    { className: 'auriga-qr-frame' },
                    h(
                      'svg',
                      {
                        viewBox: `0 0 ${inline.qr.size} ${inline.qr.size}`,
                        width: modal ? 160 : 168,
                        height: modal ? 160 : 168,
                        role: 'img',
                        'aria-label': t('uacQr'),
                      },
                      h('rect', {
                        width: inline.qr.size,
                        height: inline.qr.size,
                        fill: '#fff',
                      }),
                      h('path', { d: inline.qr.path, fill: '#000' }),
                    ),
                  ),
                  h(
                    'figcaption',
                    { role: 'status' },
                    t('uac_' + inline.step.status),
                  ),
                ),
              inline.step.type === 'form' &&
                h(
                  'form',
                  {
                    key: inline.providerId + inline.step.formId,
                    onSubmit: (event) => {
                      event.preventDefault();
                      const values = {};
                      for (const field of inline.step.fields) {
                        if (field.kind === 'info') continue;
                        const control = event.currentTarget.elements.namedItem(
                          field.name,
                        );
                        if (control)
                          values[field.name] =
                            field.kind === 'checkbox'
                              ? control.checked
                              : control.value;
                      }
                      event.currentTarget.reset();
                      command('inline_advance', {
                        operation: 'submit',
                        formId: inline.step.formId,
                        values,
                      });
                    },
                  },
                  inline.step.title &&
                    h('h4', null, localized(inline.step.title)),
                  inline.step.error &&
                    h(
                      'p',
                      {
                        role: 'alert',
                        className: modal ? 'auriga-login-error' : undefined,
                      },
                      inline.step.error.code === 'iam.invalid_credentials'
                        ? t('loginBadCredentials')
                        : localized(inline.step.error.message) ||
                            inline.step.error.code,
                    ),
                  ...inline.step.fields.map((field) =>
                    h(
                      'label',
                      { key: field.name },
                      field.kind !== 'hidden' &&
                        (localized(field.label) || field.name),
                      field.kind === 'info'
                        ? h('p', null, localized(field.help))
                        : field.kind === 'select'
                          ? h(
                              'select',
                              {
                                name: field.name,
                                disabled: busy,
                                required: field.required,
                              },
                              ...(field.options ?? []).map((option) =>
                                h(
                                  'option',
                                  { key: option.value, value: option.value },
                                  localized(option.label),
                                ),
                              ),
                            )
                          : h('input', {
                              name: field.name,
                              type: [
                                'password',
                                'checkbox',
                                'hidden',
                                'email',
                                'tel',
                              ].includes(field.kind)
                                ? field.kind
                                : 'text',
                              autoComplete: field.autocomplete,
                              required: field.required,
                              maxLength: field.maxLength,
                              defaultValue:
                                typeof field.value === 'string'
                                  ? field.value
                                  : undefined,
                              disabled: busy,
                            }),
                    ),
                  ),
                  h(
                    'button',
                    { type: 'submit', disabled: busy },
                    localized(inline.step.submitLabel) || t('platformLogin'),
                  ),
                ),
              modal &&
                altProviders.length > 0 &&
                h(
                  'div',
                  { className: 'auriga-login-switch-wrap' },
                  ...altProviders.map((provider) =>
                    h(
                      'button',
                      {
                        key: provider.id,
                        type: 'button',
                        className: 'auriga-login-switch',
                        disabled: busy,
                        onClick: () =>
                          command('inline_advance', {
                            operation: 'select',
                            providerId: provider.id,
                          }),
                      },
                      localized(provider.displayName),
                    ),
                  ),
                ),
            );
          const account = shell?.account;
          const hint = [
            'source_disabled',
            'admin_disabled',
            'member_disabled',
          ].includes(shell?.reason)
            ? 'accessDisabled'
            : view.kind === 'unreachable' && !shell?.brokerAvailable
              ? 'brokerUnavailable'
              : view.kind;
          return h(
            'section',
            {
              className: modal
                ? 'auriga-card auriga-login-card'
                : 'auriga-card',
              'aria-label': t('platformCard'),
            },
            !modal && h('header', null, h('h3', null, t('platformCard'))),
            !modal &&
              h(
                'div',
                { className: 'auriga-row' },
                h(Dot, { tone: view.tone }),
                h(
                  'strong',
                  { role: 'status' },
                  t(
                    clockSkew
                      ? 'platform_clockSkew'
                      : proofFailed
                        ? 'loginPlatformFailed'
                        : 'platform_' + view.kind,
                  ),
                ),
              ),
            !modal &&
              !proofFailed &&
              !clockSkew &&
              h('p', null, t('platformHint_' + hint)),
            shell?.loggedIn &&
              h(
                'dl',
                null,
                account?.displayName && h('dt', null, t('identityLabel')),
                account?.displayName && h('dd', null, account.displayName),
                boot?.connection?.endpointId && h('dt', null, t('endpoint')),
                boot?.connection?.endpointId &&
                  h('dd', null, boot.connection.endpointId),
                h('dt', null, t('received')),
                h('dd', null, String(boot?.connection?.received ?? 0)),
              ),
            view.kind === 'authenticating' &&
              !inline &&
              h(
                'p',
                {
                  role: 'status',
                  className: modal ? 'auriga-login-uac-ttl' : undefined,
                },
                shell?.automaticPlatformLink
                  ? t('automaticPlatformLink')
                  : modal
                    ? t(shell?.localUacProof ? 'loginLinking' : 'loading')
                    : t(
                        shell?.localUacProof
                          ? 'loginLinking'
                          : 'loginBrowserHint',
                      ),
              ),
            !modal &&
              !canRetryLocal &&
              ['signedOut', 'reauth'].includes(view.kind) &&
              h('p', { className: 'auriga-muted' }, t('loginMethods')),
            (modal ||
              !loginOverlayAvailable ||
              inlineFallback ||
              shell?.localUacProof) &&
              inlineView,
            !modal &&
              view.kind === 'authenticating' &&
              !inline &&
              shell?.deviceAttempt &&
              h(
                'p',
                { role: 'status', 'aria-live': 'polite' },
                t('loginCompare'),
                ' ',
                h('strong', null, shell.deviceAttempt.userCode),
              ),
            proofBackoff && h('p', { role: 'status' }, t('loginProofBackoff')),
            shell?.reason === 'rate_limited' &&
              view.kind === 'unreachable' &&
              h(
                'p',
                {
                  role: 'status',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginRateLimited'),
              ),
            clockSkew &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginClockSkew'),
              ),
            [
              'iam.uac_proof_subject_required',
              'iam.uac_proof_rejected',
              'iam.uac_proof_provider_required',
            ].includes(shell?.loginError?.code) &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginProofRequired'),
              ),
            shell?.reason === 'platform_rejected' &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginRejected'),
              ),
            shell?.reason === 'login_denied' &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t(
                  shell?.loginError?.code === 'iam.invalid_credentials'
                    ? 'loginBadCredentials'
                    : 'loginDenied',
                ),
              ),
            !modal &&
              shell?.loginError &&
              h(
                'details',
                { className: 'auriga-muted' },
                h('summary', null, t('loginDetails')),
                shell.loginError.code,
                ' / ',
                shell.loginError.correlationId,
              ),
            outcome &&
              h(
                'p',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t(outcome),
              ),
            (!modal || !inline || inline.step.type !== 'form') &&
              h(
                'div',
                { className: 'auriga-actions' },
                view.kind === 'unconfigured' &&
                  typeof gotoSettings === 'function' &&
                  h(
                    Action,
                    { primary: true, onClick: gotoSettings },
                    t('configurePlatform'),
                  ),
                canRetryLocal &&
                  h(
                    Action,
                    {
                      primary: true,
                      disabled: busy || !shell?.csrf,
                      onClick: () => command('retry_local_uac'),
                    },
                    t('retryLocalUac'),
                  ),
                ['signedOut', 'reauth'].includes(view.kind) &&
                  h(
                    Action,
                    {
                      primary: !canRetryLocal,
                      disabled: busy || !shell?.csrf,
                      onClick: !modal
                        ? () => {
                            if (
                              !openPlatformLogin(
                                canRetryLocal ? 'platform' : 'inline_login',
                              )
                            ) {
                              setInlineFallback(true);
                              command('inline_login');
                            }
                          }
                        : () => command('inline_login'),
                    },
                    t(modal ? 'platformLogin' : 'platformInlineLogin'),
                  ),
                view.kind === 'authenticating' &&
                  h(
                    Action,
                    { disabled: busy, onClick: () => command('cancel_login') },
                    t('cancel'),
                  ),
                !proofBackoff &&
                  !canRetryLocal &&
                  [
                    'unreachable',
                    'recovering',
                    'degraded',
                    'connected',
                  ].includes(view.kind) &&
                  h(
                    Action,
                    {
                      disabled: busy,
                      onClick:
                        resident && view.kind !== 'connected' && shell?.csrf
                          ? () => command('reconnect')
                          : reloadShell,
                    },
                    t(
                      view.kind === 'connected' || !resident || !shell?.csrf
                        ? 'refresh'
                        : 'reconnect',
                    ),
                  ),
                shell?.loggedIn &&
                  h(
                    Action,
                    { disabled: busy, onClick: () => command('logout') },
                    t('platformLogout'),
                  ),
              ),
          );
        }
        function localProfile(uac, shell) {
          if (
            uac?.available !== true ||
            uac.reason ||
            uac.state !== 'authenticated'
          )
            return undefined;
          const matched =
            shell?.loggedIn === true &&
            uac.platformLink === 'matched' &&
            typeof uac.platformBinding === 'string' &&
            /^[0-9a-f]{64}$/.test(uac.platformBinding) &&
            uac.platformBinding === shell.account?.profileBinding;
          return { ...(matched ? shell.account : {}), ...uac };
        }

        function safeAvatar(value) {
          if (
            typeof value !== 'string' ||
            value.length > 2048 ||
            !/^https?:\/\//.test(value) ||
            /[\s"'<>\\]/.test(value) ||
            Array.from(value).some(
              (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
            )
          )
            return undefined;
          try {
            const url = new URL(value);
            if (
              url.hostname &&
              !url.username &&
              !url.password &&
              !url.hash &&
              url.port !== '0'
            )
              return url;
          } catch {
            /* Optional profile data. */
          }
        }

        // Only reuse a successfully displayed URL for the current, verified
        // session. Browser HTTP caching owns image bytes; no avatar proxy.
        const avatarCacheKey = 'auriga.account-avatar.v1';
        const avatarCacheTtl = 60 * 60 * 1000;
        function cacheAvatar(scope, url) {
          if (!scope || !url || url.search) return;
          try {
            window.sessionStorage.setItem(
              avatarCacheKey,
              JSON.stringify({
                scope,
                url: url.href,
                expires: Date.now() + avatarCacheTtl,
              }),
            );
          } catch {
            /* Browser storage is optional. */
          }
        }
        function cachedAvatar(scope) {
          if (!scope) return undefined;
          try {
            const saved = JSON.parse(
              window.sessionStorage.getItem(avatarCacheKey),
            );
            if (saved?.scope === scope && saved.expires > Date.now()) {
              const url = safeAvatar(saved.url);
              if (url && !url.search) return url;
            }
          } catch {
            /* Browser storage is optional. */
          }
        }
        function clearAvatar() {
          try {
            window.sessionStorage.removeItem(avatarCacheKey);
          } catch {
            /* Optional. */
          }
        }
        function avatarScope(local, account) {
          if (local) {
            // An inherited platform photo is scoped to BOTH live identities so
            // an old platform photo can never fill a missing local avatar.
            if (!local.empNo || !local.loginAt) return undefined;
            const binding =
              typeof account?.profileBinding === 'string' &&
              /^[0-9a-f]{64}$/.test(account.profileBinding) &&
              local.platformLink === 'matched' &&
              local.platformBinding === account.profileBinding;
            return JSON.stringify([
              'uac',
              local.empNo,
              local.loginAt,
              binding ? account.profileBinding : null,
            ]);
          }
          if (
            typeof account?.profileBinding === 'string' &&
            /^[0-9a-f]{64}$/.test(account.profileBinding)
          )
            return JSON.stringify(['platform', account.profileBinding]);
        }
        function useAvatar(
          candidate,
          scope,
          size,
          fallback,
          signedOut = false,
        ) {
          const url = safeAvatar(candidate) ?? cachedAvatar(scope);
          const src = url?.href;
          const key = src ? JSON.stringify([scope, src]) : undefined;
          const [failure, setFailure] = React.useState(null);
          const [loaded, setLoaded] = React.useState(null);
          const active = React.useRef(null);
          active.current = key;
          const errors = failure?.key === key ? (failure?.count ?? 0) : 0;
          const waiting = errors > 0 && !failure.retry;
          React.useEffect(() => {
            if (signedOut) clearAvatar();
          }, [signedOut]);
          React.useEffect(() => {
            if (!waiting || errors > 2) return undefined;
            const timer = setTimeout(
              () => {
                setFailure((current) =>
                  current === failure ? { ...current, retry: true } : current,
                );
              },
              errors === 1 ? 1500 : 6000,
            );
            return () => clearTimeout(timer);
          }, [waiting, errors, failure]);
          if (!src || waiting) return fallback;
          return h(
            'span',
            { className: 'auriga-avatar-image' },
            loaded !== key ? fallback : null,
            h('img', {
              key: `${key}:${errors}`,
              src,
              alt: '',
              width: size,
              height: size,
              referrerPolicy: 'no-referrer',
              draggable: false,
              style: { opacity: loaded === key ? 1 : 0 },
              onLoad: () => {
                if (active.current !== key) return;
                setLoaded(key);
                cacheAvatar(scope, url);
              },
              onError: () => {
                if (active.current !== key) return;
                setLoaded(null);
                setFailure({ key, count: errors + 1, retry: false });
              },
            }),
          );
        }

        function MailHome({ shell, active, onBadge, generation }) {
          const [View, setView] = React.useState(null);
          const [failed, setFailed] = React.useState(false);
          React.useEffect(() => {
            if (!active || View) return;
            let live = true;
            setFailed(false);
            import(localURL('auriga/shell-ui/mail.js?view=mail'))
              .then((module) => {
                if (live && !disposed)
                  setView(() => module.createMailUI(React, Action));
              })
              .catch(() => {
                if (live && !disposed) setFailed(true);
              });
            return () => {
              live = false;
            };
          }, [active, !!View]);
          React.useEffect(() => () => onBadge(0), []);
          const request = async (action, input = {}, signal) => {
            if (disposed || shellSignOutFence)
              throw new Error('common.unauthenticated');
            const response = await fetch(
              localURL('auriga/shell/mail/' + action),
              {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'error',
                signal,
                headers: {
                  'content-type': 'application/json',
                  'X-Auriga-CSRF': shell.csrf,
                },
                body: JSON.stringify({ generation, input }),
              },
            );
            const value = await response.json();
            if (!response.ok) throw new Error(value.code);
            return value;
          };
          const available =
            !shell.statusStale &&
            !shell.recovering &&
            shell.platform === 'authenticated';
          React.useEffect(() => {
            if (!available) {
              onBadge(0);
              return;
            }
            if (active) return;
            const control = new AbortController();
            let checking = false;
            async function refresh() {
              if (document.hidden || checking || control.signal.aborted) return;
              checking = true;
              try {
                const value = await request('unread', {}, control.signal);
                if (
                  !control.signal.aborted &&
                  Number.isInteger(value?.unreadCount)
                )
                  onBadge(value.unreadCount);
              } catch {
                if (!control.signal.aborted) onBadge(0);
              } finally {
                checking = false;
              }
            }
            void refresh();
            const timer = setInterval(refresh, 60000);
            document.addEventListener('visibilitychange', refresh);
            return () => {
              control.abort();
              clearInterval(timer);
              document.removeEventListener('visibilitychange', refresh);
            };
          }, [active, available, generation, shell.csrf]);
          if (!View)
            return (
              active &&
              h(Blocked, {
                title: t('inbox'),
                detail: t(failed ? 'failed' : 'loading'),
              })
            );
          return h(View, {
            request,
            active,
            onBadge,
            account: shell.account,
            locale: ctx.locale.getLocale().active,
          });
        }

        function useCloudView() {
          const [View, setView] = React.useState(null);
          const [loadFailed, setLoadFailed] = React.useState(false);
          const [fallback, setFallback] = React.useState(null);
          React.useEffect(() => {
            let live = true;
            import(localURL('auriga/shell-ui/overview.js?view=home'))
              .then((module) => {
                if (live && !disposed)
                  setView(() => module.createOverviewUI(React));
              })
              .catch(() => {
                if (!live || disposed) return;
                setLoadFailed(true);
                // Cloud actions must still work if only the Home module failed.
                import(localURL('auriga/settings/ui.js'))
                  .then((module) => {
                    if (live && !disposed) setFallback(module);
                  })
                  .catch(() => {});
              });
            return () => {
              live = false;
            };
          }, []);
          return { View, loadFailed, connectionUI: View ?? fallback };
        }
        function useCloudSharing(active) {
          const [view, setView] = React.useState();
          const [attempt, refresh] = React.useState(0);
          React.useEffect(() => {
            if (!active || !cloudMount()) return;
            const controller = new AbortController();
            const { signal } = controller;
            const reload = () => refresh((n) => n + 1);
            window.addEventListener('focus', reload);
            setView(undefined);
            void (async () => {
              try {
                const response = await fetch(localURL('_auriga/sharing'), {
                  credentials: 'same-origin',
                  redirect: 'error',
                  cache: 'no-store',
                  signal,
                });
                if (response.status === 404) {
                  if (!signal.aborted) setView({ capable: false });
                  return;
                }
                if (!response.ok) throw failure();
                const row = await response.json();
                const admin = new URL(row.adminOrigin);
                if (
                  !['https:', 'http:'].includes(admin.protocol) ||
                  admin.origin !== row.adminOrigin ||
                  !/^[a-f0-9]{64}$/.test(row.accessVersion) ||
                  !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
                    row.instanceId,
                  ) ||
                  !Number.isSafeInteger(row.memberCount) ||
                  row.memberCount < 0 ||
                  ![
                    'enabled',
                    'capable',
                    'assigned',
                    'messagingPaused',
                    'uncertain',
                  ].every((key) => typeof row[key] === 'boolean') ||
                  (row.enabled && row.assigned)
                )
                  throw failure();
                if (!signal.aborted) setView(row);
              } catch {
                if (!signal.aborted) setView(null);
              }
            })();
            return () => {
              controller.abort();
              window.removeEventListener('focus', reload);
            };
          }, [active, attempt]);
          return { view, refresh };
        }
        function CloudSharing({ view, refresh }) {
          const link = (label, action) => {
            const dest = new URL('/runtime/agents', view.adminOrigin);
            dest.searchParams.set('instanceId', view.instanceId);
            if (action) {
              dest.searchParams.set('sharing', action);
              dest.searchParams.set('accessVersion', view.accessVersion);
            }
            return h(
              'a',
              {
                href: dest.href,
                'data-action': action,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              t(label),
            );
          };
          const status =
            view === undefined
              ? t('loading')
              : view === null
                ? t('sharingFailed')
                : !view.capable
                  ? t('sharingUnsupported')
                  : t(view.enabled ? 'sharingOn' : 'sharingOff');
          const info = [];
          if (view?.capable) {
            if (view.enabled)
              info.push(
                view.allUsers === true
                  ? t('sharingAll')
                  : t('sharingCount') + ' ' + view.memberCount,
              );
            if (view.uncertain) info.push(t('sharingUnconfirmed'));
            else if (view.messagingPaused) info.push(t('sharingNetwork'));
            if (!view.enabled)
              info.push(t(view.assigned ? 'sharingAssigned' : 'sharingCheck'));
          }
          return h(
            'section',
            {
              className: 'auriga-home-sharing',
              'aria-label': t('sharingTitle'),
            },
            h(
              'div',
              { role: 'status' },
              h('strong', null, t('sharingTitle')),
              status,
              info.length > 0 && h('small', null, info.join(' · ')),
            ),
            h(
              'div',
              null,
              h(
                'button',
                {
                  type: 'button',
                  disabled: view === undefined,
                  onClick: () => refresh((n) => n + 1),
                },
                t('refresh'),
              ),
              view?.capable && link('sharingAccess'),
              view?.capable &&
                !view.assigned &&
                !view.enabled &&
                view.messagingPaused &&
                link('sharingResume', 'resume'),
              view?.capable &&
                !view.assigned &&
                (view.enabled
                  ? link('sharingDisable', 'disable')
                  : link('sharingEnable', 'enable')),
            ),
          );
        }
        function OverviewHome({
          cloudEntry,
          cloudMessagingPaused,
          portalCatalog,
          shell,
          uac,
          version,
          active,
          View,
          loadFailed,
        }) {
          const locale = ctx.locale.getLocale().active;
          const local = localProfile(uac, shell);
          const [profile, , , profileError] = useLocalStatus(
            cloudProfilePath,
            15000,
            !!cloudEntry && active && cloudMount(),
          );
          cloudEntry = profile?.entry ?? cloudEntry;
          const maintenance = cloudEntry === 'admin';
          const sharing = useCloudSharing(maintenance && active);
          const uncertain = maintenance && sharing.view?.uncertain;
          const paused = maintenance
            ? sharing.view?.messagingPaused
            : cloudEntry === 'portal' && cloudMessagingPaused;
          if (!View)
            return h(
              'div',
              {
                className: 'auriga-home',
                role: loadFailed ? 'alert' : 'status',
              },
              h(
                'div',
                { className: 'auriga-home-inner' },
                t(loadFailed ? 'failed' : 'loading'),
              ),
            );
          const localSignedIn = !!local;
          const cloud = View.platformConnectionView(shell, localSignedIn);
          const cloudLabel = View.platformConnectionLabel(cloud.label, locale);
          const localRechecking =
            localSignedIn &&
            (uac.statusStale || uac.revalidation === 'retrying');
          const networkLinked =
            !shell?.statusStale && shell?.network?.connected === true;
          const messaging = shell?.network?.messagingState;
          const networkReady =
            networkLinked && (messaging === undefined || messaging === 'ready');
          const networkOff =
            (cloudEntry && View.cloudNetworkIssueLabel(shell, locale)) ||
            t('overviewNetworkOff');
          const showTeam = !cloudMount() && !cloudEntry;
          const statusItems = [
            cloudEntry
              ? {
                  id: 'entry',
                  tone: 'success',
                  label: t('cloudEntryLabel'),
                  detail: t(
                    cloudEntry === 'admin'
                      ? 'cloudEntryAdmin'
                      : 'cloudEntryPortal',
                  ),
                }
              : {
                  id: 'local',
                  tone: localRechecking
                    ? 'warn'
                    : localSignedIn
                      ? 'success'
                      : 'idle',
                  label: t('overviewLocal'),
                  detail: localRechecking
                    ? t('revalidationRetrying')
                    : localSignedIn
                      ? t('overviewStatusOn')
                      : t('overviewStatusOff'),
                },
            {
              id: 'cloud',
              tone: cloudEntry
                ? profile?.entry
                  ? 'success'
                  : profileError
                    ? 'warn'
                    : 'idle'
                : portalCatalog || cloud.label === 'platformConnected'
                  ? 'success'
                  : cloud.label === 'platformDisconnected'
                    ? 'idle'
                    : 'warn',
              label: t(
                portalCatalog && !maintenance
                  ? 'portalCatalogLabel'
                  : 'overviewCloud',
              ),
              detail: cloudEntry
                ? profile?.entry
                  ? maintenance
                    ? View.platformConnectionLabel('platformConnected', locale)
                    : t('portalCatalogAccess')
                  : profileError
                    ? t('failed')
                    : t('overviewNetworkUnknown')
                : cloudLabel,
            },
            {
              id: 'team',
              tone: 'idle',
              label: t('overviewTeam'),
              detail: t('overviewTeamPlaceholder'),
            },
            {
              id: 'network',
              tone: uncertain
                ? 'warn'
                : paused
                  ? 'idle'
                  : networkReady
                    ? 'success'
                    : networkLinked
                      ? 'warn'
                      : 'idle',
              label: t('overviewNetwork'),
              detail: uncertain
                ? t('overviewNetworkUnknown')
                : paused
                  ? t('overviewNetworkPaused')
                  : !networkLinked
                    ? networkOff
                    : networkReady
                      ? t('overviewNetworkOn')
                      : messaging === 'starting'
                        ? t('overviewMessagingStarting')
                        : messaging === 'recovering'
                          ? t('overviewMessagingRecovering')
                          : t('overviewMessagingUnavailable'),
            },
          ];
          return h(View.OverviewPage, {
            brand: h(BrandMark, { size: 30 }),
            title: t('homeTitle'),
            tagline: t('homeTagline'),
            version,
            items: statusItems.filter((item) => showTeam || item.id !== 'team'),
            showTeam,
            sharing: maintenance
              ? h(CloudSharing, sharing)
              : cloudEntry === 'portal' &&
                cloudMount() &&
                h(
                  'div',
                  { className: 'auriga-home-sharing' },
                  h(
                    'button',
                    {
                      type: 'button',
                      disabled: cloudRestartBusy(),
                      onClick: restartCloud,
                    },
                    t('cloudRestart'),
                  ),
                ),
            locale,
            active,
          });
        }
        const appearanceKey = 'auriga.theme.enabled';
        const themeState = { enabled: true, busy: false, failed: false };
        try {
          const saved = window.localStorage.getItem(appearanceKey);
          if (saved !== null) themeState.enabled = saved === 'true';
        } catch {
          /* This window can still change its theme without local storage. */
        }
        let appearance;
        try {
          const module = require('auriga-dsh/appearance');
          let standaloneDreamSkin = false;
          try {
            require('dsh-dream-skin');
            standaloneDreamSkin = true;
          } catch {
            /* Only the Auriga-integrated theme is controlled here. */
          }
          if (
            !standaloneDreamSkin &&
            module.__aurigaAppearanceInject?.length &&
            ctx.inject &&
            typeof module.install === 'function'
          )
            appearance = module;
        } catch {
          /* Older web hosts can load the Auriga shell without the theme bundle. */
        }
        let appearanceScope;
        const startAppearance = () => {
          if (disposed) return;
          appearanceScope ??= ctx.inject(
            appearance.__aurigaAppearanceInject,
            function aurigaTheme(scope) {
              appearance.install(scope);
            },
          );
          return appearanceScope;
        };
        const stopAppearance = async () => {
          const scope = appearanceScope;
          appearanceScope = undefined;
          await scope?.dispose();
        };
        const toggleAppearance = async () => {
          if (themeState.busy || disposed) return;
          const next = !themeState.enabled;
          themeState.busy = true;
          themeState.failed = false;
          emit();
          try {
            if (next) await startAppearance();
            else await stopAppearance();
            themeState.enabled = next;
            try {
              window.localStorage.setItem(appearanceKey, String(next));
            } catch {
              /* The current theme is already applied. */
            }
          } catch {
            themeState.failed = true;
            if (next) await stopAppearance().catch(() => {});
          } finally {
            themeState.busy = false;
            emit();
          }
        };
        function ThemePage({ renderSlot }) {
          useHostState();
          const { enabled, busy, failed } = themeState;
          return h(
            'div',
            {
              className: 'auriga-appearance-page',
              'data-testid': 'auriga-appearance',
            },
            appearance &&
              h(
                'div',
                { className: 'auriga-appearance-toggle' },
                h('span', null, t('appearanceEnabled')),
                h('button', {
                  type: 'button',
                  className: 'auriga-setting-switch',
                  role: 'switch',
                  'aria-label': t('appearanceEnabled'),
                  'aria-checked': enabled ? 'true' : 'false',
                  disabled: busy,
                  onClick: toggleAppearance,
                }),
              ),
            (!appearance ||
              failed ||
              (enabled && typeof renderSlot !== 'function')) &&
              h(
                'p',
                { className: 'auriga-muted', role: 'status' },
                t('appearanceUnavailable'),
              ),
            appearance &&
              enabled &&
              typeof renderSlot === 'function' &&
              renderSlot('auriga.appearance.body', {}),
          );
        }
        function NativeInventory() {
          const rows = nativeSnapshot?.rows ?? [];
          return h(
            'section',
            {
              className: 'auriga-card auriga-local-inventory',
              'aria-label': t('nativeInventory'),
            },
            h(
              'div',
              { className: 'auriga-row' },
              h('h3', null, t('nativeInventory')),
              h(
                'button',
                {
                  type: 'button',
                  disabled: !!nativePending,
                  onClick: () => void readNativeInventory(true),
                },
                t('nativeRefresh'),
              ),
            ),
            (nativeFailed || !nativeSnapshot) &&
              h(
                'p',
                { role: 'status' },
                t(
                  nativeFailed
                    ? nativeSnapshot
                      ? 'nativeStale'
                      : 'nativeUnavailable'
                    : 'nativeLoading',
                ),
              ),
            nativeSnapshot &&
              ['plugin', 'skill'].map((kind) => {
                const list = rows.filter((row) => row.kind === kind);
                const partial =
                  nativeSnapshot.availability[
                    kind === 'plugin' ? 'plugins' : 'skills'
                  ] !== 'available';
                return h(
                  'div',
                  { key: kind },
                  h(
                    'h4',
                    null,
                    t(kind === 'plugin' ? 'nativePlugins' : 'nativeSkills'),
                  ),
                  list.length > 0 &&
                    h(
                      'ul',
                      null,
                      ...list.map((row) =>
                        h(
                          'li',
                          { key: row.id },
                          row.name,
                          row.version && ' · ' + row.version,
                          typeof row.enabled === 'boolean' &&
                            ' · ' +
                              t(
                                row.enabled
                                  ? 'nativeEnabled'
                                  : 'nativeDisabled',
                              ),
                        ),
                      ),
                    ),
                  (partial || !list.length) &&
                    h(
                      'p',
                      { className: 'auriga-muted' },
                      t(partial ? 'nativePartial' : 'nativeEmpty'),
                    ),
                );
              }),
          );
        }
        const PanelMount = ({ mountRef }) =>
          h('div', { ref: mountRef, className: 'auriga-panel-mount' });
        function CloudArt({ page }) {
          const path = (d, props) => h('path', { d, ...props });
          const paper = { fill: 'var(--paper)' },
            face = { fill: 'currentColor' },
            white = { stroke: 'white' };
          return h(
            'svg',
            {
              className: 'auriga-cloud-art',
              'aria-hidden': true,
              viewBox: '0 0 240 140',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.8,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
            h('ellipse', {
              cx: 120,
              cy: 119,
              rx: 46,
              ry: 4,
              ...face,
              opacity: 0.09,
              stroke: 'none',
            }),
            h(
              'g',
              { opacity: 0.45, strokeWidth: 1.2 },
              path('M29 86Q7 34 90 56T202 90Q236 70 179 36', {
                strokeDasharray: '3 5',
              }),
              h('circle', { cx: 34, cy: 92, r: 3 }),
              h('circle', { cx: 176, cy: 35, r: 3 }),
              path('M63 91l-12 17m129-10 21-15'),
            ),
            path(
              'M62 23q1 11 11 12-10 1-11 12-1-11-11-12 10-1 11-12M190 55q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9',
              { ...face, stroke: 'none' },
            ),
            path('M51 108h.1M201 83h.1M180 98h.1M63 91h.1', { strokeWidth: 3 }),
            page === 'team'
              ? h(
                  'g',
                  null,
                  path(
                    'M105 74V45q0-10 10-10h39q10 0 10 10v26q0 10-10 10h-1v13l-16-13h-22q-10 0-10-7Z',
                    paper,
                  ),
                  path(
                    'M78 66q0-10 10-10h42q10 0 10 10v23q0 10-10 10h-22l-18 13V99h-2q-10 0-10-10Z',
                    face,
                  ),
                  path('M98 78h24', {
                    ...white,
                    strokeWidth: 5,
                    strokeDasharray: '.1 11',
                  }),
                )
              : page === 'inbox'
                ? h(
                    'g',
                    null,
                    path('M78 61l42-32 42 32v43H78z', paper),
                    h('rect', {
                      x: 90,
                      y: 40,
                      width: 60,
                      height: 55,
                      rx: 5,
                      fill: 'var(--dsw-alias-bg-layer-1,Canvas)',
                    }),
                    path('M102 53h35m-35 9h24'),
                    path('M78 61l42 27 42-27v39q0 5-6 5H84q-6 0-6-5Z', face),
                    path('M81 102l29-20m49 20-29-20', {
                      ...white,
                      opacity: 0.7,
                    }),
                  )
                : h(
                    'g',
                    null,
                    path('M82 50l38-19 38 19v43l-38 20-38-20z', paper),
                    path('M120 70l38-20v43l-38 20z', {
                      ...face,
                      fillOpacity: 0.65,
                    }),
                    path(
                      'M82 50l38 20 38-20M120 70v43M101 41l38 19v14l7-4V56l-38-19M92 79l12 6m-12 1 8 4',
                    ),
                  ),
          );
        }
        function Main({ renderSlot } = {}) {
          const updateStatus = useDesktopUpdate();
          const desktop = updateStatus?.accessDenied ? null : updateStatus;
          const host = useHostState();
          const [phase, retry] = useBootstrap(true);
          const [authRequired, setAuthRequired] = React.useState(false);
          // Use the reserved mount for presentation even before bootstrap.
          // Hosted workers have network settings, but no desktop mail or Team.
          const hosted = cloudMount();
          const visibleTab = (value) =>
            hosted && (value === 'team' || value === 'inbox')
              ? 'settings'
              : value;
          const [tab, updateTab] = React.useState(() =>
            visibleTab(selectedTab),
          );
          const setTab = (value) => {
            selectedTab = visibleTab(value);
            updateTab(selectedTab);
          };
          const [navExpanded, setNavExpanded] = React.useState(readNavExpanded);
          const [inboxBadge, setInboxBadge] = React.useState(0);
          const ref = React.useRef(null);
          const boot = phase.status === 'ready' ? phase.boot : undefined;
          // Desktop is a loopback DSH host. Start its identity route even
          // when the resource bundle is missing or has failed integrity checks.
          const local =
            !!phase.boot ||
            ['127.0.0.1', '[::1]', 'localhost'].includes(
              window.location.hostname,
            );
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            4000,
            local,
          );
          const [uac] = useLocalStatus('auriga/uac/status', 15000, local);
          // An exclusive portal user shares the resident maintenance host.
          // Its bootstrap says admin; only Edge knows the browser audience.
          const [profile] = useLocalStatus(
            cloudProfilePath,
            15000,
            hosted && !!boot?.cloudEntry,
          );
          const showInbox = !hosted && !boot?.cloudMessagingPaused;
          const nativeDesktop = !!phase.boot || !!desktop;
          const nativeMine = nativeDesktop && tab === 'mine';
          React.useEffect(() => {
            if (nativeDesktop && !desktop?.required) void readNativeInventory();
          }, [nativeDesktop, !!desktop?.required, nativeMine]);
          const platform = platformView(phase.boot, local ? shell : undefined);
          const { View, loadFailed, connectionUI } = useCloudView();
          const [connecting, setConnecting] = React.useState(false);
          const inFlight = React.useRef(false);
          const catalogSession =
            boot?.portalCatalog ??
            (boot?.mode === 'connect' &&
            desktopCatalog &&
            (!shell?.account?.subject ||
              (desktopCatalog.ownerId === shell.account.subject &&
                desktopCatalog.generation ===
                  catalogGenerationOf(shell.account)))
              ? desktopCatalog
              : undefined);
          const resourcesReady =
            boot?.mode === 'connect' &&
            (!!catalogSession || shell?.loggedIn === true);
          const managementReady =
            (!!boot?.portalCatalog && !authRequired) ||
            (boot?.mode === 'connect' &&
              !desktop?.required &&
              shell?.loggedIn === true &&
              !shell.statusStale &&
              !shell.recovering &&
              !catalogSuspended &&
              !authRequired &&
              !shellSignOutFence &&
              (shell.platform === undefined ||
                shell.platform === 'authenticated'));
          // The signed panel combines native inventory and scoped platform
          // resources. Keep native-only access independent of the cloud gate.
          const unifiedMine = nativeMine && managementReady && !!catalogSession;
          // Older brokers may authenticate without supplying a catalog scope.
          // Preserve the legacy platform view, but never reuse a mismatched scope.
          const legacyMine = nativeMine && managementReady && !desktopCatalog;
          const showMinePanel = unifiedMine || legacyMine;
          React.useEffect(() => {
            const container = ref.current;
            if (!container || !boot || !verifiedPanel()) return;
            if (!panelElement) {
              panelElement = document.createElement(ELEMENT);
              panelElement.setAttribute('tabs', 'host');
              const root = panelElement.shadowRoot;
              if (root) {
                // Activity Bar owns navigation.
                const chrome = document.createElement('style');
                chrome.textContent =
                  'aside.resources > .resource-header,aside.resources > nav[role="tablist"]{display:none}';
                root.append(chrome);
              }
            }
            const el = panelElement;
            detachPanel?.();
            const onNav = (ev) => navigate(ev.detail?.to);
            const onNotify = (ev) => notify(ev.detail);
            const onAuth = () => {
              if (local && desktopCatalog) {
                // Wait for the regular poll before resuming a denied catalog.
                suspendDesktopCatalog();
                return;
              }
              setAuthRequired(true);
              if (local) void reloadShell();
            };
            el.addEventListener('auriga-navigate', onNav);
            el.addEventListener('auriga-notify', onNotify);
            el.addEventListener('auriga-auth-required', onAuth);
            container.append(el);
            const cleanup = () => {
              el.removeEventListener('auriga-navigate', onNav);
              el.removeEventListener('auriga-notify', onNotify);
              el.removeEventListener('auriga-auth-required', onAuth);
              if (el.parentNode === container) el.remove();
              if (detachPanel === cleanup) detachPanel = undefined;
              const index = cleanups.indexOf(cleanup);
              if (index >= 0) cleanups.splice(index, 1);
            };
            detachPanel = cleanup;
            cleanups.push(cleanup);
            return cleanup;
          }, [boot]);
          React.useEffect(() => {
            const el = panelElement;
            if (!el || !boot) return;
            el.hidden =
              !!desktop?.required ||
              !resourcesReady ||
              (nativeMine && !showMinePanel);
            if (resourcesReady || boot.mode === 'standalone') {
              const next = panelContext(boot, catalogSession);
              if (
                !el.context ||
                Object.keys(next).some((key) => next[key] !== el.context[key])
              )
                el.context = next;
            } else if (el.context && !desktopCatalog) el.context = undefined;
          }, [
            boot,
            resourcesReady,
            catalogSession,
            host.locale,
            host.theme,
            nativeMine,
            showMinePanel,
            !!desktop?.required,
          ]);
          React.useEffect(() => {
            if (
              shell?.loggedIn === true &&
              !shell.statusStale &&
              !shell.recovering &&
              (shell.platform === undefined ||
                shell.platform === 'authenticated')
            )
              setAuthRequired(false);
          }, [shell]);
          React.useEffect(() => {
            if (
              resourcesReady &&
              panelElement?.context &&
              !panelElement.hidden &&
              (tab === 'market' || tab === 'mine')
            )
              panelElement.showTab?.(tab);
          }, [
            tab,
            boot,
            catalogSession,
            resourcesReady,
            showMinePanel,
            !!desktop?.required,
          ]);
          React.useEffect(() => {
            if (local || !showInbox) return;
            let cancelled = false;
            const refreshBadge = () => {
              Promise.resolve()
                .then(() => consentBridge?.snapshot?.())
                .then((snapshot) => {
                  if (cancelled) return;
                  const count = Array.isArray(snapshot?.pending)
                    ? snapshot.pending.length
                    : 0;
                  setInboxBadge(count);
                })
                .catch(() => {
                  if (!cancelled) setInboxBadge(0);
                });
            };
            const onVis = () => {
              if (!document.hidden) refreshBadge();
            };
            refreshBadge();
            const timer = setInterval(() => {
              if (!document.hidden) refreshBadge();
            }, 15000);
            document.addEventListener('visibilitychange', onVis);
            return () => {
              cancelled = true;
              clearInterval(timer);
              document.removeEventListener('visibilitychange', onVis);
            };
          }, [local, showInbox, tab]);
          React.useEffect(() => {
            const onKeyDown = (event) => {
              if (
                (event.metaKey || event.ctrlKey) &&
                !event.shiftKey &&
                !event.altKey &&
                event.key === ','
              ) {
                event.preventDefault();
                setTab('settings');
              }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => window.removeEventListener('keydown', onKeyDown);
          }, []);
          const toggleNavExpanded = () => {
            setNavExpanded((current) => {
              const next = !current;
              writeNavExpanded(next);
              return next;
            });
          };

          const cloud =
            local && connectionUI
              ? connectionUI.platformConnectionView(
                  shell,
                  !!localProfile(uac, shell),
                )
              : null;
          const configured = platform.kind !== 'unconfigured';
          const cloudAction = local && configured ? cloud?.action : null;
          const command = ['reconnect', 'retry_local_uac'].includes(
            cloudAction,
          );
          const busy =
            connecting ||
            !!desktop?.required ||
            !!shellSignOutFence ||
            (command && !shell?.csrf);
          const reconnect = async () => {
            if (busy || inFlight.current || !cloudAction) return;
            if (cloudAction === 'refresh') return reloadShell();
            if (!command) {
              if (
                !openPlatformLogin(
                  cloudAction === 'verify' ? 'platform' : undefined,
                )
              )
                notify({
                  level: 'warning',
                  message: t('loginEntryUnavailable'),
                });
              return;
            }
            inFlight.current = true;
            setConnecting(true);
            const controller = new AbortController();
            const timeout = later(() => controller.abort(), 35000);
            try {
              await postLocal(
                'auriga/shell/command',
                shell.csrf,
                { action: cloudAction },
                controller.signal,
              );
            } catch {
              if (!disposed)
                notify({ level: 'warning', message: t('cloudFailed') });
            } finally {
              clearTimer(timeout);
              if (!disposed) await reloadShell();
              inFlight.current = false;
              if (!disposed) setConnecting(false);
            }
          };
          const cloudActions = () =>
            h(
              'div',
              { className: 'auriga-cloud-foot' },
              cloudAction &&
                cloudAction !== 'configure' &&
                h(
                  Action,
                  { primary: true, disabled: busy, onClick: reconnect },
                  t(
                    connecting
                      ? 'cloudBusy'
                      : cloudAction === 'refresh'
                        ? 'refresh'
                        : cloudAction === 'verify'
                          ? 'cloudVerify'
                          : 'reconnect',
                  ),
                ),
              h(
                Action,
                { primary: !configured, onClick: () => setTab('settings') },
                t('gotoSettings'),
              ),
            );
          const cloudPage = (page) => {
            if (hosted)
              return h(
                'div',
                { className: 'auriga-cloud-strip', role: 'status' },
                t('hostedCatalogUnavailable'),
              );
            const team = page === 'team';
            const connected = cloud?.label === 'platformConnected';
            const ready = team && connected;
            const hint = !configured
              ? t('cloudConfigure')
              : cloud &&
                  ![
                    'platformConnected',
                    'platformSignedIn',
                    'platformAwaiting',
                    'platformDisconnected',
                  ].includes(cloud.label)
                ? connectionUI.platformConnectionLabel(
                    cloud.label,
                    ctx.locale.getLocale().active,
                  )
                : null;
            return h(
              'div',
              { className: 'auriga-cloud-page' },
              h(
                'div',
                { className: 'auriga-cloud-head' },
                h('strong', null, t('tab_' + page)),
                h(
                  'span',
                  { className: 'auriga-cloud-state', role: 'status' },
                  h(Dot, {
                    tone: connected ? 'done' : connecting ? 'ongoing' : 'idle',
                  }),
                  t(
                    connected
                      ? 'cloudOn'
                      : connecting
                        ? 'cloudBusy'
                        : local &&
                            (!cloud || cloud.label === 'connectionUnknown')
                          ? 'cloudUnknown'
                          : 'cloudOff',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'auriga-cloud-body' },
                h(CloudArt, { page }),
                h(
                  'h2',
                  null,
                  t(
                    team
                      ? 'teamWelcome'
                      : page === 'market'
                        ? 'marketWelcome'
                        : 'mailWelcome',
                  ),
                ),
                h(
                  'p',
                  null,
                  hint ||
                    t(
                      team
                        ? 'teamIntro'
                        : page === 'market'
                          ? 'marketIntro'
                          : 'mailIntro',
                    ),
                ),
                ready
                  ? local &&
                      showInbox &&
                      shell?.platform === 'authenticated' &&
                      shell?.csrf &&
                      catalogGenerationOf(shell.account) &&
                      !desktop?.required &&
                      !shellSignOutFence &&
                      h(
                        'div',
                        { className: 'auriga-cloud-foot' },
                        h(
                          Action,
                          { onClick: () => setTab('inbox') },
                          t('teamMail'),
                        ),
                      )
                  : cloudActions(),
              ),
            );
          };
          const panel = (id, ...children) =>
            h(
              'section',
              {
                role: 'tabpanel',
                id: 'auriga-panel-' + id,
                'aria-labelledby': 'auriga-tab-' + id,
                className: 'auriga-tabpanel',
                hidden: tab !== id,
              },
              ...children,
            );
          const resourceTab = tab === 'market' || tab === 'mine';
          const banners = [
            hosted &&
              boot?.cloudEntry &&
              (profile?.entry ?? boot.cloudEntry) === 'portal' &&
              restartBanner(),
            host.toast &&
              h(
                'div',
                {
                  key: 'host-toast',
                  role: 'status',
                  'data-level': host.toast.level,
                  className: 'auriga-banner',
                },
                host.toast.message,
              ),
          ].filter(Boolean);
          return h(
            AurigaLayout,
            {
              tab,
              onTabChange: setTab,
              expanded: navExpanded,
              onToggleExpanded: toggleNavExpanded,
              badges: { inbox: inboxBadge || undefined },
              showTeam: !hosted,
              showInbox,
              banners,
            },
            panel(
              'overview',
              h(OverviewHome, {
                cloudEntry: boot?.cloudEntry,
                cloudMessagingPaused: boot?.cloudMessagingPaused,
                portalCatalog: boot?.portalCatalog,
                View,
                loadFailed,
                shell,
                uac: local ? uac : undefined,
                version: desktop?.runningVersion,
                active: tab === 'overview',
              }),
            ),
            panel(tab === 'mine' ? 'market' : 'mine'),
            panel(
              tab === 'mine' ? 'mine' : 'market',
              boot && h(PanelMount, { key: 'resource-mount', mountRef: ref }),
              nativeMine &&
                !desktop?.required &&
                !unifiedMine &&
                h(NativeInventory),
              nativeMine &&
                !desktop?.required &&
                !showMinePanel &&
                phase.status === 'ready' &&
                h(
                  'div',
                  { className: 'auriga-cloud-strip' },
                  h(
                    'span',
                    null,
                    t(
                      hosted
                        ? 'hostedCatalogUnavailable'
                        : 'platformManagementOffline',
                    ),
                  ),
                  !hosted && cloudActions(),
                ),
              phase.status !== 'ready'
                ? resourceTab &&
                    (!nativeMine || phase.status === 'error') &&
                    notice(phase, retry)
                : !nativeMine &&
                    !resourcesReady &&
                    resourceTab &&
                    cloudPage(tab),
              // Native inventory and the offline resource page already
              // provide the hosted recovery hint when the panel is hidden.
              authRequired &&
                (!hosted ||
                  (resourcesReady && !nativeMine && !desktop?.required)) &&
                h(
                  'div',
                  { role: 'status', className: 'auriga-banner' },
                  h(
                    'span',
                    null,
                    t(hosted ? 'hostedCatalogUnavailable' : 'authRequired'),
                  ),
                  h(
                    Action,
                    { onClick: () => setAuthRequired(false) },
                    t('dismiss'),
                  ),
                ),
            ),
            !hosted && panel('team', cloudPage('team')),
            showInbox &&
              panel(
                'inbox',
                local
                  ? shell?.loggedIn &&
                    shell.csrf &&
                    !shellSignOutFence &&
                    !desktop?.required &&
                    catalogGenerationOf(shell.account)
                    ? h(
                        'div',
                        { className: 'auriga-mail-host' },
                        (shell.statusStale ||
                          shell.recovering ||
                          shell.platform !== 'authenticated') &&
                          cloudPage('inbox'),
                        h(
                          'div',
                          {
                            hidden:
                              !!shell.statusStale ||
                              !!shell.recovering ||
                              shell.platform !== 'authenticated',
                          },
                          h(MailHome, {
                            key: catalogGenerationOf(shell.account),
                            generation: catalogGenerationOf(shell.account),
                            shell,
                            active:
                              tab === 'inbox' &&
                              !shell.statusStale &&
                              !shell.recovering &&
                              shell.platform === 'authenticated',
                            onBadge: setInboxBadge,
                          }),
                        ),
                      )
                    : cloudPage('inbox')
                  : h(ConsentSection),
              ),
            panel(
              'appearance',
              tab === 'appearance' && h(ThemePage, { renderSlot }),
            ),
            Memory &&
              panel(
                'memwiki',
                tab === 'memwiki' &&
                  h(
                    'div',
                    { className: 'auriga-memory-page' },
                    h(Memory, { title: t('tab_memwiki') }),
                  ),
              ),
            panel(
              'settings',
              tab === 'settings' &&
                h(Settings, {
                  embedded: true,
                  gotoOverview: () => setTab('overview'),
                }),
            ),
          );
        }
        effect(() => {
          try {
            return ctx.slots.inject('auriga.platform-card', () =>
              ctx.slots.register(
                {
                  name: 'auriga.platform-card',
                  locale: NS,
                },
                PlatformCard,
              ),
            );
          } catch {
            /* Hosts without this seat skip the login-card harness registration. */
          }
        }, 'auriga-shell: platform card harness');
        effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  locale: NS,
                  label: () => t('panel'),
                },
                ({ size, active }) =>
                  h(active ? IconUsersOutlineMedium : IconUsersOutlineRegular, {
                    size,
                    className: 'auriga-sidebar-launcher',
                    'aria-hidden': true,
                  }),
              ),
            ),
          'auriga-shell: sidebar',
        );
        // The native external catalog is per activation. This session-scoped
        // view folds follow-ups by the stable handle, never by target address.
        const remoteStates = new Map([
          ['sending', 'remoteSending'],
          ['waiting', 'remoteWaiting'],
          ['accepted', 'remoteAccepted'],
          ['running', 'remoteRunning'],
          ['stopping', 'remoteStopping'],
          ['cancelled', 'remoteCancelled'],
          ['completed', 'remoteCompleted'],
          ['failed', 'remoteFailed'],
          ['unknown', 'remoteUnknown'],
          ['submitted', 'remoteRecorded'],
          ['request_submitted', 'remoteRecorded'],
          ['error', 'remoteErrorCall'],
        ]);
        const callTitles = new Map([
          ['get', 'remoteGet'],
          ['list', 'remoteList'],
          ['cancel', 'remoteStop'],
          ['steer', 'remoteSteer'],
          ['answer', 'remoteAnswer'],
          ['ask', 'remoteAsk'],
          ['progress', 'remoteProgress'],
          ['attach', 'remoteAttach'],
          ['download', 'remoteDownload'],
        ]);
        const remoteErrors = new Map([
          ['network.contact_denied', 'remoteDenied'],
          ['network.target_unavailable', 'remoteOffline'],
          ['network.contact_pending', 'remoteContactPending'],
          ['network.unauthorized', 'remoteUnauthorized'],
          ['network.quota_exceeded', 'remoteQuota'],
          ['network.local_registration_required', 'remoteRegistration'],
          ['network.protocol_error', 'remoteProtocol'],
          ['network.conflict', 'remoteConflict'],
          ['network.overloaded', 'remoteOverload'],
          ['network.outcome_unknown', 'remoteUnknown'],
          ['submission_failed', 'remoteSubmission'],
          ['workspace_unavailable', 'remoteWorkspace'],
          ['model_unavailable', 'remoteModelOffline'],
          ['model_request_failed', 'remoteModel'],
          ['model_route_not_found', 'remoteModelRoute'],
          ['model_blocked', 'remoteModelBlocked'],
          ['model_limit', 'remoteModelLimit'],
          ['execution_failed', 'remoteFailed'],
          ['mixed_input', 'remoteMixedInput'],
          ['result_too_large', 'remoteOutput'],
          ['empty_result', 'remoteOutput'],
        ]);
        const remoteActive = (row) =>
          [
            'sending',
            'waiting',
            'accepted',
            'running',
            'stopping',
            'unknown',
          ].includes(row.status);
        const hasQuestion = (row) =>
          ['running', 'unknown'].includes(row.status) &&
          (row.hasQuestion === true ||
            (typeof row.question === 'string' && !!row.question.trim())) &&
          typeof row.questionId === 'string' &&
          !!row.questionId;
        const remoteStatus = (row) =>
          t(
            hasQuestion(row)
              ? 'remoteQuestion'
              : (remoteStates.get(row.status) ?? 'remoteUnknown'),
          );
        const remoteTone = (row) =>
          hasQuestion(row) || row.status === 'unknown'
            ? 'warning'
            : row.status === 'failed'
              ? 'error'
              : row.status === 'completed'
                ? 'done'
                : remoteActive(row)
                  ? 'ongoing'
                  : 'idle';
        const progressOf = (row) =>
          Array.isArray(row.progress)
            ? row.progress.filter(
                (item) => typeof item === 'string' && item.trim(),
              )
            : [];
        const remoteReason = (row) =>
          remoteErrors.has(row.errorCode) &&
          h(
            'div',
            null,
            t('remoteReason'),
            ' · ',
            t(remoteErrors.get(row.errorCode)),
          );
        const NativeMarkdown = probe('MarkdownText');
        const useCopy = probe('useClipboardCopy');
        function CopyReply({ text }) {
          const { copied, onCopy } = useCopy(text);
          return h(
            'button',
            { type: 'button', className: 'auriga-task-copy', onClick: onCopy },
            t(copied ? 'remoteCopied' : 'remoteCopy'),
          );
        }
        function replyContent(text) {
          // Never issue network requests or local-file opens for peer content.
          // A link or an image stays literal. HTML is never enabled.
          if (
            !NativeMarkdown ||
            /!\[|\]\s*[([]|https?:|www\.|<|\]\s*:/iu.test(text)
          )
            return h('span', null, text);
          return h(NativeMarkdown, {
            text,
            omitHtml: true,
            labels: {
              code: {
                copyLabel: t('remoteCopy'),
                copiedLabel: t('remoteCopied'),
                toolbarLabels: {
                  codeLabel: t('remoteCode'),
                  wrapLabel: t('remoteWrap'),
                  unwrapLabel: t('remoteUnwrap'),
                },
              },
              footnotes: t('remoteFootnotes'),
            },
          });
        }
        function remoteInfo(row, rounds) {
          const profile = row?.profile;
          return h(
            'details',
            { className: 'auriga-task-info' },
            h('summary', null, t('remoteInfo')),
            h('div', null, rounds[0].target),
            h('div', null, '#' + rounds[0].taskId),
            row?.contact?.onlineState === 'online' &&
              h('div', null, t('remoteSeenOnline')),
            row?.contact?.onlineState === 'offline' &&
              h('div', null, t('remoteSeenOffline')),
            profile &&
              typeof profile.capabilities === 'string' &&
              h(
                'div',
                null,
                t('remoteProfile'),
                ' · ',
                profile.capabilities,
                ' · ',
                t('remoteLoad'),
                ' ',
                String(profile.activeTasks),
                ' · ',
                new Date(profile.observedAt).toLocaleString(),
              ),
          );
        }

        const remoteResult = (row) =>
          row.side !== 'worker' &&
          ['completed', 'failed'].includes(row.status) &&
          typeof row.text === 'string' &&
          row.text &&
          h(
            'div',
            { className: 'auriga-remote-text', dir: 'auto' },
            h('small', null, t('remoteResult')),
            h('br'),
            row.text,
          );
        const remoteId = (value) =>
          typeof value === 'string' &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
        const remoteAddress = (value) =>
          typeof value === 'string' &&
          /^aur1:(?:[1-9a-f][0-9a-f]{0,15}\.){1,2}(?:0|[1-9a-f][0-9a-f]{0,15})$/.test(
            value,
          );
        function groupRemote(tasks) {
          if (!Array.isArray(tasks)) throw failure();
          const groups = new Map();
          for (const row of tasks) {
            if (
              !remoteId(row?.taskId) ||
              !remoteId(row.roundId) ||
              !remoteAddress(row.target) ||
              (row.side !== undefined &&
                row.side !== 'parent' &&
                row.side !== 'worker') ||
              !remoteStates.has(row.status) ||
              !Number.isFinite(row.created) ||
              !Number.isFinite(row.updated)
            )
              continue;
            const key =
              (row.side === 'worker' ? 'worker' : 'parent') + row.taskId;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
          }
          return [...groups.values()].sort(
            (a, b) => b.at(-1).updated - a.at(-1).updated,
          );
        }
        function remoteTime(row) {
          const seconds = Math.max(
            0,
            Math.floor(
              ((remoteActive(row) && row.status !== 'unknown'
                ? Date.now()
                : row.updated) -
                row.created) /
                1000,
            ),
          );
          return [
            Math.floor(seconds / 60),
            String(seconds % 60).padStart(2, '0'),
          ].join(':');
        }
        function remoteState(owner, generation) {
          const state = statusChannels[shellStatusPath].get().value;
          const scope = messagingScope(state);
          if (
            !scope ||
            scope.owner !== owner ||
            scope.generation !== generation
          )
            throw failure();
          return state;
        }
        async function remoteRead(input, signal, owner, generation) {
          const state = remoteState(owner, generation);
          const response = await fetch(
            localURL('auriga/shell/messaging/remote'),
            {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal,
              headers: {
                'content-type': 'application/json',
                'X-Auriga-CSRF': state.csrf,
              },
              body: JSON.stringify(input),
            },
          );
          if (!response.ok) throw failure();
          return response.json();
        }
        const isFile = (file) =>
          typeof file?.id === 'string' &&
          /^[0-9a-f]{64}$/.test(file.id) &&
          typeof file.sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(file.sha256) &&
          Number.isSafeInteger(file.size) &&
          file.size >= 0 &&
          file.size <= 524288 &&
          typeof file.name === 'string' &&
          file.name.length > 0 &&
          file.name.length <= 120 &&
          file.name === file.name.trim() &&
          !file.name.endsWith('.') &&
          !/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(file.name) &&
          !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(file.name);
        async function saveFile(file, result, check, preview) {
          if (
            !isFile(file) ||
            result.name !== file.name ||
            typeof result.data !== 'string' ||
            result.data.length !== 4 * Math.ceil(file.size / 3)
          )
            throw failure();
          const raw = window.atob(result.data);
          if (raw.length !== file.size) throw failure();
          const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
          // The host checks integrity before serving any bytes. On secure
          // origins, verify the file also matches the selected listing.
          if (window.crypto?.subtle) {
            const hash = await window.crypto.subtle.digest('SHA-256', bytes);
            const hex = Array.from(new Uint8Array(hash), (b) =>
              b.toString(16).padStart(2, '0'),
            ).join('');
            if (hex !== file.sha256) throw failure();
          }
          check();
          if (preview) {
            const text = new globalThis.TextDecoder('utf-8', {
              fatal: true,
            }).decode(bytes);
            if (text.includes('\0')) throw failure();
            return preview(text);
          }
          const url = URL.createObjectURL(
            new window.Blob([bytes], { type: 'application/octet-stream' }),
          );
          const link = document.createElement('a');
          try {
            link.download = file.name;
            link.href = url;
            document.body.append(link);
            link.click();
          } finally {
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }
        function localList(rows) {
          if (!Array.isArray(rows)) return [];
          return rows.filter(
            (row) =>
              typeof row?.id === 'string' &&
              row.id &&
              typeof row.name === 'string' &&
              row.name &&
              [
                'running',
                'inactive',
                'unavailable',
                'unsupported',
                'corrupt',
              ].includes(row.status),
          );
        }
        const remoteTarget = (row) => ({
          taskId: row.taskId,
          roundId: row.roundId,
        });
        function messageTarget(row) {
          if (row.side === 'worker') return;
          if (hasQuestion(row))
            return {
              action: 'answer',
              ...remoteTarget(row),
              questionId: row.questionId,
            };
          if (row.status === 'running' && !row.question)
            return { action: 'steer', ...remoteTarget(row) };
        }
        const localTarget = (row) =>
          row.canSteer === true
            ? { action: 'localSteer', agentId: row.id }
            : undefined;
        // DSH 0.3 catalogs external activations per round. Keep its execution
        // records intact. Only the panel and its counter see this grouped view.
        const remoteKind = 'auriga-remote';
        const remoteTab = 'auriga-dsh/remote';
        const remoteKey = (row) =>
          (row.side === 'worker' ? 'worker' : 'parent') + row.taskId;
        const remoteSources = new Map();
        const remoteHeaders = new Map();
        const panelListeners = new Set();
        let nativePanel;
        function installRemoteMentions(ctx, lookup) {
          // Keep directory labels out of the model input. The chip carries one
          // canonical address or task id even if the user renames a device later.
          const source = 'auriga-remote';
          const device = /^aur1:(?:[1-9a-f][0-9a-f]{0,15}\.){1,2}0$/;
          const task = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
          function render(ref) {
            if (typeof ref !== 'string') return '';
            if (device.test(ref)) return '[Auriga 设备 ' + ref + ']';
            if (task.test(ref)) return '[Auriga 任务 taskId=' + ref + ']';
            return '';
          }
          function display(value, limit = 64) {
            if (typeof value !== 'string') return '';
            return Array.from(
              value
                .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
                .replace(/\s+/gu, ' ')
                .trim(),
            )
              .slice(0, limit)
              .join('');
          }
          return ctx.inject?.(['inputTriggers'], (scope) =>
            scope.effect(() => {
              if (!scope.inputTriggers?.registerSource) return;
              const lifetime = new AbortController();
              const off = scope.inputTriggers.registerSource({
                name: source,
                trigger: '@',
                order: 20,
                showGroupTitle: false,
                async candidates(
                  { sessionId },
                  { query, signal, quoted, drilled },
                ) {
                  if (
                    !sessionId ||
                    quoted ||
                    drilled ||
                    typeof query !== 'string' ||
                    query.length > 160 ||
                    /[\\/"\p{Cc}\p{Cf}]/u.test(query) ||
                    signal.aborted ||
                    lifetime.signal.aborted
                  )
                    return [];
                  const request = globalThis.AbortSignal.any([
                    signal,
                    lifetime.signal,
                  ]);
                  try {
                    const { items = [], tasks = [] } = await lookup(
                      sessionId,
                      query,
                      request,
                    );
                    if (request.aborted) return [];
                    const needle = query.trim().toLowerCase();
                    const seen = new Set();
                    const candidates = [];
                    function add(value, name, description, section) {
                      if (seen.has(value)) return;
                      seen.add(value);
                      candidates.push({
                        value,
                        name,
                        description,
                        section,
                        icon: 'session',
                      });
                    }
                    for (const row of tasks) {
                      if (
                        row?.side !== 'parent' ||
                        typeof row.taskId !== 'string' ||
                        !task.test(row.taskId)
                      )
                        continue;
                      const name = display(row.title, 72) || '远程任务';
                      const id = row.taskId.slice(0, 8);
                      const person = display(row.contact?.ownerDisplayName);
                      if (
                        ![name, row.taskId, person, display(row.target)].some(
                          (s) => s.toLowerCase().includes(needle),
                        )
                      )
                        continue;
                      add(
                        row.taskId,
                        name,
                        [person, '@' + id].filter(Boolean).join(' · '),
                        '已有远程任务',
                      );
                      if (candidates.length >= 8) break;
                    }
                    for (const item of items) {
                      const address = item?.systemAddress;
                      if (typeof address !== 'string' || !device.test(address))
                        continue;
                      const person = display(item.ownerDisplayName);
                      const label =
                        display(item.displayName) || display(item.clientLabel);
                      const name =
                        [...new Set([person, label].filter(Boolean))].join(
                          ' · ',
                        ) || address;
                      const presence =
                        item.onlineState === 'online'
                          ? '在线'
                          : item.onlineState === 'offline'
                            ? '离线'
                            : '';
                      add(
                        address,
                        name,
                        [presence, address].filter(Boolean).join(' · '),
                        '远程设备',
                      );
                      if (candidates.length >= 20) break;
                    }
                    return candidates;
                  } catch {
                    // Directory unavailability must not suppress file/session matches.
                    return [];
                  }
                },
                onPick({ candidate, action }) {
                  const ref = candidate.value;
                  const clipboardText = render(ref);
                  if (
                    action === 'drill' ||
                    !clipboardText ||
                    lifetime.signal.aborted
                  )
                    return;
                  return {
                    insert: {
                      source,
                      ref,
                      label: display(candidate.name) || ref,
                      appearance: 'session',
                      clipboardText,
                    },
                  };
                },
                codec: {
                  clipboardText: render,
                  async serialize(ref, signal) {
                    signal.throwIfAborted();
                    lifetime.signal.throwIfAborted();
                    const value = render(ref);
                    if (!value) throw new Error('无效的远程引用，请重新选择。');
                    return value;
                  },
                },
              });
              return () => {
                lifetime.abort();
                off();
              };
            }, 'auriga-shell: remote mentions'),
          );
        }

        const liveViews = new Map();
        function publishRemote(sessionId) {
          for (const refresh of liveViews.get(sessionId) ?? []) refresh();
        }
        function useRemoteView(sessionId) {
          const [, refresh] = React.useReducer((n) => n + 1, 0);
          React.useEffect(() => {
            if (!sessionId) return;
            let views = liveViews.get(sessionId);
            if (!views) liveViews.set(sessionId, (views = new Set()));
            views.add(refresh);
            refresh();
            return () => {
              views.delete(refresh);
              if (!views.size) liveViews.delete(sessionId);
            };
          }, [sessionId]);
          return activeView(sessionId);
        }
        function activeView(sessionId) {
          const entry = remoteHeaders.get(sessionId);
          if (!entry || disposed) return;
          try {
            remoteState(entry.owner, entry.generation);
          } catch {
            return;
          }
          return entry;
        }
        async function lookupRemote(sessionId, query, signal) {
          const scope = messagingScope(
            statusChannels[shellStatusPath].get().value,
          );
          if (!scope) throw failure();
          const { owner, generation } = scope;
          const result = await remoteRead(
            { sessionId, action: 'directory', query },
            signal,
            owner,
            generation,
          ).catch(() => ({ items: [] }));
          signal.throwIfAborted();
          if (disposed) throw failure();
          remoteState(owner, generation);
          return {
            items: result.items,
            tasks: activeView(sessionId)?.tasks ?? [],
          };
        }
        effect(
          () => installRemoteMentions(ctx, lookupRemote),
          'auriga-shell: remote mentions',
        );

        // A single long poll per visible session watches the commit cursor.
        // Subscription begins with a fresh read to close the startup race.
        function watchRemote(sessionId, owner, generation, refresh) {
          let after,
            timer,
            current,
            closed = false;
          let backoff = 2000;
          const pause = () => {
            current?.abort();
            current = undefined;
            clearTimer(timer);
          };
          const poll = async () => {
            if (closed || disposed || document.hidden || current) return;
            const request = (current = new AbortController());
            controllers.add(request);
            const deadline = later(() => request.abort(), 26000);
            let delay = 200;
            try {
              const result = await remoteRead(
                { action: 'watch', sessionId, ...(after ? { after } : {}) },
                request.signal,
                owner,
                generation,
              );
              if (current !== request || request.signal.aborted) return;
              remoteState(owner, generation);
              if (!remoteId(result?.revision)) throw failure();
              if (result.revision !== after) refresh();
              after = result.revision;
              backoff = 2000;
            } catch {
              if (current === request) {
                refresh();
                delay = backoff;
                backoff = Math.min(30000, backoff * 2);
              }
            } finally {
              clearTimer(deadline);
              controllers.delete(request);
              if (current === request) {
                current = undefined;
                if (!closed && !disposed && !document.hidden)
                  timer = later(poll, delay);
              }
            }
          };
          const visibility = () => {
            pause();
            if (!document.hidden) {
              after = undefined;
              void poll();
            }
          };
          document.addEventListener('visibilitychange', visibility);
          // Allow the initial summary to settle before holding an HTTP request.
          timer = later(poll, 400);
          return () => {
            closed = true;
            pause();
            document.removeEventListener('visibilitychange', visibility);
          };
        }
        function remoteName(row) {
          const c = row?.contact;
          return [
            ...new Set(
              [c?.ownerDisplayName, c?.clientLabel || c?.displayName]
                .filter((v) => typeof v === 'string' && v.trim())
                .map((v) =>
                  v
                    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
                    .trim()
                    .slice(0, 48),
                ),
            ),
          ].join(' · ');
        }
        function remoteTitle(row) {
          return (
            (typeof row?.title === 'string' &&
              Array.from(row.title.trim().replace(/[\p{Cc}\p{Cf}]/gu, ' '))
                .slice(0, 72)
                .join('')) ||
            remoteName(row) ||
            t('remoteTask')
          );
        }
        function showTask(sessionId, taskId, side = 'parent') {
          const entry = activeView(sessionId);
          const task = entry?.tasks.find(
            (row) => row.taskId === taskId && row.side === side,
          );
          if (!nativePanel || !task) return;
          const params = {
            sessionId,
            taskId,
            side,
            owner: entry.owner,
            generation: entry.generation,
          };
          nativePanel.openContent(remoteKind, params, {
            key: JSON.stringify(params),
          });
        }
        function TaskTabTitle({ useTabInfo }) {
          const params = useTabInfo().tab.navigation.params;
          const header = useRemoteView(params?.sessionId);
          const row =
            header?.owner === params?.owner &&
            header?.generation === params?.generation &&
            header?.tasks.find(
              (r) => r.taskId === params.taskId && r.side === params.side,
            );
          return h(
            'span',
            { dir: 'auto', className: 'auriga-task-tab' },
            remoteTitle(row),
          );
        }
        // Every action below resolves an authorised current summary. Tool text
        // can describe history, but cannot supply a live destination or action.
        function TaskLinks({ sessionId, ids }) {
          const entry = useRemoteView(sessionId);
          if (!entry || !nativePanel) return null;
          const rows = entry.tasks.filter(
            (r) => r.side === 'parent' && ids.includes(r.taskId),
          );
          if (!rows.length) return null;
          return h(
            'div',
            { className: 'auriga-task-links' },
            rows.map((row) =>
              h(
                'button',
                {
                  key: row.taskId,
                  type: 'button',
                  dir: 'auto',
                  onClick: () => showTask(sessionId, row.taskId),
                },
                h(Dot, { tone: remoteTone(row) }),
                h('span', null, remoteTitle(row)),
                remoteName(row) && h('small', null, remoteName(row)),
                h(
                  'small',
                  { 'data-attention': hasQuestion(row) },
                  remoteStatus(row),
                ),
                h('span', { 'aria-hidden': true }, '›'),
              ),
            ),
          );
        }
        function QuestionDock({ sessionId }) {
          const entry = useRemoteView(sessionId);
          const [selected, select] = React.useState();
          const pending =
            entry?.tasks.filter((r) => r.side === 'parent' && hasQuestion(r)) ??
            [];
          const identity = (item) =>
            JSON.stringify([
              sessionId,
              entry.owner,
              entry.generation,
              item.taskId,
              item.questionId,
            ]);
          const chosen = pending.find((r) => identity(r) === selected);
          React.useEffect(() => {
            if (selected && !chosen) select(undefined);
          }, [selected, !!chosen]);
          const row = chosen ?? pending[0];
          if (!row || !nativePanel) return null;
          return h(
            React.Fragment,
            null,
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-remote-trigger',
                onClick: () => select(identity(row)),
              },
              h(Dot, { tone: 'warning' }),
              t('remoteQuestion') + ' · ' + pending.length,
            ),
            chosen &&
              h(
                HostModal,
                {
                  title: t('remoteQuestion'),
                  open: true,
                  onClose: () => select(undefined),
                  closeLabel: t('dismiss'),
                },
                pending.length > 1 &&
                  h(
                    'div',
                    { className: 'auriga-remote-line' },
                    pending.map((item) =>
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'auriga-remote-summary',
                          key: item.taskId,
                          onClick: () => select(identity(item)),
                        },
                        remoteTitle(item),
                      ),
                    ),
                  ),
                h(RemoteList, {
                  key: JSON.stringify([
                    sessionId,
                    entry.owner,
                    entry.generation,
                    row.taskId,
                    row.questionId,
                  ]),
                  sessionId,
                  owner: entry.owner,
                  generation: entry.generation,
                  detail: remoteKey(row),
                  taskId: row.taskId,
                  side: row.side,
                  questionOnly: true,
                }),
              ),
          );
        }

        function panelChanged() {
          for (const notify of panelListeners) notify(nativePanel);
        }
        function RemoteTab({ useTabInfo }) {
          const params = useTabInfo().tab.navigation.params;
          const [shell] = useLocalStatus(shellStatusPath, 15000, true);
          if (!params || !remoteId(params.taskId) || !params.sessionId)
            return null;
          const scope = messagingScope(shell);
          if (
            !scope ||
            scope.owner !== params.owner ||
            scope.generation !== params.generation
          )
            return h('p', null, t('remoteError'));
          return h(RemoteList, {
            ...params,
            key: JSON.stringify(params),
            detail: remoteKey(params),
          });
        }
        function activityRows(groups, sessionId, owner, generation, panel) {
          return groups.map((rounds) => {
            const row =
              rounds.find(hasQuestion) ??
              rounds.find(remoteActive) ??
              rounds.at(-1);
            const { taskId, side } = row;
            const label = remoteTitle(rounds[0]);
            const name = remoteName(row);
            const text = [
              label,
              name ||
                (side === 'worker' ? t('remoteIncoming') : t('remoteTask')),
            ].join(' · ');
            return {
              id: remoteKind + ':' + remoteKey(row),
              text,
              status:
                hasQuestion(row) || row.status === 'unknown'
                  ? 'attention'
                  : remoteActive(row)
                    ? 'running'
                    : row.status === 'completed'
                      ? 'done'
                      : row.status === 'cancelled'
                        ? 'canceled'
                        : 'failed',
              time: remoteActive(row) ? row.created : row.updated,
              details: {
                title: text,
                statusText: remoteStatus(row),
                description: [
                  row.target,
                  t('remoteRound') + ' ' + (row.roundCount || rounds.length),
                ],
              },
              action: {
                kind: 'goto',
                onClick() {
                  if (panel !== nativePanel || disposed) return;
                  showTask(sessionId, taskId, side);
                },
              },
            };
          });
        }
        function installRemotePanel(scope) {
          const hub = scope.sessionPanelActivities;
          const source = hub?.items;
          const read = source?.getSnapshot;
          if (
            typeof read !== 'function' ||
            !scope.sidebarRight?.openContent ||
            !hub.registeredActivities?.getSnapshot
          )
            return;
          // The public register API rejects a second "subagents" provider.
          // Adapt only the pinned hub's observable snapshot, never its maps,
          // history, or the native provider. Restore on hot unload.
          let previous, merged;
          function snapshot() {
            const raw = read.call(source);
            if (raw === previous) return merged;
            const view = new Map(raw);
            for (const [session, entries] of raw) {
              const native = entries.get('subagents');
              const remote = entries.get(remoteKind);
              if (!native || !remote) continue;
              // Native lists include descendants. Only replace direct external
              // activations for which the current account has a parent task.
              const direct =
                scope.sessions?.list.getSnapshot().projectionsBySession[session]
                  ?.values?.subagentCatalog;
              const ids = new Set(
                direct
                  ?.filter((entry) => entry.mode === 'external')
                  .map((entry) => entry.id),
              );
              const linked = new Set(remote.map((row) => row.id));
              const prefix = 'Auriga 远程任务 ';
              const local = native.filter((item) => {
                if (
                  !ids.has(item.id) ||
                  item.action ||
                  typeof item.text !== 'string' ||
                  !item.text.startsWith(prefix)
                )
                  return true;
                return !linked.has(
                  remoteKind + ':parent' + item.text.slice(prefix.length),
                );
              });
              const next = new Map(entries);
              next.set('subagents', [...local, ...remote]);
              next.set(remoteKind, []);
              view.set(session, next);
            }
            previous = raw;
            merged = view;
            return view;
          }
          const releases = [];
          const release = () => {
            if (nativePanel === scope.sidebarRight) {
              nativePanel = undefined;
              panelChanged();
            }
            if (source.getSnapshot === snapshot) source.getSnapshot = read;
            for (const off of releases.reverse()) off?.();
          };
          try {
            source.getSnapshot = snapshot;
            if (source.getSnapshot !== snapshot) return release();
            releases.push(
              scope.sidebarRightTabs.register({
                id: remoteTab,
                kind: remoteKind,
                title: () => t('remoteTask'),
              }),
            );
            releases.push(
              scope.slots.inject('sidebar.right.pane.tab', () =>
                scope.slots.register(
                  {
                    name: 'sidebar.right.pane.tab',
                    key: remoteTab,
                    locale: NS,
                  },
                  RemoteTab,
                ),
              ),
            );
            releases.push(
              scope.slots.inject('sidebar.right.pane.tab.title', () =>
                scope.slots.register(
                  {
                    name: 'sidebar.right.pane.tab.title',
                    key: remoteTab,
                    locale: NS,
                  },
                  TaskTabTitle,
                ),
              ),
            );
            releases.push(
              hub.register({
                id: remoteKind,
                order: 201,
                title: () => t('remoteAgents'),
                observe(sessionId) {
                  const state = {
                    rows: remoteHeaders.get(sessionId)?.rows ?? [],
                  };
                  return {
                    getSnapshot: () => state.rows,
                    subscribe(notify) {
                      state.notify = notify;
                      remoteSources.set(sessionId, state);
                      return () => remoteSources.delete(sessionId);
                    },
                  };
                },
              }),
            );
            nativePanel = scope.sidebarRight;
            panelChanged();
            return release;
          } catch {
            release();
          }
        }
        effect(
          () =>
            ctx.inject?.(
              [
                'sessionPanelActivities',
                'sidebarRightTabs',
                'sidebarRight',
                'sessions',
              ],
              (scope) =>
                scope.effect(
                  () => installRemotePanel(scope),
                  'auriga-shell: remote activity',
                ),
            ),
          'auriga-shell: session panel',
        );
        function RemoteList({
          detail,
          taskId,
          side,
          questionOnly = false,
          sessionId,
          owner,
          generation,
          revision,
          running,
        }) {
          const [groups, setGroups] = React.useState([]);
          const [locals, setLocals] = React.useState([]);
          const [open, setOpen] = React.useState(!!detail);
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const [notice, setNotice] = React.useState('');
          const [drafts, setDrafts] = React.useState(new Map());
          const [refresh, bump] = React.useReducer((n) => n + 1, 0);
          const pending = React.useRef();
          const [panel, setPanel] = React.useState(nativePanel);
          const entry = useRemoteView(detail ? sessionId : undefined);
          const summary = entry?.tasks.find((r) => remoteKey(r) === detail);
          const readInput = detail
            ? { action: 'detail', taskId, side }
            : panel
              ? { action: 'summary' }
              : { action: 'list' };
          const [preview, setPreview] = React.useState();
          const historyRef = React.useRef();
          const stick = React.useRef(true);
          React.useEffect(() => {
            const body = historyRef.current;
            if (body && stick.current) body.scrollTop = body.scrollHeight;
          }, [groups]);
          const list = async (input = readInput, file, showPreview = false) => {
            if (pending.current?.write || disposed) return;
            pending.current?.abort();
            const request = new AbortController();
            request.write = !['summary', 'detail', 'list'].includes(
              input.action,
            );
            pending.current = request;
            controllers.add(request);
            const timer = later(() => request.abort(), 6000);
            if (request.write) {
              setBusy(true);
              setNotice('');
            }
            const check = () => {
              if (
                disposed ||
                request.signal.aborted ||
                pending.current !== request
              )
                throw failure();
              remoteState(owner, generation);
            };
            try {
              const result = await remoteRead(
                { sessionId, ...input },
                request.signal,
                owner,
                generation,
              );
              check();
              if (file) {
                await saveFile(
                  file,
                  result,
                  check,
                  showPreview
                    ? (text) =>
                        setPreview({ id: file.id, round: input.roundId, text })
                    : undefined,
                );
              } else {
                const remote = groupRemote(result.tasks).filter(
                  (rounds) => !detail || remoteKey(rounds[0]) === detail,
                );
                const local =
                  detail || panel ? [] : localList(result.localAgents);
                setGroups(remote);
                setLocals(local);
                // Keep drafts only while that exact agent, round and
                // question are still addressable in the fresh snapshot.
                setDrafts((previous) => {
                  if (!previous.size) return previous;
                  const keys = new Set(
                    [
                      ...remote.flat().map(messageTarget),
                      ...remote.map((rounds) => ({
                        action: 'continue',
                        ...remoteTarget(rounds.at(-1)),
                      })),
                      ...local.map(localTarget),
                    ]
                      .filter(Boolean)
                      .map((value) => JSON.stringify(value)),
                  );
                  if (input.text) {
                    const { text: _text, ...target } = input;
                    keys.delete(JSON.stringify(target));
                  }
                  return new Map(
                    [...previous].filter(([key]) => keys.has(key)),
                  );
                });
                if (input.text)
                  setNotice(
                    input.action === 'answer'
                      ? 'remoteAnswered'
                      : input.action === 'continue'
                        ? 'remoteRecorded'
                        : 'remoteSteered',
                  );
              }
              if (detail && request.write)
                remoteHeaders.get(sessionId)?.refresh();
              setError('');
            } catch {
              if (!disposed && pending.current === request) {
                setGroups([]);
                setLocals([]);
                setPreview(undefined);
                setDrafts(new Map());
                setNotice('');
                setError(
                  file
                    ? 'remoteDownloadError'
                    : input.text
                      ? 'remoteSendError'
                      : request.write
                        ? 'remoteStopError'
                        : 'remoteError',
                );
              }
            } finally {
              clearTimer(timer);
              controllers.delete(request);
              if (pending.current === request) {
                pending.current = undefined;
                if (!disposed) setBusy(false);
              }
            }
          };
          React.useEffect(
            () => () => {
              const request = pending.current;
              pending.current = undefined;
              request?.abort();
            },
            [],
          );
          React.useEffect(() => {
            void list();
          }, [
            revision,
            running,
            open,
            refresh,
            panel,
            summary?.updated,
            summary?.roundId,
            summary?.status,
            summary?.questionId,
          ]);
          React.useEffect(() => {
            if (!panel || detail || !groups.length) return;
            return watchRemote(sessionId, owner, generation, bump);
          }, [panel, detail, sessionId, owner, generation, !!groups.length]);
          const active =
            groups.some((rounds) => rounds.some(remoteActive)) ||
            locals.some((row) => row.status === 'running');
          const attention = groups.some((rounds) => rounds.some(hasQuestion));
          React.useEffect(() => {
            const watching = panel && !error && (!detail || !!summary);
            if (
              busy ||
              (!watching &&
                !active &&
                !open &&
                !error &&
                (!panel || !groups.length))
            )
              return;
            const wake = () => {
              if (!document.hidden && !pending.current) bump();
            };
            // Expiry and missed events still converge when a pane is restored.
            const timer = later(
              wake,
              !panel
                ? open
                  ? active
                    ? 2000
                    : 5000
                  : 15000
                : watching
                  ? 60000
                  : open
                    ? active
                      ? 3000
                      : 15000
                    : active
                      ? 5000
                      : 15000,
            );
            document.addEventListener('visibilitychange', wake);
            return () => {
              clearTimer(timer);
              document.removeEventListener('visibilitychange', wake);
            };
          }, [open, busy, groups, active, error, panel, !!summary]);
          React.useEffect(() => {
            if (detail) return;
            panelListeners.add(setPanel);
            setPanel(nativePanel);
            return () => panelListeners.delete(setPanel);
          }, [detail]);
          React.useEffect(() => {
            if (detail || !panel) return;
            const header = {
              rows: activityRows(groups, sessionId, owner, generation, panel),
              tasks: groups.map((rounds) => rounds.at(-1)),
              owner,
              generation,
              refresh: bump,
            };
            remoteHeaders.set(sessionId, header);
            publishRemote(sessionId);
            const source = remoteSources.get(sessionId);
            if (source) {
              source.rows = header.rows;
              source.notify();
            }
          }, [detail, panel, groups, sessionId, owner, generation]);
          React.useEffect(() => {
            if (detail || !panel) return;
            return () => {
              remoteHeaders.delete(sessionId);
              publishRemote(sessionId);
              const source = remoteSources.get(sessionId);
              if (source) {
                source.rows = [];
                source.notify();
              }
            };
          }, [detail, panel, sessionId]);
          if (panel && !detail) return null;
          const total = groups.length + locals.length;
          if (!open && !total && !revision) return null;
          const close = () => {
            setOpen(false);
            setNotice('');
          };
          const compose = (target) => {
            if (!target) return null;
            const answer = target.action === 'answer';
            const key = JSON.stringify(target);
            const value = drafts.get(key) ?? '';
            const text = value.trim();
            const tooLong =
              text.length > 1000 ||
              new TextEncoder().encode(text).length > 2048;
            const hint = t(
              answer
                ? 'remoteReplyHint'
                : target.action === 'localSteer'
                  ? 'agentLocalHint'
                  : target.action === 'continue'
                    ? 'remoteContinueHint'
                    : 'remoteSteerHint',
            );
            return h(
              'div',
              { className: 'auriga-remote-compose', key },
              h('textarea', {
                rows: 2,
                dir: 'auto',
                value,
                placeholder: hint,
                'aria-label': hint,
                'aria-invalid': tooLong,
                disabled: busy,
                onKeyDown: (event) => {
                  if (
                    event.key !== 'Enter' ||
                    event.shiftKey ||
                    event.nativeEvent?.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  event.preventDefault();
                  if (!busy && text && !tooLong) {
                    stick.current = true;
                    void list({ ...target, text });
                  }
                },
                onChange: (event) => {
                  const next = event.target.value;
                  setNotice('');
                  setDrafts((previous) => new Map(previous).set(key, next));
                },
              }),
              h(
                'div',
                { className: 'auriga-remote-line' },
                tooLong && h('small', { role: 'alert' }, t('remoteTextLimit')),
                h(
                  Action,
                  {
                    disabled: busy || !text || tooLong,
                    primary: true,
                    onClick: () => {
                      stick.current = true;
                      return list({ ...target, text });
                    },
                  },
                  t(
                    answer
                      ? 'remoteAnswer'
                      : target.action === 'continue'
                        ? 'remoteContinue'
                        : 'remoteSteer',
                  ),
                ),
              ),
            );
          };
          const stop = (target) =>
            h(
              Action,
              { disabled: busy, onClick: () => list(target) },
              t('remoteStop'),
            );
          const files = (row) =>
            row.side !== 'worker' &&
            Array.isArray(row.artifacts) &&
            row.artifacts.filter(isFile).map((file) =>
              h(
                'div',
                {
                  key: file.id,
                  className: 'auriga-remote-line auriga-remote-file',
                },
                h('strong', { dir: 'auto' }, file.name),
                detail &&
                  file.size <= 65536 &&
                  /\.(?:txt|md|log|json|csv|yml|yaml|xml|ini|toml|js|ts|py|go|java|css)$/i.test(
                    file.name,
                  ) &&
                  h(
                    Action,
                    {
                      disabled: busy,
                      onClick: () =>
                        preview?.id === file.id && preview.round === row.roundId
                          ? setPreview(undefined)
                          : list(
                              {
                                action: 'download',
                                ...remoteTarget(row),
                                artifactId: file.id,
                              },
                              file,
                              true,
                            ),
                    },
                    t('remotePreview'),
                  ),
                h(
                  'small',
                  null,
                  file.size < 1024
                    ? file.size + ' B'
                    : (file.size / 1024).toFixed(1) + ' KiB',
                ),
                h(
                  Action,
                  {
                    disabled: busy,
                    'aria-label': t('remoteDownload') + ' ' + file.name,
                    onClick: () =>
                      list(
                        {
                          action: 'download',
                          ...remoteTarget(row),
                          artifactId: file.id,
                        },
                        file,
                      ),
                  },
                  IconDownloadOutlineMedium &&
                    h(IconDownloadOutlineMedium, {
                      size: 14,
                      'aria-hidden': true,
                    }),
                  t('remoteDownload'),
                ),
                preview?.id === file.id &&
                  preview.round === row.roundId &&
                  h(
                    'pre',
                    { dir: 'auto', className: 'auriga-file-preview' },
                    preview.text,
                  ),
              ),
            );
          const localRow = (row) => {
            const live = row.status === 'running';
            return h(
              'details',
              { key: row.id },
              h(
                'summary',
                null,
                h(
                  'span',
                  { className: 'auriga-remote-line' },
                  h(Dot, {
                    tone: live
                      ? 'ongoing'
                      : row.status === 'inactive'
                        ? 'idle'
                        : 'warning',
                  }),
                  h('strong', { dir: 'auto' }, row.name),
                  t(
                    live
                      ? 'remoteRunning'
                      : row.status === 'inactive'
                        ? 'agentIdle'
                        : 'agentUnavailable',
                  ),
                ),
              ),
              h(
                'section',
                null,
                typeof row.description === 'string' &&
                  row.description &&
                  h(
                    'div',
                    { className: 'auriga-remote-text', dir: 'auto' },
                    row.description,
                  ),
                h(
                  'div',
                  { className: 'auriga-remote-line' },
                  h('strong', null, h('small', null, row.id)),
                  row.canCancel === true &&
                    stop({ action: 'localCancel', agentId: row.id }),
                ),
                compose(localTarget(row)),
              ),
            );
          };
          const round = (row, index) => {
            const progress = progressOf(row);
            return h(
              'section',
              { key: row.roundId },
              h(
                'div',
                { className: 'auriga-remote-line' },
                h(
                  'strong',
                  null,
                  t('remoteRound'),
                  ' ',
                  String(index + 1),
                  ' · ',
                  remoteStatus(row),
                ),
                h('small', null, t('remoteElapsed'), ' ', remoteTime(row)),
                remoteActive(row) &&
                  row.status !== 'stopping' &&
                  stop({ action: 'cancel', ...remoteTarget(row) }),
              ),
              typeof row.title === 'string' &&
                row.title &&
                h(
                  'div',
                  {
                    dir: 'auto',
                    className: 'auriga-remote-text auriga-task-out',
                  },
                  typeof row.requestText === 'string'
                    ? row.requestText
                    : row.title,
                ),
              Array.isArray(row.replies) &&
                row.replies.map(
                  (entry, i) =>
                    typeof entry?.text === 'string' &&
                    h(
                      'div',
                      { className: 'auriga-remote-text', key: i, dir: 'auto' },
                      typeof entry.question === 'string' &&
                        h(
                          'div',
                          { className: 'auriga-remote-question' },
                          entry.question,
                        ),
                      h(
                        'small',
                        null,
                        t(entry.question ? 'remoteAnswer' : 'remoteSteer'),
                        ' · ',
                      ),
                      entry.text,
                    ),
                ),
              row.status === 'unknown' &&
                h('small', null, t('remoteUnknownHint')),
              remoteReason(row),
              progress.length > 0 &&
                h(
                  'details',
                  { open: row.status === 'running' ? true : undefined },
                  h(
                    'summary',
                    null,
                    t('remoteProgress'),
                    ' · ',
                    String(progress.length),
                  ),
                  h(
                    'ol',
                    { className: 'auriga-remote-progress' },
                    progress.map((line, i) =>
                      h('li', { key: i, dir: 'auto' }, line),
                    ),
                  ),
                ),
              hasQuestion(row) &&
                h(
                  'div',
                  { className: 'auriga-remote-question' },
                  h('small', null, t('remoteQuestion')),
                  h(
                    'div',
                    { dir: 'auto', className: 'auriga-remote-text' },
                    row.question,
                  ),
                ),
              !detail && compose(messageTarget(row)),
              detail &&
                row.side === 'parent' &&
                row.status === 'completed' &&
                typeof row.text === 'string'
                ? h(
                    'div',
                    { className: 'auriga-task-in', dir: 'auto' },
                    replyContent(row.text),
                    useCopy && row.text && h(CopyReply, { text: row.text }),
                  )
                : remoteResult(row),
              files(row),
            );
          };
          const remoteRow = (rounds) => {
            const latest = rounds.at(-1);
            const current =
              rounds.find(hasQuestion) ?? rounds.find(remoteActive) ?? latest;
            const title =
              typeof rounds[0].title === 'string' && rounds[0].title.trim();
            const preview = hasQuestion(current)
              ? current.question
              : current.status === 'running' && progressOf(current).at(-1);
            return h(
              'details',
              {
                key: latest.taskId + latest.side,
                open: detail ? true : undefined,
              },
              h(
                'summary',
                null,
                h(
                  'span',
                  { className: 'auriga-remote-line' },
                  h(Dot, { tone: remoteTone(current) }),
                  h(
                    'strong',
                    { dir: 'auto' },
                    title
                      ? Array.from(title).slice(0, 72).join('') +
                          (Array.from(title).length > 72 ? '…' : '')
                      : latest.target,
                  ),
                  h(
                    'span',
                    { 'data-attention': hasQuestion(current) },
                    remoteStatus(current),
                  ),
                ),
                h(
                  'small',
                  null,
                  current.side === 'worker' && t('remoteIncoming') + ' · ',
                  title && latest.target + ' · ',
                  '@' + latest.taskId.slice(0, 8),
                  ' · ',
                  t('remoteRound'),
                  ' ',
                  String(rounds.length),
                ),
                preview &&
                  h(
                    'span',
                    { className: 'auriga-remote-preview', dir: 'auto' },
                    preview,
                  ),
              ),
              rounds.map(round),
              latest.status === 'completed' &&
                latest.side === 'parent' &&
                compose({ action: 'continue', ...remoteTarget(latest) }),
            );
          };
          if (detail) {
            const rounds = groups[0] ?? [];
            const latest = rounds.at(-1);
            const current = rounds.find(hasQuestion) ?? latest;
            const target =
              current &&
              (messageTarget(current) ??
                (current.side === 'parent' && current.status === 'completed'
                  ? { action: 'continue', ...remoteTarget(current) }
                  : undefined));
            const name = remoteName(summary);
            return h(
              'div',
              {
                className: questionOnly
                  ? 'auriga-remote-list'
                  : 'auriga-remote-list auriga-remote-detail',
              },
              latest &&
                h(
                  'div',
                  { className: 'auriga-task-head' },
                  h('strong', { dir: 'auto' }, remoteTitle(rounds[0])),
                  h(
                    'div',
                    { className: 'auriga-remote-line' },
                    h(Dot, { tone: remoteTone(current) }),
                    h(
                      'small',
                      null,
                      [
                        name,
                        remoteStatus(current),
                        t('remoteRound') + ' ' + rounds.length,
                      ]
                        .filter(Boolean)
                        .join(' · '),
                    ),
                    !questionOnly && remoteInfo(summary, rounds),
                  ),
                ),
              questionOnly
                ? current &&
                    hasQuestion(current) &&
                    h(
                      'div',
                      { className: 'auriga-remote-question', dir: 'auto' },
                      current.question,
                    )
                : h(
                    'div',
                    {
                      className: 'auriga-task-history',
                      ref: historyRef,
                      onScroll: (e) => {
                        const body = e.currentTarget;
                        stick.current =
                          body.scrollHeight -
                            body.scrollTop -
                            body.clientHeight <
                          42;
                      },
                    },
                    rounds.map(round),
                  ),
              error && h('p', { role: 'alert' }, t(error)),
              notice && h('p', { role: 'status' }, t(notice)),
              !total && !error && h('p', null, t('remoteEmpty')),
              (!questionOnly || target?.action === 'answer') && compose(target),
            );
          }
          return h(
            React.Fragment,
            null,
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-remote-trigger',
                'aria-haspopup': 'dialog',
                'aria-expanded': open,
                onClick: () => setOpen(true),
              },
              active && h(Dot, { tone: attention ? 'warning' : 'ongoing' }),
              t(locals.length ? 'agentsTitle' : 'remoteAgents') +
                (total ? ' ' + total : '') +
                (attention ? ' · ' + t('remoteQuestion') : ''),
            ),
            open &&
              h(
                HostModal,
                {
                  open: true,
                  onClose: close,
                  title: t('agentsTitle'),
                  closeLabel: t('dismiss'),
                },
                h(
                  'div',
                  { className: 'auriga-remote-list' },
                  h(
                    'div',
                    { className: 'auriga-remote-line' },
                    h('strong', null, t('remoteTotal'), ' ', String(total)),
                    h(
                      Action,
                      {
                        disabled: busy,
                        onClick: () => {
                          setNotice('');
                          bump();
                        },
                      },
                      t('refresh'),
                    ),
                  ),
                  error && h('p', { role: 'alert' }, t(error)),
                  notice && h('p', { role: 'status' }, t(notice)),
                  !error && !total && h('p', null, t('remoteEmpty')),
                  locals.length > 0 && h('h4', null, t('localAgents')),
                  locals.map(localRow),
                  groups.length > 0 && h('h4', null, t('remoteAgents')),
                  groups.map(remoteRow),
                ),
              ),
          );
        }
        function RemoteHeader({ sessionId, useSessions, useSessionStatus }) {
          const [shell] = useLocalStatus(shellStatusPath, 15000, true);
          const revision = useSessions(
            (state) =>
              state.projectionsBySession[sessionId]?.values?.subagentCatalog
                ?.length ?? 0,
          );
          const running = useSessionStatus(
            (status) => !!status.get(sessionId)?.running,
          );
          const scope = messagingScope(shell);
          if (!sessionId || !scope) return null;
          const { owner, generation } = scope;
          return h(RemoteList, {
            key: JSON.stringify([owner, generation, sessionId]),
            sessionId,
            owner,
            generation,
            revision,
            running,
          });
        }
        // Tool history is a snapshot only. Stopping a task always uses the
        // authenticated live session view, never IDs from model output.
        function remoteCallStatus(action, data) {
          if (action === 'ask') {
            if (data?.status === 'answered') return t('remoteAskAnswered');
            if (data?.status === 'unanswered') return t('remoteAskUnanswered');
          }
          if (data && !Object.hasOwn(data, 'status')) {
            if (action === 'attach' && isFile(data)) return t('remoteRecorded');
            if (
              action === 'download' &&
              typeof data.name === 'string' &&
              data.name &&
              typeof data.data === 'string' &&
              data.data.length > 0 &&
              data.data.length % 4 === 0 &&
              /^[A-Za-z0-9+/]+={0,2}$/.test(data.data)
            )
              return t('remoteDownloaded');
          }
          return remoteStatus(data ?? {});
        }
        function RemoteCall({ phase, block, inspect, sessionId }) {
          const action = block.args?.action;
          const title = t(callTitles.get(action) ?? 'remoteRequest');
          let data;
          if (phase === 'result' && !block.isError) {
            try {
              data = JSON.parse(
                block.content.find((b) => b.type === 'text')?.text,
              );
            } catch {
              /* keep the native inspector */
            }
          }
          const rows = (
            Array.isArray(data?.tasks) ? data.tasks : [data]
          ).filter(
            (row) => row && remoteId(row.taskId) && remoteAddress(row.target),
          );
          if (sessionId && rows.length) {
            return h(
              'div',
              { className: 'auriga-remote-call' },
              h(TaskLinks, { sessionId, ids: rows.map((row) => row.taskId) }),
              h(
                'details',
                null,
                h('summary', null, title, ' · ', t('remoteAtCall')),
                rows.map((row) =>
                  h(
                    'div',
                    { key: row.taskId + row.roundId },
                    remoteTitle(row),
                    ' · ',
                    remoteStatus(row),
                    remoteReason(row),
                    remoteResult(row),
                  ),
                ),
                inspect &&
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'auriga-remote-summary',
                      onClick: inspect,
                    },
                    t('remoteInspect'),
                  ),
              ),
            );
          }
          const label =
            phase !== 'result'
              ? t('remoteRunning')
              : rows.length === 1
                ? remoteStatus(rows[0])
                : rows.length || data?.status === 'ok'
                  ? t('remoteTotal') + ' ' + rows.length
                  : block.isError
                    ? t('remoteErrorCall')
                    : remoteCallStatus(action, data);
          return h(
            'details',
            {
              className: 'auriga-remote-call',
            },
            h(
              'summary',
              null,
              title,
              ' · ',
              label,
              rows.length === 1 ? ' · ' + rows[0].target : null,
            ),
            h(
              'div',
              null,
              h('small', null, t('remoteAtCall')),
              rows.map((row) =>
                h(
                  'div',
                  { key: row.taskId + row.roundId },
                  row.target,
                  ' · ',
                  remoteStatus(row),
                  ' · #',
                  row.taskId.slice(0, 8),
                  remoteReason(row),
                  remoteResult(row),
                ),
              ),
              inspect &&
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-remote-summary',
                    onClick: inspect,
                  },
                  t('remoteInspect'),
                ),
            ),
          );
        }
        function registerRemote(options, component) {
          effect(() => {
            try {
              return ctx.slots.inject(options.name, () =>
                ctx.slots.register({ ...options, locale: NS }, component),
              );
            } catch {
              /* Hosts without this optional seat keep native rendering. */
            }
          }, 'auriga-shell: ' + options.name);
        }
        if (HostModal)
          registerRemote(
            {
              name: 'conversation.session.header.actions',
              id: 'auriga-remote-agents',
              order: 11,
            },
            RemoteHeader,
          );
        if (HostModal)
          registerRemote(
            {
              name: 'conversation.composer.dock',
              id: 'auriga-pending-questions',
              order: 20,
            },
            QuestionDock,
          );
        for (const key of ['delegate_task', 'manage_task'])
          registerRemote({ name: 'tool.call.toolview', key }, RemoteCall);
        registerRemote(
          { name: 'tool.call.toolview', key: 'auriga_send_message' },
          RemoteCall,
        );
        // Public sidebar brand slots (single, root scope). A dynamically
        // registered occupant shadows the shipped brand; disposal restores it.
        const brandSvg =
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" role="img" aria-label="Auriga"><style>@media (prefers-color-scheme:dark){g,text{fill:#fff}}</style><g fill="#000000" fill-rule="evenodd"><g fill="#000000" transform="translate(5.952 45.08) scale(1.056)"><path d="M2 66C39 75 64 50 95 34Q72 34 49 42C77 15 115 9 148 19L140 -3C158 2 170 15 174 27L210 61Q218 69 212 78L203 92Q198 99 190 94Q174 84 151 79C129 93 118 118 117 142H48C75 103 112 75 160 52C116 54 83 94 46 91Q20 89 2 66Z"/></g></g></svg>';
        const brandUrl = 'data:image/svg+xml,' + encodeURIComponent(brandSvg);
        const brandPath = {
          transform: 'translate(8.112 47.48) scale(1.036)',
          d: 'M2 69C42 76 60 50 96 34Q70 34 48 45C74 17 110 7 147 19L142 0C157 5 167 16 171 28L209 62C214 66.474 215 71 211 77L203 89C200 93.5 196.5 94.925 192 92C172 79 166 85 151 76C128 88 115 114 114 140H42C65 103 106 73 163 55C115 55 87 96 48 94C26 92.872 11 80 2 69Z',
        };
        const smallBrandPath = {
          transform: 'translate(5.952 45.08) scale(1.056)',
          d: 'M2 66C39 75 64 50 95 34Q72 34 49 42C77 15 115 9 148 19L140 -3C158 2 170 15 174 27L210 61Q218 69 212 78L203 92Q198 99 190 94Q174 84 151 79C129 93 118 118 117 142H48C75 103 112 75 160 52C116 54 83 94 46 91Q20 89 2 66Z',
        };
        const BrandMark = ({ size = 24, className } = {}) =>
          h(
            'svg',
            {
              width: size,
              height: size,
              viewBox: '0 0 240 240',
              'aria-hidden': true,
              className: ['auriga-brand-mark', className]
                .filter(Boolean)
                .join(' '),
            },
            h('path', {
              ...(size <= 24 ? smallBrandPath : brandPath),
              fill: 'var(--auriga-mark-color, #000)',
              fillRule: 'evenodd',
            }),
          );
        const BrandName = () =>
          h('span', { className: 'auriga-brand-name' }, BRAND_NAME);
        effect(() => {
          const title = document.head.querySelector?.('title');
          if (!title || typeof window.MutationObserver !== 'function') return;
          const stockBrand = /(^| — )(?:DeepSeek Harness|DSH Local Build|DSH)$/;
          const icon = document.createElement('link');
          icon.rel = 'icon';
          icon.type = 'image/svg+xml';
          icon.setAttribute('sizes', 'any');
          icon.href = brandUrl;
          let originalTitle;
          let brandedTitle;
          const update = () => {
            const current = document.title;
            if (!stockBrand.test(current)) {
              if (current !== brandedTitle) icon.remove();
              return;
            }
            originalTitle = current;
            brandedTitle = current.replace(stockBrand, '$1' + BRAND_NAME);
            document.title = brandedTitle;
            if (!icon.isConnected) document.head.append(icon);
          };
          // The host keeps ownership of the selected session's title.
          const observer = new window.MutationObserver(update);
          observer.observe(title, {
            childList: true,
            characterData: true,
            subtree: true,
          });
          update();
          return () => {
            observer.disconnect();
            icon.remove();
            if (originalTitle !== undefined && document.title === brandedTitle)
              document.title = originalTitle;
          };
        }, 'auriga-shell: browser tab brand');
        effect(
          () =>
            ctx.slots.inject('sidebar.brand.mark', () =>
              ctx.slots.register(
                { name: 'sidebar.brand.mark', priority: -1 },
                BrandMark,
              ),
            ),
          'auriga-shell: brand mark',
        );
        effect(() => {
          try {
            return ctx.slots.inject('conversation.hero.brand.mark', () =>
              ctx.slots.register(
                { name: 'conversation.hero.brand.mark', priority: -1 },
                BrandMark,
              ),
            );
          } catch {
            /* Older hosts without the hero brand seat keep the shipped mark. */
          }
        }, 'auriga-shell: hero brand mark');
        effect(
          () =>
            ctx.slots.inject('sidebar.brand.name', () =>
              ctx.slots.register(
                { name: 'sidebar.brand.name', priority: -1 },
                BrandName,
              ),
            ),
          'auriga-shell: brand name',
        );
        function CloudLauncher({ wide = true, openSettings } = {}) {
          const [phase] = useBootstrap();
          const [profile] = useLocalStatus(
            cloudProfilePath,
            15000,
            !!phase.boot?.cloudEntry,
          );
          const entry = profile?.entry ?? phase.boot?.cloudEntry;
          const admin = entry === 'admin';
          const label = entry
            ? t(admin ? 'cloudEntryAdmin' : 'cloudEntryPortal')
            : 'Auriga DSH';
          const back = t(admin ? 'cloudBackAdmin' : 'cloudBackPortal');
          const portal = profile?.entry === 'portal' ? profile : undefined;
          const display =
            typeof portal?.displayName === 'string'
              ? portal.displayName.trim()
              : '';
          const employee =
            typeof portal?.employeeId === 'string'
              ? portal.employeeId.trim()
              : '';
          // UAC may already append the employee number to the display name.
          const prefix =
            employee && display.endsWith(employee)
              ? display.slice(0, -employee.length)
              : '';
          const name =
            employee && employee !== display && !/\s$/.test(prefix)
              ? [display, employee].filter(Boolean).join(' ')
              : display;
          const description = [name, back].filter(Boolean).join(' · ');
          const avatar = useAvatar(
            portal?.avatarUrl,
            undefined,
            24,
            Array.from(name || employee || 'A')[0],
          );
          return h(
            'div',
            {
              className: 'auriga-launcher-root',
              style: {
                display: 'flex',
                flexDirection: wide ? 'row' : 'column',
                alignItems: 'center',
              },
            },
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-launcher-trigger',
                'data-collapsed': !wide ? 'true' : undefined,
                disabled: !entry,
                style: { minWidth: 0 },
                title: description,
                'aria-label': description,
                onClick: () => {
                  if (entry)
                    window.location.assign(localURL('_auriga/return').href);
                },
              },
              h(
                'span',
                { className: 'auriga-launcher-avatar', 'aria-hidden': true },
                avatar,
              ),
              wide &&
                h(
                  'span',
                  { className: 'auriga-launcher-text' },
                  h(
                    'span',
                    { className: 'auriga-launcher-name' },
                    name || label,
                  ),
                ),
            ),
            openSettings &&
              h(
                'button',
                {
                  type: 'button',
                  className: 'auriga-launcher-trigger',
                  'data-collapsed': 'true',
                  'aria-label': t('launcherSettings'),
                  title: t('launcherSettings'),
                  style: { flexShrink: 0 },
                  onClick: openSettings,
                },
                IconSettingsOutlineMedium
                  ? h(IconSettingsOutlineMedium, { size: 16 })
                  : '⚙',
              ),
          );
        }
        function AurigaAccountLauncher({
          wide = true,
          settingsShortcut,
          openSettings,
        } = {}) {
          const local = ['127.0.0.1', '[::1]', 'localhost'].includes(
            window.location.hostname,
          );
          const desktop = useDesktopUpdate();
          const footer = (account) =>
            h(
              'div',
              {
                className: 'auriga-sidebar-footer',
                'data-collapsed': !wide || undefined,
              },
              account,
              desktopUpdateControl(desktop, wide),
            );
          const [open, setOpen] = React.useState(false);
          const [busy, setBusy] = React.useState(false);
          const trigger = React.useRef(null);
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            15000,
            local,
          );
          const [uac, reloadUac] = useLocalStatus(
            'auriga/uac/status',
            15000,
            local,
          );
          const hasLocalUac = !!uac?.available;
          const uacSignedIn =
            hasLocalUac && !uac.reason && uac.state === 'authenticated';
          const platformSignedIn = !!shell?.loggedIn;
          // Local identity owns the account presentation whenever configured.
          // Platform authentication remains an independent second layer.
          const signedIn = hasLocalUac
            ? uacSignedIn
            : uac?.available === false && platformSignedIn;
          const unknown = hasLocalUac
            ? !!uac.reason || !uac.state
            : !uac || !shell;
          const localAccount = localProfile(uac, shell);
          const account = platformSignedIn ? shell.account : undefined;
          const selectedProfile =
            localAccount ?? (signedIn ? account : undefined);
          const displayName =
            typeof selectedProfile?.displayName === 'string'
              ? selectedProfile.displayName.trim()
              : '';
          const empNo =
            signedIn && typeof selectedProfile?.empNo === 'string'
              ? selectedProfile.empNo.trim()
              : '';
          const primaryLabel = signedIn
            ? displayName || empNo || t('launcherSignedIn')
            : t(unknown ? 'launcherUnknown' : 'launcherSignIn');
          const secondaryLabel =
            signedIn && displayName && empNo && !displayName.includes(empNo)
              ? empNo
              : '';
          const avatarGlyph = signedIn
            ? displayName
              ? Array.from(displayName)[0].toUpperCase()
              : empNo
                ? empNo.slice(-2)
                : 'A'
            : null;
          const beginSignIn = () => {
            setOpen(false);
            if (!openPlatformLogin()) {
              notify({ level: 'warning', message: t('loginEntryUnavailable') });
              ctx.get?.('layout')?.selectPanel?.(PANEL_ID);
            }
          };
          const signOut = async () => {
            if (busy) return;
            setBusy(true);
            setOpen(false);
            try {
              if (uacSignedIn)
                await postLocal('auriga/uac/logout', uac.csrf, {});
              if (platformSignedIn)
                await postLocal('auriga/shell/command', shell.csrf, {
                  action: 'logout',
                });
            } catch {
              if (!disposed)
                notify({
                  level: 'warning',
                  message: t('launcherSignOutFailed'),
                });
            } finally {
              if (!disposed) {
                setBusy(false);
                reloadUac();
                reloadShell();
              }
            }
          };
          const signedOut =
            !signedIn &&
            (hasLocalUac
              ? !uac.reason && uac.state === 'signed_out'
              : uac?.available === false && shell?.loggedIn === false);
          const avatar = useAvatar(
            selectedProfile?.avatarUrl,
            signedIn ? avatarScope(localAccount, account) : undefined,
            24,
            avatarGlyph,
            signedOut,
          );
          const avatarNode = h(
            'span',
            {
              className: 'auriga-launcher-avatar',
              'data-signed-out': !signedIn && !unknown ? 'true' : undefined,
              'aria-hidden': true,
            },
            signedIn
              ? avatar
              : IconUserOutlineMedium
                ? h(IconUserOutlineMedium, { size: 14 })
                : IconEllipsisOutlineMedium
                  ? h(IconEllipsisOutlineMedium, { size: 14 })
                  : '?',
          );
          const signedOutClick = !signedIn;
          const triggerButton = h(
            'button',
            {
              ref: trigger,
              type: 'button',
              className: 'auriga-launcher-trigger',
              'data-collapsed': !wide ? 'true' : undefined,
              'data-signed-out': !signedIn && !unknown ? 'true' : undefined,
              'aria-label': signedOutClick ? primaryLabel : t('launcherMenu'),
              ...(signedOutClick
                ? {}
                : {
                    'aria-haspopup': 'menu',
                    'aria-expanded': open,
                  }),
              title: secondaryLabel
                ? primaryLabel + ' (' + secondaryLabel + ')'
                : primaryLabel,
              onClick: signedOutClick
                ? beginSignIn
                : () => setOpen((value) => !value),
            },
            avatarNode,
            wide &&
              h(
                'span',
                { className: 'auriga-launcher-text' },
                h('span', { className: 'auriga-launcher-name' }, primaryLabel),
                secondaryLabel &&
                  h(
                    'span',
                    { className: 'auriga-launcher-sub' },
                    secondaryLabel,
                  ),
              ),
          );
          if (signedOutClick)
            return footer(
              h(
                'div',
                {
                  className: 'auriga-launcher-root',
                  style: {
                    display: 'flex',
                    flexDirection: wide ? 'row' : 'column',
                    alignItems: 'center',
                  },
                },
                triggerButton,
                openSettings &&
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'auriga-launcher-trigger',
                      'data-collapsed': 'true',
                      'aria-label': t('launcherSettings'),
                      title: t('launcherSettings'),
                      style: { flexShrink: 0 },
                      onClick: openSettings,
                    },
                    IconSettingsOutlineMedium
                      ? h(IconSettingsOutlineMedium, { size: 16 })
                      : '⚙',
                  ),
              ),
            );
          const items = [
            {
              id: 'settings',
              label: t('launcherSettings'),
              ...(IconSettingsOutlineMedium
                ? { icon: h(IconSettingsOutlineMedium, { size: 16 }) }
                : {}),
              ...(settingsShortcut !== undefined
                ? { shortcut: settingsShortcut }
                : {}),
            },
            ...(uacSignedIn || platformSignedIn
              ? [
                  {
                    id: 'signout',
                    label: t('launcherSignOut'),
                    disabled: busy,
                  },
                ]
              : []),
          ];
          const onSelect = (id) => {
            if (id === 'settings') {
              setOpen(false);
              trigger.current?.focus();
              openSettings?.();
            } else if (id === 'signout') {
              signOut();
            }
          };
          if (HostMenu)
            return footer(
              h(
                'div',
                { className: 'auriga-launcher-root' },
                h(HostMenu, {
                  open,
                  side: 'top',
                  portal: true,
                  autoFocus: true,
                  className: 'auriga-launcher-anchor',
                  anchor: triggerButton,
                  items,
                  onClose: () => setOpen(false),
                  onSelect,
                }),
              ),
            );
          return footer(
            h(
              'div',
              { className: 'auriga-launcher-root' },
              triggerButton,
              open &&
                h(
                  'div',
                  {
                    className: 'auriga-launcher-fallback-menu',
                    role: 'menu',
                    'aria-label': t('launcherMenu'),
                  },
                  ...items.map((item) =>
                    h(
                      'button',
                      {
                        key: item.id,
                        type: 'button',
                        role: 'menuitem',
                        className: 'auriga-launcher-fallback-item',
                        disabled: !!item.disabled,
                        onClick: () => onSelect(item.id),
                      },
                      item.label,
                    ),
                  ),
                ),
            ),
          );
        }
        function desktopUpdateControl(desktop, wide) {
          if (
            desktop &&
            !desktop.accessDenied &&
            !desktop.confirmationRequired
          ) {
            const downloading =
              desktop.downloading ||
              (desktop.transferActive && desktop.phase === 'downloading');
            const working =
              downloading ||
              desktop.transferActive ||
              desktop.action ||
              (desktop.busy && (desktop.available || desktop.required));
            const ready = desktop.restartRequired;
            const failed = !!desktop.error;
            const label = t(
              desktop.restartStatus === 'accepted'
                ? 'updateRestarting'
                : desktop.restartStatus === 'uncertain'
                  ? 'updateConfirming'
                  : desktop.restartStatus === 'delayed'
                    ? 'updateCheckTray'
                    : downloading
                      ? 'updateDownloading'
                      : working
                        ? 'updatePreparing'
                        : failed && (!ready || desktop.canRestart)
                          ? 'updateRetry'
                          : ready
                            ? desktop.canRestart
                              ? 'updateRestart'
                              : 'updateReady'
                            : desktop.required
                              ? 'updateRequired'
                              : 'updateAvailable',
            );
            if (
              working ||
              ready ||
              failed ||
              desktop.available ||
              desktop.required
            ) {
              const percentage =
                downloading &&
                Number.isFinite(desktop.downloadedBytes) &&
                desktop.totalBytes > 0
                  ? Math.min(
                      100,
                      Math.max(
                        0,
                        Math.floor(
                          (100 * desktop.downloadedBytes) / desktop.totalBytes,
                        ),
                      ),
                    )
                  : undefined;
              const action = working
                ? undefined
                : ready
                  ? desktop.canRestart && 'restart'
                  : desktop.available
                    ? 'update'
                    : 'check';
              const targetVer =
                (ready && desktop.pendingVersion) ||
                (typeof desktop.available?.version === 'string'
                  ? desktop.available.version
                  : typeof desktop.available === 'string'
                    ? desktop.available
                    : '');
              const title = working
                ? percentage !== undefined
                  ? `${label} ${percentage}%`
                  : label
                : ready && !desktop.canRestart
                  ? t('updateReopen')
                  : failed
                    ? t('updateFailed')
                    : targetVer
                      ? `v${targetVer} · ${label}`
                      : label;
              return h(
                action ? 'button' : 'span',
                {
                  className: 'auriga-sidebar-update',
                  'data-collapsed': !wide || undefined,
                  'data-ready':
                    !working && ready && desktop.canRestart ? true : undefined,
                  'data-error': !working && failed ? true : undefined,
                  title,
                  'aria-label': label,
                  ...(action
                    ? { type: 'button', onClick: () => desktopAction(action) }
                    : working && !desktop.restartStatus
                      ? { role: 'progressbar', 'aria-valuenow': percentage }
                      : { role: 'status' }),
                },
                desktop.restartStatus === 'delayed'
                  ? h('span', { 'aria-hidden': true }, '!')
                  : working
                    ? (wide || percentage === undefined) &&
                      h('span', {
                        className: 'auriga-sidebar-update-spinner',
                        'aria-hidden': true,
                      })
                    : IconDownloadOutlineMedium
                      ? h(IconDownloadOutlineMedium, {
                          size: 14,
                          'aria-hidden': true,
                        })
                      : h('span', { 'aria-hidden': true }, '↓'),
                (percentage !== undefined || wide) &&
                  h(
                    'span',
                    { className: 'auriga-sidebar-update-label' },
                    percentage === undefined ? label : percentage + '%',
                  ),
              );
            }
          }
          return null;
        }
        effect(() => {
          try {
            return ctx.slots.inject('settings.launcher', () =>
              ctx.slots.register(
                {
                  name: 'settings.launcher',
                  priority: -1,
                  locale: NS,
                },
                cloudMount() ? CloudLauncher : AurigaAccountLauncher,
              ),
            );
          } catch {
            /* Older hosts without settings.launcher keep their default footer. */
          }
        }, 'auriga-shell: account launcher');
        effect(() => {
          try {
            return ctx.slots.inject('shell.overlay', () => {
              loginOverlayAvailable = true;
              const remove = ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'auriga-platform-login',
                  locale: NS,
                },
                PlatformLogin,
              );
              return () => {
                loginOverlayAvailable = false;
                remove?.();
              };
            });
          } catch {
            // Older hosts may lack the public overlay seat.
            loginOverlayAvailable = false;
          }
        }, 'auriga-shell: platform login');
        let launchSelected = false;
        effect(
          () =>
            ctx.slots.inject('main', () => {
              const unregister = ctx.slots.register(
                {
                  name: 'main',
                  key: PANEL_ID,
                  locale: NS,
                  children: {
                    'auriga.appearance.body': {
                      kind: 'single',
                      scope: 'root',
                    },
                  },
                },
                Main,
              );
              // The browser retains this fragment through native admission.
              // It only selects an existing panel after the host loads it.
              const navigate =
                launchLoginFragment ||
                ['#auriga=login', '#auriga=platform-login'].includes(
                  window.location.hash,
                )
                  ? ctx.inject?.(['layout'], (scope) => {
                      if (!launchSelected && !disposed) {
                        scope.layout.selectPanel(PANEL_ID);
                        launchSelected = true;
                        window.history.replaceState(
                          null,
                          '',
                          window.location.pathname + window.location.search,
                        );
                      }
                    })
                  : undefined;
              return () => {
                if (typeof navigate === 'function') navigate();
                if (typeof unregister === 'function') unregister();
              };
            }),
          'auriga-shell: main',
        );
        if (appearance && themeState.enabled) {
          void Promise.resolve()
            .then(startAppearance)
            .catch(() => {
              themeState.failed = true;
              emit();
            });
        }
        // Model providers, discovery, editing and streams belong to DSH's
        // native Models settings and llm-pi-ai; no Auriga model UI is mounted.
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          desktopPolling?.();
          destroyPanelState();
          panelElement?.remove();
          panelElement = readyBoot = undefined;
          selectedTab = 'overview';
          controllers.forEach((controller) => controller.abort());
          controllers.clear();
          scripts.forEach((el) => el.cancel());
          scripts.clear();
          timers.forEach(clearTimeout);
          timers.clear();
          for (const cleanup of cleanups.slice().reverse()) cleanup();
          cleanups.length = 0;
          void stopAppearance().catch(() => {});
          listeners.clear();
          state.toast = undefined;
        };
        ctx.effect?.(() => dispose, 'auriga-shell: lifecycle');
        return dispose;
      },
    };
  },
});
