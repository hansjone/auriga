import { afterEach, expect, it, vi } from 'vitest';
import { AurigaTeamPanel } from '../src/TeamPanel';
import {
  ResourceDiagnosticError,
  resourceErrorMessage,
  resourceResponseError,
} from '../src/resource-diagnostics';
it('rejects inherited diagnostic reasons and untrusted trace content', async () => {
  const error = new ResourceDiagnosticError('toString', 'private content');
  expect(resourceErrorMessage(error, false)).toContain('操作未完成');
  expect(resourceErrorMessage(error, false)).not.toContain('private content');
  expect(
    (
      await resourceResponseError(
        Response.json(
          { code: 'toString', reason: '__proto__' },
          { status: 500 },
        ),
      )
    ).reason,
  ).toBe('internal_error');
});
const packageId = '019a0000-0000-7000-8000-000000000002',
  versionId = '019a0000-0000-7000-8000-000000000004';
const identity = {
  tenantId: '019a0000-0000-7000-8000-000000000001',
  packageId,
  versionId,
  kind: 'skill',
  version: '1.0.0',
  manifestDigest: 'sha256:' + 'a'.repeat(64),
};
const row = {
  clientId: '019a0000-0000-7000-8000-000000000011',
  installationRevision: 1,
  selectionRevision: 7,
  generation: 9,
  state: 'applying',
  resource: {
    identity,
    enabled: true,
    envelope: { statement: { name: 'example' } },
  },
};
if (!customElements.get('auriga-test-skills'))
  customElements.define('auriga-test-skills', AurigaTeamPanel);
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each([
  ['zh-CN', '技能', '当前账号或设备没有资源访问权限', '刷新凭据', '联系管理员'],
  [
    'en',
    'Skills',
    'Your account or device is not authorized for resources',
    'Refresh sign-in',
    'ask an admin',
  ],
])(
  'explains resource authorization failures and recovery in %s',
  async (locale, tab, reason, refresh, administrator) => {
    const panel = document.createElement(
      'auriga-test-skills',
    ) as AurigaTeamPanel;
    panel.context = {
      mode: 'connect',
      protocol: 1,
      locale,
      fetch: vi.fn(async (path: string) =>
        path.startsWith('catalog/')
          ? Response.json({}, { status: 403 })
          : Response.json({ items: [] }),
      ),
    };
    document.body.append(panel);
    await settle();
    click(panel, tab);
    await vi.waitFor(() => {
      expect(panel.shadowRoot!.textContent).toContain(reason);
      expect(panel.shadowRoot!.textContent).toContain(refresh);
      expect(panel.shadowRoot!.textContent).toContain(administrator);
    });
  },
);

it('offers a next step for empty skill markets and installations', async () => {
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'en',
    fetch: vi.fn(async (path: string) =>
      Response.json(
        path.startsWith('catalog/packages?')
          ? { items: [], total: 0 }
          : { items: [] },
      ),
    ),
  };
  document.body.append(panel);
  await settle();
  click(panel, 'Skills');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain(
      'Ask an administrator to publish',
    ),
  );
  click(panel, 'My resources');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('No installed skills.'),
  );
});
async function settle() {
  for (let n = 0; n < 8; n++) await Promise.resolve();
}
it('renders market cards without rescanning the installation inventory', async () => {
  const { SkillPanel } = await import('../src/SkillPanel');
  const packages = Array.from({ length: 12 }, (_, i) => ({
    id: `market-${i}`,
    name: `Market ${i}`,
    kind: 'skill',
  }));
  let reads = 0;
  const items = Array.from({ length: 500 }, (_, i) => ({
    ...row,
    resource: {
      ...row.resource,
      installationMode: i === 498 ? 'required' : 'default',
      identity: {
        ...identity,
        get packageId() {
          reads++;
          return i >= 498 ? packages[0].id : `other-${i}`;
        },
      },
    },
  }));
  let inventory = items;
  const root = document.createElement('div');
  const panel = new SkillPanel(
    root,
    {
      mode: 'connect',
      protocol: 1,
      locale: 'en',
      fetch: async (path: string) => {
        if (path === 'catalog/installations') {
          const response = Response.json({});
          vi.spyOn(response, 'json').mockResolvedValue({ items: inventory });
          return response;
        }
        return Response.json({ items: packages, total: packages.length });
      },
    },
    false,
  );
  try {
    const firstCard = () => root.querySelector('[data-package-id="market-0"]');
    await vi.waitFor(() =>
      expect(firstCard()?.textContent).toContain('required'),
    );
    expect(root.querySelectorAll('article.resource-card')).toHaveLength(12);
    expect(reads).toBeLessThanOrEqual(items.length);
    reads = 0;
    panel.render();
    expect(reads).toBe(0);
    inventory = [];
    clickRefresh(root);
    await vi.waitFor(() =>
      expect(firstCard()?.textContent).not.toContain('required'),
    );
    expect(firstCard()).not.toBeNull();
  } finally {
    panel.dispose();
  }
});

