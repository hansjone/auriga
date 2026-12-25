/* Browser secrets live only in this document's memory. */
(async () => {
  const ticket = location.hash.slice(1);
  const siteLoginOnly = location.search === '?login=desktop';
  history.replaceState(null, '', '/');
  const rawLocale =
    (typeof document !== 'undefined' &&
      document.documentElement?.dataset?.locale) ||
    globalThis.navigator?.language ||
    'zh';
  const en = !String(rawLocale).toLowerCase().startsWith('zh');
  const t = (zh, enText) => (en ? enText : zh);
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = en ? 'en' : 'zh-CN';
  }
  setText(
    'status',
    t('正在连接本机启动器…', 'Connecting to local launcher...'),
  );
  setText(
    'notice',
    t(
      '请只在自己刚发起的门户设备确认页输入或核对用户码、设备和权限。完成登录后仍需人工批准。',
      'Only enter or verify the user code, device, and permissions on the portal confirmation page you just opened. Manual approval is still required after sign-in.',
    ),
  );
  setText('login', t('登录平台', 'Sign in to platform'));
  setText('local-login', t('本机登录', 'Local sign-in'));
  setText('cancel', t('取消登录', 'Cancel sign-in'));
  setText('skip', t('跳过，使用本地 DSH', 'Skip and use local DSH'));

  let session, snapshot;
  const status = document.getElementById('status');
  async function command(action, localLogin = false) {
    const endpoint = localLogin
      ? '/loopback/messages?auriga=login'
      : '/loopback/messages';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Auriga-Shell-Token': session.pageToken,
        'X-Auriga-Shell-CSRF': session.csrf,
        'X-Auriga-Shell-Nonce': session.clientNonce,
      },
      body: JSON.stringify({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        shellEpoch:
          action === 'snapshot'
            ? '00000000-0000-0000-0000-000000000000'
            : session.shellEpoch,
        expectedRevision: action === 'snapshot' ? 0 : (snapshot?.revision ?? 0),
        action,
      }),
    });
    if (!response.ok)
      throw new Error(
        t(
          '操作未完成，请重新从启动器打开认证页。',
          'Action did not complete. Please reopen the sign-in page from the launcher.',
        ),
      );
    const result = await response.json();
    if (result.type === 'error')
      throw new Error(
        t(
          '操作未完成，请稍后重试或重新打开认证页。',
          'Action did not complete. Please try again or reopen the sign-in page.',
        ),
      );
    if (!result.snapshot) return; // ack is acceptance, not login completion
    snapshot = result.snapshot;
    document.getElementById('attempt').textContent = snapshot.deviceAttempt
      ? t(
          `用户码：${snapshot.deviceAttempt.userCode}；有效至 ${new Date(snapshot.deviceAttempt.expiresAt).toLocaleTimeString('zh-CN')}。请在自己刚发起的门户中逐字核对。`,
          `User code: ${snapshot.deviceAttempt.userCode} (valid until ${new Date(snapshot.deviceAttempt.expiresAt).toLocaleTimeString('en-US')}). Verify it verbatim in the portal you just opened.`,
        )
      : '';
    status.textContent = {
      signed_out: t(
        '未登录，可继续使用本地 DSH。',
        'Signed out. You can continue using local DSH.',
      ),
      authenticating: t(
        '请在系统浏览器中的门户完成登录并批准设备。',
        'Complete sign-in and approve this device in the portal opened in your system browser.',
      ),
      authenticated: t(
        '平台已登录，请返回当前 DSH。',
        'Signed in to the platform. You can return to DSH.',
      ),
      unreachable: t(
        '平台暂不可达，可跳过使用本地 DSH。',
        'Platform is temporarily unreachable. You can skip and use local DSH.',
      ),
      revoked: t(
        '平台授权已撤销，请重新登录。',
        'Platform authorization was revoked. Please sign in again.',
      ),
      reauth_required: t('请重新登录。', 'Please sign in again.'),
    }[snapshot.state];
    if (
      siteLoginOnly &&
      !['authenticated', 'authenticating'].includes(snapshot.state)
    )
      status.textContent += t(
        ' 请返回 Auriga Desktop 登录弹窗连接内网站点。',
        ' Please return to the Auriga Desktop sign-in dialog to connect to the internal site.',
      );
    if (siteLoginOnly && snapshot.state === 'authenticating')
      status.textContent = t(
        '请在 Auriga Desktop 登录弹窗中完成认证。',
        'Please complete authentication in the Auriga Desktop sign-in dialog.',
      );
    if (snapshot.reason === 'platform_rejected')
      status.textContent = t(
        '平台拒绝登录请求，请联系管理员检查客户端配置。',
        'The platform rejected the sign-in request. Ask your administrator to check the client configuration.',
      );
    if (snapshot.loginError?.code === 'clock_skew')
      status.textContent = t(
        '本机系统时间与云平台时间偏差过大，请同步系统时间后重新登录。',
        'This device clock is too far out of sync with the platform. Sync your system time and sign in again.',
      );
    if (snapshot.loginError)
      status.textContent += ` ${snapshot.loginError.code} (${snapshot.loginError.correlationId})`;
  }
  try {
    const response = await fetch('/loopback/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket,
        clientNonce: btoa(
          String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
        )
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replaceAll('=', ''),
      }),
    });
    if (!response.ok) throw new Error();
    session = await response.json();
    await command('snapshot');
    for (const [id, action, localLogin] of [
      ['login', 'open_login'],
      ['cancel', 'cancel_login'],
      ['skip', 'skip_login'],
      ['local-login', 'skip_login', true],
    ]) {
      const button = document.getElementById(id);
      if (!(button instanceof HTMLButtonElement)) throw new Error();
      if (siteLoginOnly && action === 'open_login') {
        button.hidden = true;
        continue;
      }
      button.disabled = false;
      button.onclick = () =>
        command(action, localLogin).catch((e) => {
          status.textContent = e.message;
        });
    }
    setInterval(
      () =>
        command('snapshot').catch(() => {
          status.textContent = t(
            '认证页连接已失效，请从启动器重新打开。',
            'Sign-in page connection expired. Please reopen from the launcher.',
          );
        }),
      2000,
    );
  } catch {
    status.textContent = t(
      '认证页票据已失效。请关闭本页，并从 Auriga Desktop 启动器重新打开。',
      'Sign-in page ticket has expired. Close this page and reopen it from the Auriga Desktop launcher.',
    );
  }
})();
