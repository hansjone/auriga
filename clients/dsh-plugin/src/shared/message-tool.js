// @ts-nocheck
import { remoteParameters } from '../network/remote/manager.js';
import { formatAddress, parseAddressText } from '../network/host/address.js';
import { snapshotInput } from '../network/tools/json-input.js';
import { executionSession } from './task-context.js';
import { fail } from './protocol.js';

/** Retry with the current native session and the same signed v2 context as send. */
export function installSharedMessageJoinTool(ctx, join) {
  return ctx.tools.register({
    name: 'auriga_network_join',
    description: '当前会话的消息网络临时故障时，重试登记并返回会话地址。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, execution) {
      const input = snapshotInput(args);
      if (
        !input ||
        Array.isArray(input) ||
        typeof input !== 'object' ||
        Object.keys(input).length
      )
        fail('common.validation_failed');
      const sessionId = executionSession(ctx, execution);
      execution.signal?.throwIfAborted();
      const address = await join(sessionId, execution.signal, execution);
      execution.signal?.throwIfAborted();
      return { status: 'registered', address: formatAddress(address) };
    },
  });
}

/** Remote actions are bound to a real current member session. The historical
 * "to" field is an alias for an explicit session target on this transport. */
export function installSharedMessageTool(
  ctx,
  {
    settings,
    messaging,
    send = (...args) => {
      if (!ctx.aurigaShared?.downstream?.send) fail('common.unavailable');
      return ctx.aurigaShared.downstream.send(...args);
    },
  },
) {
  const parameters = JSON.parse(JSON.stringify(remoteParameters));
  parameters.properties.to = parameters.properties.target;
  delete parameters.properties.thread;
  function normalize(raw) {
    const input = snapshotInput(raw);
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).some(
        (key) => !Object.hasOwn(parameters.properties, key),
      ) ||
      (Object.hasOwn(input, 'target') && Object.hasOwn(input, 'to')) ||
      Object.hasOwn(input, 'tasks')
    )
      fail('common.validation_failed');
    const { to, ...request } = input;
    if (Object.hasOwn(input, 'to') || Object.hasOwn(input, 'target')) {
      const address = parseAddressText(
        Object.hasOwn(input, 'to') ? to : input.target,
        settings().messageTrust?.realm ?? null,
      );
      if (address.local === '0' || address.node === '0')
        fail('common.validation_failed');
      request.target = formatAddress(address);
    }
    return request;
  }
  function detach(args) {
    const group =
      args &&
      typeof args === 'object' &&
      Object.getOwnPropertyDescriptor(args, 'tasks');
    if (!group) return normalize(args);
    const values = group.value;
    if (
      !group.enumerable ||
      !Array.isArray(values) ||
      values.length < 1 ||
      values.length > 8 ||
      Reflect.ownKeys(values).length !== values.length + 1 ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(args)) ||
      Reflect.ownKeys(args).some((k) => !['action', 'tasks'].includes(k))
    )
      fail('common.validation_failed');
    const action = Object.getOwnPropertyDescriptor(args, 'action');
    if (action && action.value !== 'delegate') fail('common.validation_failed');
    return {
      tasks: Array.from({ length: values.length }, (_, i) => {
        const item = Object.getOwnPropertyDescriptor(values, i);
        if (!item?.enumerable || item.value === undefined)
          fail('common.validation_failed');
        return normalize(item.value);
      }),
    };
  }
  return ctx.tools.register({
    name: 'auriga_send_message',
    description:
      '向已开启接收的 Auriga 成员会话委派任务。使用完整会话地址，双方须开启接收网络消息。使用同一 taskId 追问、查询结果或取消。共享会话请主动查询结果，宿主自动回传，无需回信。',
    parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, execution) {
      const request = detach(args);
      const id = executionSession(ctx, execution);
      execution.signal?.throwIfAborted();
      const owner = messaging ?? ctx.aurigaShared?.messaging;
      if (!owner?.remoteFor) fail('common.unavailable');
      const remote = await owner.remoteFor(id);
      if (executionSession(ctx, execution) !== id || execution.signal?.aborted)
        fail();
      const result = await remote.execute(request, execution, send);
      if (
        executionSession(ctx, execution) !== id ||
        execution.signal?.aborted ||
        (await owner.remoteFor(id)) !== remote
      )
        fail();
      return result;
    },
  });
}
