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
    if ('principal' in source || !validText(source.rpcId, 512)) break;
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

/** Filter out quotes, body text, questions, reported speech and negations
 * before looking for an action. The skill still resolves context and targets.
 * @param {string} text */
function instruction(text) {
  const command = text
    .replace(/[“「"][^”」"]*[”」"]/gu, '')
    .split(
      /[：:]|[，,]\s*(?:正文|内容|说|就说|告诉他|告诉她|问|询问|请问|主题|写道)/u,
      1,
    )[0]
    .trim();
  if (
    /(?:不要|不用(?!处理)|不必|不能|不可|别|暂缓|禁止|无需(?!处理)|勿|先不|不许|不想|不准|取消|停止|仅供|只做|仅做)|不(?!用处理).{0,5}(?:发|回|寄|标|改|设)|\b(?:do not|don’t|don't|never|avoid|without)\b/iu.test(
      command,
    )
  )
    return '';
  if (
    /(?:找出|找一下|搜一下|搜索|调出|有没有|查看|查询|查一下|看看|总结|汇总|列出|哪些|哪封|统计|分析|整理|检查|怎么|如何|是否|要不要|建议|能否|需要回复的|发给[^，。！？]{1,30}的(?:信|邮)|已发送|未回复|被标|之前|说过|告诉我|了吗|[？?])|\b(?:how|should|check|read|list|which|what|summarize|show|when|why)\b/iu.test(
      command,
    )
  )
    return '';
  return command;
}

/** @param {string} text */
export function requestsSend(text) {
  const command = instruction(text);
  if (
    /(?:草拟|起草|拟一|写一|帮我写|草稿供|\bdraft (?:a|an|the|only)\b)/iu.test(
      command,
    ) &&
    !/(?:并|然后|后|再|直接|and\s*)(?:帮我)?(?:发|寄|回|send)/iu.test(command)
  )
    return false;
  return /(?:^|请|帮我|替我|给我|麻烦|直接|立即|马上|现在|并|然后|再|后|代我|可以|就|[，,。\s]|(?:把|将|给|向|对).{1,48}?)(?:发(?:一|个|封|送|出|给|邮|信|吧|到|往|下|这|那|上|过|至)|回(?:复|信|邮|一|个|他|她|给|下)|寄(?:出|给|送))|(?:^|\bplease |\band |\bnow )(?:send|reply|forward|respond|email)\b/iu.test(
    command,
  );
}

/** @param {string} text @param {string} handling */
export function requestsMark(text, handling) {
  const command = instruction(text);
  const action =
    /(标记|标为|设为|标成|改成|改为|归为|重新待办|mark|set.*status|reopen)/iu.exec(
      command,
    );
  if (!action) return false;
  const target = command.slice(action.index);
  const states = [
    [/待办|待处理|重新处理|pending|reopen/iu, 'pending'],
    [/无需处理|不用处理|忽略|ignore|no action/iu, 'ignored'],
    [/完成|处理完|done|complete/iu, 'done'],
  ];
  const targets = states.filter(([pattern]) =>
    /** @type {RegExp} */ (pattern).test(target),
  );
  return targets.length === 1 && targets[0][1] === handling;
}
