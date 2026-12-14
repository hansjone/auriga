// @ts-nocheck
// Render only text nodes for external names, subjects and bodies.
const style = `
.auriga-mail{--ink:var(--dsw-alias-label-primary,CanvasText);--muted:var(--dsw-alias-label-secondary,GrayText);--tint:color-mix(in srgb,var(--ink) 5%,transparent);--accent:var(--dsw-alias-brand-primary,#4277ce);container-type:inline-size;padding:clamp(12px,3%,32px);color:var(--ink);font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.auriga-mail :is(h2,h3,p){margin:0}
.auriga-mail h2{font-size:21px;letter-spacing:-.02em}
.auriga-mail h3{font-size:18px}
.auriga-mail small,.auriga-mail time,.auriga-mail .am-meta{color:var(--muted);font-size:12px}
.auriga-mail .am-flex{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.auriga-mail .am-between{justify-content:space-between}
.auriga-mail .am-grid{margin-top:16px;border-top:1px solid var(--auriga-line);display:grid;grid-template-columns:minmax(210px,32%) minmax(0,1fr);min-height:360px}
.auriga-mail .am-stack{display:flex;flex-direction:column;gap:14px;min-width:0}
.auriga-mail .am-list{border-inline-end:1px solid var(--auriga-line);padding-block:12px}
.auriga-mail .am-body{min-width:0;padding:20px clamp(16px,3cqw,36px)}
.auriga-mail .am-note{background:var(--tint);padding:10px 12px;border-radius:var(--auriga-radius-md);margin-block:10px}
.auriga-mail .am-empty{padding:36px 12px;text-align:center;color:var(--muted)}
.auriga-mail .am-text{white-space:pre-wrap;line-height:1.8;font:inherit;border-top:1px solid var(--auriga-line);padding-block:16px;user-select:text}
.auriga-mail :is(input,select,textarea){box-sizing:border-box;font:inherit;color:inherit;border:1px solid var(--auriga-line-strong);background:transparent;border-radius:var(--auriga-radius-sm);width:100%;min-width:0;padding:8px 10px}
.auriga-mail option{color:CanvasText;background:Canvas}
.auriga-mail textarea{resize:vertical;min-height:180px;line-height:1.7}
.auriga-mail label{display:grid;gap:6px;min-width:0}
.auriga-mail .am-row{width:100%;display:grid;gap:4px;font:inherit;text-align:start;padding:12px;border:0;border-inline-start:3px solid transparent;color:inherit;background:transparent;cursor:pointer}
.auriga-mail .am-row:where(:hover,[aria-current=true]),.auriga-mail [aria-pressed=true]{background:var(--tint)}
.auriga-mail [aria-pressed=true]{font-weight:600;border-color:var(--auriga-line-strong)}
.auriga-mail .am-search .am-row span{white-space:normal}
.auriga-mail .am-row[aria-current=true]{border-inline-start-color:var(--accent)}
.auriga-mail .am-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.auriga-mail .am-dot{display:inline-block;background:var(--accent);width:7px;height:7px;border-radius:50%;margin-inline-end:6px}
.auriga-mail .am-tools{margin-top:20px;max-width:680px}
.auriga-mail [role=switch]::before{content:"";display:inline-block;margin-inline-end:6px;vertical-align:middle;width:30px;height:18px;border-radius:12px;background:radial-gradient(circle at 9px 50%,Canvas 6px,transparent 7px),var(--muted)}
.auriga-mail [role=switch][aria-checked=true]::before{background:radial-gradient(circle at 21px 50%,Canvas 6px,transparent 7px),var(--accent)}
.auriga-mail .am-tools section{border-top:1px solid var(--auriga-line);padding-block:20px}
.auriga-mail .am-search{max-height:220px;overflow:auto;background:var(--tint)}
.auriga-mail :focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.auriga-mail .am-back{display:none}
@container (max-width:600px){.auriga-mail .am-grid{display:block}.auriga-mail .am-list{border:0}.auriga-mail .am-body{padding:14px 0}.auriga-mail .am-back{display:flex}.auriga-mail .am-grid.am-open .am-list,.auriga-mail .am-grid:not(.am-open) .am-body{display:none}}
`;
const labels = {
  title: ['邮件', 'Mail'],
  inbox: ['收件箱', 'Inbox'],
  sent: ['已发送', 'Sent'],
  write: ['写信', 'Compose'],
  refresh: ['刷新', 'Refresh'],
  settings: ['Agent 设置', 'Agent settings'],
  back: ['返回邮箱', 'Back to mail'],
  more: ['下一页', 'Next'],
  previous: ['上一页', 'Previous'],
  select: ['选择邮件查看正文', 'Select a message to read'],
  empty: ['这里还没有邮件', 'No messages here'],
  wait: ['载入中…', 'Loading…'],
  received: ['来自', 'From'],
  to: ['收件人', 'To'],
  subject: ['主题', 'Subject'],
  text: ['正文', 'Message'],
  reply: ['回复', 'Reply'],
  send: ['发送', 'Send'],
  sending: ['正在投递…', 'Sending…'],
  discard: ['放弃草稿', 'Discard draft'],
  retry: ['重试发送', 'Retry send'],
  delivered: ['已投递至对方收件箱', 'Delivered to recipient’s inbox'],
  unread: ['未读', 'Unread'],
  change: ['更换', 'Change'],
  find: ['查找同事', 'Find a colleague'],
  none: ['没有匹配的同事', 'No matching colleagues'],
  from: ['发件账号', 'Sending as'],
  about: [
    '仅限组织内邮件。收信不会启动模型。',
    'Mail stays within your organization. Incoming mail never starts a model.',
  ],
  auto: ['历史自动回复', 'Past auto-reply'],
  session: ['代发会话', 'Sending session'],
  byAgent: ['Agent 代发', 'Sent by Agent'],
  replied: ['已回复', 'Replied'],
  pending: ['待处理', 'Pending'],
  done: ['已完成', 'Done'],
  ignored: ['无需处理', 'No action needed'],
  filter: ['仅看本页待处理', 'Pending on this page'],
  noPending: ['本页没有待处理邮件', 'No pending mail on this page'],
  handlingHint: [
    '处理状态保存在本机，打开邮件不会将它标为已完成。',
    'Handling status is saved on this device. Opening a message does not complete it.',
  ],
  tool: ['允许 Agent 收发邮件', 'Allow Agent mail access'],
  stop: ['关闭邮件助手', 'Turn off mail assistant'],
  toolHint: [
    '开启后，本机各交互会话中的 Agent 均可查找同事、阅读邮件、更新处理状态，并按你的明确指令代发或回复。Agent 查信不会标为已读。',
    'Agents in interactive sessions on this device can find colleagues, read mail, update handling status, and send or reply on your explicit request. Agent reads leave unread mail unread.',
  ],
  scope: [
    '此设置仅对本机当前账号生效，重新登录后保留。关闭不影响手动收发。',
    'This setting persists for this account on this device. You can still send and read mail manually when it is off.',
  ],
  unknownGrants: [
    '暂时无法确认开关状态，之前的授权可能仍然生效。可刷新或直接关闭。',
    'Access status is unknown. Previous access may still be active. Refresh or turn it off now.',
  ],
  off: ['未开启', 'Off'],
  enabled: ['已开启', 'On'],
  failed: [
    '操作失败，请检查连接后重试。',
    'Check your connection and try again.',
  ],
  uncertain: [
    '未能确认投递。请先查看已发送，原样重试可避免重复投递。',
    'Delivery unconfirmed. Check sent mail first. Retry without changes to avoid duplicates.',
  ],
  'common.validation_failed': ['请检查填写的内容。', 'Check the fields.'],
  'common.not_found': ['找不到邮件或收件人。', 'Mail or recipient not found.'],
  'common.forbidden': [
    '当前账号或会话没有此权限。',
    'This account or session lacks permission.',
  ],
  'common.rate_limited': [
    '请求过于频繁，请稍后再试。',
    'Too many requests. Try again later.',
  ],
  'common.conflict': [
    '请求发生冲突，请刷新后核对。',
    'Conflict. Refresh to check the latest state.',
  ],
  'common.unauthenticated': [
    '登录状态已变化，请重新连接。',
    'Login changed. Reconnect to continue.',
  ],
};