it.each([false, true])(
  'keeps failed installation capability unknown (mine=%s)',
  async (mine) => {
    const root = document.createElement('div');
    document.body.append(root);
    let available: boolean | undefined = false;
    let failed = true;
    const { SkillPanel } = await import('../src/SkillPanel');
    const panel = new SkillPanel(
      root,
      {
        mode: 'connect',
        protocol: 1,
        locale: 'en',
        fetch: async (path: string) => {
          if (path === 'catalog/installations' && failed)
            return Response.json(
              { code: 'common.validation_failed', reason: 'validation_failed' },
              { status: 400 },
            );
          return Response.json({
            items: [],
            ...(path.startsWith('catalog/packages?') ? { total: 0 } : {}),
            ...(available === undefined ? {} : { sharedAvailable: available }),
          });
        },
      },
      mine,
    );
    try {
      await vi.waitFor(() => expect(root.textContent).toContain('invalid'));
      expect(root.textContent).not.toContain('trusted guardian');
      failed = false;
      clickRefresh(root);
      await vi.waitFor(() =>
        expect(root.textContent).toContain('trusted guardian'),
      );
      failed = true;
      clickRefresh(root);
      await vi.waitFor(() => expect(root.textContent).toContain('invalid'));
      expect(root.textContent).not.toContain('trusted guardian');
      failed = false;
      available = undefined;
      clickRefresh(root);
      await vi.waitFor(() => expect(root.textContent).not.toContain('invalid'));
      expect(root.textContent).not.toContain('trusted guardian');
    } finally {
      panel.dispose();
    }
  },
);
function click(panel: AurigaTeamPanel, label: string) {
  if (label === 'Skills' || label === '技能')
    panel
      .shadowRoot!.querySelector<HTMLButtonElement>('[data-menu="kind"]>button')
      ?.click();
  const button = [...panel.shadowRoot!.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  );
  expect(button, label).toBeTruthy();
  button!.click();
}
function clickRefresh(root: HTMLElement) {
  const button =
    root.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]') ||
    [...root.querySelectorAll('button')].find(
      (b) => b.textContent === 'Refresh',
    );
  expect(button, 'Refresh').toBeTruthy();
  button!.click();
}
it('separates Skill reads from legacy plugin APIs, installs the selected exact version and keeps 202 distinct from applied', async () => {
  let installed = false;
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('/api/resource/v1/packages'))
      return Response.json({ items: [] });
    if (path.startsWith('catalog/packages?') && path.includes('kind=skill'))
      return Response.json({
        items: [
          {
            id: packageId,
            kind: 'skill',
            name: 'example',
            defaultVersionId: versionId,
          },
        ],
        total: 1,
      });
    if (path.startsWith('catalog/packages?'))
      return Response.json({ items: [], total: 0 });
    if (path === `catalog/packages/${packageId}/versions/${versionId}`)
      return Response.json({
        id: versionId,
        packageId,
        kind: 'skill',
        version: '1.0.0',
        state: 'published',
        manifest: { description: '<img src=x onerror=alert(1)>' },
      });
    if (path === `catalog/packages/${packageId}/versions?limit=200`)
      return Response.json({
        items: [
          {
            id: versionId,
            packageId,
            kind: 'skill',
            version: '1.0.0',
            state: 'published',
            manifest: { description: '<img src=x onerror=alert(1)>' },
          },
        ],
      });
    if (path === 'catalog/installations')
      return Response.json({ items: installed ? [row] : [] });
    if (path === 'catalog/actions') {
      expect(new Headers(init?.headers).get('x-auriga-catalog')).toBe('1');
      const input = JSON.parse(String(init?.body));
      expect(input).toMatchObject({
        packageId,
        versionId,
        revision: 0,
        action: 'install',
      });
      expect(input.clientId).toBeUndefined();
      installed = true;
      return Response.json(
        { accepted: true, installation: row },
        { status: 202 },
      );
    }
    throw new Error('unexpected ' + path);
  });
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = { mode: 'connect', protocol: 1, locale: 'zh-CN', fetch };
  document.body.append(panel);
  await settle();
  click(panel, '技能');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('<img src=x'),
  );
  const legacyCount = fetch.mock.calls.filter(([p]) =>
    p.startsWith('/api/'),
  ).length;
  expect(panel.shadowRoot!.querySelector('img')).toBeNull();
  click(panel, '安装');
  await vi.waitFor(() =>
    expect(
      panel.shadowRoot!.querySelector('.resource-card')?.textContent,
    ).toContain('正在安装技能…'),
  );
  await settle();
  expect(panel.shadowRoot!.querySelector('.resource-read-notice')).toBeNull();
  expect(panel.shadowRoot!.textContent).not.toContain('关闭或卸载后');
  expect(panel.shadowRoot!.textContent).not.toContain('applied');
  click(panel, '我的资源');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('正在应用'),
  );
  expect(fetch.mock.calls.filter(([p]) => p.startsWith('/api/'))).toHaveLength(
    legacyCount,
  );
});
it.each([
  ['pending', '等待确认重启', '重启会断开当前会话'],
  ['deferred', '待重启生效', '重启会断开当前会话'],
])(
  'shows the %s restart choice without claiming activation',
  async (activationRestart, badge, hint) => {
    const { SkillPanel } = await import('../src/SkillPanel');
    const root = document.createElement('div');
    const panel = new SkillPanel(
      root,
      {
        locale: 'zh-CN',
        fetch: async () =>
          Response.json({
            items: [
              {
                ...row,
                activationRestart,
                activationRestartRequestId: packageId,
              },
            ],
          }),
      },
      true,
    );
    try {
      await vi.waitFor(() => expect(root.textContent).toContain(badge));
      expect(root.textContent).toContain(hint);
      expect(root.textContent).toContain('立即重启 DSH');
      expect(root.textContent?.includes('稍后重启')).toBe(
        activationRestart === 'pending',
      );
      expect(root.textContent).not.toContain('已生效');
      expect(root.textContent).not.toContain('共享目录正在被占用');
    } finally {
      panel.dispose();
    }
  },
);
it('can defer and later request a restart from the English resource panel', async () => {
  const { SkillPanel } = await import('../src/SkillPanel');
  const root = document.createElement('div');
  let activationRestart = 'pending';
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/skill-restart') {
      if (JSON.parse(String(init?.body)).decision === 'later')
        activationRestart = 'deferred';
      return Response.json({ accepted: true }, { status: 202 });
    }
    return Response.json({
      items: [
        { ...row, activationRestart, activationRestartRequestId: packageId },
      ],
    });
  });
  const panel = new SkillPanel(root, { locale: 'en', fetch }, true);
  const clickChoice = (label: string) => {
    root.querySelectorAll('button').forEach((button) => {
      if (button.textContent === label) button.click();
    });
  };
  try {
    await vi.waitFor(() =>
      expect(root.textContent).toContain('Awaiting restart confirmation'),
    );
    expect(
      fetch.mock.calls.every(([path]) => path !== 'catalog/skill-restart'),
    ).toBe(true);
    clickChoice('Restart later');
    await vi.waitFor(() =>
      expect(root.textContent).toContain('Restart deferred'),
    );
    clickChoice('Restart DSH now');
    await vi.waitFor(() =>
      expect(root.textContent).toContain('DSH restart requested.'),
    );
    expect(
      fetch.mock.calls
        .filter(([path]) => path === 'catalog/skill-restart')
        .map(([, init]) => JSON.parse(String(init?.body))),
    ).toEqual([
      { decision: 'later', requestId: packageId },
      { decision: 'restart', requestId: packageId },
    ]);
  } finally {
    panel.dispose();
  }
});

