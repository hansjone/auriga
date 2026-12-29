import { securityZh, securityEn } from './securityMessages';
import { credentialsZh, credentialsEn } from './credentialsMessages';
import { devicesZh, devicesEn } from './devicesMessages';
import { runtimeZh, runtimeEn } from './runtimeMessages';
import { useI18n } from 'vue-i18n';
import { orgZh, orgEn } from './orgMessages';
import { rolesZh, rolesEn } from './rolesMessages';
import { resourceZh, resourceEn } from './resourceMessages';
import { providersZh, providersEn } from './providersMessages';
import { settingsZh, settingsEn } from './settingsMessages';

const zh = {
  desktopTitle: '客户端发布与更新',
  desktopIntro: '查看渠道当前版本，校验并发布已离线签名的安装包。',
  desktopChannels: '渠道当前生效版本',
  desktopNoActive: '暂无生效版本',
  desktopExpires: '清单有效期至',
  desktopExpired:
    '签名清单已过期，客户端将拒绝更新，请以更高 sequence 续签发布。',
  desktopWorkflow: '发布流程',
  desktopBuild: '构建',
  desktopBuildHelp:
    '使用对应平台的桌面开发套件生成 Windows .exe 或 Linux x64 .tar.gz 安装包及构建记录。',
  desktopSign: '离线签名',
  desktopSignHelp:
    '用 review-only 审阅来源和摘要，人工确认后签名。发行私钥保存在离线签名机。',
  desktopUpload: '上传发布',
  desktopUploadHelp:
    '选择已签清单与对应平台安装包，核对版本、策略、包摘要和登记公钥，再确认发布。',
  desktopUpdate: '客户端更新',
  desktopUpdateHelp:
    '客户端按渠道与灰度检查更新，验签后下载，重启应用。安装冒烟失败时回退到原版本。',
  desktopGuide: '查看 MAINTAIN.md 客户端发布操作说明',
  desktopStepUpRequired:
    '需要近期身份验证。请重新登录管理台，刷新台账后再确认操作。',
  desktopLoginRequired: '会话已失效，请重新登录。',
  desktopServiceError: '服务或网络不可用，请刷新重试。',
  desktopRequestError: '请求未完成，请检查服务返回的错误码。',
  desktopPolicyConflict: '发行序号或渠道策略已变化，请刷新台账并重新校验。',
  desktopSignatureInvalid:
    '清单签名或字段校验失败，请检查登记公钥及离线签名材料。',
  desktopValidate: '校验文件',
  desktopChecking: '校验中…',
  desktopHashProgress: '本地安装包 SHA256 校验进度 {percentage}%',
  desktopFilesInvalid:
    '请选择不超过 32 KiB 的 JSON 清单与有效安装包（不超过 4 GiB）。',
  desktopManifestInvalid:
    '清单字段无效，sequence 必须高于全平台历史序号，请检查已签原件。',
  desktopSizeMismatch: '安装包大小与清单不一致，已阻止发布。',
  desktopHashMismatch: '安装包 SHA256 与清单不一致，已阻止发布。',
  desktopKeyMissing: '平台未返回登记公钥，请检查服务配置并刷新台账。',
  desktopKeyMismatch: '签名公钥指纹与平台登记指纹不一致，已阻止发布。',
  desktopPlatform: '目标平台',
  desktopPackageFormat:
    '安装包格式与清单中的 {platform} 不符。Windows 请选择 .exe，Linux 请选择 .tar.gz。',
  desktopVersionSequence: '版本 / sequence',
  desktopPolicy: '签名发布策略',
  desktopPackageSize: '安装包大小 / 清单大小',
  desktopSigningKey: '签名公钥 SPKI-SHA256',
  desktopValidationPassed:
    '本地大小、SHA256、公钥指纹一致，平台已用该登记公钥验证清单签名及发布策略。',
  desktopConfirm:
    '我已核对以上平台、版本、渠道、最低版本、灰度和回滚来源，确认发布这些文件。',
  desktopLatestPassed:
    'latest 自检通过，同平台、同渠道的完整清单与本次发布一致。',
  desktopLatestFailed:
    'latest 自检未通过，发行可能已生效。请先核对台账和渠道状态，再处理。',
  desktopLedger: '发行台账',
  desktopDevices: '设备版本分布',
  desktopDeviceSource:
    '消息网络离线时，桌面客户端仍可能在运行。版本上报时间只在收到新的版本或更新状态记录时刷新。旧客户端可能只有登记版本，云端实例暂不上报桌面版本。',
  desktopUpdatedDevices: '已更新至本渠道当前版本',
  desktopPendingDevices: '尚未更新至本渠道当前版本',
  desktopUnknownTarget: '渠道当前版本未知',
  desktopFailedDevices: '最近尝试失败（含回退）',
  desktopRolledBackDevices: '其中已回退',
  desktopUnreportedDevices: '未上报桌面状态的设备 {count} 台',
  desktopUpdateCountsHelp:
    '版本状态按设备平台和上报渠道核对当前版本。失败数按最近一次尝试统计，可同时计入尚未更新。',
  desktopDevicePermission: '查看设备版本分布还需 iam.network.manage 权限。',
  desktopNoReports: '暂无上报',
  desktopUnreported: '未上报版本',
  desktopDeviceCount: '{count} 台设备',
  desktopFailureReports: '更新失败数暂无上报。',
  desktopManifest: '已签名清单',
  desktopArchive: '安装包',
  desktopPublish: '发布',
  desktopWithdraw: '下架',
  desktopWithdrawn: '已下架',
  desktopEmpty: '暂无版本',
  desktopFailed: '操作失败，请检查权限、签名或服务配置',
  desktopPublished: '发行已发布',
  desktopPublishedVerified:
    '发布响应异常，已从台账核实该签名版本已发布，无需重复提交。',
  desktopPublishUnknown:
    '发布结果尚未确认，请先刷新台账核对版本和序号，避免重复提交。',
  desktopPublishedRefreshFailed:
    '发行已发布，台账刷新失败，请刷新后核对当前版本。',
  desktopWithdrawCompleted: '发行已下架',
  desktopWithdrawCompletedRefreshFailed:
    '发行已下架，台账刷新失败，请刷新后核对当前版本。',
  desktopPolicyInstructions:
    '发布策略包含在离线签名清单中。调整最低可用版本、渠道或灰度时，使用更高发行序号重新签名发布。服务端不持有私钥。',
  desktopMandatoryInstructions:
    '低于最低可用版本的客户端必须更新，不受灰度比例限制。显式回滚需在清单中指定 rollbackFrom 来源版本。',
  desktopStable: '正式',
  desktopBeta: '测试',
  desktopPolicySummary:
    '渠道：{channel} · 最低可用版本：{minimumVersion} · 灰度：{percentage}%',
  desktopRollbackSource: '显式回滚来源：{version}',
  desktopAllPlatforms: '全部平台',
  desktopAllChannels: '全部渠道',
  desktopAllStatuses: '全部状态',
  desktopStatusActive: '生效中',
  desktopStatusCurrent: '当前版本',
  desktopLedgerSearch: '按版本号或序号搜索',
  desktopLedgerCount: '共 {total} 条发行记录',
  desktopLedgerEmptyFilter: '当前筛选条件下没有发行记录。',
  desktopDeviceDetails: '终端版本明细',
  desktopDeviceSearch: '按成员或终端名搜索',
  desktopAllVersions: '全部版本',
  desktopDeviceStatusUpdated: '已是最新',
  desktopDeviceStatusPending: '待更新',
  desktopDeviceStatusFailed: '更新失败',
  desktopDeviceStatusRolledBack: '已回滚',
  desktopDeviceStatusUnknown: '目标未知',
  desktopDeviceStatusUnreported: '未上报',
  desktopDeviceColumnMember: '所属成员',
  desktopDeviceColumnName: '终端名称',
  desktopDeviceColumnPlatform: '平台',
  desktopDeviceColumnVersion: '当前版本',
  desktopDeviceColumnChannel: '渠道',
  desktopDeviceColumnState: '更新状态',
  desktopDeviceColumnConnection: '消息网络',
  desktopDeviceColumnReportedAt: '版本上报时间',
  desktopDeviceDetailEmpty: '当前筛选条件下没有终端记录。',
  desktopDeviceDetailCount: '未吊销终端 {total} 台',
  desktopDeviceTargetHint: '目标 {version}',
  desktopWorkflowSummary: '查看 4 步离线签名发布流程与操作说明',
  desktopPagePrev: '上一页',
  desktopPageNext: '下一页',
  desktopPageInfo: '第 {page} / {total} 页',
  desktopDistributionHint: '点击版本号可筛选下方明细',
  ...securityZh,
  ...credentialsZh,
  ...devicesZh,
  ...runtimeZh,
  modelsModuleTitle: '模型与用量',
  modelsModuleSubtitle: '管理模型接入、路由策略、访问授权与调用用量。',
  navRelayOverview: '网关概览',
  navRelayManage: '模型管理',
  navRelayProviders: '供应商',
  navRelayPools: '模型池',
  navRelayKeys: 'API 密钥',
  navRelayUsage: '用量统计',
  ...providersZh,
  ...settingsZh,
  ...resourceZh,
  ...orgZh,
  ...rolesZh,
  environment: '运行环境',
  membership: '成员与权限',
  members: '成员',
  refresh: '刷新',
  retry: '重试',
  details: '详情',
  close: '关闭详情',
  loading: '加载中…',
  empty: '暂无数据',
  readonly: '当前权限仅允许查看',
  forbidden: '没有此操作所需权限，请联系管理员。',
  confirm: '确认操作',
  cancel: '取消',
  save: '保存配置',
  submitting: '提交中…',
  saved: '已保存服务端配置。',
  accepted: '操作已接受；请刷新查看实际状态，接受请求不代表执行完成。',
  failed: '请求失败，请重试。',
  conflict: '数据已变化或当前状态不允许操作，请刷新详情后重试。',
  limited: '请求过于频繁，请稍后重试。',
  unavailable: '服务暂时不可用，请稍后重试。',
  inventoryDisabled:
    '本站尚未启用运行镜像上报。请联系站点运维人员配置上报服务。',
  backupsDisabled:
    '本站尚未启用数据库备份管理。请联系站点运维人员配置备份服务。',
  retryAfter: '建议等待：{value}',
  name: '名称',
  status: '状态',
  id: 'ID',
  yes: '是',
  no: '否',
  unknown: '未知',
  previous: '上一页',
  next: '下一页',
  version: '版本',
  reasons: '待重启原因',
  lastUpdated: '服务端更新时间',
  error: '失败原因',
  remove: '移除',
  lastSeen: '最近在线',
  search: '搜索姓名或邮箱',
  displayName: '显示名',
  email: '邮箱',
  type: '成员类型',
  roles: '角色',
  groups: '分组 ID',
  created: '创建时间',
  enable: '启用成员',
  disable: '停用成员',
  memberConfirm:
    '确认对「{name}」执行{action}？停用会影响登录和 Agent 访问。不能停用自己或最后一位所有者。',
  memberSaved: '成员状态已更新。',
  states: {
    active: '正常',
    disabled: '已停用',
    offboarded: '已离职',
    member: '内部成员',
    external: '外部成员',
  },
};
const en = {
  desktopTitle: 'Client releases and updates',
  desktopIntro:
    'Inspect active channels, validate and publish offline-signed packages.',
  desktopChannels: 'Active channel releases',
  desktopNoActive: 'No active release',
  desktopExpires: 'Manifest expires',
  desktopExpired:
    'The signed manifest has expired. Clients will reject updates. Renew with a higher sequence.',
  desktopWorkflow: 'Release workflow',
  desktopBuild: 'Build',
  desktopBuildHelp:
    'Build the Windows .exe or Linux x64 .tar.gz and build record with its desktop development kit.',
  desktopSign: 'Sign offline',
  desktopSignHelp:
    'Inspect sources and digests with review-only, then confirm and sign. Keep the release private key on the offline signing machine.',
  desktopUpload: 'Upload and publish',
  desktopUploadHelp:
    'Select the signed manifest and its platform package. Check version, policy, package digest and registered key before confirming.',
  desktopUpdate: 'Client update',
  desktopUpdateHelp:
    'Clients check their channel and rollout, verify and download, then apply on restart. Failed installation smoke checks restore the previous version.',
  desktopGuide: 'Read the client release instructions in MAINTAIN.md',
  desktopStepUpRequired:
    'Recent verification required. Sign in to the admin console again, refresh the ledger and confirm the action.',
  desktopLoginRequired: 'Your session expired. Sign in again.',
  desktopServiceError:
    'The service or network is unavailable. Refresh and retry.',
  desktopRequestError:
    'The request did not complete. Check the returned error code.',
  desktopPolicyConflict:
    'Release sequence or channel policy changed. Refresh the ledger and validate again.',
  desktopSignatureInvalid:
    'Manifest signature or fields rejected. Check the registered key and offline signing materials.',
  desktopValidate: 'Validate files',
  desktopChecking: 'Validating…',
  desktopHashProgress: 'Local package SHA256 progress {percentage}%',
  desktopFilesInvalid:
    'Select a JSON manifest up to 32 KiB and a nonempty installer up to 4 GiB.',
  desktopManifestInvalid:
    'Invalid manifest fields. Sequence must exceed the global ledger watermark. Check the signed original.',
  desktopSizeMismatch:
    'The package size differs from the manifest. Publication blocked.',
  desktopHashMismatch:
    'The package SHA256 differs from the manifest. Publication blocked.',
  desktopKeyMissing:
    'The platform did not return its registered key. Check configuration and refresh.',
  desktopKeyMismatch:
    'The signing public key fingerprint differs from the registered fingerprint. Publication blocked.',
  desktopPlatform: 'Target platform',
  desktopPackageFormat:
    'Package format does not match {platform}. Select .exe for Windows or .tar.gz for Linux.',
  desktopVersionSequence: 'Version / sequence',
  desktopPolicy: 'Signed release policy',
  desktopPackageSize: 'Package size / manifest size',
  desktopSigningKey: 'Signing public key SPKI-SHA256',
  desktopValidationPassed:
    'Local size, SHA256 and key fingerprint match. The platform verified the manifest signature and release policy using that registered key.',
  desktopConfirm:
    'I checked the platform, version, channel, minimum version, rollout and rollback source and confirm publication of these files.',
  desktopLatestPassed:
    'latest self-check passed. The complete channel manifest matches this release.',
  desktopLatestFailed:
    'latest self-check did not pass. The release may already be active. Inspect the ledger and channel before proceeding.',
  desktopLedger: 'Release ledger',
  desktopDevices: 'Device version distribution',
  desktopDeviceSource:
    'The desktop app may be running even when messaging is offline. The report time changes only with a new version or update status record. Older clients may show only a registered version. Cloud instances do not report desktop versions.',
  desktopUpdatedDevices: 'Updated to the current channel release',
  desktopPendingDevices: 'Awaiting the current channel release',
  desktopUnknownTarget: 'Current channel release unknown',
  desktopFailedDevices: 'Last attempt failed (including rollback)',
  desktopRolledBackDevices: 'Rolled back',
  desktopUnreportedDevices: '{count} devices have no desktop status report',
  desktopUpdateCountsHelp:
    'Version status compares each device with the release for its platform and channel. Last-attempt failures may also count as awaiting update.',
  desktopDevicePermission:
    'Device version distribution also requires iam.network.manage.',
  desktopNoReports: 'No reports yet',
  desktopUnreported: 'Version unreported',
  desktopDeviceCount: '{count} devices',
  desktopFailureReports: 'No update failure reports yet.',
  desktopManifest: 'Signed manifest',
  desktopArchive: 'Package',
  desktopPublish: 'Publish',
  desktopWithdraw: 'Withdraw',
  desktopWithdrawn: 'Withdrawn',
  desktopEmpty: 'No releases',
  desktopFailed:
    'Operation failed. Check permission, signature or service configuration',
  desktopPublished: 'Release published',
  desktopPublishedVerified:
    'The publish response failed, but the ledger confirms this signed release. No need to submit again.',
  desktopPublishUnknown:
    'Publication is unconfirmed. Refresh the ledger and check the version and sequence before retrying.',
  desktopPublishedRefreshFailed:
    'Release published. The ledger could not be refreshed. Refresh to check the current version.',
  desktopWithdrawCompleted: 'Release withdrawn',
  desktopWithdrawCompletedRefreshFailed:
    'Release withdrawn. The ledger could not be refreshed. Refresh to check the current version.',
  desktopPolicyInstructions:
    'Release policy is included in the offline signed manifest. To change the minimum version, channel or rollout, sign and publish a manifest with a higher sequence. The server does not hold the private key.',
  desktopMandatoryInstructions:
    'Clients below the minimum version must update regardless of rollout percentage. An explicit rollback must specify its source version in rollbackFrom.',
  desktopStable: 'Stable',
  desktopBeta: 'Beta',
  desktopPolicySummary:
    'Channel: {channel} · Minimum version: {minimumVersion} · Rollout: {percentage}%',
  desktopRollbackSource: 'Rollback source: {version}',
  desktopAllPlatforms: 'All platforms',
  desktopAllChannels: 'All channels',
  desktopAllStatuses: 'All statuses',
  desktopStatusActive: 'Active',
  desktopStatusCurrent: 'Current',
  desktopLedgerSearch: 'Filter by version or sequence',
  desktopLedgerCount: '{total} releases',
  desktopLedgerEmptyFilter: 'No releases match the current filters.',
  desktopDeviceDetails: 'Terminal version details',
  desktopDeviceSearch: 'Search member or terminal',
  desktopAllVersions: 'All versions',
  desktopDeviceStatusUpdated: 'Up to date',
  desktopDeviceStatusPending: 'Update pending',
  desktopDeviceStatusFailed: 'Update failed',
  desktopDeviceStatusRolledBack: 'Rolled back',
  desktopDeviceStatusUnknown: 'Target unknown',
  desktopDeviceStatusUnreported: 'Unreported',
  desktopDeviceColumnMember: 'Member',
  desktopDeviceColumnName: 'Terminal',
  desktopDeviceColumnPlatform: 'Platform',
  desktopDeviceColumnVersion: 'Current version',
  desktopDeviceColumnChannel: 'Channel',
  desktopDeviceColumnState: 'Update status',
  desktopDeviceColumnConnection: 'Messaging network',
  desktopDeviceColumnReportedAt: 'Version reported',
  desktopDeviceDetailEmpty: 'No terminals match the current filters.',
  desktopDeviceDetailCount: 'Unrevoked devices ({total})',
  desktopDeviceTargetHint: 'Target {version}',
  desktopWorkflowSummary: 'View 4-step offline-signed release workflow & guide',
  desktopPagePrev: 'Previous',
  desktopPageNext: 'Next',
  desktopPageInfo: 'Page {page} / {total}',
  desktopDistributionHint: 'Click a version to filter the table below',
  ...securityEn,
  ...credentialsEn,
  ...devicesEn,
  ...runtimeEn,
  modelsModuleTitle: 'Models & usage',
  modelsModuleSubtitle:
    'Manage model access, routing, authorization and usage.',
  navRelayOverview: 'Gateway overview',
  navRelayManage: 'Models',
  navRelayProviders: 'Providers',
  navRelayPools: 'Model pools',
  navRelayKeys: 'API keys',
  navRelayUsage: 'Usage',
  ...providersEn,
  ...settingsEn,
  ...resourceEn,
  ...orgEn,
  ...rolesEn,
  environment: 'Runtime environment',
  membership: 'Members and permissions',
  members: 'Members',
  refresh: 'Refresh',
  retry: 'Retry',
  details: 'Details',
  close: 'Close details',
  loading: 'Loading…',
  empty: 'No data',
  readonly: 'Your permissions allow viewing only',
  forbidden:
    'You do not have permission for this operation. Contact an administrator.',
  confirm: 'Confirm operation',
  cancel: 'Cancel',
  save: 'Save configuration',
  submitting: 'Submitting…',
  saved: 'Server configuration saved.',
  accepted:
    'Operation accepted. Refresh to check the actual state; acceptance does not mean execution has completed.',
  failed: 'Request failed. Please retry.',
  conflict:
    'The data changed or the current state prevents this operation. Refresh details before retrying.',
  limited: 'Too many requests. Please retry later.',
  unavailable: 'Service unavailable. Please retry later.',
  inventoryDisabled:
    'Image reporting is not enabled on this site. Ask the site operator to configure reporting.',
  backupsDisabled:
    'Database backup management is not enabled on this site. Ask the site operator to configure backups.',
  retryAfter: 'Suggested wait: {value}',
  name: 'Name',
  status: 'Status',
  id: 'ID',
  yes: 'Yes',
  no: 'No',
  unknown: 'Unknown',
  previous: 'Previous',
  next: 'Next',
  version: 'Version',
  reasons: 'Restart reasons',
  lastUpdated: 'Server updated at',
  error: 'Failure reason',
  remove: 'Remove',
  lastSeen: 'Last seen',
  search: 'Search name or email',
  displayName: 'Display name',
  email: 'Email',
  type: 'Member type',
  roles: 'Roles',
  groups: 'Group IDs',
  created: 'Created at',
  enable: 'Enable member',
  disable: 'Disable member',
  memberConfirm:
    'Confirm {action} for “{name}”? Disabling affects sign-in and agent access. You cannot disable yourself or the last owner.',
  memberSaved: 'Member status updated.',
  states: {
    active: 'Active',
    disabled: 'Disabled',
    offboarded: 'Offboarded',
    member: 'Internal',
    external: 'External',
  },
};

export function useAdminI18n() {
  const i18n = useI18n({ useScope: 'local', messages: { 'zh-CN': zh, en } });
  const state = (value?: string) =>
    !value
      ? i18n.t('unknown')
      : Object.hasOwn(zh.states, value)
        ? i18n.t(`states.${value}`)
        : value;
  return { ...i18n, state };
}
