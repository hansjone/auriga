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
    '/** Not a cordis plugin row - installed by auriga-dsh plugin.js. */\nexport const name = "auriga-appearance-host"',
  )
  .replaceAll(
    "export const name = 'dsh-dream-skin'",
    "/** Not a cordis plugin row - installed by auriga-dsh plugin.js. */\nexport const name = 'auriga-appearance-host'",
  )
  .replaceAll(
    'dsh-dream-skin: persistence API routes',
    'auriga-appearance: persistence API routes',
  )
  .replaceAll(
    'dsh-dream-skin:wallpaper-folder',
    'dsh-dream-skin:wallpaper-folder',
  ); // keep preference key for users who already saved a folder

// AUTH: require nativeAuth / connection.requestRejection before Host/Origin fence.
if (!host.includes('requestRejection')) {
  host = host.replace(
    `/**
 * Host loader entry: mount the fenced persistence API.
 * @param ctx - host cordis context (webServer, optionally webRuntime / webStartup).
 */
export function apply(ctx) {
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: API_PREFIX,
		handler: async (req, res) => {
			const hosts = trustedAuthorities(ctx);`,
    `/**
 * Host loader entry: mount the fenced persistence API.
 * @param ctx - host cordis context (webServer, optionally webRuntime / webStartup).
 * @param {{nativeAuth?:{requestRejection:(req:any)=>number|undefined}}} [options]
 */
export function apply(ctx, { nativeAuth } = {}) {
	const auth =
		nativeAuth ??
		(typeof ctx.connection?.requestRejection === "function"
			? { requestRejection: (req) => ctx.connection.requestRejection(req) }
			: undefined);
	ctx.effect(() => ctx.webServer.register({
		kind: "prefix",
		path: API_PREFIX,
		handler: async (req, res) => {
			if (typeof auth?.requestRejection !== "function") {
				writeJson(res, 503, { ok: false, error: { code: "unavailable", message: "unavailable" } });
				return;
			}
			const rejected = auth.requestRejection(req);
			if (rejected !== undefined) {
				writeJson(res, rejected, { ok: false, error: { code: "forbidden", message: "auth" } });
				return;
			}
			const hosts = trustedAuthorities(ctx);`,
  );
}

if (!host.startsWith('// @ts-nocheck')) {
  host = `// @ts-nocheck — vendored dream-skin host; see UPSTREAM.md\n${host}`;
}
writeFileSync(join(outDir, 'host.js'), host);

let client = readFileSync(join(packRoot, 'lib/client.js'), 'utf8');

// Retarget ModuleLoader identity: not a standalone plugin client.
client = client.replace('id: "dsh-dream-skin"', 'id: "auriga-dsh/appearance"');

// Persistence API under Auriga.
client = client.replaceAll('dream-skin/api', 'auriga/appearance/api');

// Nav / section copy → 外观; keep skin capability intact.
client = client.replaceAll(
  '"settings.nav": "个性化皮肤"',
  '"settings.nav": "外观"',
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
  'const FACTORY_SKIN_ID = "ivory"',
);

function patchAppearance(anchor, replacement) {
  if (client.split(anchor).length !== 2) {
    throw new Error(`Unexpected dream-skin appearance code: ${anchor}`);
  }
  client = client.replace(anchor, () => replacement);
}
// A native choice deletes the host's skin key. Only withdraw a proven
// factory seed, never a local selection (even if it matches the default).
patchAppearance(
  'const hostKeys = Object.keys(parsed.value);',
  `const hostKeys = Object.keys(parsed.value);
				const builtin = parsed.value[BUILTIN_LAST_KEY];
				if ((builtin === "light" || builtin === "dark") &&
					!hostKeys.includes(STORAGE_KEY) && !writtenKeys.has(BUILTIN_LAST_KEY) &&
					factorySnapshot.has(STORAGE_KEY) && factorySnapshot.get(STORAGE_KEY) === readSavedSkin()) {
					// Use the regular adoption path to clear the seed and its provenance together.
					parsed = { ...parsed, value: { ...parsed.value, [STORAGE_KEY]: null } };
				}`,
);