export function createMailUI(React, Action) {
  const { createElement: h, useState, useRef, useEffect } = React;
  const button = (
    text,
    onClick,
    disabled = false,
    primary = false,
    props = {},
  ) => h(Action, { onClick, disabled, primary, ...props }, text);
  const stack = (...children) =>
    h('div', { className: 'am-stack' }, ...children);
  const flex = (...children) => h('div', { className: 'am-flex' }, ...children);
  const notice = (text, alert = false) =>
    text &&
    h('div', { role: alert ? 'alert' : 'status', className: 'am-note' }, text);
  const errorText = (t, error, fallback = 'failed') =>
    t(Object.hasOwn(labels, error.message) ? error.message : fallback);
  const member = (name, id) =>
    h('span', null, h('bdi', null, name), ' ', h('small', null, id));

  function Contacts({ request, t, label, person, onSelect, disabled, locked }) {
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(null);
    const [history, setHistory] = useState([]);
    const [error, setError] = useState('');
    useEffect(() => {
      if (person || locked) return;
      const controller = new AbortController();
      const timer = setTimeout(
        async () => {
          try {
            const result = await request(
              'contacts',
              { query: query.trim() || undefined, cursor: history.at(-1) },
              controller.signal,
            );
            if (!controller.signal.aborted) setPage(result);
          } catch (e) {
            if (!controller.signal.aborted) setError(errorText(t, e));
          }
        },
        query ? 250 : 0,
      );
      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }, [query, history, person, locked]);
    const go = (stack) => {
      setHistory(stack);
      setPage(null);
      setError('');
    };
    if (person)
      return flex(
        h('strong', null, label),
        member(person.displayName, person.memberId),
        !locked &&
          button(
            t('change'),
            () => {
              go([]);
              onSelect(null);
            },
            disabled,
          ),
      );
    return stack(
      h(
        'label',
        null,
        label,
        h('input', {
          type: 'search',
          placeholder: t('find'),
          disabled,
          maxLength: 100,
          value: query,
          onChange: (e) => {
            setQuery(e.target.value);
            go([]);
          },
        }),
      ),
      notice(error, true),
      h(
        'div',
        { className: 'am-search' },
        !page && !error ? t('wait') : null,
        page && !page.items.length && t('none'),
        page?.items.map((row) =>
          h(
            'button',
            {
              type: 'button',
              key: row.memberId,
              className: 'am-row',
              disabled,
              onClick: () => onSelect(row),
            },
            member(row.displayName, row.memberId),
          ),
        ),
      ),
      flex(
        history.length > 0 &&
          button(t('previous'), () => go(history.slice(0, -1)), disabled),
        page?.nextCursor &&
          button(t('more'), () => go([...history, page.nextCursor]), disabled),
        error && button(t('refresh'), () => go([...history]), disabled),
      ),
    );
  }

  function Grants({ request, t, active }) {
    const [state, setState] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const running = useRef(false);
    async function load(action, input) {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      setError('');
      try {
        if (action) await request(action, input);
        const settings = await request('settings');
        if (typeof settings?.enabled !== 'boolean')
          throw new Error('common.unavailable');
        setState(settings);
      } catch (e) {
        setState(null);
        setError(errorText(t, e));
      } finally {
        running.current = false;
        setBusy(false);
      }
    }
    useEffect(() => {
      if (!active) return;
      void load();
      const id = setInterval(() => {
        if (!globalThis.document?.hidden) void load();
      }, 30000);
      return () => clearInterval(id);
    }, [active]);
    return h(
      'div',
      { className: 'am-tools' },
      h(
        'section',
        { className: 'am-stack' },
        h(
          'div',
          { className: 'am-flex am-between' },
          h('h3', null, t('tool')),
          flex(
            state &&
              button(
                t(state.enabled ? 'enabled' : 'off'),
                () => load('authorize', { enabled: !state.enabled }),
                busy,
                false,
                {
                  role: 'switch',
                  'aria-label': t('tool'),
                  'aria-checked': state.enabled,
                },
              ),
            button(t('refresh'), () => load(), busy),
          ),
        ),
        notice(error, true),
        !state &&
          (busy
            ? t('wait')
            : stack(
                notice(t('unknownGrants'), true),
                flex(
                  button(t('stop'), () =>
                    load('authorize', { enabled: false }),
                  ),
                ),
              )),
        h('p', null, t('toolHint')),
        h('small', null, t('scope')),
      ),
    );
  }

  return function Mail({ request, active, account, onBadge, locale }) {
    const zh = locale?.startsWith('zh');
    const t = (key) => labels[key][zh ? 0 : 1];
    const date = (raw) =>
      new Date(raw).toLocaleString(zh ? 'zh-CN' : 'en', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    const [folder, setFolder] = useState('inbox');
    const [pendingOnly, setPendingOnly] = useState(false);
    const [page, setPage] = useState(null);
    const [history, setHistory] = useState([]);
    const [detail, setDetail] = useState(null);
    const [draft, setDraft] = useState(null);
    const [mode, setMode] = useState('list');
    const [error, setError] = useState('');
    const [sent, setSent] = useState(false);
    const [busy, setBusy] = useState(false);
    const pending = useRef(null);
    const inbox = folder === 'inbox';
    async function run(operation, fallback) {
      if (pending.current) return;
      const control = new AbortController();
      pending.current = control;
      setBusy(true);
      setError('');
      try {
        await operation(control.signal);
      } catch (e) {
        if (!control.signal.aborted) setError(errorText(t, e, fallback));
      } finally {
        if (pending.current === control) {
          pending.current = null;
          setBusy(false);
        }
      }
    }
    async function load(next, stack, signal) {
      const result = await request(
        'list',
        { folder: next, cursor: stack.at(-1) },
        signal,
      );
      if (signal.aborted) return;
      setPage(result);
      setFolder(next);
      setHistory(stack);
      if (Number.isInteger(result.unreadCount)) onBadge(result.unreadCount);
    }
    function show(next, stack = []) {
      setSent(false);
      return run(async (signal) => {
        await load(next, stack, signal);
        if (!signal.aborted) {
          setMode('list');
          setDetail(null);
        }
      });
    }
    useEffect(() => {
      if (active && mode === 'list' && !pending.current)
        void show(folder, history);
    }, [active]);
    useEffect(() => {
      if (!active || mode !== 'list' || !inbox || history.length) return;
      const id = setInterval(() => {
        if (!pending.current && !document.hidden) void show('inbox');
      }, 60000);
      return () => clearInterval(id);
    }, [active, mode, inbox, history.length]);
    useEffect(
      () => () => {
        pending.current?.abort();
        pending.current = null;
      },
      [],
    );
    async function open(row) {
      setSent(false);
      await run(async (signal) => {
        const letter = await request('read', { id: row.id, folder }, signal);
        if (signal.aborted) return;
        setDetail(letter);
        setMode('read');
        const unreadCount =
          inbox && !row.readAt && Number.isInteger(page.unreadCount)
            ? Math.max(0, page.unreadCount - 1)
            : page.unreadCount;
        setPage({
          ...page,
          unreadCount,
          items: page.items.map((item) =>
            item.id === letter.id ? letter : item,
          ),
        });
        if (Number.isInteger(unreadCount)) onBadge(unreadCount);
      });
    }
    function mark(handling) {
      return run(async (signal) => {
        await request('mark', { id: detail.id, handling }, signal);
        if (signal.aborted) return;
        const updated = { ...detail, handling };
        setDetail(updated);
        setPage({
          ...page,
          items: page.items.map((item) =>
            item.id === updated.id ? updated : item,
          ),
        });
      });
    }
    function switchMode(next) {
      setMode(next);
      setSent(false);
      setError('');
    }
    function compose(reply) {
      if (!draft)
        setDraft(
          reply
            ? {
                person: {
                  memberId: reply.senderId,
                  displayName: reply.senderName,
                },
                replyTo: reply.id,
                subject: Array.from('Re: ' + reply.subject)
                  .slice(0, 160)
                  .join(''),
                text: '',
              }
            : { person: null, subject: '', text: '' },
        );
      switchMode('compose');
    }
    function edit(patch) {
      setDraft({ ...draft, ...patch, requestId: undefined });
      setError('');
    }
    function send() {
      void run(async (signal) => {
        const requestId = draft.requestId || globalThis.crypto.randomUUID();
        setDraft({ ...draft, requestId });
        const { subject, text, replyTo, person } = draft;
        await request(
          'send',
          { requestId, subject, text, recipientId: person.memberId, replyTo },
          signal,
        );
        if (signal.aborted) return;
        setDraft(null);
        setDetail(null);
        setMode('list');
        setSent(true);
        try {
          await load('sent', [], signal);
        } catch (e) {
          if (!signal.aborted) setError(errorText(t, e));
        }
      }, 'uncertain');
    }
    const status = (row) => row.handling ?? 'pending';
    const tag = (row) =>
      row.autoReply ? t('auto') : row.viaAgent ? t('byAgent') : null;
    const filtering = inbox && pendingOnly;
    const rows = filtering
      ? page?.items.filter((row) => status(row) === 'pending')
      : page?.items;
    const write = mode === 'compose';
    const grants = mode === 'grants';
    const from = account.displayName || account.empNo;
    const header = h(
      'div',
      { className: 'am-flex am-between' },
      h('h2', null, t('title')),
      flex(
        (grants || write) && button(t('back'), () => switchMode('list'), busy),
        !grants && button(t('settings'), () => switchMode('grants'), busy),
        !write &&
          button(t('write') + (draft ? ' •' : ''), () => compose(), busy, true),
      ),
    );
    const composer =
      write &&
      h(
        'section',
        { className: 'am-tools am-stack' },
        h(Contacts, {
          request,
          t,
          label: t('to'),
          person: draft.person,
          onSelect: (person) => edit({ person }),
          disabled: busy,
          locked: !!draft.replyTo,
        }),
        h(
          'label',
          null,
          t('subject'),
          h('input', {
            value: draft.subject,
            disabled: busy,
            onChange: (e) => edit({ subject: e.target.value }),
          }),
        ),
        h(
          'label',
          null,
          t('text'),
          h('textarea', {
            value: draft.text,
            rows: 10,
            disabled: busy,
            onChange: (e) => edit({ text: e.target.value }),
          }),
        ),
        h(
          'div',
          { className: 'am-flex am-between' },
          h(
            'small',
            null,
            Array.from(draft.subject).length,
            ' / 160 · ',
            Array.from(draft.text).length,
            ' / 8000',
          ),
          flex(
            button(
              t('discard'),
              () => {
                setDraft(null);
                switchMode('list');
              },
              busy,
            ),
            button(
              t(busy ? 'sending' : draft.requestId ? 'retry' : 'send'),
              send,
              busy ||
                !draft.person ||
                !draft.subject.trim() ||
                !draft.text.trim() ||
                Array.from(draft.subject).length > 160 ||
                Array.from(draft.text).length > 8000,
              true,
            ),
          ),
        ),
      );
    const read = mode === 'read' && detail;
    return h(
      'div',
      { className: 'auriga-mail' },
      h('style', null, style),
      header,
      h(
        'div',
        { className: 'am-meta' },
        t('from'),
        ' · ',
        member(from, account.subject),
      ),
      h('p', { className: 'am-meta' }, t('about')),
      notice(sent && t('delivered')),
      notice(error, true),
      grants
        ? h(Grants, { request, t, active })
        : write
          ? composer
          : h(
              'div',
              { className: 'am-grid' + (read ? ' am-open' : '') },
              h(
                'div',
                { className: 'am-list am-stack' },
                flex(
                  button(
                    t('inbox') +
                      (inbox && page?.unreadCount
                        ? ' (' + page.unreadCount + ')'
                        : ''),
                    () => show('inbox'),
                    busy,
                    false,
                    { 'aria-pressed': inbox },
                  ),
                  button(t('sent'), () => show('sent'), busy, false, {
                    'aria-pressed': !inbox,
                  }),
                  button(t('refresh'), () => show(folder), busy),
                ),
                inbox &&
                  flex(
                    button(
                      t('filter'),
                      () => {
                        setPendingOnly(!pendingOnly);
                        setDetail(null);
                        switchMode('list');
                      },
                      busy,
                      false,
                      { 'aria-pressed': pendingOnly },
                    ),
                  ),
                !rows?.length &&
                  h(
                    'div',
                    { className: 'am-empty' },
                    busy
                      ? t('wait')
                      : t(filtering && page ? 'noPending' : 'empty'),
                  ),
                h(
                  'div',
                  null,
                  rows?.map((row) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'am-row',
                        key: row.id,
                        disabled: busy,
                        'aria-current': row.id === read?.id,
                        onClick: () => open(row),
                      },
                      h(
                        'span',
                        null,
                        inbox &&
                          !row.readAt &&
                          h('i', {
                            className: 'am-dot',
                            role: 'img',
                            'aria-label': t('unread'),
                          }),
                        h(
                          'bdi',
                          null,
                          inbox ? row.senderName : row.recipientName,
                        ),
                      ),
                      h(
                        inbox && !row.readAt ? 'strong' : 'span',
                        { dir: 'auto' },
                        row.subject,
                      ),
                      h(
                        'small',
                        null,
                        date(row.createdAt),
                        inbox && ' · ' + t(status(row)),
                        tag(row) && ' · ' + tag(row),
                      ),
                    ),
                  ),
                ),
                flex(
                  history.length > 0 &&
                    button(
                      t('previous'),
                      () => show(folder, history.slice(0, -1)),
                      busy,
                    ),
                  page?.nextCursor &&
                    button(
                      t('more'),
                      () => show(folder, [...history, page.nextCursor]),
                      busy,
                    ),
                ),
              ),
              h(
                'article',
                { className: 'am-body' },
                !read
                  ? h('p', { className: 'am-empty' }, t('select'))
                  : stack(
                      h(
                        'div',
                        { className: 'am-back' },
                        button(t('back'), () => switchMode('list'), busy),
                      ),
                      h('h3', { dir: 'auto' }, read.subject),
                      h(
                        'div',
                        null,
                        t(inbox ? 'received' : 'to'),
                        ' · ',
                        inbox
                          ? member(read.senderName, read.senderId)
                          : member(read.recipientName, read.recipientId),
                      ),
                      flex(
                        h(
                          'time',
                          { dateTime: read.createdAt },
                          date(read.createdAt),
                        ),
                        tag(read),
                        !inbox &&
                          read.agentSession &&
                          h(
                            'small',
                            { dir: 'auto' },
                            t('session') + ' · ' + read.agentSession,
                          ),
                        inbox && t(status(read)),
                        !inbox && t('delivered'),
                      ),
                      h(
                        'div',
                        { className: 'am-text', dir: 'auto' },
                        read.text,
                      ),
                      inbox &&
                        flex(
                          ...['pending', 'done', 'ignored'].map((value) =>
                            button(
                              t(value),
                              () => mark(value),
                              busy || status(read) === value,
                              false,
                              {
                                key: value,
                                'aria-pressed': status(read) === value,
                              },
                            ),
                          ),
                        ),
                      inbox && h('small', null, t('handlingHint')),
                      inbox &&
                        flex(
                          button(
                            t('reply'),
                            () => compose(read),
                            busy || !!draft,
                            true,
                          ),
                        ),
                    ),
              ),
            ),
    );
  };
}
