import { join } from 'node:path';

const mcpName = '@deepseek-ai/dsh-mcp-client';
const envKeys = [
  'MEMWIKI_DIR',
  'MEMWIKI_GIT',
  'MEMWIKI_GIT_PUSH',
  'MEMWIKI_SECRETS_FILE',
];

/** Recover the settings from the user's explicit old MCP patch. */
export function legacyMemwikiEnv(boot, home, profile, env) {
  const patches = boot.readProfilePatches(
    'dsh',
    {
      dir: join(home, 'profiles', 'auriga'),
      home,
      patchPath: profile.patchPath,
      overlayPaths: [],
    },
    { ...profile, layers: [] },
  );
  const find = (entries) => entries.find((entry) => entry.id === 'memwiki');
  const entry =
    find(boot.composeEntries([patches])) ??
    find(
      boot.composeEntries([
        [{ insert: [{ id: 'memwiki', name: mcpName, config: { env: {} } }] }],
        patches,
      ]),
    );
  if (entry?.name !== mcpName) return {};
  return Object.fromEntries(
    envKeys.flatMap((key) => {
      const value = entry.config?.env?.[key];
      return env[key]?.trim() || typeof value !== 'string' || !value.trim()
        ? []
        : [[key, value]];
    }),
  );
}
