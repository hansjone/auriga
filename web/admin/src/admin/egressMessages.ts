export const egressZh = {
  exitWait: '当前版本尚未收到节点回报。',
  exitPolicyChanged: '策略已更新，请刷新后核对规则再编辑。',
  exitPublishFailed: '下发失败，平台将自动重试。请检查策略目录和写入权限。',
  exitApplyFailed: '节点最近一次应用失败，请核对生效版本。',
  exitReportVersion: '回报对应版本',
  exitNoSample: '暂无与当前生效版本匹配的隧道观测',
  exitProbe: '实例代理最近建立的隧道',
  exitCount: '本次启动应用当前版本后建立的隧道总数',
  exitScopePrivate: '私有地址',
  exitScopeGlobal: '全球单播地址',
  exitScopeOther: '其他地址',
  exitBoundary:
    '每 30 秒刷新回报，超过 90 秒视为过期。观测来自实例代理建立的 TCP 隧道，仅展示地址转换前的源地址类别，不能据此确定公网 IP、模型中转出口或当前连通性。',
  exitTime: '最近建立时间',
};
export const egressEn = {
  exitWait: 'No node report yet for the current version.',
  exitPolicyChanged:
    'The policy changed. Refresh and check the rules before editing.',
  exitPublishFailed:
    'Distribution failed. The platform will retry automatically. Check the policy directory and write permissions.',
  exitApplyFailed:
    'The last application attempt failed. Check the applied version.',
  exitReportVersion: 'Reported policy version',
  exitNoSample: 'No tunnel observation matches the current effective version',
  exitProbe: 'Last tunnel opened by the instance proxy',
  exitCount:
    'Tunnels opened since this version was applied in the current process',
  exitScopePrivate: 'Private address',
  exitScopeGlobal: 'Global unicast address',
  exitScopeOther: 'Other address',
  exitBoundary:
    'Reports refresh every 30 seconds and expire after 90 seconds. TCP tunnel observations show the source address class before NAT. They do not establish the public IP, model relay exit or current connectivity.',
  exitTime: 'Last opened',
};
