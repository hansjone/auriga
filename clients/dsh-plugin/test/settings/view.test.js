/* global AbortSignal */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { harness, nodes, text } from './view-fixture.js';

const button = (tree, label) =>
  nodes(tree).find((n) => n.type === 'button' && text(n) === label);

function mockTimeouts(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const controller = new AbortController();
    setTimeout(
      () =>
        controller.abort(
          Object.assign(new Error('deadline elapsed'), {
            name: 'TimeoutError',
          }),
        ),
      ms,
    );
    return controller.signal;
  });
}

const settings = {
  mode: 'connect',
  platformOrigin: 'https://example.com',
  activeOrigin: 'https://example.com',
  deployment: 'local',
  deviceName: 'Test DSH',
};
const signedIn = {
  loggedIn: true,
  connected: true,
  account: { subject: 'member-id', displayName: 'Alice' },
  deviceName: 'Desk',
  loginTime: '2026-10-31T00:00:00Z',
  csrf: 'test-csrf',
  network: { connected: true, state: 'ready' },
  models: { available: false },
};

for (const locale of ['zh', 'en'])
  test(
    'settings explains why a signed-out connection cannot be tested: ' + locale,
    async (t) => {
      const writes = [];
      const f = harness(async (url, init = {}) => {
        if (init.body) writes.push(url.split('/').slice(-2).join('/'));
        if (url.endsWith('/settings/test'))
          return Response.json({ reachable: false, reason: 'loginRequired' });
        if (url.endsWith('/uac/status'))
          return Response.json({ available: false });
        if (url.endsWith('/shell/status'))
          return Response.json({
            loggedIn: false,
            connected: false,
            platform: 'signed_out',
          });
        return Response.json(settings);
      }, locale);
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      const action = button(
        f.render(),
        locale === 'zh' ? '测试连接' : 'Test connection',
      );
      assert.ok(action && !action.props.disabled);
      await action.props.onClick();
      await setImmediate();
      const result = text(f.render());
      assert.deepEqual(writes, ['settings/test']);
      assert.match(
        result,
        locale === 'zh' ? /请先登录云平台/ : /Sign in to the platform/,
      );
      assert.doesNotMatch(result, /总部不可达|Platform unreachable/);
    },
  );

const accountPanel = (tree) =>
  nodes(tree).find((n) => n.props['data-settings-panel'] === 'account');

for (const [entry, hosted, locale] of [
  ['portal', true, 'zh'],
  ['admin', true, 'en'],
  ['portal', false, 'zh'],
]) {
  test(`hosted settings wait for managed state and profile (${entry}, mount=${hosted})`, async (t) => {
    const pending = Promise.withResolvers();
    const profileReads = [];
    let account = hosted ? null : { loggedIn: false, cloudWorker: true };
    let profile;
    let profileError;
    const f = harness(() => pending.promise, locale, undefined, undefined, {
      useLocalStatus(path, _, enabled) {
        if (path === 'auriga/shell/status') return [account];
        if (path === 'auriga/cloud/profile') {
          profileReads.push(enabled);
          return [
            enabled ? profile : { entry: 'portal', displayName: 'Cached' },
            undefined,
            undefined,
            profileError,
          ];
        }
        return [];
      },
    });
    t.after(() => f.dispose());
    const read = () => text(accountPanel(f.render({ hosted })));
    const noDesktop =
      /填写平台地址|本地登录|未配置平台|未登录|退出登录|Enter platform address|Local sign-in|not configured|Signed out|Sign out/;
    const initial = read();
    assert.doesNotMatch(initial, noDesktop);
    assert.doesNotMatch(initial, /Cached/);
    assert.match(
      initial,
      locale === 'zh' ? /正在读取连接状态/ : /Checking connection/,
    );
    assert.doesNotMatch(initial, /已连接|Connected/);
    account = { loggedIn: false, cloudWorker: true };
    await setImmediate();
    assert.doesNotMatch(read(), noDesktop);
    assert.deepEqual(profileReads, [false, false]);
    pending.resolve(Response.json({ ...settings, cloud: { managed: true } }));
    await setImmediate();
    const waiting = read();
    assert.equal(profileReads.at(-1), true);
    assert.doesNotMatch(waiting, /已连接|Connected/);
    assert.doesNotMatch(waiting, noDesktop);
    profileError = 'unavailable';
    const unavailable = read();
    assert.match(
      unavailable,
      /无法连接本机状态服务|Cannot reach local status service/,
    );
    assert.doesNotMatch(unavailable, noDesktop);
    profileError = undefined;
    profile = { entry, displayName: 'Alice' };
    const connected = read();
    assert.match(connected, locale === 'zh' ? /已连接/ : /Connected/);
    assert.match(connected, entry === 'admin' ? /Cloud instance/ : /Alice/);
    assert.doesNotMatch(connected, noDesktop);
  });
}

test('failed hosted settings read keeps retry and avoids desktop actions; desktop can still configure', async (t) => {
  let attempts = 0;
  const f = harness(
    async () =>
      ++attempts === 1
        ? new Response(null, { status: 503 })
        : Response.json({ ...settings, cloud: { managed: true } }),
    'zh',
    undefined,
    undefined,
    {
      useLocalStatus: (path, _, enabled) =>
        path === 'auriga/shell/status'
          ? [signedIn]
          : path === 'auriga/cloud/profile' && enabled
            ? [{ entry: 'portal', displayName: 'Alice' }]
            : [],
    },
  );
  t.after(() => f.dispose());
  f.render({ hosted: true });
  await setImmediate();
  const failed = f.render({ hosted: true });
  assert.match(text(failed), /503/);
  const panel = accountPanel(failed);
  assert.match(text(panel), /状态未知/);
  assert.doesNotMatch(
    text(panel),
    /正在读取连接状态|已连接|填写平台地址|退出登录|本地登录/,
  );
  nodes(panel)
    .find((n) => n.type === 'button' && n.props['aria-label'] === '刷新状态')
    .props.onClick();
  f.render({ hosted: true });
  await setImmediate();
  const recovered = f.render({ hosted: true });
  assert.equal(attempts, 2);
  assert.match(text(accountPanel(recovered)), /已连接/);
  assert.doesNotMatch(text(recovered), /503/);

  const desktop = harness(async (url) =>
    Response.json(
      url.endsWith('/shell/status')
        ? { loggedIn: false }
        : { ...settings, platformOrigin: '' },
    ),
  );
  t.after(() => desktop.dispose());
  desktop.render();
  await setImmediate();
  assert.ok(button(accountPanel(desktop.render()), '填写平台地址'));
});