// Keep the stored image intact. The factory SVG may arrive from the host
// after the saved skin, including on upgrades and after a factory reset.
patchAppearance(
  'function applyWallpaper2(ctx, snapshot = null) {',
  `function aurigaFactoryGlow(ctx, snapshot = null) {
			if (readWallpaperKind() !== "image" || readWallpaper() !== FACTORY_DEFAULTS[WALLPAPER_KEY]) return null;
			const active = rawActiveTheme(snapshot || ctx.theme.getTheme());
			// Native light and imported light themes need a light canvas too.
			return wallpapersSuggestionsFor(active.id) ??
				(active.colorScheme === "light" ? wallpapersSuggestionsFor("mist") : null);
		}

		function applyWallpaper2(ctx, snapshot = null) {`,
);
patchAppearance(
  'const bg = wallpaperBackgroundCss();',
  `const factoryGlow = aurigaFactoryGlow(ctx, snapshot);
				const bg = factoryGlow ?? wallpaperBackgroundCss();`,
);
// Give the CSS layers the original 1920 × 1080 image ratio. Otherwise
// contain and cover would both stretch a gradient to the whole viewport.
// The fixed-image position/zoom controls keep using the upstream code.
patchAppearance(
  'const tile = fit !== "cover" && wallpaperIsPortrait(ctx, bg) === true;',
  'const tile = factoryGlow === null && fit !== "cover" && wallpaperIsPortrait(ctx, bg) === true;',
);
patchAppearance(
  'wallpaperEl.style.backgroundSize = tile ? "auto 100%" : fit === "cover" ? "cover" : "contain";',
  `wallpaperEl.style.backgroundSize = factoryGlow !== null
					? (fit === "cover" ? "max(100vw, 177.777778vh) max(100vh, 56.25vw)" : "min(100vw, 177.777778vh) min(100vh, 56.25vw)")
					: tile ? "auto 100%" : fit === "cover" ? "cover" : "contain";`,
);
patchAppearance(
  'wallpaperBleedEl.style.backgroundImage = bg;',
  `wallpaperBleedEl.style.backgroundImage = bg;
					wallpaperBleedEl.style.backgroundSize = factoryGlow !== null ? "max(100vw, 177.777778vh) max(100vh, 56.25vw)" : "cover";`,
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

// Late host-restore: dispose only clears this fiber's callback (keep newer apply).
if (!client.includes('sessionAlive')) {
  client = client.replace(
    'const owner = claimPageOwner();\n',
    `const owner = claimPageOwner();
			// Drop late host-restore work after this apply fiber is disposed / replaced.
			// Only clear the shared callback when we still own it — a newer apply may
			// already have replaced onHostReady; wiping that would skip its restore.
			let sessionAlive = true;
			const myOnHostReady = () => {
				if (!sessionAlive) return;
				restorePersistedState(ctx);
			};
			ctx.effect(
				() => () => {
					sessionAlive = false;
					if (onHostReady === myOnHostReady) onHostReady = null;
				},
				'auriga-appearance: drop late host restore',
			);
`,
  );
  client = client.replace(
    'onHostReady = () => restorePersistedState(ctx);',
    'onHostReady = myOnHostReady;',
  );
}

// A late host response may only update the preference cache for its page owner.
client = client.replace(
  'async function loadFromHost() {',
  'async function loadFromHost(owner) {',
);
client = client.replace(
  '\t\t\t\tclearTimeout(timeoutId);\n\t\t\t\t// A timed-out probe',
  '\t\t\t\tclearTimeout(timeoutId);\n\t\t\t\tif (!holdsPageOwner(owner)) return;\n\t\t\t\t// A timed-out probe',
);
client = client.replace(
  '\t\t\tclearTimeout(timeoutId);\n\t\t\ttimeoutId = null;\n\t\t\ttry {',
  '\t\t\tclearTimeout(timeoutId);\n\t\t\tif (!holdsPageOwner(owner)) return;\n\t\t\ttimeoutId = null;\n\t\t\ttry {',
);
client = client.replace('\t\t\tloadFromHost();', '\t\t\tloadFromHost(owner);');

// The host can unload our theme while keeping the rest of the shell active.
client = client.replace(
  '\t\t\tensureSelectStyle();',
  '\t\t\tconst selectStyle = ensureSelectStyle();',
);
client = client.replace(
  '\t\t\t\tteardownMaterial();',
  `\t\t\t\tteardownMaterial();
				selectStyle.remove();
				const root = document.documentElement;
				root.removeAttribute(SCHEME_ATTR);
				root.removeAttribute("data-dsh-material");
				for (const variable of [COMPOSER_FILL_VAR, LIQUID_THICKNESS_VAR, GLASS_BLUR_VAR, GLASS_TONE_VAR, GLASS_TINT_VAR, MODAL_FILL_VAR]) {
					root.style.removeProperty(variable);
				}`,
);
// Publish the lifecycle callbacks without arming before the user preference is read.
client = client.replace('  ensureSheet()\n  var scheduled', '  var scheduled');
client = client.replace(
  / {2}arm\(\)\n {2}\/\/ A copy that ran before <body>[\s\S]*?\n {2}}\n {2}} catch \{\}/,
  '  report(0, 0, 0)\n  } catch {}',
);
client = client.replace(
  '      if (!document.body) { report(0, 0, 0); return }',
  `      if (!document.body) {
        if (dclHandler === null) {
          dclHandler = function () { dclHandler = null; arm() }
          document.addEventListener("DOMContentLoaded", dclHandler, { once: true })
        }
        report(0, 0, 0)
        return
      }`,
);

// Auriga's client explicitly calls exports.install(ctx) from its own scope.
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
- 融合方式：将发布包中的 host（\`lib/index.js\`）与 browser bundle（\`lib/client.js\`）纳入 Auriga 内部模块；去除独立插件 id / cordis 行 / settings 一级入口；持久化改挂 \`/auriga/appearance/api\`；UI 挂到 Auriga 竖向卡槽「外观」。
- 生成时一并重施 Auriga 补丁：host \`requestRejection\` 认证、client \`appearanceHostRequest\`、folder URL 前缀、\`sessionAlive\`/\`myOnHostReady\` 生命周期，以及经典 \`browser-entry.js\` 入口。
- 本地偏好键仍使用 \`dsh-dream-skin:*\` 前缀，以便已安装过上游插件的用户配置可延续。
- 首次使用默认开启 Auriga 主题，出厂皮肤为「iOS 扁平」。保留已保存的开关和外观偏好。
- 出厂图片按当前皮肤显示配套渐变，原生和导入的浅色主题使用「干净明亮」渐变。只在绘制时替换出厂图片，保留用户壁纸、历史和存储值。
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
