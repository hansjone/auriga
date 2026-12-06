import { parseAddressText } from '../host/address.js';
import { registrationSession } from '../host/native/host-port.js';

const fields = [
  'displayName',
  'ownerDisplayName',
  'publicId',
  'department',
  'description',
  'clientLabel',
  'role',
];

/** Directory results are names and system addresses only. A lookup grants no send permission.
 * @param {{ctx:any,realm:string,current:()=>void,list:(cursor?:string)=>Promise<any>}} options */
export function registerDirectoryTool({ ctx, realm, current, list }) {
  return ctx.tools.register({
    name: 'auriga_find_dsh',
    description:
      'Find visible Auriga DSH system addresses by name, ID or description. Use a verified role for system agents, e.g. headquarters. Do not select a single match from an incomplete result.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 160 },
        role: { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,31}$' },
      },
      additionalProperties: false,
      anyOf: [{ required: ['query'] }, { required: ['role'] }],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (/** @type {unknown} */ _input, /** @type {unknown} */ value) => [
        { type: 'text', text: JSON.stringify(value) },
      ],
    },
    async execute(
      /** @type {{query?:unknown,role?:unknown}} */ input,
      /** @type {any} */ execution,
    ) {
      const query =
        typeof input?.query === 'string'
          ? input.query.trim().toLowerCase()
          : '';
      const role =
        input?.role ??
        (['总部', 'headquarters'].includes(query) ? 'headquarters' : undefined);
      if (
        (!query && !role) ||
        query.length > 160 ||
        (role !== undefined &&
          (typeof role !== 'string' ||
            !/^[a-z][a-z0-9_-]{0,31}$/.test(role))) ||
        Object.keys(input ?? {}).some((key) => !['query', 'role'].includes(key))
      )
        return { status: 'error', code: 'common.validation_failed' };
      const matchText =
        query &&
        query !== role &&
        !(query === '总部' && role === 'headquarters');
      const session = registrationSession(ctx, execution);
      const check = () => {
        execution.signal?.throwIfAborted();
        current();
        session.check();
      };
      const items = [];
      let cursor;
      const cursors = new Set();
      for (let page = 0; page < 8 && items.length < 20; page++) {
        check();
        const result = await list(cursor);
        check();
        for (const row of result.items) {
          const address = parseAddressText(row.systemAddress, realm);
          if (address.local !== '0') continue;
          if (role && row.role !== role) continue;
          if (
            matchText &&
            row.systemAddress !== query &&
            !fields.some(
              (key) =>
                typeof row[key] === 'string' &&
                row[key].toLowerCase().includes(query),
            )
          )
            continue;
          items.push({
            systemAddress: row.systemAddress,
            ...Object.fromEntries(
              fields
                .filter(
                  (key) => typeof row[key] === 'string' && row[key].length > 0,
                )
                .map((key) => [key, row[key]]),
            ),
          });
          if (items.length === 20) return { items, complete: false };
        }
        cursor = result.nextCursor;
        if (!cursor) return { items, complete: true };
        if (cursors.has(cursor))
          throw new Error('network.directory_unavailable');
        cursors.add(cursor);
      }
      return { items, complete: false };
    },
  });
}
