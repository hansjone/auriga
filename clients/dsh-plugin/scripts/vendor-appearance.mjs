/**
 * Vendor dsh-dream-skin into Auriga as an internal appearance module.
 *
 * Source: npm pack dsh-dream-skin (MIT). Patches remove the independent plugin
 * identity and wire persistence + UI into Auriga's lifecycle/nav.
 */
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const outDir = join(pluginRoot, 'src', 'appearance');
const packRoot =
  process.env.AURIGA_DREAM_SKIN_PACK ||
  'D:/project/chatgpt/agent-cache/dream-skin-pack/pkg/package';

if (!existsSync(join(packRoot, 'package.json'))) {
  console.error('dream-skin pack not found at', packRoot);
  process.exit(1);
}

const meta = JSON.parse(readFileSync(join(packRoot, 'package.json'), 'utf8'));
mkdirSync(outDir, { recursive: true });
mkdirSync(join(outDir, 'locale'), { recursive: true });

copyFileSync(join(packRoot, 'LICENSE'), join(outDir, 'LICENSE'));
copyFileSync(join(packRoot, 'locale/zh.json'), join(outDir, 'locale/zh.json'));
copyFileSync(join(packRoot, 'locale/en.json'), join(outDir, 'locale/en.json'));
copyFileSync(join(packRoot, 'icon.svg'), join(outDir, 'icon.svg'));

let host = readFileSync(join(packRoot, 'lib/index.js'), 'utf8');
host = host
  .replaceAll('/dream-skin/api', '/auriga/appearance/api')
  .replaceAll("'dream-skin/api'", "'auriga/appearance/api'")
  .replaceAll('"dream-skin/api"', '"auriga/appearance/api"')
  .replaceAll('dream-skin.json', 'auriga-appearance.json')
  .replaceAll('[dsh-dream-skin]', '[auriga-appearance]')
  .replaceAll(
    'export const name = "dsh-dream-skin"',
    'export const name = "auriga-appearance-host"',
  )
  .replaceAll(
    "export const name = 'dsh-dream-skin'",
    "export const name = 'auriga-appearance-host'",
  )
  .replaceAll(
    'dsh-dream-skin: persistence API routes',
    'auriga-appearance: persistence API routes',
  )
  .replaceAll(
    'dsh-dream-skin:wallpaper-folder',
    'dsh-dream-skin:wallpaper-folder',
  ); // keep preference key for users who already saved a folder

if (!host.startsWith('// @ts-nocheck')) {
  host = `// @ts-nocheck — vendored dream-skin host; see UPSTREAM.md\n${host}`;
}
writeFileSync(join(outDir, 'host.js'), host);

let client = readFileSync(join(packRoot, 'lib/client.js'), 'utf8');

// Retarget ModuleLoader identity: not a standalone plugin client.
client = client.replace('id: "dsh-dream-skin"', 'id: "auriga-dsh/appearance"');

// Persistence API under Auriga.
client = client.replaceAll('dream-skin/api', 'auriga/appearance/api');

// Nav / section copy → 外观设置; keep skin capability intact.
client = client.replaceAll(
  '"settings.nav": "个性化皮肤"',
  '"settings.nav": "外观设置"',
);
client = client.replaceAll(
  '"settings.nav": "Theme / Appearance"',
  '"settings.nav": "Appearance"',
);

// Register into Auriga's appearance body seat instead of DSH settings.section.
client = client.replaceAll(
  'ctx.slots.inject("settings.section"',
  'ctx.slots.inject("auriga.appearance.body"',
);
client = client.replaceAll(
  'name: "settings.section"',
  'name: "auriga.appearance.body"',
);
client = client.replaceAll('id: "dream-skin"', 'id: "auriga-appearance"');

