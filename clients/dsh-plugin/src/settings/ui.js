// @ts-nocheck
/**
 * Settings UI primitives for Auriga native settings.
 * @param {any} React
 */
import { createSettingsIcons } from './icons.js';

// Both cloud surfaces use the same closed set. Never render a server error.
const networkIssueLabels = new Map([
  ['grant_pending', ['等待访问授权', 'Waiting for access grant']],
  ['ledger_locked', ['账本被占用', 'Ledger in use']],
  ['ledger_missing', ['缺少原账本', 'Original ledger missing']],
  ['denied', ['授权失败', 'Access denied']],
  ['configuration', ['配置不可用', 'Configuration unavailable']],
  ['registration', ['节点注册失败', 'Registration failed']],
  ['trust', ['信任材料不可用', 'Trust data unavailable']],
  ['controls', ['信任控制信息不可用', 'Trust controls unavailable']],
  ['keys', ['密钥集不可用', 'Key set unavailable']],
  ['announcement', ['密钥公告不可用', 'Key announcement unavailable']],
  ['ticket', ['连接票据不可用', 'Ticket unavailable']],
  ['transport', ['连接失败', 'Connection failed']],
  ['handshake', ['握手失败', 'Handshake failed']],
]);
export function cloudNetworkIssueLabel(shell, locale) {
  if (!shell?.cloudWorker || shell.statusStale || shell.network?.connected)
    return '';
  return (
    networkIssueLabels.get(shell.network?.cloudIssue)?.[
      locale?.startsWith('zh') ? 0 : 1
    ] ?? ''
  );
}

const platformLabels = {
  automaticPlatformLink: [
    '正在自动连接平台…',
    'Connecting to the platform automatically…',
  ],
  connectionUnknown: ['连接状态待确认', 'Connection status unknown'],
  platformUnconfigured: ['未配置平台地址', 'Platform address not configured'],
  platformVerification: ['等待完成平台验证', 'Platform verification required'],
  platformConnecting: [
    '正在连接并验证平台身份…',
    'Connecting and verifying platform identity…',
  ],
  platformDisabled: [
    '平台访问已停用，请联系团队管理员',
    'Access disabled; contact your team administrator',
  ],
  platformRejected: [
    '平台拒绝登录，请联系管理员核对客户端配置',
    'Sign-in rejected; ask your administrator to check the client configuration',
  ],
  platformProofDenied: [
    '平台无法验证本机身份。请重试，若仍失败请管理员核对身份配置',
    'Local identity could not be verified. Retry, then ask an administrator to check the identity configuration if it persists',
  ],
  platformClockSkew: [
    '本机系统时间与云平台时间偏差过大，请同步系统时间后重试',
    'Device clock is too far out of sync with the platform; sync your system time and retry',
  ],
  platformDenied: [
    '身份验证失败，请检查登录信息后重试',
    'Verification failed; check your sign-in details and retry',
  ],
  platformReauth: ['需要重新验证平台身份', 'Platform sign-in required again'],
  platformLimited: [
    '平台请求过于频繁，请稍后再试',
    'Too many platform requests; try later',
  ],
  recovering: [
    '平台暂不可达，正在恢复已有连接',
    'Platform temporarily unavailable; recovering the existing connection',
  ],
  platformUnreachable: [
    '平台暂不可达，尚未完成连接',
    'Platform temporarily unavailable; connection not established',
  ],
  platformConnected: ['已连接', 'Connected'],
  platformSignedIn: [
    '已保留平台身份，连接未就绪',
    'Platform identity retained; connection not ready',
  ],
  platformAwaiting: [
    '本地已登录，等待连接云平台',
    'Signed in locally; waiting for a platform connection',
  ],
  proofRetry: [
    '平台暂不可达，将自动重试身份验证',
    'Platform temporarily unavailable; verification will retry automatically',
  ],
  proofBackoff: [
    '平台请求过于频繁，稍后将自动重试身份验证',
    'Platform rate limit reached; verification will retry automatically after a delay',
  ],
  platformDisconnected: ['未连接', 'Disconnected'],
};
export const platformConnectionLabel = (key, locale) =>
  platformLabels[key][locale?.startsWith('zh') ? 0 : 1];

