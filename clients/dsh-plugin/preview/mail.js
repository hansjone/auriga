import React from 'react';
import { createMailUI } from '../src/shell/mail.js';

// Memory-only fixture for ?mail. Simulate a lost receipt once with &retry.
const query = new URLSearchParams(globalThis.location.search);
export const mailPreview = query.has('mail');
let loseReceipt = query.has('retry');
const account = {
  displayName: '周宁',
  subject: globalThis.crypto.randomUUID(),
};
const contacts = ['陈安', '宋凡', '李嘉', 'Ivy Lin'].map((displayName) => ({
  memberId: globalThis.crypto.randomUUID(),
  displayName,
}));
const inbox = [
  [
    '下周的演示安排',
    '周宁，你好！\n\n周三下午三点的演示可以提前半小时吗？我整理了新的讲解顺序，届时一起确认。\n\n陈安',
  ],
  ['项目资料已整理', '收到你的更新。资料已按日期排序，周会上可以直接查看。'],
  ['关于会议记录', '辛苦啦，周一见。'],
].map(([subject, text], i) => ({
  id: globalThis.crypto.randomUUID(),
  senderId: contacts[i].memberId,
  senderName: contacts[i].displayName,
  recipientId: account.subject,
  recipientName: account.displayName,
  subject,
  text,
  createdAt: new Date(Date.now() - i * 7200000).toISOString(),
  viaAgent: i === 1,
  autoReply: false,
  handling: ['pending', 'done', 'ignored'][i],
  ...(i ? { readAt: new Date().toISOString() } : {}),
}));
const sent = new Map();
let enabled = false;
async function request(action, input = {}) {
  if (action === 'list')
    return {
      items:
        input.folder === 'inbox' ? inbox.slice() : [...sent.values()].reverse(),
      unreadCount: inbox.filter((item) => !item.readAt).length,
    };
  if (action === 'read') {
    const row = [...inbox, ...sent.values()].find((r) => r.id === input.id);
    if (input.folder === 'inbox') row.readAt ??= new Date().toISOString();
    return row;
  }
  if (action === 'contacts')
    return {
      items: contacts.filter((c) =>
        c.displayName.toLowerCase().includes(input.query?.toLowerCase() ?? ''),
      ),
    };
  if (action === 'send') {
    if (!sent.has(input.requestId))
      sent.set(input.requestId, {
        ...input,
        id: globalThis.crypto.randomUUID(),
        senderId: account.subject,
        senderName: account.displayName,
        viaAgent: false,
        autoReply: false,
        recipientName: contacts.find((c) => c.memberId === input.recipientId)
          .displayName,
        createdAt: new Date().toISOString(),
      });
    if (input.replyTo)
      inbox.find((row) => row.id === input.replyTo).handling = 'replied';
    if (loseReceipt) {
      loseReceipt = false;
      throw new Error('common.unavailable');
    }
    return sent.get(input.requestId);
  }
  if (action === 'settings') return { enabled };
  if (action === 'authorize') enabled = input.enabled;
  if (action === 'mark')
    inbox.find((row) => row.id === input.id).handling = input.handling;
  return {};
}
const Mail = createMailUI(React, ({ primary, ...props }) =>
  React.createElement('button', {
    ...props,
    type: 'button',
    className: primary ? 'auriga-primary' : '',
  }),
);
export function PreviewMail({ active, onBadge }) {
  return React.createElement(Mail, {
    request,
    active,
    account,
    onBadge,
    locale: query.has('en') ? 'en' : 'zh',
  });
}
