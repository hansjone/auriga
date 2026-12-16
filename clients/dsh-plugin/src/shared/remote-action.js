import { fail } from './protocol.js';
// Map only supported remote controls to their existing host permission.
// Local subagent controls never enter a shared browser channel.
/** @param {any} input */
export function remoteAction(input) {
  const { sessionId, action, taskId, roundId } = input ?? {};
  const keys = Object.keys(input ?? {})
    .sort()
    .join(',');
  if (typeof sessionId !== 'string' || !sessionId)
    fail('common.validation_failed');
  if (
    (action === 'list' || action === 'summary') &&
    keys === 'action,sessionId'
  )
    return 'session/page';
  if (
    action === 'detail' &&
    keys === 'action,sessionId,side,taskId' &&
    typeof taskId === 'string' &&
    taskId &&
    (input.side === 'parent' || input.side === 'worker')
  )
    return 'session/page';
  if (
    typeof taskId !== 'string' ||
    !taskId ||
    typeof roundId !== 'string' ||
    !roundId
  )
    fail('common.validation_failed');
  if (action === 'cancel' && keys === 'action,roundId,sessionId,taskId')
    return 'session/cancel';
  if (
    action === 'download' &&
    keys === 'action,artifactId,roundId,sessionId,taskId' &&
    typeof input.artifactId === 'string' &&
    /^[a-f0-9]{64}$/.test(input.artifactId)
  )
    return 'session/page';
  if (
    typeof input.text === 'string' &&
    input.text.trim() &&
    input.text.length <= 2048 &&
    (((action === 'steer' || action === 'continue') &&
      keys === 'action,roundId,sessionId,taskId,text') ||
      (action === 'answer' &&
        keys === 'action,questionId,roundId,sessionId,taskId,text' &&
        typeof input.questionId === 'string' &&
        input.questionId))
  )
    return 'session/prompt';
  return fail('common.validation_failed');
}