test('message network settings show the system address and one receive switch for all conversations', async (t) => {
  const paths = [];
  const f = harness(async (url) => {
    paths.push(url);
    if (url.endsWith('/network-preferences'))
      return Response.json({
        revision: '',
        receiveRevision: 'pref-1',
        options: {
          preset: [{ value: 'std', label: '标准预设' }],
          workspace: [{ value: 'work', label: '项目工作区' }],
          model: [{ value: 'pair', label: '服务 / 模型' }],
        },
        preferences: {
          displayName: '伪造姓名',
          publicId: '',
          department: '',
          clientLabel: '',
          description: '',
          preset: '',
          workspace: '',
          model: '',
          receiveMessages: true,
        },
      });
    if (url.endsWith('/auriga/shell/status'))
      return Response.json({
        ...signedIn,
        account: { ...signedIn.account, empNo: '0012' },
        uacLoginInfo: { status: 'available', department: '研发部' },
        network: { ...signedIn.network, systemAddress: 'aur1:1.4.0' },
      });
    if (url.endsWith('/messaging/snapshot'))
      return Response.json({ receivePreferenceRevision: 'pref-1' });
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  nodes(f.render())
    .find((n) => n.type === 'button' && n.props.key === 'network')
    .props.onClick();
  f.render();
  await setImmediate();
  const tree = f.render();
  for (const label of [
    'Alice',
    '0012',
    '研发部',
    'Desk',
    '标准预设',
    '项目工作区',
    '服务 / 模型',
  ])
    assert.ok(text(tree).includes(label), label);
  assert.doesNotMatch(text(tree), /伪造姓名/);
  assert.match(text(tree), /重新开启一次.*自动执行远程任务.*返回给发起方/);
  const selects = nodes(tree).filter((n) => n.type === 'select');
  assert.deepEqual(
    selects.map((n) => n.props['aria-label']),
    ['预设', '工作区', '模型'],
  );
  assert.ok(
    !nodes(tree).some(
      (n) =>
        n.type === 'input' &&
        ['显示姓名', '展示 ID', '部门标签', '客户端标签', '用途描述'].includes(
          n.props['aria-label'],
        ),
    ),
  );
  selects[0].props.onChange({ target: { value: 'std' } });
  assert.equal(
    nodes(f.render()).find((n) => n.type === 'select').props.value,
    'std',
  );
  assert.match(text(tree), /DSH 系统地址（URL）/);
  assert.match(text(tree), /aur1:1\.4\.0/);
  assert.deepEqual(
    nodes(tree)
      .filter((n) => n.props.role === 'switch')
      .map((n) => n.props['aria-label']),
    ['接收网络消息'],
  );
  assert.doesNotMatch(text(tree), /暂无已登记会话|此会话可接收成员消息/);
  assert.ok(paths.some((path) => path.endsWith('/messaging/snapshot')));
});

test('只在明确点击接收开关打开时提交远程执行授权，保留未保存的预设选择', (t) =>
  checkReceive(t, false));
test('云端未登录桌面也可独立开关节点收件', (t) => checkReceive(t, true));
async function checkReceive(t, cloud) {
  const posts = [];
  let current = {
    revision: 'r1',
    receiveConsent: 'opt-in-v1',
    preferences: {
      capabilities: '',
      preset: '',
      model: '',
      workspace: '',
      receiveMessages: false,
    },
    options: {
      preset: [{ value: 'new', label: '场景' }],
      model: [],
      workspace: [],
    },
  };
  const f = harness(async (url, options) => {
    if (url.endsWith('/network-preferences')) {
      if (options.body) {
        const body = JSON.parse(options.body);
        posts.push(body);
        current = {
          ...current,
          preferences: body.preferences,
          revision: 'r' + (posts.length + 1),
          receiveConsent: 'opt-in-v' + (posts.length + 1),
        };
      }
      return Response.json(current);
    }
    if (url.endsWith('/auriga/shell/status'))
      return Response.json(
        cloud
          ? {
              cloudWorker: true,
              loggedIn: false,
              network: {
                connected: true,
                messagingState: 'ready',
                systemAddress: 'aur1:1.4.0',
              },
            }
          : signedIn,
      );
    return Response.json(
      cloud ? { ...settings, cloud: { managed: true } } : settings,
    );
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  const panels = nodes(f.render());
  assert.equal(
    panels.some((n) => n.type === 'button' && n.props.key === 'team'),
    !cloud,
  );
  assert.equal(
    panels.some(
      (n) => n.type === 'section' && n.props['aria-label'] === 'Team',
    ),
    !cloud,
  );
  panels
    .find((n) => n.type === 'button' && n.props.key === 'network')
    .props.onClick();
  f.render();
  await setImmediate();
  const toggle = () => nodes(f.render()).find((n) => n.props.role === 'switch');
  assert.equal(toggle().props['aria-checked'], 'false');
  const view = f.render();
  const capabilities = nodes(view).find(
    (n) => n.props['aria-label'] === '擅长领域（可选）' && n.type === 'input',
  );
  assert.equal(capabilities.props.maxLength, 160);
  assert.match(text(view), /仅向委派方发送，不发布到组织目录/);
  capabilities.props.onChange({ target: { value: '自动化测试' } });
  nodes(f.render())
    .find((n) => n.type === 'select')
    .props.onChange({ target: { value: 'new' } });
  toggle().props.onClick();
  await setImmediate();
  assert.equal(posts[0].receiveConsent, 'opt-in-v1');
  assert.equal(posts[0].preferences.receiveMessages, true);
  assert.equal(posts[0].preferences.preset, '');
  assert.equal(posts[0].preferences.capabilities, '');
  assert.equal(toggle().props['aria-checked'], 'true');
  button(f.render(), '保存消息网络设置').props.onClick();
  await setImmediate();
  assert.equal(posts[1].preferences.preset, 'new');
  assert.equal(posts[1].preferences.capabilities, '自动化测试');
  assert.equal(posts[1].preferences.receiveMessages, true);
  assert.equal(Object.hasOwn(posts[1], 'receiveConsent'), false);
  toggle().props.onClick();
  await setImmediate();
  assert.equal(posts[2].preferences.receiveMessages, false);
  assert.equal(Object.hasOwn(posts[2], 'receiveConsent'), false);
}

for (const [cloudIssue, expected] of [
  ['ledger_missing', '缺少原账本'],
  ['grant_pending', '等待访问授权'],
  ['ledger_locked', '账本被占用'],
  ['controls', '信任控制信息不可用'],
  ['keys', '密钥集不可用'],
  ['announcement', '密钥公告不可用'],
  ['private-error', '未就绪'],
]) {
  test('云端设置使用受限的消息网络提示 ' + cloudIssue, async (t) => {
    const f = harness(async (url) => {
      if (url.endsWith('/auriga/shell/status'))
        return Response.json({
          loggedIn: false,
          cloudWorker: true,
          network: { connected: false, state: 'unavailable', cloudIssue },
        });
      return Response.json({ ...settings, cloud: { managed: true } });
    }, 'zh');
    t.after(() => f.dispose());
    f.render();
    await setImmediate();
    nodes(f.render())
      .find((n) => n.type === 'button' && n.props.key === 'network')
      .props.onClick();
    f.render();
    await setImmediate();
    const content = text(
      nodes(f.render()).find(
        (n) => n.type === 'section' && n.props['aria-label'] === '消息网络',
      ),
    );
    assert.ok(content.includes(expected), content);
    assert.doesNotMatch(content, /总部不可达|private-error/);
  });
}

for (const [messagingState, expected] of [
  ['starting', '已连接，正在准备收发'],
  ['recovering', '已连接，正在恢复收发'],
  ['unavailable', '已连接，收发异常'],
  ['ready', '就绪'],
]) {
  test('消息网络设置区分传输连接与收发状态 ' + messagingState, async (t) => {
    const f = harness(async (url) => {
      if (url.endsWith('/auriga/shell/status'))
        return Response.json({
          ...signedIn,
          network: { ...signedIn.network, messagingState },
        });
      if (url.endsWith('/network-preferences'))
        return Response.json({ revision: '', preferences: {} });
      if (url.endsWith('/messaging/snapshot'))
        return Response.json({ sessions: [] });
      return Response.json(settings);
    }, 'zh');
    t.after(() => f.dispose());
    f.render();
    await setImmediate();
    nodes(f.render())
      .find((n) => n.type === 'button' && n.props.key === 'network')
      .props.onClick();
    f.render();
    await setImmediate();
    const content = text(
      nodes(f.render()).find(
        (n) => n.type === 'section' && n.props['aria-label'] === '消息网络',
      ),
    );
    assert.ok(content.includes(expected), content);
    if (messagingState !== 'ready') assert.doesNotMatch(content, /就绪/);
  });
}

test('diagnostics shows paths, recent failures and export loading, success and error', async (t) => {
  const id = '00000000-0000-4000-8000-000000000011';
  const failure = {
    ts: '2026-12-04T00:00:00Z',
    stage: 'attach_ipc',
    state: 'unavailable',
    reason: 'ipc_attach_failed',
    code: 'EPIPE',
    traceId: id,
  };
  const filename = 'auriga-diagnostics-2026-12-04T00-00-00-000Z.zip';
  const requests = [],
    downloads = [],
    copies = [];
  const download = Promise.withResolvers();
  const previousDocument = globalThis.document;
  globalThis.document = {
    hidden: false,
    body: { append() {} },
    addEventListener() {},
    removeEventListener() {},
    execCommand() {
      return true;
    },
    createElement(tag) {
      if (tag === 'textarea')
        return {
          select() {
            copies.push(this.value);
          },
          remove() {},
        };
      assert.equal(tag, 'a');
      return {
        click() {
          downloads.push(this.download);
        },
        remove() {},
      };
    },
  };
  t.after(() => {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  t.mock.method(URL, 'createObjectURL', () => 'blob:diagnostic-fixture');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const f = harness(async (url, options) => {
    if (url.endsWith('/diagnostics/export')) {
      requests.push(options);
      return requests.length === 1
        ? download.promise
        : Response.json({}, { status: 503 });
    }
    if (url.endsWith('/auriga/shell/status')) return Response.json(signedIn);
    if (url.endsWith('/auriga/uac/status'))
      return Response.json({ available: false });
    return Response.json({
      ...settings,
      logDirectory: {
        plugin: '/home/plugin-logs',
        desktop: '/home/desktop-logs',
      },
      recentEvents: [failure],
      lastFailure: failure,
      exportAvailable: true,
    });
  }, 'en');
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  const diagnostics = () =>
    nodes(f.render()).find(
      (n) => n.type === 'section' && n.props['aria-label'] === 'Diagnostics',
    );
  let tree = diagnostics();
  assert.match(
    text(tree),
    /Plugin log directory.*\/home\/plugin-logs.*Desktop log directory.*\/home\/desktop-logs/,
  );
  assert.match(
    text(tree),
    /Latest failure.*attach_ipc.*ipc_attach_failed.*EPIPE/,
  );
  assert.match(text(tree), /Recent connection events.*attach_ipc/);
  assert.ok(
    nodes(tree).some(
      (node) => node.type === 'time' && node.props.dateTime === failure.ts,
    ),
  );
  assert.ok(text(tree).includes(id));
  const directoryRow = nodes(tree).find(
    (node) =>
      node.props.className?.includes('is-readonly') &&
      text(node).includes('/home/plugin-logs'),
  );
  await nodes(directoryRow)
    .find((node) => node.type === 'button')
    .props.onClick();
  assert.deepEqual(copies, ['/home/plugin-logs']);
  const action = (/** @type {any} */ tree, label) =>
    nodes(tree).find(
      (node) => node.type === 'button' && text(node).trim() === label,
    );
  assert.ok(action(tree, 'Copy diagnostic summary'));
  const exporting = action(tree, 'Export diagnostic bundle').props.onClick();
  assert.equal(
    action(diagnostics(), 'Preparing diagnostic bundle…').props.disabled,
    true,
  );
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers['X-Auriga-Settings'], '1');
  assert.equal(requests[0].credentials, 'same-origin');
  download.resolve(
    new Response('zip bytes', {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${filename}"`,
        'x-auriga-bundle-id': id,
      },
    }),
  );
  await exporting;
  tree = diagnostics();
  assert.deepEqual(downloads, [filename]);
  assert.match(text(tree), /Download started\. Bundle ID.*00000000/);
  await action(tree, 'Export diagnostic bundle').props.onClick();
  assert.match(text(diagnostics()), /Could not export the diagnostic bundle/);
});

for (const locale of ['zh', 'en']) {
  test(
    'settings separates cloud connection from Team and message network: ' +
      locale,
    async (t) => {
      const f = harness(async (url) => {
        if (url.endsWith('/auriga/shell/status'))
          return Response.json({
            ...signedIn,
            communication: 'unavailable',
            network: { connected: false, state: 'connecting' },
          });
        return Response.json(settings);
      }, locale);
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      const tree = f.render();
      const content = text(tree);
      assert.doesNotMatch(
        content,
        /已认证，通信未就绪|communication not ready|cloud features are temporarily unavailable|云平台相关功能暂不可用/,
      );
      assert.match(content, locale === 'zh' ? /已连接/ : /Connected/);
      const team = nodes(tree).find(
        (n) => n.type === 'section' && n.props['aria-label'] === 'Team',
      );
      assert.ok(team);
      assert.match(
        text(team),
        locale === 'zh' ? /暂未开放/ : /Not available yet/,
      );
      assert.equal(
        button(tree, locale === 'zh' ? '重新连接' : 'Reconnect'),
        undefined,
      );
    },
  );
}

for (const recovering of [false, true]) {
  test(
    'settings reconnect submits cloud auth command with CSRF, recovering=' +
      recovering,
    async (t) => {
      const commands = [];
      let connected = false;
      const f = harness(async (url, options) => {
        if (url.endsWith('/auriga/shell/command')) {
          commands.push({
            body: JSON.parse(options.body),
            headers: options.headers,
          });
          connected = true;
          return Response.json({ ...signedIn });
        }
        if (url.endsWith('/auriga/shell/status'))
          return Response.json({
            ...signedIn,
            connected,
            recovering: !connected && recovering,
            communication: 'unavailable',
          });
        return Response.json(settings);
      });
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      await button(f.render(), '重新连接').props.onClick();
      assert.equal(commands.length, 1);
      assert.deepEqual(commands[0].body, { action: 'reconnect' });
      assert.equal(commands[0].headers['x-auriga-csrf'], 'test-csrf');
      const tree = f.render();
      assert.match(text(tree), /已连接/);
      assert.equal(button(tree, '重新连接'), undefined);
    },
  );
}

test('settings reconnect reports authentication transport failure without claiming connected', async (t) => {
  let commands = 0;
  const f = harness(async (url) => {
    if (url.endsWith('/auriga/shell/command')) {
      commands++;
      return new Response('{}', { status: 503 });
    }
    if (url.endsWith('/auriga/shell/status'))
      return Response.json({ ...signedIn, connected: false, recovering: true });
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  await button(f.render(), '重新连接').props.onClick();
  assert.equal(commands, 1);
  assert.match(text(f.render()), /状态接口返回 HTTP 503/);
  assert.doesNotMatch(text(f.render()), /已连接/);
});

test('settings keeps local UAC identity distinct while platform status is unavailable', async (t) => {
  const f = harness(async (url) => {
    if (url.endsWith('/auriga/uac/status'))
      return Response.json({
        available: true,
        state: 'authenticated',
        empNo: 'A1001',
        displayName: 'Alice Example',
        department: 'Engineering',
      });
    if (url.endsWith('/auriga/shell/status'))
      return new Response('{}', { status: 503 });
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  const result = text(f.render());
  assert.match(result, /姓名|工号|部门/);
  assert.match(result, /Alice Example/);
  assert.match(result, /A1001|Engineering/);
  assert.match(result, /平台连接/);
  assert.doesNotMatch(result, /未登录/);
});

test('settings retains the UAC name during an outage and clears it on a verified sign-out', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let offline = false;
  let signedOut = false;
  const f = harness(async (url) => {
    if (offline) return new Response('{}', { status: 503 });
    if (url.endsWith('/auriga/uac/status'))
      return Response.json(
        signedOut
          ? { available: true, state: 'signed_out' }
          : {
              available: true,
              state: 'authenticated',
              empNo: 'A1001',
              displayName: 'UAC Alice',
            },
      );
    if (url.endsWith('/auriga/shell/status'))
      return Response.json(
        signedOut ? { loggedIn: false, platform: 'signed_out' } : signedIn,
      );
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  assert.match(text(f.render()), /UAC Alice/);
  offline = true;
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.match(text(f.render()), /UAC Alice.*正在重新确认/s);
  offline = false;
  signedOut = true;
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.doesNotMatch(text(f.render()), /UAC Alice|正在重新确认/);
});

test('settings can sign out the local identity without a platform connection', async (t) => {
  const posts = [];
  const f = harness(async (url, init) => {
    if (init.method === 'POST') {
      posts.push({ url, init });
      return Response.json({ ok: true });
    }
    if (url.endsWith('/auriga/uac/status'))
      return Response.json({
        available: true,
        state: 'authenticated',
        empNo: 'A1001',
        csrf: 'local-csrf',
      });
    if (url.endsWith('/auriga/shell/status'))
      return new Response('{}', { status: 503 });
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  assert.doesNotMatch(text(f.render()), /未登录/);
  await setImmediate();
  await button(f.render(), '退出登录').props.onClick();
  assert.equal(posts.length, 1);
  assert.ok(posts[0].url.endsWith('/auriga/uac/logout'));
  assert.equal(posts[0].init.headers['x-auriga-csrf'], 'local-csrf');
});

test('settings waits for the local logout before signing out of the platform', async (t) => {
  let finishLocal;
  const localLogout = new Promise((resolve) => {
    finishLocal = resolve;
  });
  const posts = [];
  const f = harness(async (url, init) => {
    if (init.method === 'POST') {
      posts.push(url);
      if (url.endsWith('/auriga/uac/logout')) await localLogout;
      return Response.json({ ok: true });
    }
    if (url.endsWith('/auriga/uac/status'))
      return Response.json({
        available: true,
        state: 'authenticated',
        empNo: 'A1001',
        csrf: 'local-csrf',
      });
    if (url.endsWith('/auriga/shell/status')) return Response.json(signedIn);
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  const logout = button(f.render(), '退出登录').props.onClick();
  try {
    await setImmediate();
    assert.equal(posts.length, 1);
    assert.ok(posts[0].endsWith('/auriga/uac/logout'));
  } finally {
    finishLocal();
    await logout;
  }
  assert.equal(posts.length, 2);
  assert.ok(posts[1].endsWith('/auriga/shell/command'));
});

test('settings keeps the platform session when local logout fails', async (t) => {
  const posts = [];
  const f = harness(async (url, init) => {
    if (init.method === 'POST') {
      posts.push(url);
      return new Response('{}', { status: 403 });
    }
    if (url.endsWith('/auriga/uac/status'))
      return Response.json({
        available: true,
        state: 'authenticated',
        empNo: 'A1001',
        csrf: 'local-csrf',
      });
    if (url.endsWith('/auriga/shell/status')) return Response.json(signedIn);
    return Response.json(settings);
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  await button(f.render(), '退出登录').props.onClick();
  assert.equal(posts.length, 1);
  assert.ok(posts[0].endsWith('/auriga/uac/logout'));
});

test('settings local login uses the shared action despite an unavailable platform', async (t) => {
  let opened = 0;
  const f = harness(
    async (url) => {
      if (url.endsWith('/auriga/uac/status'))
        return Response.json({
          available: true,
          state: 'signed_out',
          csrf: 'local-csrf',
        });
      if (url.endsWith('/auriga/shell/status'))
        return new Response('{}', { status: 503 });
      return Response.json(settings);
    },
    'zh',
    undefined,
    () => {
      opened++;
      return true;
    },
  );
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  await button(f.render(), '登录').props.onClick();
  assert.equal(opened, 1);
});

test('native settings imports a selected public file while signed out and offers the signed receipt', async (t) => {
  const calls = [];
  const f = harness(async (url, init) => {
    if (url.endsWith('/network-control')) {
      calls.push(init);
      return Response.json({ receipt: { package_id: 'public-receipt' } });
    }
    return Response.json(
      url.endsWith('/status')
        ? { loggedIn: false }
        : { ...settings, networkControl: { available: true } },
    );
  });
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  let tree = f.render();
  const input = nodes(tree).find(
    (n) => n.type === 'input' && n.props.type === 'file',
  );
  assert.equal(input.props.disabled, false);
  await input.props.onChange({
    target: { files: [{ size: 42, text: async () => 'original public JSON' }] },
  });
  tree = f.render();
  const submit = button(tree, '导入');
  assert.equal(submit.props.disabled, false);
  await submit.props.onClick();
  assert.deepEqual(JSON.parse(calls[0].body), {
    packageJson: 'original public JSON',
  });
  assert.equal(calls[0].headers['X-Auriga-Settings'], '1');
  tree = f.render();
  assert.match(text(tree), /联网后自动提交确认/);
  const download = nodes(tree).find(
    (n) => n.type === 'a' && n.props.download === 'auriga-control-receipt.json',
  );
  assert.deepEqual(
    JSON.parse(decodeURIComponent(download.props.href.split(',')[1])),
    { package_id: 'public-receipt' },
  );
});

for (const locale of ['zh', 'en']) {
  test(
    'Desktop restart shares pending state until the running version returns: ' +
      locale,
    async (t) => {
      let posts = 0,
        reads = 0,
        current,
        offline = false;
      const desktop = {
        enabled: true,
        canRestart: true,
        currentVersion: '1.0',
        pendingVersion: '2.0',
        restartRequired: true,
      };
      const f = harness(
        async (url, init) => {
          assert.equal(init.method, 'GET');
          if (url.endsWith('/status')) return Response.json(signedIn);
          reads++;
          if (offline) throw new TypeError('offline');
          return Response.json({ ...settings, desktop });
        },
        locale,
        undefined,
        undefined,
        {
          useDesktopUpdate: (enabled) => (enabled ? current : null),
          requestDesktopRestart: async (snapshot) => {
            assert.equal(snapshot.pendingVersion, '2.0');
            posts++;
            current = {
              ...snapshot,
              runningVersion: '1.0',
              action: 'restart',
              restartStatus: 'accepted',
            };
            return true;
          },
        },
      );
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      const label = locale === 'zh' ? '立即重启并更新' : 'Restart to update';
      const before = f.render();
      const action = button(before, label);
      assert.ok(action);
      assert.match(text(before), /v1\.0 → v2\.0/);
      const count = reads;
      await action.props.onClick();
      offline = true;
      const waiting = f.render();
      assert.equal(button(waiting, label), undefined);
      assert.match(
        text(waiting),
        locale === 'zh' ? /正在重启并安装更新/ : /Restarting to install/,
      );
      assert.equal(reads, count);
      current.restartStatus = 'uncertain';
      assert.match(
        text(f.render()),
        locale === 'zh' ? /正在确认更新状态/ : /Checking the update status/,
      );
      current.restartStatus = 'delayed';
      assert.match(
        text(f.render()),
        locale === 'zh' ? /请查看系统托盘/ : /Check the system tray/,
      );
      assert.equal(button(f.render(), label), undefined);
      offline = false;
      current = {
        runningVersion: '2.0',
        currentVersion: '2.0',
        enabled: true,
        restartRequired: false,
      };
      Object.assign(desktop, {
        currentVersion: '2.0',
        pendingVersion: null,
        restartRequired: false,
      });
      const after = f.render();
      assert.match(
        text(after),
        locale === 'zh' ? /当前版本 v2\.0/ : /Current version v2\.0/,
      );
      assert.equal(button(after, label), undefined);
      await setImmediate();
      assert.ok(reads > count);
      assert.doesNotMatch(
        text(f.render()),
        /v1\.0|正在重启|Restarting to install|请查看系统托盘|Check the system tray/,
      );
      assert.equal(posts, 1);
    },
  );
}
test('Desktop restart rejection retains the pending version and does not claim an installation or rollback', async (t) => {
  const f = harness(
    async (url) =>
      Response.json(
        url.endsWith('/status')
          ? signedIn
          : {
              ...settings,
              desktop: {
                canRestart: true,
                currentVersion: '1.0',
                pendingVersion: '2.0',
                restartRequired: true,
              },
            },
      ),
    'zh',
    undefined,
    undefined,
    { requestDesktopRestart: async () => false },
  );
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  await button(f.render(), '立即重启并更新').props.onClick();
  const result = f.render();
  assert.match(text(result), /未能发起重启/);
  assert.doesNotMatch(text(result), /正在重启并安装更新|旧版和用户数据已保留/);
  assert.ok(button(result, '立即重启并更新'));
});
for (const outcome of ['accepted', 'interrupted']) {
  test(
    'Desktop restart in a standalone settings host follows the existing status poll: ' +
      outcome,
    async (t) => {
      t.mock.timers.enable({ apis: ['setInterval'] });
      let posts = 0,
        complete = false;
      const f = harness(async (url, init) => {
        if (init.method === 'POST') {
          posts++;
          assert.equal(init.redirect, 'error');
          assert.equal(JSON.parse(init.body).action, 'restart');
          if (outcome === 'interrupted') throw new TypeError('lost');
          return {
            ok: true,
            status: 202,
            json: async () => {
              throw new Error('must not parse a torn response body');
            },
          };
        }
        return Response.json(
          url.endsWith('/status')
            ? signedIn
            : {
                ...settings,
                desktop: {
                  canRestart: true,
                  enabled: true,
                  currentVersion: complete ? '2.0' : '1.0',
                  pendingVersion: complete ? null : '2.0',
                  restartRequired: !complete,
                },
              },
        );
      });
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      const action = button(f.render(), '立即重启并更新');
      await Promise.all([action.props.onClick(), action.props.onClick()]);
      const pending = f.render();
      assert.match(
        text(pending),
        outcome === 'accepted' ? /正在重启并安装更新/ : /正在确认更新状态/,
      );
      assert.equal(button(pending, '立即重启并更新'), undefined);
      complete = true;
      t.mock.timers.tick(5000);
      await setImmediate();
      const after = f.render();
      assert.match(text(after), /当前版本 v2\.0/);
      assert.doesNotMatch(text(after), /正在重启并安装更新|正在确认更新状态/);
      assert.equal(posts, 1);
    },
  );
}

for (const outcome of ['running', 'failure', 'denied', 'post-denied']) {
  test(
    'standalone desktop restart ignores intermediate state and invalid controls: ' +
      outcome,
    async (t) => {
      t.mock.timers.enable({ apis: ['setInterval'] });
      let stage = 'pending',
        posts = 0;
      const old = {
        enabled: true,
        currentVersion: '1.0',
        desktopRunId: 'before',
        pendingVersion: '2.0',
        restartRequired: true,
        canRestart: true,
        ...(outcome === 'failure'
          ? { phase: 'failed', error: 'updateFailed', applyFailures: 3 }
          : {}),
      };
      const f = harness(async (url, init) => {
        if (url.endsWith('/status')) return Response.json(signedIn);
        if (init.method === 'POST') {
          posts++;
          return new Response(null, {
            status: outcome === 'post-denied' ? 401 : 202,
          });
        }
        if (stage === 'denied') return new Response(null, { status: 403 });
        const desktop =
          stage === 'busy'
            ? {
                ...old,
                pendingVersion: null,
                restartRequired: false,
                phase: 'installing',
                busy: true,
              }
            : stage === 'failure'
              ? { ...old, desktopRunId: 'after', applyFailures: 1 }
              : stage === 'running'
                ? {
                    desktopRunId: 'after',
                    currentVersion: '2.0',
                    restartRequired: false,
                    enabled: true,
                  }
                : old;
        return Response.json({ ...settings, desktop });
      });
      t.after(() => f.dispose());
      const tick = async (next) => {
        stage = next;
        t.mock.timers.tick(5000);
        await setImmediate();
        return f.render();
      };
      f.render();
      await setImmediate();
      const stale = button(f.render(), '立即重启并更新');
      await stale.props.onClick();
      let view = f.render();
      if (outcome === 'post-denied') {
        assert.match(text(view), /DSH 主人认证已失效/);
      } else {
        assert.match(text(await tick('pending')), /正在重启并安装更新/);
        assert.match(text(await tick('busy')), /正在重启并安装更新/);
        view = await tick(outcome);
      }
      if (outcome.endsWith('denied')) {
        assert.match(text(view), /DSH 主人认证已失效|DSH 拒绝访问/);
        assert.equal(button(view, '立即重启并更新'), undefined);
        await stale.props.onClick();
        view = await tick('running');
      }
      assert.doesNotMatch(
        text(view),
        /正在重启并安装更新|正在确认更新状态|DSH 主人认证已失效|DSH 拒绝访问/,
      );
      if (outcome === 'failure') assert.match(text(view), /更新未完成/);
      else assert.match(text(view), /当前版本 v2\.0/);
      assert.equal(posts, 1);
    },
  );
}

test('Desktop restart suppresses transient status disconnects but keeps admission errors visible', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let mode = 'ready';
  const stable = {
    enabled: true,
    currentVersion: '1.0',
    canRestart: true,
    pendingVersion: '2.0',
    restartRequired: true,
  };
  const f = harness(
    async (url) => {
      if (url.endsWith('/status')) return Response.json(signedIn);
      if (mode === 'offline') throw new TypeError('local service stopped');
      if (mode === 'torn' || mode === 'invalid')
        return {
          ok: true,
          status: 200,
          json: async () => {
            if (mode === 'torn')
              throw new TypeError('connection reset during body');
            throw new SyntaxError('invalid JSON');
          },
        };
      if (mode === 'denied') return new Response(null, { status: 403 });
      const desktop =
        mode === 'midway'
          ? {
              ...stable,
              busy: true,
              restartRequired: false,
              pendingVersion: null,
            }
          : stable;
      return Response.json({ ...settings, desktop });
    },
    'zh',
    undefined,
    undefined,
    {
      useDesktopUpdate: (enabled) =>
        enabled && mode !== 'ready'
          ? { ...stable, restartStatus: 'accepted' }
          : null,
    },
  );
  t.after(() => f.dispose());
  f.render();
  await setImmediate();
  f.render();
  const read = async (next) => {
    mode = next;
    f.render();
    t.mock.timers.tick(5000);
    await setImmediate();
    return text(f.render());
  };
  const midway = await read('midway');
  assert.match(midway, /v1\.0 → v2\.0/);
  assert.doesNotMatch(midway, /正在检查更新|重启后生效/);
  const interrupted = await read('offline');
  assert.match(interrupted, /正在重启并安装更新/);
  assert.doesNotMatch(
    interrupted,
    /无法连接本机状态服务|未能发起重启|旧版和用户数据已保留/,
  );
  assert.doesNotMatch(
    await read('torn'),
    /状态响应格式无效|无法连接本机状态服务/,
  );
  assert.match(await read('invalid'), /状态响应格式无效/);
  assert.match(await read('denied'), /DSH 拒绝访问/);
  assert.match(await read('ready'), /立即重启并更新/);
});

test('Desktop download survives the status deadline and displays the queued result', async (t) => {
  mockTimeouts(t);
  let finishDownload,
    updateSignal,
    queued = false;
  const fixture = harness(async (url, init) => {
    if (url.endsWith('/desktop') && JSON.parse(init.body).action === 'update') {
      updateSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal.reason),
        );
        finishDownload = () => {
          queued = true;
          resolve(Response.json({ queued: true, restartRequired: true }));
        };
      });
    }
    return Response.json(
      url.endsWith('/status')
        ? signedIn
        : {
            ...settings,
            desktop: {
              enabled: true,
              currentVersion: '0.1.26',
              available: queued ? null : { version: '0.2.0' },
              pendingVersion: queued ? '0.2.0' : null,
              restartRequired: queued,
            },
          },
    );
  }, 'en');
  try {
    fixture.render();
    await setImmediate();
    const before = fixture.render();
    assert.match(text(before), /Current version v0\.1\.26/);
    assert.doesNotMatch(text(before), /Current version v0\.1\.17/);
    const updating = button(before, 'Update').props.onClick();
    await setImmediate();
    t.mock.timers.tick(16000);
    await setImmediate();
    assert.notEqual(updateSignal?.aborted, true);
    assert.equal(button(fixture.render(), 'Update').props.disabled, true);
    assert.doesNotMatch(text(fixture.render()), /timed out/);
    finishDownload();
    await updating;
    const tree = fixture.render();
    assert.equal(button(tree, 'Update'), undefined);
    assert.match(text(tree), /Current version v0\.1\.26/);
    assert.match(text(tree), /v0\.2\.0 ·/);
    assert.ok(
      nodes(tree).some(
        (n) => n.props.role === 'status' && /close Auriga DSH/.test(text(n)),
      ),
    );
  } finally {
    fixture.dispose();
  }
});

test('ordinary settings reads still time out when the status service stalls', async (t) => {
  mockTimeouts(t);
  let stateSignal;
  const fixture = harness(async (url, init) => {
    if (!url.endsWith('/state')) return Response.json(signedIn);
    stateSignal = init.signal;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason));
    });
  }, 'en');
  try {
    fixture.render();
    await setImmediate();
    t.mock.timers.tick(16000);
    await setImmediate();
    assert.equal(stateSignal.aborted, true);
    assert.match(text(fixture.render()), /Status read timed out/);
  } finally {
    fixture.dispose();
  }
});
for (const consent of [false, true, undefined])
  test(
    'R2 settings only mount first-contact controls for an advertised capability: ' +
      consent,
    async () => {
      const fixture = harness(async (url) =>
        Response.json(
          url.endsWith('/status')
            ? { ...signedIn, capabilities: { consent } }
            : settings,
        ),
      );
      try {
        fixture.render();
        await setImmediate();
        assert.equal(
          text(fixture.render()).includes('consent-capability-marker'),
          consent === true,
        );
      } finally {
        fixture.dispose();
      }
    },
  );
test('missing names and optional facts never produce UUID or empty rows', async () => {
  const fixture = harness(async (url) =>
    Response.json(
      url.endsWith('/status')
        ? {
            ...signedIn,
            account: { subject: '00000000-0000-4000-8000-000000000002' },
            deviceName: null,
            loginTime: null,
            connection: null,
          }
        : {
            ...settings,
            deviceName: null,
            mode: 'connect',
          },
    ),
  );
  try {
    fixture.render();
    await setImmediate();
    const tree = fixture.render();
    const diagnostics = nodes(tree).find(
      (n) => n.type === 'section' && n.props?.['aria-label'] === '诊断',
    );
    assert.match(text(diagnostics), /00000000/);
    assert.match(text(diagnostics), /诊断信息/);
    assert.ok(
      nodes(diagnostics).some(
        (n) => n.type === 'button' && /复制全部/.test(text(n)),
      ),
    );
    assert.equal(
      nodes(diagnostics).filter(
        (n) => n.type === 'h2' && text(n).includes('诊断信息'),
      ).length,
      0,
    );
    assert.match(
      text(diagnostics),
      /成员 ID[\s\S]*协议版本[\s\S]*插件版本[\s\S]*界面来源[\s\S]*模型[\s\S]*原因/,
    );
    const account = nodes(tree).find(
      (n) => n.type === 'section' && n.props?.['aria-label'] === '身份信息',
    );
    assert.doesNotMatch(
      text(account),
      /00000000|设备名|登录时间|本机端点|未提供姓名|当前凭据未提供/,
    );
    assert.match(text(account), /姓名|Name/);
  } finally {
    fixture.dispose();
  }
});
for (const locale of ['zh', 'en'])
  test(
    'R4 saved device offline is recovering, not signed out: ' + locale,
    async () => {
      const fixture = harness(
        async (url) =>
          Response.json(
            url.endsWith('/status')
              ? {
                  loggedIn: false,
                  connected: false,
                  resumeAvailable: true,
                  account: { subject: 'member-id' },
                  models: { reauthenticationRequired: false },
                }
              : settings,
          ),
        locale,
      );
      try {
        fixture.render();
        await setImmediate();
        const tree = fixture.render();
        assert.match(
          text(tree),
          locale === 'zh'
            ? /平台暂不可达，正在恢复已有连接/
            : /Platform temporarily unavailable; recovering the existing connection/,
        );
        assert.equal(
          button(tree, locale === 'zh' ? '登录' : 'Sign in'),
          undefined,
        );
        assert.equal(
          button(tree, locale === 'zh' ? '退出登录' : 'Sign out'),
          undefined,
        );
      } finally {
        fixture.dispose();
      }
    },
  );
for (const locale of ['zh', 'en'])
  for (const phase of [
    'unconfigured',
    'signed-out',
    'ready',
    'offline',
    'expired',
    'invalid',
  ])
    test('settings ' + locale + ' connect ' + phase, async () => {
      const state = {
        ...settings,
        mode: 'connect',
        ...(phase === 'unconfigured'
          ? { platformOrigin: '', activeOrigin: '' }
          : {}),
      };
      const status =
        phase === 'invalid'
          ? { loggedIn: 'false' }
          : phase === 'signed-out' ||
              phase === 'unconfigured' ||
              phase === 'expired'
            ? {
                loggedIn: false,
                connected: false,
                models: { reauthenticationRequired: phase === 'expired' },
              }
            : {
                ...signedIn,
                ...(phase === 'offline'
                  ? {
                      connected: false,
                      communication: 'unavailable',
                      network: { connected: false, state: 'reconnecting' },
                    }
                  : {}),
              };
      const fixture = harness(
        async (url) => Response.json(url.endsWith('/status') ? status : state),
        locale,
      );
      try {
        fixture.render();
        await setImmediate();
        const tree = fixture.render(),
          content = text(tree);
        assert.equal(
          nodes(tree).some(
            (n) =>
              n.type === 'input' &&
              n.props['aria-label'] ===
                (locale === 'zh' ? '云平台地址' : 'Cloud platform address'),
          ),
          true,
        );
        assert.equal(
          !!button(tree, locale === 'zh' ? '测试连接' : 'Test connection'),
          true,
        );
        assert.equal(
          !!button(tree, locale === 'zh' ? '退出登录' : 'Sign out'),
          phase === 'ready',
        );
        assert.equal(
          !!button(tree, locale === 'zh' ? '重新连接' : 'Reconnect'),
          phase === 'offline',
        );
        assert.equal(
          !!button(tree, locale === 'zh' ? '连接' : 'Connect'),
          phase === 'signed-out',
        );
        assert.equal(
          !!button(tree, locale === 'zh' ? '重新认证' : 'Reauthenticate'),
          phase === 'expired',
        );
        assert.ok(
          nodes(tree).some(
            (n) =>
              n.type === 'section' &&
              n.props?.['aria-label'] ===
                (locale === 'zh' ? '诊断' : 'Diagnostics'),
          ),
        );
        assert.doesNotMatch(
          content,
          /应急账号|emergency account|总部连接|Team connected|Team 已连接/,
        );
        if (['ready', 'offline'].includes(phase))
          assert.match(content, /Alice/);
        if (phase === 'offline')
          assert.match(
            content,
            locale === 'zh'
              ? /本地功能仍可用|云平台相关功能暂不可用/
              : /Local features remain available|cloud features are temporarily unavailable/,
          );
        if (phase === 'invalid')
          assert.match(
            content,
            locale === 'zh' ? /状态响应格式无效/ : /Invalid status response/,
          );
        const sections = nodes(tree)
          .filter(
            (n) =>
              n.type === 'section' &&
              n.props['aria-label'] &&
              [
                'Auriga DSH status',
                locale === 'zh' ? '身份信息' : 'Profile',
                locale === 'zh' ? '平台' : 'Platform',
                locale === 'zh' ? '消息网络' : 'Message network',
              ].includes(n.props['aria-label']),
          )
          .map((n) => n.props['aria-label']);
        assert.deepEqual(sections, [
          'Auriga DSH status',
          locale === 'zh' ? '身份信息' : 'Profile',
          locale === 'zh' ? '平台' : 'Platform',
          locale === 'zh' ? '消息网络' : 'Message network',
        ]);
      } finally {
        fixture.dispose();
      }
    });

for (const locale of ['zh', 'en'])
  test(`settings sign-in opens the platform login overlay: ${locale}`, async (t) => {
    let opened = 0;
    let overviewCount = 0;
    const calls = [];
    const fixture = harness(
      async (url, init) => {
        if (url.endsWith('/shell/command')) {
          calls.push(init);
          return Response.json({});
        }
        return Response.json(
          url.endsWith('/status')
            ? { loggedIn: false, connected: false, csrf: 'test-csrf' }
            : settings,
        );
      },
      locale,
      () => {
        overviewCount++;
      },
      () => {
        opened++;
        return true;
      },
    );
    t.after(() => fixture.dispose());
    fixture.render();
    await setImmediate();
    await button(
      fixture.render(),
      locale === 'zh' ? '连接' : 'Connect',
    ).props.onClick();
    await setImmediate();
    assert.equal(opened, 1);
    assert.equal(calls.length, 0);
    assert.equal(overviewCount, 0);
    assert.equal(fixture.navigated, undefined);
  });

test('settings sign-in without overlay reports unavailable and stays put', async (t) => {
  let overviewCount = 0;
  const calls = [];
  const fixture = harness(
    async (url, init) => {
      if (url.endsWith('/shell/command')) {
        calls.push(init);
        return Response.json({});
      }
      return Response.json(
        url.endsWith('/status')
          ? { loggedIn: false, connected: false, csrf: 'test-csrf' }
          : settings,
      );
    },
    'zh',
    () => {
      overviewCount++;
    },
  );
  t.after(() => fixture.dispose());
  fixture.render();
  await setImmediate();
  await button(fixture.render(), '连接').props.onClick();
  await setImmediate();
  assert.equal(calls.length, 0);
  assert.equal(overviewCount, 0);
  assert.match(text(fixture.render()), /登录弹层暂未就绪/);
  assert.equal(fixture.navigated, undefined);
});

test('settings cloud retry reconnects with local identity without QR', async (t) => {
  const calls = [];
  const fixture = harness(
    async (url, init) => {
      if (url.endsWith('/auriga/uac/status'))
        return Response.json({
          available: true,
          state: 'authenticated',
          empNo: 'Z001',
          displayName: 'Zhou',
          csrf: 'local-csrf',
        });
      if (url.endsWith('/shell/command')) {
        calls.push(init);
        return Response.json({});
      }
      return Response.json(
        url.endsWith('/status')
          ? {
              loggedIn: false,
              connected: false,
              csrf: 'test-csrf',
              canRetryLocalUac: true,
            }
          : settings,
      );
    },
    'zh',
    undefined,
    () => true,
  );
  t.after(() => fixture.dispose());
  fixture.render();
  await setImmediate();
  await button(fixture.render(), '重试连接').props.onClick();
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers['x-auriga-csrf'], 'test-csrf');
  assert.deepEqual(JSON.parse(calls[0].body), { action: 'retry_local_uac' });
});

test('R2 logout sends the explicit shell command with CSRF and refreshes status', async () => {
  let status = signedIn,
    sent;
  const fixture = harness(async (url, init) => {
    if (url.endsWith('/shell/command')) {
      sent = init;
      status = { loggedIn: false, connected: false };
      return Response.json({});
    }
    return Response.json(url.endsWith('/status') ? status : settings);
  });
  try {
    fixture.render();
    await setImmediate();
    await button(fixture.render(), '退出登录').props.onClick();
    await setImmediate();
    assert.equal(sent.method, 'POST');
    assert.deepEqual(JSON.parse(sent.body), { action: 'logout' });
    assert.equal(sent.headers['x-auriga-csrf'], 'test-csrf');
    fixture.render();
    await setImmediate();
    assert.equal(button(fixture.render(), '退出登录'), undefined);
    assert.equal(fixture.navigated, undefined);
  } finally {
    fixture.dispose();
  }
});
for (const failure of ['http', 'timeout', 'invalid-json'])
  test('R2 precise status failure ' + failure, async () => {
    const fixture = harness(async (url) => {
      if (!url.endsWith('/status')) return Response.json(settings);
      if (failure === 'http') return Response.json({}, { status: 503 });
      if (failure === 'timeout')
        throw Object.assign(new Error('private'), { name: 'TimeoutError' });
      return new Response('private');
    });
    try {
      fixture.render();
      await setImmediate();
      const content = text(fixture.render());
      assert.match(
        content,
        failure === 'http'
          ? /HTTP 503/
          : failure === 'timeout'
            ? /超时/
            : /格式无效/,
      );
      assert.doesNotMatch(content, /private|请重试/);
      assert.equal(button(fixture.render(), '退出登录'), undefined);
    } finally {
      fixture.dispose();
    }
  });

for (const locale of ['zh', 'en'])
  test(
    'Desktop binding confirmation is visible and update controls stay disabled: ' +
      locale,
    async () => {
      const fixture = harness(
        async (url) =>
          Response.json(
            url.endsWith('/status')
              ? signedIn
              : {
                  ...settings,
                  desktop: {
                    enabled: false,
                    available: null,
                    restartRequired: false,
                    confirmationRequired: true,
                  },
                },
          ),
        locale,
      );
      try {
        fixture.render();
        await setImmediate();
        const tree = fixture.render();
        assert.equal(
          nodes(tree).filter((n) => n.props.role === 'alert').length,
          1,
        );
        assert.match(
          text(tree),
          locale === 'en' ? /Reinstall Desktop/ : /Desktop/,
        );
        assert.match(
          text(tree),
          locale === 'en'
            ? /Current version · Not supplied/
            : /当前版本 · 未提供/,
        );
        assert.equal(
          button(
            tree,
            locale === 'en'
              ? 'Check for updates'
              : String.fromCodePoint(0x68c0, 0x67e5, 0x66f4, 0x65b0),
          ),
          undefined,
        );
        assert.equal(
          nodes(tree).find(
            (n) =>
              n.props?.role === 'switch' &&
              n.props?.['aria-label'] ===
                (locale === 'en'
                  ? 'Check for updates automatically'
                  : '自动检查更新') &&
              n.props.disabled === true,
          )?.props.disabled,
          true,
        );
      } finally {
        fixture.dispose();
      }
    },
  );

for (const locale of ['zh', 'en'])
  test('desktop settings show the version file wait: ' + locale, async (t) => {
    const desktop = {
      enabled: true,
      transferActive: true,
      phase: 'verifying',
      stage: 'wait-files',
    };
    const fixture = harness(
      async (url) =>
        Response.json(
          url.endsWith('/status') ? signedIn : { ...settings, desktop },
        ),
      locale,
    );
    t.after(() => fixture.dispose());
    fixture.render();
    await setImmediate();
    assert.match(
      text(fixture.render()),
      locale === 'zh'
        ? /等待系统释放文件占用.*30 秒/
        : /Waiting for files.*30 seconds/,
    );
  });

test('刷新后下载进度可见并可取消，强制更新不能关闭检查和切渠道', async () => {
  let cancelled = false;
  const fixture = harness(async (url, init) => {
    if (url.endsWith('/desktop')) {
      assert.equal(JSON.parse(init.body).action, 'cancel');
      cancelled = true;
      return Response.json({ phase: 'cancelled' });
    }
    return Response.json(
      url.endsWith('/status')
        ? signedIn
        : {
            ...settings,
            desktop: {
              enabled: true,
              channel: 'beta',
              required: true,
              available: { version: '2.0.0' },
              downloading: !cancelled,
              busy: !cancelled,
              downloadedBytes: 1048576,
              totalBytes: 2097152,
              phase: cancelled ? 'cancelled' : 'downloading',
            },
          },
    );
  });
  try {
    fixture.render();
    await setImmediate();
    const tree = fixture.render();
    assert.match(text(tree), /最低可用版本/);
    assert.match(text(tree), /1.0 \/ 2.0 MiB/);
    assert.doesNotMatch(
      text(tree),
      /新版本已在后台准备好|restart Auriga DSH|close Auriga DSH/,
    );
    assert.equal(
      nodes(tree).find((n) => n.type === 'progress').props.value,
      1048576,
    );
    assert.equal(
      nodes(tree).find(
        (n) =>
          n.props?.['aria-label'] === '更新渠道' &&
          n.props?.['aria-haspopup'] === 'listbox',
      ).props.disabled,
      true,
    );
    assert.equal(
      nodes(tree).find(
        (n) =>
          n.props?.role === 'switch' &&
          n.props?.['aria-label'] === '自动检查更新',
      ).props.disabled,
      true,
    );
    await button(tree, '取消下载（保留进度）').props.onClick();
    assert.equal(cancelled, true);
    assert.match(text(fixture.render()), /下载已暂停/);
    assert.equal(button(fixture.render(), '更新').props.disabled, false);
  } finally {
    fixture.dispose();
  }
});

for (const resident of [true, false])
  test(`settings reconnect dispatches the correct command when resident=${resident}`, async (t) => {
    const calls = [];
    const f = harness(async (url, init) => {
      if (url.endsWith('/uac/status'))
        return Response.json({ available: true, state: 'authenticated' });
      if (url.endsWith('/shell/command')) {
        calls.push(JSON.parse(init.body));
        return Response.json({});
      }
      if (url.endsWith('/shell/status'))
        return Response.json({
          platform: 'unreachable',
          loggedIn: resident,
          connected: false,
          recovering: true,
          csrf: 'test',
          account: resident ? { subject: 'member' } : null,
        });
      return Response.json(settings);
    }, 'en');
    t.after(() => f.dispose());
    f.render();
    await setImmediate();
    const tree = f.render();
    assert.match(
      text(tree),
      resident
        ? /recovering the existing connection/
        : /connection not established/,
    );
    await button(
      tree,
      resident ? 'Reconnect' : 'Retry connection',
    ).props.onClick();
    assert.deepEqual(calls, [
      { action: resident ? 'reconnect' : 'retry_local_uac' },
    ]);
  });

for (const locale of ['zh', 'en'])
  test(
    'settings shows clock skew guidance instead of unreachable: ' + locale,
    async (t) => {
      const calls = [];
      const f = harness(async (url, init) => {
        if (url.endsWith('/uac/status'))
          return Response.json({ available: true, state: 'authenticated' });
        if (url.endsWith('/shell/command')) {
          calls.push(JSON.parse(init.body));
          return Response.json({});
        }
        if (url.endsWith('/shell/status'))
          return Response.json({
            platform: 'reauth_required',
            reason: 'expired',
            loggedIn: false,
            connected: false,
            canRetryLocalUac: true,
            csrf: 'test',
            loginError: {
              code: 'clock_skew',
              correlationId: '00000000-0000-4000-8000-000000000099',
            },
          });
        return Response.json(settings);
      }, locale);
      t.after(() => f.dispose());
      f.render();
      await setImmediate();
      const tree = f.render();
      assert.match(
        text(tree),
        locale === 'zh'
          ? /本机系统时间与云平台时间偏差过大/
          : /Device clock is too far out of sync with the platform/,
      );
      await button(
        tree,
        locale === 'zh' ? '重试连接' : 'Retry connection',
      ).props.onClick();
      assert.deepEqual(calls, [{ action: 'retry_local_uac' }]);
    },
  );