it('shows the restart action after enabling a shared skill without reloading or repeating the write', async () => {
  const { SkillPanel } = await import('../src/SkillPanel');
  const { DesktopCatalog } = await import('../src/desktop-catalog');
  vi.useFakeTimers();
  let accepted = false;
  let noticeReady = false;
  const scope = { ownerId: 'member' };
  const root = document.createElement('div');
  const fetch = vi.fn(async (path: string) => {
    if (path === 'catalog/actions') {
      accepted = true;
      return Response.json({ installation: row }, { status: 202 });
    }
    if (path === 'catalog/installations') {
      const installation = accepted
        ? noticeReady
          ? {
              ...row,
              activationRestart: 'pending',
              activationRestartRequestId: packageId,
            }
          : row
        : { ...row, state: 'disabled' };
      return Response.json({
        identity: { ownerId: 'member', tenantId: 'tenant' },
        items: [installation],
      });
    }
    return Response.json({ items: [], total: 0 });
  });
  const desktop = new DesktopCatalog(fetch, scope);
  const panel = new SkillPanel(
    root,
    { mode: 'connect', locale: 'zh-CN', fetch, catalogSession: scope },
    true,
    'skill',
    desktop,
  );
  try {
    await desktop.refresh();
    await vi.advanceTimersByTimeAsync(0);
    const enable = [...root.querySelectorAll('button')].find(
      (button) => button.textContent === '启用',
    );
    expect(enable?.disabled, root.textContent ?? '').toBe(false);
    enable!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(accepted).toBe(true);
    expect(root.querySelector('.resource-read-notice')).toBeNull();
    expect(root.textContent).not.toContain('立即重启 DSH');
    noticeReady = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(root.querySelector('.resource-card')?.textContent).toContain(
      '立即重启 DSH',
    );
    expect(root.querySelector('.resource-read-notice')).toBeNull();
    const reads = fetch.mock.calls.filter(
      ([path]) => path === 'catalog/installations',
    ).length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(
      fetch.mock.calls.filter(([path]) => path === 'catalog/installations'),
    ).toHaveLength(reads);
    expect(
      fetch.mock.calls.filter(([path]) => path === 'catalog/actions'),
    ).toHaveLength(1);
  } finally {
    panel.dispose();
    desktop.dispose();
    vi.useRealTimers();
  }
});

