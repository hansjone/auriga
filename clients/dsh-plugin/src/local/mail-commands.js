import { fail, validText } from './mail-service.js';

/** Only accept a live interactive turn. The native prompt adapter also emits
 * user messages for incoming network traffic, with a fixed external header.
 * @param {any} session */
export function mailCommand(session) {
  let text = '';
  for (let i = session.seq - 1; i >= session.firstLiveSeq; i--) {
    const event = session.eventAt(i);
    if (!event || event.type === 'turn/end') break;
    if (event.type === 'turn/start') {
      if (text) return { start: i, time: event.time, text };
      break;
    }
    if (event.type !== 'user/message') continue;
    const { source, content } = event.data;
    if (source?.kind === 'schedule' || source?.kind === 'goal') break;
    if (source?.kind !== 'user') continue;
    if (!validText(source.rpcId, 512)) break;
    const prompt = content
      .filter((/** @type {any} */ part) => part.type === 'text')
      .map((/** @type {any} */ part) => part.text)
      .join('\n')
      .trim();
    if (!prompt || prompt.includes('[外部网络消息：')) break;
    text ||= prompt;
  }
  return fail('common.forbidden');
}

/** A conservative guard against accidental sends from read/draft requests.
 * The skill still resolves recipients, context, and the user's intent.
 * @param {string} text */
export function requestsSend(text) {
  const command = text
    .split(/(?:正文|内容)(?:写|是|为)?[：:]/, 1)[0]
    .replace(/[“「"][^”」"]*[”」"]/gu, '');
  if (
    /(?:不[要用必能可]?|别|暂缓|禁止|无需|勿|先不|未|已|有没有|查看|查询|看看|怎么|如何|是否|要不要|建议|草拟|起草|拟一|帮我写).{0,10}(?:发|回|寄)|(?:只|仅).{0,5}(?:草稿|草拟|起草|写)|\b(?:do not|don’t|don't|never|how (?:to|should)|should I|check|read|list|summarize|draft (?:a|an|only|the))\b/iu.test(
      command,
    )
  )
    return false;
  return /(?:发(?:一|个|封|送|出|给|邮|信|吧|到|往|下|这|那|上|过|至)|回(?:复|信|邮|一|个|他|她|给|下)|寄(?:出|给|送))|\b(?:send|reply|forward|respond|email (?!me\b))\b/iu.test(
    command,
  );
}
