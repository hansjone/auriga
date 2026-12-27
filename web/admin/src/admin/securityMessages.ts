import { egressZh, egressEn } from './egressMessages';
export const securityZh = {
  ...egressZh,
  securityEntries: '访问地址',
  securityEgress: '出网策略',
  securityConfigured: '部署地址与探测（只读）',
  securityEntryHint:
    '平台每分钟访问一次登记地址的根路径，不跟随跳转。使用反向代理时，这里可能显示内网地址。探测只反映平台到登记地址的连接，无法确认外网访问或登录是否正常。',
  entryProbe: {
    missing: '尚无检测结果',
    sample: '检测时间',
    stale: '检测结果已过期',
    reachable: '入口有响应',
    http_error: '入口返回异常',
    unreachable: '无法连接',
    timeout: '连接超时',
    tls_error: 'TLS 握手或证书验证失败',
    certificate_expired: '证书已到期',
  },
  entryCert: {
    unknown: '未获取证书期限',
    expired: '证书已到期',
    soon: '证书将在 30 天内到期',
    valid: '证书有效至',
  },
  securityPortal: '门户',
  securityAdmin: '管理台',
  securityInstances: '实例入口',
  securityRelay: '模型中转接入地址',
  securityRelayScope:
    '客户端使用成员门户下的 API 地址。平台按当前入口匹配已登记的门户，地址可能与上方的部署地址不同。',
  securityRelayHttps:
    '成员门户的模型地址使用 HTTP。此管理台使用 HTTPS，请联系运维人员为门户配置 HTTPS 后重试。',
  securityRelayWaiting: '等待状态更新',
  securityRelayReadFailed: '状态读取失败，请刷新重试。',
  securityRelayHint:
    '暂时无法确认当前入口的接入地址，请联系站点运维人员核对门户配置。',
  securityPath: '门户同源路径 /i/，仅限互信团队',
  securitySubdomain: '每实例独立子域',
  securityTransport: '部署传输配置',
  securityHttp: 'HTTP（无传输加密）',
  securityHttps: 'HTTPS',
  securityAllow: '允许域名（每行一项）',
  securityDeny: '拒绝域名（每行一项）',
  securityBoundary:
    '私网、回环、链路本地、CGNAT 与元数据地址始终拒绝；域名仍须在连接时校验解析结果。',
  securityStored: '保存版本',
  securityApplied: '生效版本',
  securityReport: '应用回报',
  securityUpstream: '中转后端地址',
  securityDistributedVersion: '下发版本',
  securitySaved: '已保存',
  securityDistributed: '已下发',
  securityEffective: '已生效',
  securityFailed: '失败',
  securityStale: '回报已过期',
  securityDisabled: '下发未配置',
  securityUnconfigured: '未配置，沿用默认出网',
  securityMode: '出网模式',
  securityOpen: '开放（沿用环境默认）',
  securityAllowlist: '仅允许指定域名',
  securityRestore: '恢复默认出网',
  securityRestoreConfirm:
    '恢复默认出网？将清除平台允许与拒绝规则，保留部署拒绝列表和私网边界。',
  securityDenyAllConfirm:
    '允许列表为空。保存后将拒绝全部实例出网，并断开受影响的连接。确认保存？',
  securityLegacy: '旧策略已兼容：不支持项已忽略，保存可确认当前规则。',
  securityReportInvalid:
    '节点回报不一致或策略版本落后，下发记录已保留；请核对出口状态。',
  securityNode: '出口节点',
  securityReportedAt: '节点回报时间',
  securityEmptyAllow:
    '开放模式按拒绝项收紧；白名单模式只允许列表内目标，空列表将拒绝全部。仅受影响的连接会断开。',
  securityConfirm:
    '保存并下发出网策略？此操作需要近期身份验证；仅新策略拒绝的现有连接会断开。',
  securityUnsupported: '当前策略包含此编辑器不支持的字段或分类，暂不可编辑。',
  securityReload: '请求结果未确认，请刷新后核对保存版本再操作。',
  securityInvalid:
    '仅支持小写域名，可用 *.example.com；不接受地址、URL、端口或内部域名。',
};
export const securityEn: typeof securityZh = {
  ...egressEn,
  securityEntries: 'Access addresses',
  securityEgress: 'Egress policy',
  securityConfigured: 'Deployment addresses and checks (read only)',
  securityEntryHint:
    'The platform checks each registered root every minute without following redirects. These may be internal addresses behind a reverse proxy. Checks cover the path from the platform to those addresses only. Public access and sign-in are not tested.',
  entryProbe: {
    missing: 'No sample yet',
    sample: 'Checked',
    stale: 'Sample out of date',
    reachable: 'Responding',
    http_error: 'HTTP error',
    unreachable: 'Unreachable',
    timeout: 'Connection timed out',
    tls_error: 'TLS handshake or verification failed',
    certificate_expired: 'Certificate expired',
  },
  entryCert: {
    unknown: 'Certificate expiry unavailable',
    expired: 'Certificate expired',
    soon: 'Certificate expires within 30 days',
    valid: 'Certificate valid until',
  },
  securityPortal: 'Portal',
  securityAdmin: 'Administration',
  securityInstances: 'Instance entry',
  securityRelay: 'Model relay base URL',
  securityRelayScope:
    'Clients use the API on the member portal paired with this entry. The registered portal may differ from the deployment addresses above.',
  securityRelayHttps:
    'The model URL on the member portal uses HTTP. This console uses HTTPS. Ask the site operator to enable HTTPS for the portal, then try again.',
  securityRelayWaiting: 'Waiting for an updated status',
  securityRelayReadFailed: 'Could not read the status. Refresh to try again.',
  securityRelayHint:
    'The base URL for this entry is unavailable. Ask the site operator to check the portal configuration.',
  securityPath: 'Portal-origin /i/ paths; trusted teams only',
  securitySubdomain: 'Separate subdomain per instance',
  securityTransport: 'Deployment transport',
  securityHttp: 'HTTP (unencrypted)',
  securityHttps: 'HTTPS',
  securityAllow: 'Allowed domains (one per line)',
  securityDeny: 'Denied domains (one per line)',
  securityBoundary:
    'Private, loopback, link-local, CGNAT and metadata addresses are always denied. Resolved addresses must still be checked at connection time.',
  securityStored: 'Stored version',
  securityApplied: 'Applied version',
  securityReport: 'Application report',
  securityUpstream: 'Relay backend origin',
  securityDistributedVersion: 'Distributed version',
  securitySaved: 'Saved',
  securityDistributed: 'Distributed',
  securityEffective: 'Effective',
  securityFailed: 'Failed',
  securityStale: 'Report expired',
  securityDisabled: 'Distribution not configured',
  securityUnconfigured: 'Not configured; using default egress',
  securityMode: 'Egress mode',
  securityOpen: 'Open (deployment default)',
  securityAllowlist: 'Allow specified domains only',
  securityRestore: 'Restore default egress',
  securityRestoreConfirm:
    'Restore default egress? Platform allow and deny rules will be cleared. Deployment protections and private-address restrictions remain.',
  securityDenyAllConfirm:
    'The allow list is empty. Saving will deny all instance egress and close affected tunnels. Save?',
  securityLegacy:
    'Legacy policy adjusted: unsupported items were omitted. Save to confirm the current rules.',
  securityReportInvalid:
    'The node report is inconsistent or the policy version is behind. The delivery record was retained; check the exit status.',
  securityNode: 'Exit node',
  securityReportedAt: 'Node report time',
  securityEmptyAllow:
    'Open mode applies deny rules. Allowlist mode permits only listed domains; an empty list denies all. Only affected tunnels are closed.',
  securityConfirm:
    'Save and distribute egress policy? Recent identity verification is required. Only existing tunnels denied by the new policy will close.',
  securityUnsupported:
    'This policy contains unsupported fields or categories and cannot be edited here.',
  securityReload:
    'The write outcome is uncertain. Refresh and check the stored version before continuing.',
  securityInvalid:
    'Use lowercase domains, optionally *.example.com. Addresses, URLs, ports and internal names are not supported.',
};