it('reconciles an applying skill from a fresh post-restart snapshot', async () => {
  const { DesktopCatalog } = await import('../src/desktop-catalog');
  vi.useFakeTimers();
  let reads = 0;
  const fetch = vi.fn(async (path: string) =>
    Response.json(
      path === 'catalog/installations'
        ? {
            identity: { ownerId: 'member', tenantId: 'tenant' },
            items: [{ ...row, state: ++reads === 1 ? 'applying' : 'applied' }],
          }
        : { items: [], total: 0 },
    ),
  );
  const desktop = new DesktopCatalog(fetch, { ownerId: 'member' });
  try {
    await desktop.refresh();
    expect(desktop.snapshot?.installations.items[0].state).toBe('applying');
    await vi.advanceTimersByTimeAsync(1000);
    expect(desktop.snapshot?.installations.items[0].state).toBe('applied');
    await vi.advanceTimersByTimeAsync(5000);
    expect(reads).toBe(2);
  } finally {
    desktop.dispose();
    vi.useRealTimers();
  }
});

it.each(['applied', 'disposed', 'timeout'])(
  'backs off after 30 seconds and stops polling an applying skill on %s',
  async (outcome) => {
    const { DesktopCatalog } = await import('../src/desktop-catalog');
    vi.useFakeTimers();
    let reads = 0;
    let applied = false;
    const desktop = new DesktopCatalog(
      async (path) => {
        if (path !== 'catalog/installations') return Response.json({});
        reads++;
        return Response.json({
          identity: { ownerId: 'member', tenantId: 'tenant' },
          items: [{ ...row, state: applied ? 'applied' : 'applying' }],
        });
      },
      { ownerId: 'member' },
    );
    try {
      await desktop.refreshMine();
      await vi.advanceTimersByTimeAsync(30000);
      expect(reads).toBe(31);
      await vi.advanceTimersByTimeAsync(4999);
      expect(reads).toBe(31);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(32);
      await vi.advanceTimersByTimeAsync(9999);
      expect(reads).toBe(32);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads).toBe(33);
      if (outcome === 'applied') {
        applied = true;
        await vi.advanceTimersByTimeAsync(15000);
        expect(desktop.snapshot?.installations.items[0].state).toBe('applied');
        expect(reads).toBe(34);
      } else if (outcome === 'disposed') {
        desktop.dispose();
      } else {
        await vi.advanceTimersByTimeAsync(255000);
        expect(reads).toBeGreaterThan(33);
      }
      const afterStop = reads;
      await vi.advanceTimersByTimeAsync(60000);
      expect(reads).toBe(afterStop);
    } finally {
      desktop.dispose();
      vi.useRealTimers();
    }
  },
);