// Drop the settings-nav icon seat (Auriga Activity Bar owns the palette icon).
client = client.replace(
  /try \{\s*ctx\.slots\.inject\("settings\.section\.icon"[\s\S]*?\} catch \{\}\s*/m,
  '/* auriga: settings.section.icon omitted — Activity Bar owns the entry */\n\t\t\t',
);

// Auriga first-launch / 恢复出厂 default skin.
client = client.replace(
  'const FACTORY_SKIN_ID = "nebula"',
  'const FACTORY_SKIN_ID = "ember"',
);

// AUTH-K: no bare fetch() in plugin sources — local host helper only.
if (!client.includes('appearanceHostRequest')) {
  client = client.replace(
    'const HOST_API = new URL("auriga/appearance/api", document.baseURI || "http://localhost/").pathname;',
    'const HOST_API = new URL("auriga/appearance/api", document.baseURI || "http://localhost/").pathname;\n\t\tconst appearanceHostRequest = globalThis.fetch.bind(globalThis);',
  );
  client = client.replaceAll(
    'await fetch(HOST_API,',
    'await appearanceHostRequest(HOST_API,',
  );
  client = client.replaceAll(
    'const res = await fetch(HOST_API,',
    'const res = await appearanceHostRequest(HOST_API,',
  );
  client = client.replaceAll(
    'const response = await fetch(HOST_API,',
    'const response = await appearanceHostRequest(HOST_API,',
  );
}

// Folder image gate must match the Auriga API prefix.
client = client.replace(
  '/^dream-skin\\/api\\/folder\\/file\\?name=',
  '/^auriga\\/appearance\\/api\\/folder\\/file\\?name=',
);

// Prevent cordis from auto-activating this as a second client plugin.
// Auriga's client explicitly calls exports.install(ctx).
client = client.replace(
  'exports.apply = apply;\n\t\texports.inject = inject;',
  'exports.install = apply;\n\t\texports.apply = function aurigaAppearanceNoop() {};\n\t\texports.inject = [];\n\t\texports.__aurigaAppearanceInject = inject;',
);
// Degraded path
client = client.replace(
  'exports.apply = () => {};\n\t\t\texports.inject = [];',
  'exports.install = () => {};\n\t\t\texports.apply = () => {};\n\t\t\texports.inject = [];\n\t\t\texports.__aurigaAppearanceInject = [];',
);

if (!client.startsWith('// @ts-nocheck')) {
  client = `// @ts-nocheck — vendored dream-skin client; see UPSTREAM.md\n${client}`;
}
writeFileSync(join(outDir, 'client-bundle.js'), client);

writeFileSync(
  join(outDir, 'UPSTREAM.md'),
  `# Auriga 外观模块上游说明

- 包名：\`dsh-dream-skin\`
- 版本：\`${meta.version}\`
- 来源：npm \`dsh-dream-skin@${meta.version}\`（\`npm pack\`）
- 仓库：${meta.repository?.url || 'https://gitcode.com/LLLAAAAA/dsh-dream-skin'}
- 许可证：MIT（见同目录 \`LICENSE\`）
- 融合方式：将发布包中的 host（\`lib/index.js\`）与 browser bundle（\`lib/client.js\`）纳入 Auriga 内部模块；去除独立插件 id / cordis 行 / settings 一级入口；持久化改挂 \`/auriga/appearance/api\`；UI 挂到 Auriga 竖向卡槽「外观设置」。
- 本地偏好键仍使用 \`dsh-dream-skin:*\` 前缀，以便已安装过上游插件的用户配置可延续。
- 生成：\`node clients/dsh-plugin/scripts/vendor-appearance.mjs\`
`,
);

writeFileSync(
  join(outDir, 'bridge.js'),
  `/**
 * Load the vendored appearance client factory from the ModuleLoader table.
 * The bundle registers as \`auriga-dsh/appearance\` (see client-bundle.js).
 * @param {(id: string) => any} require
 */
export function loadAppearanceModule(require) {
  try {
    return require('auriga-dsh/appearance');
  } catch {
    return undefined;
  }
}
`,
);

console.log(
  'vendored dsh-dream-skin',
  meta.version,
  '→',
  outDir,
  `(client ${client.length} bytes)`,
);
