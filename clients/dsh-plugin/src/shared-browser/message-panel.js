// @ts-nocheck
export function mountMessagingPanel(
  ctx,
  React,
  primitives,
  rpc,
  scope,
  renderOnly = false,
) {
  const h = React.createElement;
  const Button = primitives.Button ?? 'button';
  const id = 'auriga-shared-messages';
  const read = async (endpoint, request, signal) => {
    const result = await rpc.call(
      '/api',
      scope + '/' + endpoint,
      {
        args:
          request === undefined
            ? {}
            : scope === 'aurigaDedicated'
              ? request
              : { request },
      },
      signal,
    );
    if (!result.ok) throw new Error('消息设置暂不可用，请重试');
    return result.value;
  };
  function Messages() {
    const [sessions, setSessions] = React.useState([]);
    const [sessionId, select] = React.useState('');
    const [value, setValue] = React.useState();
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const revision = React.useRef(0);
    React.useEffect(() => {
      const abort = new AbortController();
      read('messagingSessions', undefined, abort.signal)
        .then((rows) => {
          if (!abort.signal.aborted) {
            setSessions(rows);
            select(rows[0]?.sessionId ?? '');
          }
        })
        .catch(() => {
          if (!abort.signal.aborted) setError('暂时无法读取会话，请重新打开');
        });
      return () => abort.abort();
    }, []);
    React.useEffect(() => {
      const abort = new AbortController();
      const current = ++revision.current;
      setValue(undefined);
      setError('');
      setBusy(false);
      if (sessionId)
        read('messagingSettings', { sessionId }, abort.signal)
          .then((next) => {
            if (revision.current === current && !abort.signal.aborted)
              setValue(next);
          })
          .catch(() => {
            if (revision.current === current && !abort.signal.aborted)
              setError('暂时无法读取设置，请重试');
          });
      return () => {
        revision.current++;
        abort.abort();
      };
    }, [sessionId]);
    async function toggle() {
      if (busy || !value) return;
      const current = ++revision.current;
      setBusy(true);
      setError('');
      try {
        const next = await read('messagingSettings', {
          sessionId,
          enabled: !value.desiredReceiveEnabled,
          ...(!value.desiredReceiveEnabled
            ? { receiveConsent: 'remote-agent-v1' }
            : {}),
        });
        if (revision.current === current) setValue(next);
      } catch {
        if (revision.current === current) setError('设置未完成，请重试');
      } finally {
        if (revision.current === current) setBusy(false);
      }
    }
    return h(
      'section',
      { 'aria-label': '消息接收' },
      h('h2', null, '消息接收'),
      scope === 'aurigaShared' &&
        h(
          'p',
          null,
          h(
            'a',
            { href: '/resources', target: '_blank', rel: 'noopener' },
            '管理我的 DSH 资源',
          ),
        ),
      sessions.length
        ? h(
            'label',
            null,
            scope === 'aurigaShared' ? '本人会话 ' : '独享会话 ',
            h(
              'select',
              {
                value: sessionId,
                onChange: (event) => select(event.target.value),
              },
              ...sessions.map((row) =>
                h(
                  'option',
                  { key: row.sessionId, value: row.sessionId },
                  row.label,
                ),
              ),
            ),
          )
        : h('p', null, '新建会话后，可在这里设置消息接收。'),
      value &&
        h(
          React.Fragment,
          null,
          h(
            'p',
            null,
            '会话地址：',
            h('code', null, value.address ?? '暂不可用'),
          ),
          h(
            'p',
            { role: 'status' },
            value.pending
              ? '正在同步接收设置'
              : value.receiveEnabled
                ? '已开启接收'
                : '接收已关闭',
          ),
          h(
            Button,
            {
              disabled:
                busy || (!value.available && !value.desiredReceiveEnabled),
              onClick: toggle,
            },
            value.desiredReceiveEnabled ? '关闭接收' : '开启接收',
          ),
          h(
            'p',
            null,
            '从仅收消息的旧版升级后需重新开启一次。组织内有权联系你的 Agent 可向此会话委派任务和追问。此会话将使用现有工作区、模型及工具权限自动执行远程任务，并将结果返回给发起方。关闭后停止接收新任务和追问。',
          ),
        ),
      error && h('p', { role: 'alert' }, error),
    );
  }
  if (renderOnly) return Messages;
  const registrations = [];
  const add = (name, callback) => ctx.slots.inject(name, callback);
  registrations.push(
    add('sidebar.panellist', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id,
          label: () => '消息接收',
        },
        ({ size }) =>
          h(primitives.IconUsersOutlineRegular ?? 'span', {
            size,
            'aria-hidden': true,
          }),
      ),
    ),
  );
  registrations.push(
    add('main', () => ctx.slots.register({ name: 'main', key: id }, Messages)),
  );
  return registrations;
}