it('discards an old identity response after the panel context changes', async () => {
  let resolveOld: (v: Response) => void = () => {};
  const oldFetch = vi.fn(async (path: string) =>
    path.startsWith('/api/')
      ? Response.json({ items: [] })
      : new Promise<Response>((r) => {
          resolveOld = r;
        }),
  );
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = { mode: 'connect', protocol: 1, fetch: oldFetch };
  document.body.append(panel);
  await settle();
  click(panel, '技能');
  await settle();
  const nextFetch = vi.fn(async (path: string) =>
    Response.json({
      items: path.includes('kind=skill')
        ? [{ id: packageId, kind: 'skill', name: 'new-identity' }]
        : [],
      total: path.includes('kind=skill') ? 1 : 0,
    }),
  );
  panel.context = { mode: 'connect', protocol: 1, fetch: nextFetch };
  await settle();
  click(panel, '技能');
  resolveOld(
    Response.json({
      items: [{ id: packageId, kind: 'skill', name: 'old-identity' }],
    }),
  );
  await settle();
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('new-identity'),
  );
  expect(panel.shadowRoot!.textContent).not.toContain('old-identity');
});
it('shows readable Chinese guardian and file-occupation hints, without replacement question marks', async () => {
  const fetch = vi.fn(async (path: string) =>
    Response.json({
      items: [],
      ...(path.startsWith('catalog/packages?') ? { total: 0 } : {}),
      ...(path === 'catalog/installations'
        ? { sharedAvailable: false, pendingRestart: true }
        : {}),
    }),
  );
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = { mode: 'connect', protocol: 1, locale: 'zh-CN', fetch };
  document.body.append(panel);
  await settle();
  click(panel, '技能');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('共享安装暂不可用'),
  );
  expect(panel.shadowRoot!.textContent).toContain('共享目录正在被占用');
  expect(panel.shadowRoot!.textContent).not.toMatch(/\?{3,}/);
});
it('waits for explicit collision confirmation before retrying an exact install', async () => {
  const actions: Record<string, unknown>[] = [];
  const fetch = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'catalog/actions') {
      const input = JSON.parse(String(init?.body));
      actions.push(input);
      return Response.json(
        input.confirmation
          ? { accepted: true, installation: row }
          : {
              confirmationRequired: true,
              confirmation: 'owner-bound-proof',
              conflicts: [{ provider: 'private' }],
            },
      );
    }
    if (path === `catalog/packages/${packageId}/versions/${versionId}`)
      return Response.json({
        id: versionId,
        packageId,
        kind: 'skill',
        state: 'published',
        version: '1.0.0',
        manifest: { description: 'Example' },
      });
    if (path.includes('/versions?'))
      return Response.json({
        items: [
          {
            id: versionId,
            packageId,
            kind: 'skill',
            state: 'published',
            version: '1.0.0',
            manifest: { description: 'Example' },
          },
        ],
      });
    if (path.startsWith('catalog/packages?') && path.includes('kind=skill'))
      return Response.json({
        items: [
          {
            id: packageId,
            kind: 'skill',
            name: 'example',
            defaultVersionId: versionId,
          },
        ],
        total: 1,
      });
    return Response.json({ items: [], total: 0 });
  });
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = { mode: 'connect', protocol: 1, locale: 'zh-CN', fetch };
  document.body.append(panel);
  await settle();
  click(panel, '技能');
  await vi.waitFor(() =>
    expect(
      [...panel.shadowRoot!.querySelectorAll('button')].some(
        (b) => b.textContent === '安装',
      ),
    ).toBe(true),
  );
  click(panel, '安装');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('发现同名私有或宿主技能'),
  );
  expect(actions).toHaveLength(1);
  expect(panel.shadowRoot!.textContent).not.toContain('已接受请求');
  click(panel, '仍然安装此精确版本');
  await vi.waitFor(() => expect(actions).toHaveLength(2));
  expect(actions[1].confirmation).toBe('owner-bound-proof');
  expect(actions[1].key).toBe(actions[0].key);
});