// Presentation only: a local login is not a platform authorization. In particular,
// `recovering` alone does not imply that a refresh credential exists.
export function platformConnectionView(shell, localSignedIn) {
  if (!shell || shell.statusStale)
    return { label: 'connectionUnknown', action: 'refresh' };
  if (shell.configured === false)
    return { label: 'platformUnconfigured', action: 'configure' };
  if (
    shell.automaticPlatformLink &&
    shell.brokerAvailable !== false &&
    shell.platform !== 'unreachable' &&
    shell.inlineLogin?.step?.type !== 'form'
  )
    return { label: 'automaticPlatformLink', action: null };
  if (shell.platform === 'authenticating' && shell.brokerAvailable !== false) {
    const form = shell.inlineLogin?.step?.type === 'form';
    return {
      label: form ? 'platformVerification' : 'platformConnecting',
      action: form ? 'verify' : null,
    };
  }
  if (
    ['source_disabled', 'admin_disabled', 'member_disabled'].includes(
      shell.reason,
    )
  )
    return { label: 'platformDisabled', action: null };
  const localRetry = localSignedIn || shell.canRetryLocalUac === true;
  const loginAction = localRetry ? 'retry_local_uac' : 'login';
  if (shell.reason === 'platform_rejected')
    return { label: 'platformRejected', action: null };
  if (shell.platform === 'unreachable' && shell.localUacProof === true)
    return {
      label: shell.reason === 'rate_limited' ? 'proofBackoff' : 'proofRetry',
      action: null,
    };
  if (shell.loginError?.code === 'clock_skew')
    return { label: 'platformClockSkew', action: loginAction };
  if (
    [
      'iam.uac_proof_subject_required',
      'iam.uac_proof_rejected',
      'iam.uac_proof_provider_required',
    ].includes(shell.loginError?.code)
  )
    return { label: 'platformProofDenied', action: loginAction };
  if (shell.reason === 'login_denied')
    return { label: 'platformDenied', action: loginAction };
  if (
    ['revoked', 'reauth_required'].includes(shell.platform) ||
    shell.models?.reauthenticationRequired
  )
    return { label: 'platformReauth', action: loginAction };
  const resident = shell.loggedIn || shell.resumeAvailable === true;
  if (shell.reason === 'rate_limited')
    return { label: 'platformLimited', action: null };
  if (
    shell.recovering ||
    shell.brokerAvailable === false ||
    shell.platform === 'unreachable' ||
    (shell.resumeAvailable && !shell.loggedIn)
  )
    return {
      label: resident ? 'recovering' : 'platformUnreachable',
      action: resident
        ? 'reconnect'
        : localRetry
          ? 'retry_local_uac'
          : 'refresh',
    };
  if (shell.loggedIn && shell.connected)
    return { label: 'platformConnected', action: null };
  if (resident) return { label: 'platformSignedIn', action: 'reconnect' };
  return {
    label: localSignedIn ? 'platformAwaiting' : 'platformDisconnected',
    action: loginAction,
  };
}

