import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('./', import.meta.url));
export async function packageMemwiki(destination, browserEntry) {
  const output = join(destination, 'lib');
  const nodeBuild = (source, filename) =>
    build({
      absWorkingDir: root,
      entryPoints: [source],
      outfile: join(output, filename),
      bundle: true,
      platform: 'node',
      external: ['@deepseek-ai/dsh-mcp-client'],
      format: 'esm',
      target: 'node22',
      legalComments: 'linked',
      banner: {
        js: "import { createRequire as requireForBundle } from 'node:module'; const require = requireForBundle(import.meta.url);",
      },
      plugins: [
        {
          name: 'vault-templates',
          setup(builder) {
            builder.onLoad(
              { filter: /[/\\]core[/\\]vault\.ts$/ },
              async ({ path }) => ({
                contents: (await readFile(path, 'utf8')).replace(
                  '../../templates/vault/',
                  '../templates/vault/',
                ),
                loader: 'ts',
              }),
            );
          },
        },
      ],
    });

  const [client] = await Promise.all([
    build({
      absWorkingDir: root,
      entryPoints: ['src/client/index.ts'],
      bundle: true,
      platform: 'browser',
      format: 'cjs',
      jsx: 'transform',
      external: ['react'],
      write: false,
    }),
    nodeBuild('src/cli.ts', 'cli.js'),
    nodeBuild('src/dsh/host.ts', 'host.js'),
    ...['templates', 'skills', 'LICENSE'].map((file) =>
      cp(join(root, file), join(destination, file), { recursive: true }),
    ),
  ]);
  const browserModule = `window.__ModuleLoader__.load({
  id: 'auriga-dsh/memwiki',
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
    ${client.outputFiles[0].text}
    return module.exports;
  }
});\n`;
  await writeFile(browserEntry, browserModule + (await readFile(browserEntry, 'utf8')));
}