it.each([
  ['guardian_missing', '可信 guardian'],
  ['trust_roots_missing', '签名信任根缺失'],
  ['trust_roots_invalid', '签名信任根配置无效'],
  ['signature_invalid', '有效期校验失败'],
  ['platform_unreachable', '平台不可达'],
  ['state_conflict', '安装状态已变化'],
])(
  'shows actionable %s diagnostics with trace instead of a generic 503 conflict',
  async (reason, hint) => {
    const panel = document.createElement(
      'auriga-test-skills',
    ) as AurigaTeamPanel;
    panel.context = {
      mode: 'connect',
      protocol: 1,
      locale: 'zh-CN',
      fetch: async (path) =>
        path.startsWith('catalog/')
          ? Response.json(
              { code: 'common.unavailable', reason, trace_id: 'a'.repeat(32) },
              { status: 503 },
            )
          : Response.json({ items: [] }),
    };
    document.body.append(panel);
    await settle();
    click(panel, '技能');
    await vi.waitFor(() =>
      expect(panel.shadowRoot!.textContent).toContain(hint),
    );
    expect(panel.shadowRoot!.textContent).toContain('a'.repeat(32));
    expect(panel.shadowRoot!.textContent).not.toContain('冲突后请重新选择版本');
  },
);
it('lays out skill cards and version permissions without exposing owner UUIDs in the list', async () => {
  const ownerId = '019a0000-0000-7000-8000-000000000012';
  const manifest = {
    description: '清理会话摘要',
    author: { displayName: '资源维护团队' },
    permissions: { tools: ['task.read'], outboundHosts: [], dataAccess: [] },
  };
  const panel = document.createElement('auriga-test-skills') as AurigaTeamPanel;
  panel.context = {
    mode: 'connect',
    protocol: 1,
    locale: 'zh-CN',
    fetch: async (path) =>
      Response.json(
        path.startsWith('catalog/packages?') && path.includes('kind=skill')
          ? {
              items: [
                {
                  id: packageId,
                  ownerId,
                  kind: 'skill',
                  name: 'clear-task-summary',
                  defaultVersionId: versionId,
                },
              ],
              total: 1,
            }
          : path.startsWith('catalog/packages/')
            ? path.includes('?')
              ? {
                  items: [
                    {
                      id: versionId,
                      packageId,
                      kind: 'skill',
                      state: 'published',
                      version: '1.0.0',
                      manifest,
                    },
                  ],
                }
              : {
                  id: versionId,
                  packageId,
                  kind: 'skill',
                  state: 'published',
                  version: '1.0.0',
                  manifest,
                }
            : path.startsWith('catalog/packages?')
              ? { items: [], total: 0 }
              : { items: [] },
      ),
  };
  document.body.append(panel);
  await settle();
  click(panel, '技能');
  await vi.waitFor(() =>
    expect(panel.shadowRoot!.textContent).toContain('清理会话摘要'),
  );
  expect(panel.shadowRoot!.querySelector('.cards .resource-card')).toBeTruthy();
  expect(panel.shadowRoot!.textContent).not.toContain(ownerId);
  expect(panel.shadowRoot!.textContent).toContain('安装');
  expect(panel.shadowRoot!.textContent).not.toContain('选择版本／更新');
});