export function createSettingsUI(React) {
  const h = React.createElement;
  const icons = createSettingsIcons(h);

  function childList(children) {
    if (children == null || children === false) return [];
    return Array.isArray(children) ? children.flat(Infinity) : [children];
  }

  function SettingsLayout({ nav, children, notice }) {
    return h(
      'div',
      { className: 'auriga-settings-shell' },
      nav,
      h(
        'div',
        { className: 'auriga-settings-main' },
        h(
          'div',
          { className: 'auriga-settings-main-inner' },
          ...childList(children),
        ),
        notice
          ? h(
              'p',
              {
                className: 'auriga-settings-notice',
                role: 'status',
                'aria-live': 'polite',
              },
              notice,
            )
          : null,
      ),
    );
  }

  function SettingsNavigation({ groups, value, onChange, label }) {
    const [filter, setFilter] = React.useState('');
    const q = filter.trim().toLowerCase();
    const visibleGroups = q
      ? groups
          .map((group) => {
            const groupMatch = String(group.label || '')
              .toLowerCase()
              .includes(q);
            const items = groupMatch
              ? group.items
              : group.items.filter((item) =>
                  String(item.label || '')
                    .toLowerCase()
                    .includes(q),
                );
            return items.length ? { ...group, items } : null;
          })
          .filter(Boolean)
      : groups;
    return h(
      'nav',
      { className: 'auriga-settings-nav', 'aria-label': label },
      h('input', {
        type: 'search',
        className: 'auriga-settings-search',
        value: filter,
        placeholder: /^zh/i.test(
          globalThis.document?.documentElement?.lang ||
            globalThis.navigator?.language ||
            'zh',
        )
          ? '筛选设置…'
          : 'Filter settings…',
        'aria-label': 'Filter settings',
        onChange: (event) => setFilter(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Escape' && filter) {
            event.stopPropagation();
            setFilter('');
          }
        },
      }),
      ...visibleGroups.map((group) =>
        h(
          'div',
          { key: group.id, className: 'auriga-settings-nav-group' },
          h(
            'div',
            { className: 'auriga-settings-nav-group-label' },
            group.label,
          ),
          ...group.items.map((item) => {
            const Icon = item.icon ? icons[item.icon] : null;
            return h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: 'auriga-settings-nav-item',
                'aria-current': value === item.id ? 'page' : undefined,
                onClick: () => onChange(item.id),
              },
              Icon
                ? h(Icon, { size: 16, className: 'auriga-settings-nav-icon' })
                : null,
              h('span', { className: 'auriga-settings-nav-label' }, item.label),
            );
          }),
        ),
      ),
    );
  }

  function SettingsPanel({ id, active, 'aria-label': ariaLabel, children }) {
    return h(
      'section',
      {
        className: 'auriga-settings-panel',
        'data-settings-panel': id,
        'aria-label': ariaLabel,
        hidden: !active || undefined,
      },
      ...childList(children),
    );
  }

  function SettingsPageTitle({ children }) {
    return h('h2', { className: 'auriga-settings-page-title' }, children);
  }

  function SettingsSection({
    title,
    description,
    children,
    'aria-label': ariaLabel,
  }) {
    return h(
      'section',
      {
        className: 'auriga-settings-section',
        'aria-label': ariaLabel,
      },
      title
        ? h('h3', { className: 'auriga-settings-section-title' }, title)
        : null,
      description
        ? h('p', { className: 'auriga-settings-section-desc' }, description)
        : null,
      h(
        'div',
        { className: 'auriga-settings-section-body' },
        ...childList(children),
      ),
    );
  }

  function SettingRow({
    icon,
    label,
    description,
    control,
    status,
    action,
    stack = false,
  }) {
    const Icon = icon ? icons[icon] : null;
    const isStatus = status !== undefined || action !== undefined;
    return h(
      'div',
      {
        className:
          'auriga-setting-row' +
          (stack ? ' auriga-setting-row-stack' : '') +
          (Icon ? ' has-icon' : '') +
          (isStatus ? ' is-status' : ''),
      },
      h(
        'div',
        { className: 'auriga-setting-row-meta' },
        Icon
          ? h(Icon, { size: 16, className: 'auriga-setting-row-icon' })
          : null,
        h(
          'div',
          { className: 'auriga-setting-row-copy' },
          label
            ? h('div', { className: 'auriga-setting-row-label' }, label)
            : null,
          description
            ? h('div', { className: 'auriga-setting-row-desc' }, description)
            : null,
        ),
      ),
      isStatus
        ? h('div', { className: 'auriga-setting-row-status' }, status || null)
        : null,
      isStatus
        ? h(
            'div',
            { className: 'auriga-setting-row-action' },
            action ||
              h('span', {
                className: 'auriga-setting-row-action-slot',
                'aria-hidden': true,
              }),
          )
        : control
          ? h('div', { className: 'auriga-setting-row-control' }, control)
          : null,
    );
  }

  function SettingSwitch({
    checked,
    disabled,
    onChange,
    'aria-label': ariaLabel,
  }) {
    return h('button', {
      type: 'button',
      role: 'switch',
      className: 'auriga-setting-switch',
      'aria-checked': checked ? 'true' : 'false',
      'aria-label': ariaLabel,
      disabled: disabled || undefined,
      onClick: () => {
        if (!disabled) onChange(!checked);
      },
    });
  }

  function SettingSelect({
    value,
    options,
    disabled,
    onChange,
    rich = false,
    'aria-label': ariaLabel,
  }) {
    const [open, setOpen] = React.useState(false);
    const Check = icons.Check;
    const selected =
      options.find((/** @type {any} */ o) => o.value === value) ?? options[0];
    React.useEffect(() => {
      if (!open) return;
      const close = () => setOpen(false);
      const timer = setTimeout(() => {
        document.addEventListener('click', close);
      }, 0);
      return () => {
        clearTimeout(timer);
        document.removeEventListener('click', close);
      };
    }, [open]);
    return h(
      'div',
      {
        className:
          'auriga-setting-select' +
          (open ? ' is-open' : '') +
          (rich ? ' is-rich' : ''),
      },
      h(
        'button',
        {
          type: 'button',
          className: 'auriga-setting-select-trigger',
          'aria-label': ariaLabel,
          'aria-haspopup': 'listbox',
          'aria-expanded': open,
          disabled: disabled || undefined,
          onClick: (/** @type {any} */ event) => {
            event.stopPropagation();
            if (!disabled) setOpen((v) => !v);
          },
        },
        selected?.label ?? '',
        h(
          'span',
          { className: 'auriga-setting-select-chevron', 'aria-hidden': true },
          '▾',
        ),
      ),
      open &&
        h(
          'div',
          { className: 'auriga-setting-select-menu', role: 'listbox' },
          ...options.map((/** @type {any} */ option) => {
            const active = option.value === value;
            return h(
              'button',
              {
                key: option.value,
                type: 'button',
                role: 'option',
                className:
                  'auriga-setting-select-option' +
                  (rich ? ' is-rich' : '') +
                  (active ? ' is-selected' : ''),
                'aria-selected': active,
                onClick: (/** @type {any} */ event) => {
                  event.stopPropagation();
                  setOpen(false);
                  if (option.value !== value) onChange(option.value);
                },
              },
              rich
                ? h(
                    'span',
                    { className: 'auriga-setting-select-option-copy' },
                    h(
                      'span',
                      { className: 'auriga-setting-select-option-label' },
                      option.label,
                    ),
                    option.description
                      ? h(
                          'span',
                          {
                            className: 'auriga-setting-select-option-desc',
                          },
                          option.description,
                        )
                      : null,
                  )
                : option.label,
              rich && active && Check
                ? h(Check, {
                    size: 14,
                    className: 'auriga-setting-select-check',
                  })
                : null,
            );
          }),
        ),
    );
  }

  function SettingInput(props) {
    const { multiline, rows = 3, className, ...rest } = props;
    if (multiline) {
      return h('textarea', {
        className:
          'auriga-setting-input auriga-setting-textarea ' + (className || ''),
        rows,
        ...rest,
      });
    }
    return h('input', {
      className: 'auriga-setting-input ' + (className || ''),
      ...rest,
    });
  }

  /**
   * Custom file picker that still uses a native hidden file input.
   * @param {{accept?:string,disabled?:boolean,file?:File|null,placeholder?:string,clearLabel?:string,onChange:(file:File|null)=>void,'aria-label'?:string}} props
   */
  function SettingFilePicker({
    accept,
    disabled,
    file = null,
    placeholder = '',
    clearLabel = 'Clear',
    onChange,
    'aria-label': ariaLabel,
  }) {
    const inputRef =
      typeof React.useRef === 'function'
        ? React.useRef(null)
        : { current: null };
    const Clear = icons.X;
    return h(
      'div',
      {
        className:
          'auriga-setting-filepicker' + (disabled ? ' is-disabled' : ''),
      },
      h('input', {
        ref: inputRef,
        type: 'file',
        className: 'auriga-setting-filepicker-input',
        accept,
        disabled: !!disabled,
        'aria-label': ariaLabel,
        onChange: (/** @type {any} */ event) => {
          const next = event.target.files?.[0] ?? null;
          const result = onChange(next);
          event.target.value = '';
          return result;
        },
      }),
      h(
        'button',
        {
          type: 'button',
          className: 'auriga-setting-filepicker-trigger',
          disabled: !!disabled,
          onClick: () => {
            if (!disabled) inputRef.current?.click?.();
          },
        },
        file
          ? h(
              'span',
              { className: 'auriga-setting-filepicker-name' },
              file.name || file.fileName || placeholder,
            )
          : h(
              'span',
              { className: 'auriga-setting-filepicker-placeholder' },
              placeholder,
            ),
      ),
      file
        ? h(
            'button',
            {
              type: 'button',
              className: 'auriga-setting-filepicker-clear',
              'aria-label': clearLabel,
              title: clearLabel,
              disabled: !!disabled,
              onClick: () => onChange(null),
            },
            Clear ? h(Clear, { size: 14 }) : '×',
          )
        : null,
    );
  }

  function SettingAction({
    children,
    onClick,
    disabled,
    primary = false,
    danger = false,
    quiet = false,
    compact = false,
    icon,
    type = 'button',
  }) {
    const Icon = icon ? icons[icon] : null;
    return h(
      'button',
      {
        type,
        className:
          'auriga-setting-action' +
          (primary ? ' is-primary' : '') +
          (danger ? ' is-danger' : '') +
          (quiet ? ' is-quiet' : '') +
          (compact ? ' is-compact' : '') +
          (Icon ? ' has-icon' : ''),
        disabled: !!disabled,
        onClick,
      },
      ...(Icon
        ? [
            h(Icon, {
              size: 14,
              className: 'auriga-setting-action-icon',
            }),
            children,
          ]
        : [children]),
    );
  }

  function SettingIconButton({
    icon = 'RefreshCw',
    onClick,
    disabled,
    busy = false,
    success = false,
    label,
  }) {
    const Icon = icons[success ? 'Check' : icon];
    return h(
      'button',
      {
        type: 'button',
        className:
          'auriga-setting-icon-btn' +
          (busy ? ' is-busy' : '') +
          (success ? ' is-success' : ''),
        'aria-label': label,
        title: label,
        disabled: !!disabled,
        onClick,
      },
      Icon ? h(Icon, { size: 14 }) : null,
    );
  }

  /**
   * @param {{ tone?: 'success'|'processing'|'idle'|'error'|'warn', label: any, trailing?: any }} props
   */
  function StatusIndicator({ tone = 'idle', label, trailing }) {
    return h(
      'div',
      {
        className: 'auriga-status-indicator is-' + tone,
        role: 'status',
      },
      h('span', {
        className: 'auriga-status-indicator-dot',
        'aria-hidden': true,
      }),
      h('span', { className: 'auriga-status-indicator-label' }, label),
      trailing || null,
    );
  }

  function SettingStatus({ children, tone = 'default' }) {
    return h(
      'p',
      {
        className:
          'auriga-setting-status' + (tone !== 'default' ? ' is-' + tone : ''),
        role: tone === 'error' ? 'alert' : 'status',
      },
      children,
    );
  }

  function SettingReadonly({
    label,
    value,
    status,
    onCopy,
    copyLabel,
    muted = false,
    copied = false,
    copySlot = false,
  }) {
    const showCopy = copySlot || typeof onCopy === 'function';
    return h(
      'div',
      {
        className:
          'auriga-setting-row is-readonly' + (showCopy ? ' has-copy' : ''),
      },
      h('span', { className: 'auriga-setting-row-label' }, label),
      h(
        'div',
        { className: 'auriga-setting-readonly-value-wrap' },
        status ||
          h(
            'span',
            {
              className:
                'auriga-setting-readonly-value' + (muted ? ' is-muted' : ''),
            },
            value,
          ),
      ),
      showCopy
        ? typeof onCopy === 'function'
          ? h(SettingIconButton, {
              icon: 'Copy',
              success: !!copied,
              label: copyLabel || 'Copy',
              onClick: onCopy,
            })
          : h('span', {
              className: 'auriga-setting-row-action-slot is-icon',
              'aria-hidden': true,
            })
        : null,
    );
  }

  function AccountCard({ initials, title, empNo, refresh, children }) {
    return h(
      'section',
      {
        className: 'auriga-account-card',
        'aria-label': 'Auriga DSH status',
      },
      h(
        'div',
        { className: 'auriga-account-card-header' },
        h(
          'div',
          { className: 'auriga-account-card-profile' },
          h(
            'div',
            { className: 'auriga-account-avatar', 'aria-hidden': true },
            initials,
          ),
          h(
            'div',
            { className: 'auriga-account-card-identity' },
            h('span', { className: 'auriga-account-card-name' }, title),
            empNo
              ? h('span', { className: 'auriga-account-card-empno' }, empNo)
              : null,
          ),
        ),
        refresh
          ? h('div', { className: 'auriga-account-card-refresh' }, refresh)
          : null,
      ),
      children
        ? h(
            'div',
            { className: 'auriga-account-card-status' },
            ...childList(children),
          )
        : null,
    );
  }

  function PlatformCard({ title, status, children, notice, actions }) {
    const Cloud = icons.Cloud;
    return h(
      'section',
      {
        className: 'auriga-platform-card',
        'aria-label': title,
      },
      h(
        'div',
        { className: 'auriga-platform-card-header' },
        h(
          'div',
          { className: 'auriga-platform-card-brand' },
          h(Cloud, { size: 18, className: 'auriga-platform-card-icon' }),
          h('span', { className: 'auriga-platform-card-title' }, title),
        ),
        status || null,
      ),
      h(
        'div',
        { className: 'auriga-platform-card-body' },
        ...childList(children),
      ),
      notice || null,
      actions
        ? h(
            'div',
            { className: 'auriga-platform-card-actions' },
            ...childList(actions),
          )
        : null,
    );
  }

  function PlatformAddressField({ icon = 'Link2', children }) {
    const Icon = icons[icon];
    return h(
      'div',
      { className: 'auriga-platform-address' },
      Icon
        ? h(Icon, {
            size: 16,
            className: 'auriga-platform-address-icon',
          })
        : null,
      children,
    );
  }

  /**
   * Desktop update summary: brand mark + version + primary action.
   * @param {{title:any,version?:any,action?:any,children?:any,'aria-label'?:string}} props
   */
  function DesktopSummaryCard({
    title,
    version,
    action,
    children,
    'aria-label': ariaLabel,
  }) {
    const Mark = icons.AurigaMark;
    return h(
      'section',
      {
        className: 'auriga-desktop-summary-card',
        'aria-label': ariaLabel || title,
      },
      h(
        'div',
        { className: 'auriga-desktop-summary-header' },
        h(
          'div',
          { className: 'auriga-desktop-summary-brand' },
          h(Mark, {
            size: 48,
            className: 'auriga-desktop-summary-logo',
          }),
          h(
            'div',
            { className: 'auriga-desktop-summary-copy' },
            h('div', { className: 'auriga-desktop-summary-title' }, title),
            version
              ? h(
                  'div',
                  { className: 'auriga-desktop-summary-version' },
                  version,
                )
              : null,
          ),
        ),
        action
          ? h('div', { className: 'auriga-desktop-summary-action' }, action)
          : null,
      ),
      children
        ? h(
            'div',
            { className: 'auriga-desktop-summary-body' },
            ...childList(children),
          )
        : null,
    );
  }

  /**
   * Lightweight settings card shared by proxy / platform-style pages.
   * @param {{icon?:string,title:any,status?:any,description?:any,children?:any,notice?:any,footer?:any,actions?:any,'aria-label'?:string}} props
   */
  function SettingsCard({
    icon,
    title,
    status,
    description,
    children,
    notice,
    footer,
    actions,
    'aria-label': ariaLabel,
  }) {
    const Icon = icon ? icons[icon] : null;
    const hasFooter = footer != null || actions != null;
    return h(
      'section',
      {
        className: 'auriga-settings-card',
        ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
      },
      h(
        'div',
        { className: 'auriga-settings-card-header' },
        h(
          'div',
          { className: 'auriga-settings-card-brand' },
          Icon
            ? h(Icon, { size: 18, className: 'auriga-settings-card-icon' })
            : null,
          h(
            'div',
            { className: 'auriga-settings-card-copy' },
            h('span', { className: 'auriga-settings-card-title' }, title),
            description
              ? h('p', { className: 'auriga-settings-card-desc' }, description)
              : null,
          ),
        ),
        status || null,
      ),
      children
        ? h(
            'div',
            { className: 'auriga-settings-card-body' },
            ...childList(children),
          )
        : null,
      notice || null,
      hasFooter
        ? h(
            'div',
            { className: 'auriga-settings-card-footer' },
            h(
              'div',
              { className: 'auriga-settings-card-footer-left' },
              footer || null,
            ),
            actions
              ? h(
                  'div',
                  { className: 'auriga-settings-card-actions' },
                  ...childList(actions),
                )
              : null,
          )
        : null,
    );
  }

  return {
    SettingsLayout,
    SettingsNavigation,
    SettingsPanel,
    SettingsPageTitle,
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
    icons,
  };
}

export const SETTINGS_CATEGORY_KEY = 'auriga.settings.category';

export function readSettingsCategory(fallback = 'account') {
  try {
    const value = sessionStorage.getItem(SETTINGS_CATEGORY_KEY);
    return value || fallback;
  } catch {
    return fallback;
  }
}

export function writeSettingsCategory(id) {
  try {
    sessionStorage.setItem(SETTINGS_CATEGORY_KEY, id);
  } catch {
    /* private mode */
  }
}
