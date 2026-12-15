// @ts-nocheck — generated classic ModuleLoader entry; see scripts/build-browser.mjs
// Appearance factory registers first, then the Auriga shell client.
// Do not place this file under src/: AUTH-K walks src/ and client.js is the retained channel.

// @ts-nocheck — vendored dream-skin client; see UPSTREAM.md
// dsh-dream-skin — browser half (client plugin bundle).
//
// Loaded by dsh-client-modules at /plugins/dsh-dream-skin/client.js and
// executed through the vendored cordis Loader's lazy-CJS module table
// (window.__ModuleLoader__.load). The factory body is plain CJS with
// require() resolved against the shell's module table — the same shape the
// shipped ui-* packages' tsdown bundles emit. Only platform seed words and
// registered client bundles may be required.
//
// Persistence note: the skin choice and wallpaper settings are stored in
// localStorage. DSH's Host settings wire only exposes an allowlisted set of
// namespaces to browser clients (dsh-host-apiproxy's WEB_SETTINGS_NAMESPACES),
// so a third-party namespace would answer `settings-not-exposed`; the product
// itself keeps remote browser preferences process-local, and localStorage
// matches that boundary for visual preferences while surviving reloads on the
// same origin.

window.__ModuleLoader__.load({
	id: "auriga-dsh/appearance",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/**
		 * Key of the machine-readable diagnostics snapshot published on `window`
		 * (see `publishStatus`). Read-only mirror for host/desktop tooling — it
		 * never affects rendering, and no data leaves the page (no telemetry).
		 */
		const STATUS_GLOBAL_KEY = "__DSH_DREAM_SKIN_STATUS__";
		/**
		 * Where the settings-nav icon hook (the IIFE at the very end of this file, which
		 * lives OUTSIDE this module's scope) publishes its self-check so the diagnostics
		 * snapshot can carry it. Read-only for the plugin.
		 */
		const NAV_STATUS_KEY = "__DSH_DREAM_SKIN_NAV__";
		/**
		 * The LAST localStorage write that failed, or null. Declared at the very top because both
		 * snapshot shapes read it and the degraded one can run before anything else does.
		 *
		 * WHY THIS EXISTS. Every write path already caught its exception and carried on with the
		 * in-memory cache — which is the right call for a plugin that must never break the shell,
		 * and the wrong call for the user: a quota rejection (the wallpaper data URL and the
		 * five-entry history are the two payloads that get big) looked exactly like "my settings
		 * reverted on their own", with nothing on screen or in the diagnostics global to say so.
		 * Silent fallback is not allowed to mean silent loss of evidence.
		 */
		let lastStorageError = null;
		/**
		 * Build reported in diagnostics. Must be bumped together with
		 * package.json `version` at release time (docs/publishing-to-npm.md
		 * checklist) — a stale value here misleads drift reports, so the
		 * release doc owns this line.
		 */
		const PLUGIN_BUILD = "11.29.0";
		// ── Platform seed resolution (defensive — blue-team R3/R4) ─────────────
		// The host does NOT isolate loader-entry factories: one throwing factory
		// aggregates into `entries did not activate` and takes the whole web
		// shell down ("Failed to load plugins" — the exact issue #43 blast
		// radius). So every platform seed is resolved inside a try. Seeds are
		// probed in candidate order and success is detected by the require
		// RETURNING — never by matching host-internal error wording (the old
		// `includes("missed the module table")` substring was an implementation
		// detail, not a contract — R4). On total failure the factory returns a
		// DUMB MODULE (no-op apply, empty surfaces): the plugin goes invisible
		// with one console warning instead of breaking DSH for every user. A
		// future seed rename can therefore never white-screen the host.
		const seedProbe = { lastError: null };
		/**
		 * Resolves ONE platform seed. The specifier is a string literal written at the
		 * call site and NO value ever flows into `require`: external review
		 * (DSH-Store#1411, 2026-10-15) pointed out that a scanner — or a human reader —
		 * cannot prove a finite caller set for `require(name)`, because this closure
		 * can be invoked with anything. With literals only, the complete set of host
		 * modules this plugin can ask for is enumerable by reading the file, and
		 * `tests/client.audit_surface.test.cjs` fails the build if a computed
		 * specifier ever comes back or if a seed stops being a declared peer.
		 */
		const requireSeed = (load) => {
			try {
				return load();
			} catch (err) {
				seedProbe.lastError = err;
				return null;
			}
		};
		let react_jsx_runtime = requireSeed(() => require("react/jsx-runtime"));
		let _react = requireSeed(() => require("react"));
		// Settings-store factory host module (`defineStore`). One build must load
		// on both host generations: DSH master (post-0.1.2-alpha.1) split the old
		// `dsh-client-runtime` into `dsh-client-modules` / `dsh-client-store` /
		// `dsh-client-locale` and froze the platform module table to the new seed
		// names, while stable releases (≤ 0.1.1-rc.x) only provide
		// `@deepseek-ai/dsh-client-runtime/client` (issue #41 fixed master but
		// broke stable — issue #43). Master seed first, stable seed second — two
		// literal call sites rather than a loop over an array, so that no specifier
		// reaches `require` as a value (see `requireSeed` above).
		let _runtime_client = requireSeed(() => require("@deepseek-ai/dsh-client-store"));
		if (_runtime_client === null) {
			_runtime_client = requireSeed(() => require("@deepseek-ai/dsh-client-runtime/client"));
		}
		if (react_jsx_runtime === null || _react === null || _runtime_client === null) {
			// A required platform seed is missing or broken on this host.
			// Degrade to "invisible but harmless": export a no-op surface so the
			// shell boots clean; keep the original error chain in the warning.
			const last = seedProbe.lastError;
			try {
				console.warn("[dsh-dream-skin] required host modules unavailable — plugin disabled for this session:", last && last.message);
			} catch {}
			exports.SETTINGS_NS = "settings.dreamSkin";
			exports.SKINS = [];
			exports.DEFAULT_SKIN = "system";
			exports.install = () => {};
			exports.apply = () => {};
			exports.inject = [];
			exports.__aurigaAppearanceInject = [];
			// Publish a diagnostics snapshot even while disabled — this is exactly
			// when host/desktop tooling needs to see that the plugin is present but
			// degraded and why. Written inline (the full `publishStatus` lives below
			// the seed gate and never runs on this path).
			try {
				if (typeof window !== "undefined") {
					window[STATUS_GLOBAL_KEY] = {
						plugin: "dsh-dream-skin",
						build: PLUGIN_BUILD,
						status: "degraded",
						reason: "host-seeds-unavailable",
						lastError: (last && last.message) || null,
						// Same field set as the ready snapshot so consumers never
						// hit undefined members (9.26.1, B-09): values the
						// degraded path cannot know are null.
						shell: null,
						skin: null,
						anchors: null,
						checkedAt: null,
						navIcon: window[NAV_STATUS_KEY] || null,
						storageError: lastStorageError,
						publishedAt: Date.now()
					};
				}
			} catch {}
			return module.exports;
		}

		//#region dsh-dream-skin: constants & presets
		/** The settings row's locale namespace. */
		const SETTINGS_NS = "settings.dreamSkin";
		/** localStorage key holding the selected skin id. */
		const STORAGE_KEY = "dsh-dream-skin:skin";
		/** localStorage key holding the wallpaper image (data URL). */
		const WALLPAPER_KEY = "dsh-dream-skin:wallpaper";
		/** localStorage key holding the wallpaper wash opacity (0..1). */
		const WALLPAPER_OPACITY_KEY = "dsh-dream-skin:wallpaper-opacity";
		/** localStorage key holding the wallpaper blur radius (px). */
		const WALLPAPER_BLUR_KEY = "dsh-dream-skin:wallpaper-blur";
		/** localStorage key holding recent wallpaper history (JSON array of {kind,value}). */
		const WALLPAPER_HISTORY_KEY = "dsh-dream-skin:wallpaper-history";
		/** Max wallpaper history entries kept. */
		const WALLPAPER_HISTORY_MAX = 5;
		/**
		 * The same list's BYTE ceiling, in characters of serialised JSON.
		 *
		 * WHY A SECOND CAP. `WALLPAPER_HISTORY_MAX` bounds how many wallpapers are remembered,
		 * not how big they are: the compressor allows a 2MB photo, base64 inflates that to
		 * roughly 2.7M characters, and five of those is ~13MB — past the 5MB a browser typically
		 * gives one origin (less in Safari, zero in private mode). Measured on the maintainer
		 * profile 2026-10-10: 5 entries, 122,117 characters total, one of them a 115,863-character
		 * photo. So the entry count alone was NOT what kept this page off a quota error.
		 */
		const WALLPAPER_HISTORY_BUDGET = 2000000;
		/** Sentinel meaning "no custom skin — follow the built-in appearance". */
		const DEFAULT_SKIN = "system";
		/** Default wash opacity (0..1) applied to the translucent surfaces. */
		const DEFAULT_WALLPAPER_OPACITY = 0.8;
		/** Default wallpaper blur radius in px. */
		const DEFAULT_WALLPAPER_BLUR = 0;
		/** localStorage key holding the sidebar wash opacity (0..1). */
		const SIDEBAR_OPACITY_KEY = "dsh-dream-skin:sidebar-opacity";
		/** localStorage key: link sidebar opacity to the main-canvas wash. */
		const SIDEBAR_LINK_KEY = "dsh-dream-skin:sidebar-link";
		/**
		 * ONE source of truth for the two sidebar preferences (issue #55 review).
		 * They have two readers with different jobs:
		 *   - `readSidebarOpacity()` / `readSidebarLink()` fall back to these
		 *     numbers when a key is ABSENT (the upgrade path: profiles that
		 *     predate the key, or lost it);
		 *   - `FACTORY_DEFAULTS` seeds the very same numbers on a true first
		 *     install.
		 * The two used to drift apart (reader: opacity 1, link ON; seed: "0.28",
		 * link OFF), so a profile that kept one key but not the other silently
		 * rendered differently depending on which reader answered. A single
		 * table cannot drift.
		 *
		 * 10.28.0 moved the shipped look to "follow the wallpaper" at 40% — the
		 * maintainer's own profile, adopted as the factory look. The earlier
		 * default was link OFF because a LINKED sidebar ignores
		 * SIDEBAR_OPACITY_KEY while it is linked (issue #55's "有反馈、无效果"
		 * report). That is no longer a dead control: since the #55 fix a DRAG
		 * through the slider releases the link in the same action, so the number
		 * below is what takes over the moment the user asks for separate
		 * control — and until then the sidebar follows the canvas wash, which is
		 * the look this default describes.
		 */
		const SIDEBAR_DEFAULTS = { opacity: 0.4, link: true };
		/** Default sidebar wash opacity (0..1). */
		const DEFAULT_SIDEBAR_OPACITY = SIDEBAR_DEFAULTS.opacity;
		/** Default link flag (1 = follow the canvas wash, 0 = own slider). */
		const DEFAULT_SIDEBAR_LINK = SIDEBAR_DEFAULTS.link ? 1 : 0;
		/** localStorage key holding the popup / option-card fill opacity (0..1). */
		const MODAL_OPACITY_KEY = "dsh-dream-skin:modal-opacity";
		/** Default fill opacity for popups & the user-options card (kept readable). */
		const DEFAULT_MODAL_OPACITY = 0.94;
		/** CSS variable carrying the current popup fill weight (a percentage). */
		const MODAL_FILL_VAR = "--dsh-dream-skin-modal-fill";
		/**
		 * Own variable carrying the surface colour for the host's "/" trigger menu
		 * (issue #124). The host paints that menu with no background at all, so it
		 * shows whatever is behind it; against our glass composer the chat text
		 * bled through the command list. Published from the same alpha the popup
		 * slider drives (`--dsw-specific-menu`), so the slider finally owns a
		 * surface it visibly controls.
		 */
		const POPUP_FILL_VAR = "--dsh-dream-skin-popup-fill";
		/**
		 * Own variable carrying the fill weight for the host's plugin-manager page
		 * (issue #130). That page paints its surfaces from
		 * `--dsw-alias-bg-layer-1/2/3`, which every shipped skin authors OPAQUE, so no
		 * wallpaper could ever show through it. Published from the very number the
		 * canvas wash just received (auto-dim included), which is what makes the page
		 * follow 壁纸能见度 rather than 弹窗透明度.
		 */
		const PAGE_FILL_VAR = "--dsh-dream-skin-page-fill";
		/** localStorage key holding the composer (chat input) fill opacity (0..1). */
		const COMPOSER_OPACITY_KEY = "dsh-dream-skin:composer-opacity";
		/** Default composer fill opacity — readable, yet visibly glassy. */
		const DEFAULT_COMPOSER_OPACITY = 0.85;
		/** CSS variable carrying the composer fill weight (a percentage). */
		const COMPOSER_FILL_VAR = "--dsh-dream-skin-composer-fill";
		/**
		 * CSS variable carrying the live glass blur radius (px) for every
		 * backdrop-filter surface (composer card). Fed by the same 壁纸模糊
		 * slider, so ONE blur knob drives the whole material (user review
		 * round 2: sliders must not fight each other).
		 */
		const GLASS_BLUR_VAR = "--dsh-dream-skin-glass-blur";
		/**
		 * Live glass CHARACTER var (round-5): the material chip's personality —
		 * a ready-to-use `saturate() brightness()` filter tail. The chip sets
		 * it; the blur NUMBER stays owned by the 壁纸模糊 slider (GLASS_BLUR_VAR).
		 */
		const GLASS_TONE_VAR = "--dsh-dream-skin-glass-tone";
		/**
		 * Live glass TINT var (round-8): the glass FILL color. Frosted keeps the
		 * skin base color (tinted frost); liquid uses NEUTRAL WHITE — the Apple
		 * "clear glass" read. Without this the liquid glass mixed the warm skin
		 * base (nebula's violet) at high saturation and read as TEA-COLORED.
		 */
		const GLASS_TINT_VAR = "--dsh-dream-skin-glass-tint";
		/**
		 * Round-17: liquid glass thickness (px of extra backdrop blur). The
		 * composer slider drives it (0 → 0px, max → +24px) — "more opaque =
		 * thicker glass", the one refraction expression Chromium can actually
		 * render. Consumed only by the liquid ::before rule.
		 */
		const LIQUID_THICKNESS_VAR = "--dsh-dream-skin-liquid-thickness";
		/**
		 * The four LIQUID-GLASS CRAFT constants — rim, glint sweep, its blend
		 * mode, and the card edge.
		 *
		 * These used to be literal `rgba(255,255,255,…)` in the sheet, which
		 * means they were authored for ONE scheme and merely tolerated by the
		 * other: white-on-paper has ~1.03:1 contrast, so on `ivory` / `mist` /
		 * `rose` the rim simply vanished and `mix-blend-mode: screen` washed the
		 * whole pane brighter instead of catching light. A material is not a
		 * colour, it is a behaviour — so each constant is now declared twice,
		 * once per scheme, and the sheet only ever reads the variable.
		 *
		 * Declaration order matters: the dark values sit on bare `html` (the
		 * fallback), and the light values override on
		 * `html[data-dsh-dream-skin-scheme="light"]` — an attribute WE stamp,
		 * not the host's `body[data-ds-dark-theme]`.
		 *
		 * Round-18 (issue #80): the override used to hang off
		 * `body:not([data-ds-dark-theme])`, which was wrong three ways.
		 *  1. The fallback ran the wrong direction. With the attribute ABSENT
		 *     — which is what "the host stopped stamping it" looks like — the
		 *     `:not()` matched, so a dark skin got the LIGHT set (rim 0.55 /
		 *     0.70, sheen 0.55, blend `normal`) over a dark canvas. The old
		 *     comment here claimed the opposite. `html` is now the deliberate
		 *     dark fallback, so "unknown scheme" degrades to what dark users
		 *     have today.
		 *  2. The absent window was not just the first frame. The host's theme
		 *     presenter writes/erases `data-ds-dark-theme` on <body> and its
		 *     dispose() removes the attribute, so every theme-layer remount
		 *     reopened the window.
		 *  3. We never needed the host's channel: this plugin already stamps its
		 *     own root attributes (see `data-dsh-material`) and knows every
		 *     skin's `colorScheme`. The attribute is now written by
		 *     applySchemeAttr() in the SAME TICK as this stylesheet is
		 *     injected, and re-written on every theme/change.
		 */
		const GLASS_RIM_VAR = "--dsh-dream-skin-glass-rim";
		const GLASS_SHEEN_VAR = "--dsh-dream-skin-glass-sheen";
		const GLASS_SHEEN_BLEND_VAR = "--dsh-dream-skin-glass-sheen-blend";
		const GLASS_EDGE_VAR = "--dsh-dream-skin-glass-edge";
		/**
		 * The floating-surface drop shadow (the <select> picker). Declared per
		 * scheme for the same reason as the rim above: a single black alpha is
		 * authored for one canvas and merely tolerated by the other. See
		 * GLASS_RIM_VAR for the declaration order.
		 */
		const SELECT_SHADOW_VAR = "--dsh-dream-skin-select-shadow";
		/**
		 * Root attribute naming the scheme OUR craft constants are published
		 * for. See the GLASS_* note above for why it is ours and not the
		 * host's `body[data-ds-dark-theme]`.
		 */
		const SCHEME_ATTR = "data-dsh-dream-skin-scheme";
		const SCHEME_LIGHT = "light";
		const SCHEME_DARK = "dark";
		/** Fallback blur when nothing was persisted yet (frosted default). */
		const DEFAULT_GLASS_BLUR = 14;
		/** localStorage key holding the chosen glass material preset id. */
		const MATERIAL_PRESET_KEY = "dsh-dream-skin:material-preset";
		/** One-shot marker: factory defaults were already applied at first boot. */
		const FACTORY_APPLIED_KEY = "dsh-dream-skin:factory-applied";
		/**
		 * Persistent provenance snapshot (blue-team T1): a JSON map of every key
		 * the factory seeding wrote, with the value it seeded. Unlike the
		 * session-scoped factorySealed set this SURVIVES page reloads, so a
		 * same-origin reload (where applyFactoryDefaults early-returns and no
		 * factory write runs) can still tell "still the untouched factory
		 * value" from "the user changed this". Never pushed to the host file.
		 */
		const FACTORY_SNAPSHOT_KEY = "dsh-dream-skin:factory-seeded";
		/** Default material preset: frosted (毛玻璃) ships as the out-of-box look. */
		const DEFAULT_MATERIAL_PRESET = "frosted";
		/**
		 * Glass material presets (round-5): STYLE-ONLY choices. Each carries the
		 * material's glass CHARACTER as a backdrop filter tail (saturate/brighten)
		 * — no slider numbers anymore, so clicking a chip can never move any
		 * slider value (user decision). Exactly TWO materials:
		 *  - frosted (毛玻璃, the DEFAULT): milky frost — stronger saturation lift
		 *    + a slight brightness lift, the classic "frosted glass" read;
		 *  - liquid (液态玻璃): clearer and more glassy — higher saturation for
		 *    vivid refraction, no brightness lift so it stays truer to the
		 *    wallpaper behind.
		 * There is deliberately NO third "default/none" material: frosted IS the
		 * default. Legacy stored "default" ids from earlier builds read back as
		 * frosted. Popup (弹窗) opacity is intentionally untouched — it governs
		 * menu readability, not the glass material.
		 */
		const MATERIAL_PRESETS = [
			{
				id: "frosted", tone: "saturate(1.6) brightness(1.08)",
				// Tinted frost: fills with the skin base color (existing look).
				tint: "var(--dsh-dream-skin-composer-base, var(--dsw-alias-bg-base))",
				// Full slider weight — the tinted frost needs it for readability.
				fillScale: 1,
				// Full blur radius — frosted IS the thick glass.
				blurScale: 1,
				// Swatch = a REAL glass lens over a striped backdrop (round-9):
				// the backdrop stays sharp (it IS the "wallpaper"); the LENS on top
				// is an actual backdrop-filter pane you see the stripes THROUGH —
				// exactly how the real composer glass works.
				// frosted: thick milk — heavy blur, milky fill, soft rim.
				swatch: { blur: 5, filter: "saturate(1.3) brightness(1.12)", fill: "rgba(255,255,255,0.38)", rim: "rgba(255,255,255,0.35)", sheen: false }
			},
			{
				id: "liquid",
				// Apple recipe (WebTricks): low blur + HIGH saturation + a bare
				// brightness nudge. Round-8 (user): a gentle tone let the skin's
				// warm base read TEA-colored on the composer glass; the higher
				// saturation keeps the refraction vivid without coloring it.
				// (Blue-team B5: this object previously carried a duplicate `tone`
				// key — the earlier value silently lost to this one.)
				tone: "saturate(1.8) brightness(1.02) contrast(1.04)",
				// Fill color follows the skin base (issue #67 follow-up): the
				// neutral WHITE above was designed for the 15% fill cap, where a
				// breath of white reads as Apple "clear glass". Once the slider's
				// solid end is allowed to truly reach 100% (see applyComposerOpacity),
				// a white fill boards up as PURE WHITE — and on dark skins the
				// LIGHT input text turns invisible on it. The skin base keeps
				// dark-fill-on-dark-skins / light-fill-on-light-skins at every
				// weight, scheme-aware at use time; the liquid glass READ still
				// comes from the tone + sheen layers below, never the fill.
				tint: "var(--dsh-dream-skin-composer-base, var(--dsw-alias-bg-base))",
				// The floor for the fill-remap in applyComposerOpacity(): liquid
				// keeps a 15% clear-glass fill at the TRANSPARENT end of the slider
				// while the solid end now reaches 100%. No longer a hard cap — the
				// CSS multiply is gone (see the ::before fill rule).
				fillScale: 0.15,
				// THIN glass (round-10): liquid only gets a quarter of the blur
				// radius — heavy blur is what made it read as white FROSTED glass.
				// Refraction needs the backdrop mostly sharp underneath.
				// Scaling happens EXACTLY ONCE, in applyMaterialBlur() (blue-team
				// B3: the CSS rule used to multiply by 0.25 a second time).
				blurScale: 0.25,
				// liquid: CLEAR glass — minimal blur, vivid backdrop, thin bright
				// rim + a diagonal sheen (Apple's "thick lit pane" read).
				swatch: { blur: 1.5, filter: "saturate(1.9) brightness(1.06)", fill: "rgba(255,255,255,0.10)", rim: "rgba(255,255,255,0.5)", sheen: true }
			}
		];
		/**
		 * localStorage key holding the last user-committed concrete built-in theme
		 * preference (`light` or `dark`). DSH's own `ui-theme.preference` scope is
		 * only persisted in the host settings file for LOOPBACK browsers; a remote
		 * browser (e.g. served over HTTP) keeps it process-local, so a client
		 * reload / connection reset — such as switching the agent preset — resets a
		 * built-in `dark`/`light` choice back to the `system` default. We keep our
		 * own copy of the last concrete built-in preference here (surviving through
		 * the same 3-layer storage) and re-apply it when a reload falls back to
		 * `system`, mirroring the third-party skin restore. Absent when the user
		 * never left `system` or explicitly chose it.
		 */
		const BUILTIN_LAST_KEY = "dsh-dream-skin:builtin-last";
		/** Built-in base colors used when no skin token owns a scheme. */
		const BUILTIN_BASE = {
			light: "rgb(255, 255, 255)",
			dark: "rgb(21, 21, 23)"
		};

		/**
		 * The curated "Mirage" skin catalog. Every skin is a third-party theme
		 * for the built-in ThemeRuntime: an id, the base palette it builds on
		 * (colorScheme drives body[data-ds-dark-theme]), and --dsw-alias-*
		 * overrides applied as inline custom properties on <body> by ui-layout's
		 * ThemePresenter. Values are concrete CSS colors (no var() indirection),
		 * tuned per skin for contrast on both surface and text roles. Add your
		 * own entries here and they appear in the Settings picker automatically.
		 *
		 * GENERATED — do not hand-edit the values below.
		 *
		 * The eight presets are emitted by the design system in
		 * `scripts/skin-system.cjs`: one OKLCH hue axis per skin, one accent,
		 * an eight-step perceptual elevation ladder, and text levels SOLVED
		 * against every surface they can land on (see `scripts/skin-audit.cjs`,
		 * which fails the build when a skin regresses). Hand-tuned hex is how
		 * the old presets ended up with a tertiary label that cleared AA on the
		 * canvas but not on a message bubble, so the authoring loop now runs
		 * through the system instead of around it.
		 *
		 * Regenerate after editing the system:
		 *   node scripts/apply-skin-system.cjs
		 *
		 * Two extra fields ride along on each skin:
		 *   - `glow`: the skin's diffused-light background (also the suggested
		 *     gradient wallpaper) — one key light, one bounce, an ambient lift
		 *     and a vignette, so every preset is lit from the same direction.
		 *   - `defaults`: the authored slider/material numbers for that skin
		 *     (wash strength, glass weight, dialog opacity…). Applied on skin
		 *     switch, but only to keys the user has not made their own — see
		 *     `applySkinDefaults()`.
		 */
		const SKINS = [
			{
				id: "abyss",
				colorScheme: "dark",
				tokens: {
					"--dsw-alias-bg-base": "#111317",
					"--dsw-alias-bg-layer-1": "#1a1c21",
					"--dsw-alias-bg-layer-2": "rgba(42, 44, 50, 0.92)",
					"--dsw-alias-bg-layer-3": "#212429",
					"--dsw-alias-bg-module-platform": "#14161a",
					"--dsw-alias-bg-overlay": "rgba(42, 44, 50, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.03)",
					"--dsw-menu-surface-fill": "rgba(39, 42, 48, 0.46)",
					"--dsw-alias-menu-group-header-fill": "rgba(39, 42, 48, 0.94)",
					"--dsw-alias-label-primary": "#edf0f7",
					"--dsw-alias-label-secondary": "#bec1c7",
					"--dsw-alias-label-tertiary": "#a1a4aa",
					"--dsw-alias-brand-primary": "#a093fb",
					"--dsw-alias-brand-primary-soft": "rgba(160, 147, 251, 0.12)",
					"--dsw-alias-brand-text": "#0d0f14",
					"--dsw-alias-button-primary-fill": "#a093fb",
					"--dsw-alias-button-primary-hover": "#b6aeff",
					"--dsw-alias-button-primary-dimmed": "rgba(160, 147, 251, 0.16)",
					"--dsw-alias-button-elevated-fill": "#1a1c21",
					"--dsw-alias-border-l1": "rgba(255, 255, 255, 0.062)",
					"--dsw-alias-border-l2": "rgba(255, 255, 255, 0.098)",
					"--dsw-alias-border-l3": "rgba(255, 255, 255, 0.142)",
					"--dsw-alias-border-l4": "rgba(255, 255, 255, 0.196)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.078)",
					"--dsw-alias-interactive-bg-hover": "rgba(160, 147, 251, 0.15)",
					"--dsw-alias-interactive-bg-active": "rgba(160, 147, 251, 0.24)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(239, 103, 92, 0.2)",
					"--dsw-focus-ring-color": "#a093fb",
					"--dsw-alias-button-tool-bar-fill": "rgba(255, 255, 255, 0.075)",
					"--dsw-alias-button-tool-bar-hover": "rgba(255, 255, 255, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(1, 2, 4, 0.72)",
					"--dsw-alias-file-diff-added-bg": "rgba(110, 216, 137, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(110, 216, 137, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#6ed889",
					"--dsw-alias-file-diff-deleted-bg": "rgba(239, 103, 92, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(239, 103, 92, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#ef675c",
					"--dsw-alias-state-business-primary": "#a093fb",
					"--dsw-alias-state-business-tertiary": "rgba(160, 147, 251, 0.12)",
					"--dsw-alias-state-success-primary": "#6ed889",
					"--dsw-alias-state-warn-primary": "#fac053",
					"--dsw-alias-state-error-primary": "#ef675c",
					"--dsw-alias-markdown-code-block": "rgba(1, 2, 4, 0.42)",
					"--dsw-alias-markdown-inline-code": "rgba(255, 255, 255, 0.085)",
					"--dsw-alias-markdown-tag": "rgba(160, 147, 251, 0.18)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(255, 255, 255, 0.09)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(255, 255, 255, 0.14)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(255, 255, 255, 0.2)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(255, 255, 255, 0.2)",
					"--dsw-specific-sidebar-fill": "#0f1114",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.085)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.05)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.075)",
					"--dsw-specific-tip": "rgba(37, 39, 44, 0.94)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.09)",
					"--dsw-specific-bubble": "rgba(31, 33, 38, 0.92)",
					"--dsw-specific-bubble-highlight": "rgba(160, 147, 251, 0.16)"
				},
				glow: "radial-gradient(1180px 720px at 76% -14%, rgba(143, 131, 224, 0.32), transparent 64%), radial-gradient(900px 620px at 6% 108%, rgba(48, 138, 179, 0.2), transparent 60%), radial-gradient(1500px 950px at 50% 32%, rgba(34, 36, 41, 0.55), transparent 74%), radial-gradient(1400px 1000px at 50% 54%, transparent 44%, rgba(2, 2, 3, 0.42) 100%), linear-gradient(163deg, #15171b 0%, #0d0f13 55%, #121418 100%)",
				defaults: {
					wallpaperOpacity: 0.22,
					wallpaperBlur: 4,
					sidebarOpacity: 0.28,
					composerOpacity: 0.5,
					modalOpacity: 0.92,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "aurora",
				colorScheme: "dark",
				tokens: {
					"--dsw-alias-bg-base": "#0f1415",
					"--dsw-alias-bg-layer-1": "#181e1f",
					"--dsw-alias-bg-layer-2": "rgba(39, 47, 47, 0.92)",
					"--dsw-alias-bg-layer-3": "#1f2627",
					"--dsw-alias-bg-module-platform": "#121818",
					"--dsw-alias-bg-overlay": "rgba(39, 47, 47, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.03)",
					"--dsw-menu-surface-fill": "rgba(37, 44, 45, 0.46)",
					"--dsw-alias-menu-group-header-fill": "rgba(37, 44, 45, 0.94)",
					"--dsw-alias-label-primary": "#eaf2f3",
					"--dsw-alias-label-secondary": "#bbc3c3",
					"--dsw-alias-label-tertiary": "#9ea6a6",
					"--dsw-alias-brand-primary": "#00bbc5",
					"--dsw-alias-brand-primary-soft": "rgba(0, 187, 197, 0.12)",
					"--dsw-alias-brand-text": "#0a1111",
					"--dsw-alias-button-primary-fill": "#00bbc5",
					"--dsw-alias-button-primary-hover": "#42d1db",
					"--dsw-alias-button-primary-dimmed": "rgba(0, 187, 197, 0.16)",
					"--dsw-alias-button-elevated-fill": "#181e1f",
					"--dsw-alias-border-l1": "rgba(255, 255, 255, 0.062)",
					"--dsw-alias-border-l2": "rgba(255, 255, 255, 0.098)",
					"--dsw-alias-border-l3": "rgba(255, 255, 255, 0.142)",
					"--dsw-alias-border-l4": "rgba(255, 255, 255, 0.196)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.078)",
					"--dsw-alias-interactive-bg-hover": "rgba(0, 187, 197, 0.15)",
					"--dsw-alias-interactive-bg-active": "rgba(0, 187, 197, 0.24)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(239, 103, 92, 0.2)",
					"--dsw-focus-ring-color": "#00bbc5",
					"--dsw-alias-button-tool-bar-fill": "rgba(255, 255, 255, 0.075)",
					"--dsw-alias-button-tool-bar-hover": "rgba(255, 255, 255, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(1, 3, 3, 0.72)",
					"--dsw-alias-file-diff-added-bg": "rgba(110, 216, 137, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(110, 216, 137, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#6ed889",
					"--dsw-alias-file-diff-deleted-bg": "rgba(239, 103, 92, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(239, 103, 92, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#ef675c",
					"--dsw-alias-state-business-primary": "#00bbc5",
					"--dsw-alias-state-business-tertiary": "rgba(0, 187, 197, 0.12)",
					"--dsw-alias-state-success-primary": "#6ed889",
					"--dsw-alias-state-warn-primary": "#fac053",
					"--dsw-alias-state-error-primary": "#ef675c",
					"--dsw-alias-markdown-code-block": "rgba(1, 3, 3, 0.42)",
					"--dsw-alias-markdown-inline-code": "rgba(255, 255, 255, 0.085)",
					"--dsw-alias-markdown-tag": "rgba(0, 187, 197, 0.18)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(255, 255, 255, 0.09)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(255, 255, 255, 0.14)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(255, 255, 255, 0.2)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(255, 255, 255, 0.2)",
					"--dsw-specific-sidebar-fill": "#0d1213",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.085)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.05)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.075)",
					"--dsw-specific-tip": "rgba(35, 41, 42, 0.94)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.09)",
					"--dsw-specific-bubble": "rgba(29, 36, 36, 0.92)",
					"--dsw-specific-bubble-highlight": "rgba(0, 187, 197, 0.16)"
				},
				glow: "radial-gradient(1180px 720px at 76% -14%, rgba(0, 166, 175, 0.32), transparent 64%), radial-gradient(900px 620px at 6% 108%, rgba(86, 132, 179, 0.2), transparent 60%), radial-gradient(1500px 950px at 50% 32%, rgba(32, 38, 39, 0.55), transparent 74%), radial-gradient(1400px 1000px at 50% 54%, transparent 44%, rgba(1, 3, 3, 0.42) 100%), linear-gradient(163deg, #13191a 0%, #0c1111 55%, #101516 100%)",
				defaults: {
					wallpaperOpacity: 0.24,
					wallpaperBlur: 5,
					sidebarOpacity: 0.3,
					composerOpacity: 0.48,
					modalOpacity: 0.92,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "nebula",
				colorScheme: "dark",
				tokens: {
					"--dsw-alias-bg-base": "#131116",
					"--dsw-alias-bg-layer-1": "#1d1b20",
					"--dsw-alias-bg-layer-2": "rgba(45, 43, 49, 0.92)",
					"--dsw-alias-bg-layer-3": "#242228",
					"--dsw-alias-bg-module-platform": "#161419",
					"--dsw-alias-bg-overlay": "rgba(45, 43, 49, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.03)",
					"--dsw-menu-surface-fill": "rgba(43, 40, 46, 0.46)",
					"--dsw-alias-menu-group-header-fill": "rgba(43, 40, 46, 0.94)",
					"--dsw-alias-label-primary": "#f1eff6",
					"--dsw-alias-label-secondary": "#c2bfc7",
					"--dsw-alias-label-tertiary": "#a5a2a9",
					"--dsw-alias-brand-primary": "#b48df5",
					"--dsw-alias-brand-primary-soft": "rgba(180, 141, 245, 0.12)",
					"--dsw-alias-brand-text": "#100e14",
					"--dsw-alias-button-primary-fill": "#b48df5",
					"--dsw-alias-button-primary-hover": "#c7a9ff",
					"--dsw-alias-button-primary-dimmed": "rgba(180, 141, 245, 0.16)",
					"--dsw-alias-button-elevated-fill": "#1d1b20",
					"--dsw-alias-border-l1": "rgba(255, 255, 255, 0.062)",
					"--dsw-alias-border-l2": "rgba(255, 255, 255, 0.098)",
					"--dsw-alias-border-l3": "rgba(255, 255, 255, 0.142)",
					"--dsw-alias-border-l4": "rgba(255, 255, 255, 0.196)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.078)",
					"--dsw-alias-interactive-bg-hover": "rgba(180, 141, 245, 0.15)",
					"--dsw-alias-interactive-bg-active": "rgba(180, 141, 245, 0.24)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(239, 103, 92, 0.2)",
					"--dsw-focus-ring-color": "#b48df5",
					"--dsw-alias-button-tool-bar-fill": "rgba(255, 255, 255, 0.075)",
					"--dsw-alias-button-tool-bar-hover": "rgba(255, 255, 255, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(2, 2, 3, 0.72)",
					"--dsw-alias-file-diff-added-bg": "rgba(110, 216, 137, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(110, 216, 137, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#6ed889",
					"--dsw-alias-file-diff-deleted-bg": "rgba(239, 103, 92, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(239, 103, 92, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#ef675c",
					"--dsw-alias-state-business-primary": "#b48df5",
					"--dsw-alias-state-business-tertiary": "rgba(180, 141, 245, 0.12)",
					"--dsw-alias-state-success-primary": "#6ed889",
					"--dsw-alias-state-warn-primary": "#fac053",
					"--dsw-alias-state-error-primary": "#ef675c",
					"--dsw-alias-markdown-code-block": "rgba(2, 2, 3, 0.42)",
					"--dsw-alias-markdown-inline-code": "rgba(255, 255, 255, 0.085)",
					"--dsw-alias-markdown-tag": "rgba(180, 141, 245, 0.18)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(255, 255, 255, 0.09)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(255, 255, 255, 0.14)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(255, 255, 255, 0.2)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(255, 255, 255, 0.2)",
					"--dsw-specific-sidebar-fill": "#110f14",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.085)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.05)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.075)",
					"--dsw-specific-tip": "rgba(40, 37, 43, 0.94)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.09)",
					"--dsw-specific-bubble": "rgba(34, 32, 37, 0.92)",
					"--dsw-specific-bubble-highlight": "rgba(180, 141, 245, 0.16)"
				},
				glow: "radial-gradient(1180px 720px at 76% -14%, rgba(160, 125, 218, 0.32), transparent 64%), radial-gradient(900px 620px at 6% 108%, rgba(93, 128, 191, 0.2), transparent 60%), radial-gradient(1500px 950px at 50% 32%, rgba(36, 34, 40, 0.55), transparent 74%), radial-gradient(1400px 1000px at 50% 54%, transparent 44%, rgba(2, 2, 3, 0.42) 100%), linear-gradient(163deg, #17161b 0%, #0f0e12 55%, #141217 100%)",
				defaults: {
					wallpaperOpacity: 0.4,
					wallpaperBlur: 5,
					sidebarOpacity: 0.4,
					composerOpacity: 0.4,
					modalOpacity: 0.92,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "ember",
				colorScheme: "dark",
				tokens: {
					"--dsw-alias-bg-base": "#15110e",
					"--dsw-alias-bg-layer-1": "#1f1b17",
					"--dsw-alias-bg-layer-2": "rgba(48, 43, 38, 0.92)",
					"--dsw-alias-bg-layer-3": "#27221e",
					"--dsw-alias-bg-module-platform": "#181411",
					"--dsw-alias-bg-overlay": "rgba(48, 43, 38, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.03)",
					"--dsw-menu-surface-fill": "rgba(45, 40, 36, 0.46)",
					"--dsw-alias-menu-group-header-fill": "rgba(45, 40, 36, 0.94)",
					"--dsw-alias-label-primary": "#f5efea",
					"--dsw-alias-label-secondary": "#c6c0bb",
					"--dsw-alias-label-tertiary": "#a9a39e",
					"--dsw-alias-brand-primary": "#eb8555",
					"--dsw-alias-brand-primary-soft": "rgba(235, 133, 85, 0.12)",
					"--dsw-alias-brand-text": "#130e0b",
					"--dsw-alias-button-primary-fill": "#eb8555",
					"--dsw-alias-button-primary-hover": "#ff9d71",
					"--dsw-alias-button-primary-dimmed": "rgba(235, 133, 85, 0.16)",
					"--dsw-alias-button-elevated-fill": "#1f1b17",
					"--dsw-alias-border-l1": "rgba(255, 255, 255, 0.062)",
					"--dsw-alias-border-l2": "rgba(255, 255, 255, 0.098)",
					"--dsw-alias-border-l3": "rgba(255, 255, 255, 0.142)",
					"--dsw-alias-border-l4": "rgba(255, 255, 255, 0.196)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.078)",
					"--dsw-alias-interactive-bg-hover": "rgba(235, 133, 85, 0.15)",
					"--dsw-alias-interactive-bg-active": "rgba(235, 133, 85, 0.24)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(230, 101, 158, 0.2)",
					"--dsw-focus-ring-color": "#eb8555",
					"--dsw-alias-button-tool-bar-fill": "rgba(255, 255, 255, 0.075)",
					"--dsw-alias-button-tool-bar-hover": "rgba(255, 255, 255, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(3, 2, 1, 0.72)",
					"--dsw-alias-file-diff-added-bg": "rgba(110, 216, 137, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(110, 216, 137, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#6ed889",
					"--dsw-alias-file-diff-deleted-bg": "rgba(230, 101, 158, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(230, 101, 158, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#e6659e",
					"--dsw-alias-state-business-primary": "#eb8555",
					"--dsw-alias-state-business-tertiary": "rgba(235, 133, 85, 0.12)",
					"--dsw-alias-state-success-primary": "#6ed889",
					"--dsw-alias-state-warn-primary": "#e7c952",
					"--dsw-alias-state-error-primary": "#e6659e",
					"--dsw-alias-markdown-code-block": "rgba(3, 2, 1, 0.42)",
					"--dsw-alias-markdown-inline-code": "rgba(255, 255, 255, 0.085)",
					"--dsw-alias-markdown-tag": "rgba(235, 133, 85, 0.18)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(255, 255, 255, 0.09)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(255, 255, 255, 0.14)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(255, 255, 255, 0.2)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(255, 255, 255, 0.2)",
					"--dsw-specific-sidebar-fill": "#130f0c",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.085)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.05)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.075)",
					"--dsw-specific-tip": "rgba(42, 38, 33, 0.94)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.09)",
					"--dsw-specific-bubble": "rgba(36, 32, 28, 0.92)",
					"--dsw-specific-bubble-highlight": "rgba(235, 133, 85, 0.16)"
				},
				glow: "radial-gradient(1180px 720px at 76% -14%, rgba(210, 118, 75, 0.32), transparent 64%), radial-gradient(900px 620px at 6% 108%, rgba(179, 103, 104, 0.2), transparent 60%), radial-gradient(1500px 950px at 50% 32%, rgba(39, 34, 30, 0.55), transparent 74%), radial-gradient(1400px 1000px at 50% 54%, transparent 44%, rgba(3, 2, 1, 0.42) 100%), linear-gradient(163deg, #1a1612 0%, #110e0b 55%, #16120f 100%)",
				defaults: {
					wallpaperOpacity: 0.22,
					wallpaperBlur: 4,
					sidebarOpacity: 0.28,
					composerOpacity: 0.5,
					modalOpacity: 0.92,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "midnight",
				colorScheme: "dark",
				tokens: {
					"--dsw-alias-bg-base": "#0b0b0c",
					"--dsw-alias-bg-layer-1": "#141415",
					"--dsw-alias-bg-layer-2": "rgba(35, 36, 37, 0.92)",
					"--dsw-alias-bg-layer-3": "#1b1b1c",
					"--dsw-alias-bg-module-platform": "#0e0e0f",
					"--dsw-alias-bg-overlay": "rgba(35, 36, 37, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(255, 255, 255, 0.03)",
					"--dsw-menu-surface-fill": "rgba(33, 34, 35, 0.46)",
					"--dsw-alias-menu-group-header-fill": "rgba(33, 34, 35, 0.94)",
					"--dsw-alias-label-primary": "#eff0f1",
					"--dsw-alias-label-secondary": "#c0c1c2",
					"--dsw-alias-label-tertiary": "#a3a4a5",
					"--dsw-alias-brand-primary": "#889ef6",
					"--dsw-alias-brand-primary-soft": "rgba(136, 158, 246, 0.12)",
					"--dsw-alias-brand-text": "#0f0f10",
					"--dsw-alias-button-primary-fill": "#889ef6",
					"--dsw-alias-button-primary-hover": "#a3b7ff",
					"--dsw-alias-button-primary-dimmed": "rgba(136, 158, 246, 0.16)",
					"--dsw-alias-button-elevated-fill": "#141415",
					"--dsw-alias-border-l1": "rgba(255, 255, 255, 0.062)",
					"--dsw-alias-border-l2": "rgba(255, 255, 255, 0.098)",
					"--dsw-alias-border-l3": "rgba(255, 255, 255, 0.142)",
					"--dsw-alias-border-l4": "rgba(255, 255, 255, 0.196)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(255, 255, 255, 0.078)",
					"--dsw-alias-interactive-bg-hover": "rgba(136, 158, 246, 0.15)",
					"--dsw-alias-interactive-bg-active": "rgba(136, 158, 246, 0.24)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(239, 103, 92, 0.2)",
					"--dsw-focus-ring-color": "#889ef6",
					"--dsw-alias-button-tool-bar-fill": "rgba(255, 255, 255, 0.075)",
					"--dsw-alias-button-tool-bar-hover": "rgba(255, 255, 255, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(0, 0, 1, 0.72)",
					"--dsw-alias-file-diff-added-bg": "rgba(110, 216, 137, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(110, 216, 137, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#6ed889",
					"--dsw-alias-file-diff-deleted-bg": "rgba(239, 103, 92, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(239, 103, 92, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#ef675c",
					"--dsw-alias-state-business-primary": "#889ef6",
					"--dsw-alias-state-business-tertiary": "rgba(136, 158, 246, 0.12)",
					"--dsw-alias-state-success-primary": "#6ed889",
					"--dsw-alias-state-warn-primary": "#fac053",
					"--dsw-alias-state-error-primary": "#ef675c",
					"--dsw-alias-markdown-code-block": "rgba(0, 0, 1, 0.42)",
					"--dsw-alias-markdown-inline-code": "rgba(255, 255, 255, 0.085)",
					"--dsw-alias-markdown-tag": "rgba(136, 158, 246, 0.18)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(255, 255, 255, 0.09)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(255, 255, 255, 0.14)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(255, 255, 255, 0.2)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(255, 255, 255, 0.2)",
					"--dsw-specific-sidebar-fill": "#09090a",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.085)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.05)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.075)",
					"--dsw-specific-tip": "rgba(30, 31, 32, 0.94)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.09)",
					"--dsw-specific-bubble": "rgba(25, 25, 26, 0.92)",
					"--dsw-specific-bubble-highlight": "rgba(136, 158, 246, 0.16)"
				},
				glow: "radial-gradient(1180px 720px at 76% -14%, rgba(121, 141, 219, 0.32), transparent 64%), radial-gradient(900px 620px at 6% 108%, rgba(84, 132, 181, 0.2), transparent 60%), radial-gradient(1500px 950px at 50% 32%, rgba(27, 28, 29, 0.55), transparent 74%), radial-gradient(1400px 1000px at 50% 54%, transparent 44%, rgba(0, 0, 0, 0.42) 100%), linear-gradient(163deg, #0f0f10 0%, #080809 55%, #0c0c0d 100%)",
				defaults: {
					wallpaperOpacity: 0.14,
					wallpaperBlur: 2,
					sidebarOpacity: 0.22,
					composerOpacity: 0.58,
					modalOpacity: 0.94,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "ivory",
				colorScheme: "light",
				tokens: {
					"--dsw-alias-bg-base": "#f3f0e7",
					"--dsw-alias-bg-layer-1": "#f6f2ea",
					"--dsw-alias-bg-layer-2": "rgba(255, 253, 246, 0.94)",
					"--dsw-alias-bg-layer-3": "#fbf7ee",
					"--dsw-alias-bg-module-platform": "#efebe3",
					"--dsw-alias-bg-overlay": "rgba(255, 255, 255, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(14, 13, 10, 0.04)",
					"--dsw-menu-surface-fill": "rgba(255, 252, 244, 0.58)",
					"--dsw-alias-menu-group-header-fill": "rgba(255, 252, 244, 0.94)",
					"--dsw-alias-label-primary": "#272623",
					"--dsw-alias-label-secondary": "#52504d",
					"--dsw-alias-label-tertiary": "#5e5d5a",
					"--dsw-alias-brand-primary": "#1d6cc1",
					"--dsw-alias-brand-primary-soft": "rgba(29, 108, 193, 0.17)",
					"--dsw-alias-brand-text": "#ffffff",
					"--dsw-alias-button-primary-fill": "#1d6cc1",
					"--dsw-alias-button-primary-hover": "#0d5cab",
					"--dsw-alias-button-primary-dimmed": "rgba(29, 108, 193, 0.16)",
					"--dsw-alias-button-elevated-fill": "#fbf7ee",
					"--dsw-alias-border-l1": "rgba(14, 13, 10, 0.1)",
					"--dsw-alias-border-l2": "rgba(14, 13, 10, 0.14)",
					"--dsw-alias-border-l3": "rgba(14, 13, 10, 0.185)",
					"--dsw-alias-border-l4": "rgba(14, 13, 10, 0.235)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(14, 13, 10, 0.118)",
					"--dsw-alias-interactive-bg-hover": "rgba(29, 108, 193, 0.1)",
					"--dsw-alias-interactive-bg-active": "rgba(29, 108, 193, 0.17)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(182, 50, 45, 0.13)",
					"--dsw-focus-ring-color": "#1d6cc1",
					"--dsw-alias-button-tool-bar-fill": "rgba(14, 13, 10, 0.072)",
					"--dsw-alias-button-tool-bar-hover": "rgba(14, 13, 10, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(211, 207, 198, 0.6)",
					"--dsw-alias-file-diff-added-bg": "rgba(0, 121, 53, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(0, 121, 53, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#007935",
					"--dsw-alias-file-diff-deleted-bg": "rgba(182, 50, 45, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(182, 50, 45, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#b6322d",
					"--dsw-alias-state-business-primary": "#1d6cc1",
					"--dsw-alias-state-business-tertiary": "rgba(29, 108, 193, 0.17)",
					"--dsw-alias-state-success-primary": "#007935",
					"--dsw-alias-state-warn-primary": "#896100",
					"--dsw-alias-state-error-primary": "#b6322d",
					"--dsw-alias-markdown-code-block": "rgba(14, 13, 10, 0.045)",
					"--dsw-alias-markdown-inline-code": "rgba(29, 108, 193, 0.17)",
					"--dsw-alias-markdown-tag": "rgba(29, 108, 193, 0.17)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(14, 13, 10, 0.2)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(14, 13, 10, 0.28)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(14, 13, 10, 0.36)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(14, 13, 10, 0.36)",
					"--dsw-specific-sidebar-fill": "#f1ede5",
					"--dsw-specific-sidebar-nav-item-active": "rgba(14, 13, 10, 0.075)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(14, 13, 10, 0.045)",
					"--dsw-specific-input-major": "#f6f2ea",
					"--dsw-specific-tip": "#fdf9f0",
					"--dsw-specific-selector": "rgba(14, 13, 10, 0.055)",
					"--dsw-specific-bubble": "#f9f5ec",
					"--dsw-specific-bubble-highlight": "rgba(29, 108, 193, 0.1)"
				},
				glow: "radial-gradient(1120px 680px at 78% -12%, rgba(153, 193, 243, 0.3), transparent 62%), radial-gradient(860px 580px at 8% 106%, rgba(232, 184, 167, 0.22), transparent 58%), radial-gradient(1400px 900px at 50% 30%, rgba(255, 255, 255, 0.62), transparent 74%), radial-gradient(1300px 950px at 50% 56%, transparent 46%, rgba(228, 225, 217, 0.4) 100%), linear-gradient(168deg, #f5f2e9 0%, #f0ece4 55%, #f4f0e8 100%)",
				defaults: {
					wallpaperOpacity: 0.12,
					wallpaperBlur: 2,
					sidebarOpacity: 0.18,
					composerOpacity: 0.62,
					modalOpacity: 0.96,
					material: "frosted",
					autodim: true
				}
			},
			{
				id: "mist",
				colorScheme: "light",
				tokens: {
					"--dsw-alias-bg-base": "#e3edf4",
					"--dsw-alias-bg-layer-1": "rgba(240, 248, 255, 0.62)",
					"--dsw-alias-bg-layer-2": "rgba(252, 253, 255, 0.94)",
					"--dsw-alias-bg-layer-3": "rgba(248, 252, 255, 0.74)",
					"--dsw-alias-bg-module-platform": "rgba(229, 240, 247, 0.78)",
					"--dsw-alias-bg-overlay": "rgba(255, 255, 255, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(10, 14, 16, 0.04)",
					"--dsw-menu-surface-fill": "rgba(249, 252, 255, 0.58)",
					"--dsw-alias-menu-group-header-fill": "rgba(249, 252, 255, 0.94)",
					"--dsw-alias-label-primary": "#242729",
					"--dsw-alias-label-secondary": "#4f5356",
					"--dsw-alias-label-tertiary": "#5d6164",
					"--dsw-alias-brand-primary": "#006cb5",
					"--dsw-alias-brand-primary-soft": "rgba(0, 108, 181, 0.12)",
					"--dsw-alias-brand-text": "#ffffff",
					"--dsw-alias-button-primary-fill": "#006cb5",
					"--dsw-alias-button-primary-hover": "#005c9b",
					"--dsw-alias-button-primary-dimmed": "rgba(0, 108, 181, 0.16)",
					"--dsw-alias-button-elevated-fill": "rgba(248, 252, 255, 0.74)",
					"--dsw-alias-border-l1": "rgba(10, 14, 16, 0.1)",
					"--dsw-alias-border-l2": "rgba(10, 14, 16, 0.14)",
					"--dsw-alias-border-l3": "rgba(10, 14, 16, 0.185)",
					"--dsw-alias-border-l4": "rgba(10, 14, 16, 0.235)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(10, 14, 16, 0.118)",
					"--dsw-alias-interactive-bg-hover": "rgba(0, 108, 181, 0.1)",
					"--dsw-alias-interactive-bg-active": "rgba(0, 108, 181, 0.17)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(182, 50, 45, 0.13)",
					"--dsw-focus-ring-color": "#006cb5",
					"--dsw-alias-button-tool-bar-fill": "rgba(10, 14, 16, 0.072)",
					"--dsw-alias-button-tool-bar-hover": "rgba(10, 14, 16, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(194, 204, 211, 0.6)",
					"--dsw-alias-file-diff-added-bg": "rgba(0, 117, 51, 0.195)",
					"--dsw-alias-file-diff-added-gutter": "rgba(0, 117, 51, 0.245)",
					"--dsw-alias-file-diff-added-marker": "#007533",
					"--dsw-alias-file-diff-deleted-bg": "rgba(182, 50, 45, 0.185)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(182, 50, 45, 0.235)",
					"--dsw-alias-file-diff-deleted-marker": "#b6322d",
					"--dsw-alias-state-business-primary": "#006cb5",
					"--dsw-alias-state-business-tertiary": "rgba(0, 108, 181, 0.12)",
					"--dsw-alias-state-success-primary": "#007533",
					"--dsw-alias-state-warn-primary": "#855e00",
					"--dsw-alias-state-error-primary": "#b6322d",
					"--dsw-alias-markdown-code-block": "rgba(10, 14, 16, 0.045)",
					"--dsw-alias-markdown-inline-code": "rgba(0, 108, 181, 0.1)",
					"--dsw-alias-markdown-tag": "rgba(0, 108, 181, 0.12)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(10, 14, 16, 0.2)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(10, 14, 16, 0.28)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(10, 14, 16, 0.36)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(10, 14, 16, 0.36)",
					"--dsw-specific-sidebar-fill": "rgba(235, 245, 253, 0.55)",
					"--dsw-specific-sidebar-nav-item-active": "rgba(255, 255, 255, 0.72)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(255, 255, 255, 0.4)",
					"--dsw-specific-input-major": "rgba(255, 255, 255, 0.72)",
					"--dsw-specific-tip": "rgba(246, 251, 255, 0.96)",
					"--dsw-specific-selector": "rgba(255, 255, 255, 0.72)",
					"--dsw-specific-bubble": "rgba(242, 250, 255, 0.72)",
					"--dsw-specific-bubble-highlight": "rgba(0, 108, 181, 0.1)"
				},
				glow: "radial-gradient(1120px 680px at 78% -12%, rgba(147, 195, 241, 0.3), transparent 62%), radial-gradient(860px 580px at 8% 106%, rgba(150, 209, 209, 0.22), transparent 58%), radial-gradient(1400px 900px at 50% 30%, rgba(255, 255, 255, 0.62), transparent 74%), radial-gradient(1300px 950px at 50% 56%, transparent 46%, rgba(212, 222, 229, 0.4) 100%), linear-gradient(168deg, #e5eff6 0%, #e0e9f1 55%, #e3edf5 100%)",
				defaults: {
					wallpaperOpacity: 0.3,
					wallpaperBlur: 8,
					sidebarOpacity: 0.34,
					composerOpacity: 0.36,
					modalOpacity: 0.9,
					material: "liquid",
					autodim: true
				}
			},
			{
				id: "rose",
				colorScheme: "light",
				tokens: {
					"--dsw-alias-bg-base": "#f8eced",
					"--dsw-alias-bg-layer-1": "#fbeeef",
					"--dsw-alias-bg-layer-2": "rgba(255, 251, 251, 0.94)",
					"--dsw-alias-bg-layer-3": "#fff3f4",
					"--dsw-alias-bg-module-platform": "#f3e7e8",
					"--dsw-alias-bg-overlay": "rgba(255, 255, 255, 0.92)",
					"--dsw-alias-bg-skeleton": "rgba(16, 12, 12, 0.04)",
					"--dsw-menu-surface-fill": "rgba(255, 250, 250, 0.58)",
					"--dsw-alias-menu-group-header-fill": "rgba(255, 250, 250, 0.94)",
					"--dsw-alias-label-primary": "#292526",
					"--dsw-alias-label-secondary": "#565151",
					"--dsw-alias-label-tertiary": "#666162",
					"--dsw-alias-brand-primary": "#a74693",
					"--dsw-alias-brand-primary-soft": "rgba(167, 70, 147, 0.12)",
					"--dsw-alias-brand-text": "#ffffff",
					"--dsw-alias-button-primary-fill": "#a74693",
					"--dsw-alias-button-primary-hover": "#933881",
					"--dsw-alias-button-primary-dimmed": "rgba(167, 70, 147, 0.16)",
					"--dsw-alias-button-elevated-fill": "#fff3f4",
					"--dsw-alias-border-l1": "rgba(16, 12, 12, 0.1)",
					"--dsw-alias-border-l2": "rgba(16, 12, 12, 0.14)",
					"--dsw-alias-border-l3": "rgba(16, 12, 12, 0.185)",
					"--dsw-alias-border-l4": "rgba(16, 12, 12, 0.235)",
					"--dsw-alias-border-l2-darkmode-thin": "rgba(16, 12, 12, 0.118)",
					"--dsw-alias-interactive-bg-hover": "rgba(167, 70, 147, 0.1)",
					"--dsw-alias-interactive-bg-active": "rgba(167, 70, 147, 0.17)",
					"--dsw-alias-interactive-bg-hover-danger": "rgba(182, 50, 45, 0.13)",
					"--dsw-focus-ring-color": "#a74693",
					"--dsw-alias-button-tool-bar-fill": "rgba(16, 12, 12, 0.072)",
					"--dsw-alias-button-tool-bar-hover": "rgba(16, 12, 12, 0.125)",
					"--dsw-alias-bg-mask-drop": "rgba(215, 203, 204, 0.6)",
					"--dsw-alias-file-diff-added-bg": "rgba(0, 119, 52, 0.115)",
					"--dsw-alias-file-diff-added-gutter": "rgba(0, 119, 52, 0.165)",
					"--dsw-alias-file-diff-added-marker": "#007734",
					"--dsw-alias-file-diff-deleted-bg": "rgba(182, 50, 45, 0.115)",
					"--dsw-alias-file-diff-deleted-gutter": "rgba(182, 50, 45, 0.165)",
					"--dsw-alias-file-diff-deleted-marker": "#b6322d",
					"--dsw-alias-state-business-primary": "#a74693",
					"--dsw-alias-state-business-tertiary": "rgba(167, 70, 147, 0.12)",
					"--dsw-alias-state-success-primary": "#007734",
					"--dsw-alias-state-warn-primary": "#885f00",
					"--dsw-alias-state-error-primary": "#b6322d",
					"--dsw-alias-markdown-code-block": "rgba(16, 12, 12, 0.045)",
					"--dsw-alias-markdown-inline-code": "rgba(167, 70, 147, 0.1)",
					"--dsw-alias-markdown-tag": "rgba(167, 70, 147, 0.12)",
					"--dsw-alias-scrollbar-bg-l1": "rgba(16, 12, 12, 0.2)",
					"--dsw-alias-scrollbar-bg-l2": "rgba(16, 12, 12, 0.28)",
					"--dsw-alias-scrollbar-hover-l1": "rgba(16, 12, 12, 0.36)",
					"--dsw-alias-scrollbar-hover-l2": "rgba(16, 12, 12, 0.36)",
					"--dsw-specific-sidebar-fill": "#f6e9ea",
					"--dsw-specific-sidebar-nav-item-active": "rgba(16, 12, 12, 0.075)",
					"--dsw-specific-sidebar-nav-item-hover": "rgba(16, 12, 12, 0.045)",
					"--dsw-specific-input-major": "#fbeeef",
					"--dsw-specific-tip": "#fff6f7",
					"--dsw-specific-selector": "rgba(16, 12, 12, 0.055)",
					"--dsw-specific-bubble": "#fdf0f1",
					"--dsw-specific-bubble-highlight": "rgba(167, 70, 147, 0.1)"
				},
				glow: "radial-gradient(1120px 680px at 78% -12%, rgba(226, 169, 211, 0.3), transparent 62%), radial-gradient(860px 580px at 8% 106%, rgba(215, 183, 222, 0.22), transparent 58%), radial-gradient(1400px 900px at 50% 30%, rgba(255, 255, 255, 0.62), transparent 74%), radial-gradient(1300px 950px at 50% 56%, transparent 46%, rgba(233, 221, 222, 0.4) 100%), linear-gradient(168deg, #faeeef 0%, #f5e8e9 55%, #f9eced 100%)",
				defaults: {
					wallpaperOpacity: 0.14,
					wallpaperBlur: 2,
					sidebarOpacity: 0.2,
					composerOpacity: 0.6,
					modalOpacity: 0.96,
					material: "frosted",
					autodim: true
				}
			}
		];

		/**
		 * Card order for the 主题皮肤 grid (m00986, user). The SKINS block above is generated —
		 * `scripts/apply-skin-system.cjs` owns its order and `npm run skin:check` diffs it — so the
		 * picker reads its own list instead of re-sorting the generated data. The Default chip is
		 * rendered separately and always sits first; this array is the eight presets after it:
		 * 干净明亮, iOS 扁平, Material 粉, 沉静蓝, 极光青, 星云紫, 余烬橙, 子夜黑 — light to dark,
		 * with the two neutral "system look" cards before the chromatic accents.
		 *
		 * An id that is not listed here (a future preset, or one a theme pack adds) keeps its SKINS
		 * order and follows the listed ones, so nothing disappears just because this list lagged.
		 */
		const SKIN_CARD_ORDER = ["mist", "ivory", "rose", "abyss", "aurora", "nebula", "ember", "midnight"];

		/** SKINS in card order: the listed ids first, then anything this build added later. */
		function skinsInCardOrder() {
			const byId = new Map(SKINS.map((skin) => [skin.id, skin]));
			const listed = new Set(SKIN_CARD_ORDER);
			const ordered = SKIN_CARD_ORDER.map((id) => byId.get(id)).filter(Boolean);
			return ordered.concat(SKINS.filter((skin) => !listed.has(skin.id)));
		}

		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
			"zone.theme": "主题与配色",
			"zone.wallpaper": "背景与壁纸",
			"zone.packs": "导入与导出",
			"settings.nav": "外观",
			"skin.title": "主题皮肤",
			"skin.default": "默认",
			"skin.abyss": "沉静蓝",
			"skin.aurora": "极光青",
			"skin.nebula": "星云紫",
			"skin.ember": "余烬橙",
			"skin.midnight": "子夜黑",
			"skin.ivory": "iOS 扁平",
			"skin.mist": "干净明亮",
			"skin.rose": "Material 粉",
			"background.choose": "选择图片",
			"background.opacity": "壁纸能见度",
			"background.blur": "壁纸模糊度",
			"background.blurSuppressed": "低功耗模式下不生效",
			"background.sidebarOpacity": "侧边栏透明度",
			"glass.separateSidebar": "单独设置侧边栏透明度",
			"glass.perSurface": "分别调整侧边栏、输入框和弹窗",
			"glass.noWallpaper": "选好壁纸后，这里可以调它的能见度；模糊同时作用于全页玻璃表面",
			"glass.title": "玻璃效果",
			"glass.performance": "低功耗模式",
			"glass.performanceAuto": "跟随系统的「减少透明度」设置",
			"glass.performanceAutoReset": "交还给自动",
			"glass.help": "越右越透明，越左越实；模糊作用于壁纸与所有玻璃面。",
			"material.frosted": "毛玻璃",
			"material.liquid": "液态玻璃",
			"material.hint": "只换玻璃质感，不动滑杆数值。",
			"material.frosted.desc": "经典毛玻璃：奶霜质感，文字更清晰",
			"material.liquid.desc": "通透润泽，折射感更强，更显壁纸",
			"composer.opacity": "输入框透明度",
			"composer.hint": "越右越透明，越左越实。",
			"background.hint": "壁纸透过面板显示，内层表面保持不透明。",
			"background.history": "最近使用",
			"background.historyApply": "点击换回这张壁纸",
			"storage.hint": "部分设置没能写入本地存储（配额已满或浏览器处于隐私模式）——本次会话仍然生效，重启后可能回到旧值。",
			"accent.title": "强调色",
			"accent.pickLabel": "点击选择你的强调色",
			"accent.addCustom": "添加自定义颜色",
			"accent.pick": "选色…",
			"accent.apply": "应用",
			"accent.hex": "输入色值 #rrggbb",
			"accent.random": "随机选择预选色",
			"accent.clear": "恢复主题色",
			"accent.hint": "自定义强调色是叠加层，不改皮肤本身；「恢复主题色」回到皮肤默认强调色。",
			"packs.import": "导入主题包",
			"packs.share": "复制分享链接",
			"packs.apply": "应用",
			"packs.surprise": "随机换一个",
			"packs.surpriseArmed": "再点一次确认",
			"packs.surpriseCancel": "取消",
			"packs.reset": "恢复出厂设置（保留导入内容）",
			"packs.resetArmed": "确认恢复出厂？",
			"packs.resetCancel": "取消",
			"packs.resetDone": "已恢复出厂设置，当前皮肤：{skin}。",
			"packs.remove": "移除",
			"packs.empty": "还没有主题包。导入 JSON 主题包，或直接选上面的内置皮肤。",
			"packs.imported": "已导入「{name}」✓",
			"packs.importFailed": "导入失败：{error}",
			"packs.rejected": "主题包被拒绝——\n{errors}",
			"packs.removed": "已移除「{name}」",
			"packs.shareCopied": "已复制 ✓",
			"packs.shareFailed": "复制失败，请手动复制：{url}",
			"packs.shareUnavailable": "当前是内置外观，没有可分享的主题：先选一个皮肤或主题包。",
			"packs.export": "导出主题包",
			"bg2.form": "背景形式",
			"bg2.formSolid": "纯色背景",
			"bg2.solidPick": "点击选择你的背景色",
			"bg2.formFixed": "固定图片",
			"bg2.formRotation": "图片轮播",
			"bg2.local": "本地图片",
			"bg2.url": "图片链接",
			"bg2.source": "图片来源",
			"bg2.gradient": "渐变色",
			"bg2.gradientPick": "点击选择你的渐变色",
			"bg2.apply": "保存",
			"bg2.autodim": "自动弱化（壁纸不透明度最高 45%，避免抢内容）",
			"bg2.fill": "填充方式",
			"bg2.fillCover": "裁剪填充",
			"bg2.fillContain": "完整显示",
			"bg2.fillBlur": "模糊填充",
			"bg2.urlInvalid": "链接不被支持：仅支持 http/https 或 data:image 图片链接",
			"bg2.urlEmpty": "还没有图片链接：粘贴链接后点「保存」。",
			"bg2.urlLoadFailed": "图片加载失败，请检查链接是否有效",
			"bg2.refreshUrlOnly": "定时更新只对「图片链接」生效。",
			"bg2.refresh": "定时更新缓存",
			"bg2.refreshHours": "更新间隔（小时）",
			"bg2.rotationSettings": "轮播设置",
			"bg2.rotationList": "轮换链接（每行一条，最多 20 条）",
			"bg2.rotationSave": "保存列表",
			"bg2.rotationSequential": "按顺序轮播",
			"bg2.rotationRandom": "随机顺序",
			"bg2.rotationMinutes": "切换间隔",
			"bg2.unitMinutes": "分钟",
			"bg2.unitHours": "小时",
			"bg2.unitDays": "天",
			"bg2.rotationNow": "切换到下一张",
			"bg2.rotationNeedTwo": "轮换至少需要 2 条有效链接，已为你保持关闭",
			"bg2.rotationUrlOnly": "图片轮播只对「图片链接」生效。",
			"bg2.rotationNoValid": "没有可用的链接：每行需要是一条 http/https 图片链接",
			"bg2.rotationDropped": "已忽略 {n} 行：不是有效的 http/https 图片链接",
			"bg2.rotationSourceLinks": "图片链接",
			"bg2.rotationSourceFolder": "本地文件夹",
			"bg2.rotationFolderHint": "从对话框选一个文件夹，照片会自动加入轮播。",
			"bg2.folderAdd": "新增文件夹",
			"bg2.pathList": "路径列表",
			"bg2.pathFolder": "文件夹",
			"bg2.pathRemove": "删除",
			"bg2.pathEmpty": "还没有添加文件夹",
			"bg2.tableType": "类型",
			"bg2.tablePath": "路径",
			"bg2.dirUnsupported": "当前环境不支持文件夹选择",
			"bg2.rotationFolderManual": "这个环境没有系统文件夹对话框：直接输入文件夹路径，点「确认」后由宿主校验。",
			"bg2.rotationFolderPlaceholder": "例如 /home/me/Pictures 或 ~/Pictures",
			"bg2.rotationFolderConfirm": "确认",
			"bg2.rotationFolderCount": "找到 {n} 张图片",
			"bg2.rotationFolderInvalid": "这个路径不能用：太长或含控制字符",
			"bg2.rotationFolderUnset": "还没有设置文件夹",
			"bg2.rotationFolderNotAbsolute": "请填绝对路径（或以 ~/ 开头）",
			"bg2.rotationFolderMissing": "找不到这个文件夹",
			"bg2.rotationFolderNotDirectory": "这个路径不是文件夹",
			"bg2.rotationFolderUnreadable": "没有权限读取这个文件夹",
			"bg2.rotationFolderHostDown": "没有连上插件的宿主部分，读不了本地文件夹（仅桌面版和带宿主的网页版可用）",
			"bg2.remove": "清除壁纸",
			"bg2.frame": "位置与缩放",
			"bg2.frameX": "水平偏移",
			"bg2.frameY": "垂直偏移",
			"bg2.frameZoom": "缩放比例",
			"bg2.frameReset": "恢复默认",
			"modal.title": "弹窗透明度",
			"modal.hint": "弹层底填充透明度：越右越透，越左越实；壁纸在场时部分面有 92% 可读性下限。",
			"modal.floorMark": "已到可读性下限 92%",
		};

		/** English dictionary, checked complete against the zh key set. */
		const en = {
			"zone.theme": "Theme & colors",
			"zone.wallpaper": "Background & wallpaper",
			"zone.packs": "Import & export",
			"settings.nav": "Appearance",
			"skin.title": "Theme skins",
			"skin.default": "Default",
			"skin.abyss": "Deep Blue",
			"skin.aurora": "Aurora Green",
			"skin.nebula": "Nebula Purple",
			"skin.ember": "Ember Amber",
			"skin.midnight": "Midnight OLED",
			"skin.ivory": "iOS Flat",
			"skin.mist": "Clear Bright",
			"skin.rose": "Material Pink",
			"background.choose": "Choose image",
			"background.opacity": "Wallpaper transparency",
			"background.blur": "Wallpaper blur",
			"background.blurSuppressed": "Not applied while low-power mode is on",
			"background.sidebarOpacity": "Sidebar transparency",
			"glass.separateSidebar": "Set sidebar transparency separately",
			"glass.perSurface": "Adjust sidebar, input box and popups separately",
			"glass.noWallpaper": "Pick a wallpaper below to adjust its visibility here; blur also applies to every glass surface on the page",
			"glass.title": "Glass effect",
			"glass.performance": "Low-power mode",
			"glass.performanceAuto": "Automatic: follows the system reduce-transparency setting",
			"glass.performanceAutoReset": "Hand it back to automatic",
			"glass.help": "Right is more transparent, left is more solid; blur applies to the wallpaper and every glass surface.",
			"material.frosted": "Frosted glass",
			"material.liquid": "Liquid glass",
			"material.hint": "Switches the glass character only — no slider values change.",
			"material.frosted.desc": "Classic frost: milky texture, crisper text",
			"material.liquid.desc": "Clearer and glossier, with stronger refraction",
			"composer.opacity": "Input box transparency",
			"composer.hint": "Right for a see-through box, left for a solid one.",
			"background.hint": "The wallpaper shows through the panels; inner surfaces stay opaque.",
			"background.history": "Recent",
			"background.historyApply": "Click to switch back",
			"storage.hint": "Some settings could not be saved to local storage (quota full, or the browser is in private mode). They still apply in this session but may revert after a restart.",
			"accent.title": "Accent",
			"accent.pickLabel": "Pick your accent colour",
			"accent.addCustom": "Add a custom colour",
			"accent.pick": "Pick…",
			"accent.apply": "Apply",
			"accent.hex": "Type a hex value #rrggbb",
			"accent.random": "Random preset",
			"accent.clear": "Reset to theme",
			"accent.hint": "The custom accent is an override layer — the skin itself is untouched. Reset returns to the skin's own accent.",
			"packs.import": "Import theme pack",
			"packs.share": "Copy share link",
			"packs.apply": "Apply",
			"packs.surprise": "Random theme",
			"packs.surpriseArmed": "Click again to confirm",
			"packs.surpriseCancel": "Cancel",
			"packs.reset": "Restore factory settings (keeps your imports)",
			"packs.resetArmed": "Confirm factory reset?",
			"packs.resetCancel": "Cancel",
			"packs.resetDone": "Factory settings restored. Skin: {skin}.",
			"packs.remove": "Remove",
			"packs.empty": "No packs yet. Import a JSON theme pack, or pick a built-in skin above.",
			"packs.imported": "Imported \"{name}\" ✓",
			"packs.importFailed": "Import failed: {error}",
			"packs.rejected": "Theme pack rejected —\n{errors}",
			"packs.removed": "Removed \"{name}\"",
			"packs.shareCopied": "Copied ✓",
			"packs.shareFailed": "Copy failed — copy it manually: {url}",
			"packs.shareUnavailable": "A built-in appearance is active, so there is nothing to share. Pick a skin or pack above first.",
			"packs.export": "Export theme pack",
			"bg2.form": "Background style",
			"bg2.formSolid": "Solid colour",
			"bg2.solidPick": "Pick your background colour",
			"bg2.formFixed": "Fixed image",
			"bg2.formRotation": "Slideshow",
			"bg2.local": "Local image",
			"bg2.url": "Image URL",
			"bg2.source": "Image source",
			"bg2.gradient": "Gradient",
			"bg2.gradientPick": "Pick your gradient",
			"bg2.apply": "Save",
			"bg2.autodim": "Auto-dim (cap wallpaper opacity at 45% so it never steals focus)",
			"bg2.fill": "Fill mode",
			"bg2.fillCover": "Crop to fill",
			"bg2.fillContain": "Contain",
			"bg2.fillBlur": "Blurred fill",
			"bg2.urlInvalid": "Unsupported link — only http/https or data:image image URLs are supported",
			"bg2.urlEmpty": "No image link yet — paste one, then press Save.",
			"bg2.urlLoadFailed": "Failed to load the image — please check the link",
			"bg2.refreshUrlOnly": "Scheduled refresh only works for Image URL.",
			"bg2.refresh": "Refresh on a schedule",
			"bg2.refreshHours": "Refresh interval (hours)",
			"bg2.rotationSettings": "Slideshow settings",
			"bg2.rotationList": "Slideshow links (one per line, up to 20)",
			"bg2.rotationSave": "Save list",
			"bg2.rotationSequential": "In order",
			"bg2.rotationRandom": "Random order",
			"bg2.rotationMinutes": "Interval",
			"bg2.unitMinutes": "minutes",
			"bg2.unitHours": "hours",
			"bg2.unitDays": "days",
			"bg2.rotationNow": "Next now",
			"bg2.rotationNeedTwo": "Slideshow needs at least 2 valid links, so it was left off",
			"bg2.rotationUrlOnly": "The slideshow only works with Image URL.",
			"bg2.rotationNoValid": "No usable link: each line must be an http/https image link",
			"bg2.rotationDropped": "Ignored {n} line(s) that are not valid http/https image links",
			"bg2.rotationSourceLinks": "Image links",
			"bg2.rotationSourceFolder": "Local folder",
			"bg2.rotationFolderHint": "Pick a folder in the dialog; its photos join the slideshow.",
			"bg2.folderAdd": "Add folder",
			"bg2.pathList": "Path list",
			"bg2.pathFolder": "Folder",
			"bg2.pathRemove": "Remove",
			"bg2.pathEmpty": "No folder added yet",
			"bg2.tableType": "Type",
			"bg2.tablePath": "Path",
			"bg2.dirUnsupported": "Folder picking is not available here",
			"bg2.rotationFolderManual": "Folder picking is not available here: type the folder path and press Confirm — the host checks it.",
			"bg2.rotationFolderPlaceholder": "e.g. /home/me/Pictures or ~/Pictures",
			"bg2.rotationFolderConfirm": "Confirm",
			"bg2.rotationFolderCount": "Found {n} image(s)",
			"bg2.rotationFolderInvalid": "This path cannot be used: too long or contains control characters",
			"bg2.rotationFolderUnset": "No folder is set yet",
			"bg2.rotationFolderNotAbsolute": "Use an absolute path (or one starting with ~/)",
			"bg2.rotationFolderMissing": "This folder was not found",
			"bg2.rotationFolderNotDirectory": "This path is not a folder",
			"bg2.rotationFolderUnreadable": "No permission to read this folder",
			"bg2.rotationFolderHostDown": "The plugin's host part is not reachable, so local folders cannot be read (desktop app and web with the host part only)",
			"bg2.remove": "Clear wallpaper",
			"bg2.frame": "Position & zoom",
			"bg2.frameX": "Horizontal offset",
			"bg2.frameY": "Vertical offset",
			"bg2.frameZoom": "Zoom",
			"bg2.frameReset": "Reset",
			"modal.title": "Popup transparency",
			"modal.hint": "Popup fill opacity: right = more see-through, left = more solid. With a wallpaper some surfaces stop at the 92% readability floor.",
			"modal.floorMark": "at the 92% floor",
		};

		/** JA dictionary (community translation). */
		const ja = {
			"zone.theme": "テーマと配色",
			"zone.wallpaper": "背景と壁紙",
			"zone.packs": "読み込みと書き出し",
			"settings.nav": "テーマ / 外観",
			"skin.title": "テーマスキン",
			"skin.default": "デフォルト",
			"skin.abyss": "ディープブルー",
			"skin.aurora": "オーロラグリーン",
			"skin.nebula": "星雲パープル",
			"skin.ember": "残り火アンバー",
			"skin.midnight": "ミッドナイトOLED",
			"skin.ivory": "iOSフラット",
			"skin.mist": "クリアブライト",
			"skin.rose": "マテリアルピンク",
			"background.choose": "画像を選択",
			"background.opacity": "壁紙の透明度",
			"background.blur": "壁紙のぼかし",
			"background.blurSuppressed": "低電力モードでは適用されません",
			"background.sidebarOpacity": "サイドバーの透明度",
			"glass.separateSidebar": "サイドバーの透明度を個別に設定",
			"glass.perSurface": "サイドバー・入力欄・ポップアップを個別に調整",
			"glass.noWallpaper": "下で壁紙を選ぶと、ここで見え方を調整できます。ぼかしはページ全体のガラス面にも効きます",
			"glass.title": "ガラス効果",
			"glass.performance": "低電力モード",
			"glass.performanceAuto": "自動的に設定（システムの「透明感を減らす」に従う）",
			"glass.performanceAutoReset": "自動に戻す",
			"glass.help": "右ほど透明、左ほど不透明。ぼかしは壁紙とすべてのガラス面に効きます。",
			"material.frosted": "すりガラス",
			"material.liquid": "リキッドグラス",
			"material.hint": "ガラスの質感だけを切り替え、スライダーの値は変えません。",
			"material.frosted.desc": "定番のすりガラス：乳白色で文字がくっきり",
			"material.liquid.desc": "より透明で光沢があり、屈折感が強い",
			"composer.opacity": "入力欄の透明度",
			"composer.hint": "右ほど透明、左ほど不透明。",
			"background.hint": "壁紙はパネル越しに見え、内側の面は不透明のままです。",
			"background.history": "最近使ったもの",
			"background.historyApply": "クリックでこの壁紙に戻る",
			"storage.hint": "一部の設定をローカルストレージに保存できませんでした（容量上限、またはプライベートモード）。今回は有効ですが、再起動後に戻る場合があります。",
			"accent.title": "アクセントカラー",
			"accent.pickLabel": "アクセントカラーを選択",
			"accent.addCustom": "カスタムカラーを追加",
			"accent.pick": "色を選ぶ…",
			"accent.apply": "適用",
			"accent.hex": "色値 #rrggbb を入力",
			"accent.random": "プリセットからランダム",
			"accent.clear": "テーマカラーに戻す",
			"accent.hint": "カスタムのアクセントカラーはオーバーライド層で、スキン自体は変わりません。「テーマカラーに戻す」でスキン既定に戻ります。",
			"packs.import": "テーマパックを読み込む",
			"packs.share": "共有リンクをコピー",
			"packs.apply": "適用",
			"packs.surprise": "ランダムに切り替え",
			"packs.surpriseArmed": "もう一度クリックで確定",
			"packs.surpriseCancel": "キャンセル",
			"packs.reset": "設定を出荷状態に戻す（導入済みは残ります）",
			"packs.resetArmed": "初期化しますか？",
			"packs.resetCancel": "キャンセル",
			"packs.resetDone": "設定を出荷状態に戻しました。スキン：{skin}。",
			"packs.remove": "削除",
			"packs.empty": "テーマパックはまだありません。JSON テーマパックを読み込むか、上で内蔵スキンを選んでください。",
			"packs.imported": "「{name}」を読み込みました ✓",
			"packs.importFailed": "読み込みに失敗しました：{error}",
			"packs.rejected": "テーマパックが拒否されました——\n{errors}",
			"packs.removed": "「{name}」を削除しました",
			"packs.shareCopied": "コピーしました ✓",
			"packs.shareFailed": "コピーに失敗しました。手動でコピーしてください：{url}",
			"packs.shareUnavailable": "内蔵の外観が有効なため共有できるテーマがありません。先にスキンかテーマパックを選んでください。",
			"packs.export": "テーマパックを書き出す",
			"bg2.form": "背景の形式",
			"bg2.formSolid": "単色",
			"bg2.solidPick": "背景色を選択",
			"bg2.formFixed": "固定画像",
			"bg2.formRotation": "スライドショー",
			"bg2.local": "ローカル画像",
			"bg2.url": "画像 URL",
			"bg2.source": "画像ソース",
			"bg2.gradient": "グラデーション",
			"bg2.gradientPick": "グラデーションを選択",
			"bg2.apply": "保存",
			"bg2.autodim": "自動ディム（壁紙の不透明度を最大 45% に抑える）",
			"bg2.fill": "表示方法",
			"bg2.fillCover": "切り抜いて埋める",
			"bg2.fillContain": "全体表示",
			"bg2.fillBlur": "ぼかし埋め",
			"bg2.urlInvalid": "サポート外のリンクです：http/https または data:image の画像URLのみ利用できます",
			"bg2.urlEmpty": "まだ画像リンクがありません。貼り付けて「保存」を押してください。",
			"bg2.urlLoadFailed": "画像の読み込みに失敗しました。リンクを確認してください",
			"bg2.refreshUrlOnly": "定期更新は「画像 URL」でのみ有効です。",
			"bg2.refresh": "定期的に更新",
			"bg2.refreshHours": "更新間隔（時間）",
			"bg2.rotationSettings": "ローテーション設定",
			"bg2.rotationList": "ローテーションのリンク（1 行に 1 件、最大 20 件）",
			"bg2.rotationSave": "リストを保存",
			"bg2.rotationSequential": "順番に再生",
			"bg2.rotationRandom": "ランダム順",
			"bg2.rotationMinutes": "切り替え間隔",
			"bg2.unitMinutes": "分",
			"bg2.unitHours": "時間",
			"bg2.unitDays": "日",
			"bg2.rotationNow": "次の画像へ",
			"bg2.rotationNeedTwo": "ローテーションには有効なリンクが 2 件以上必要です。オフのままにしました",
			"bg2.rotationUrlOnly": "スライドショーは「画像 URL」でのみ動作します。",
			"bg2.rotationNoValid": "使えるリンクがありません：各行は http/https の画像リンクにしてください",
			"bg2.rotationDropped": "有効な http/https 画像リンクではない {n} 行を無視しました",
			"bg2.rotationSourceLinks": "画像リンク",
			"bg2.rotationSourceFolder": "ローカルフォルダ",
			"bg2.rotationFolderHint": "ダイアログでフォルダを選ぶと、その写真がローテーションに加わります。",
			"bg2.folderAdd": "フォルダを追加",
			"bg2.pathList": "パス一覧",
			"bg2.pathFolder": "フォルダ",
			"bg2.pathRemove": "削除",
			"bg2.pathEmpty": "フォルダがまだありません",
			"bg2.tableType": "種類",
			"bg2.tablePath": "パス",
			"bg2.dirUnsupported": "この環境ではフォルダ選択を使えません",
			"bg2.rotationFolderManual": "この環境にはフォルダ選択ダイアログがありません。パスを入力して「確認」を押すと、ホスト側で検証します。",
			"bg2.rotationFolderPlaceholder": "例: /home/me/Pictures または ~/Pictures",
			"bg2.rotationFolderConfirm": "確認",
			"bg2.rotationFolderCount": "画像が {n} 枚見つかりました",
			"bg2.rotationFolderInvalid": "このパスは使えません：長すぎるか制御文字が含まれています",
			"bg2.rotationFolderUnset": "フォルダがまだ設定されていません",
			"bg2.rotationFolderNotAbsolute": "絶対パス（または ~/ で始まるパス）を指定してください",
			"bg2.rotationFolderMissing": "このフォルダが見つかりません",
			"bg2.rotationFolderNotDirectory": "このパスはフォルダではありません",
			"bg2.rotationFolderUnreadable": "このフォルダを読む権限がありません",
			"bg2.rotationFolderHostDown": "プラグインのホスト側に接続できないため、ローカルフォルダを読めません（デスクトップ版と、ホスト側付きの Web 版のみ）",
			"bg2.remove": "壁紙をクリア",
			"bg2.frame": "位置とズーム",
			"bg2.frameX": "水平オフセット",
			"bg2.frameY": "垂直オフセット",
			"bg2.frameZoom": "ズーム",
			"bg2.frameReset": "初期値に戻す",
			"modal.title": "ポップアップの透明度",
			"modal.hint": "ポップアップ背景の透明度：右ほど透け、左ほど不透明。壁紙があるときは一部の面が可読性の下限 92% で止まります。",
			"modal.floorMark": "可読下限 92% に到達",
		};

		/** KO dictionary (community translation). */
		const ko = {
			"zone.theme": "테마 및 색상",
			"zone.wallpaper": "배경 및 배경 화면",
			"zone.packs": "가져오기 및 내보내기",
			"settings.nav": "테마 / 외관",
			"skin.title": "테마 스킨",
			"skin.default": "기본",
			"skin.abyss": "딥 블루",
			"skin.aurora": "오로라 그린",
			"skin.nebula": "성운 퍼플",
			"skin.ember": "잔불 앰버",
			"skin.midnight": "미드나잇 OLED",
			"skin.ivory": "iOS 플랫",
			"skin.mist": "클리어 브라이트",
			"skin.rose": "머티리얼 핑크",
			"background.choose": "이미지 선택",
			"background.opacity": "배경화면 투명도",
			"background.blur": "배경 흐림",
			"background.blurSuppressed": "저전력 모드에서는 적용되지 않습니다",
			"background.sidebarOpacity": "사이드바 투명도",
			"glass.separateSidebar": "사이드바 투명도 개별 설정",
			"glass.perSurface": "사이드바·입력창·팝업 개별 조정",
			"glass.noWallpaper": "아래에서 배경화면을 고르면 여기서 보이는 정도를 조정할 수 있습니다. 흐림은 페이지의 모든 유리 표면에도 적용됩니다",
			"glass.title": "글래스 효과",
			"glass.performance": "저전력 모드",
			"glass.performanceAuto": "자동(시스템의 투명도 감소 설정 따름)",
			"glass.performanceAutoReset": "자동으로 되돌리기",
			"glass.help": "오른쪽일수록 투명, 왼쪽일수록 불투명. 흐림은 배경화면과 모든 유리 표면에 적용됩니다.",
			"material.frosted": "새틴 글래스",
			"material.liquid": "리퀴드 글래스",
			"material.hint": "유리 질감만 바꾸고 슬라이더 값은 바꾸지 않습니다.",
			"material.frosted.desc": "클래식 새틴: 뿌연 질감, 더 선명한 글자",
			"material.liquid.desc": "더 투명하고 광택이 있으며 굴절감이 강함",
			"composer.opacity": "입력창 투명도",
			"composer.hint": "오른쪽일수록 투명, 왼쪽일수록 불투명.",
			"background.hint": "배경화면은 패널을 통해 비치고, 내부 표면은 불투명하게 유지됩니다.",
			"background.history": "최근 사용",
			"background.historyApply": "클릭하면 이 배경화면으로 되돌아갑니다",
			"storage.hint": "일부 설정을 로컬 저장소에 저장하지 못했습니다(용량 초과 또는 시크릿 모드). 이번 세션에서는 적용되지만 재시작 후 되돌아갈 수 있습니다.",
			"accent.title": "강조색",
			"accent.pickLabel": "강조색 선택",
			"accent.addCustom": "사용자 지정 색 추가",
			"accent.pick": "색상 선택…",
			"accent.apply": "적용",
			"accent.hex": "색상 값 #rrggbb 입력",
			"accent.random": "프리셋에서 무작위",
			"accent.clear": "테마 색상으로 복원",
			"accent.hint": "사용자 지정 강조색은 오버레이 레이어이며 스킨 자체는 바뀌지 않습니다. 「테마 색상으로 복원」하면 스킨 기본 강조색으로 돌아갑니다.",
			"packs.import": "테마 팩 가져오기",
			"packs.share": "공유 링크 복사",
			"packs.apply": "적용",
			"packs.surprise": "무작위 테마",
			"packs.surpriseArmed": "한 번 더 눌러 확인",
			"packs.surpriseCancel": "취소",
			"packs.reset": "기본 설정으로 복원 (가져온 항목은 유지)",
			"packs.resetArmed": "복원할까요?",
			"packs.resetCancel": "취소",
			"packs.resetDone": "기본 설정으로 복원했습니다. 현재 스킨: {skin}.",
			"packs.remove": "제거",
			"packs.empty": "아직 테마 팩이 없습니다. JSON 테마 팩을 가져오거나 위에서 내장 스킨을 고르세요.",
			"packs.imported": "「{name}」을(를) 가져왔습니다 ✓",
			"packs.importFailed": "가져오기 실패: {error}",
			"packs.rejected": "테마 팩이 거부되었습니다:\n{errors}",
			"packs.removed": "「{name}」을(를) 제거했습니다",
			"packs.shareCopied": "복사했습니다 ✓",
			"packs.shareFailed": "복사에 실패했습니다. 수동으로 복사해 주세요: {url}",
			"packs.shareUnavailable": "내장 외관이 적용 중이라 공유할 테마가 없습니다. 먼저 스킨이나 테마 팩을 고르세요.",
			"packs.export": "테마 팩 내보내기",
			"bg2.form": "배경 형식",
			"bg2.formSolid": "단색",
			"bg2.solidPick": "배경색 선택",
			"bg2.formFixed": "고정 이미지",
			"bg2.formRotation": "슬라이드쇼",
			"bg2.local": "로컬 이미지",
			"bg2.url": "이미지 링크",
			"bg2.source": "이미지 소스",
			"bg2.gradient": "그라디언트",
			"bg2.gradientPick": "그라디언트 선택",
			"bg2.apply": "저장",
			"bg2.autodim": "자동 은은함 (배경 불투명도를 최대 45%로 제한)",
			"bg2.fill": "채우기 방식",
			"bg2.fillCover": "잘라 채우기",
			"bg2.fillContain": "전체 표시",
			"bg2.fillBlur": "흐림 채움",
			"bg2.urlInvalid": "지원하지 않는 링크입니다. http/https 또는 data:image 이미지 URL만 사용할 수 있습니다",
			"bg2.urlEmpty": "아직 이미지 링크가 없습니다. 붙여넣고 「저장」을 누르세요.",
			"bg2.urlLoadFailed": "이미지를 불러오지 못했습니다. 링크를 확인해 주세요",
			"bg2.refreshUrlOnly": "정기 업데이트는 「이미지 URL」에서만 동작합니다.",
			"bg2.refresh": "주기적 새로 고침",
			"bg2.refreshHours": "업데이트 간격 (시간)",
			"bg2.rotationSettings": "순환 설정",
			"bg2.rotationList": "순환 링크 (한 줄에 하나, 최대 20개)",
			"bg2.rotationSave": "목록 저장",
			"bg2.rotationSequential": "순서대로",
			"bg2.rotationRandom": "무작위 순서",
			"bg2.rotationMinutes": "전환 간격",
			"bg2.unitMinutes": "분",
			"bg2.unitHours": "시간",
			"bg2.unitDays": "일",
			"bg2.rotationNow": "다음 이미지로",
			"bg2.rotationNeedTwo": "순환에는 유효한 링크가 2개 이상 필요하여 꺼 둔 채로 두었습니다",
			"bg2.rotationUrlOnly": "슬라이드쇼는 「이미지 URL」에서만 동작합니다.",
			"bg2.rotationNoValid": "사용할 수 있는 링크가 없습니다: 각 줄은 http/https 이미지 링크여야 합니다",
			"bg2.rotationDropped": "유효한 http/https 이미지 링크가 아닌 {n}줄을 무시했습니다",
			"bg2.rotationSourceLinks": "이미지 링크",
			"bg2.rotationSourceFolder": "로컬 폴더",
			"bg2.rotationFolderHint": "대화상자에서 폴더를 고르면 그 사진이 순환에 들어갑니다.",
			"bg2.folderAdd": "폴더 추가",
			"bg2.pathList": "경로 목록",
			"bg2.pathFolder": "폴더",
			"bg2.pathRemove": "삭제",
			"bg2.pathEmpty": "아직 추가한 폴더가 없습니다",
			"bg2.tableType": "유형",
			"bg2.tablePath": "경로",
			"bg2.dirUnsupported": "이 환경에서는 폴더 선택을 사용할 수 없습니다",
			"bg2.rotationFolderManual": "이 환경에는 폴더 선택 대화상자가 없습니다. 경로를 입력하고 「확인」을 누르면 호스트가 검증합니다.",
			"bg2.rotationFolderPlaceholder": "예: /home/me/Pictures 또는 ~/Pictures",
			"bg2.rotationFolderConfirm": "확인",
			"bg2.rotationFolderCount": "이미지 {n}장을 찾았습니다",
			"bg2.rotationFolderInvalid": "이 경로는 사용할 수 없습니다: 너무 길거나 제어 문자가 있습니다",
			"bg2.rotationFolderUnset": "아직 폴더가 설정되지 않았습니다",
			"bg2.rotationFolderNotAbsolute": "절대 경로(또는 ~/로 시작하는 경로)를 입력하세요",
			"bg2.rotationFolderMissing": "이 폴더를 찾을 수 없습니다",
			"bg2.rotationFolderNotDirectory": "이 경로는 폴더가 아닙니다",
			"bg2.rotationFolderUnreadable": "이 폴더를 읽을 권한이 없습니다",
			"bg2.rotationFolderHostDown": "플러그인의 호스트 부분에 연결할 수 없어 로컬 폴더를 읽을 수 없습니다(데스크톱 앱과 호스트 부분이 있는 웹 버전에서만 가능)",
			"bg2.remove": "배경화면 지우기",
			"bg2.frame": "위치와 확대/축소",
			"bg2.frameX": "가로 오프셋",
			"bg2.frameY": "세로 오프셋",
			"bg2.frameZoom": "확대/축소",
			"bg2.frameReset": "기본값으로",
			"modal.title": "팝업 투명도",
			"modal.hint": "팝업 바탕 투명도: 오른쪽일수록 비치고 왼쪽일수록 불투명합니다. 배경 그림이 있으면 일부 면은 가독성 하한 92%에서 멈춥니다.",
			"modal.floorMark": "가독성 하한 92% 도달",
		};

		/** ES dictionary (community translation). */
		const es = {
			"zone.theme": "Tema y colores",
			"zone.wallpaper": "Fondo y fondo de pantalla",
			"zone.packs": "Importar y exportar",
			"settings.nav": "Tema / Apariencia",
			"skin.title": "Pieles del tema",
			"skin.default": "Por defecto",
			"skin.abyss": "Azul profundo",
			"skin.aurora": "Aurora verde",
			"skin.nebula": "Nebulosa púrpura",
			"skin.ember": "Ámbar",
			"skin.midnight": "OLED medianoche",
			"skin.ivory": "iOS Flat",
			"skin.mist": "Brillo limpio",
			"skin.rose": "Material rosa",
			"background.choose": "Elegir imagen",
			"background.opacity": "Transparencia del fondo",
			"background.blur": "Desenfoque del fondo",
			"background.blurSuppressed": "No se aplica con el modo de bajo consumo activado",
			"background.sidebarOpacity": "Transparencia de la barra lateral",
			"glass.separateSidebar": "Ajustar la transparencia de la barra lateral por separado",
			"glass.perSurface": "Ajustar barra lateral, cuadro de entrada y ventanas por separado",
			"glass.noWallpaper": "Elige un fondo abajo para ajustar aquí su visibilidad; el desenfoque también se aplica a todas las superficies de vidrio de la página",
			"glass.title": "Efecto de cristal",
			"glass.performance": "Modo de bajo consumo",
			"glass.performanceAuto": "Automático: sigue la transparencia reducida del sistema",
			"glass.performanceAutoReset": "Volver a automático",
			"glass.help": "Más a la derecha, más transparente; más a la izquierda, más sólido. El desenfoque afecta al fondo y a todas las superficies de cristal.",
			"material.frosted": "Cristal esmerilado",
			"material.liquid": "Cristal líquido",
			"material.hint": "Solo cambia el carácter del cristal, sin tocar los deslizadores.",
			"material.frosted.desc": "Esmerilado clásico: textura lechosa, texto más nítido",
			"material.liquid.desc": "Más transparente y brillante, con mayor refracción",
			"composer.opacity": "Transparencia del cuadro de entrada",
			"composer.hint": "Derecha: más transparente. Izquierda: más sólido.",
			"background.hint": "El fondo se ve a través de los paneles; las superficies internas siguen opacas.",
			"background.history": "Recientes",
			"background.historyApply": "Haz clic para volver a este fondo",
			"storage.hint": "Algunos ajustes no se pudieron guardar en el almacenamiento local (cuota llena o modo privado). Se aplican ahora, pero pueden revertirse al reiniciar.",
			"accent.title": "Color de acento",
			"accent.pickLabel": "Elige tu color de acento",
			"accent.addCustom": "Añadir un color propio",
			"accent.pick": "Elegir…",
			"accent.apply": "Aplicar",
			"accent.hex": "Escribe un valor hex #rrggbb",
			"accent.random": "Aleatorio del set",
			"accent.clear": "Restablecer color del tema",
			"accent.hint": "El acento personalizado es una capa de superposición: la piel no cambia. «Restablecer color del tema» vuelve al acento propio de la piel.",
			"packs.import": "Importar paquete de tema",
			"packs.share": "Copiar enlace para compartir",
			"packs.apply": "Aplicar",
			"packs.surprise": "Tema aleatorio",
			"packs.surpriseArmed": "Haz clic otra vez para confirmar",
			"packs.surpriseCancel": "Cancelar",
			"packs.reset": "Restablecer de fábrica (conserva tus imports)",
			"packs.resetArmed": "¿Confirmar el restablecimiento?",
			"packs.resetCancel": "Cancelar",
			"packs.resetDone": "Ajustes de fábrica restablecidos. Skin: {skin}.",
			"packs.remove": "Quitar",
			"packs.empty": "Aún no hay temas. Importa un tema JSON o elige una piel integrada arriba.",
			"packs.imported": "Se importó «{name}» ✓",
			"packs.importFailed": "Error al importar: {error}",
			"packs.rejected": "Paquete rechazado —\n{errors}",
			"packs.removed": "Se quitó «{name}»",
			"packs.shareCopied": "Copiado ✓",
			"packs.shareFailed": "No se pudo copiar — cópialo manualmente: {url}",
			"packs.shareUnavailable": "Hay una apariencia integrada activa, así que no hay nada que compartir. Elige antes una piel o un tema.",
			"packs.export": "Exportar paquete de tema",
			"bg2.form": "Estilo de fondo",
			"bg2.formSolid": "Color liso",
			"bg2.solidPick": "Elige tu color de fondo",
			"bg2.formFixed": "Imagen fija",
			"bg2.formRotation": "Pase de diapositivas",
			"bg2.local": "Imagen local",
			"bg2.url": "URL de la imagen",
			"bg2.source": "Origen de la imagen",
			"bg2.gradient": "Degradado",
			"bg2.gradientPick": "Elige tu degradado",
			"bg2.apply": "Guardar",
			"bg2.autodim": "Atenuación automática (limita la opacidad del fondo al 45%)",
			"bg2.fill": "Modo de relleno",
			"bg2.fillCover": "Recortar para llenar",
			"bg2.fillContain": "Ajustar",
			"bg2.fillBlur": "Relleno difuminado",
			"bg2.urlInvalid": "Enlace no admitido: solo se permiten URLs de imágenes http/https o data:image",
			"bg2.urlEmpty": "Aún no hay enlace de imagen: pégalo y pulsa «Guardar».",
			"bg2.urlLoadFailed": "No se pudo cargar la imagen. Comprueba el enlace",
			"bg2.refreshUrlOnly": "La actualización programada solo funciona con «URL de imagen».",
			"bg2.refresh": "Actualizar periódicamente",
			"bg2.refreshHours": "Intervalo de actualización (horas)",
			"bg2.rotationSettings": "Ajustes de rotación",
			"bg2.rotationList": "Enlaces de rotación (uno por línea, hasta 20)",
			"bg2.rotationSave": "Guardar lista",
			"bg2.rotationSequential": "En orden",
			"bg2.rotationRandom": "Orden aleatorio",
			"bg2.rotationMinutes": "Intervalo",
			"bg2.unitMinutes": "minutos",
			"bg2.unitHours": "horas",
			"bg2.unitDays": "días",
			"bg2.rotationNow": "Siguiente ahora",
			"bg2.rotationNeedTwo": "La rotación necesita al menos 2 enlaces válidos, así que se dejó desactivada",
			"bg2.rotationUrlOnly": "La presentación solo funciona con «URL de imagen».",
			"bg2.rotationNoValid": "Ningún enlace utilizable: cada línea debe ser un enlace de imagen http/https",
			"bg2.rotationDropped": "Se ignoraron {n} línea(s) que no son enlaces de imagen http/https válidos",
			"bg2.rotationSourceLinks": "Enlaces de imagen",
			"bg2.rotationSourceFolder": "Carpeta local",
			"bg2.rotationFolderHint": "Elige una carpeta en el diálogo y sus fotos entran en la rotación.",
			"bg2.folderAdd": "Añadir carpeta",
			"bg2.pathList": "Lista de rutas",
			"bg2.pathFolder": "Carpeta",
			"bg2.pathRemove": "Quitar",
			"bg2.pathEmpty": "Aún no hay ninguna carpeta",
			"bg2.tableType": "Tipo",
			"bg2.tablePath": "Ruta",
			"bg2.dirUnsupported": "Aquí no se pueden elegir carpetas",
			"bg2.rotationFolderManual": "Aquí no hay diálogo de carpetas: escribe la ruta y pulsa «Confirmar»; el host la comprueba.",
			"bg2.rotationFolderPlaceholder": "p. ej. /home/me/Pictures o ~/Pictures",
			"bg2.rotationFolderConfirm": "Confirmar",
			"bg2.rotationFolderCount": "Se encontraron {n} imagen(es)",
			"bg2.rotationFolderInvalid": "Esta ruta no se puede usar: es demasiado larga o contiene caracteres de control",
			"bg2.rotationFolderUnset": "Todavía no hay ninguna carpeta configurada",
			"bg2.rotationFolderNotAbsolute": "Usa una ruta absoluta (o que empiece por ~/)",
			"bg2.rotationFolderMissing": "No se encontró esta carpeta",
			"bg2.rotationFolderNotDirectory": "Esta ruta no es una carpeta",
			"bg2.rotationFolderUnreadable": "Sin permiso para leer esta carpeta",
			"bg2.rotationFolderHostDown": "No se puede contactar con la parte de host del plugin, así que no se leen carpetas locales (solo app de escritorio y web con la parte de host)",
			"bg2.remove": "Quitar fondo",
			"bg2.frame": "Posición y zoom",
			"bg2.frameX": "Desplazamiento horizontal",
			"bg2.frameY": "Desplazamiento vertical",
			"bg2.frameZoom": "Zoom",
			"bg2.frameReset": "Restablecer",
			"modal.title": "Transparencia de las ventanas emergentes",
			"modal.hint": "Opacidad del relleno de ventanas emergentes: derecha = más transparente, izquierda = más sólido. Con fondo, algunas superficies se detienen en el suelo de legibilidad del 92 %.",
			"modal.floorMark": "en el suelo del 92 %",
		};

		/** FR dictionary (community translation). */
		const fr = {
			"zone.theme": "Thème et couleurs",
			"zone.wallpaper": "Arrière-plan et fond d'écran",
			"zone.packs": "Importer et exporter",
			"settings.nav": "Thème / Apparence",
			"skin.title": "Habillages du thème",
			"skin.default": "Par défaut",
			"skin.abyss": "Bleu profond",
			"skin.aurora": "Aurora vert",
			"skin.nebula": "Nébuleuse violette",
			"skin.ember": "Ambre",
			"skin.midnight": "OLED minuit",
			"skin.ivory": "iOS Flat",
			"skin.mist": "Clair net",
			"skin.rose": "Material rose",
			"background.choose": "Choisir une image",
			"background.opacity": "Transparence du fond",
			"background.blur": "Flou du fond",
			"background.blurSuppressed": "Non appliqué lorsque le mode économe est actif",
			"background.sidebarOpacity": "Transparence de la barre latérale",
			"glass.separateSidebar": "Régler la transparence de la barre latérale séparément",
			"glass.perSurface": "Régler séparément la barre latérale, le champ de saisie et les fenêtres",
			"glass.noWallpaper": "Choisissez un fond d’écran ci-dessous pour régler ici sa visibilité ; le flou s’applique aussi à toutes les surfaces vitrées de la page",
			"glass.title": "Effet de verre",
			"glass.performance": "Mode économie d'énergie",
			"glass.performanceAuto": "Automatique : suit la réduction de transparence du système",
			"glass.performanceAutoReset": "Revenir à automatique",
			"glass.help": "Plus à droite, plus transparent ; plus à gauche, plus opaque. Le flou touche le fond et toutes les surfaces de verre.",
			"material.frosted": "Verre dépoli",
			"material.liquid": "Verre liquide",
			"material.hint": "Change seulement le caractère du verre, sans toucher aux réglages.",
			"material.frosted.desc": "Dépoli classique : texture laiteuse, texte plus net",
			"material.liquid.desc": "Plus transparent et brillant, réfraction plus forte",
			"composer.opacity": "Transparence de la zone de saisie",
			"composer.hint": "À droite plus transparent, à gauche plus opaque.",
			"background.hint": "Le fond transparaît sous les panneaux ; les surfaces intérieures restent opaques.",
			"background.history": "Récents",
			"background.historyApply": "Clique pour revenir à ce fond d'écran",
			"storage.hint": "Certains réglages n’ont pas pu être enregistrés dans le stockage local (quota atteint ou mode privé) : ils s’appliquent maintenant mais peuvent revenir au redémarrage.",
			"accent.title": "Couleur d'accent",
			"accent.pickLabel": "Choisissez votre couleur d'accent",
			"accent.addCustom": "Ajouter une couleur personnalisée",
			"accent.pick": "Choisir…",
			"accent.apply": "Appliquer",
			"accent.hex": "Saisir une valeur hex #rrggbb",
			"accent.random": "Aléatoire dans la palette",
			"accent.clear": "Rétablir la couleur du thème",
			"accent.hint": "L'accent personnalisé est une surcouche : l'apparence reste intacte. « Rétablir la couleur du thème » revient à l'accent d'origine.",
			"packs.import": "Importer un pack de thème",
			"packs.share": "Copier le lien de partage",
			"packs.apply": "Appliquer",
			"packs.surprise": "Thème aléatoire",
			"packs.surpriseArmed": "Cliquez encore pour confirmer",
			"packs.surpriseCancel": "Annuler",
			"packs.reset": "Rétablir les réglages d’usine (garde vos imports)",
			"packs.resetArmed": "Confirmer le rétablissement ?",
			"packs.resetCancel": "Annuler",
			"packs.resetDone": "Réglages d’usine rétablis. Thème : {skin}.",
			"packs.remove": "Retirer",
			"packs.empty": "Aucun thème pour l'instant. Importez un thème JSON ou choisissez une apparence intégrée ci-dessus.",
			"packs.imported": "Pack « {name} » importé ✓",
			"packs.importFailed": "Échec de l'import : {error}",
			"packs.rejected": "Pack rejeté —\n{errors}",
			"packs.removed": "« {name} » retiré",
			"packs.shareCopied": "Copié ✓",
			"packs.shareFailed": "Échec de la copie — copiez-le manuellement : {url}",
			"packs.shareUnavailable": "Une apparence intégrée est active : rien à partager. Choisissez d'abord une apparence ou un thème.",
			"packs.export": "Exporter le pack de thème",
			"bg2.form": "Style de fond",
			"bg2.formSolid": "Couleur unie",
			"bg2.solidPick": "Choisissez votre couleur de fond",
			"bg2.formFixed": "Image fixe",
			"bg2.formRotation": "Diaporama",
			"bg2.local": "Image locale",
			"bg2.url": "URL de l'image",
			"bg2.source": "Source de l'image",
			"bg2.gradient": "Dégradé",
			"bg2.gradientPick": "Choisissez votre dégradé",
			"bg2.apply": "Enregistrer",
			"bg2.autodim": "Atténuation auto (plafonne l'opacité du fond à 45 %)",
			"bg2.fill": "Mode de remplissage",
			"bg2.fillCover": "Rogner pour remplir",
			"bg2.fillContain": "Contenir",
			"bg2.fillBlur": "Remplissage flouté",
			"bg2.urlInvalid": "Lien non pris en charge : seuls les URLs http/https ou data:image sont autorisés",
			"bg2.urlEmpty": "Pas encore de lien d'image : collez-le puis « Enregistrer ».",
			"bg2.urlLoadFailed": "Échec du chargement de l'image. Vérifiez le lien",
			"bg2.refreshUrlOnly": "L'actualisation programmée ne fonctionne qu'avec « Image URL ».",
			"bg2.refresh": "Actualisation périodique",
			"bg2.refreshHours": "Intervalle de mise à jour (heures)",
			"bg2.rotationSettings": "Réglages de rotation",
			"bg2.rotationList": "Liens de rotation (un par ligne, 20 au maximum)",
			"bg2.rotationSave": "Enregistrer la liste",
			"bg2.rotationSequential": "Dans l'ordre",
			"bg2.rotationRandom": "Ordre aléatoire",
			"bg2.rotationMinutes": "Intervalle",
			"bg2.unitMinutes": "minutes",
			"bg2.unitHours": "heures",
			"bg2.unitDays": "jours",
			"bg2.rotationNow": "Suivante maintenant",
			"bg2.rotationNeedTwo": "La rotation exige au moins 2 liens valides ; elle est restée désactivée",
			"bg2.rotationUrlOnly": "Le diaporama ne fonctionne qu'avec « Image URL ».",
			"bg2.rotationNoValid": "Aucun lien utilisable : chaque ligne doit être un lien d'image http/https",
			"bg2.rotationDropped": "{n} ligne(s) ignorée(s) : ce ne sont pas des liens d'image http/https valides",
			"bg2.rotationSourceLinks": "Liens d'image",
			"bg2.rotationSourceFolder": "Dossier local",
			"bg2.rotationFolderHint": "Choisissez un dossier dans la boîte de dialogue : ses photos rejoignent la rotation.",
			"bg2.folderAdd": "Ajouter un dossier",
			"bg2.pathList": "Liste des chemins",
			"bg2.pathFolder": "Dossier",
			"bg2.pathRemove": "Retirer",
			"bg2.pathEmpty": "Aucun dossier ajouté",
			"bg2.tableType": "Type",
			"bg2.tablePath": "Chemin",
			"bg2.dirUnsupported": "Le choix de dossier n'est pas disponible ici",
			"bg2.rotationFolderManual": "Pas de boîte de dialogue de dossier ici : saisissez le chemin puis « Confirmer » ; l'hôte le vérifie.",
			"bg2.rotationFolderPlaceholder": "ex. /home/me/Pictures ou ~/Pictures",
			"bg2.rotationFolderConfirm": "Confirmer",
			"bg2.rotationFolderCount": "{n} image(s) trouvée(s)",
			"bg2.rotationFolderInvalid": "Ce chemin est inutilisable : trop long ou contenant des caractères de contrôle",
			"bg2.rotationFolderUnset": "Aucun dossier n'est encore défini",
			"bg2.rotationFolderNotAbsolute": "Utilisez un chemin absolu (ou commençant par ~/)",
			"bg2.rotationFolderMissing": "Ce dossier est introuvable",
			"bg2.rotationFolderNotDirectory": "Ce chemin n'est pas un dossier",
			"bg2.rotationFolderUnreadable": "Pas l'autorisation de lire ce dossier",
			"bg2.rotationFolderHostDown": "La partie hôte du plugin est injoignable, les dossiers locaux ne peuvent donc pas être lus (application de bureau et web avec la partie hôte uniquement)",
			"bg2.remove": "Effacer le fond d'écran",
			"bg2.frame": "Position et zoom",
			"bg2.frameX": "Décalage horizontal",
			"bg2.frameY": "Décalage vertical",
			"bg2.frameZoom": "Zoom",
			"bg2.frameReset": "Réinitialiser",
			"modal.title": "Transparence des fenêtres contextuelles",
			"modal.hint": "Opacité du remplissage des fenêtres flottantes : droite = plus transparent, gauche = plus opaque. Avec un fond, certaines surfaces s’arrêtent au seuil de lisibilité de 92 %.",
			"modal.floorMark": "au seuil de 92 %",
		};

		/** DE dictionary (community translation). */
		const de = {
			"zone.theme": "Theme und Farben",
			"zone.wallpaper": "Hintergrund und Wallpaper",
			"zone.packs": "Importieren und exportieren",
			"settings.nav": "Theme / Aussehen",
			"skin.title": "Theme-Skins",
			"skin.default": "Standard",
			"skin.abyss": "Tiefes Blau",
			"skin.aurora": "Aurora Grün",
			"skin.nebula": "Nebel Lila",
			"skin.ember": "Bernstein",
			"skin.midnight": "OLED Mitternacht",
			"skin.ivory": "iOS Flat",
			"skin.mist": "Klar hell",
			"skin.rose": "Material Pink",
			"background.choose": "Bild auswählen",
			"background.opacity": "Wallpaper-Transparenz",
			"background.blur": "Unschärfe des Hintergrunds",
			"background.blurSuppressed": "Bei aktiviertem Stromsparmodus nicht wirksam",
			"background.sidebarOpacity": "Transparenz der Seitenleiste",
			"glass.separateSidebar": "Seitenleisten-Transparenz separat einstellen",
			"glass.perSurface": "Seitenleiste, Eingabefeld und Pop-ups separat einstellen",
			"glass.noWallpaper": "Wähle unten ein Hintergrundbild, um hier seine Sichtbarkeit einzustellen; die Unschärfe wirkt auch auf alle Glasflächen der Seite",
			"glass.title": "Glas-Effekt",
			"glass.performance": "Energiesparmodus",
			"glass.performanceAuto": "Automatisch: folgt der reduzierten Transparenz des Systems",
			"glass.performanceAutoReset": "Zurück auf automatisch",
			"glass.help": "Weiter rechts = transparenter, weiter links = deckender. Unschärfe wirkt auf Hintergrund und alle Glasflächen.",
			"material.frosted": "Milchglas",
			"material.liquid": "Flüssiges Glas",
			"material.hint": "Ändert nur den Glas-Charakter, keine Reglerwerte.",
			"material.frosted.desc": "Klassisches Milchglas: milchige Textur, schärferer Text",
			"material.liquid.desc": "Klarer und glänzender, mit stärkerer Brechung",
			"composer.opacity": "Eingabefeld-Transparenz",
			"composer.hint": "Rechts = durchsichtiger, links = solider.",
			"background.hint": "Der Hintergrund scheint durch die Flächen; innere Flächen bleiben deckend.",
			"background.history": "Zuletzt verwendet",
			"background.historyApply": "Klicken, um zurückzuwechseln",
			"storage.hint": "Einige Einstellungen konnten nicht im lokalen Speicher gespeichert werden (Kontingent erschöpft oder privater Modus) — sie gelten jetzt, können nach einem Neustart aber zurückgesetzt werden.",
			"accent.title": "Akzentfarbe",
			"accent.pickLabel": "Akzentfarbe wählen",
			"accent.addCustom": "Eigene Farbe hinzufügen",
			"accent.pick": "Farbe wählen…",
			"accent.apply": "Anwenden",
			"accent.hex": "Hex-Wert #rrggbb eingeben",
			"accent.random": "Zufällig aus der Palette",
			"accent.clear": "Auf Theme zurücksetzen",
			"accent.hint": "Die eigene Akzentfarbe ist eine Überlagerung, der Skin bleibt unberührt. »Auf Theme zurücksetzen« kehrt zur Akzentfarbe des Skins zurück.",
			"packs.import": "Theme-Paket importieren",
			"packs.share": "Freigabelink kopieren",
			"packs.apply": "Anwenden",
			"packs.surprise": "Zufälliges Theme",
			"packs.surpriseArmed": "Zum Bestätigen erneut klicken",
			"packs.surpriseCancel": "Abbrechen",
			"packs.reset": "Werkseinstellungen (importierte bleibt erhalten)",
			"packs.resetArmed": "Zurücksetzen bestätigen?",
			"packs.resetCancel": "Abbrechen",
			"packs.resetDone": "Werkseinstellungen wiederhergestellt. Skin: {skin}.",
			"packs.remove": "Entfernen",
			"packs.empty": "Noch keine Themes. Ein JSON-Theme importieren oder oben einen eingebauten Skin wählen.",
			"packs.imported": "»{name}« importiert ✓",
			"packs.importFailed": "Import fehlgeschlagen: {error}",
			"packs.rejected": "Theme-Paket abgelehnt —\n{errors}",
			"packs.removed": "»{name}« entfernt",
			"packs.shareCopied": "Kopiert ✓",
			"packs.shareFailed": "Kopieren fehlgeschlagen — bitte manuell kopieren: {url}",
			"packs.shareUnavailable": "Eine eingebaute Optik ist aktiv, es gibt also nichts zu teilen. Wähle zuerst einen Skin oder ein Theme.",
			"packs.export": "Theme-Paket exportieren",
			"bg2.form": "Hintergrundart",
			"bg2.formSolid": "Einfarbig",
			"bg2.solidPick": "Hintergrundfarbe wählen",
			"bg2.formFixed": "Festes Bild",
			"bg2.formRotation": "Diashow",
			"bg2.local": "Lokales Bild",
			"bg2.url": "Bild-URL",
			"bg2.source": "Bildquelle",
			"bg2.gradient": "Verlauf",
			"bg2.gradientPick": "Verlauf wählen",
			"bg2.apply": "Speichern",
			"bg2.autodim": "Automatisch dimmen (Hintergrunddeckkraft auf 45 % begrenzt)",
			"bg2.fill": "Füllmodus",
			"bg2.fillCover": "Zuschneiden und füllen",
			"bg2.fillContain": "Einpassen",
			"bg2.fillBlur": "Unscharfer Rand",
			"bg2.urlInvalid": "Nicht unterstützter Link – nur http/https- oder data:image-Bild-URLs sind erlaubt",
			"bg2.urlEmpty": "Noch kein Bildlink – einfügen und »Speichern« drücken.",
			"bg2.urlLoadFailed": "Bild konnte nicht geladen werden. Bitte prüfe den Link",
			"bg2.refreshUrlOnly": "Automatisches Aktualisieren gilt nur für »Bild-URL«.",
			"bg2.refresh": "Regelmäßig aktualisieren",
			"bg2.refreshHours": "Aktualisierungsintervall (Stunden)",
			"bg2.rotationSettings": "Rotations-Einstellungen",
			"bg2.rotationList": "Rotations-Links (einer pro Zeile, höchstens 20)",
			"bg2.rotationSave": "Liste speichern",
			"bg2.rotationSequential": "Der Reihe nach",
			"bg2.rotationRandom": "Zufällige Reihenfolge",
			"bg2.rotationMinutes": "Intervall",
			"bg2.unitMinutes": "Minuten",
			"bg2.unitHours": "Stunden",
			"bg2.unitDays": "Tage",
			"bg2.rotationNow": "Jetzt weiter",
			"bg2.rotationNeedTwo": "Die Rotation braucht mindestens 2 gültige Links und blieb deshalb aus",
			"bg2.rotationUrlOnly": "Die Slideshow läuft nur mit »Bild-URL«.",
			"bg2.rotationNoValid": "Kein brauchbarer Link: Jede Zeile muss ein http/https-Bildlink sein",
			"bg2.rotationDropped": "{n} Zeile(n) ignoriert, die keine gültigen http/https-Bildlinks sind",
			"bg2.rotationSourceLinks": "Bildlinks",
			"bg2.rotationSourceFolder": "Lokaler Ordner",
			"bg2.rotationFolderHint": "Einen Ordner im Dialog wählen – seine Fotos kommen in die Rotation.",
			"bg2.folderAdd": "Ordner hinzufügen",
			"bg2.pathList": "Pfadliste",
			"bg2.pathFolder": "Ordner",
			"bg2.pathRemove": "Entfernen",
			"bg2.pathEmpty": "Noch kein Ordner",
			"bg2.tableType": "Typ",
			"bg2.tablePath": "Pfad",
			"bg2.dirUnsupported": "Ordnerauswahl ist hier nicht verfügbar",
			"bg2.rotationFolderManual": "Hier gibt es keinen Ordnerdialog: Pfad eingeben und »Bestätigen« drücken – der Host prüft ihn.",
			"bg2.rotationFolderPlaceholder": "z. B. /home/me/Pictures oder ~/Pictures",
			"bg2.rotationFolderConfirm": "Bestätigen",
			"bg2.rotationFolderCount": "{n} Bild(er) gefunden",
			"bg2.rotationFolderInvalid": "Dieser Pfad ist nicht nutzbar: zu lang oder mit Steuerzeichen",
			"bg2.rotationFolderUnset": "Es ist noch kein Ordner festgelegt",
			"bg2.rotationFolderNotAbsolute": "Bitte einen absoluten Pfad (oder mit ~/ beginnend) angeben",
			"bg2.rotationFolderMissing": "Dieser Ordner wurde nicht gefunden",
			"bg2.rotationFolderNotDirectory": "Dieser Pfad ist kein Ordner",
			"bg2.rotationFolderUnreadable": "Keine Berechtigung, diesen Ordner zu lesen",
			"bg2.rotationFolderHostDown": "Der Host-Teil des Plugins ist nicht erreichbar, lokale Ordner können daher nicht gelesen werden (nur Desktop-App und Web mit Host-Teil)",
			"bg2.remove": "Wallpaper entfernen",
			"bg2.frame": "Position und Zoom",
			"bg2.frameX": "Horizontaler Versatz",
			"bg2.frameY": "Vertikaler Versatz",
			"bg2.frameZoom": "Zoom",
			"bg2.frameReset": "Zurücksetzen",
			"modal.title": "Transparenz von Popups",
			"modal.hint": "Füll-Deckkraft von Popups: rechts = durchsichtiger, links = deckender. Mit Hintergrundbild stoppen einige Flächen an der Lesbarkeitsgrenze von 92 %.",
			"modal.floorMark": "bei der Untergrenze 92 %",
		};

		/** RU dictionary (community translation). */
		const ru = {
			"zone.theme": "Тема и цвета",
			"zone.wallpaper": "Фон и обои",
			"zone.packs": "Импорт и экспорт",
			"settings.nav": "Тема / Оформление",
			"skin.title": "Темы оформления",
			"skin.default": "По умолчанию",
			"skin.abyss": "Глубокий синий",
			"skin.aurora": "Аврора зелёный",
			"skin.nebula": "Туманность фиолетовый",
			"skin.ember": "Янтарь",
			"skin.midnight": "OLED полночь",
			"skin.ivory": "iOS Flat",
			"skin.mist": "Чистая яркость",
			"skin.rose": "Material розовый",
			"background.choose": "Выбрать изображение",
			"background.opacity": "Прозрачность обоев",
			"background.blur": "Размытие обоев",
			"background.blurSuppressed": "Не применяется в режиме энергосбережения",
			"background.sidebarOpacity": "Прозрачность боковой панели",
			"glass.separateSidebar": "Настроить прозрачность боковой панели отдельно",
			"glass.perSurface": "Отдельно настроить боковую панель, поле ввода и всплывающие окна",
			"glass.noWallpaper": "Выберите обои ниже, чтобы настроить здесь их видимость; размытие также действует на все стеклянные поверхности страницы",
			"glass.title": "Эффект стекла",
			"glass.performance": "Энергосберегающий режим",
			"glass.performanceAuto": "Автоматически: следует настройке уменьшения прозрачности",
			"glass.performanceAutoReset": "Вернуть автоматический режим",
			"glass.help": "Вправо — прозрачнее, влево — плотнее. Размытие действует на обои и все стеклянные поверхности.",
			"material.frosted": "Матовое стекло",
			"material.liquid": "Жидкое стекло",
			"material.hint": "Меняет только характер стекла, не трогая значения ползунков.",
			"material.frosted.desc": "Классическое матовое: молочная текстура, чётче текст",
			"material.liquid.desc": "Прозрачнее и глянцевее, сильнее преломление",
			"composer.opacity": "Прозрачность поля ввода",
			"composer.hint": "Вправо — прозрачнее, влево — плотнее.",
			"background.hint": "Обои видны сквозь панели; внутренние поверхности остаются непрозрачными.",
			"background.history": "Недавние",
			"background.historyApply": "Нажмите, чтобы вернуть эти обои",
			"storage.hint": "Некоторые параметры не удалось сохранить в локальном хранилище (квота исчерпана или приватный режим) — они действуют сейчас, но после перезапуска могут вернуться.",
			"accent.title": "Акцентный цвет",
			"accent.pickLabel": "Выберите акцентный цвет",
			"accent.addCustom": "Добавить свой цвет",
			"accent.pick": "Выбрать цвет…",
			"accent.apply": "Применить",
			"accent.hex": "Введите hex-значение #rrggbb",
			"accent.random": "Случайный из набора",
			"accent.clear": "Вернуть цвет темы",
			"accent.hint": "Свой акцентный цвет — это наложение, сам скин не меняется. «Вернуть цвет темы» вернёт акцент скина.",
			"packs.import": "Импорт пакета темы",
			"packs.share": "Скопировать ссылку",
			"packs.apply": "Применить",
			"packs.surprise": "Случайная тема",
			"packs.surpriseArmed": "Нажмите ещё раз для подтверждения",
			"packs.surpriseCancel": "Отмена",
			"packs.reset": "Сброс к заводским (импортированное сохранено)",
			"packs.resetArmed": "Подтвердить сброс?",
			"packs.resetCancel": "Отмена",
			"packs.resetDone": "Заводские настройки восстановлены. Тема: {skin}.",
			"packs.remove": "Удалить",
			"packs.empty": "Пока нет тем. Импортируйте тему JSON или выберите встроенный скин выше.",
			"packs.imported": "Импортировано: «{name}» ✓",
			"packs.importFailed": "Не удалось импортировать: {error}",
			"packs.rejected": "Пакет тем отклонён —\n{errors}",
			"packs.removed": "Удалено: «{name}»",
			"packs.shareCopied": "Скопировано ✓",
			"packs.shareFailed": "Не удалось скопировать — скопируйте вручную: {url}",
			"packs.shareUnavailable": "Сейчас включён встроенный вид, делиться нечем. Сначала выберите скин или тему.",
			"packs.export": "Экспорт пакета темы",
			"bg2.form": "Тип фона",
			"bg2.formSolid": "Сплошной цвет",
			"bg2.solidPick": "Выберите цвет фона",
			"bg2.formFixed": "Фиксированное изображение",
			"bg2.formRotation": "Слайд-шоу",
			"bg2.local": "Локальное изображение",
			"bg2.url": "Ссылка на изображение",
			"bg2.source": "Источник изображения",
			"bg2.gradient": "Градиент",
			"bg2.gradientPick": "Выберите градиент",
			"bg2.apply": "Сохранить",
			"bg2.autodim": "Автоприглушение (непрозрачность обоев не выше 45%)",
			"bg2.fill": "Режим заполнения",
			"bg2.fillCover": "Обрезать и заполнить",
			"bg2.fillContain": "Вписать",
			"bg2.fillBlur": "Размытая подложка",
			"bg2.urlInvalid": "Неподдерживаемая ссылка — разрешены только URL http/https или data:image",
			"bg2.urlEmpty": "Ссылки на изображение пока нет: вставьте её и нажмите «Сохранить».",
			"bg2.urlLoadFailed": "Не удалось загрузить изображение. Проверьте ссылку",
			"bg2.refreshUrlOnly": "Автообновление работает только для «URL изображения».",
			"bg2.refresh": "Периодическое обновление",
			"bg2.refreshHours": "Интервал обновления (часы)",
			"bg2.rotationSettings": "Настройки ротации",
			"bg2.rotationList": "Ссылки для смены (по одной в строке, не больше 20)",
			"bg2.rotationSave": "Сохранить список",
			"bg2.rotationSequential": "По порядку",
			"bg2.rotationRandom": "Случайный порядок",
			"bg2.rotationMinutes": "Интервал",
			"bg2.unitMinutes": "минуты",
			"bg2.unitHours": "часы",
			"bg2.unitDays": "дни",
			"bg2.rotationNow": "Следующая сейчас",
			"bg2.rotationNeedTwo": "Для смены нужно минимум 2 рабочие ссылки, поэтому она осталась выключенной",
			"bg2.rotationUrlOnly": "Слайд-шоу работает только с «URL изображения».",
			"bg2.rotationNoValid": "Нет подходящих ссылок: каждая строка должна быть ссылкой на изображение http/https",
			"bg2.rotationDropped": "Пропущено строк: {n} — это не рабочие ссылки на изображения http/https",
			"bg2.rotationSourceLinks": "Ссылки на изображения",
			"bg2.rotationSourceFolder": "Локальная папка",
			"bg2.rotationFolderHint": "Выберите папку в диалоге — её фото попадут в смену.",
			"bg2.folderAdd": "Добавить папку",
			"bg2.pathList": "Список путей",
			"bg2.pathFolder": "Папка",
			"bg2.pathRemove": "Удалить",
			"bg2.pathEmpty": "Папка ещё не добавлена",
			"bg2.tableType": "Тип",
			"bg2.tablePath": "Путь",
			"bg2.dirUnsupported": "Выбор папок здесь недоступен",
			"bg2.rotationFolderManual": "Здесь нет диалога выбора папки: введите путь и нажмите «Подтвердить» — хост его проверит.",
			"bg2.rotationFolderPlaceholder": "напр. /home/me/Pictures или ~/Pictures",
			"bg2.rotationFolderConfirm": "Подтвердить",
			"bg2.rotationFolderCount": "Найдено изображений: {n}",
			"bg2.rotationFolderInvalid": "Этот путь не подходит: слишком длинный или содержит управляющие символы",
			"bg2.rotationFolderUnset": "Папка ещё не задана",
			"bg2.rotationFolderNotAbsolute": "Укажите абсолютный путь (или начинающийся с ~/)",
			"bg2.rotationFolderMissing": "Эта папка не найдена",
			"bg2.rotationFolderNotDirectory": "Этот путь — не папка",
			"bg2.rotationFolderUnreadable": "Нет прав на чтение этой папки",
			"bg2.rotationFolderHostDown": "Нет связи с серверной частью плагина, поэтому локальные папки недоступны (только в приложении для ПК и в веб-версии с серверной частью)",
			"bg2.remove": "Очистить обои",
			"bg2.frame": "Положение и масштаб",
			"bg2.frameX": "Смещение по горизонтали",
			"bg2.frameY": "Смещение по вертикали",
			"bg2.frameZoom": "Масштаб",
			"bg2.frameReset": "Сбросить",
			"modal.title": "Прозрачность всплывающих окон",
			"modal.hint": "Непрозрачность заливки всплывающих слоёв: вправо — прозрачнее, влево — плотнее. С обоями часть поверхностей упирается в порог читаемости 92 %.",
			"modal.floorMark": "порог читаемости 92 %",
		};

		//#endregion

		//#region dsh-dream-skin: persistence (host-backed, origin-independent)
		/**
		 * Persistence seam. Values live in three places:
		 *
		 *  1. an in-memory Map (`stateCache`) — the synchronous read/write
		 *     surface every feature uses;
		 *  2. localStorage — a same-origin fallback so a page reload on the
		 *     same origin still works, and so the first paint before the host
		 *     round-trip has correct values;
		 *  3. the host state file (`$DSH_HOME/dream-skin.json`, via the fenced
		 *     `/auriga/appearance/api` route) — the durable, origin-independent
		 *     source of truth that survives the desktop app's per-launch
		 *     random port (localStorage alone is lost because the origin —
		 *     scheme+host+port — changes every restart).
		 *
		 * Writes update the cache + localStorage immediately (sync), then are
		 * debounced and pushed to the host as a full-state replacement. On
		 * boot the host state is fetched once; keys not touched this session
		 * are adopted from it, and `onHostReady` re-applies the visual state.
		 */
		/**
		 * API endpoint, derived from `document.baseURI` so a deployment behind
		 * a gateway that serves the app under a sub-path (e.g. fnOS reverse
		 * proxy at `/dsh/`) resolves the route relative to that base —
		 * `<base href="./">` already makes asset URLs sub-path-safe, and this
		 * extends the same guarantee to the persistence API. On a root
		 * deployment (no `<base>`, no trailing path) this is exactly
		 * `/auriga/appearance/api`, unchanged.
		 */
		const HOST_API = new URL("auriga/appearance/api", document.baseURI || "http://localhost/").pathname;
		const appearanceHostRequest = globalThis.fetch.bind(globalThis);
		/** In-memory key -> string|null cache (null = cleared/absent). */
		const stateCache = new Map();
		/** Keys written (or cleared) this session — the host must not overwrite them. */
		const writtenKeys = new Set();
		/**
		 * Keys written by the factory-defaults seeding THIS SESSION. Those
		 * writes are PROVISIONAL: the durable host value must always win over
		 * them (blue-team B1). Cross-session provenance is tracked by the
		 * persistent FACTORY_SNAPSHOT_KEY (survives reloads — session seals
		 * do not), consumed by isFactorySeededValue().
		 */
		const factorySealed = new Set();
		/**
		 * In-memory mirror of the persistent provenance snapshot (key -> seeded
		 * value). Populated by loadFactorySnapshot() at boot, updated by the
		 * factory seeding, consumed by isFactorySeededValue()/hasUserState().
		 */
		const factorySnapshot = new Map();
		/**
		 * Host-push gate (blue-team B1 race): the boot-time factory seeding
		 * must never leak into a push, and the host GET may not have resolved
		 * when the first debounced push would fire — pushing before adoption
		 * would write the provisional factory state over the user's durable
		 * file. Factory writes are simply NEVER pushed (isFactorySeededValue
		 * filters them out of every patch); the gate additionally holds any
		 * user write that lands before the probe settles, then flushes it.
		 */
		let hostProbeSettled = false;
		let pendingHostSync = false;
		/**
		 * Resolves once the boot probe has settled through ANY of its exits
		 * (adopted / {ok:false} / timeout). flushStateToHost awaits it: a listing
		 * must never be asked while the parked push is still unpaid (11.4.2 §5).
		 * The 4s probe cap guarantees this promise is never left pending.
		 */
		let releaseHostProbeGate = () => {};
		const hostProbeDone = new Promise((resolve) => { releaseHostProbeGate = resolve; });
		/** Idempotent: three separate exits settle the probe; only the first opens the gate. */
		function settleHostProbe() {
			if (hostProbeSettled) return;
			hostProbeSettled = true;
			releaseHostProbeGate();
		}
		/** Debounce timer for host pushes. */
		let hostSyncTimer = null;
		/** Callback invoked after the host state is applied (set by apply). */
		let onHostReady = null;
		/** A reset pressed while the boot probe is in flight parks its rotation segment here:
		 *  one chance to pay it up at each settled exit — see flushParkedRotationReset. */
		let parkedRotationReset = false;

		/** Schedule a debounced push of the USER state to the host. */
		function scheduleHostSync() {
			if (!hostProbeSettled) {
				// Boot probe in flight: stash the request, the settled handler
				// pushes once with the merged state.
				pendingHostSync = true;
				return;
			}
			if (hostSyncTimer !== null) return;
			hostSyncTimer = setTimeout(() => {
				hostSyncTimer = null;
				pushStateToHost();
			}, 200);
		}

		/** Push the USER state (factory provenance stripped) to the host file. */
		async function pushStateToHost() {
			const patch = {};
			for (const [key, value] of stateCache) {
				// Only keys actually WRITTEN this session may go out. A read caches
				// absent keys as null (readStorage); pushing those nulls would ERASE
				// the user's durable accent/packs/favorites/history on the host the
				// moment any late write flushes after a slow/failed probe
				// (post-release review 🟠-2). A deliberate user clear goes through
				// writeStorage(key, null) and IS in writtenKeys — still pushed.
				if (!writtenKeys.has(key)) continue;
				// Factory seeds and the provenance bookkeeping are never the
				// user's config — pushing them would bake the shipped look into
				// dream-skin.json (blue-team B1/A1) or leak internals.
				if (isFactorySeededValue(key, value)) continue;
				if (key === FACTORY_APPLIED_KEY || key === FACTORY_SNAPSHOT_KEY) continue;
				patch[key] = value;
			}
			// Nothing user-owned to persist (pure factory boot): skip the
			// round-trip entirely instead of pushing an empty/seed-only patch.
			if (Object.keys(patch).length === 0) return;
			try {
				await appearanceHostRequest(HOST_API, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ method: "set", patch })
				});
			} catch {
				// host unavailable — the cache + localStorage still hold the values
			}
		}

		/** Fetch the host state at boot and adopt keys not written this session. */
		async function loadFromHost(owner) {
			// Blue-team T2/A4 + post-release review 🟠-1: the probe must not hang
			// forever — a stalled host (accepts the connection, never answers, or
			// delivers headers but stalls the body) would keep the push gate shut
			// for the whole session and silently defer every user write to the
			// next boot. The 4s cap covers BOTH fetch and res.json(); the losing
			// timer is always cleared below.
			const probe = (async () => {
				const res = await appearanceHostRequest(HOST_API, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ method: "get" })
				});
				return res.json();
			})();
			// If the timeout wins the race, a LATER probe failure (e.g. slow
			// connect error after 4s) must not surface as an unhandled rejection.
			probe.catch(() => {});
			let timeoutId = null;
			let parsed;
			try {
				parsed = await Promise.race([
					probe,
					new Promise((_, reject) => {
						timeoutId = setTimeout(() => reject(new Error("host probe timeout")), 4000);
					})
				]);
			} catch {
				// host unreachable / timed out — keep using localStorage
				clearTimeout(timeoutId);
				if (!holdsPageOwner(owner)) return;
				// A timed-out probe's rejection is already consumed by the race;
				// nothing else can observe it. Release the gate and bail.
				settleHostProbe();
				// Issue #51: the probe is the wallpaper-seed gate's only trigger on
				// this path too — an unreachable host on a TRUE first install must
				// still get the shipped wallpaper (just later), and a dynamic-port
				// restart whose host is briefly unavailable must not be left
				// wallpaper-less forever. report=false = "no host decision seen".
				if (typeof seedDeferredFactoryWallpaper === "function") {
					try { seedDeferredFactoryWallpaper(false); } catch {}
				}
				// A reset parked while this probe was in flight is paid here, once. Nothing was
				// adopted, so the key stays absent and the gate skips — the safe outcome: the
				// user's list is still in the host's file, unpushed-over.
				if (flushParkedRotationReset() && typeof refreshNotify === "function") refreshNotify();
				if (pendingHostSync) {
					pendingHostSync = false;
					scheduleHostSync();
				}
				return;
			}
			clearTimeout(timeoutId);
			if (!holdsPageOwner(owner)) return;
			timeoutId = null;
			try {
				if (parsed === null || typeof parsed !== "object" || parsed.ok !== true || typeof parsed.value !== "object" || parsed.value === null) {
					// B-6 (external review): this is a "no usable host answer"
					// exit, exactly like the timeout catch — the deferred
					// factory seed must fire here too, or a true first install
					// whose host answers `{ok:false}` spends the whole session
					// without the shipped wallpaper. The call is one-shot
					// (self-nulling), so the finally/other exits cannot
					// double-seed.
					if (typeof seedDeferredFactoryWallpaper === "function") {
						try { seedDeferredFactoryWallpaper(false); } catch {}
					}
					return;
				}
				// The host answer has arrived and is about to be adopted: writes
				// from here on are user-state, not provisional. Set BEFORE the
				// deferred-seed / onHostReady re-run so the wallpaper migration
				// inside restorePersistedState pushes as a user-state write
				// (9.26.1 adjudication P0-4).
				settleHostProbe();
				const hostKeys = Object.keys(parsed.value);
				let adopted = false;
				for (const [key, value] of Object.entries(parsed.value)) {
					// Factory-seeded keys are PROVISIONAL (blue-team B1): the durable
					// host value always wins over the "first paint" seed, otherwise a
					// desktop restart (fresh origin = empty localStorage = factory
					// seeding) would shadow AND then destroy the user's real config.
					if (writtenKeys.has(key) && !factorySealed.has(key)) continue;
					const str = value === null ? null : typeof value === "string" ? value : String(value);
					// Adoption is a write path too (9.26.1, third-party T-03): a
					// tampered or legacy state file must not smuggle a
					// resource-fetching gradient/URL past the setWallpaperKind
					// gate. Empty/null = "user cleared" — stays admissible; the
					// render gate already ignores junk values.
					if (key === WALLPAPER_GRADIENT_KEY && str !== null && str !== "" && !isSafeWallpaperGradient(str)) continue;
					if (key === WALLPAPER_URL_KEY && str !== null && str !== "" && !isRenderableWallpaperUrl(str)) continue;
					// Adopting over a factory seed releases the seal AND the provenance:
					// the durable value is the user's, not the shipped look.
					factorySealed.delete(key);
					removeFactoryProvenance(key);
					stateCache.set(key, str);
					localWrite(key, str);
					adopted = true;
				}
				// Migration: an empty host file means this is the first boot with
				// host persistence — seed it with whatever the local (same-origin)
				// state holds so previously set preferences survive origin changes.
				// A pure-factory boot (nothing durable yet) must NOT push: the
				// factory seed would then be written into the host file as if it
				// were the user's own config (blue-team B1). pushStateToHost now
				// filters factory provenance anyway, so this is belt-and-braces.
				if (hostKeys.length === 0 && hasUserState()) pushStateToHost();
				// Issue #51: the probe settled with a REAL host answer — consume
				// the deferred wallpaper seed now. Any wallpaper key present in
				// the host state (even null = user-cleared) means the host is
				// authoritative and the factory look must NOT resurrect; absent
				// means no wallpaper decision exists (true first install) — seed
				// the shipped look now, a few hundred ms into the session, so
				// first-install users still get it and dynamic-port restarts
				// never flash it over a durable value.
				let deferredWrote = false;
				if (typeof seedDeferredFactoryWallpaper === "function") {
					try {
						deferredWrote = seedDeferredFactoryWallpaper(
							DEFERRED_WALLPAPER_KEYS.some((k) => Object.prototype.hasOwnProperty.call(parsed.value, k))
						) === true;
					} catch {}
				}
				// Re-run the visual restore when the deferred seed ACTUALLY wrote
				// (adopted is false on a fresh install — nothing was adopted, but
				// the wallpaper just landed and the first paint needs it).
				if ((adopted || deferredWrote) && typeof onHostReady === "function") onHostReady();
				// Re-publish the diagnostics snapshot: the boot-time publish (apply
				// head) predates the host answer, so shell/skin must be refreshed
				// with the adopted values (9.26.1, blue-team B-01).
				publishStatus();
			} catch {
				// host unreachable / timed out — keep using localStorage
			} finally {
				// Release the push gate regardless of outcome (adopted / empty /
				// unreachable): user writes after this point push as usual.
				settleHostProbe();
				// The other two settled exits are inside this try, so one call here covers them:
				// `{ok:false}` arrives with nothing adopted (gate skips), the adopted path
				// arrives with the durable list to copy through.
				if (flushParkedRotationReset() && typeof refreshNotify === "function") refreshNotify();
				if (pendingHostSync) {
					pendingHostSync = false;
					scheduleHostSync();
				}
			}
		}

		/** Load the persistent factory provenance snapshot into memory. */
		function loadFactorySnapshot() {
			try {
				const raw = window.localStorage.getItem(FACTORY_SNAPSHOT_KEY);
				const parsed = raw === null ? null : JSON.parse(raw);
				if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
					for (const [key, value] of Object.entries(parsed)) factorySnapshot.set(key, String(value));
				}
			} catch {
				// corrupt / unavailable storage — provenance falls back to empty
			}
		}

		/** Drop one key from the persistent provenance snapshot and persist it. */
		function removeFactoryProvenance(key) {
			if (!factorySnapshot.delete(key)) return;
			saveFactorySnapshot();
		}

		/**
		 * Write-volume control for the provenance snapshot (issue #84).
		 *
		 * `persistFactorySnapshot()` serialises the WHOLE map, and every
		 * factory-tagged write used to call it once. Seeding seven authored
		 * defaults therefore rewrote one storage key seven times: measured, 7 of
		 * the 19 `localStorage.setItem` calls a single skin switch cost. The
		 * count depends on how many keys that switch seeds, which is why it read
		 * as three mutually contradictory numbers across reviews — the write is
		 * real, only its *shape* was wrong.
		 *
		 * Inside a batch the in-memory map still updates immediately (so
		 * `isFactorySeededValue()` sees every key), and the serialisation
		 * happens once, on the way out. The `finally` makes an exception in the
		 * middle flush anyway rather than lose provenance.
		 */
		let snapshotBatchDepth = 0;
		let snapshotBatchDirty = false;

		function persistFactorySnapshot() {
			try {
				const obj = {};
				for (const [key, value] of factorySnapshot) obj[key] = value;
				localWrite(FACTORY_SNAPSHOT_KEY, JSON.stringify(obj));
			} catch {
				// serialisation failed — provenance degrades gracefully
			}
		}

		/** Persist the provenance snapshot (best effort; never throws). */
		function saveFactorySnapshot() {
			if (snapshotBatchDepth > 0) {
				snapshotBatchDirty = true;
				return;
			}
			persistFactorySnapshot();
		}

		/** Run `fn` with every provenance write collapsed into one persistence. */
		function withFactorySnapshotBatch(fn) {
			snapshotBatchDepth += 1;
			try {
				return fn();
			} finally {
				snapshotBatchDepth -= 1;
				if (snapshotBatchDepth === 0 && snapshotBatchDirty) {
					snapshotBatchDirty = false;
					persistFactorySnapshot();
				}
			}
		}

		/**
		 * Whether the given key currently holds a value that traces back to the
		 * factory seeding rather than to the user. Cross-session safe: consults
		 * the PERSISTENT snapshot (value match), falling back to this session's
		 * seal set for writes that have not been snapshotted yet.
		 */
		function isFactorySeededValue(key, value) {
			if (value === null) return false;
			if (factorySnapshot.has(key)) return factorySnapshot.get(key) === value;
			if (factorySealed.has(key)) return true;
			// Snapshot not loaded (or lost): treat an exact current FACTORY_DEFAULT
			// value on a never-user-touched key as factory provenance — a user who
			// manually re-entered the identical shipped value is conservatively
			// treated as factory (harmless: the value is identical by definition).
			if (!writtenKeys.has(key)) {
				const factoryValue = Object.prototype.hasOwnProperty.call(FACTORY_DEFAULTS, key) ? FACTORY_DEFAULTS[key] : undefined;
				if (factoryValue !== undefined && value === factoryValue) return true;
			}
			return false;
		}

		/**
		 * Whether the cache holds ANY user-owned value (blue-team B1/T1): used
		 * to decide if an empty host file should be seeded from local state.
		 * Factory-seeded values — by session seal OR persistent provenance — do
		 * not count, so a same-origin reload after the one-shot seeding (where
		 * no factory write runs and the session seal set is empty) still cannot
		 * bake the shipped look into the host file.
		 */
		function hasUserState() {
			for (const [key, value] of stateCache) {
				if (value === null) continue;
				if (key === FACTORY_APPLIED_KEY || key === FACTORY_SNAPSHOT_KEY) continue;
				if (factorySealed.has(key)) continue;
				if (factorySnapshot.has(key) && factorySnapshot.get(key) === value) continue;
				return true;
			}
			return false;
		}

		/** Read a value (cache first, localStorage seed, null on absence). */
		/**
		 * The ONE door through which every localStorage write goes. Returns whether it landed,
		 * and records the key + message when it did not (see `lastStorageError`).
		 *
		 * The caller has already updated `stateCache`, so a failure costs durability and not the
		 * current session — that part is deliberate. What is NOT allowed is for the failure to
		 * leave no trace: a quota rejection used to be indistinguishable from the plugin
		 * forgetting the user's setting on its own.
		 */
		function localWrite(key, value) {
			try {
				if (value === null) window.localStorage.removeItem(key);
				else window.localStorage.setItem(key, value);
				// Blue team B-01: the failure must be RETRACTED once a write lands. Without this the
				// field means "something failed once during this session", while its name, the
				// diagnostics contract and the 提示行 above it all read as "storage is unhealthy NOW"
				// — so a quota hiccup at boot would haunt the snapshot (and the user's settings row)
				// for the rest of the session, including after every later write succeeded. Only the
				// transition back to healthy republishes, so the happy path costs nothing.
				if (lastStorageError !== null) {
					lastStorageError = null;
					try { publishStatus(); } catch {}
				}
				return true;
			} catch (e) {
				lastStorageError = {
					key,
					message: (e && e.message) || String(e),
					name: (e && e.name) || null,
					at: Date.now()
				};
				// Re-publish NOW. The snapshot object is replaced rather than mutated, so without
				// this the field would only show up the next time something else happened to
				// publish — which for a user whose quota filled at boot could mean never.
				try { publishStatus(); } catch {}
				return false;
			}
		}

		function readStorage(key) {
			if (stateCache.has(key)) return stateCache.get(key);
			let value = null;
			try {
				value = window.localStorage.getItem(key);
			} catch {
				// storage unavailable
			}
			stateCache.set(key, value);
			return value;
		}

		/**
		 * A media query list for `query`, or null when this DOM cannot answer one.
		 * `null` means "the shipped default", never an error: a DOM without
		 * `matchMedia` (a sandbox, a stripped webview) is a page that gets exactly the
		 * appearance it had before the query existed. Two callers: the OS
		 * reduce-transparency preference below, and the settings panel's narrow tiers.
		 */
		function mediaQuery(query) {
			try {
				if (typeof window !== "object" || typeof window.matchMedia !== "function") return null;
				const mql = window.matchMedia(query);
				return mql && typeof mql.matches === "boolean" ? mql : null;
			} catch {
				return null;
			}
		}

		/**
		 * The OS preference that "automatic" reads. Chromium maps the system's
		 * reduce-transparency accessibility setting onto this media feature; null (no
		 * `matchMedia`, no feature) resolves to the shipped look, which is the same
		 * answer as "no preference".
		 */
		function reducedTransparencyQuery() {
			return mediaQuery(REDUCED_TRANSPARENCY_QUERY);
		}

		/** Whether the user has pinned the switch, as opposed to leaving it automatic. */
		function isPerformanceExplicit() {
			const stored = readStorage(PERFORMANCE_KEY);
			return stored === "1" || stored === "0";
		}

		/**
		 * Low-power rendering (issue #110): three states, not two. `"1"` and `"0"`
		 * are the user's own pinned choice; anything else — including a key this
		 * build never wrote — means "follow the system's reduce-transparency
		 * preference". #110's A/B on an M4 measured 23% idle GPU with the frost on
		 * and 11% with it off, so the flat render is the cheaper one on exactly the
		 * machines whose owners already asked the OS for less transparency.
		 */
		function readPerformanceMode() {
			const stored = readStorage(PERFORMANCE_KEY);
			if (stored === "1" || stored === "0") return stored === "1";
			const mql = reducedTransparencyQuery();
			return mql !== null && mql.matches;
		}

		/**
		 * Publish / retract the root attribute that the material sheet keys the
		 * no-backdrop-filter override on. Called at boot, on every toggle, and from
		 * the teardown effect; a DOM that refuses the write leaves the previous
		 * state rather than throwing out of apply().
		 */
		function applyPerformanceMode() {
			try {
				const root = document.documentElement;
				if (!root || typeof root.setAttribute !== "function") return;
				if (readPerformanceMode()) root.setAttribute(PERFORMANCE_ATTR, "1");
				else root.removeAttribute(PERFORMANCE_ATTR);
			} catch {}
		}

		/** Write (or remove with null) a value: cache + localStorage now, host later. */		function writeStorage(key, value, opts = {}) {
			stateCache.set(key, value);
			writtenKeys.add(key);
			// Factory seeds are provisional (blue-team B1): tagged so the boot
			// host-probe can outrank them; any later user write unseals the key
			// and clears the persistent provenance (the user owns it now).
			if (opts.factory) {
				factorySealed.add(key);
				// Track provenance durably (blue-team T1): the value must still be
				// recognizable as factory-seeded after a same-origin reload, where
				// the session seal set is gone.
				factorySnapshot.set(key, value);
				saveFactorySnapshot();
			} else {
				factorySealed.delete(key);
				removeFactoryProvenance(key);
			}
			localWrite(key, value);
			// Factory seeding must NEVER schedule a host push (blue-team A1):
			// the shipped look is first-paint sugar, not user config — pushing
			// it would bake it into dream-skin.json (and pendingHostSync would
			// flush it right after the boot probe settles).
			if (opts.factory) return;
			scheduleHostSync();
		}

		/** Saved skin id (may be unknown/absent). */
		function readSavedSkin() {
			return readStorage(STORAGE_KEY);
		}

		/** Whether a known (third-party) skin id is currently saved & not system. */
		function readSavedSkinValid() {
			const saved = readSavedSkin();
			if (typeof saved !== "string" || saved === DEFAULT_SKIN) return false;
			return SKINS.some((skinDefinition) => skinDefinition.id === saved) || importedPacks.some((p) => p.id === saved);
		}

		/** Persist a skin choice; DEFAULT_SKIN clears the stored value. */
		function writeSavedSkin(id) {
			writeStorage(STORAGE_KEY, id === DEFAULT_SKIN ? null : id);
			publishStatus();
		}

		/**
		 * Publish a read-only diagnostics snapshot on `window` for host/desktop
		 * tooling (issue-docs: docs/desktop-support.md). Official desktop
		 * diagnostics can read `window.__DSH_DREAM_SKIN_STATUS__` instead of
		 * scraping console output; Electron preload bridges can forward it without
		 * the plugin ever making a network request. Purely additive: every field
		 * is derived from state the plugin already keeps, the object is replaced
		 * (never mutated in place), and any failure is swallowed — a broken
		 * diagnostics channel must never take down the skin itself.
		 */
		// B-4 (external review): `ready` used to be signed at the HEAD of
		// apply(), so a mid-apply failure left the snapshot claiming health.
		// The token is now issued only when apply() ran to completion; until
		// then the snapshot honestly reads `applying`. This flag must never
		// make apply throw — the diagnostics accuracy is subordinate to the
		// 9.9.0-R3 guarantee that the plugin cannot take the shell down.
		let applyCompleted = false;
		function publishStatus(extra) {
			try {
				if (typeof window === "undefined") return;
				const prev = window[STATUS_GLOBAL_KEY] || {};
				const next = {
					plugin: "dsh-dream-skin",
					build: PLUGIN_BUILD,
					status: applyCompleted ? "ready" : "applying",
					// B-3 (external review): the READY snapshot carries the
					// same field set as the degraded one — strict consumers
					// may read `reason`/`lastError` unguarded on either side.
					// A schema key-set equality test pins both.
					reason: null,
					lastError: null,
					shell: isDesktopShell() ? "desktop" : "web",
					skin: readSavedSkin() || DEFAULT_SKIN,
					anchors: prev.anchors || null,
					checkedAt: prev.checkedAt || null,
					// Set by the settings-nav icon IIFE below (it cannot call this
					// function): how many icon sheets / marked buttons the hook sees.
					// Lets desktop tooling tell "hook is dead" from "the settings panel
					// simply is not open" — 0 markers with 0 dialogs is a design state.
					navIcon: window[NAV_STATUS_KEY] || null,
					// null unless a write actually failed. Strict consumers read it on either
					// snapshot shape, so the degraded path above carries the same key.
					storageError: lastStorageError,
					publishedAt: Date.now()
				};
				if (extra) Object.assign(next, extra);
				window[STATUS_GLOBAL_KEY] = next;
			} catch {}
		}

		/** Wallpaper data URL (null when unset). */
		function readWallpaper() {
			const value = readStorage(WALLPAPER_KEY);
			return value !== null && value.length > 0 ? value : null;
		}

		/** Wash opacity 0..1 (clamped; default when unset). */
		function readWallpaperOpacity() {
			const raw = readStorage(WALLPAPER_OPACITY_KEY);
			if (raw === null) return DEFAULT_WALLPAPER_OPACITY;
			const value = Number(raw);
			return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_WALLPAPER_OPACITY;
		}

		/** Blur radius in px (clamped to 0..60; default when unset). */
		function readWallpaperBlur() {
			const raw = readStorage(WALLPAPER_BLUR_KEY);
			if (raw === null) return DEFAULT_WALLPAPER_BLUR;
			const value = Number(raw);
			return Number.isFinite(value) ? Math.min(60, Math.max(0, value)) : DEFAULT_WALLPAPER_BLUR;
		}
		/** Sidebar wash opacity 0..1 (clamped; default when unset). */
		function readSidebarOpacity() {
			const raw = readStorage(SIDEBAR_OPACITY_KEY);
			if (raw === null) return DEFAULT_SIDEBAR_OPACITY;
			const value = Number(raw);
			return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_SIDEBAR_OPACITY;
		}

		/** Whether the sidebar wash opacity is linked to the main canvas (default: no — issue #55). */
		function readSidebarLink() {
			const raw = readStorage(SIDEBAR_LINK_KEY);
			if (raw === null) return DEFAULT_SIDEBAR_LINK !== 0;
			const n = Number(raw);
			return Number.isFinite(n) ? n !== 0 : (DEFAULT_SIDEBAR_LINK !== 0);
		}

		/**
		 * Whether a wallpaper wash is on screen right now. The sidebar fill is
		 * only overridden while one exists (`shadeTokens2()` is what publishes
		 * `--dsw-specific-sidebar-fill`), so this also decides whether the
		 * sidebar-transparency slider can change anything at all (issue #55
		 * review, P1-1/P1-2).
		 */
		function hasWallpaperWash() {
			return wallpaperBackgroundCss() !== null;
		}

		/**
		 * Persist the sidebar wash opacity AND release the canvas link, in the
		 * one order that keeps a drag honest (issue #55). While linked,
		 * `shadeTokens2()` uses the CANVAS alpha and ignores
		 * SIDEBAR_OPACITY_KEY, so storing the value without releasing the link
		 * would persist a number that never reaches a pixel — the "有反馈、无效果"
		 * complaint this issue is about.
		 *
		 * The release is skipped when no wash exists: with no wash on screen the
		 * sidebar fill is not overridden at all, so flipping the user's stored
		 * preference there would change a setting without changing anything
		 * visible. Shared by BOTH slider surfaces (wallpaper row + glass row) so
		 * they cannot drift apart.
		 *
		 * @returns {number} the clamped opacity that was stored.
		 */
		function writeSidebarOpacityForSlider(percent) {
			const value = Math.min(1, Math.max(0, Number(percent) / 100));
			writeStorage(SIDEBAR_OPACITY_KEY, String(value));
			if (hasWallpaperWash() && readSidebarLink()) writeStorage(SIDEBAR_LINK_KEY, "0");
			return value;
		}

		/** Popup / option-card fill opacity 0..1 (clamped; default when unset). */
		function readModalOpacity() {
			const raw = readStorage(MODAL_OPACITY_KEY);
			if (raw === null) return DEFAULT_MODAL_OPACITY;
			const value = Number(raw);
			return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_MODAL_OPACITY;
		}

		/** Persist the popup fill opacity (0..1, clamped) and cache it in-process. */
		function writeModalOpacity(value) {
			const clamped = Math.min(1, Math.max(0, Number(value)));
			writeStorage(MODAL_OPACITY_KEY, String(clamped));
			return clamped;
		}

		/** Composer (chat input) fill opacity 0..1 (clamped; default when unset). */
		function readComposerOpacity() {
			const raw = readStorage(COMPOSER_OPACITY_KEY);
			if (raw === null) return DEFAULT_COMPOSER_OPACITY;
			const value = Number(raw);
			return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : DEFAULT_COMPOSER_OPACITY;
		}

		/** Persist the composer fill opacity (0..1, clamped). */
		function writeComposerOpacity(value) {
			const clamped = Math.min(1, Math.max(0, Number(value)));
			writeStorage(COMPOSER_OPACITY_KEY, String(clamped));
			return clamped;
		}

		/**
		 * Apply the persisted composer fill weight onto `:root` as COMPOSER_FILL_VAR.
		 * The injected material CSS mixes the active base color at this percentage
		 * into the composer card fill, so the chat input's translucency (and the
		 * legibility of what you type) becomes user-adjustable.
		 */
		function applyComposerOpacity() {
			// Issue #67 follow-up: the slider's promise is "leftmost = most solid",
			// but liquid's CSS-side multiply (fill% × fillScale 0.15) meant even a
			// 100% weight only ever painted a 15% fill — the window content bled
			// straight through the input area no matter how far left the slider
			// went, and 85% of the slider's travel did almost nothing. Publish the
			// EFFECTIVE weight, remapped per material instead:
			//   effective = raw + (1 − raw) × floor, floor = fillScale < 1 ? fillScale : 0
			// Frosted (scale 1 → floor 0): effective = raw — EXACTLY the old
			// behaviour. Liquid (floor 0.15): keeps its clear-glass floor at the
			// transparent end but climbs to a truly opaque 100% fill at the solid
			// end. (A naive s + raw×(1−s) would pin frosted at 100% forever — the
			// floor form is deliberate.) The ::before rule no longer multiplies.
			const rawWeight = readComposerOpacity();
			const preset = MATERIAL_PRESETS.find((p) => p.id === readMaterialPreset()) || MATERIAL_PRESETS[0];
			const fillScale = preset.fillScale != null ? preset.fillScale : 1;
			const floor = fillScale < 1 ? fillScale : 0;
			const weight = Math.round((rawWeight + (1 - rawWeight) * floor) * 100);
			try {
				document.documentElement.style.setProperty(COMPOSER_FILL_VAR, `${weight}%`);
				// Round-17: on liquid the slider means glass THICKNESS — more
				// opaque = more backdrop blur (+0..24px). The var is consumed
				// only by the liquid ::before rule, so frosted is unaffected;
				// the text behind stays fogged (real backdrop-filter), and the
				// wallpaper's own blur stacks naturally inside the sample.
				const thickness = Math.round(rawWeight * 24);
				document.documentElement.style.setProperty(LIQUID_THICKNESS_VAR, `${thickness}px`);
			} catch {
				// document null in a headless eval — the CSS fallback still applies
			}
		}

		/**
		 * Push the live glass blur radius onto `:root` as GLASS_BLUR_VAR.
		 * Round-5: the radius comes from the USER'S 壁纸模糊 slider — the ONE
		 * blur knob for everything (wallpaper layer, composer frost, popup
		 * frost). The material chip only switches the material CHARACTER
		 * (saturation/brightness of the glass); it never owns a blur number,
		 * so switching materials can never move any slider value (user decision:
		 * "切材质不许改数值"). Kept the DEFAULT_GLASS_BLUR fallback for profiles
		 * with no stored blur yet.
		 */
		/**
		 * Round-17: the SVG displacement-refraction experiment is REMOVED.
		 * Chromium does not support `backdrop-filter: url(#…)` (the rule was
		 * silently dropped whole), and the `filter: url()` wallpaper-replica
		 * replacement destroyed `background-attachment: fixed` alignment and
		 * erased the DOM text behind the pane (user screenshots round-16).
		 * Liquid glass now expresses "refraction" the one way Chromium CAN:
		 * backdrop-filter with a per-material blur thickness (round-17 below).
		 */

		function applyMaterialBlur() {
			// Null/empty storage must fall back to DEFAULT — Number(null)===0
			// would otherwise force every glass surface to 0px at boot.
			const rawStr = readStorage(WALLPAPER_BLUR_KEY);
			const raw = rawStr == null || rawStr === "" ? NaN : Number(rawStr);
			const blur = Number.isFinite(raw) ? Math.min(60, Math.max(0, raw)) : DEFAULT_GLASS_BLUR;
			// Tone = the ACTIVE material's character tail; frosted when unset.
			const preset = MATERIAL_PRESETS.find((p) => p.id === readMaterialPreset()) || MATERIAL_PRESETS[0];
			// Round-10: per-material BLUR scale — liquid is THIN glass (×0.25):
			// heavy blur is what made it read as white frosted glass; refraction
			// needs the backdrop mostly sharp underneath.
			const scale = preset.blurScale != null ? preset.blurScale : 1;
			const scaled = Math.round(blur * scale * 10) / 10;
			try {
				document.documentElement.style.setProperty(GLASS_BLUR_VAR, `${scaled}px`);
				document.documentElement.style.setProperty(GLASS_TONE_VAR, preset.tone || MATERIAL_PRESETS[0].tone);
				// Round-8 / 10.5.1: the glass FILL color per material (both
				// materials fill with the scheme-aware skin base — liquid's
				// old neutral white boarded up as PURE WHITE once the slider's
				// solid end truly reached 100%; see MATERIAL_PRESETS).
				document.documentElement.style.setProperty(GLASS_TINT_VAR, preset.tint || MATERIAL_PRESETS[0].tint);
				// Material marker (round-7 refraction boost): lets CSS key
				// material-specific refinements (the liquid glass edge highlight)
				// off the active material without extra plumbing.
				document.documentElement.setAttribute("data-dsh-material", preset.id);
			} catch {
				// document null in a headless eval — the CSS fallback still applies
			}
		}

		/**
		 * Read the chosen glass material preset id (frosted when unset/unknown;
		 * legacy "default" ids from earlier builds map onto frosted, which now
		 * IS the default material).
		 *
		 * Deliberately NO value migration at boot (blue-team D5, revised): the
		 * chip now means MATERIAL IDENTITY, not exact numbers — sliders are
		 * fine-tunes within the material, so a user's stored values "drifting"
		 * from the preset combo is by design, and overwriting them (the first
		 * migration attempt) clobbered real user preferences and broke the
		 * wallpaper-wash defaults. The glass blur cannot go dark on a fresh
		 * install regardless: applyMaterialBlur() always derives it from the
		 * active preset, never from the stored wallpaper blur.
		 */
		function readMaterialPreset() {
			const raw = readStorage(MATERIAL_PRESET_KEY);
			return MATERIAL_PRESETS.some((preset) => preset.id === raw) ? raw : DEFAULT_MATERIAL_PRESET;
		}

		/** Persist the glass material preset id. */
		function writeMaterialPreset(id) {
			writeStorage(MATERIAL_PRESET_KEY, MATERIAL_PRESETS.some((preset) => preset.id === id) ? id : null);
		}

		/** Read the last concrete built-in preference (`light`|`dark`|null). */
		function readBuiltinLast() {
			const raw = readStorage(BUILTIN_LAST_KEY);
			return raw === "light" || raw === "dark" ? raw : null;
		}

		/** Persist the last concrete built-in preference (or null to clear it). */
		function writeBuiltinLast(pref) {
			writeStorage(BUILTIN_LAST_KEY, pref === "light" || pref === "dark" ? pref : null);
		}
		//#endregion

		//#region dsh-dream-skin: wallpaper layer + token shading
		/** The fixed backdrop layer (z-index -1), created lazily. */
		let wallpaperEl = null;
		/**
		 * The bleed layer behind `wallpaperEl`, created only for the `blur` fill
		 * mode (issue #61). It carries the same image scaled to cover and heavily
		 * blurred, so a contained image never leaves hard-edged empty bands.
		 */
		let wallpaperBleedEl = null;
		/**
		 * Dynamic packages are assigned one token-override source by the production
		 * client runner, regardless of the source label passed by the package. Keep
		 * every Dream Skin contribution in one layer so wallpaper, popup opacity and
		 * accent do not replace one another there.
		 */
		const COMBINED_OVERRIDE_SOURCE = "dsh-dream-skin:appearance";
		let combinedOverrideDispose = null;
		let combinedOverrideApplying = false;
		let wallpaperTokenOverrides = {};
		let popupTokenOverrides = {};
		let accentTokenOverrides = {};
		/**
		 * Canonical form of the map our live layer was installed with. GitCode issue #5:
		 * the host emits `theme/change` on EVERY publish, so a neighbour answering on a
		 * LATER task (MutationObserver / rAF / setTimeout) lands after `_applyingWallpaper`
		 * clears and re-arms our deferred re-resolve — an endless ping-pong, measured at
		 * +82 of our own publishes in 2s and still climbing. Only a content change may
		 * replace the layer.
		 */
		let combinedOverrideSignature = null;

		/** Order-independent text for an override map: token values are strings or {light,dark}. */
		function overrideSignature(overrides) {
			return Object.keys(overrides).sort().map((name) => {
				const value = overrides[name];
				return name + ":" + (value && typeof value === "object"
					? JSON.stringify([value.light, value.dark])
					: String(value));
			}).join("|");
		}

		function rawActiveTheme(snapshot) {
			// `preference` is the authoritative selected theme id. In the production
			// dynamic-package event facade, `snapshot.active` can already be the
			// composed presentation object (and has been observed without a usable
			// third-party id). Looking it up by `active.id` then falls through to the
			// composed tokens and feeds our previous wallpaper wash back into the next
			// skin. Prefer the registered definition selected by `preference`; only use
			// active.id for `system`, where it resolves to the concrete light/dark theme.
			const savedId = readSavedSkin();
			const selectedId = typeof savedId === "string" && savedId !== DEFAULT_SKIN
				? savedId
				: snapshot.preference === "system"
				? snapshot.active?.id
				: snapshot.preference;
			return snapshot.themes?.find((theme) => theme.id === selectedId)
				|| snapshot.themes?.find((theme) => theme.id === snapshot.active?.id)
				|| snapshot.active;
		}

		function applyCombinedTokenOverrides(ctx) {
			if (combinedOverrideApplying) return;
			combinedOverrideApplying = true;
			try {
				const overrides = {
					...popupTokenOverrides,
					...accentTokenOverrides,
					...wallpaperTokenOverrides
				};
				if (Object.keys(overrides).length > 0) {
					const signature = overrideSignature(overrides);
					if (combinedOverrideDispose !== null && signature === combinedOverrideSignature) return;
					const previousDispose = combinedOverrideDispose;
					combinedOverrideDispose = ctx.theme.overrideTokens(COMBINED_OVERRIDE_SOURCE, overrides);
					combinedOverrideSignature = signature;
					previousDispose?.();
				} else {
					combinedOverrideDispose?.();
					combinedOverrideDispose = null;
					combinedOverrideSignature = null;
				}
			} finally {
				combinedOverrideApplying = false;
			}
		}
		/** The injected liquid-glass <style> node (leaf-card backdrop blur). */
		let materialStyleEl = null;
		/**
		 * WHICH copy of this module currently owns the page — deliberately kept at PAGE scope.
		 *
		 * Every page-scope handle below (`materialStyleEl`, the wallpaper node, the wash attribute
		 * on `<html>`, the dialog alpha floor, the composer marker's observer + poll timers, the
		 * wallpaper-refresh tick and its `visibilitychange` listener) is module-scope, and on a
		 * long-lived page the bundle can be evaluated a SECOND time — measured live in the 10.5.0
		 * audit: two `style#dsh-dream-skin-nav-icon` nodes in one DOM after hours of use. Two fibers
		 * means two cleanups, and the host runs the old fiber's dispose effect whenever it likes. If
		 * that order is "new apply() first, old unload second", an unguarded teardown walks the wall
		 * and removes what the NEW generation just installed: the material sheet, the wallpaper, the
		 * wash attribute, the readability floor and the composer marker — the page snaps to the
		 * stock host look for as long as it takes the next repaint to re-apply. The marker was worse
		 * than the rest: its `started` latch is module-scope too, so the stale stop did NOT get
		 * re-applied by the next repaint (see `stopComposerMarker`), which is why the latch is now
		 * cleared next to the observer.
		 *
		 * T9 solved the same problem for the nav-icon hook (`disposeNavHook(generation)`), and this
		 * is the same lock, applied to everything else the fiber owns. `apply()` claims the page; a
		 * cleanup that no longer holds the number does nothing.
		 *
		 * WHY THE NUMBER LIVES ON `window` AND NOT IN THIS MODULE. The premise of this whole block is
		 * "the bundle may be evaluated twice" — and a second evaluation is a second module scope, so
		 * a module-scope counter gives each copy its OWN numbering and the two can never see each
		 * other: instance A's cleanup would compare against A's counter, find itself still the owner,
		 * and retract `<html data-dsh-dream-skin-wash>` from under the live instance B. That is the
		 * exact lesson this repository already wrote down for the nav hook in 10.5.x (CHANGELOG
		 * "导航钩子的所有权锁改为页面级 armed 位": a per-instance boolean cannot arbitrate a shared
		 * DOM node), and the wash attribute / sheet / floor ARE shared DOM nodes. So the claim is
		 * stamped where every copy reads it. Same placement rule as the R-5 warn-dedupe set: when the
		 * semantics are "one per page", the state goes on the page. If `window` is unreachable
		 * (headless eval, a frozen global) the counter degrades to this instance only — the same
		 * weaker guarantee the code had before, never a fabricated owner.
		 */
		const PAGE_OWNER_KEY = "__DSH_DREAM_SKIN_PAGE_OWNER__";
		/** Fallback owner number when `window` is not writable (per-instance, documented above). */
		let modulePageOwner = 0;
		function readPageOwner() {
			let value = NaN;
			try { value = Number(window[PAGE_OWNER_KEY]); } catch { value = NaN; }
			return Number.isFinite(value) ? value : modulePageOwner;
		}
		/** Claim the page for the calling `apply()` and hand back this generation's number. */
		function claimPageOwner() {
			const next = readPageOwner() + 1;
			modulePageOwner = next;
			try { window[PAGE_OWNER_KEY] = next; } catch {}
			return next;
		}
		/** True while nobody newer has taken the page. */
		function holdsPageOwner(owner) {
			return readPageOwner() === owner;
		}
		/**
		 * S-3 (external review 9.27.0 round 3): dispose handle for the ONE live
		 * late-correction observer (R-2). The probe chain is per-`apply()`, so
		 * without a module-scope handle a remount could leave a stale observer
		 * watching `document.body` after fiber teardown — the opposite of this
		 * project's "no residue on unload" tenet.
		 *
		 * T-2 (external review 9.27.0 round 4): this handle is FACTORY scope (one
		 * per module instance), NOT page scope. "At most one live observer" therefore
		 * holds per instance, and that is deliberate: R-5's warn-dedupe set went to
		 * `window` because "one cap per page" IS its semantics, whereas two live
		 * plugin instances on one page is already an abnormal double-load — not a
		 * state worth widening the public `window` contract for.
		 */
		let lateCorrectionDispose = null;
		/**
		 * T-1 (external review 9.27.0 round 4): dispose handle for the drift
		 * ladder's OWN pending setTimeout. S-3 disarmed the late-correction
		 * observer on unload, but the ladder was still invisible to teardown, so an
		 * unmount inside the ~4.3s window let the remaining rounds keep rewriting
		 * `checkedAt` — a consumer would then read a "fresh" snapshot from a plugin
		 * that no longer exists. Same factory scope and same single-owner rule.
		 */
		let driftLadderDispose = null;

		/**
		 * Parse a hex or rgb()/rgba() color into rgba() with the given alpha;
		 * null when the input is not one of those two syntaxes.
		 *
		 * 10.5.1: split out of toRgba so the layer-2 driver can DETECT the
		 * unparseable case instead of silently pinning the original value.
		 * Pack themes may legally declare hsl()/hsla() (docs/themes-spec.md
		 * accepts them via looksLikeColor), and the legacy fallback below
		 * ships such a value through UNCHANGED — alpha included — so the
		 * popup slider would read as "dead" on those skins.
		 */
		function toRgbaStrict(color, alpha) {
			const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
			if (hex !== null) {
				let digits = hex[1];
				if (digits.length === 3) digits = digits.split("").map((char) => char + char).join("");
				const n = parseInt(digits, 16);
				return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
			}
			const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(color.trim());
			if (rgb !== null) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
			return null;
		}

		/**
		 * Legacy wrapper: parse, or return the input trimmed on failure (the
		 * historical "silent pin" behaviour other callers rely on for built-in
		 * hex values that always parse anyway).
		 */
		function toRgba(color, alpha) {
			return toRgbaStrict(color, alpha) ?? color.trim();
		}

		/**
		 * The base color for one scheme: the active skin's `--dsw-alias-bg-base`
		 * when it owns that scheme, otherwise the built-in base. The wash always
		 * carries the active skin's tint (and re-shades on theme/change).
		 */
		function resolveBase(scheme, active) {
			if (active.colorScheme === scheme && typeof active.tokens["--dsw-alias-bg-base"] === "string") {
				return active.tokens["--dsw-alias-bg-base"];
			}
			return BUILTIN_BASE[scheme];
		}
		function resolveSidebar(scheme, active) {
			if (active.colorScheme === scheme && typeof active.tokens["--dsw-specific-sidebar-fill"] === "string") {
				return active.tokens["--dsw-specific-sidebar-fill"];
			}
			return resolveBase(scheme, active);
		}

		/** Remove the wallpaper layer and its token contribution. */
		function teardownWallpaper(ctx = null) {
			wallpaperEl?.remove();
			wallpaperEl = null;
			wallpaperBleedEl?.remove();
			wallpaperBleedEl = null;
			wallpaperTokenOverrides = {};
			// Retract the root wash marker together with the token layer it describes,
			// so the Windows frame rule above stops applying the moment it goes.
			const wasWashed = washActive;
			setWashActive(false);
			if (ctx !== null) applyCombinedTokenOverrides(ctx);
			// Issue #100: clearing the wallpaper drops the readability floor, and
			// removeWallpaper() reaches here WITHOUT going through applyWallpaper2 —
			// so this is the other half of the gate, not a leftover. Without it the
			// dialog stayed at 0.92 with no wash on screen (the smoke gate drives this
			// exact path through the Wallpaper row's clear action).
			if (wasWashed) republishFlooredChannels(ctx);
		}

		//#region dsh-dream-skin: liquid-glass material CSS
		/**
		 * Ingest a self-contained <style> that gives DSH's leaf "cards" a premium
		 * liquid-glass material: a semi-translucent fill (set per-skin via
		 * `--dsw-specific-input-major`) combined with `backdrop-filter: blur()`
		 * so the diffused-glow wallpaper frosts through. Two safety rules, learned
		 * from the earlier regression:
		 *   1. We only target LEAF cards that do NOT host a `position:fixed`
		 *      descendant. `backdrop-filter` (like `filter`/`transform`) turns
		 *      the element into a containing block, so a fixed-positioned child
		 *      is laid out relative to the card instead of the viewport. The
		 *      composer card (`.uV2eYG_card`) deliberately carries the stop /
		 *      send button Tooltips — fixed popovers — and blurring it made
		 *      them anchor to the card and spill to the bottom-right corner,
		 *      shoving the composer out of layout. So the material blur applies
		 *      to the inline-warning card (`.bqrRRG_card`) and the todo
		 *      popover/dock (`.lXshSW_root`, `._7yHdaG_panel`) but NOT to the
		 *      composer card; the composer keeps its translucent token fill.
		 *      (The earlier bug was blurring LARGE columns that contained the
		 *      fixed settings modal.)
		 *   2. `@supports` guards browsers without backdrop-filter; if a hashed
		 *      class name changes in a future DSH the selectors no-op (blur just
		 *      stops) without ever breaking layout.
		 * The settings modal is NOT blurred here — it already carries DSH's own
		 * mask blur and a high-opacity layer-2 fill so it stays readable.
		 */
		const MATERIAL_CSS_SOURCE = "dsh-dream-skin:material:liquid-glass";
		/**
		 * Root attribute meaning "a wallpaper wash is on screen right now". Set by
		 * shadeTokens2() together with the wash token layer it describes, cleared by
		 * teardownWallpaper(); read by the Windows title-bar frame rule below.
		 */
		const WASH_ACTIVE_ATTR = "data-dsh-dream-skin-wash";
		/**
		 * Root attribute meaning "low-power rendering is on". While present, the
		 * material sheet drops every `backdrop-filter` and applyWallpaper2() skips
		 * the wallpaper blur and its bleed layer, so large translucent surfaces
		 * become flat fills. Issue #110: an M4 user measured >50% idle GPU with two
		 * windows open; the bundle has no CSS animations, so the cost is compositing
		 * these large blurred layers. Opt-in because it changes the look.
		 */
		const PERFORMANCE_ATTR = "data-dsh-dream-skin-performance";
		/**
		 * Persisted form of that switch (issue #110). `"1"` = low-power rendering:
		 * drop backdrop-filter, wallpaper blur and the contain-fit bleed layer;
		 * `"0"` = the shipped look, pinned by the user; anything else (including a
		 * key this build never wrote) = automatic, which follows the system's
		 * reduce-transparency preference. A plain string, like every other value
		 * in the durable map, so an older build sharing the same DSH_HOME keeps
		 * reading it as an ordinary setting instead of choking on a new shape.
		 */
		const PERFORMANCE_KEY = "dsh-dream-skin:performance";
		/**
		 * The media feature `readPerformanceMode()` falls back to when the switch is
		 * automatic. DevTools can emulate it (Rendering → Emulate prefers-reduced-
		 * transparency), so the wiring is testable in a real engine without touching
		 * the OS accessibility panel; whether a given shell forwards the real OS
		 * setting is a separate reading and is documented as one.
		 */
		const REDUCED_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce)";
		/**
		 * Mirror of that attribute for the JS side. The CSS can read the attribute;
		 * the token channels cannot, so the readability floor (issue #98) reads THIS
		 * instead of re-deriving "is there a wallpaper" from a second source. Only
		 * setWashActive() writes it, next to the attribute it describes, so the two
		 * can never disagree about which wash is on screen.
		 */
		let washActive = false;
		/**
		 * Set by apply() so a wash flip can re-render the opacity rows while the
		 * settings dialog is open (adding a wallpaper from the Wallpaper row must
		 * retune the 弹窗滑杆's floor marker without remounting the glass row).
		 */
		let onWashFlip = null;
		/**
		 * The Windows title-bar AppFrame, located by the shell's OWN stable stamp
		 * rather than by a re-rolled hash class: `[data-shell-overlay]` is a direct
		 * child of that frame element (the Electron preload anchors the caption
		 * menubar on the same stamp), so the rule survives DSH's build-hash churn.
		 * `:has()` is guaranteed in this mode — the host's own Windows CSS already
		 * relies on it (ui-sidebar: `html[data-windows-titlebar]:has(…)`).
		 */
		const APP_FRAME_SELECTOR = "div:has(> [data-shell-overlay])";
		/**
		 * The session list's foot fade, anchored WITHOUT a build hash (issue #97).
		 * The host renders `<span class="<hash>_fade">` with that single class
		 * token, so matching the end of the attribute survives the re-roll that has
		 * already outlived three hashes in this file (`qDHVXG_fade` is the one still
		 * written down below, and it measures 0 hits on every host this release
		 * ships against — which is how the band came back). It deliberately does
		 * NOT match the chat package's `*_fadeTop` / `*_fadeBottom` scroll hooks:
		 * those are different tokens and they mask instead of painting.
		 */
		const SESSION_FADE_SELECTOR = "[class$=\"_fade\"]";
		/**
		 * How many fade elements the snapshot names (issue #105). The COUNT is exact and
		 * unbounded; the class tokens are a sample, because this rides in a status object
		 * a tool may poll and a pathological page should not inflate it.
		 */
		const FADE_REPORT_LIMIT = 8;
		/**
		 * The left sidebar's foot region, anchored WITHOUT a build hash (Roadmap A1).
		 *
		 * The host renders `<div class="<hash>_footArea">` containing
		 * `<div class="<hash>_footerActions">` and `<div class="<hash>_settingsArea">`
		 * (read out of `dsh-client-ui-sidebar`'s own JSX, and re-checked by
		 * `tests/host.sidefoot.test.cjs` against the bytes that are actually installed).
		 *
		 * WHY THIS IS A DEFECT FIX AND NOT ONLY PREVENTION: the two hosts this release was
		 * measured against roll this hash differently — npm `0.2.0-rc.1` ships one base for
		 * `_footArea`, the official desktop shell's `app.asar` (host `0.2.0-rc.2`) ships a
		 * DIFFERENT one. So the 「左侧栏底部断裂」 alignment below had NEVER applied on the
		 * desktop shell, and would have stopped applying on the npm host at the next
		 * re-roll. Only the suffix is shared, so only the suffix may be an anchor. (Per the
		 * #92 discipline the two bases are described structurally rather than named here:
		 * this repository's hash gate scans comments, and a literal nobody ships any more
		 * should not be taught back into the file.)
		 *
		 * SCOPING IS NOT OPTIONAL: `_footerActions` is the one token in this family that
		 * other components also use (`Mbwy4a_footerActions` in dsh-client-ui-user-questions,
		 * `mAtvLq_footerActions` in the shell's corpus), so it is only ever addressed as a
		 * DESCENDANT of `_footArea`. Writing the bare suffix form there would strip the
		 * question card's own footer chrome — the issue-L1 shape (our rule painting someone
		 * else's surface). `_footArea` and `_settingsArea` each measure exactly one base per
		 * host, which `tests/host.sidefoot.test.cjs` pins rather than asserts.
		 */
		const SIDEBAR_FOOT_SELECTOR = "[class$=\"_footArea\"]";
		const SIDEBAR_SETTINGS_SELECTOR = "[class$=\"_footArea\"] [class$=\"_settingsArea\"]";
		const SIDEBAR_FOOTER_ACTIONS_SELECTOR = "[class$=\"_footArea\"] [class$=\"_footerActions\"]";
		// Issue #50 (user on dsh 0.1.5-rc.2): every host hash class in MATERIAL_CSS
		// (`uV2eYG_card`, `Mbwy4a_card`, …) had been re-rolled away by the time
		// 0.1.5 shipped — the composer glass rules matched NOTHING, so the
		// 输入框透明度 slider moved a var no rule consumed. Hashes can never be a
		// stable contract, so the glass rules now ALSO match our own attribute,
		// and JS marks the composer card by DOM shape (textarea anchor → nearest
		// rounded ancestor) instead of by class name. Old hosts keep working via
		// the hashes; on them the marker preferentially tags the SAME element the
		// hash rules hit, so the two selector families never double-paint.
		const COMPOSER_CARD_ATTR = "data-dsh-dream-skin-composer";
		/**
		 * Roadmap A1 (lower half, 10.13.0): the two surfaces the material frosting
		 * used to address by build hash are BOTH published with stable host
		 * attributes, measured on each channel's own shipped bytes
		 * (`tests/host.frosthooks.test.cjs`, which re-derives every claim below
		 * against the installed npm host and the shell's `app.asar`):
		 *   - the todo panel's root element carries `data-testid="todo-panel"`
		 *     (one occurrence per channel, on the same element as `<base>_root`);
		 *   - the queue dock stamps `data-queue-dock` on its wrapper, and the
		 *     element we frost is that wrapper's `<base>_panel` child.
		 * The panel half keeps the `_panel` SUFFIX inside the stamped dock on
		 * purpose: measured, `_panel` has 12 distinct bases on npm and 12 on the
		 * shell, so the bare suffix form would paint a dozen other modules'
		 * surfaces (the issue-L1 shape), and the hash form paints nobody on the
		 * shell. Scoped with a CHILD combinator — both measured hosts render the
		 * panel as the dock's direct child — it hits exactly the dock's own panel
		 * on both channels. Two failure modes are named on purpose: if a future
		 * host wraps the panel in another element the frost silently stops
		 * (mild, and the shape is measured, not assumed); if some other module's
		 * `_panel` were nested inside the dock, the child form keeps it out.
		 *
		 * These are not in `MATERIAL_SELECTOR_PROBES`: like the question and
		 * approval cards, both surfaces mount on demand (a todo list must exist,
		 * a message must be queued), so a startup probe could only ever report
		 * them missing — the same trap that kept the on-demand cards out of the
		 * pool. The proof burden sits on the static gate instead, which runs in
		 * CI against the corpora rather than waiting for someone to hit the case.
		 */
		const TODO_PANEL_SELECTOR = "[data-testid=\"todo-panel\"]";
		const QUEUE_DOCK_PANEL_SELECTOR = "[data-queue-dock] > [class$=\"_panel\"]";
		// Adversarial-review F6: only TRUE composer cards belong here. The user
		// question option card (`.Mbwy4a_card`) was mistakenly listed before —
		// its 1939 opaque no-bleed fill is a DELIBERATE readability fix, and any
		// [attr] glass rule that lands on it later in the sheet would punch a
		// transparent hole through that design. It must never be tagged.
		const COMPOSER_HASH_CARDS = ".uV2eYG_card";
		/**
		 * 10.5.0, read out of the host bundle actually installed on the machine this
		 * release was prepared against (dsh 0.2.0-rc.1, the generation issue #62
		 * reported). This block also CORRECTS a diagnosis written earlier in the same
		 * cycle and disproved by the blue-team pass: the question card's build hash was
		 * NOT re-rolled (`dsh-client-ui-user-questions` still ships `"card":
		 * "Mbwy4a_card"`, while `LVzXQa_card` belongs to a DIFFERENT component in that
		 * package, PlanReviewPanel), and the host's own card background
		 * `--dsw-specific-input-major` is opaque static (#fff light / #2c2c2e dark).
		 * "The rule matched nothing, so the conversation bled through" was therefore
		 * never the mechanism. What was actually wrong on these surfaces:
		 *   1. our own fill mixed the wallpaper-washed `--dsw-alias-bg-base`
		 *      (= rgba(base, canvasAlpha)), so the 壁纸不透明度 slider compounded into
		 *      the card and 「弹窗不透明度 100%」 still read translucent — fixed by the
		 *      opaque `--dsh-dream-skin-modal-base` (FILL SOURCE at the rule below);
		 *   2. the approval card and the plan-review card had NO rule at all, so both
		 *      kept the host's neutral grey whatever the skin or the slider said;
		 *   3. the question card was covered by a build hash and nothing else, which is
		 *      precisely the anchor class issue #50 forbids — the next host generation
		 *      CAN re-roll it, and the history of this very file shows how that reads
		 *      in hindsight.
		 *
		 * All three now anchor on stamps the HOST publishes for these surfaces:
		 *   questions — `<div data-question-key>` whose child `<section>` carries
		 *     `aria-labelledby="question-<key>-<index>"` (the id of its own <h2>);
		 *   approval  — `<div data-approval-key>`, whose only child `<div>` is the card;
		 *   plan      — `<div data-plan-review-key>`, whose only child `<section>` is
		 *     the card.
		 * Requiring both halves for questions keeps the selector from ever adopting an
		 * unrelated labelled element. The legacy question hash stays as the OR-branch
		 * for hosts predating those stamps; `.LVzXQa_card` deliberately does NOT join
		 * it — pinning a hash that belongs to another component than the one the old
		 * rule claimed would bake the misdiagnosis into the sheet.
		 */
		const QUESTION_CARD_SELECTOR = "[data-question-key] [aria-labelledby^=\"question-\"]";
		const APPROVAL_CARD_SELECTOR = "[data-approval-key] > div";
		const PLAN_CARD_SELECTOR = "[data-plan-review-key] > section";
		// Issue #50 round 3: on dsh 0.1.5-rc.2 (also what dsh-desktop pins) the
		// chat input is NOT a <textarea> at all — it is a Lexical contenteditable
		// div rendered with a stable data attribute (`data-composer-input`,
		// verified in @deepseek-ai/dsh-client-ui-conversation@0.1.5-rc.2). The
		// textarea-only anchor therefore never matched on those hosts and the
		// slider stayed dead regardless of retries. Anchor on the fingerprint
		// FIRST, then fall back to a plain textarea and a generic editable
		// textbox for other host generations.
		const COMPOSER_ANCHOR_SELECTOR = "[data-composer-input], textarea, [contenteditable='true'][role='textbox']";
		function isInDialog(el) {
			try { return el.closest('[role="dialog"]') !== null; } catch { return false; }
		}
		function findVisibleComposerAnchors() {
			if (typeof document.querySelectorAll !== "function") return [];
			try {
				const out = [];
				const list = document.querySelectorAll(COMPOSER_ANCHOR_SELECTOR);
				for (const el of list) {
					if (el.offsetWidth <= 0 || el.offsetHeight <= 0) continue;
					// Adversarial-review F1: the generic fallbacks (textarea /
					// contenteditable) would otherwise adopt ANY visible editable
					// element — e.g. an input inside a settings dialog — and the
					// glass rules would strip that surface's background. The chat
					// composer never lives inside a dialog, so exclude that subtree.
					if (isInDialog(el)) continue;
					out.push(el);
				}
				return out;
			} catch { return []; }
		}
		function nearestComposerCard(anchor) {
			let card = null;
			try { card = anchor.closest(COMPOSER_HASH_CARDS); } catch {}
			if (card !== null) return card;
			// Hashes gone (new host): climb to the nearest visibly rounded
			// ancestor — the composer card is the only rounded pane around
			// the chat input. Pass 1 wants a clear round (>=8px); pass 2
			// relaxes to >=4px for hosts that wrap the input in a flatter
			// card (dsh-desktop frame chrome).
			for (const min of [8, 4]) {
				let node = anchor.parentElement;
				for (let hops = 0; node !== null && hops < 6; hops += 1, node = node.parentElement) {
					let radius = 0;
					try {
						if (typeof getComputedStyle === "function") {
							// Adversarial-review F3: CSSOM reports percentage radii
							// verbatim ("50%"), and parseFloat would read that as
							// 50px — a pill-shaped ancestor would pass the ≥8px
							// gate. Percentage radii are decorative, reject them.
							const raw = String(getComputedStyle(node).borderTopLeftRadius || "");
							radius = raw.indexOf("%") !== -1 ? 0 : (parseFloat(raw) || 0);
						}
					} catch {}
					if (radius >= min) {
						// F3: first-hit-wins could adopt a huge rounded container
						// (sidebar pane, message column). The composer card hugs
						// the input's width — reject anything far wider.
						try {
							if (anchor.offsetWidth > 0 && node.offsetWidth > anchor.offsetWidth * 3) continue;
						} catch {}
						return node;
					}
				}
			}
			return null;
		}
		function markComposerCards() {
			try {
				const anchors = findVisibleComposerAnchors();
				let changed = false;
				for (const anchor of anchors) {
					const card = nearestComposerCard(anchor);
					if (card === null) continue;
					if (card.getAttribute(COMPOSER_CARD_ATTR) !== "1") {
						card.setAttribute(COMPOSER_CARD_ATTR, "1");
						changed = true;
					}
				}
				return changed;
			} catch { return false; }
		}
		let composerMarkerStarted = false;
		let composerMarkerDispose = null;
		function startComposerMarker() {
			if (composerMarkerStarted) return composerMarkerDispose;
			composerMarkerStarted = true;
			let marked = false;
			const run = () => { try { if (markComposerCards()) marked = true; } catch {} };
			run();
			const timers = [];
			// dsh-desktop mounts the conversation much later than the web host
			// (issue #50 follow-up): the first paint often has no textarea yet,
			// so a single mark-on-boot pass misses it. Poll cheaply until the
			// first successful mark, on top of the MutationObserver (which also
			// keeps re-marking after SPA re-renders discard the attribute).
			// Adversarial-review F4: the poll's job is to establish the FIRST
			// mark; stop as soon as anything is tagged (marked latches true and
			// is never reset) instead of idling out the full 30 tries.
			if (!marked && typeof setInterval === "function" && typeof clearInterval === "function") {
				let tries = 0;
				const timer = setInterval(() => {
					run();
					tries += 1;
					if (marked || tries > 30) { try { clearInterval(timer); } catch {} }
				}, 800);
				timers.push(timer);
			}
			if (typeof MutationObserver === "function") {
				try {
					let scheduled = false;
					const tick = () => { scheduled = false; run(); };
					// Adversarial-review F5: chat streaming mutates the DOM many
					// times a second; re-scanning on every mutation forces layout
					// (offsetWidth in the anchor filter) for no benefit. Only wake
					// when nodes were ADDED (a re-render that could carry a fresh,
					// untagged composer) — attribute tweaks and text streaming
					// cannot produce a new input.
					const mo = new MutationObserver((records) => {
						if (scheduled) return;
						let relevant = false;
						for (const r of records) {
							if (r.type === "childList" && r.addedNodes.length > 0) { relevant = true; break; }
						}
						if (!relevant) return;
						scheduled = true;
						if (typeof requestAnimationFrame === "function") {
							try { requestAnimationFrame(tick); } catch { setTimeout(tick, 100); }
						} else {
							setTimeout(tick, 100);
						}
					});
					// Observe documentElement, NOT body: the client bundle can be
					// injected before <body> parses (IIFE guard note at EOF), so
					// observing body throws there and the marker silently dies.
					mo.observe(document.documentElement, { childList: true, subtree: true });
					// Adversarial-review F4: the marker outlives the boot path —
					// hand back a teardown so the unload effect can stop polling
					// and disconnect the observer instead of leaking them.
					composerMarkerDispose = () => {
						for (const t of timers) { try { clearInterval(t); } catch {} }
						try { mo.disconnect(); } catch {}
					};
				} catch {}
			}
			return composerMarkerDispose;
		}
		/**
		 * Stop the composer marker and hand the page back to whoever boots next.
		 *
		 * The `composerMarkerStarted` latch is module-scope, exactly like the observer it guards, so
		 * clearing only the observer would leave the latch TRUE forever: the next generation's
		 * `startComposerMarker()` returns at its first line and the composer card is never tagged
		 * again in this page — after the first SPA re-render drops the attribute, the issue #50
		 * composer rules stop applying and never come back. That is a permanent loss from a
		 * one-time teardown, which is why both halves are reset here, together, BEFORE the disposer
		 * runs (a disposer that throws must not be able to leave the latch set either).
		 */
		function stopComposerMarker() {
			composerMarkerStarted = false;
			const dispose = composerMarkerDispose;
			composerMarkerDispose = null;
			if (typeof dispose !== "function") return;
			try { dispose(); } catch {}
		}
		/**
		 * The scheme our craft constants must be published for (issue #80).
		 *
		 * The source of truth is the ACTIVE THEME DEFINITION's own `colorScheme`
		 * — i.e. the skin the user selected — resolved through the same
		 * `rawActiveTheme` the wallpaper wash uses. Deliberately NOT the host's
		 * `body[data-ds-dark-theme]`: that attribute is written by the host's
		 * theme presenter, erased by its dispose(), and describes the HOST's
		 * scheme, which can differ from the plugin skin's (host `system` on a
		 * light OS + a dark skin). Our sheets answer "what material is this
		 * skin made of", so they must follow the skin.
		 *
		 * Unknown/unresolvable state degrades to `dark`, which is also the bare
		 * `html` fallback in the sheet — both halves of "unknown" agree.
		 */
		function schemeForContext(ctx, snapshot = null) {
			try {
				const current = snapshot
					|| (ctx && ctx.theme && typeof ctx.theme.getTheme === "function" ? ctx.theme.getTheme() : null);
				const active = current ? rawActiveTheme(current) : null;
				if (active && active.colorScheme === SCHEME_LIGHT) return SCHEME_LIGHT;
			} catch {}
			return SCHEME_DARK;
		}

		/**
		 * Publish `schemeForContext(ctx)` on <html>.
		 *
		 * Must be called in the SAME TICK as the stylesheet that reads it —
		 * ensureMaterialStyle() does exactly that. Stamping only on skin switch
		 * would leave a fresh window on every boot/theme-layer remount, i.e. we
		 * would have traded "follows the host attribute it cannot rely on" for
		 * "follows our own attribute, late".
		 */
		function applySchemeAttr(ctx, snapshot = null) {
			const scheme = schemeForContext(ctx, snapshot);
			try {
				if (document && document.documentElement) document.documentElement.setAttribute(SCHEME_ATTR, scheme);
			} catch {
				// document null in a headless eval — the bare `html` dark
				// fallback still applies, which is the same as this branch.
			}
			return scheme;
		}

		const SELECT_SHEET_ID = "dsh-dream-skin-select";

		/**
		 * m06923 + m07060 (user): the 背景形式 dropdown — centred options, a button whose label
		 * and arrow share one centre line, a list that only ever opens downwards, and chrome that
		 * matches the panel around it.
		 *
		 * A native <select> hands its list to the platform menu, which ignores text-align on
		 * <option> — measured live, not assumed. Two things are needed and both only work from a
		 * stylesheet: `appearance: base-select` on the select AND on ::picker(select) makes
		 * Chromium draw the list from the DOM, and the option is then a flex box whose empty
		 * ::checkmark column shoves the label right (measured 25px left / 10px right without it,
		 * 18/18 with it). `content: none` drops that column; justify-content centres what is
		 * left. A browser that does not know base-select ignores every rule here and keeps the
		 * native list — exactly the old behaviour.
		 *
		 * The button line is the same flex idiom rather than a nudge: the control is 32px tall and
		 * inherits a 1.5 line box, so the label used to sit on the baseline of a taller box and the
		 * UA ::picker-icon carried a block-start margin of its own. align-items centres both, and
		 * resetting that margin keeps the arrow on the label's centre line.
		 *
		 * The list has to keep the anchor the UA already gave it. ::picker(select) ships as a
		 * top-layer popover with `position: fixed; inset: 0` and an implicit anchor of the select;
		 * declaring `position: absolute` here silently trades that anchor for the nearest positioned
		 * ancestor. Measured in Edge 143: with `position: absolute; inset: auto` the first option
		 * landed at y = -194 while the button sat at y = 383 (577px above it); with the UA position
		 * left alone and only `position-area` added, the list opens 8px under the button with the two
		 * left edges 4px apart (its own padding). `position-area` pins the placement and
		 * `position-try-fallbacks: none` refuses the flip upward. Border/background/radius come from
		 * the same --dsw-alias tokens as every other surface, so the list reads as part of the panel
		 * instead of an OS menu.
		 *
		 * m01584 (user): the shell has to sit CENTRED on the button, not flush with its left
		 * edge. `bottom span-right` spans the shell from the anchor's inline-start, so a list wider
		 * than the button grows to the right only; `bottom center` centres it on the anchor's centre.
		 * Measured in Edge 143 with the select forced to 40px so the list (85px) had room to hang
		 * over: `span-right` kept the shell at the button's left edge (x 642, centres 662/684),
		 * `bottom center` put it at x 619 with both centres on 662 — the list now overhangs equally
		 * on both sides, which is what "centred on the button" means for a short control.
		 *
		 * m01852 (user): the list sizes to its own labels, it does NOT inherit the button's width.
		 * Chrome's UA sheet floors the popover at `min-inline-size: anchor-size(self-inline)`, so a
		 * narrow control squeezed every option to its own box; `min-inline-size: max-content` drops
		 * that floor and lets the list take the width its widest label needs, while `bottom center`
		 * keeps it centred over the button.
		 */
		const SELECT_CSS = "select[data-dream-skin-select], select[data-dream-skin-select]::picker(select) { appearance: base-select; }" +
			"select[data-dream-skin-select] { display: inline-flex; align-items: center; justify-content: center; gap: 6px; line-height: 1; }" +
			"select[data-dream-skin-select]::picker-icon { margin: 0; flex: none; align-self: center; color: var(--dsw-alias-label-secondary); }" +
			"select[data-dream-skin-select]::picker(select) { position-area: bottom center; position-try-fallbacks: none; min-inline-size: max-content; margin-block: 4px 0; padding: 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsh-dream-skin-select-shadow); }" +
			"select[data-dream-skin-select] option { display: flex; align-items: center; justify-content: center; padding: 6px 12px; border-radius: 6px; color: var(--dsw-alias-label-primary); }" +
			"select[data-dream-skin-select] option::checkmark { content: none; }" +
			// m01584 (user): hover must read as a light GREY, not the panel's own white. bg-layer-3 IS
			// `#fff` in the light scheme, so the old rule painted the row the same colour as the shell
			// under it and the highlight all but vanished. The host's interactive tints are made for
			// exactly this: a few percent of the palette's ink laid OVER the shell, so the row darkens
			// in light, lightens in dark, and follows whichever skin is live (the skins retint these
			// two tokens). `background-image` layers the tint instead of REPLACING the fill the way a
			// `background` shorthand would — same idiom as the sidebar guide capsule above.
			// `background-color: transparent` is part of the rule on purpose: it drops whatever fill the UA
			// paints for a hovered/checked option, so the tint below is the ONLY paint and the two states
			// cannot end up as a UA highlight with our tint on top.
			"select[data-dream-skin-select] option:hover, select[data-dream-skin-select] option:focus-visible { background-color: transparent; background-image: linear-gradient(var(--dsw-alias-interactive-bg-hover), var(--dsw-alias-interactive-bg-hover)); }" +
			"select[data-dream-skin-select] option:checked { background-color: transparent; background-image: linear-gradient(var(--dsw-alias-interactive-bg-active), var(--dsw-alias-interactive-bg-active)); font-weight: 600; }";

		/** Adopt by id, style elements only — the rule the material sheet follows. */
		function ensureSelectStyle() {
			let el = null;
			try {
				if (typeof document.getElementById === "function") {
					el = document.getElementById(SELECT_SHEET_ID);
					if (el !== null && String(el.tagName || "STYLE").toUpperCase() !== "STYLE") el = null;
				}
			} catch { el = null; }
			if (el === null) {
				el = document.createElement("style");
				el.id = SELECT_SHEET_ID;
				(document.head || document.body).appendChild(el);
			}
			el.textContent = SELECT_CSS;
			return el;
		}
		function ensureMaterialStyle(ctx) {
			// Issue #80: the scheme attribute is stamped HERE, synchronously, on
			// every entry — including the early return below, so a re-entry that
			// reuses the cached node still republishes the scheme. The sheet that
			// reads it is written further down in this same tick, so there is no
			// window in which the light override can be judged against a stale
			// attribute (the failure mode the old host-attribute binding had).
			applySchemeAttr(ctx);
			if (materialStyleEl !== null && document.head.contains(materialStyleEl)) return materialStyleEl;
			const parts = [
				// Interaction styles for our own Range; its geometry lives with the component.
				".dsh-dream-skin-range-fill { transition: width 160ms cubic-bezier(0.16, 1, 0.3, 1); }",
				".dsh-dream-skin-range-thumb { transition: left 160ms cubic-bezier(0.16, 1, 0.3, 1), transform 160ms ease; }",
				".dsh-dream-skin-range:is(:hover, :focus-within) .dsh-dream-skin-range-thumb { transform: translate(-50%, -50%) scale(1.1); }",
				".dsh-dream-skin-range:has(input:focus-visible) .dsh-dream-skin-range-thumb { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 4px; }",
				".dsh-dream-skin-range[data-dragging] :is(.dsh-dream-skin-range-fill, .dsh-dream-skin-range-thumb) { transition: none; }",
				".dsh-dream-skin-range:has(input:active) .dsh-dream-skin-range-thumb { transform: translate(-50%, -50%) scale(1.2); }",
				"@media (prefers-reduced-motion: reduce) { .dsh-dream-skin-range * { transition: none !important; } }",
				// Temporary wallpaper adjustment (PR #126): while a wallpaper slider
				// is dragged, the settings dialog is reduced to the slider's own row.
				// `visibility` rather than `display` so the hidden panel keeps its box
				// and the in-flight pointer capture keeps working — a re-layout mid-drag
				// would slide the track out from under the finger. `!important` because
				// every one of these surfaces is painted by HOST css, not by us; the
				// attributes are ours, so nothing else can be caught by these selectors.
				'[data-dsh-dream-skin-wallpaper-preview="root"] *, [data-dsh-dream-skin-wallpaper-preview="root"]::before, [data-dsh-dream-skin-wallpaper-preview="root"]::after, [data-dsh-dream-skin-wallpaper-preview="root"] *::before, [data-dsh-dream-skin-wallpaper-preview="root"] *::after { visibility: hidden !important; }',
				'[data-dsh-dream-skin-wallpaper-preview="root"], [data-dsh-dream-skin-wallpaper-preview="path"] {',
				"  visibility: visible !important;",
				"  background: transparent !important;",
				"  border-color: transparent !important;",
				"  box-shadow: none !important;",
				"  -webkit-backdrop-filter: none !important;",
				"  backdrop-filter: none !important;",
				"}",
				'[data-dsh-dream-skin-wallpaper-preview="row"], [data-dsh-dream-skin-wallpaper-preview="row"] * { visibility: visible !important; }',
				'[data-dsh-dream-skin-wallpaper-preview="row"] {',
				"  background: var(--dsw-alias-bg-layer-2) !important;",
				"  box-shadow: 0 0 0 8px var(--dsw-alias-bg-layer-2) !important;",
				"  border-radius: 4px;",
				"}",
				// --- Liquid-glass craft constants, per scheme -------------------
				// Dark first: bare `html` IS the fallback (see GLASS_RIM_VAR) —
				// if the attribute below is ever missing, dark users see no
				// change instead of light constants over a dark canvas.
				"html {",
				"  " + GLASS_RIM_VAR + ": inset 0 0 0 1px rgba(255,255,255,0.14), inset 0 1px 0 0 rgba(255,255,255,0.18), inset 0 -1px 0 0 rgba(255,255,255,0.08);",
				"  " + GLASS_SHEEN_VAR + ": linear-gradient(135deg, rgba(255,255,255,0.10), rgba(255,255,255,0.03) 30%, rgba(255,255,255,0.01) 55%, rgba(255,255,255,0.04) 100%);",
				"  " + GLASS_SHEEN_BLEND_VAR + ": screen;",
				"  " + GLASS_EDGE_VAR + ": rgba(255,255,255,0.12);",
				"  " + SELECT_SHADOW_VAR + ": 0 10px 28px rgba(0, 0, 0, 0.55);",
				"}",
				// Light: the same material read on paper. A white rim over a
				// .95-L canvas is invisible, so the edge becomes a bright top
				// catch light plus a barely-there dark bottom — the classic
				// light-glass edge — and `screen` (which would bleach the pane)
				// is swapped for plain alpha so the glint reads as a highlight.
				// Hung off our OWN root attribute (issue #80), stamped by
				// applySchemeAttr() in the same tick as this sheet.
				"html[" + SCHEME_ATTR + '="' + SCHEME_LIGHT + '"] {',
				"  " + GLASS_RIM_VAR + ": inset 0 0 0 1px rgba(255,255,255,0.55), inset 0 1px 0 0 rgba(255,255,255,0.70), inset 0 -1px 0 0 rgba(15,23,42,0.06);",
				"  " + GLASS_SHEEN_VAR + ": linear-gradient(135deg, rgba(255,255,255,0.55), rgba(255,255,255,0.10) 30%, rgba(255,255,255,0.02) 55%, rgba(255,255,255,0.16) 100%);",
				"  " + GLASS_SHEEN_BLEND_VAR + ": normal;",
				"  " + GLASS_EDGE_VAR + ": rgba(15,23,42,0.10);",
				"  " + SELECT_SHADOW_VAR + ": 0 10px 24px rgba(15, 23, 42, 0.16);",
				"}",
				"@supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px))) {",
				"  .bqrRRG_card {",
				"    -webkit-backdrop-filter: blur(24px) saturate(150%);",
				"    backdrop-filter: blur(24px) saturate(150%);",
				"  }",
				"  " + TODO_PANEL_SELECTOR + ", " + QUEUE_DOCK_PANEL_SELECTOR + ", .lXshSW_root, ._7yHdaG_panel {",
				"    -webkit-backdrop-filter: blur(20px) saturate(140%);",
				"    backdrop-filter: blur(20px) saturate(140%);",
				"  }",
				"}",
				// A second rule (always applied, not @supports-gated) used to give the
				// composer root a bottom-scrim so a scrolled-up message / "turn N"
				// monitor row never shows through under the input. That scrim was a
				// full-rectangle gradient over the WIDER `.uV2eYG_root` (which is
				// wider than the rounded `.uV2eYG_card`), so on skins with a
				// wallpaper it painted a big sharp-cornered rectangle behind and
				// around the rounded input — the "外层尖角框" users disliked. The
				// composer card already carries its own translucent glass fill +
				// backdrop blur, so the frame is dropped: the root is now fully
				// transparent and only the rounded card reads. Readability is kept
				// by the card's own fill; nothing sharp frames the input anymore.
				// 10.13.0 measures this branch: NEITHER channel's composer root declares
				// a `background` today (npm `.uV2eYG_root` = padding/flex only; the
				// shell's `GRgSLq_root` likewise), so the hash half clears nothing on
				// either measurable host and the marker half is what actually carries the
				// rule. It stays as the legacy OR-branch for the `0.1.x` line, whose
				// bytes this repository cannot read — see `CHANNEL_DIVERGENT_GROUPS`.
				".uV2eYG_root, [" + COMPOSER_CARD_ATTR + "] {",
				"  background: transparent;",
				"}",
				// --- Right file panel consistency (issue: left rail vs right panel) ---
				// The left sidebar reads the skin's `--dsw-specific-sidebar-fill`
				// (a translucent dark tint that matches the wallpaper wash), but the
				// right file panel (`nArs4W_panel`) fell back to DSH's default
				// near-white translucent fill, so the two halves rendered with
				// totally different tints. Give the right panel the very same
				// sidebar fill and a matching hairline so both sides look uniform.
				".nArs4W_panel {",
				"  background: var(--dsw-specific-sidebar-fill) !important;",
				"  border-left-color: var(--dsw-alias-border-l2);",
				"}",
				// The white default show-through can leak on nested panes that carry
				// their own translucent white; force them to inherit the sidebar fill.
				".nArs4W_pane, .nArs4W_paneContent, .nArs4W_workbench, .nArs4W_explorerBody {",
				"  background: transparent;",
				"}",
				// --- Right sidebar (dockkit): a sidebar surface that behaves like one ---
				// 1) Docked right panel. The host paints the docked tab host and the empty
				//    host with `--dsw-alias-bg-base` (the CANVAS wash), so the 侧边栏透明度
				//    slider — which drives `--dsw-specific-sidebar-fill` — never reached it:
				//    the panel stayed see-through at every value. Painting the two dockkit
				//    surfaces with the sidebar fill makes it behave like the left column and
				//    the title strip (same token, same slider). Not wash-gated on purpose:
				//    the panel is a sidebar surface with or without a wallpaper. Both
				//    selectors are scoped through `[data-sidebar-right-panel]`: dockkit is a
				//    shared primitive (a second dock column, or a future centre-column dock)
				//    and those hosts were never measured against a sidebar fill.
				// 2) Fullscreen right panel. It covers the centre column and the canvas wash
				//    is translucent, so the conversation showed through it. While a wash is
				//    live the fullscreen surface goes OPAQUE in the same colour
				//    (`--dsh-dream-skin-composer-base` is this plugin's opaque base colour;
				//    layer-1 is the fallback for the pre-wash interval).
				// 3) Guide capsule hover. `ui-sidebar-right`'s guide entry is
				//    `background: var(--dsw-alias-bg-layer-1)` and its :hover REPLACES that
				//    with the translucent `--dsw-alias-interactive-bg-hover`, so over a
				//    wallpaper the capsule lost its fill (it read as transparent) while the
				//    terminal guide beside it OVERLAYS the same tint on its own fill. Same
				//    token, two behaviours: keep the fill and layer the tint, like the
				//    terminal one. `[data-sidebar-right-guide-entry]` is the host's own
				//    stable stamp on that button (GuideBody writes it with the kind), and the
				//    terminal capsule carries the same stamp while already overlaying its own
				//    tint through a ghost button, so kind=terminal is excluded here.
				"[data-sidebar-right-panel] [data-dockkit-host=dock] > section,",
				"[data-sidebar-right-panel] [data-dockkit-empty] {",
				"  background-color: var(--dsw-specific-sidebar-fill) !important;",
				"}",
				"html[data-dsh-dream-skin-wash] [data-sidebar-right-panel=fullscreen] [data-dockkit-host=dock] > section,",
				"html[data-dsh-dream-skin-wash] [data-sidebar-right-panel=fullscreen] [data-dockkit-empty] {",
				"  background-color: var(--dsh-dream-skin-composer-base, var(--dsw-alias-bg-layer-1)) !important;",
				"}",
				"[data-sidebar-right-guide-entry]:not([data-sidebar-right-guide-entry=terminal]):hover {",
				"  background-color: var(--dsw-alias-bg-layer-1) !important;",
				"  background-image: linear-gradient(var(--dsw-alias-interactive-bg-hover), var(--dsw-alias-interactive-bg-hover)) !important;",
				"}",
				// The `--dsw-specific-menu` / `--dsw-alias-bg-overlay` surfaces are now
				// driven by the popup-opacity override layer (applyModalOverlay) so the
				// user-adjustable「弹窗不透明度」slider actually tunes menu / popover /
				// dialog translucency — left per-skin otherwise.
				// --- Left sidebar foot/settings consistency (issue: settings area) ---
				// The workspace list region (the sidebar's `…_regionArea` block) overhangs to the
				// column's left/right edges (margin-left:-4px / margin-right:-12px),
				// but the footer/settings region was a plain `width:100%` box stuck
				// at the inner padding, so it sat ~4px inset left and ~12px inset
				// right. At the seam between the scrolling list and the footer that
				// difference made a visible vertical step that read as a "断裂" —
				// the two planes looked misaligned/detached. Align the footer to the
				// exact same span as the list so the whole left column is one
				// continuous plane.
				SIDEBAR_FOOT_SELECTOR + ", " + SIDEBAR_SETTINGS_SELECTOR + ", " + SIDEBAR_FOOTER_ACTIONS_SELECTOR + " {",
				"  width: auto;",
				"  margin-right: calc(-1 * var(--dsh-sidebar-inline-padding, 12px));",
				"  margin-left: -4px;",
				"  padding-right: var(--dsh-sidebar-inline-padding, 12px);",
				"  padding-left: 4px;",
				"}",
				// Force a single uniform fill across the whole sidebar and remove any
				// leftover erase-band / divider right at the list-footer boundary.
				SIDEBAR_FOOT_SELECTOR + ", " + SIDEBAR_SETTINGS_SELECTOR + ", " + SIDEBAR_FOOTER_ACTIONS_SELECTOR + " {",
				"  background: transparent;",
				"  box-shadow: none;",
				"  border: none;",
				"}",
				// The conversation list ends with a fade so the left column does not hard
				// cut against the footer. Under a wallpaper wash that is the wrong effect:
				// the host paints the sidebar column with the translucent
				// `--dsw-specific-sidebar-fill`, and the fade paints a SECOND layer of the
				// same token (transparent → fill, 24px, inset from the right edge), so the
				// band reads as a lighter strip with a hard vertical end — issue #97.
				// Without a wash the column's own fill is opaque, the band is invisible and
				// the fade is doing its job, so the neutralisation is wash-gated.
				//
				// ANCHOR (the discipline issues #50 / #92 established): the element is
				// `<span class="<hash>_fade">` with that ONE class token, and the hash
				// re-rolls per build. Measured on the two hosts this release ships against:
				// npm 0.2.0-rc.1 uses `bhn1Oq_fade` (dsh-client-ui-workspace), the desktop
				// app.asar uses `_9lTDKa_fade`, and the legacy selector in the group below
				// names `qDHVXG_fade` — which measures 0 hits on BOTH, which is what
				// scripts/data/dead-hashes.cjs records. What is NOT claimed here: that the
				// legacy hash never worked anywhere. It has been in this sheet since 0.4.2
				// (`4ad4e29`), and the 0.1.x line the README still supports is a corpus this
				// repository does not have — that half is an assumption, not a measurement.
				// `[class$="_fade"]` is the hash-free form of the same anchor and is what
				// does the work now; the legacy hash stays as a second selector in the SAME
				// wash-gated group rather than as a rule of its own, so the 0.1.x line keeps
				// its fix without a wallpaper-less profile losing the host fade. No fade in
				// this sheet may be anchored on a hash alone any more — `wash-fade-neutralised`
				// in scripts/craft-audit.cjs grades EVERY `_fade`-shaped rule, hash form
				// included, which is the hole issue #97 hid in for four releases.
				// The chat package's `*_fadeTop` / `*_fadeBottom` scroll hooks are NOT hit:
				// different class tokens, and those mask rather than paint. Both paths are
				// neutralised here anyway — whichever mechanism a future host picks for an
				// element it names `_fade`, the wash state ends up with no band.
				"html[" + WASH_ACTIVE_ATTR + "] " + SESSION_FADE_SELECTOR + ",",
				"html[" + WASH_ACTIVE_ATTR + "] .qDHVXG_fade {",
				"  background: transparent;",
				"  -webkit-mask-image: none;",
				"  mask-image: none;",
				"}",
				// The question card, the approval card and the plan-review card are the three
				// "read this, then decide" surfaces that sit over the chat. ONE rule covers all
				// three families plus the legacy hash, so they cannot drift apart from each
				// other or from this sheet.
				//
				// FILL SOURCE: the mix uses the OPAQUE `--dsh-dream-skin-modal-base`, never the
				// wallpaper-washed `--dsw-alias-bg-base`. The washed token is
				// rgba(base, canvasAlpha), so mixing it at the slider weight COMPOUNDS the two
				// alphas — dragging 壁纸不透明度 silently thinned these cards and at a strong
				// wash 「弹窗不透明度 100%」 was still translucent. The opaque token carries no
				// alpha, so the popup slider alone decides the fill weight; without a wallpaper
				// the token is unpublished and the fallback (the plain skin hex) is opaque anyway.
				//
				// The weight itself is user-adjustable (Settings → 外观 → 弹窗不透明度) and
				// arrives through MODAL_FILL_VAR. Lower = more see-through, higher = nearly solid.
				//
				// backdrop-filter here is RECORDED RISK, not a containment proof: the 10.5.0
				// review FALSIFIED the earlier claim that these cards "contain nothing fixed".
				// The card packages themselves still render only Button / Icon* / MarkdownText
				// / StateDot, and the fixed-position primitives of dsh-client-ui-primitives
				// (Tooltip, Menu, MenuSurface, HoverCard, Modal, Toast, ImageLightbox — 7
				// modules with `position:fixed`) leave via `createPortal(…, document.body)`.
				// But BOTH cards are SLOT HOSTS: user-questions renders
				// `conversation.plan-review.actions`, approval renders
				// `conversation.approval.detail`, and the host's slot catalogue
				// (cordis-client-runner) lists the latter as a third-party injection point —
				// any plugin can mount ARBITRARY content, fixed surfaces included, inside this
				// subtree, where our filter would re-anchor it (the composer bug's failure
				// mode). The blur is kept as a visual, reversible trade-off, NOT as a
				// proven-containment fact; offline tests cannot see the injected shapes, so
				// the risk stands as recorded here.
				//
				// The plain token line first is the no-`color-mix()` fallback. Such a webview drops
				// only the color-mix declaration and keeps THIS one, so it has to resolve to something
				// the user can read: the OPAQUE modal base whenever a wallpaper wash publishes it,
				// otherwise the overlay token `--dsw-alias-bg-overlay` — which on a live plugin is
				// driven by OUR OWN applyModalOverlay to rgba(base, popup-slider alpha): factory seed
				// 0.6, measured live rgba(18, 16, 26, 0.5) at a 50% slider; where our layer is
				// inactive it carries what the active shipped theme wrote for it (0.86 on the dark
				// themes, 0.55 on the rose light pair, opaque #ffffff on the two bright pairs).
				// At the factory seed this degrades to a 60% soft skin panel — not a transparent
				// hole, but NOT an opaque fill either: do not describe it as one. (10.5.0 audit T4
				// corrected the earlier "0.94 at the factory defaults": 0.94 is only the JS default
				// when NO value is stored — and the `94%` fallback inside the mix line — never this
				// token's actual value.)
				QUESTION_CARD_SELECTOR + ",",
				APPROVAL_CARD_SELECTOR + ",",
				PLAN_CARD_SELECTOR + ",",
				// Legacy hash branch — hosts older than the stamps above (pre-0.2.x).
				".Mbwy4a_card {",
				"  background: var(--dsh-dream-skin-modal-base, var(--dsw-alias-bg-overlay));",
				"  background: color-mix(in srgb, var(--dsh-dream-skin-modal-base, var(--dsw-alias-bg-base)) var(" + MODAL_FILL_VAR + ", 94%), transparent);",
				// Same ONE blur knob as the composer ::before — every glass surface
				// moves in lock step (user review round 2, 举一反三). Tone tail
				// comes from the material chip (GLASS_TONE_VAR, round 5).
				"  -webkit-backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) var(" + GLASS_TONE_VAR + ", " + MATERIAL_PRESETS[0].tone + ");",
				"  backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) var(" + GLASS_TONE_VAR + ", " + MATERIAL_PRESETS[0].tone + ");",
				"}",
				// Plugin-manager page (issue #130) — rework of the 10.30.1 attempt.
				// Measured against the official
				// @deepseek-ai/dsh-client-ui-plugin-manager@0.2.1-rc.5 bundle: the
				// surfaces that actually paint are hashed classes, and each one reads
				// `background: var(--dsw-alias-bg-layer-N)` — guide=layer-1,
				// registry + registryToggle=layer-2, registryCustomField, attemptBadge,
				// approvalList code and the [type=text] inputs=layer-3. The
				// `data-plugin-group / -rows / -detail / -item-detail` anchors 10.30.1
				// painted carry NO background of their own, so that change both covered
				// layout containers that should stay clear and missed every surface a
				// reader was looking at — which is exactly the two things the reporter
				// wrote back ("引用了弹窗的透明度参数", "没有做到全覆盖").
				// Overriding the three tokens on the page root instead reaches every
				// surface that paints with them, present and future, and keeps each
				// skin's own hue: only the alpha moves, and it follows the wallpaper
				// slider (PAGE_FILL_VAR), not the popup slider.
				// The host defines and overrides the palette on <body>, not <html>.
				// Capture there, above both page roots, so the inherited source is the
				// active palette and redefining the layer on a child cannot form a cycle.
				"html[" + WASH_ACTIVE_ATTR + "] body {",
				"  --dsh-dream-skin-layer-src-1: var(--dsw-alias-bg-layer-1);",
				"  --dsh-dream-skin-layer-src-2: var(--dsw-alias-bg-layer-2);",
				"  --dsh-dream-skin-layer-src-3: var(--dsw-alias-bg-layer-3);",
				"}",
				// The registry panel is portaled out of the page (createPortal, rooted at
				// [data-install-registry]), so it inherits nothing from the page root and
				// needs the same override on its own — this is the surface 10.30.1 never
				// reached at all.
				"html[" + WASH_ACTIVE_ATTR + "] [data-plugin-panel],",
				"html[" + WASH_ACTIVE_ATTR + "] [data-install-registry] {",
				"  --dsw-alias-bg-layer-1: color-mix(in srgb, var(--dsh-dream-skin-layer-src-1) var(" + PAGE_FILL_VAR + ", 92%), transparent);",
				"  --dsw-alias-bg-layer-2: color-mix(in srgb, var(--dsh-dream-skin-layer-src-2) var(" + PAGE_FILL_VAR + ", 92%), transparent);",
				"  --dsw-alias-bg-layer-3: color-mix(in srgb, var(--dsh-dream-skin-layer-src-3) var(" + PAGE_FILL_VAR + ", 92%), transparent);",
				"}",
				// The page root itself is layout-only: clear any inherited paint under a
				// wash so the wallpaper canvas shows through it. Without a wash the host
				// canvas stands untouched.
				"html[" + WASH_ACTIVE_ATTR + "] [data-plugin-panel] {",
				"  background-color: transparent !important;",
				"}",
				// --- Composer (chat input) glass: REAL frosted glass via a ::before
				// isolation layer (catppuccin's technique). The old approach only
				// tinted the card fill — the wallpaper bled straight through and the
				// slider looked like "color got a bit darker", never like glass.
				// The pseudo-element is NOT an ancestor of the card's content, so
				// its backdrop-filter blurs the backdrop behind the input WITHOUT
				// becoming the containing block for the fixed-positioned stop/send
				// Tooltips (the reason blur was forbidden on this card before) —
				// they keep the viewport containing block and are never trapped.
				// isolation:isolate makes the CARD a stacking context so the
				// z-index:-1 ::before paints BETWEEN the card's own background and
				// its content — without it a negative-z child slides UNDER the
				// card background (opaque on ivory/rose skins) and the glass would
				// be invisible there (blue-team D2).
				// User review round 3: the card's own opaque token background sat
				// UNDER the glass layer and blocked the wallpaper entirely — the
				// glass then only tinted that flat token color, so the fill slider
				// looked like "slightly darker/lighter gray" and never changed the
				// see-through. Inside @supports (where the ::before recipe is
				// guaranteed to render) the card body goes TRANSPARENT so the glass
				// layer faces the wallpaper directly; unsupported webviews keep the
				// token fill as the whole fallback.
				// Recipe (wallpaper-engine's chain): blur from the material knob +
				// saturate to keep the glass alive + brightness lift for the frost.
				// The fill sits on the pseudo too, so fill + blur move together.
				// Fallback FIRST (token fill — keeps no-color-mix webviews legible),
				// then the @supports block transparents the card body where the
				// ::before glass recipe is guaranteed to render. The gate requires
				// BOTH color-mix AND backdrop-filter (blue-team B7): a webview with
				// color-mix but blur force-disabled would otherwise get a transparent
				// card with no frost — near-naked input on the wallpaper.
				// Issue #50: every selector below matches EITHER the legacy hash
				// class (old hosts) OR our own DOM-shape attribute (hosts ≥0.1.5,
				// where the hashes were re-rolled) — see markComposerCard().
				".uV2eYG_card, [" + COMPOSER_CARD_ATTR + "] {",
				"  background: var(--dsw-specific-input-major);",
				"  position: relative;",
				"  isolation: isolate;",
				"}",
				"@supports ((background: color-mix(in srgb, red 50%, transparent)) and (backdrop-filter: blur(1px))) {",
				"  .uV2eYG_card,",
				"  [" + COMPOSER_CARD_ATTR + "] {",
				"    background: transparent;",
				"  }",
				"}",
				".uV2eYG_card::before,",
				"[" + COMPOSER_CARD_ATTR + "]::before {",
				"  content: '';",
				"  position: absolute;",
				"  inset: 0;",
				"  border-radius: inherit;",
				// Fill from the OPAQUE composer-base token (NOT the alpha-washed
				// --dsw-alias-bg-base) so the fill weight is the composer slider's
				// alone and the wallpaper slider can't thin it behind the user's
				// back (blue-team B1). The washed token stays as the fallback for
				// hosts that don't set the opaque one.
				// Issue #67 follow-up: the material fillScale multiply is GONE —
				// applyComposerOpacity() now publishes the material-remapped
				// effective weight (liquid: 15% floor at the transparent end,
				// 100% at the solid end; frosted: the raw weight), so the slider's
				// leftmost position truly boards up the glass.
				"  background: color-mix(in srgb, var(" + GLASS_TINT_VAR + ", var(--dsh-dream-skin-composer-base, var(--dsw-alias-bg-base))) var(" + COMPOSER_FILL_VAR + ", 85%), transparent);",
				"  -webkit-backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) var(" + GLASS_TONE_VAR + ", " + MATERIAL_PRESETS[0].tone + ");",
				"  backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) var(" + GLASS_TONE_VAR + ", " + MATERIAL_PRESETS[0].tone + ");",
				"  z-index: -1;",
				"  pointer-events: none;",
				"}",
				// ── The "/" trigger menu paints NO surface of its own (issue #124) ──
				// Measured in the host bytes of both channels — the locally installed
				// `dsh-client-ui-input-trigger@0.2.0-rc.1` and the same package
				// `@0.2.1-rc.3` pulled from npm: the menu element's class carries only
				// layout (`position:absolute; bottom:calc(100% + 4px); overflow:hidden`)
				// and the slot it renders into (`[data-composer-overlay]`,
				// `height:0; position:absolute`) has no background either. Against an
				// opaque host theme the composer card behind it hides that hole; our
				// composer is glass, so the chat text showed THROUGH the command list.
				//
				// The repair paints that slot's children from the POPUP channel
				// (`--dsw-specific-menu`, the token the 弹窗透明度 slider already drives),
				// with the host's own menu blur as the fallback — so the slider finally
				// has something to move, and the list reads as a surface instead of a
				// hole. Low power drops the blur globally and floors that channel (see
				// MENU_LOWPOWER_FLOOR), so the popup stays readable there too.
				"[data-composer-overlay] > * {",
				"  background: var(" + POPUP_FILL_VAR + ", rgba(30, 28, 34, 0.92));",
				"  -webkit-backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) saturate(1.5);",
				"  backdrop-filter: blur(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px)) saturate(1.5);",
				"}",
				// Liquid-glass edge catch light (round-7, tuned round-8 per user:
				// "太重了" — thinner, lighter, fainter). A hairline rim now:
				// 0.5px-ish via low-alpha 1px + barely-there top/bottom accents.
				'html[data-dsh-material="liquid"] .uV2eYG_card::before,',
				'html[data-dsh-material="liquid"] [' + COMPOSER_CARD_ATTR + ']::before {',
				"  box-shadow: var(" + GLASS_RIM_VAR + ");",
				"}",
				// Sheen layer (round-9, halved again round-14): the user still read
				// the pane as "too white" — the sweep is now a bare glint (0.10
				// peak); the glass read must come from the refraction, not light.
				'html[data-dsh-material="liquid"] .uV2eYG_card::after,',
				'html[data-dsh-material="liquid"] [' + COMPOSER_CARD_ATTR + ']::after {',
				"  content: '';",
				"  position: absolute;",
				"  inset: 0;",
				"  border-radius: inherit;",
				"  pointer-events: none;",
				"  background: var(" + GLASS_SHEEN_VAR + ");",
				"  mix-blend-mode: var(" + GLASS_SHEEN_BLEND_VAR + ");",
				"}",
				// Round-17 (user screenshots round-16): the wallpaper-replica +
				// filter:url() experiment is REMOVED — it erased the DOM text
				// behind the pane (a replica can only paint the wallpaper, not
				// the chat flowing under it) and broke background-attachment:
				// fixed alignment (element filter kills fixed attachment).
				// Liquid glass is real backdrop-filter again: the text behind
				// shows through FOGGED (never erased), and the wallpaper's own
				// blur is part of the sampled backdrop, so the two blurs stack
				// naturally. "Refraction" reads as glass THICKNESS: the composer
				// slider adds blur on top of the thin base (0px at max
				// transparency → +24px at max opacity). GLASS_BLUR_VAR arrives
				// ALREADY material-scaled (applyMaterialBlur ×0.25 on liquid,
				// blue-team B3: this rule must not halve it again).
				'html[data-dsh-material="liquid"] .uV2eYG_card::before,',
				'html[data-dsh-material="liquid"] [' + COMPOSER_CARD_ATTR + ']::before {',
				"  -webkit-backdrop-filter: blur(calc(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px) + var(" + LIQUID_THICKNESS_VAR + ", 20px))) saturate(1.8) contrast(1.04) brightness(1.02);",
				"  backdrop-filter: blur(calc(var(" + GLASS_BLUR_VAR + ", " + DEFAULT_GLASS_BLUR + "px) + var(" + LIQUID_THICKNESS_VAR + ", 20px))) saturate(1.8) contrast(1.04) brightness(1.02);",
				"}",
				'html[data-dsh-material="liquid"] ' + QUESTION_CARD_SELECTOR + ',',
				'html[data-dsh-material="liquid"] ' + PLAN_CARD_SELECTOR + ',',
				'html[data-dsh-material="liquid"] .Mbwy4a_card,',
				// The approval card is deliberately NOT in this list (10.5.0): the host
				// gives it `border: 1px solid var(--dsw-alias-state-warn-secondary)`, a
				// semantic "needs your attention" ring, and our hairline at
				// `outline-offset: -1px` would paint exactly over it. It keeps the fill and
				// the frost, just not the glass rim. The question and plan cards both declare
				// `border: 0` in host CSS, so a rim there costs the host nothing.
				'html[data-dsh-material="liquid"] [' + COMPOSER_CARD_ATTR + '] {',
				// F5 (round-7 review): outline instead of box-shadow — a shadow rule
				// here would REPLACE whatever elevation shadow the host puts on this
				// card; outline overlays without touching it. Round-8: lighter.
				"  outline: 1px solid var(" + GLASS_EDGE_VAR + ");",
				"  outline-offset: -1px;",
				"}",
				// --- DSH Desktop: the shell shadows the sidebar fill token (issue #55) ---
				// In the Electron shell the upstream sidebar is rendered inside the
				// shell's own <aside class="dshDesktopSidebarSurface">, and that
				// element re-declares `--dsw-specific-sidebar-fill` on itself. A
				// custom property declared on an element shadows every :root / body
				// theme override for the WHOLE subtree, so the sidebar root's own
				// `background: var(--dsw-specific-sidebar-fill)` never saw the wash
				// we compute from the 侧边栏透明度 slider — dragging it moved
				// nothing, while the right file panel (outside that <aside>) kept
				// responding: the two halves visibly disagreed.
				//
				// VERIFIED IN UPSTREAM 2.0.0 (npm, lib/client.js:248): the
				// declaration is `--dsw-specific-sidebar-fill: transparent;`, it is
				// the ONLY declaration of that token in the package, and it uses a
				// plain (non-important) class selector. The issue #55 reporter, on a
				// 2.0.10 build that is NOT published to npm, additionally sees a
				// variant that branches on the window material —
				// `var(--dsw-alias-bg-layer-1)` when it is off (the Windows
				// default). That variant is now VERIFIED IN SOURCE (issue #99, read
				// out of the shell's own repository at tag v2.0.17,
				// dsh-plugin-desktop/src/client/styles.ts:24) — see the rule below,
				// which is what that second declaration actually needs. What this
				// rule relies on is only that both variants are non-important.
				//
				// `inherit` restores the inherited value for that subtree: the
				// shell's own theme presenter publishes the composed token set
				// (INCLUDING this plugin's overrideTokens layer) on the ancestors,
				// so the wash reaches the sidebar again. `!important` is what makes
				// it win: the shell's declaration is not important, and an
				// important declaration outranks a normal one regardless of
				// selector specificity. (The reporter's 2.0.10 variant uses a MORE
				// specific selector, which changes nothing while it stays
				// non-important.) If the shell ever marks its own declaration
				// important, the clean fix is on the shell side — it should use its
				// own private token instead of the shared skin token — not a
				// specificity war in here.
				//
				// SCOPE AND TRADE-OFF, stated plainly: this makes the skin own the
				// desktop sidebar's fill, exactly as it already does on plain DSH
				// Web. That includes the no-wallpaper case (the sidebar then paints
				// the skin's own sidebar token instead of the shell's transparent
				// frame fill), and it only applies where the shell actually renders
				// that <aside> — the shell mounts this frame in its "advanced"
				// mode, so other modes are untouched. Inert on plain DSH Web:
				// nothing carries .dshDesktopSidebarSurface there.
				DESKTOP_SIDEBAR_SELECTOR + " {",
				"  --dsw-specific-sidebar-fill: inherit !important;",
				"}",
				// --- DSH Desktop: the shell's opaque underlay eats the sidebar wash (issue #99) ---
				// The rule above fixes the TOKEN. It does not fix the shell's own PAINT, and
				// on Windows that is what makes the 侧边栏透明度 slider visibly do nothing.
				// Read out of the shell at tag v2.0.17 (`dsh-plugin-desktop/src/client/
				// styles.ts:23` is the base aside, `:24` the `material=off` pair — token AND
				// paint; both lines are byte-identical back to v2.0.5, so this is not a
				// regression we caused):
				//   body:is([data-dsh-desktop-mode="extended"],[data-dsh-desktop-mode="advanced"])
				//     [data-dsh-desktop-material="off"] .dshDesktopSidebarSurface
				//     { --dsw-specific-sidebar-fill: var(--dsw-alias-bg-layer-1);
				//       background: var(--dsw-alias-bg-layer-1); }
				// `material=off` is not a choice on Windows: `environment.ts:24` admits only
				// off/transparent/acrylic/mica, `:51-53` folds acrylic and mica down to off,
				// and `:58` plus `:61` THROW for win32 + transparent. So every Windows build in
				// extended/advanced mode paints that aside opaque. It is a `background`, not a
				// token, so the `inherit` fix above cannot reach it: the official sidebar
				// inside does follow the slider, but what shows through that translucent fill
				// is the shell's own layer-1 rather than the wallpaper.
				//
				// Wash-gated on purpose, unlike the token rule above. With no wallpaper the
				// opaque underlay is the shell's own decision (its material list offers Windows
				// nothing else) and this plugin does not undo it. With a wallpaper, the wallpaper
				// layer is painted in this same document — the shell keeps `body` transparent for
				// its own modes (styles.ts:14) — so the aside is one more surface sitting on top
				// of it, and clearing only the color component is what
				// `scripts/wash-cascade.cjs` now measures: three states, per skin, with a
				// paint-order walk from the aside up to the page background.
				// `!important` is load-bearing, not decorative, and the engine measured it:
				// this selector is (0,2,1) against the shell's (0,3,1), so removing ONLY the flag
				// lets the shell repaint the column — `tests/wash.cascade.test.cjs` has that
				// mutation as a shipped case. The flag also covers the one position a
				// string-level gate can never see: the shell writing the property inline.
				// Only `background-color` is touched — the shell's `border-right` and its layout
				// stay exactly as it shipped them (a check of its own, not a hope).
				"html[" + WASH_ACTIVE_ATTR + "] " + DESKTOP_SIDEBAR_SELECTOR + " {",
				"  background-color: transparent !important;",
				"}",
				// --- Windows title-bar AppFrame: the sidebar wash must not gate the
				// chat area's wallpaper (sidebar-transparency leak) ---
				// In the Electron shell's Windows layout the host paints the WHOLE frame
				// with the SIDEBAR fill and then cuts the content area out of it: an
				// outer frame element carries `background: var(--dsw-specific-sidebar-fill)`
				// and the centre column inside it carries `background: var(--dsw-alias-bg-base)`.
				// Anchor that by STRUCTURE, never by the host's build-hash class names —
				// which is exactly what this rule does below (`APP_FRAME_SELECTOR`, i.e.
				// `div:has(> [data-shell-overlay])`, gated by `html[data-windows-titlebar]`).
				// An earlier revision of this comment spelled the host's frame and centre
				// classes out as `.<hash>_frame` / `.<hash>_centerCol`; those hashes measure
				// 0 hits in every host build we support (0.2.0-rc.1 / rc.2 / 0.2.1-alpha.1).
				// Issue #92: a comment that teaches a dead hash teaches the wrong pattern.
				// With the stock opaque tokens that cut-out reads as a hard edge. With a
				// wallpaper wash BOTH tokens turn translucent, and the frame's fill — the
				// sidebar colour, never the canvas colour — shows through UNDER the chat
				// area: the 侧边栏透明度 slider then dims the chat wallpaper, and at 0%
				// transparency (sidebar alpha 1) the chat area goes flat black (the dark
				// skins' near-black base colour), which is the reported bug.
				//
				// While a wash is on screen the frame's own fill is therefore dropped:
				// every surface keeps exactly ONE translucent layer of its own (centre column, dock
				// panes) — exactly what plain DSH Web already renders with a wallpaper — so each slider
				// moves only what its name says. Without a wash (marker absent) the host's rule stands
				// untouched and the title strip keeps matching the sidebar.
				// CORRECTION (10.9.1, and this sentence was wrong as written): the list below the
				// original claim named the "title strip" as one of the surfaces that keeps one layer of
				// its own. It does not — the caption row is a separate box the declaration above cannot
				// reach, and the sidebar column is TWO layers of the same token, so "one layer each"
				// never described that page. The strip is answered by the rule immediately below; the
				// sidebar's double layer is left alone on purpose, because plain DSH Web paints that
				// column the same way and flattening it here would move the 侧边栏透明度 slider's
				// meaning between shells.
				//
				// Issue #96 — the SAME drop exposes the host's Windows content radius, so
				// it is answered in the same rule. The host publishes
				// `--dsh-windows-content-radius: 16px` on this frame element and paints
				// `border-radius: var(--dsh-windows-content-radius) 0 0 0` on the centre
				// column inside it (measured in the shipped CSS of both hosts this release
				// was built against — npm 0.2.0-rc.1's layout package and the desktop
				// shell's own app.asar build: the same `.<hash>_frame` / `.<hash>_centerCol`
				// declarations under two different hashes, which is exactly why the answer
				// below goes through the VARIABLE and not through either class name).
				// While the frame carried its own
				// paint, the quarter-circle that corner cut out was filled with the frame's
				// sidebar colour and read as continuous chrome; with the paint dropped, the
				// cut-out shows the title strip behind it — a dark rounded "lifted corner"
				// beside the logo that is invisible without a wallpaper, which is exactly
				// the report. Answering the host's OWN variable with 0px flattens the corner
				// for the wash case only, needs no build hash, and takes the right panel's
				// fullscreen corner with it (`dsh-client-ui-sidebar-right` consumes the same
				// variable for the same notch) — that half is a deliberate consequence, not
				// a side effect: under a wash it shows the identical artifact.
				// `!important` is for the one case the offline gates cannot see: our
				// selector (0,3,2) already outranks the host's `[data-windows-titlebar]
				// .<hash>_frame` (0,2,0) on this same element, so the only declaration that
				// could still beat us is the host stamping the variable into an INLINE
				// `style` attribute — which neither host does today, and which no string
				// level gate in this repository would ever notice. The neighbouring
				// `background-color` has carried the same belt since issue #63.
				"html[data-windows-titlebar][" + WASH_ACTIVE_ATTR + "] " + APP_FRAME_SELECTOR + " {",
				"  background-color: transparent !important;",
				"  --dsh-windows-content-radius: 0px !important;",
				"}",
				// --- The Windows caption row is a SECOND box, and the rule above cannot reach it ---
				// `background-color` does not inherit into a pseudo-element. Dropping the frame's own
				// fill therefore leaves the strip the host paints for its drag region still painted:
				// `[data-windows-titlebar] .<hash>_frame:before { content:""; height:var(--dsh-windows-
				// titlebar-height); background: var(--dsw-specific-sidebar-fill); -webkit-app-region:
				// drag; position:absolute; inset:0 0 auto }`. Measured in the shipped CSS of BOTH hosts
				// this release was built against — npm 0.2.0-rc.1's `dsh-client-ui-layout` and the
				// official DSH Desktop's own bundle (DeepSeek Harness 44.0.0 / app.asar, host
				// 0.2.0-rc.2) — where the declaration is byte-identical apart from the hash prefix,
				// which is why the rule below is anchored the same structural way as its neighbour.
				//
				// WHAT THAT LEAVES ON SCREEN: under the wash the host paints the top 34-48px of the
				// window with the SIDEBAR token while the surface under it is the CANVAS token, so the
				// strip is a band that exists on no other surface — the Web shell has no caption row at
				// all. Reported as "设置了壁纸以后，顶上一条和页面主题的风格不一致".
				//
				// WHAT THE FIX DOES — AND WHY "THE SAME TOKEN" WAS NOT ENOUGH. The strip has to disappear
				// into the surface below it, and what the eye compares is the COMPOSITED colour, not the
				// declaration. Measured on the page the shell itself serves (2026-10-09, desktop profile,
				// nebula — walking from the painted element up to <html> and reading every layer that has
				// a non-zero alpha):
				//
				//   centre column   body(0.4) + .centerCol(0.4) + the app root inside it(0.4)  -> 0.784
				//   sidebar column  body(0.4) + .sidebarCol(0.4) + the app root inside it(0.4)  -> 0.784
				//   caption strip   body(0.4) + ::before(0.4)                                   -> 0.640
				//
				// Every layer of the CENTRE column reads the SAME canvas token (the sidebar's third layer
				// reads a different one that only happens to hold the same value today — see the wrinkle
				// below), so 10.9.2's single declaration made the strip's own computed colour
				// byte-identical to the column's own computed colour
				// (`rgba(19, 17, 22, 0.4)` on both) — and the band stayed visibly lighter, because the
				// column paints that token THREE times while the strip, which sits in the frame's
				// padding above the columns, can only ever be painted as many times as we stack here.
				// The judgement that "passed" compared `getComputedStyle(a).backgroundColor` against
				// `getComputedStyle(b).backgroundColor` — two declarations, not two pixels. That is the
				// shape of this bug, and `wash:check` now composites the ancestor chain instead
				// (`caption-composites-like-content`, with `caption-stack-is-column-deep` pinning the
				// layer count so a fixture that forgets the inner root cannot pass by getting shallower).
				//
				// So the strip paints the token TWICE — a solid gradient layer over the colour layer, in
				// one `background` shorthand — which lands it on the same 0.784 as the centre column (and,
				// at today's token values, as the sidebar too). It still
				// follows the 弹窗透明度 slider where the columns follow it, because it is the same token,
				// just applied as many times as they are.
				//
				// THIS IS THE SECOND REVERSAL AND IT IS RECORDED AS ONE. 10.9.1 shipped "drop the paint,
				// let the wallpaper read through the top edge"; the receipt was the same sentence in a
				// screenshot. 10.9.2 shipped "paint the canvas token once"; the receipt is this one. What
				// is NOT being re-litigated: the strip follows the CONTENT column rather than the sidebar
				// (one flat box cannot follow two columns; the content wins on width, ~85% of the strip).
				// One measured wrinkle stays on the record — the sidebar's third layer does NOT follow
				// `--dsw-alias-bg-base` (sentinel-tested: rewriting the canvas token on `body` moves the
				// centre column's layers and leaves the sidebar's own root where it was), so at slider
				// extremes the left ~15% of the band can drift from the sidebar body under it. If that is
				// what comes back, the next step is a per-side band, not a third guess.
				//
				// ONLY THE PAINT IS TOUCHED — and "the paint" means the COLOR, not the BOX. The drag
				// region lives on the pseudo-element's box, so a rule that also said `content: none`
				// (or `display: none`) would delete the box and the drag with it, while
				// `getComputedStyle(frame, '::before')` keeps answering `-webkit-app-region: drag` —
				// computed values survive a box that is no longer generated. That is not a hypothetical:
				// it is how this release's OWN first gate was broken (blue-team B1, measured — a
				// `content: none` added here slipped through craft, smoke AND wash:check, all green).
				// The fix for B1 was a property BLACKLIST, and adjudication J1 put a `transform`
				// through THAT: one more declaration moving the box leaves the fill, the image, the
				// generated `content` and the computed app-region all reading exactly as documented,
				// while the strip the user grabs is no longer at the top of the window. So the rule
				// is graded by WHITELIST instead (one declaration, and it must be `background`), and
				// `wash:check` reads the box's `top` / `height` / `transform` as well as its `content`
				// — a string gate reads our declarations, only the engine reads where the box landed.
				//
				// `!important` for the same reason as the rule above: this selector (0,3,3) already
				// outranks the host's (0,2,1), so the only declaration that could still beat us is the
				// host stamping the property into an inline `style` — a position no string-level gate
				// in this repository can see.
				//
				// The SHORTHAND (`background`), not the longhand: the longhand would leave a
				// `background-image` standing, and the one host declaration this rule answers is a flat colour
				// TODAY. The fade rule above learned the same lesson in #97 — a strip can be painted with a
				// gradient tomorrow, and `background-color: transparent` would clear nothing then.
				"html[data-windows-titlebar][" + WASH_ACTIVE_ATTR + "] " + APP_FRAME_SELECTOR + "::before {",
				"  background: linear-gradient(var(--dsw-alias-bg-base), var(--dsw-alias-bg-base)) var(--dsw-alias-bg-base) !important;",
				"}",
				// Low-power rendering (issue #110). Backdrop-filter is the expensive
				// half of this design: every large translucent pane forces an
				// offscreen blur of whatever is behind it (the wallpaper included),
				// and a second window doubles that. With the root attribute on, all
				// of it becomes a flat fill. Deliberately BROAD — it also flattens
				// the host's own menus, because "reduce transparency" is the point;
				// the opt-in switch is what keeps that from being a default.
				"html[" + PERFORMANCE_ATTR + "] *,",
				"html[" + PERFORMANCE_ATTR + "] *::before,",
				"html[" + PERFORMANCE_ATTR + "] *::after {",
				"  -webkit-backdrop-filter: none !important;",
				"  backdrop-filter: none !important;",
				"}"
			];
			// 10.5.0 pre-release audit: the module-scope `materialStyleEl` cache only
			// remembers THIS copy of the module, and on a long-lived page the bundle can
			// be evaluated a second time (measured live: two
			// `style#dsh-dream-skin-nav-icon` nodes in one DOM after hours of use). The
			// old code appended a brand-new identical sheet every time, so the page ended
			// up with two copies of the whole rule set. Adopt by document id instead:
			// one sheet per page, and a remount re-texts it so a rebuilt rule set wins.
			let el = null;
			let foreignIdHolder = false;
			try {
				if (typeof document.getElementById === "function") {
					el = document.getElementById(MATERIAL_CSS_SOURCE);
					// Adopt a <style> and nothing else. A non-style node wearing our id is
					// somebody else's element: re-texting it here and removing it in
					// teardownMaterial() would be a real walk-on (10.5.0 audit B10).
					if (el !== null && String(el.tagName || "STYLE").toUpperCase() !== "STYLE") {
						foreignIdHolder = true;
						el = null;
					}
				}
			} catch {
				el = null;
			}
			if (el === null) {
				el = document.createElement("style");
				// In that hostile-name case inject WITHOUT the id: a second element with the
				// same id would confuse the next lookup, while an un-named sheet is simply
				// ours — and ensureMaterialStyle() reuses the cached node while it stays in
				// <head>, so this cannot accumulate.
				if (!foreignIdHolder) el.id = MATERIAL_CSS_SOURCE;
				(document.head || document.body).appendChild(el);
			} else {
				// B9: an adopted sheet keeps whatever position the first mount left it in, so a host
				// CSS chunk that landed later in <head> would outrank our equal-specificity
				// refinements until the next re-apply — the old "append a fresh copy" code
				// kept "ours is last" by accident, and adoption must not quietly lose it.
				// appendChild on a node that is already in the tree MOVES it (real DOM semantics),
				// which restores that position. Cosmetic-only, so the move stays inside try/catch.
				//
				// Do NOT read "last in <head>" as a guarantee: it is a property of the MOMENT we
				// (re)insert. Measured live on host 0.2.0-rc.1 our sheet sat at head index 131 of 217
				// with 85 nodes after it (mostly <style>) — the host keeps injecting CSS long after
				// we mount. What actually keeps these refinements winning is specificity (the
				// html[data-dsh-material=…] prefix and attribute selectors), not position; the move
				// just restores parity with the pre-adoption behaviour instead of losing it for free.
				try { (document.head || document.body).appendChild(el); } catch {}
			}
			el.textContent = parts.join("\n");
			materialStyleEl = el;
			warnOnMaterialSelectorDrift();
			return el;
		}

		/**
		 * Host class names in MATERIAL_CSS are BUILD HASHES that DSH re-rolls on
		 * release, so a subset of them inevitably stops matching (blue-team R15:
		 * three of eight were already dead on the host this was reviewed against,
		 * while every test stayed green — the old test only checked that the CSS
		 * *string* contains the names). Rule sets are harmless when their selector
		 * no longer matches, so this cannot break anyone; but a silent no-op hides
		 * a real visual regression. Verify each selector against the live DOM once
		 * per mount and warn — turning "silently broken" into "visibly degraded".
		 *
		 * A fresh probe also guards the dangerous half of the drift: if a hash is
		 * reused by a DIFFERENT component in a future build, a rule meant for one
		 * surface would repaint another (possibly a third-party plugin's panel).
		 */
		/**
		 * The desktop shell's sidebar wrapper class (issue #55). This is a
		 * THIRD-PARTY class, not a DSH host hash — it only exists under a desktop
		 * shell, which is why its drift probe is gated (see below).
		 */
		const DESKTOP_SIDEBAR_SELECTOR = ".dshDesktopSidebarSurface";
		/**
		 * Whether a third-party desktop shell is driving this page. Reads the
		 * shell's documented stamps only: `data-dsh-desktop-mode` on <body>, the
		 * preload marker, or the render-URL parameter — the same contract other
		 * plugins (e.g. dsh-better-sidebar) rely on. Never throws.
		 */
		function isDesktopShell() {
			try {
				if (typeof document !== "undefined" && document.body
					&& typeof document.body.getAttribute === "function"
					&& document.body.getAttribute("data-dsh-desktop-mode") !== null) return true;
				if (typeof window !== "undefined" && window.__DSH_DESKTOP_FILE_PATH__ !== undefined) return true;
				const search = typeof location !== "undefined" && typeof location.search === "string" ? location.search : "";
				return /[?&]dsh-desktop-mode=/.test(search);
			} catch {
				return false;
			}
		}
		// External review A-1 (9.26.x): the old probe sampled ONCE on the next
		// frame and reported every unmatched group as `drifted` — but "host UI
		// has not mounted yet" and "the host hashes really drifted" look
		// IDENTICAL from a querySelector. 9.26.0 promoted that verdict into the
		// machine-readable contract, so the noise became a false alarm aimed at
		// official desktop tooling. The probe is now a small state machine:
		// bounded checkpoint rounds, a liveness sentinel gate, and per-group
		// "hit at least once" memory.
		// Bounded checkpoint ladder: round 0 runs synchronously (the old probe
		// sampled "immediately" once the material style was in — rAF was never
		// available at that point on the tested paths either), later rounds
		// give async-mounted host surfaces a chance to appear before the
		// probe dares a conclusive `drifted`.
		// R-4 (external review 9.27.0 round 2): these are RELATIVE DELAYS
		// between rounds, not absolute checkpoints — each round schedules
		// its own fresh setTimeout. Cumulative sampling lands at
		// ~0/300/1300/4300ms, so the terminal verdict forms at ~4.3s after
		// boot (R-2 doc note: the snapshot is a settled verdict, NOT a live
		// view — consumers compare `checkedAt` to now before trusting
		// freshness).
		const DRIFT_RETRY_DELAYS_MS = [0, 300, 1000, 3000];
		/**
		 * Host-liveness gate: the probe may only conclude `drifted` once the
		 * host has PROVEN it mounted. NEVER body-childness — the plugin mounts
		 * its own dialogs into body, so its presence proves nothing about the
		 * host. The admissible evidence is host-side only: two probe groups
		 * matched (one alone could be a partial early paint), the composer
		 * fingerprint `data-composer-input` (a stable data attribute that
		 * survives hash drift by design, issue #50), or the documented desktop
		 * contract stamp. If none ever hits, the probe honestly stays
		 * `pending` — "we don't know" beats "your build failed to mount".
		 */
		function driftProbeLivenessProven(matchedCount) {
			try {
				if (matchedCount >= 2) return true;
				if (document.querySelector("[data-composer-input]") !== null) return true;
				if (isDesktopShell()) return true;
			} catch {
				// a throwing DOM stays undecidable — pending, never drifted
			}
			return false;
		}
		const MATERIAL_SELECTOR_PROBES = [
			".bqrRRG_card",
			// T1 (adversarial review): every group here tests ONLY the host hash — a probe that
			// also matched our own attribute would let the marker's tag satisfy it and silently
			// green-light a host whose hashes have all rolled away. These two groups stay here
			// after 10.13.0 gave both rules a hash-free anchor as well: their continued absence
			// on the shell is a FACT worth reading (`anchors.channelAbsent`), it just stopped
			// being evidence of a lost refinement — which is why it is out of A1's pass/fail
			// string and under `tests/host.frosthooks.test.cjs` instead.
			".lXshSW_root, ._7yHdaG_panel",
			".uV2eYG_root",
			".nArs4W_panel, .nArs4W_pane, .nArs4W_paneContent, .nArs4W_workbench, .nArs4W_explorerBody",
			SIDEBAR_FOOT_SELECTOR + ", " + SIDEBAR_SETTINGS_SELECTOR + ", " + SIDEBAR_FOOTER_ACTIONS_SELECTOR,
			".qDHVXG_fade",
			// Issue #96/#97/#105 and Roadmap A1: the anchors that are hash-free BY
			// CONSTRUCTION, so a re-roll cannot silently kill them — but the surface can
			// still be renamed or removed (`_fade` → something else, `_footArea` → something
			// else, or the shell dropping its `data-shell-overlay` stamp), and the rules that
			// read them would go inert exactly the way `.qDHVXG_fade` went inert unnoticed.
			// These groups are what the classifier's attribute branch exists for.
			APP_FRAME_SELECTOR,
			SESSION_FADE_SELECTOR
		];
		/**
		 * J1 (adversarial review 10.8.0): three of the groups above are anchored on
		 * hashes that scripts/data/dead-hashes.cjs records as 0-hit on the hosts this
		 * repository can measure (`bqrRRG`, `nArs4W`, `qDHVXG`). They are kept as
		 * OR-fallbacks for the `0.1.0-rc.6 ~ 0.1.x` line the README still claims, and
		 * that line is an ASSUMPTION — there is no 0.1.x corpus here. So on every
		 * healthy modern host these three can only ever be missing, which meant
		 * `anchors.drifted` was permanently non-empty while `desktop-support.md`
		 * teaches tooling that `drifted: [] && pending: false` is the ONLY positive
		 * "all refinements live" signal — a contract no real host could satisfy, i.e.
		 * a red light that never turns green is as useless as one that never turns red.
		 * They are therefore reported in their own pool. `tests/hashes.test.cjs` pins
		 * this list against the dead-hash registry, so a hash retired or revived there
		 * reddens here instead of drifting silently.
		 */
		const RETIRED_PROBE_GROUPS = [
			".bqrRRG_card",
			".nArs4W_panel, .nArs4W_pane, .nArs4W_paneContent, .nArs4W_workbench, .nArs4W_explorerBody",
			".qDHVXG_fade"
		];
		/**
		 * Roadmap A1: groups this repository has MEASURED as present on the npm channel and
		 * absent from the official desktop shell — the two channels re-roll their CSS-module
		 * hashes independently, so these can only ever be missing on one of them. They are NOT
		 * retired anchors kept for an unmeasured legacy line; each one names the module path and
		 * the successor base the shell draws for it, and `tests/hashes.test.cjs` re-derives that
		 * claim from the shell's own bytes rather than trusting the literal below. A group leaves
		 * this list the moment either half of the measurement stops holding, which is why the
		 * literal is pinned against `scripts/data/dead-hashes.cjs` in both directions: an entry
		 * nobody probes is a permission, and a probe with no entry is a permanent drift alarm.
		 *
		 * 10.13.0 adds the third direction. Both entries now also carry a hash-free anchor
		 * inside the same selector list (`data-testid="todo-panel"`,
		 * `[data-queue-dock] > [class$="_panel"]`, our own composer marker), measured on BOTH
		 * channels' shipped bytes by `tests/host.frosthooks.test.cjs`. So this pool stays:
		 * it is the runtime's honest statement that the CLASS NAME differs per channel. What
		 * changed is what A1's acceptance reads — see the roadmap item and
		 * `docs/desktop-support.md`'s 「消费判读」: `channelAbsent` is no longer part of the
		 * pass/fail string, because a field that every entry can talk its way out of is a
		 * permission, and the guard that replaced it is static, runs on CI with no host at
		 * all, and asks a sharper question: does a hash-free branch of the SAME rule exist on
		 * both channels, measured from their bytes?
		 */
		const CHANNEL_DIVERGENT_PROBE_GROUPS = [
			".lXshSW_root, ._7yHdaG_panel",
			".uV2eYG_root"
		];
		function warnOnMaterialSelectorDrift() {
			// A-1 (external review, 9.26.x): sample once was wrong — an
			// async-mounted settings/workbench surface and a genuinely drifted
			// host hash both look like "querySelector returned null". Run a
			// bounded chain of checkpoint rounds, gate every conclusive verdict
			// on the liveness sentinel, and remember groups that matched at
			// ANY round (late mounts clear themselves from the drifted list).
			if (typeof document.querySelector !== "function") return;
			const matchedOnce = new Set();
			let round = 0;
			let terminalDrift = null;
			// T3 (adversarial review 10.5.0): the missing list now splits into TWO
			// machine pools — renamed host hashes (drifted) vs surfaces this page
			// never mounted (notMounted). terminalNotMounted is latched beside
			// terminalDrift and retracts through the same late-correction observer.
			let terminalNotMounted = [];
			let verdictLatched = false;
			// T-1: the ladder timer is a resource like the observer, so it is owned
			// (handle kept for teardown) and gated. The gate covers the narrow race
			// where the host unmounts in the same tick as a step that has ALREADY
			// fired: clearTimeout on a consumed handle is a no-op and that step would
			// re-arm the rest of the chain.
			let ladderTimer = null;
			let ladderClosed = false;
			const cancelLadder = () => {
				ladderClosed = true;
				if (ladderTimer !== null) {
					try { clearTimeout(ladderTimer); } catch {}
					ladderTimer = null;
				}
				if (driftLadderDispose === cancelLadder) driftLadderDispose = null;
			};
			// A fresh chain supersedes the previous one, mirroring
			// armLateCorrection(): a re-apply must not leave two ladders sampling.
			if (driftLadderDispose !== null) {
				try { driftLadderDispose(); } catch {}
			}
			driftLadderDispose = cancelLadder;
			// R-3 (external review 9.27.0 round 2): an earlier `driftChainClosed`
			// early-stop flag was dead logic (the round bound already ends the
			// chain, and early closure is exactly what the A-1 gates forbid) —
			// removed rather than documented around.
			const probeGroups = () => {
				const stillMissing = [];
				for (const sel of MATERIAL_SELECTOR_PROBES) {
					let hit = false;
					try { hit = document.querySelector(sel) !== null; } catch { hit = false; }
					if (hit) matchedOnce.add(sel);
					else stillMissing.push(sel);
				}
				// The desktop-shell rule (issue #55) keeps its OWN gate: its
				// `.dshDesktopSidebarSurface` is a third-party class, not a
				// host hash — probing it on plain DSH Web would be a
				// permanent false alarm. The gate is the HOST signal
				// (`isDesktopShell`), not the shell frame class.
				if (isDesktopShell()) {
					let hit = false;
					try { hit = document.querySelector(DESKTOP_SIDEBAR_SELECTOR) !== null; } catch { hit = false; }
					if (hit) matchedOnce.add(DESKTOP_SIDEBAR_SELECTOR);
					else stillMissing.push(DESKTOP_SIDEBAR_SELECTOR);
				}
				return stillMissing;
			};
			/**
			 * T3 (adversarial review 10.5.0): "0 hits" has TWO causes and the old
			 * merged `drifted` field mislabeled one of them — a healthy host that
			 * simply never mounted that surface (settings closed, todo panel absent)
			 * read exactly like a renamed hash. Host ownership is the discriminator:
			 * a missing group is `notMounted` when at least one of its class tokens
			 * appears in a stylesheet the HOST owns — `style[data-plugin-css]` is the
			 * attribute the host's css loader stamps on its own chunks. Our material
			 * sheet carries no such attribute, so our own stylesheet can never vouch
			 * for a token. Deliberately read ONLY that attribute and never fetch
			 * <link> stylesheets (the zero-network invariant outranks classifier
			 * completeness): module CSS shipped as <link> is a DOCUMENTED blind spot
			 * — such a group is conservatively judged drifted, as is any host where
			 * no owned stylesheet is visible at all (pre-T3 semantics preserved).
			 */
			/**
			 * Issue #96/#97 — the attribute branch of the classifier.
			 *
			 * A group anchored on an ATTRIBUTE (not a class) has no `.class` token for
			 * `hostTokens` to look up, so it needs its own reading of the host's CSS:
			 *   `[class$="V"]` → owned while some class SELECTOR in host CSS ends with
			 *     exactly V. The bare substring is deliberately not enough: a host that
			 *     renames `_fade` to `_fadeFoot` still contains "_fade" everywhere, so a
			 *     substring test would file our now-dead rule as "healthy, just not
			 *     mounted" — which is precisely the silent no-op this whole classifier
			 *     exists to catch (issue #97 is the bug that shape hides).
			 *   `[data-x]` → the stamp name itself is the anchor; owned while the host
			 *     still mentions it anywhere in its own CSS.
			 * Both read only sheets the host stamps `data-plugin-css`, so our own sheet
			 * can never vouch for a group (the T1 rule above).
			 */
			const attributeAnchorOwned = (sel, hostCss) => {
				for (const m of sel.matchAll(/\[class\$=(?:"([^"]*)"|'([^']*)')\]/g)) {
					const value = m[1] || m[2] || "";
					if (value === "") continue;
					const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
					if (new RegExp("\\.[-\\w]*" + escaped + "(?![\\w-])").test(hostCss)) return true;
				}
				for (const m of sel.matchAll(/\[(data-[a-z0-9-]+)\]/g)) {
					if (hostCss.includes(m[1])) return true;
				}
				return false;
			};
			const classifyMissing = (missing) => {
				// J1: pull the retired anchors out BEFORE classifying. They are missing by
				// construction on the hosts we can measure, so leaving them in the pool
				// would let them be filed as drift (a false alarm on every healthy host)
				// or as notMounted (a claim that the host still owns a token we measured
				// absent). Neither is true; they are a documented assumption about 0.1.x.
				const retired = missing.filter((sel) => RETIRED_PROBE_GROUPS.includes(sel));
				// A1: the channel-divergent pool is NOT pre-filtered the way `retired` is.
				// "This channel rolled the hash" is a claim about the host, and a host that
				// still declares the token contradicts it — on such a page the honest verdict
				// is `notMounted` (healthy, surface closed), so ownership is tested FIRST and
				// the registry only decides what a host that does NOT own the token means.
				// Pre-filtering here would let the registry outvote the evidence, which is the
				// same mistake as a fallback value vouching for itself.
				const live = missing.filter((sel) => !RETIRED_PROBE_GROUPS.includes(sel));
				const hostTokens = new Set();
				const hostSheets = [];
				let hostSeen = false;
				try {
					for (const sheet of document.querySelectorAll("style[data-plugin-css]")) {
						hostSeen = true;
						const text = sheet.textContent || "";
						hostSheets.push(text);
						const tokens = text.match(/\.[A-Za-z0-9_-]+/g);
						if (tokens !== null) for (const token of tokens) hostTokens.add(token);
					}
				} catch {
					// A throwing / absent lookup cannot vouch for anything, so nothing may be
					// called healthy-unmounted. A registered group still has its external
					// measurement and is reported as such rather than vanishing from every
					// pool — "we could not read the CSS" does not turn a documented
					// divergence back into an unexplained drift alarm.
					return {
						drifted: live.filter((sel) => !CHANNEL_DIVERGENT_PROBE_GROUPS.includes(sel)),
						notMounted: [],
						channelAbsent: live.filter((sel) => CHANNEL_DIVERGENT_PROBE_GROUPS.includes(sel)),
						retired
					};
				}
				if (!hostSeen) {
					return {
						drifted: live.filter((sel) => !CHANNEL_DIVERGENT_PROBE_GROUPS.includes(sel)),
						notMounted: [],
						channelAbsent: live.filter((sel) => CHANNEL_DIVERGENT_PROBE_GROUPS.includes(sel)),
						retired
					};
				}
				const hostCss = hostSheets.join("\n");
				const drifted = [];
				const notMounted = [];
				const channelAbsent = [];
				for (const sel of live) {
					const tokens = sel.match(/\.[A-Za-z0-9_-]+/g) || [];
					let owned = false;
					for (const token of tokens) {
						if (hostTokens.has(token)) { owned = true; break; }
					}
					// No `.class` token at all ⇒ an attribute-anchored group; the token
					// set says nothing either way, so ask the attribute branch instead of
					// defaulting to `drifted` (a false alarm aimed at every healthy host
					// that has simply not mounted that surface yet — the T3 mistake).
					if (!owned && tokens.length === 0) owned = attributeAnchorOwned(sel, hostCss);
					if (owned) { notMounted.push(sel); continue; }
					if (CHANNEL_DIVERGENT_PROBE_GROUPS.includes(sel)) channelAbsent.push(sel);
					else drifted.push(sel);
				}
				return { drifted, notMounted, channelAbsent, retired };
			};
			/**
			 * Issue #105 — what the broad hash-free fade anchor actually addresses, right now.
			 *
			 * `[class$="_fade"]` was chosen in #97 to survive a hash re-roll, and the price is
			 * scope: EVERY element whose class attribute ENDS in `_fade` is neutralised under a
			 * wash, whether the host drew it or another plugin did. Reasoning about that was not
			 * enough (the review round found a third-party theme pack writing the same family),
			 * so the snapshot reports it: a page with one host fade says 1, a page where a second
			 * plugin also renders one says 2, and `fadeClasses` names them so a machine with two
			 * skin plugins installed can self-attribute without a human counting elements.
			 *
			 * This is an OBSERVATION, not a verdict — it publishes even while the drift ladder is
			 * still undecided, and when the DOM cannot be read it reports `null` rather than 0
			 * ("nothing matches" and "I could not look" are different facts).
			 */
			function fadeObservation() {
				try {
					const nodes = document.querySelectorAll(SESSION_FADE_SELECTOR);
					const classes = [];
					for (const el of Array.prototype.slice.call(nodes, 0, FADE_REPORT_LIMIT)) {
						const cls = (el && typeof el.getAttribute === "function" ? el.getAttribute("class") : null)
							|| (el && typeof el.className === "string" ? el.className : "");
						if (cls) classes.push(String(cls).trim().slice(0, 80));
					}
					return { fadeMatches: nodes.length, fadeClasses: classes };
				} catch {
					return { fadeMatches: null, fadeClasses: [] };
				}
			}
			const publishVerdict = (conclusive, drifted, notMounted, channelAbsent, retired) => {
				// Machine-readable verdict for host/desktop tooling. TWO readings, and the
				// docs (docs/desktop-support.md, "消费判读") own the wording — do not restate
				// the strong one here, because `retired` (J1) and `channelAbsent` (A1) both
				// moved explained absences OUT of `drifted`, so `drifted: [] && pending: false`
				// now means "nothing unexplained is going wrong", NOT "every refinement is
				// live here". "Everything really applies on this machine" is the four-pool
				// reading `drifted: [] && notMounted: [] && channelAbsent: [] && pending: false`;
				// `retired` cannot join it, because those anchors are absent on every host this
				// repository can measure, and demanding an empty `retired` would rebuild the
				// never-green light J1 removed. `pending: true` means "not yet decidable —
				// treat as unchecked". `notMounted` (T3): host-token groups this page never
				// mounted — explicitly NOT drift, retractable, and the reason it is a SEPARATE
				// field is that the old merged list mislabeled a healthy host that just never
				// showed the surface. `retired` (J1) is the third pool: anchors kept only for an
				// unmeasured legacy host line. `channelAbsent` (A1) is the fourth: a hash this
				// repository measured live on the npm channel and absent from the official
				// desktop shell, with the shell's successor named by CSS-module path and
				// re-derived by the gate on every run. It is separate from `retired` because
				// these are not legacy assumptions — both halves are current measurements, and
				// the distinction matters to whoever reads the field: "kept for a line we
				// cannot measure" versus "this channel rolled it, and here is what replaced it".
				publishStatus({
					anchors: {
						probed: MATERIAL_SELECTOR_PROBES.length + (isDesktopShell() ? 1 : 0),
						drifted: conclusive ? drifted : [],
						notMounted: conclusive ? notMounted : [],
						channelAbsent: conclusive ? channelAbsent : [],
						retired: conclusive ? retired : [],
						pending: !conclusive,
						...fadeObservation()
					},
					checkedAt: Date.now()
				});
			};
			const runRound = () => {
				try {
					const stillMissing = probeGroups();
					const decided = stillMissing.filter((sel) => !matchedOnce.has(sel));
					const liveness = driftProbeLivenessProven(matchedOnce.size);
					const final = round >= DRIFT_RETRY_DELAYS_MS.length;
					// Only the FINAL round with liveness proven may call anything
					// `drifted`; every earlier or undecidable round is `pending`.
					const conclusive = final && liveness;
					// T3: classify BEFORE publishing, so the machine contract always
					// carries the drifted / notMounted split; the warn below stays a
					// drift-only alarm (an unmounted surface is not a failure).
					const classified = conclusive
						? classifyMissing(decided)
						: { drifted: [], notMounted: [], channelAbsent: [], retired: [] };
					publishVerdict(conclusive, classified.drifted, classified.notMounted,
						classified.channelAbsent, classified.retired);
					// console.warn stays on the DECORATED list (human label) — the
					// machine field above keeps exact raw selectors (B-08). A
					// conclusive round latches ONCE per probe lifetime; it warns only
					// when a renamed hash made the list (an all-notMounted round is
					// silent), and undecidable rounds stay silent so "UI not mounted
					// yet" never reads as drift.
					if (conclusive && !verdictLatched
						&& (classified.drifted.length > 0 || classified.notMounted.length > 0)) {
						verdictLatched = true;
						terminalDrift = classified.drifted.slice();
						terminalNotMounted = classified.notMounted.slice();
						if (terminalDrift.length > 0) {
							const decorate = (sel) => sel === DESKTOP_SIDEBAR_SELECTOR
								? sel + " (desktop shell sidebar surface)"
								: sel;
							console.warn(
							"[dsh-dream-skin] host class names drifted — these DECORATIVE material refinements are inactive on this DSH build (harmless, cosmetic only). This list is everything the probe covers; the on-demand question / approval / plan card fills are NOT probed, so those anchors still need a human look:",
								terminalDrift.map(decorate).join(" | ")
							);
						}
						armLateCorrection();
					}
				} catch {}
			};
			/**
			 * R-2 (external review 9.27.0 round 2): the ladder only remembers
			 * mounts inside its ~4.3s window, so a surface that appears LATER
			 * (slow boots, or settings opened a minute in) was permanently
			 * mis-judged drifted. After a terminal verdict that named either
			 * pool, a low-cost body observer re-samples (debounced) and lets
			 * the verdict improve in ONE direction only: groups that mount
			 * retract from `drifted` AND from `notMounted` (T3 — a surface that
			 * shows up late also stops reading as "never mounted here"). It
			 * never adds drift and never re-warns; it disarms as soon as BOTH
			 * lists empty, on observer failure, or after a bounded number of
			 * wakes so a busy DOM cannot keep it spinning.
			 */
			function armLateCorrection() {
				if (typeof MutationObserver !== "function" || !document.body) return;
				// S-3 (external review 9.27.0 round 3): at most ONE live observer
				// per page — a fresh probe chain supersedes whatever was still
				// armed, so a remount cannot stack independent samplers.
				if (lateCorrectionDispose !== null) {
					try { lateCorrectionDispose(); } catch {}
				}
				let timer = null;
				let wakes = 0;
				let mo = null;
				let disposed = false;
				const close = () => {
					disposed = true;
					if (timer !== null) { try { clearTimeout(timer); } catch {} timer = null; }
					try { mo?.disconnect(); } catch {}
					mo = null;
					if (lateCorrectionDispose === close) lateCorrectionDispose = null;
				};
				lateCorrectionDispose = close;
				const resample = () => {
					timer = null;
					try {
						// Re-sample: any late hit is recorded into matchedOnce.
						probeGroups();
						// T3: both pools improve in the same one-way direction — a
						// group that mounts late leaves whichever list named it.
						const remainingDrift = terminalDrift.filter((sel) => !matchedOnce.has(sel));
						const remainingNotMounted = terminalNotMounted.filter((sel) => !matchedOnce.has(sel));
						const improved = remainingDrift.length !== terminalDrift.length
							|| remainingNotMounted.length !== terminalNotMounted.length;
						if (!improved) {
							if (++wakes >= 25) close(); // never improved — stop spending
							return;
						}
						terminalDrift = remainingDrift;
						terminalNotMounted = remainingNotMounted;
						// J1: the retired pool is NOT one-way retractable in the same
						// sense — these anchors are expected to stay absent on the hosts
						// we can measure, and a late hit here would mean the assumption
						// itself broke (a 0.1.x-era hash reappeared), so it is re-published
						// from the live classifier rather than from the latched copy.
						// A1: `channelAbsent` re-published the same way, and for the same
						// reason — a channel-divergent hash that suddenly matched would mean
						// the shell adopted our hash back, which is a changed measurement,
						// not a late mount to retract.
						const livePools = classifyMissing(probeGroups());
						publishVerdict(true, remainingDrift, remainingNotMounted,
							livePools.channelAbsent, livePools.retired);
						if (remainingDrift.length === 0 && remainingNotMounted.length === 0) close();
					} catch { close(); }
				};
				try {
					mo = new MutationObserver(() => {
						// `disposed` is the ONE live gate and it is checked HERE only:
						// a second guard deeper in resample() would absorb a break of
						// this one and mutation testing could not see it (redundant
						// doors hide half-fixes — CONTRIBUTING admission rule 1). The
						// old `terminalDrift === null` bail-outs were dead branches
						// (an observer only exists once a terminal verdict named the
						// list) and are gone, per the R-3 precedent.
						if (disposed || timer !== null) return;
						try { timer = setTimeout(resample, 300); } catch { close(); }
					});
					mo.observe(document.body, { childList: true, subtree: true });
				} catch { close(); }
			}
			const scheduleNext = () => {
				if (round >= DRIFT_RETRY_DELAYS_MS.length) return;
				const delay = DRIFT_RETRY_DELAYS_MS[round];
				round += 1;
				const step = () => {
					ladderTimer = null;
					if (ladderClosed) return; // unloaded mid-flight: publish nothing, re-arm nothing
					runRound();
					scheduleNext();
				};
				// Round 1 rides the next animation frame like the old probe
				// (frame 1 may not have painted anything); later rounds are the
				// bounded retry ladder. The chain ENDS after the last delay:
				// if liveness was never proven, the snapshot honestly stays
				// `pending` (no timers spin, and a later re-apply re-arms it);
				// if it ended `drifted`, the late-correction observer above
				// keeps the verdict honest for the rest of the session.
				if (delay <= 0) { step(); return; }
				try { ladderTimer = setTimeout(step, delay); } catch { /* no timers — stay pending */ }
			};
			scheduleNext();
		}
		/** Remove the injected liquid-glass <style> node on fiber unload. */
		function teardownMaterial() {
			materialStyleEl?.remove();
			materialStyleEl = null;
			// S-3: the late-correction observer is part of the material/probe
			// residue — unload must disarm it too, not just drop the <style>.
			if (lateCorrectionDispose !== null) {
				try { lateCorrectionDispose(); } catch {}
			}
			// T-1: the ladder is residue too. Cancelling it is what makes "an
			// unloaded plugin publishes NOTHING" true for the whole 4.3s window
			// rather than only for the late-correction observer.
			if (driftLadderDispose !== null) {
				try { driftLadderDispose(); } catch {}
			}
		}
		/**
		 * T9 (adversarial review 10.5.0): the settings-nav icon hook is a page-scope
		 * IIFE OUTSIDE the loader's lifecycle (it swallows every failure and cannot
		 * be re-registered), so the fiber reaches it through the non-enumerable
		 * arm/dispose handles on the published nav snapshot. armNavHook claims the
		 * hook for THIS apply's generation token; disposeNavHook (teardown, below)
		 * tears it down — but only if this generation still owns it, so a hot
		 * reload whose new copy applied FIRST survives the old fiber's late unload.
		 * Both are no-ops when the hook is absent (script stripped, non-web shell)
		 * and never throw: this is cosmetics, not lifecycle.
		 */
		function armNavHook(navGeneration) {
			try {
				const api = typeof window !== "undefined" ? window[NAV_STATUS_KEY] : null;
				if (api !== null && typeof api.arm === "function") api.arm(navGeneration);
			} catch {}
		}
		function disposeNavHook(navGeneration) {
			try {
				const api = typeof window !== "undefined" ? window[NAV_STATUS_KEY] : null;
				if (api !== null && typeof api.dispose === "function") api.dispose(navGeneration);
			} catch {}
		}

		/**
		 * Apply the persisted popup-fill weight onto `:root` as MODAL_FILL_VAR, so
		 * every injected rule that references it (the user-options card fill) stays
		 * in sync without rebuilding the stylesheet. The weight is the base-color
		 * percentage (0..100): higher = more opaque/solid, lower = more transparent.
		 * Called at boot (so a saved value re-applies) and whenever the slider moves.
		 *
		 * Issues #100/#101: this channel goes through dialogAlpha(), the SAME floored
		 * reading the layer-2 leg uses. Before that, one slider meant two minimums —
		 * the settings dialog held at 92% while the question / approval / plan-review
		 * cards (the surfaces you must read BEFORE answering) could still reach 0%,
		 * i.e. the conversation showed straight through the thing asking you a
		 * question. The floor only exists while a wallpaper wash is on screen, so
		 * with no wallpaper this channel keeps the slider's full travel.
		 */
		function applyModalOpacity() {
			const weight = Math.round(readDialogAlpha() * 100);
			try {
				document.documentElement.style.setProperty(MODAL_FILL_VAR, `${weight}%`);
			} catch {
				// document null in a headless eval — the CSS fallback (94%) still applies
			}
		}

		/**
		 * Driver for DSH's elevated popup surfaces. The reporter found the slider
		 * "did nothing": it only ever affected the narrow `.Mbwy4a_card` rule. Real
		 * popups / dropdown menus / dialogs consume DSH's semantic tokens
		 * `--dsw-alias-bg-overlay` ("overlay and popover background"),
		 * `--dsw-specific-menu` (dropdown / popup menus) and `--dsw-alias-bg-layer-2`
		 * (modal dialogs / settings panels). We stack an override layer for all three
		 * at the slider's alpha, so 0% = fully see-through and 100% = solid — a real,
		 * visible change. Overlay and menu scale to the ACTIVE base color; layer-2
		 * keeps the skin's OWN hue only when it parses as #rgb/#rrggbb or
		 * comma-separated rgb()/rgba() and otherwise falls back to the same base
		 * color (adjudication 10.5.1; the pack-side contract lives in
		 * docs/themes-spec.md "颜色校验"). Pure token override (no backdrop-filter),
		 * so it cannot re-trigger the fixed-modal containing-block bug. Called at
		 * boot and on every slider move. The layer-2 channel carries a readability floor
		 * (DIALOG_ALPHA_FLOOR below — a floor on the CHANNEL, so every surface painted
		 * from layer-2 is covered, not the dialog alone), gated on the wallpaper wash
		 * and shared with the card channel (issues #100/#101); the other two follow the
		 * slider exactly.
		 */
		// Issue #67: modal dialogs / settings panels (`Modal.module.css`'s
		// `._dialog_*` etc.) paint from `--dsw-alias-bg-layer-2`, which the skins
		// hard-code at 0.85 alpha (mist 0.6) — the popup-opacity slider never
		// reached it, so even at the most-solid end the dialog stayed see-through
		// and the window content bled into the dialog's input area. Drive it from
		// the slider too, keeping each skin's OWN layer-2 hue and letting only
		// the alpha follow the weight: 0% transparency => rgba(..., 1) => full
		// occlusion.
		// Exception (adjudication 10.5.1): the own-hue guarantee holds only for
		// shapes toRgbaStrict parses (#rgb/#rrggbb, comma-separated rgb()/rgba());
		// any other legal CSS color (hsl/hsla, space-separated, percent
		// components, prefix junk) falls back to the scheme base instead, so the
		// slider keeps FULL range — only the hue is not taken from the skin.
		const POPUP_TOKENS = ["--dsw-alias-bg-overlay", "--dsw-specific-menu", "--dsw-alias-bg-layer-2"];
		/**
		 * Issue #98 — the readability floor on the FLOORED CHANNELS.
		 *
		 * Read the name as "the floor for the layer-2 leg", which is what it is: the
		 * weight applied to `--dsw-alias-bg-layer-2`, a token the host paints with far
		 * more than dialogs. Measured on the host install this release was built
		 * against: 20 background/box-shadow rules across 9 packages consume it directly
		 * (Settings panel, plugin manager, agent-preset cards, document-preview states,
		 * the directory picker's loading float, trajectory tooltips and plot) plus one
		 * derived alias (`--dsw-alias-settings-card-fill`, defined on `body`). The
		 * report in issue #98 was about the dialog; the lever available without betting
		 * on another DOM anchor is the channel, so the whole channel is floored and the
		 * slider's own hint says so in all 8 languages. Scoping the floor to dialog
		 * subtrees only is the next iteration's job and is NOT what this constant does.
		 *
		 * `--dsw-alias-bg-overlay` and `--dsw-specific-menu` are the two legs that keep
		 * the slider's full 0–1 range, because a see-through menu or scrim is a feature,
		 * not a defect.
		 *
		 * WHY 0.92 AND NOT A ROUND NUMBER: every shipped skin authors its own
		 * layer-2 at 0.92 (dark pair) or 0.94 (light pair), and that is the surface
		 * `scripts/skin-audit.cjs` solves and grades the three text levels against.
		 * Below that alpha the palette's guarantee simply stops applying — the audit
		 * never measured the state being rendered. The constant is therefore pinned
		 * to the MINIMUM authored layer-2 alpha in `tests/skin.quality.test.cjs`:
		 * re-roll the design system to a different elevation fill and that gate
		 * reddens instead of this number quietly going stale. (Measured, not assumed:
		 * compositing the fills over a white backdrop shows tertiary labels at
		 * WCAG 3.42 / Lc 39 even at 0.85, so this floor bounds how much of the page
		 * behind a layer-2 surface can be read THROUGH it — it is not, and must not be
		 * described as, a contrast certification.)
		 *
		 * Deliberately a floor on the ALPHA rather than a hardcoded fill on the dialog
		 * element: the token route keeps each skin's OWN layer-2 hue, survives hosts
		 * that re-roll their class hashes, and adds no `backdrop-filter` to a subtree
		 * that is a documented third-party slot host (the containing-block trap
		 * recorded in the 10.5.0 review for the question / approval cards).
		 *
		 * ISSUES #100/#101 — WHERE THIS FLOOR REACHES, AND WHEN:
		 *   1. TWO channels, not one. `applyModalOpacity()` (the card fill behind the
		 *      question / approval / plan-review cards) reads the same readDialogAlpha()
		 *      as the layer-2 leg. One slider with two minimums was the defect: the
		 *      settings dialog held at 92% while the cards you must read BEFORE
		 *      answering could still be dragged fully transparent.
		 *   2. Only while a wallpaper wash is on screen. The floor exists because the
		 *      wash puts readable page content BEHIND these surfaces; with no wallpaper
		 *      the host's own opaque canvas is back there, so clamping bought nothing
		 *      and cost 92% of the slider's travel (displayed 8%..100% transparency all
		 *      rendered the same). `washActive` is the single authority — the JS mirror
		 *      of WASH_ACTIVE_ATTR, the very attribute the CSS wash rules read, so the
		 *      floor and the wallpaper cannot disagree about what is on screen.
		 *   3. KNOWN, DELIBERATE DEVIATION (issue #103): mist seeds its own dialog fill
		 *      at 0.90, BELOW this 0.92 floor, so a fresh mist install renders the
		 *      floored surfaces slightly more solid than that skin's authored intent.
		 *      Raising mist to 0.92 means re-rolling the whole design-system output
		 *      (8 skins x 57 tokens), so the deviation stays: it is one step of one
		 *      slider on one skin. tests/client.smoke.test.cjs pins BOTH halves (the 0.90
		 *      seed AND 0.90 < floor) — move either side and that gate reddens and
		 *      forces the claim to be re-decided instead of silently reversed.
		 */
		const DIALOG_ALPHA_FLOOR = 0.92;
		/**
		 * Low-power mode's readability floor on the MENU material channel.
		 *
		 * The host paints dropdown / context menus from `--dsw-menu-surface-fill`
		 * (MenuSurface's `_material_*` layer: `background: var(--dsw-menu-surface-fill);
		 * backdrop-filter: var(--dsw-menu-backdrop-filter)`). Every shipped skin authors
		 * that token as a thin glass — 0.46 on the dark pairs, 0.58 on the light ones —
		 * and its legibility is carried by the BLUR, not by the alpha: the frost hides
		 * whatever sits behind the menu, so 46% only has to supply the tint.
		 *
		 * Issue #110's low-power switch removes every `backdrop-filter` on the page
		 * (`html[data-dsh-dream-skin-performance] *`, `!important`). With the frost
		 * gone the same 46% becomes a plastic film you read the page THROUGH — measured
		 * live on DSH 0.2.1: the menu panel computes to `rgba(39, 42, 48, 0.46)` with
		 * `backdrop-filter: none`, and the chat underneath is fully legible through it.
		 * That is the opposite of the switch's intent ("reduce transparency").
		 *
		 * Same shape as DIALOG_ALPHA_FLOOR: bound the CHANNEL, key it on the state that
		 * creates the need, and leave normal mode completely untouched — with the switch
		 * off, menus keep the 0.46 glass the skins were designed around.
		 */
		const MENU_LOWPOWER_FLOOR = 0.92;
		/**
		 * The slider's authority over the two FLOORED channels: `max(slider, floor)`
		 * while a wallpaper wash is on screen, the raw slider value when there is none
		 * (issue #100). The `--dsw-alias-bg-overlay` / `--dsw-specific-menu` legs keep
		 * calling readModalOpacity() directly — a see-through menu or scrim is a feature.
		 */
		function readDialogAlpha() {
			const alpha = readModalOpacity();
			return washActive ? Math.max(alpha, DIALOG_ALPHA_FLOOR) : alpha;
		}
		function applyModalOverlay(ctx) {
			const alpha = readModalOpacity();
			const current = ctx.theme.getTheme();
			const active = rawActiveTheme(current);
			const baseFor = (scheme) => {
				if (active && active.colorScheme === scheme && typeof active.tokens["--dsw-alias-bg-base"] === "string") {
					return active.tokens["--dsw-alias-bg-base"];
				}
				return BUILTIN_BASE[scheme];
			};
			const fillFor = (name, scheme) => {
				// `--dsw-menu-surface-fill` takes the same route as layer-2: keep the
				// skin's OWN menu hue and let only the alpha follow the weight. Falling
				// through to baseFor() would repaint the menu in the canvas base colour
				// (its 39,42,48 would become the canvas 17,19,23), which is a visible
				// hue shift rather than a readability fix.
				if ((name === "--dsw-alias-bg-layer-2" || name === "--dsw-menu-surface-fill") && active && active.colorScheme === scheme && typeof active.tokens[name] === "string") {
					const raw = active.tokens[name];
					// 10.5.1: only hand the skin's own layer-2 through when it
					// PARSES. Packs may legally declare hsl()/hsla() (themes-spec
					// accepts them), and toRgba's legacy fallback would ship such
					// a value through unchanged — alpha intact — so the slider
					// would silently stop affecting that skin's dialogs. Fall
					// back to the scheme base so the slider keeps full range.
					if (toRgbaStrict(raw, 1) !== null) return raw;
				}
				return baseFor(scheme);
			};
			const overrides = {};
			// Issue #98/#101: the floor belongs to the dialog/card channels; menus and
			// popovers keep the slider's full range, so 0% still means "see straight
			// through" there. Issue #100: readDialogAlpha() drops the floor entirely
			// while no wallpaper wash is on screen.
			for (const name of POPUP_TOKENS) {
				const weight = name === "--dsw-alias-bg-layer-2" ? readDialogAlpha() : alpha;
				overrides[name] = {
					light: toRgba(fillFor(name, "light"), weight),
					dark: toRgba(fillFor(name, "dark"), weight)
				};
			}
			// Low-power mode: the frost that made the 0.46 menu material readable is
			// gone, so bound that ONE channel here instead. The slider still tunes it
			// (max(slider, floor)), the skin's hue is preserved by fillFor(), and with
			// the switch off this override is not emitted at all — the menus keep the
			// authored glass look, and the other two slider legs keep their full travel.
			// 10.28.1 (issue #124): `--dsw-specific-menu` is the channel our own
			// `[data-composer-overlay]` rule paints the "/" command menu with, so it
			// gets the same low-power floor — otherwise the popup we just gave a
			// surface to would go flat AND see-through the moment the switch is on.
			if (readPerformanceMode()) {
				const menuWeight = Math.max(alpha, MENU_LOWPOWER_FLOOR);
				for (const name of ["--dsw-menu-surface-fill", "--dsw-specific-menu"]) {
					overrides[name] = {
						light: toRgba(fillFor(name, "light"), menuWeight),
						dark: toRgba(fillFor(name, "dark"), menuWeight)
					};
				}
			}
			// The "/" trigger menu is painted by our own `[data-composer-overlay]` rule
			// (issue #124); mirror the menu channel so the popup slider — and the
			// low-power floor above — reach that surface too.
			overrides[POPUP_FILL_VAR] = overrides["--dsw-specific-menu"];
			popupTokenOverrides = overrides;
			applyCombinedTokenOverrides(ctx);
		}
		//#endregion

		//#region dsh-dream-skin: image compression
		/**
		 * Downscale an image onto a canvas and return a JPEG data URL, so a
		 * wallpaper stays well inside the localStorage quota (≤ ~2MB).
		 */
		function compressImage(image, maxSide, quality) {
			const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
			const canvas = document.createElement("canvas");
			canvas.width = Math.max(1, Math.round(image.width * scale));
			canvas.height = Math.max(1, Math.round(image.height * scale));
			const context = canvas.getContext("2d");
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			return canvas.toDataURL("image/jpeg", quality);
		}

		/** Read a picked file into a compressed data URL (null on failure). */
		function readImageAsDataUrl(file, onDone) {
			const reader = new FileReader();
			reader.onerror = () => onDone(null);
			reader.onload = () => {
				const image = new Image();
				image.onerror = () => onDone(null);
				image.onload = () => {
					try {
						let dataUrl = compressImage(image, 1600, 0.75);
						if (dataUrl.length > 2000000) dataUrl = compressImage(image, 1000, 0.6);
						if (dataUrl.length > 2000000) dataUrl = compressImage(image, 800, 0.5);
						onDone(dataUrl);
					} catch {
						onDone(null);
					}
				};
				image.src = reader.result;
			};
			reader.readAsDataURL(file);
		}
		//#endregion

		//#region dsh-dream-skin: settings row stores
		/**
		 * Skin row slot store: a mirror of the theme service snapshot. The
		 * plugin's apply-world change listener is the only writer; the row
		 * component reads via props.useStore.
		 */
		function createSkinStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({
					skin: "system",
					revision: -1
				}),
				actions: {
					sync: (d, skin, revision) => {
						if (revision <= d.revision) return;
						d.skin = skin;
						d.revision = revision;
					}
				}
			});
		}

		/** Wallpaper row store: url + opacity + blur, written only by this plugin. */
		function createWallpaperStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({
					url: null,
					opacity: DEFAULT_WALLPAPER_OPACITY,
					blur: DEFAULT_WALLPAPER_BLUR,
					sidebarOpacity: DEFAULT_SIDEBAR_OPACITY,
					history: [],
					revision: -1
				}),
				actions: {
					sync: (d, url, opacity, blur, sidebarOpacity, history, revision) => {
						if (revision <= d.revision) return;
						d.url = url;
						d.opacity = opacity;
						d.blur = blur;
						d.sidebarOpacity = sidebarOpacity;
						d.history = history;
						d.revision = revision;
					}
				}
			});
		}
		//#endregion

		//#region dsh-dream-skin: settings rows
		/** Inline style sheet for the rows (kept dependency-free). */
		const styles = {
			/**
			 * One BLOCK (W5). Blocks are separated by spacing alone: the
			 * border that used to close every row is gone, because a rule now
			 * means "a zone starts here" and nothing else — the zone-opening
			 * block wears it through styles.zoneDivider.
			 */
			group: {
				display: "flex",
				flexDirection: "column",
				gap: "10px",
				padding: "14px 0"
			},
			/** The ONE rule that sits between two zones (never after the last one). */
			zoneDivider: {
				borderTop: "1px solid var(--dsw-alias-border-l2)"
			},
			/** The secondary 13px wording a control sits beside (shared). */
			rowText: { color: "var(--dsw-alias-label-secondary)", fontSize: "13px" },
			section: {
				display: "flex",
				flexDirection: "column",
				gap: "8px",
				width: "100%"
			},
			title: {
				color: "var(--dsw-alias-label-primary)",
				fontSize: "13px",
				fontWeight: 500,
				lineHeight: "20px"
			},
			/**
			 * Zone heading (W5): the first level of the section's shape on an <h3>.
			 * A zone has to read as the heavier level at a glance (m06450: the two
			 * levels used to be the same 14px/400 line, so only the number of rows
			 * under a title told them apart). Margin and padding stay pinned back to
			 * zero so the block's own padding keeps owning the vertical rhythm, and
			 * the NAVIGATION label is never duplicated here — the level change is
			 * still semantic (a real heading in the outline) plus type, not a box.
			 */
			zoneTitle: {
				color: "var(--dsw-alias-label-primary)",
				// 14px is the host default and the font-scale gate's ceiling (tests/desktop.fontscale.test.cjs):
				// the zone asserts its rank through weight 600 and the 24px line, never through bigger text.
				fontSize: "14px",
				fontWeight: 600,
				lineHeight: "24px",
				margin: "0",
				padding: "0"
			},
						hint: {
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				lineHeight: "18px"
			},
			/** A third-level label (path list, table head): a label, never a heading. */
			labelTitle: {
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				fontWeight: 500,
				lineHeight: "18px"
			},
			/**
			 * The entry table (m06450): a list of picked entries is a table, not a run
			 * of chips with a path stuffed between them. Header row + one row per
			 * entry, fixed columns, and the path column takes the remaining width so
			 * the whole path is readable instead of being clipped to one ellipsis.
			 */
			entryTable: {
				width: "100%",
				border: "1px solid var(--dsw-alias-border-l2)",
				borderRadius: "8px",
				overflow: "hidden"
			},
			entryHead: {
				display: "flex",
				alignItems: "center",
				gap: "12px",
				padding: "6px 10px",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "11px",
				lineHeight: "16px"
			},
			entryRow: {
				display: "flex",
				alignItems: "center",
				gap: "12px",
				padding: "8px 10px",
				borderTop: "1px solid var(--dsw-alias-border-l2)"
			},
			entryType: { flex: "0 0 auto", minWidth: "44px" },
			entryName: {
				flex: "0 1 auto",
				minWidth: "0",
				maxWidth: "34%",
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			},
			entryPath: {
				flex: "1",
				minWidth: "0",
				fontFamily: "monospace",
				fontSize: "12px",
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			},
			entryAction: { flex: "0 0 auto", marginLeft: "auto" },
			grid: {
				display: "flex",
				flexWrap: "wrap",
				gap: "12px"
			},
			card: {
				display: "flex",
				flexDirection: "column",
				alignItems: "center",
				gap: "8px",
				width: "104px",
				padding: "6px",
				borderRadius: "10px",
				background: "transparent",
				/** m00001 (user): the preset card is a tile of its own, so the outermost hairline is back — the preview inside keeps its own. */
				border: "1px solid var(--dsw-alias-border-l2)",
				cursor: "pointer",
				font: "inherit",
				boxSizing: "border-box",
				position: "relative"
			},
			cardSelected: {
				boxShadow: "0 0 0 2px var(--dsw-alias-brand-primary)",
				background: "rgba(127, 127, 127, 0.10)"
			},
			/**
			 * The focused card's ring. The card style no longer pins
			 * outline: none, so the browser's own ring is back; this adds the
			 * brand ring on top of it, because in a grid of near-identical
			 * swatches the UA ring alone is hard to place. Focus is component
			 * state (A10/A11), not a third stylesheet.
			 */
			cardFocused: {
				outline: "2px solid var(--dsw-alias-brand-primary)",
				outlineOffset: "2px"
			},
			cardCheck: {
				position: "absolute",
				top: "-4px",
				right: "-4px",
				width: "18px",
				height: "18px",
				borderRadius: "50%",
				background: "var(--dsw-alias-brand-primary)",
				color: "#ffffff",
				fontSize: "12px",
				lineHeight: "18px",
				textAlign: "center",
				fontWeight: 700
			},
			cardLabel: {
				color: "var(--dsw-alias-label-secondary)",
				fontSize: "12px",
				lineHeight: "16px",
				whiteSpace: "nowrap"
			},
			cardLabelSelected: {
				color: "var(--dsw-alias-label-primary)"
			},
			swatch: {
				width: "100%",
				height: "52px",
				borderRadius: "8px",
				boxSizing: "border-box",
				padding: "10px",
				/** m06923 (user): the preview needs its hairline back, or a skin whose base matches the panel has no edge at all. */
				border: "1px solid var(--dsw-alias-border-l2)",
				display: "flex",
				flexDirection: "column",
				justifyContent: "center",
				gap: "8px"
			},
			swatchLine: {
				height: "7px",
				borderRadius: "4px"
			},
			defaultSwatch: {
				width: "100%",
				height: "52px",
				borderRadius: "8px",
				boxSizing: "border-box",
				display: "flex",
				overflow: "hidden",
				border: "1px solid var(--dsw-alias-border-l2)"
			},
			button: {
				// m01852 (user): 按钮宽度自适应按钮文本. The zone bodies are flex COLUMNS, whose default
				// `align-items: stretch` pulls a button across the whole panel; an explicit width is the
				// one thing a stretch cannot override, so the control sizes to its own label — in a row
				// (where it was already shrink-to-fit) this changes nothing.
				width: "fit-content",
				maxWidth: "100%",
				// A FIXED height is the wrong shape for a label that is translated eight
				// ways: 「恢复出厂设置（保留导入内容）」 is 15 glyphs, and the narrowest
				// reported content column is 131px (tests pin the table), so that label is
				// three lines and `height: 32px` clips two of them. `minHeight` plus the
				// 6px vertical padding keeps a one-line label at exactly the 32px the rest of
				// the page was measured at (6 + 18 line box + 6 + 2 border), and lets a long
				// label grow instead of losing characters. Arithmetic, not eyeballing: the
				// tiers cannot be checked from a test that has no layout engine.
				height: "auto",
				minHeight: "32px",
				lineHeight: "18px",
				padding: "6px 14px",
				whiteSpace: "normal",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-button-elevated-fill)",
				color: "var(--dsw-alias-label-primary)",
				cursor: "pointer",
				font: "inherit",
				fontSize: "13px",
				boxSizing: "border-box"
			},
			buttonDanger: {
				color: "var(--dsw-alias-state-error-primary)"
			},
			/**
			 * Small control (round-5 UI unification): the compact sibling of
			 * `button` — SAME radius (8px), SAME border token, SAME font stack,
			 * only smaller so secondary actions read as one family with the
			 * primary 32px buttons instead of a second design language.
			 */
			tinyButton: {
				// Same shape rule as `button`: a card action labelled in eight languages
				// must be able to grow. One line still measures exactly 26px — a 24px line
				// box plus the 1px border top and bottom — so nothing on the page shifts.
				height: "auto",
				minHeight: "26px",
				padding: "0 10px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "transparent",
				color: "var(--dsw-alias-label-secondary)",
				cursor: "pointer",
				font: "inherit",
				fontSize: "12px",
				lineHeight: "24px",
				whiteSpace: "normal",
				boxSizing: "border-box"
			},
			/**
			 * ONE selected language for every choice control (round-5): brand
			 * border + a subtle brand wash — used by segmented options, the
			 * share-copied state and any toggleable chip, matching the big
			 * material cards so "selected" looks the same everywhere. The wash
			 * is a var() with a static rgba fallback (blue-team R5-5) instead
			 * of color-mix, so webviews without color-mix keep the wash.
			 */
			tinyButtonActive: {
				color: "var(--dsw-alias-brand-primary)",
				borderColor: "var(--dsw-alias-brand-primary)",
				background: "var(--dsw-alias-brand-primary-soft, rgba(124, 92, 255, 0.12))"
			},
			urlInput: {
				flex: 1,
				minWidth: "220px",
				height: "32px",
				padding: "0 10px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-primary)",
				font: "inherit",
				fontSize: "13px",
				boxSizing: "border-box"
			},
			/**
			 * The 背景形式 selector (m05444). It is a control that names its own value, so its
			 * width is the width of the longest option label — NOT the whole row. It used to
			 * borrow `urlInput`, whose `flex: 1` + 220px floor are right for a box that
			 * shares a line with its commit button and wrong for a select, which stretched
			 * across the panel. Same 32px language, same tokens, no flex and no floor.
			 */
			select: {
				height: "32px",
				padding: "0 10px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-primary)",
				font: "inherit",
				fontSize: "13px",
				boxSizing: "border-box",
				flex: "0 0 auto",
				maxWidth: "100%",
				textAlign: "center"
			},
			colorField: { display: "inline-flex", alignItems: "center", gap: "8px" },
			colorWell: {
				width: "48px",
				height: "32px",
				padding: 0,
				border: "1px solid var(--dsw-alias-border-l2)",
				borderRadius: "8px",
				background: "transparent",
				cursor: "pointer",
				boxSizing: "border-box"
			},
			urlInvalidHint: {
				color: "var(--dsw-alias-state-error-primary)",
				fontSize: "12px",
				lineHeight: "18px"
			},
			presetswatches: {
				width: "48px",
				height: "32px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				cursor: "pointer",
				padding: 0
			},
			historyThumb: {
				width: "56px",
				height: "36px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				cursor: "pointer",
				padding: 0,
				boxSizing: "border-box",
				backgroundSize: "cover",
				backgroundPosition: "center"
			},
			accentPreset: {
				width: "24px",
				height: "24px",
				borderRadius: "50%",
				border: "1px solid rgba(128,128,128,0.4)",
				cursor: "pointer",
				padding: 0,
				boxSizing: "border-box"
			},
			accentDot: {
				width: "22px",
				height: "22px",
				borderRadius: "50%",
				border: "1px solid var(--dsw-alias-border-l2)",
				boxSizing: "border-box",
				flex: "none"
			},
			/** The accent hex box (W7a): a real text input in the buttons' 32px language. */
			accentHex: {
				width: "92px",
				height: "32px",
				padding: "0 8px",
				borderRadius: "8px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-primary)",
				font: "inherit",
				fontSize: "13px",
				fontFamily: "ui-monospace, monospace",
				boxSizing: "border-box"
			},
			checkbox: {
				accentColor: "var(--dsw-alias-brand-primary)",
				width: "16px",
				height: "16px"
			},
			/** A switch's own label: input + wording as one click target, laid out like the row. */
			checkRow: {
				display: "flex",
				alignItems: "center",
				gap: "12px"
			},
			// W12: a path row is a tag plus the path itself, never an editable box.
			tag: {
				fontSize: "11px",
				padding: "2px 6px",
				borderRadius: "6px",
				background: "var(--dsw-alias-bg-layer-1)",
				color: "var(--dsw-alias-label-secondary)",
				flex: "0 0 auto"
			},
			pathText: {
				flex: "1",
				minWidth: "0",
				fontFamily: "monospace",
				fontSize: "12px",
				overflow: "hidden",
				textOverflow: "ellipsis",
				whiteSpace: "nowrap"
			},
			actionRow: {
				display: "flex",
				alignItems: "center",
				gap: "12px",
				flexWrap: "wrap"
			},
			/**
			 * The inline "undo my pinned choice" affordance. A real `button`, so it
			 * is reachable by Tab and by the shell's keyboard focus ring — a styled
			 * `span` with an onClick would be mouse-only on a row whose whole point
			 * is accessibility-adjacent settings.
			 */
			foldToggle: {
				display: "inline-flex",
				alignItems: "center",
				gap: "6px",
				alignSelf: "flex-start",
				background: "none",
				border: "none",
				padding: "2px 0",
				color: "var(--dsw-alias-label-secondary)",
				cursor: "pointer",
				font: "inherit",
				fontSize: "13px"
			},
			textAction: {
				background: "none",
				border: "none",
				color: "var(--dsw-alias-label-secondary)",
				cursor: "pointer",
				fontSize: "12px",
				padding: "0",
				textDecoration: "underline"
			},
			sliderRow: {
				display: "flex",
				alignItems: "center",
				gap: "12px",
				minWidth: "240px"
			},
			sliderLabel: {
				color: "var(--dsw-alias-label-secondary)",
				fontSize: "13px",
				whiteSpace: "nowrap",
				// F3 (round-7 review): auto width with a minimum — the fixed 90px
				// clipped the "?" help badge appended after longer labels
				// (输入框透明度/弹窗透明度) onto the slider track.
				minWidth: "90px",
				flex: "none"
			},
			range: { position: "relative", minWidth: 0, height: "25px", flex: 1, direction: "ltr" },
			rangeRail: { position: "absolute", top: "9.5px", right: "10px", left: "10px", height: "6px", borderRadius: "999px", background: "var(--dsw-alias-border-l2)", pointerEvents: "none" },
			rangeFill: { width: "var(--range-position)", height: "100%", borderRadius: "inherit", background: "var(--dsw-alias-brand-primary)" },
			rangeThumb: { position: "absolute", top: "50%", left: "var(--range-position)", width: "20px", height: "20px", boxSizing: "border-box", border: "2px solid var(--dsw-alias-brand-primary)", borderRadius: "50%", background: "var(--dsw-alias-bg-layer-2)", boxShadow: "0 2px 5px var(--dsw-alias-border-l2)", transform: "translate(-50%, -50%)" },
			rangeInput: { position: "absolute", inset: 0, width: "100%", height: "100%", margin: 0, padding: 0, opacity: 0, cursor: "pointer", touchAction: "none" },
			sliderValue: {
				color: "var(--dsw-alias-label-secondary)",
				fontSize: "12px",
				whiteSpace: "nowrap",
				width: "44px",
				textAlign: "right"
			},
			/**
			 * The slider row that also carries a NOTE under its track (m01584, user).
			 *
			 * The floor marker 「已到可读性下限 92%」 used to ride inside `format`, which puts it in the
			 * 44px value cell — nowrap'd, it could not fit, so it shoved the track and squeezed the row.
			 * It is a note now, i.e. a second line, and the row becomes a three-column grid so that
			 * line can be placed in the TRACK's column: it starts exactly where the track starts,
			 * whatever the label's width is, with no hand-measured padding. Grid (not the flex row +
			 * a wrapping basis-100% child) is what buys that — the flexible child would have started at
			 * the row's left edge, i.e. under the label, not under the slider the user asked to align to.
			 */
			sliderRowNote: {
				display: "grid",
				gridTemplateColumns: "auto minmax(0, 1fr) auto",
				alignItems: "center",
				columnGap: "12px",
				rowGap: "4px",
				minWidth: "240px"
			},
			sliderNote: {
				gridColumn: "2",
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				lineHeight: "18px"
			}
		};

		/**
		 * The viewport breakpoint behind the settings panel's narrow tiers (W4).
		 *
		 * The panel's content column is a pure function of the viewport —
		 * `min(559, vw - 289)` (panel 800 / nav 188 / padding 24 / scrollbar 5) — so ONE
		 * viewport query covers both narrow widths (311 at vw 600, 131 at vw 420). 680px
		 * is the last viewport whose column (391px) is too narrow for the wide rows'
		 * floors; above it the wide layout holds down to a 392px column.
		 */
		const COMPACT_LAYOUT_QUERY = "(max-width: 680px)";

		/**
		 * The narrow tier's override table (W4).
		 *
		 * A10 keeps the injected sheets at two and an inline style cannot carry a media
		 * query, so the narrow tiers get their own values instead — applied ONLY below
		 * the breakpoint, so the 559px panel keeps every value it shipped with. Each
		 * entry below replaces a floor or a single line that assumes that column:
		 * - `sliderRow.minWidth: 240` is what overflowed the 131px column, so the row may
		 *   wrap and the label takes a line of its own. The label also has to stop being
		 *   one unbreakable string: the widest shipped label is 161px (German, measured),
		 *   wider than the whole narrow column;
		 * - `urlInput.minWidth: 220` is the same failure for the link box: the box asks
		 *   for a whole line and the button that commits it takes the next one;
		 * - the two material cards stack instead of halving the column.
		 * The 96px card grids and the chip rows already wrap, so they need no entry.
		 */
		const narrowStyles = {
			sliderRow: { flexWrap: "wrap", minWidth: "0" },
			sliderLabel: { flexBasis: "100%", minWidth: "0", whiteSpace: "normal", overflowWrap: "anywhere" },
			// The slider's note (m01584) is a wrapping row child here, so it asks for the whole line.
			sliderNote: { flexBasis: "100%", minWidth: "0" },
			input: { minWidth: "0", flex: "1 1 100%" },
			inputAction: { flex: "1 1 auto" },
			materialCard: { flexBasis: "100%" }
		};

		/**
		 * The link / path / number box beside its commit button (W4). The wide style
		 * keeps the shipped 220px floor — it only binds above the 559px column — while
		 * the narrow tier drops the floor and asks for a whole line: that is what keeps
		 * the box inside the 131px column. `extra` is the call site's own shape.
		 */
		function boxStyle(narrow, extra) {
			const base = narrow ? { ...styles.urlInput, ...narrowStyles.input } : styles.urlInput;
			return extra ? { ...base, ...extra } : base;
		}

		/**
		 * The button that commits the box beside it: unchanged on the wide panel,
		 * taking the following line below the breakpoint (W4).
		 */
		function inputActionStyle(narrow) {
			return narrow ? { ...styles.button, ...narrowStyles.inputAction } : styles.button;
		}

		/**
		 * Whether the settings panel is in a narrow tier right now (W4).
		 *
		 * One `matchMedia` query drives every narrow row. The first value is read during
		 * render (so the first frame is already right) and the change listener keeps it
		 * right while the window resizes. No `matchMedia` at all resolves to WIDE: that
		 * is the layout this panel has always shipped, so the fallback must not be the
		 * tier that restacks rows. The listener is owned by the component that asked, so
		 * unmounting it releases exactly its own subscription.
		 */
		function useCompactLayout() {
			const mql = mediaQuery(COMPACT_LAYOUT_QUERY);
			const state = (0, _react.useState)(mql !== null && mql.matches === true);
			const setCompact = state[1];
			(0, _react.useEffect)(() => {
				if (mql === null) return undefined;
				const onChange = (event) => setCompact(event.matches === true);
				if (typeof mql.addEventListener === "function") {
					mql.addEventListener("change", onChange);
					return () => mql.removeEventListener("change", onChange);
				}
				// Safari below 14 only has the deprecated pair.
				if (typeof mql.addListener === "function") {
					mql.addListener(onChange);
					return () => mql.removeListener(onChange);
				}
				return undefined;
			}, []);
			return state[0];
		}

		/** Mini palette preview driven by one skin's token table. */
		function Swatch({ tokens }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				style: {
					...styles.swatch,
					background: tokens["--dsw-alias-bg-layer-1"],
					border: `1px solid ${tokens["--dsw-alias-border-l2"]}`
				},
				children: [
					(0, react_jsx_runtime.jsx)("div", {
						style: {
							...styles.swatchLine,
							width: "70%",
							background: tokens["--dsw-alias-label-primary"],
							opacity: 0.85
						}
					}),
					(0, react_jsx_runtime.jsx)("div", {
						style: {
							...styles.swatchLine,
							width: "45%",
							background: tokens["--dsw-alias-brand-primary"]
						}
					}),
					(0, react_jsx_runtime.jsx)("div", {
						style: {
							...styles.swatchLine,
							width: "55%",
							background: tokens["--dsw-alias-label-secondary"],
							opacity: 0.55
						}
					})
				]
			});
		}

		/** "Default" chip: follow the built-in appearance (light + dark halves). */
		function DefaultSwatch() {
			return (0, react_jsx_runtime.jsxs)("div", {
				style: styles.defaultSwatch,
				children: [
					(0, react_jsx_runtime.jsx)("div", { style: { flex: 1, background: "#f4f4f5" } }),
					(0, react_jsx_runtime.jsx)("div", { style: { flex: 1, background: "#1c1c20" } })
				]
			});
		}

		/**
		 * One selectable skin card. Focus arrives as a prop (the row owns the state), so the card
		 * itself stays a plain button whose ring is a style, not a stylesheet rule.
		 */
		function SkinCard({ skin, selected, focused, onSelect, onFocus, onBlur, t }) {
			return (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				onClick: onSelect,
				onFocus,
				onBlur,
				"aria-pressed": selected,
				style: {
					...styles.card,
					...(selected ? styles.cardSelected : {}),
					...(focused ? styles.cardFocused : {})
				},
				children: [
					selected ? (0, react_jsx_runtime.jsx)("span", {
						style: styles.cardCheck,
						children: "✓"
					}) : null,
					(0, react_jsx_runtime.jsx)(Swatch, { tokens: skin.tokens }),
					(0, react_jsx_runtime.jsx)("span", {
						style: {
							...styles.cardLabel,
							...(selected ? styles.cardLabelSelected : {})
						},
						children: t(`skin.${skin.id}`)
					})
				]
			});
		}

		/**
		 * Skin picker row registered into the Settings → General item slot,
		 * right after the built-in Appearance row: title + a "Default" chip and
		 * one swatch card per curated skin.
		 */
		function SkinRow({ t, setSkin, useStore }) {
			const skin = useStore((s) => s.skin);
			const selected = SKINS.some((candidate) => candidate.id === skin) ? skin : null;
			// Which card holds the keyboard focus. Component state, not a stylesheet: the row owns it
			// so the default chip and the swatch cards share one ring implementation.
			const focusState = (0, _react.useState)(null);
			const focusedCard = focusState[0];
			const setFocusedCard = focusState[1];
			const onCardFocus = (id) => () => setFocusedCard(id);
			const onCardBlur = () => setFocusedCard(null);
			return (0, react_jsx_runtime.jsxs)("div", {
				style: blockStyle(false),
				children: [
					// W5 zone 1: 「主题与配色」— the first zone, so no rule above it.
					ZoneHeading({ title: t("zone.theme") }),
					SectionHeading({ title: t("skin.title") }),
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.grid,
						children: [
							(0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								onClick: () => setSkin(DEFAULT_SKIN),
								onFocus: onCardFocus(DEFAULT_SKIN),
								onBlur: onCardBlur,
								"aria-pressed": selected === null,
								style: {
									...styles.card,
									...(selected === null ? styles.cardSelected : {}),
									...(focusedCard === DEFAULT_SKIN ? styles.cardFocused : {})
								},
								children: [
									(0, react_jsx_runtime.jsx)(DefaultSwatch, {}),
									(0, react_jsx_runtime.jsx)("span", {
										style: {
											...styles.cardLabel,
											...(selected === null ? styles.cardLabelSelected : {})
										},
										children: t("skin.default")
									})
								]
							}),
							skinsInCardOrder().map((skinDefinition) => (0, react_jsx_runtime.jsx)(SkinCard, {
								skin: skinDefinition,
								selected: selected === skinDefinition.id,
								focused: focusedCard === skinDefinition.id,
								onSelect: () => setSkin(skinDefinition.id),
								onFocus: onCardFocus(skinDefinition.id),
								onBlur: onCardBlur,
								t
							}, skinDefinition.id))
						]
					})
				]
			});
		}

		/**
		 * "?" help badge (round-6): hover reveals a native-title tooltip.
		 * ALL explanatory copy lives in these badges now — no persistent hint
		 * paragraphs, the settings page stays scannable (cognitive-cost review).
		 * Reachability (blue-team F2): the visible "?" carries aria-label, so
		 * screen-reader users get the full text; mouse users get the native
		 * tooltip. Chromium does NOT show a title tooltip on keyboard focus —
		 * the badge is still tabbable so SR focus rings announce it, but the
		 * copy itself is authored for hover/screen-reader consumption.
		 */
		function HelpDot({ text }) {
			return (0, react_jsx_runtime.jsx)("span", {
				title: text,
				"aria-label": text,
				role: "note",
				tabIndex: 0,
				style: {
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					width: "15px",
					height: "15px",
					marginLeft: "5px",
					borderRadius: "50%",
					border: "1px solid var(--dsw-alias-border-l2, #666)",
					color: "var(--dsw-alias-label-secondary)",
					fontSize: "10px",
					lineHeight: "1",
					cursor: "help",
					userSelect: "none",
					flex: "none",
					verticalAlign: "middle"
				},
				children: "?"
			});
		}

		/**
		 * The text plus optional "?" badge a heading carries (W5). ONE
		 * construction behind both heading levels, so a block title and a zone
		 * title can never disagree about which badge they wear or how it is
		 * announced. The badge is the ONE HelpDot, so a heading can never grow a
		 * hand-rolled look-alike again (W3).
		 */
		function headingParts(title, help) {
			if (!help) return title;
			return [
				title,
				(0, react_jsx_runtime.jsx)(HelpDot, { text: help })
			];
		}

		/**
		 * Group heading (shared, W3): the title line a group opens with, plus the
		 * optional "?" badge. A plain function, not a component: it is expanded
		 * during the calling row's own render pass, so the heading node is created
		 * exactly where the row used to create it.
		 */
		function SectionHeading({ title, help }) {
			return (0, react_jsx_runtime.jsx)("div", { style: styles.title, children: headingParts(title, help) });
		}

		/**
		 * Zone heading (W5): the first level of the section's new shape —
		 * 「主题与配色 / 玻璃效果 / 背景与壁纸 / 导入与导出」. It is an <h3> carrying
		 * the block title's own type (styles.zoneTitle pins the UA's heading
		 * margin, padding and bold weight back to it), so the level change is a
		 * semantic one: the section now HAS an outline for a screen reader
		 * instead of six same-looking divs. A plain function, like
		 * SectionHeading, expanded during the calling row's render pass.
		 */
		function ZoneHeading({ title, help }) {
			return (0, react_jsx_runtime.jsx)("h3", { style: styles.zoneTitle, children: headingParts(title, help) });
		}

		/**
		 * The wrapper style of one block (W5). `divided` is for the block that
		 * OPENS a zone other than the first: it draws the ONE rule that separates
		 * two zones. Blocks inside a zone are separated by spacing alone, and the
		 * last zone never ends on a rule — which is why the rule is a border-TOP
		 * on the zone opener rather than a border-bottom on every block.
		 */
		function blockStyle(divided) {
			return divided ? { ...styles.group, ...styles.zoneDivider } : styles.group;
		}

		//#region dsh-dream-skin: notices
		/**
		 * The plugin's OWN toast. `.agent-runtime/AGENTS.md` §12 forbids the browser's native alert dialog
		 * end: a native modal blocks the page, ignores the active skin, and lands on top of whatever the
		 * host is doing. Every alert this bundle used to raise — a refused rotation source, a wallpaper
		 * link that will not load, a theme pack that cannot be imported — lands here instead: one card at
		 * the bottom of the window, dismissed on its own after NOTICE_MS or on a click.
		 *
		 * ONE array, two readers: noticeLog is what the diagnostics print, and
		 * `window.__DSH_DREAM_SKIN_NOTICES__` HOLDS THAT SAME ARRAY (not a copy), so a caller that clears
		 * the log also clears what a reader sees. Empty text is dropped, so a missing dictionary entry
		 * can never raise an empty card.
		 */
		const NOTICE_LIMIT = 8;
		const NOTICE_MS = 2900;
		const noticeLog = [];
		let noticeEl = null;
		let noticeTimer = null;
		/**
		 * The card's own style. Colours come from the host tokens so the card follows the active skin,
		 * and every value keeps a fallback for a host that ships without them. No font-size on purpose:
		 * the card inherits the host's type ladder (tests/desktop.fontscale.test.cjs guards the bundle
		 * against declaring its own).
		 */
		function noticeCardStyle() {
			return {
				position: "fixed",
				left: "50%",
				bottom: "32px",
				transform: "translateX(-50%)",
				zIndex: "2147483000",
				maxWidth: "min(420px, calc(100vw - 48px))",
				padding: "10px 14px",
				borderRadius: "10px",
				border: "1px solid var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.28))",
				background: "var(--dsw-alias-bg-layer-2, rgba(24, 24, 28, 0.92))",
				color: "var(--dsw-alias-label-primary, #ffffff)",
				boxShadow: "0 12px 28px rgba(0, 0, 0, 0.28)",
				whiteSpace: "pre-wrap",
				pointerEvents: "auto",
				cursor: "pointer"
			};
		}
		/** The ONE card. Created on first use; a second notice reuses it rather than stacking a queue. */
		function noticeSurface() {
			if (noticeEl) return noticeEl;
			let doc = null;
			try { doc = typeof document === "undefined" ? null : document; } catch (err) { doc = null; }
			if (!doc || !doc.body || typeof doc.createElement !== "function") return null;
			const el = doc.createElement("div");
			el.setAttribute("role", "status");
			el.setAttribute("aria-live", "polite");
			el.setAttribute("data-dsh-dream-skin-notice", "");
			Object.assign(el.style, noticeCardStyle());
			el.onclick = () => dismissNotice();
			noticeEl = el;
			return el;
		}
		function dismissNotice() {
			if (noticeTimer !== null) { clearTimeout(noticeTimer); noticeTimer = null; }
			const el = noticeEl;
			noticeEl = null;
			if (!el) return;
			if (typeof el.remove === "function") el.remove();
			else if (el.parentElement && typeof el.parentElement.removeChild === "function") el.parentElement.removeChild(el);
		}
		/**
		 * Show one notice. Never throws: a page without a body (the plugin also runs inside the host's
		 * worker-side apply) still records the message in noticeLog, which is where both the diagnostics
		 * and the tests read it.
		 */
		function announceNotice(text) {
			const message = text == null ? "" : String(text);
			if (message === "") return;
			noticeLog.push(message);
			while (noticeLog.length > NOTICE_LIMIT) noticeLog.shift();
			try {
				if (typeof window !== "undefined") window.__DSH_DREAM_SKIN_NOTICES__ = noticeLog;
			} catch (err) { /* a frozen window is not a reason to lose the message */ }
			const el = noticeSurface();
			if (!el) return;
			el.textContent = message;
			let body = null;
			try { body = typeof document === "undefined" ? null : document.body; } catch (err) { body = null; }
			if (body && el.parentElement !== body) body.appendChild(el);
			if (noticeTimer !== null) clearTimeout(noticeTimer);
			noticeTimer = setTimeout(dismissNotice, NOTICE_MS);
			if (noticeTimer && typeof noticeTimer.unref === "function") noticeTimer.unref();
		}
		//#endregion

		/** One note line (shared): the copy under a control — hint, or the error-coloured refusal. */
		function NoteLine({ text, warn }) {
			return (0, react_jsx_runtime.jsx)("div", { style: warn ? styles.urlInvalidHint : styles.hint, children: text });
		}

		/**
		 * One switch row (shared, W3): the checkbox and its wording as ONE <label>,
		 * so clicking the text toggles the switch and the wording is its
		 * accessible name. `trailing` is attached OUTSIDE that label, inside the
		 * row wrapper: a button inside a label is not part of its activation, so
		 * the low-power row's "automatic" note / hand-it-back action lives there.
		 * A plain function: expanded during the caller's render pass.
		 */
		function CheckRow({ label, checked, onChange, rowStyle, trailing }) {
			const row = (0, react_jsx_runtime.jsxs)("label", {
				style: rowStyle || styles.actionRow,
				children: [
					(0, react_jsx_runtime.jsx)("input", {
						type: "checkbox",
						checked,
						style: styles.checkbox,
						onChange: (event) => onChange(event.target.checked)
					}),
					(0, react_jsx_runtime.jsx)("span", {
						style: styles.rowText,
						children: label
					})
				]
			});
			if (trailing === undefined || trailing === null) return row;
			return (0, react_jsx_runtime.jsxs)("div", {
				style: styles.actionRow,
				children: [row, trailing]
			});
		}

		/**
		 * Lateral single-choice group (shared, W3): one chip per option, exactly
		 * one announced as pressed, all in the ONE selected language every choice
		 * control in this panel speaks (styles.tinyButton + tinyButtonActive).
		 *
		 * Returns the chips as an ARRAY and no wrapper, because the rotation-order
		 * group shares its row with an interval box and an action — so each call
		 * site keeps its own container and the DOM does not move. A plain
		 * function: the chips are created during the caller's render pass.
		 */
		/**
		 * A colour well and the ONE button that commits it (m06923, user feedback):
		 * input[type=color] streams a value for every pixel the pointer drags inside
		 * the palette, and each stream used to write a 最近使用 entry — one drag could
		 * fill the strip. The well now only moves the draft IT owns; 应用 is the single
		 * click that reaches the store, so one deliberate colour is one entry.
		 */
		function ColorField({ t, value, ariaLabel, onApply }) {
			const colorDraftState = (0, _react.useState)(null);
			const draft = colorDraftState[0];
			const setDraft = colorDraftState[1];
			return (0, react_jsx_runtime.jsxs)("span", {
				style: styles.colorField,
				children: [
					(0, react_jsx_runtime.jsx)("input", {
						type: "color",
						"aria-label": ariaLabel,
						value: draft === null ? value : draft,
						style: styles.colorWell,
						onChange: (event) => setDraft(event.target.value)
					}),
					(0, react_jsx_runtime.jsx)("button", {
						type: "button",
						style: styles.tinyButton,
						disabled: draft === null,
						onClick: () => {
							if (draft === null) return;
							onApply(draft);
							setDraft(null);
						},
						children: t("accent.apply")
					})
				]
			});
		}

		function Choose({ options, value, onPick }) {
			return options.map((option) => (0, react_jsx_runtime.jsxs)("button", {
				type: "button",
				"aria-pressed": value === option.id,
				style: {
					...styles.tinyButton,
					...(value === option.id ? styles.tinyButtonActive : {})
				},
				onClick: () => onPick(option.id),
				children: [option.label]
			}, option.id));
		}

		/**
		 * A closed-by-default group: one disclosure line that owns the controls under it.
		 * The settings page shows what most people change and puts the rest one click away
		 * (the per-surface opacity sliders). Open/closed is view state only.
		 * An ELEMENT, not a call: it owns a hook, and its callers mount it conditionally.
		 */
		function Fold({ label, children }) {
			const [open, setOpen] = (0, _react.useState)(false);
			return (0, react_jsx_runtime.jsxs)("div", {
				style: styles.section,
				children: [
					(0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						"aria-expanded": open,
						"data-dream-skin-fold": "",
						style: styles.foldToggle,
						onClick: () => setOpen(!open),
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								"aria-hidden": true,
								style: { display: "inline-block", width: "10px", transition: "transform 0.15s", transform: open ? "rotate(90deg)" : "none" },
								children: "›"
							}),
							(0, react_jsx_runtime.jsx)("span", { children: label })
						]
					}),
					open ? children : null
				]
			});
		}

		let wallpaperPreviewCleanup = null;

		/**
		 * Live wallpaper preview, contributed by @ppy-web (PR #126): while one of the
		 * two wallpaper sliders is being dragged, hide the settings dialog so the
		 * chat page (and the wallpaper behind it) is visible, and re-show ONLY the
		 * slider's own row as a floating chip. Everything is done with attributes on
		 * the nodes that already exist — the range input is never moved, removed or
		 * reparented, because doing that interrupts the native drag mid-gesture.
		 *
		 * The shape of the host's settings dialog is measured, not assumed: on
		 * 0.2.0-rc.1 `dsh-client-ui-settings-general/lib/client.js` portals
		 * `div[role="presentation"].overlay` containing `div.mask` and
		 * `div[role="dialog"][aria-modal="true"].panel`. So the mask is a SIBLING of
		 * the dialog and hiding only the dialog would leave the dimming layer over
		 * the page — `root` therefore climbs to the presentation wrapper when it is
		 * there. The same structure exists in `dsh-client-ui-primitives`' Modal.
		 *
		 * Pointer-only on purpose: `visibility: hidden` takes the whole subtree out
		 * of the accessibility tree AND blurs whatever inside it had focus, so a
		 * keyboard-triggered preview would drop focus out of the slider after one
		 * arrow press (measured behaviour of hidden focused elements, not a guess).
		 * Keyboard users adjust with the value readout already next to the slider.
		 */
		function beginWallpaperPreview(input, onFinish) {
			if (wallpaperPreviewCleanup) wallpaperPreviewCleanup();
			const dialog = input.closest('[role="dialog"], [aria-modal="true"]');
			if (!dialog) return null;
			const row = input.closest("[data-dsh-dream-skin-slider]") || input.parentElement;
			const root = dialog.parentElement?.getAttribute("role") === "presentation" ? dialog.parentElement : dialog;
			const attr = "data-dsh-dream-skin-wallpaper-preview";
			const marked = [];
			const mark = (node, value) => {
				marked.push([node, node.getAttribute(attr)]);
				node.setAttribute(attr, value);
			};
			mark(root, "root");
			for (let node = row.parentElement; node && node !== root; node = node.parentElement) mark(node, "path");
			mark(row, "row");
			const listeners = [];
			const finish = () => {
				for (const [target, type, listener] of listeners) target.removeEventListener(type, listener, true);
				listeners.length = 0;
				for (const [node, previous] of marked) {
					if (previous === null) node.removeAttribute(attr);
					else node.setAttribute(attr, previous);
				}
				marked.length = 0;
				if (wallpaperPreviewCleanup === finish) wallpaperPreviewCleanup = null;
				onFinish();
			};
			const listen = (target, type, listener = finish) => {
				target.addEventListener(type, listener, true);
				listeners.push([target, type, listener]);
			};
			listen(document, "pointerup");
			listen(document, "pointercancel");
			listen(window, "blur");
			listen(document, "visibilitychange", () => { if (document.hidden) finish(); });
			listen(document, "keydown", (event) => { if (event.key === "Escape") finish(); });
			wallpaperPreviewCleanup = finish;
			return finish;
		}

		/** Pointer handling makes track clicks jump consistently, including Firefox. */
		function Range({ value, min = 0, max = 100, step = 1, format = (v) => `${v}%`, onChange, inputProps = {} }) {
			const pointer = (0, _react.useRef)(null);
			const percent = (v) => Math.max(0, Math.min(100, (v - min) / (max - min) * 100));
			const update = (input) => {
				const next = Number(input.value);
				input.parentElement.style.setProperty("--range-position", `${percent(next)}%`);
				onChange(next);
			};
			const move = (event) => {
				const drag = pointer.current;
				if (!drag || drag.id !== event.pointerId) return;
				if (!(event.buttons & 1)) { finish(event); return; }
				const input = event.currentTarget;
				if (Math.abs(event.clientX - drag.startX) > 2) input.parentElement.setAttribute("data-dragging", "");
				const ratio = Math.max(0, Math.min(1, (event.clientX - drag.offset - drag.left) / drag.width));
				input.value = String(Math.max(min, Math.min(max, min + Math.round(ratio * (max - min) / step) * step)));
				update(input);
			};
			const finish = (event) => {
				pointer.current = null;
				event.currentTarget.parentElement.removeAttribute("data-dragging");
			};
			return (0, react_jsx_runtime.jsxs)("div", {
				className: "dsh-dream-skin-range",
				style: { ...styles.range, "--range-position": `${percent(value)}%` },
				children: [
					(0, react_jsx_runtime.jsxs)("div", {
						className: "dsh-dream-skin-range-rail",
						style: styles.rangeRail,
						"aria-hidden": true,
						children: [
							(0, react_jsx_runtime.jsx)("div", { className: "dsh-dream-skin-range-fill", style: styles.rangeFill }),
							(0, react_jsx_runtime.jsx)("div", { className: "dsh-dream-skin-range-thumb", style: styles.rangeThumb }),
						]
					}),
					(0, react_jsx_runtime.jsx)("input", {
						...inputProps,
						type: "range", min, max, step, value,
						style: styles.rangeInput,
						"aria-valuetext": format(value),
						onChange: (event) => update(event.currentTarget),
						onPointerDown: (event) => {
							if (event.button !== 0 || event.isPrimary === false) return;
							event.preventDefault();
							const input = event.currentTarget;
							const rect = input.getBoundingClientRect();
							const width = Math.max(1, rect.width - 20);
							const center = rect.left + 10 + width * percent(Number(input.value)) / 100;
							const onThumb = Math.abs(event.clientX - center) <= 14;
							pointer.current = { id: event.pointerId, startX: event.clientX, left: rect.left + 10, width, offset: onThumb ? event.clientX - center : 0 };
							if (onThumb) input.parentElement.setAttribute("data-dragging", "");
							input.focus({ preventScroll: true });
							input.setPointerCapture(event.pointerId);
							inputProps.onPointerDown?.(event);
							if (!onThumb) move(event);
						},
						onPointerMove: move,
						onPointerUp: (event) => { finish(event); inputProps.onPointerUp?.(event); },
						onPointerCancel: (event) => { finish(event); inputProps.onPointerCancel?.(event); },
						onLostPointerCapture: (event) => { finish(event); inputProps.onLostPointerCapture?.(event); },
						onBlur: (event) => { finish(event); inputProps.onBlur?.(event); }
					})
				]
			});
		}

		/**
		 * One labeled slider (opacity or blur).
		 *
		 * a11y (W2): a bare range input is announced as "slider, 60, no label" —
		 * the wording lives in a sibling span and the number on screen is a
		 * FORMATTED derivative of the stored value (the opacity channels are
		 * shown inverted, blur carries a unit). So the input names itself with
		 * the label text (aria-label) and reports the DISPLAYED string as
		 * aria-valuetext, which is what a screen reader reads instead of the
		 * raw value. `shown` is computed once so the printed value and the
		 * spoken value cannot drift.
		 */
		function Slider({ label, value, min, max, step, format, onChange, help, note, previewWallpaper = false }) {
			const shown = format(value);
			// W4: the narrow tier restacks this row (narrowStyles); the wide tier does not change.
			const narrow = useCompactLayout();
			const preview = (0, _react.useRef)(null);
			const finishPreview = () => { preview.current?.(); preview.current = null; };
			// Stable callback ref: a value update must not end an in-flight preview.
			const inputRef = (0, _react.useMemo)(() => (node) => { if (node === null) finishPreview(); }, []);
			const startPreview = (event) => {
				if (previewWallpaper && !preview.current) preview.current = beginWallpaperPreview(event.currentTarget, () => { preview.current = null; });
			};
			// m01584 (user): a note gets its own line under the track. The wide tier places it in
			// the track column (styles.sliderRowNote); the narrow tier is already a wrapping flex
			// row, so there it takes a whole line of its own.
			return (0, react_jsx_runtime.jsxs)("div", {
				"data-dsh-dream-skin-slider": "",
				style: narrow ? { ...styles.sliderRow, ...narrowStyles.sliderRow } : (note ? styles.sliderRowNote : styles.sliderRow),
				children: [
					(0, react_jsx_runtime.jsxs)("span", {
						style: narrow ? { ...styles.sliderLabel, ...narrowStyles.sliderLabel } : styles.sliderLabel,
						children: [
							label,
							help ? (0, react_jsx_runtime.jsx)(HelpDot, { text: help }) : null
						]
					}),
					(0, react_jsx_runtime.jsx)(Range, {
						min,
						max,
						step,
						value,
						format,
						onChange,
						inputProps: {
							ref: inputRef,
							"aria-label": label,
							onPointerDown: (event) => { if (event.button === 0 && event.isPrimary !== false) startPreview(event); },
							onPointerUp: finishPreview,
							onPointerCancel: finishPreview,
							onLostPointerCapture: finishPreview,
							onBlur: finishPreview
						}
					}),
					(0, react_jsx_runtime.jsx)("span", {
						style: styles.sliderValue,
						children: shown
					}),
					note ? (0, react_jsx_runtime.jsx)("span", {
						style: narrow ? { ...styles.sliderNote, ...narrowStyles.sliderNote } : styles.sliderNote,
						children: note
					}) : null
				]
			});
		}

		/**
		 * Wallpaper row: it OPENS the 「背景与壁纸」 zone, and that is all it does now (W8).
		 *
		 * The zone used to print THREE stacked titles — `ZoneHeading(背景与壁纸)` here, then a
		 * `SectionHeading(背景图片（壁纸）)` on this row, then a `SectionHeading(高级壁纸（URL / 渐变）)`
		 * on the row below — and the last two read as one feature told twice (user review). So the
		 * zone is ONE title, and the whole body lives on the next row in slot order
		 * (`WallpaperAdvancedRow`): the 背景形式 selector first, then the branch that form IS, the
		 * local file picker included, under 固定图片 → 图片来源=本地图片 where the design tree puts it.
		 *
		 * What stays HERE is the section-wide storage warning. It is read at RENDER time — a quota
		 * failure lands during apply(), so by the time the user opens this panel the line is there —
		 * it is not about the wallpaper alone, and it belongs under the heading that opens the zone.
		 * The reactive channel is `__DSH_DREAM_SKIN_STATUS__.storageError`.
		 */
		function WallpaperRow({ t }) {
			return (0, react_jsx_runtime.jsxs)("div", {
				// m02439 (user): this block is the zone TITLE and nothing else, so it hands the
				// bottom padding of a paragraph block back — a title needs to sit close to the first
				// control it introduces, not one full block away from it.
				style: { ...blockStyle(true), paddingBottom: "2px" },
				children: [
					// W5 zone 3: 「背景与壁纸」— this block opens it, so it wears the rule. W8: the
					// round-6 hint paragraph stays collapsed into the "?" badge, so the zone keeps ONE
					// title line and its explanation stays one hover away.
					ZoneHeading({ title: t("zone.wallpaper"), help: t("background.hint") }),
					lastStorageError ? NoteLine({ text: t("storage.hint") }) : null
				]
			});
		}

		/**
		 * Glass-effect row: ONE group holding every translucency control —
		 * material preset (default / frosted / liquid glass), wallpaper
		 * opacity + blur, sidebar opacity (with its link toggle), composer
		 * (input box) opacity and popup opacity. Every slider reads as an
		 * opacity: higher = more solid, lower = more see-through.
		 * State is read through useStore (the host slot contract, same as every
		 * other row) — the injected bag only carries the action callbacks.
		 */
		function GlassRow({ t, setMaterialPreset, setOpacity, setBlur, setSidebarOpacity, setSidebarLink, setComposerOpacity, setModalOpacity, setPerformance, setPerformanceAuto, useStore }) {
			const materialPreset = useStore((s) => s.materialPreset);
			const opacity = useStore((s) => s.opacity);
			const blur = useStore((s) => s.blur);
			const sidebarOpacity = useStore((s) => s.sidebarOpacity);
			const composerOpacity = useStore((s) => s.composerOpacity);
			const modalOpacity = useStore((s) => s.modalOpacity);
			const performance = useStore((s) => s.performance);
			const performanceAuto = useStore((s) => s.performanceAuto);
			const [sidebarLink, setLink] = (0, _react.useState)(readSidebarLink());
			// W4: the material cards halve the column above the breakpoint and stack below it.
			// Read after the existing state so this row's cells keep their positions.
			const narrow = useCompactLayout();
			return (0, react_jsx_runtime.jsxs)("div", {
				style: blockStyle(true),
				children: [
					// W5 zone 2: 「玻璃效果」— the zone and the block are the same thing
					// here, so glass.title is the ZONE heading (badge included: the ONE
					// shared HelpDot), not a block title under a second copy of itself.
					ZoneHeading({ title: t("glass.title"), help: t("glass.help") }),
					// W8 (user review): the material went back to TWO BIG preview cards. W7a had shrunk
					// the two 44px-lens cards into 30×18 chips in `styles.tinyButton` and the user could
					// no longer see what either material does. A card takes HALF the column
					// (flex: 1 1 0 → ~275×115 at the shipped column width) and its glass lens is a real
					// 44px pane you look THROUGH: the ribbon backdrop stays sharp ("the wallpaper") and
					// the pane on top is an actual backdrop-filter, exactly like the composer glass.
					// Still ONE entry — one group, two cards, one pressed (the W7a rule kept): material
					// is STYLE-ONLY (round 5), so clicking never moves a slider value.
					(0, react_jsx_runtime.jsxs)("div", {
						style: { ...styles.actionRow, gap: "10px" },
						children: MATERIAL_PRESETS.map((preset) => {
							const active = materialPreset === preset.id;
							return (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								"aria-pressed": active,
								// material.hint lives as the card's hover tooltip.
								title: t("material.hint"),
								style: {
									// Half the row above the breakpoint, a whole line below it (W4).
									flex: "1 1 0",
									display: "flex",
									flexDirection: "column",
									alignItems: "stretch",
									gap: "8px",
									padding: "10px",
									borderRadius: "10px",
									border: active
										? "1.5px solid var(--dsw-alias-brand-primary, #7c5cff)"
										: "1px solid var(--dsw-alias-border-l2, #666)",
									background: "transparent",
									color: "inherit",
									cursor: "pointer",
									textAlign: "left",
									font: "inherit",
									// The selected card keeps the brand wash RING, so "which material am I
									// on" is unmistakable at a glance — the fact the chips lost.
									boxShadow: active ? "0 0 0 3px var(--dsw-alias-brand-primary-soft, rgba(124, 92, 255, 0.18))" : "none",
									...(narrow ? narrowStyles.materialCard : {})
								},
								onClick: () => setMaterialPreset(preset.id),
								children: [
									(0, react_jsx_runtime.jsx)("span", {
										"aria-hidden": true,
										style: {
											position: "relative",
											display: "block",
											height: "44px",
											borderRadius: "7px",
											overflow: "hidden",
											// Sharp spectrum ribbon backdrop — NOT filtered; the lens on top is
											// what the glass does to it.
											background: "linear-gradient(120deg, #f43f5e, #f59e0b 35%, #10b981 70%, #3b82f6)"
										},
										children: (0, react_jsx_runtime.jsx)("span", {
											style: {
												position: "absolute",
												inset: "6px",
												borderRadius: "5px",
												overflow: "hidden",
												// The GLASS LENS: a real backdrop-filter pane.
												WebkitBackdropFilter: `blur(${preset.swatch.blur}px) ${preset.swatch.filter}`,
												backdropFilter: `blur(${preset.swatch.blur}px) ${preset.swatch.filter}`,
												background: preset.swatch.fill,
												boxShadow: `inset 0 0 0 1px ${preset.swatch.rim}`
											},
											children: preset.swatch.sheen ? (0, react_jsx_runtime.jsx)("span", {
												style: {
													position: "absolute",
													inset: 0,
													// Diagonal sheen — screen-blended light sweep.
													background: "linear-gradient(135deg, rgba(255,255,255,0.5), rgba(255,255,255,0.08) 35%, transparent 60%)",
													mixBlendMode: "screen"
												}
											}) : null
										})
									}),
									(0, react_jsx_runtime.jsx)("span", {
										style: { fontWeight: 600, fontSize: "13px" },
										children: t("material." + preset.id)
									}),
									// The card's one-line explanation. Both keys are literal lookups when the
									// card is built, because the dead-copy gate only sees literals.
									(0, react_jsx_runtime.jsx)("span", {
										style: { fontSize: "11px", opacity: 0.72, lineHeight: 1.35 },
										children: preset.id === "frosted" ? t("material.frosted.desc") : t("material.liquid.desc")
									})
								]
							}, preset.id);
						})
					}),
					// Visibility acts only on the picture behind the page, so it is only on screen
					// while one is: without a wallpaper it dragged and changed nothing (issue #55's
					// 「有反馈、无效果」). The wash-flip hook re-renders this row the moment a
					// wallpaper appears or goes.
					washActive ? (0, react_jsx_runtime.jsx)(Slider, {
						label: t("background.opacity"),
						previewWallpaper: true,
						// UI semantic is TRANSPARENCY (round 3): the slider shows
						// 100 − stored opacity and re-inverts on change, so dragging
						// right = more see-through. Storage stays opacity-based.
						value: 100 - Math.round(opacity * 100),
						min: 0,
						max: 100,
						step: 1,
						format: (v) => `${v}%`,
						onChange: (v) => setOpacity(100 - v)
					}) : NoteLine({ text: t("glass.noWallpaper") }),
					// Blur is NOT gated on the wallpaper: applyMaterialBlur() derives the glass
					// surfaces' --dsh-dream-skin-glass-blur from this same key, wallpaper or not,
					// and this is the page's only handle on it. Hiding a control must never take
					// the last handle away from a channel that still applies (#135 review).
					(0, react_jsx_runtime.jsx)(Slider, {
						label: t("background.blur"),
						previewWallpaper: true,
						value: blur,
						min: 0,
						max: 60,
						step: 1,
						format: (v) => `${v}px`,
						// Low-power drops the wallpaper's `filter: blur()` entirely (issue #110): the
						// value stays adjustable and takes effect the moment low-power goes off.
						note: performance ? t("background.blurSuppressed") : null,
						onChange: setBlur
					}),
					// Per-surface opacity is what few people touch, so the three surfaces share ONE
					// closed fold instead of three 「单独设置」 switches. The composer and popup
					// switches only hid their slider (view state, nothing stored), so they are gone;
					// the sidebar's is real — it decides whether the sidebar follows the wallpaper.
					(0, react_jsx_runtime.jsxs)(Fold, {
						label: t("glass.perSurface"),
						children: [
							CheckRow({
								// The stored key asks the REVERSE question (dsh-dream-skin:sidebar-link =
								// "follow the wallpaper"), so the row shows the user-facing one and inverts.
								label: t("glass.separateSidebar"),
								checked: !sidebarLink,
								onChange: (checked) => {
									setLink(!checked);
									setSidebarLink(!checked);
								}
							}),
							sidebarLink ? null : (0, react_jsx_runtime.jsx)(Slider, {
								label: t("background.sidebarOpacity"),
								value: 100 - Math.round(sidebarOpacity * 100),
								min: 0,
								max: 100,
								step: 1,
								format: (v) => `${v}%`,
								onChange: (v) => setSidebarOpacity(100 - v)
							}, "sidebar"),
							(0, react_jsx_runtime.jsx)(Slider, {
								label: t("composer.opacity"),
								value: 100 - Math.round(composerOpacity * 100),
								min: 0,
								max: 100,
								step: 1,
								format: (v) => `${v}%`,
								onChange: (v) => setComposerOpacity(100 - v),
								help: t("composer.hint")
							}, "composer"),
							(0, react_jsx_runtime.jsx)(Slider, {
								label: t("modal.title"),
								value: 100 - Math.round(modalOpacity * 100),
								min: 0,
								max: 100,
								step: 1,
								// Issue #100: while a wallpaper wash clamps this channel, say so under the
								// track instead of leaving the number to look broken.
								//
								// m01584 (user): the marker rides in `note`, never in `format` — in `format`
								// it printed into the 44px nowrap value cell and squeezed the track (「积压」).
								format: (v) => `${v}%`,
								note: washActive && modalOpacity < DIALOG_ALPHA_FLOOR ? t("modal.floorMark") : null,
								onChange: (v) => setModalOpacity(100 - v),
								help: t("modal.hint")
							}, "modal")
						]
					}),
					// Low-power rendering (issue #110), now three states. Automatic (no
					// stored choice) follows the OS reduce-transparency preference; the
					// checkbox pins it either way, and the inline action hands it back.
					// When on, the material sheet drops every backdrop-filter and the
					// wallpaper loses its blur, turning large translucent surfaces into
					// flat fills — the escape hatch for machines where blurred glass in
					// two windows saturates the GPU (#110 measured 23% -> 11% idle).
					// The switch and its wording are ONE label (W2, now the shared CheckRow); the
					// trailing "automatic" note/action is rendered OUTSIDE that label by CheckRow,
					// because an interactive element inside a label is not part of its activation.
					CheckRow({
						label: t("glass.performance"),
						checked: !!performance,
						onChange: (checked) => setPerformance(checked),
						rowStyle: styles.checkRow,
						trailing: performanceAuto
							? (0, react_jsx_runtime.jsx)("span", {
								style: styles.hint,
								children: t("glass.performanceAuto")
							})
							: (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: styles.textAction,
								onClick: () => setPerformanceAuto(),
								children: t("glass.performanceAutoReset")
							})
					})
				]
			});
		}

		/** S1 (W6b): how a PICTURE fills the viewport — one definition, both picture forms. */
		function FillBlock({ t, fit, setFit, note }) {
			// Design lines 40-43 / 62-65: a labelled group, 裁剪填充 first (the default),
			// then 模糊填充, then 完整显示.
			return (0, react_jsx_runtime.jsxs)("div", {
				style: styles.section,
				children: [
					(0, react_jsx_runtime.jsx)("span", {
						style: styles.rowText,
						children: t("bg2.fill")
					}),
					(0, react_jsx_runtime.jsx)("div", {
						style: styles.actionRow,
						children: Choose({
							options: [
								{ id: "cover", label: t("bg2.fillCover") },
								{ id: "blur", label: t("bg2.fillBlur") },
								{ id: "contain", label: t("bg2.fillContain") }
							],
							value: fit,
							onPick: setFit
						})
					}),
					note ? NoteLine({ text: note }) : null
				]
			});
		}

		/**
		 * S2 (W6b): the framing group — the rows come back WITHOUT a wrapper, because
		 * FramingBlock below owns the label and the group around them.
		 */
		function FrameBlock({ t, x, y, zoom, setX, setY, setZoom, reset }) {
			const percent = (v) => `${v}%`;
			// W7b fix (P0): these three are ELEMENTS, not calls. Slider owns useCompactLayout,
			// so invoking it inline puts that hook on the calling row hook list; the picture
			// branch that wraps this group is conditional, and a hook list whose length changes between
			// two renders is React error #300/#310 - the row crashed on every form switch.
			return [
				(0, react_jsx_runtime.jsx)(Slider, { label: t("bg2.frameX"), value: x, min: WALLPAPER_POS_MIN, max: WALLPAPER_POS_MAX, step: 1, format: percent, onChange: setX }),
				(0, react_jsx_runtime.jsx)(Slider, { label: t("bg2.frameY"), value: y, min: WALLPAPER_POS_MIN, max: WALLPAPER_POS_MAX, step: 1, format: percent, onChange: setY }),
				(0, react_jsx_runtime.jsx)(Slider, { label: t("bg2.frameZoom"), value: zoom, min: WALLPAPER_ZOOM_MIN, max: WALLPAPER_ZOOM_MAX, step: 5, format: percent, onChange: setZoom }),
				// m01584 (user): 恢复默认 was as wide as the panel. The group around these rows
				// (styles.section) is a flex COLUMN, so its default `align-items: stretch` widened
				// the button to the column and no width on the button itself could argue. Starting
				// the item on the cross axis hands it back its `fit-content` width — the label plus
				// the 14px padding — which is what a button in this panel is supposed to be.
				(0, react_jsx_runtime.jsx)("button", {
					type: "button",
					style: { ...styles.button, alignSelf: "flex-start" },
					onClick: reset,
					children: t("bg2.frameReset")
				})
			];
		}

		/**
		 * Design lines 44-48 / 66-70: 位置与缩放 is a labelled group of its own, and it is
		 * always mounted with the picture it moves — the fold that used to wrap it is gone,
		 * so the three rows and 恢复默认 are on screen the moment the form is chosen.
		 */
		function FramingBlock(props) {
			return (0, react_jsx_runtime.jsxs)("div", {
				style: styles.section,
				children: [
					(0, react_jsx_runtime.jsx)("span", {
						style: styles.rowText,
						children: props.t("bg2.frame")
					}),
					...FrameBlock(props)
				]
			});
		}

		/**
		 * Background zone BODY (W8; P0-3 used to call it the "advanced" row): the 背景形式 selector,
		 * then whatever branch that form is — solid colour, gradient, a fixed picture (link or the
		 * local file picker), or 轮播图片 with its pool editor. Each branch carries its OWN
		 * 最近使用 strip and its own copy of 填充方式 (S1) and 位置与缩放 (S2), because
		 * settings-theme-ui.md draws those inside the branch that uses them.
		 *
		 * It is NOT a block of its own any more: the row above prints the zone <h3> and this one
		 * continues it, which is what makes 「背景与壁纸」 the only title in the zone (user review:
		 * 背景图片（壁纸） and 高级壁纸（URL / 渐变） were the same feature announced twice).
		 * 自动弱化 and the ONE 清除壁纸 entry belong to the zone, not to any branch.
		 */

		function WallpaperAdvancedRow({ t, useStore, setKind, setUrl, setGradient, applyFromHistory, setAutodim, setRefresh, setFit, setRotation, setRotationList, setRotationSource, setRotationFolder, clearRotationFolder, pickFolder, setRotationMode, setRotationMinutes, rotateNow, setFrameX, setFrameY, setFrameZoom, resetFrame, clearAll, setWallpaper }) {
			const kind = useStore((s) => s.kind);
			const url = useStore((s) => s.url);
			// W8: the local-file branch owns the picker now, so this row owns the input it opens.
			const localInputRef = (0, _react.useRef)(null);
			const onPickLocal = () => localInputRef.current?.click();
			const onLocalFile = (event) => {
				const file = event.target.files?.[0];
				if (file === void 0) return;
				readImageAsDataUrl(file, (dataUrl) => {
					if (dataUrl !== null) setWallpaper(dataUrl);
					event.target.value = "";
				});
			};
			const gradient = useStore((s) => s.gradient);
			const autodim = useStore((s) => s.autodim);
			const refreshOn = useStore((s) => s.refreshOn);
			const refreshHours = useStore((s) => s.refreshHours);
			const fit = useStore((s) => s.fit);
			// Low power drops the 「模糊填充」 bleed layer (issue #110), so the chip can be
			// selected with nothing to show for it — the row says so, from STATE.
			const performance = useStore((s) => s.performance);
			// A store state without the field (an older snapshot) renders as "never configured".
			const rotation = useStore((s) => s.rotation) || { on: false, mode: DEFAULT_ROTATION_MODE, minutes: DEFAULT_ROTATION_MINUTES, urls: [] };
			const rotationSource = rotation.source === "folder" ? "folder" : "links";
			const rotationFolder = typeof rotation.folder === "string" ? rotation.folder : "";
			const ROTATION_SOURCE_OPTIONS = [
				{ id: "links", label: t("bg2.rotationSourceLinks") },
				{ id: "folder", label: t("bg2.rotationSourceFolder") }
			];
			const folderStatus = rotation.folderError
				? t(FOLDER_ERROR_KEYS[rotation.folderError] || FOLDER_ERROR_KEYS["host-unreachable"])
				: (typeof rotation.folderCount === "number" ? String(t("bg2.rotationFolderCount", { n: rotation.folderCount })).replace("{n}", String(rotation.folderCount)) : "");
			const frameX = useStore((s) => s.posX);
			const frameY = useStore((s) => s.posY);
			const frameZoom = useStore((s) => s.zoom);
			const urlState = (0, _react.useState)("");
			const urlValue = urlState[0];
			const setUrlValue = urlState[1];
			const rotationListState = (0, _react.useState)("");
			const rotationListValue = rotationListState[0];
			const setRotationListValue = rotationListState[1];
			const rotationSaved = rotation.urls.join("\n");
			const intervalDraftState = (0, _react.useState)(null);
			const intervalDraft = intervalDraftState[0];
			const setIntervalDraft = intervalDraftState[1];
			// Design line 60: 切换间隔 is a number PLUS a unit. The unit is a view cell — the
			// store keeps ONE integer (minutes, 1..10080), so switching the unit converts the
			// number on screen and never writes a second value.
			// m01852 (user): the unit the row OPENS on is the smallest one that can hold the stored
			// interval, so a saved "3 days" comes back as 天 / 3 instead of 4320 minutes the minutes
			// box (1..60) would have to clamp. The value is computed, not a hook initialiser, so the
			// row's state cells keep their positions.
			const intervalUnitState = (0, _react.useState)(rotationUnitOf(rotation.minutes));
			const intervalUnit = intervalUnitState[0];
			const setIntervalUnit = intervalUnitState[1];
			const unitFactor = (unit) => ROTATION_UNIT_FACTOR[unit] || ROTATION_UNIT_FACTOR.minutes;
			// Each unit is bounded by the number a person would type in it: 1..60 分钟 / 1..24 小时 /
			// 1..7 天 — 10080 minutes is still the ceiling, only named in the unit on screen.
			const intervalBounds = { min: 1, max: ROTATION_UNIT_MAX[intervalUnit] || ROTATION_UNIT_MAX.minutes };
			const intervalShown = intervalDraft === null
				? String(Math.min(intervalBounds.max, Math.max(intervalBounds.min, Math.round(rotation.minutes / unitFactor(intervalUnit)))))
				: intervalDraft;
			// W4: below the breakpoint every box in this row takes its own line and the
			// button that commits it takes the next one. Read after the existing state so
			// this row's cells keep their positions.
			const narrow = useCompactLayout();
			const commitInterval = () => {
				if (intervalDraft === null) return;
				const raw = Number(intervalDraft);
				setIntervalDraft(null);
				if (intervalDraft === "" || !Number.isFinite(raw) || raw <= 0) return;
				// The box can only name what its unit allows, so the number is closed into the unit's
				// own range before it becomes minutes: 90 分钟 lands as 60, 30 天 as 7.
				const typed = Math.min(intervalBounds.max, Math.max(intervalBounds.min, Math.round(raw)));
				const minutes = Math.round(typed * unitFactor(intervalUnit));
				setRotationMinutes(Math.min(ROTATION_MINUTES_MAX, Math.max(ROTATION_MINUTES_MIN, minutes)));
			};
			const ROTATION_MODE_OPTIONS = [
				// Design line 58: exactly two orders — 按顺序轮播 / 随机顺序.
				{ id: "sequential", label: t("bg2.rotationSequential") },
				{ id: "random", label: t("bg2.rotationRandom") }
			];
			// W6a: the FOUR background forms the select offers. Labels only — what the row
			// SHOWS is derived from the store by wallpaperFormOf, because `kind` keeps its
			// three values and 轮播 is `kind=url + rotation.on`.
			const FORM_OPTIONS = [
				{ id: "solid", label: t("bg2.formSolid") },
				{ id: "gradient", label: t("bg2.gradient") },
				{ id: "fixed", label: t("bg2.formFixed") },
				{ id: "rotation", label: t("bg2.formRotation") }
			];
			// The image source of a FIXED picture: the two kinds it can be.
			const SOURCE_OPTIONS = [
				{ id: "url", label: t("bg2.url") },
				{ id: "image", label: t("bg2.local") }
			];
			// Six solid presets — the same idea as GRADS, one colour each.
			const SOLID_PRESETS = ["#0b1120", "#172554", "#0f3d3e", "#3b0764", "#241a12", "#f5f3ee"];
			const GRADS = [
				"linear-gradient(135deg, #0b1120 0%, #172554 55%, #1e3a8a 100%)",
				"linear-gradient(135deg, #022c22 0%, #0d9488 100%)",
				"linear-gradient(135deg, #1e1b4b 0%, #7e22ce 100%)",
				"linear-gradient(135deg, #251607 0%, #c2410c 100%)",
				"linear-gradient(135deg, #faf5eb 0%, #e7dfcb 100%)",
				"linear-gradient(135deg, #fdf2f6 0%, #f0d2dc 100%)"
			];
			// W11: the four forms are still DERIVED from the store (nothing was added to it),
			// but the row also remembers the form the user last PICKED. 图片轮播 exists only
			// while `rotation.on` is true and arming it needs a pool of two, so without that
			// cell picking it with an empty pool would bounce the selector back to 固定图片
			// and leave no way to reach the pool editor that fills it.
			const derivedForm = wallpaperFormOf(kind, gradient, rotation.on);
			const solidColor = solidColorOf(gradient) || SOLID_PRESETS[0];
			// W6a: a REFUSED rotation attempt is a state the user has to be able to read.
			// The alert is gone the moment it is dismissed, so the reason stays on the row
			// until the form is chosen again — a view state, never persisted.
			const formHintState = (0, _react.useState)(null);
			const formHint = formHintState[0];
			const setFormHint = formHintState[1];
			// The form the selector shows: the user's own pick while they are in one, the
			// store's derivation otherwise. Reset to the derivation whenever a click changes
			// the stored wallpaper behind the row's back (a recent entry, 清除壁纸).
			const selectedFormState = (0, _react.useState)(null);
			const selectedForm = selectedFormState[0];
			const setSelectedForm = selectedFormState[1];
			// m00986 (user): a host with no system folder dialog — Linux web — still has to be able
			// to name a folder, so the row keeps ONE typed path beside the picker: `null` hides it,
			// a string is the draft. Only a refusal opens it, and it is declared LAST on purpose:
			// the hook cells are numbered by call order and the cases pin 1/2/3/5/6.
			const folderDraftState = (0, _react.useState)(null);
			const folderDraft = folderDraftState[0];
			const setFolderDraft = folderDraftState[1];
			const form = selectedForm !== null ? selectedForm : derivedForm;
			/**
			 * The reason `setRotation(true)` would refuse, or null when it should arm. The
			 * link-pool refusals are decided from state; the folder's verdict comes from the
			 * host and is already printed in place by `folderStatus` below, so the alert is
			 * never the only channel for it either.
			 */
			const rotationRefusal = () => {
				if (rotationSource === "folder") {
					if (rotationFolder === "") return "bg2.rotationFolderUnset";
					if (rotation.folderError) return FOLDER_ERROR_KEYS[rotation.folderError] || FOLDER_ERROR_KEYS["host-unreachable"];
					return typeof rotation.folderCount === "number" && rotation.folderCount < ROTATION_MIN_URLS ? "bg2.rotationNeedTwo" : null;
				}
				return rotation.urls.length < ROTATION_MIN_URLS ? "bg2.rotationNeedTwo" : null;
			};
			/** Pick a form: write the state that form IS, then let the derivation report it. */
			const pickForm = (next) => {
				setFormHint(null);
				// The selector follows the click even when the form cannot arm yet (a pool of
				// one, an unset folder): the branch's own editor is what fixes that.
				setSelectedForm(next);
				if (next === "solid") {
					if (form !== "solid") setGradient(solidGradientOf(solidColor));
					return;
				}
				if (next === "gradient") {
					setKind("gradient");
					// A solid value cannot stay: it would derive back to 纯色.
					if (solidColorOf(gradient) !== null) setGradient(GRADS[0]);
					return;
				}
				if (next === "fixed") {
					if (rotation.on) setRotation(false);
					// A gradient is not a picture, so a fixed image needs one of its two kinds.
					if (kind === "gradient") setKind("url");
					return;
				}
				if (kind !== "url") setKind("url");
				const refusal = rotationRefusal();
				if (refusal !== null) {
					setFormHint(refusal);
					return;
				}
				// Arming asks the host — a folder pool is read asynchronously — so the refusal can
				// land after this click. It goes into the row’s own hint line, because an alert is
				// gone the moment it is dismissed and the selector would then look armed.
				const pending = setRotation(true);
				if (pending && typeof pending.then === "function") {
					pending.then((answer) => {
						if (answer && answer.ok === false) setFormHint(answer.reason || null);
					}).catch(() => {});
				}
			};
			// The click that makes the pool real is the one that arms the rotation (W11) — and only
			// when the host reports a pool a rotation can actually run on.
			const armRotationIfUsable = (answer) => {
				if (form !== "rotation") return;
				if (!answer || answer.error || !Array.isArray(answer.files) || answer.files.length < ROTATION_MIN_URLS) return;
				const pending = setRotation(true);
				if (!pending || typeof pending.then !== "function") return;
				pending.then((armed) => {
					if (armed && armed.ok === false) setFormHint(armed.reason || null);
				}).catch(() => {});
			};
			// W12: one writer for the folder. The system chooser hands it a path; the typed path
			// below hands the same action the same string, so both answers end in one place.
			const commitFolder = (path) => {
				const pending = setRotationFolder(path);
				if (!pending || typeof pending.then !== "function") return;
				pending.then((answer) => {
					if (!answer || answer.error) return;
					setFormHint(null);
					armRotationIfUsable(answer);
				});
			};
			// m06450: the operating system's chooser is the ONLY picker. A host without one says
			// so in place instead of opening a hand-built browser: one dialog, the system one, and
			// a single selection — never a second answer to the same question.
			// m00986 (user): a host with NO chooser at all — Linux web — still needs a way in, so the
			// refusal opens the typed path below: the same single answer, spoken instead of clicked.
			// Nothing else opens it, so a host that does have a dialog never sees it.
			const openTypedFallback = () => {
				setFormHint("bg2.dirUnsupported");
				setFolderDraft("");
			};
			// The typed path is checked by the HOST, not here: the folder is written first because the
			// listing route reads the saved setting and never a request (lib/index.js), and
			// setRotationFolder puts the previous value back when the host cannot open the new one.
			const commitTypedFolder = () => {
				const typed = folderDraft === null ? "" : folderDraft.trim();
				if (typed === "") {
					setFormHint("bg2.rotationFolderUnset");
					return;
				}
				const pending = setRotationFolder(typed);
				if (!pending || typeof pending.then !== "function") return;
				pending.then((answer) => {
					if (answer && !answer.error) {
						// Accepted: the entry above shows the folder now, so the box goes away, and
						// the rotation arms exactly as it would after the dialog picked the same folder.
						setFolderDraft(null);
						setFormHint(null);
						armRotationIfUsable(answer);
						return;
					}
					// A path the host refused stays in the box to be corrected, with its reason.
					setFormHint(answer && answer.error ? (FOLDER_ERROR_KEYS[answer.error] || "bg2.rotationFolderInvalid") : "bg2.rotationFolderInvalid");
				});
			};
			const openFolderPicker = () => {
				setFormHint(null);
				if (typeof pickFolder !== "function") {
					openTypedFallback();
					return;
				}
				Promise.resolve(pickFolder()).then((answer) => {
					if (answer && typeof answer.path === "string" && answer.path !== "") {
						commitFolder(answer.path);
						return;
					}
					// Closing the dialog is an answer: nothing to report, and no second picker.
					if (answer && answer.cancelled === true) return;
					openTypedFallback();
				}).catch(openTypedFallback);
			};
			const removeFolder = () => {
				if (typeof clearRotationFolder === "function") clearRotationFolder();
			};
			const historyForForm = readWallpaperHistory().filter((entry) => historyMatchesForm(entry, form, kind));
			// 最近使用 (design lines 26/30/36/39): EVERY single-value form ends with its own
			// strip, filtered to that form — no shared shelf above the branches, and 图片轮播
			// gets none (its pool is the list in its own branch).
			const recentStrip = () => historyForForm.length === 0 ? null : (0, react_jsx_runtime.jsxs)("div", {
				style: styles.section,
				children: [
					NoteLine({ text: t("background.history") }),
					(0, react_jsx_runtime.jsx)("div", {
						style: styles.actionRow,
						children: historyForForm.map((entry, i) => (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							title: t("background.historyApply"),
							style: { ...styles.historyThumb, background: historyThumbBackground(entry) },
							onClick: () => {
								setSelectedForm(null);
								applyFromHistory(entry.kind, entry.value);
							},
							children: null
						}, i))
					})
				]
			});
			// W8: this row is the BODY of the 「背景与壁纸」 zone, not a block of its own. The fold that
			// used to wrap it (`bg2.title` as its toggle) printed a SECOND title under the zone heading —
			// the 「背景图片 / 高级壁纸」 duplication the user reported — so the container is a plain block
			// now and the 背景形式 selector opens it directly. Two sub-folds survive inside it, where a
			// fold means "an aside I can put away" (取景, 轮播设置), not "which section is this".
			return (0, react_jsx_runtime.jsxs)("div", {
				style: blockStyle(false),
				children: [
					// W6a: ONE entry for "what kind of background is this" — the four forms the
					// design draws, read back out of the store (A13 keeps it here, on the row
					// that already owns kind; nothing is added to the store).
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: narrow ? { ...styles.sliderLabel, ...narrowStyles.sliderLabel } : styles.sliderLabel,
								children: t("bg2.form")
							}),
							(0, react_jsx_runtime.jsx)("select", {
								"aria-label": t("bg2.form"),
								"data-dream-skin-select": "",
								value: form,
								style: styles.select,
								onChange: (event) => pickForm(event.target.value),
								children: FORM_OPTIONS.map((option) => (0, react_jsx_runtime.jsx)("option", {
									value: option.id,
									style: { textAlign: "center" },
									children: option.label
								}, option.id))
							})
						]
					}),
					// The refusal line (A3): the selector keeps showing what the user picked even
					// when the pool behind it cannot carry a slideshow yet, so the reason is
					// printed right under the control that refused.
					formHint !== null ? NoteLine({ text: t(formHint), warn: true }) : null,
					// 纯色背景 (design lines 23-26): named presets, 添加自定义颜色 as its own row,
					// then 最近使用 — the branch owns its three children left to right.
					form === "solid" ? (0, react_jsx_runtime.jsxs)("div", {
						style: styles.section,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: styles.rowText,
								children: t("bg2.solidPick")
							}),
							(0, react_jsx_runtime.jsx)("div", {
								style: styles.grid,
								children: SOLID_PRESETS.map((hex) => (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									title: hex,
									"aria-pressed": solidColor === hex,
									style: {
										...styles.presetswatches,
										background: hex,
										...(solidColor === hex ? { outline: "2px solid var(--dsw-alias-brand-primary)" } : {})
									},
									onClick: () => setGradient(solidGradientOf(hex)),
									children: null
								}, hex))
							}),
							(0, react_jsx_runtime.jsxs)("div", {
								style: styles.actionRow,
								children: [
									(0, react_jsx_runtime.jsx)("span", {
										style: styles.rowText,
										children: t("accent.addCustom")
									}),
																			(0, react_jsx_runtime.jsx)(ColorField, {
											t: t,
											value: solidColor,
											ariaLabel: t("accent.addCustom"),
											onApply: (hex) => setGradient(solidGradientOf(hex))
										})
								]
							}),
							recentStrip()
						]
					}) : null,
					// 渐变色 (design lines 27-30): presets and 最近使用. 添加自定义颜色 is listed
					// there as 暂不提供, so this branch deliberately has no custom entry.
					form === "gradient" ? (0, react_jsx_runtime.jsxs)("div", {
						style: styles.section,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: styles.rowText,
								children: t("bg2.gradientPick")
							}),
							(0, react_jsx_runtime.jsx)("div", {
								style: styles.grid,
								children: GRADS.map((g) => (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									"aria-pressed": gradient === g,
									style: {
										...styles.presetswatches,
										background: g,
										...(gradient === g ? { outline: "2px solid var(--dsw-alias-brand-primary)" } : {})
									},
									onClick: () => setGradient(g),
									children: null
								}, g))
							}),
							recentStrip()
						]
					}) : null,
					// 固定图片 (design lines 31-48): 图片来源, that source's own controls and its
					// own 最近使用, then 填充方式, then 位置与缩放. The branch is the option, so
					// nothing from 图片轮播 can appear in it.
					form === "fixed" ? (0, react_jsx_runtime.jsxs)("div", {
						style: styles.section,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: styles.rowText,
								children: t("bg2.source")
							}),
							(0, react_jsx_runtime.jsx)("div", {
								style: styles.actionRow,
								children: Choose({ options: SOURCE_OPTIONS, value: kind === "image" ? "image" : "url", onPick: setKind })
							}),
							kind === "image" ? (0, react_jsx_runtime.jsxs)("div", {
								style: styles.section,
								children: [
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: styles.button,
												onClick: onPickLocal,
												children: t("background.choose")
											}),
											(0, react_jsx_runtime.jsx)("input", {
												ref: localInputRef,
												type: "file",
												accept: "image/*",
												style: { display: "none" },
												onChange: onLocalFile
											})
										]
									}),
									recentStrip()
								]
							}) : (0, react_jsx_runtime.jsxs)("div", {
								style: styles.section,
								children: [
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											(0, react_jsx_runtime.jsx)("input", {
												type: "url",
												placeholder: "https://example.com/wall.jpg",
												defaultValue: url || "",
												style: boxStyle(narrow),
												onChange: (event) => setUrlValue(event.target.value)
											}),
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: inputActionStyle(narrow),
												onClick: () => setUrl(urlValue),
												children: t("bg2.apply")
											})
										]
									}),
									urlValue !== "" && !isSafeWallpaperUrl(urlValue) ? NoteLine({ text: t("bg2.urlInvalid"), warn: true }) : null,
									// Roadmap D2: this option with no stored URL paints nothing, which
									// used to be silent. It says what is missing and does NOT claim the
									// wallpaper was deleted — it never had a value to delete.
									!url ? NoteLine({ text: t("bg2.urlEmpty"), warn: true }) : null,
									CheckRow({
										label: t("bg2.refresh"),
										checked: refreshOn,
										onChange: (checked) => setRefresh(checked, refreshHours)
									}),
									refreshOn ? (0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											(0, react_jsx_runtime.jsx)("span", {
												style: styles.rowText,
												children: t("bg2.refreshHours")
											}),
											(0, react_jsx_runtime.jsx)("input", {
												type: "number",
												min: 1,
												max: 720,
												step: 1,
												// Reflect the clamped, persisted value so the box can never
												// disagree with storage (R7: typing 9999 used to keep
												// showing 9999 while 720 was saved).
												value: refreshHours,
												style: boxStyle(narrow, { maxWidth: 88 }),
												onChange: (event) => {
													const next = event.target.value;
													// Ignore the transient empty state; re-arm on commit.
													if (next === "") return;
													const n = Number(next);
													if (Number.isFinite(n)) setRefresh(true, n);
												}
											})
										]
									}) : null,
									recentStrip()
								]
							}),
							FillBlock({ t, fit, setFit, note: fit === "blur" && performance ? t("background.blurSuppressed") : null }),
							FramingBlock({ t, x: frameX, y: frameY, zoom: frameZoom, setX: setFrameX, setY: setFrameY, setZoom: setFrameZoom, reset: resetFrame })
						]
					}) : null,
					// 图片轮播 (design lines 49-70): 图片来源, its pool editor, 轮播设置, 填充方式,
					// 位置与缩放. 轮播设置 is always mounted here — the form IS the switch, so the
					// four settings belong to it and no separate 壁纸轮换 checkbox exists.
					form === "rotation" ? (0, react_jsx_runtime.jsxs)("div", {
						style: styles.section,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: styles.rowText,
								children: t("bg2.source")
							}),
							(0, react_jsx_runtime.jsx)("div", {
								style: styles.actionRow,
								// Switching source invalidates the refusal that opened this branch (it
								// named the OTHER pool), so the line is dropped with the switch.
								children: Choose({ options: ROTATION_SOURCE_OPTIONS, value: rotationSource, onPick: (source) => { setFormHint(null); setRotationSource(source); } })
							}),
							rotationSource === "links" ? (0, react_jsx_runtime.jsxs)("div", {
								style: styles.section,
								children: [
									NoteLine({ text: t("bg2.rotationList") }),
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											// Keyed by the saved list, so a list that changes elsewhere (the
											// host state arriving after load) replaces the box's content.
											(0, react_jsx_runtime.jsx)("textarea", {
												key: rotationSaved,
												rows: 4,
												placeholder: "https://example.com/a.jpg\nhttps://example.com/b.jpg",
												defaultValue: rotationSaved,
												style: boxStyle(narrow, { minWidth: "120px", height: "auto", padding: "8px 10px", resize: "vertical" }),
												onChange: (event) => setRotationListValue(event.target.value)
											}),
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: inputActionStyle(narrow),
												onClick: () => {
													// W11: 保存 inside 图片轮播 is the step that makes the pool usable,
													// so it also arms the slideshow when the pool can carry one. The
													// action itself never arms on its own, which is why the row asks.
													const typed = normalizeRotationUrls(rotationListValue.split(/\r?\n/));
													setRotationList(rotationListValue);
													if (typed.length >= ROTATION_MIN_URLS) {
														// The pool is usable now, so the refusal that opened this branch
														// no longer describes anything: drop the line in the same commit.
														setFormHint(null);
														setRotation(true);
													}
												},
												children: t("bg2.rotationSave")
											})
										]
									})
								]
							}) : (0, react_jsx_runtime.jsxs)("div", {
								style: styles.section,
								children: [
									NoteLine({ text: t("bg2.rotationFolderHint") }),
									// W12: the path is picked, never typed. The list keeps what was picked and
									// offers one operation on it — delete. A new folder is added through the picker.
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.section,
										children: [
											(0, react_jsx_runtime.jsx)("span", { style: styles.labelTitle, children: t("bg2.pathList") }),
											(0, react_jsx_runtime.jsxs)("div", {
												style: styles.entryTable,
												children: [
													(0, react_jsx_runtime.jsxs)("div", {
														style: styles.entryHead,
														children: [
															(0, react_jsx_runtime.jsx)("span", { style: styles.entryType, children: t("bg2.tableType") }),
															(0, react_jsx_runtime.jsx)("span", { style: styles.entryPath, children: t("bg2.tablePath") })
														]
													}),
													rotationFolder === "" ? (0, react_jsx_runtime.jsx)("div", { style: styles.entryRow, children: NoteLine({ text: t("bg2.pathEmpty") }) }) : (0, react_jsx_runtime.jsxs)("div", {
														style: styles.entryRow,
														children: [
															(0, react_jsx_runtime.jsx)("span", { style: styles.entryType, children: (0, react_jsx_runtime.jsx)("span", { style: styles.tag, children: t("bg2.pathFolder") }) }),
															(0, react_jsx_runtime.jsx)("span", { style: styles.entryPath, title: rotationFolder, children: rotationFolder }),
															(0, react_jsx_runtime.jsx)("span", {
																style: styles.entryAction,
																children: (0, react_jsx_runtime.jsx)("button", {
																	type: "button",
																	style: styles.textAction,
																	onClick: removeFolder,
																	children: t("bg2.pathRemove")
																})
															})
														]
													})
												]
											}),
										]
									}),
									(0, react_jsx_runtime.jsx)("div", {
										style: styles.actionRow,
										children: (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											style: styles.tinyButton,
											onClick: openFolderPicker,
											children: t("bg2.folderAdd")
										})
									}),
									// m00986 (user): the typed path, open only when the picker said there is no dialog.
									folderDraft === null ? null : (0, react_jsx_runtime.jsxs)("div", {
										style: styles.section,
										children: [
											NoteLine({ text: t("bg2.rotationFolderManual") }),
											(0, react_jsx_runtime.jsxs)("div", {
												style: styles.actionRow,
												children: [
													(0, react_jsx_runtime.jsx)("input", {
														type: "text",
														value: folderDraft,
														placeholder: t("bg2.rotationFolderPlaceholder"),
														"aria-label": t("bg2.rotationFolderPlaceholder"),
														style: boxStyle(narrow),
														onChange: (event) => setFolderDraft(event.target.value),
														onKeyDown: (event) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															commitTypedFolder();
														}
													}),
													(0, react_jsx_runtime.jsx)("button", {
														type: "button",
														style: inputActionStyle(narrow),
														onClick: commitTypedFolder,
														children: t("bg2.rotationFolderConfirm")
													})
												]
											})
										]
									}),
									folderStatus !== "" ? NoteLine({ text: folderStatus, warn: rotation.folderError }) : null
								]
							}),
							// 轮播设置 (design lines 57-61): 轮播顺序, 切换间隔 with its unit, then
							// 切换到下一张. 淡出淡入 (line 59) needs a stored flag and is not wired yet.
							(0, react_jsx_runtime.jsxs)("div", {
								style: styles.section,
								children: [
									(0, react_jsx_runtime.jsx)("span", {
										style: styles.rowText,
										children: t("bg2.rotationSettings")
									}),
									(0, react_jsx_runtime.jsx)("div", {
										style: styles.actionRow,
										children: Choose({ options: ROTATION_MODE_OPTIONS, value: rotation.mode, onPick: setRotationMode })
									}),
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											(0, react_jsx_runtime.jsx)("span", {
												style: styles.rowText,
												children: t("bg2.rotationMinutes")
											}),
											(0, react_jsx_runtime.jsx)("input", {
												type: "number",
												min: intervalBounds.min,
												max: intervalBounds.max,
												step: 1,
												// The draft while typing, the converted persisted value otherwise,
												// so the box can never disagree with storage once committed.
												value: intervalShown,
												// A number box keeps its own shape in both tiers (the bag below).
												style: boxStyle(narrow, { minWidth: "0", width: "72px", flex: "0 0 auto" }),
												onChange: (event) => setIntervalDraft(event.target.value),
												onBlur: commitInterval,
												onKeyDown: (event) => { if (event.key === "Enter") commitInterval(); }
											}),
											(0, react_jsx_runtime.jsx)("div", {
												style: styles.actionRow,
												children: Choose({
													options: [
														{ id: "minutes", label: t("bg2.unitMinutes") },
														{ id: "hours", label: t("bg2.unitHours") },
														{ id: "days", label: t("bg2.unitDays") }
													],
													value: intervalUnit,
													onPick: (next) => {
														// The draft belongs to the unit it was typed in, so drop it.
														setIntervalDraft(null);
														setIntervalUnit(next);
													}
												})
											}),
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: inputActionStyle(narrow),
												onClick: () => rotateNow(),
												children: t("bg2.rotationNow")
											})
										]
									})
								]
							}),
							FillBlock({ t, fit, setFit, note: fit === "blur" && performance ? t("background.blurSuppressed") : null }),
							FramingBlock({ t, x: frameX, y: frameY, zoom: frameZoom, setX: setFrameX, setY: setFrameY, setZoom: setFrameZoom, reset: resetFrame })
						]
					}) : null,
					CheckRow({
						label: t("bg2.autodim"),
						checked: autodim,
						onChange: (checked) => setAutodim(checked)
					}),
					// The ONE clear entry in the whole section (W6a). It goes through
					// `clearAll` → `removeWallpaper`: every wallpaper key goes, the schedule and
					// the rotation switch are released, and the page returns to the skin's flat
					// fill. The image row's second "remove" button reached `setWallpaper(null)`,
					// which left url / gradient / kind behind — two buttons, two outcomes.
					(0, react_jsx_runtime.jsx)("button", {
						type: "button",
						// It is a direct child of a column flex box, so without this the danger button
						// would stretch to the panel width (m05444): a control sizes to its label.
						style: { ...styles.button, ...styles.buttonDanger, alignSelf: "flex-start", marginTop: "4px" },
						onClick: () => {
							setSelectedForm(null);
							clearAll();
						},
						children: t("bg2.remove")
					})
				]
			});
		}

		//#endregion

		//#region dsh-dream-skin: P0 shared utilities (packs, accent, persistence, random)
		/**
		 * P0 feature layer: theme-pack import/export, per-user accent override,
		 * wallpaper 2.0, dual persistence, a local theme-pack library with
		 * one-click apply + validation + rollback, and surprise-me / favorites.
		 *
		 * Constraint note: DSH's Host settings wire only exposes an allowlisted
		 * set of namespaces to browser clients (WEB_SETTINGS_NAMESPACES in
		 * dsh-host-apiproxy), so a third-party namespace answers
		 * `settings-not-exposed` even when registered. localStorage/IndexedDB are
		 * therefore the reliable persistence for third-party state; a host
		 * settings write is attempted best-effort and never depended on.
		 */

		/** Pack manifest format marker. */
		const PACK_FORMAT = "dsh-dream-skin/pack";
		/** Current pack manifest version. */
		const PACK_VERSION = 1;
		/** Size cap for an imported pack JSON (≈1 MiB). */
		const PACK_MAX_BYTES = 1024 * 1024;
		/** localStorage keys for P0 state. */
		const PACKS_KEY = "dsh-dream-skin:packs"; // JSON array of remote/manual pack manifests
		const ACCENT_KEY = "dsh-dream-skin:accent"; // hex accent (#rrggbb) or "system"
		const FAVORITES_KEY = "dsh-dream-skin:favorites"; // JSON array of theme/ pack ids
		const WALLPAPER_URL_KEY = "dsh-dream-skin:wallpaper-url";
		const WALLPAPER_KIND_KEY = "dsh-dream-skin:wallpaper-kind"; // 'image'|'url'|'gradient'
		const WALLPAPER_GRADIENT_KEY = "dsh-dream-skin:wallpaper-gradient";
		const WALLPAPER_AUTODIM_KEY = "dsh-dream-skin:wallpaper-autodim"; // '1'|'0'
		// '1' = the wallpaper is the active skin's built-in diffused-glow gradient
		//       and should follow when the user switches skins (auto-swap).
		// '0' (or absent) = the user set a wallpaper themselves (image / URL /
		//       custom gradient) and switching skins must NOT clobber it.
		const WALLPAPER_FOLLOWS_SKIN_KEY = "dsh-dream-skin:wallpaper-follows-skin";
		// Optional scheduled refresh for URL wallpapers (issue #45): JSON
		// `{"on":0|1,"hours":N}`. When enabled, the plugin re-fetches the URL
		// wallpaper every N hours (cache-busted) so "daily wallpaper" APIs
		// (Bing daily etc.) roll over automatically. Default off; only acts
		// while the active wallpaper kind is `url` with a valid URL.
		const WALLPAPER_REFRESH_KEY = "dsh-dream-skin:wallpaper-refresh";
		/**
		 * How the wallpaper image is fitted to the viewport (issue #61):
		 * `cover` (the historical behaviour, crops to fill) | `contain` (whole
		 * image visible, letterboxed) | `blur` (whole image contained, the
		 * leftover area filled with the same image scaled to cover and heavily
		 * blurred). Only meaningful for a raster wallpaper: a gradient has no
		 * intrinsic aspect ratio, so the gradient kind always paints `cover`.
		 */
		const WALLPAPER_FIT_KEY = "dsh-dream-skin:wallpaper-fit";
		const WALLPAPER_FIT_VALUES = ["cover", "contain", "blur"];
		const DEFAULT_WALLPAPER_FIT = "cover";
		/** Extra blur (px) on the bleed layer behind a `contain`-ed image. */
		const WALLPAPER_FIT_BLEED_BLUR = 48;
		/**
		 * Wallpaper rotation (issue #61, second observation): cycle the wallpaper
		 * through a list of image links on a schedule. JSON
		 * `{"on":0|1,"mode":"sequential"|"random","minutes":N,"urls":[…],"lastRotatedAt":ms}`.
		 *
		 * This key is ADDITIVE. `wallpaper-url` keeps meaning "what is showing now"
		 * and every existing reader, gate and migration keeps reading it unchanged;
		 * the list lives here, so nothing is migrated and a build that does not know
		 * this key ignores it. There is deliberately no cursor field: the position in
		 * the list is the position of the URL that is showing, so it cannot drift from
		 * what the user sees.
		 */
		const WALLPAPER_ROTATION_KEY = "dsh-dream-skin:wallpaper-rotation";
		const ROTATION_MODES = ["sequential", "random"];
		const DEFAULT_ROTATION_MODE = "sequential";
		/** Default and accepted rotation interval in minutes (clamped). */
		const DEFAULT_ROTATION_MINUTES = 60;
		// m01852 (user): the store keeps MINUTES, but the box is only ever asked for a value its unit
		// can name — 1..60 minutes, 1..24 hours, 1..7 days — so the floor is one minute, not five.
		const ROTATION_MINUTES_MIN = 1;
		const ROTATION_MINUTES_MAX = 7 * 24 * 60;
		/**
		 * 切换间隔's three unit chips (m01852). Each unit caps at the store's own ceiling expressed in
		 * that unit: 7 days = 10080 min = 168 h, but the box offers the round numbers a person would
		 * actually type — at most 60 minutes, 24 hours or 7 days — and the conversion to minutes stays
		 * the single multiplication below.
		 */
		const ROTATION_UNIT_FACTOR = { minutes: 1, hours: 60, days: 1440 };
		const ROTATION_UNIT_MAX = { minutes: 60, hours: 24, days: 7 };
		/**
		 * The unit a stored interval is shown in when the row mounts: the smallest one whose ceiling
		 * still holds it, so the box never opens on a number its own unit refuses (2 days is 48
		 * hours, which the hours box cannot name — it opens on 天 / 2 instead).
		 */
		const rotationUnitOf = (minutes) => minutes <= ROTATION_UNIT_MAX.minutes
			? "minutes"
			: minutes <= ROTATION_UNIT_MAX.hours * ROTATION_UNIT_FACTOR.hours ? "hours" : "days";
		/** Rotation needs something to rotate between. */
		const ROTATION_MIN_URLS = 2;
		/**
		 * List ceilings. Every entry is a link, never an image, so the list stays far
		 * below the byte budget the wallpaper history needs (`WALLPAPER_HISTORY_BUDGET`):
		 * 20 × 2048 characters is 40 KB. `data:` images are refused here for the same
		 * reason that budget exists — a few of them would exhaust the per-origin quota.
		 */
		const ROTATION_MAX_URLS = 20;
		const ROTATION_URL_MAX_LENGTH = 2048;
		/** Candidates tried per rotation before the interval is spent anyway. */
		const ROTATION_MAX_ATTEMPTS = 3;
		/** A rotation whose image probe has not answered by now is abandoned and retried. */
		const ROTATION_PROBE_TIMEOUT_MS = 3 * 60 * 1000;
		/**
		/**
		 * Where a rotation takes its images from: the saved list of links, or the images
		 * in one folder on this computer (read by the host half, see lib/index.js).
		 */
		const ROTATION_SOURCES = ["links", "folder"];
		const DEFAULT_ROTATION_SOURCE = "links";
		/**
		 * The folder path is a flat string of its own, because the host half reads it
		 * from the persisted state and must not have to parse the rotation JSON.
		 */
		const WALLPAPER_FOLDER_KEY = "dsh-dream-skin:wallpaper-folder";
		const FOLDER_PATH_MAX_LENGTH = 1024;
		/** The dictionary key that explains each code the folder listing can fail with. */
		const FOLDER_ERROR_KEYS = {
			"folder-unset": "bg2.rotationFolderUnset",
			"folder-not-absolute": "bg2.rotationFolderNotAbsolute",
			"folder-missing": "bg2.rotationFolderMissing",
			"folder-not-directory": "bg2.rotationFolderNotDirectory",
			"folder-unreadable": "bg2.rotationFolderUnreadable",
			"host-unreachable": "bg2.rotationFolderHostDown"
		};
		/** How long the host may take to list the folder before the attempt is dropped. */
		const FOLDER_LIST_TIMEOUT_MS = 15 * 1000;
		/** A folder image whose link would be longer than this (very long names) is skipped. */
		const FOLDER_IMAGE_URL_MAX_LENGTH = 700;
		/** Subfolder levels the host lists below the folder (lib/index.js FOLDER_MAX_DEPTH). */
		const FOLDER_MAX_DEPTH = 3;
		/**
		 * Wallpaper framing: an offset of ±100% of the viewport (0 = centred) and a
		 * zoom of 50–300% (100 = untouched).
		 * Stored as integer percent strings so the flat state file never carries
		 * float noise; reads clamp (readIntegerKey) and writes clamp (clampInteger).
		 */
		const WALLPAPER_POS_X_KEY = "dsh-dream-skin:wallpaper-pos-x";
		const WALLPAPER_POS_Y_KEY = "dsh-dream-skin:wallpaper-pos-y";
		const WALLPAPER_ZOOM_KEY = "dsh-dream-skin:wallpaper-zoom";
		const DEFAULT_WALLPAPER_POS = 0;
		const WALLPAPER_POS_MIN = -100;
		const WALLPAPER_POS_MAX = 100;
		const DEFAULT_WALLPAPER_ZOOM = 100;
		const WALLPAPER_ZOOM_MIN = 50;
		const WALLPAPER_ZOOM_MAX = 300;
		/** Default refresh interval in hours (24 h = daily wallpaper). */
		const DEFAULT_REFRESH_HOURS = 24;
		/** Accepted refresh interval range (clamped). */
		const REFRESH_HOURS_MIN = 1;
		const REFRESH_HOURS_MAX = 24 * 30;
		/** How often the refresh scheduler checks whether a refresh is due. */
		const REFRESH_TICK_MS = 60 * 1000;
		/** Sentinel meaning "no accent override — follow the theme's own accent". */
		const DEFAULT_ACCENT = "system";
		/** Marker for a skin that is actually a user-imported pack. */
		const PACK_ID_PREFIX = "dream-pack:";

		/**
		 * Minimum token set a pack must define so it renders coherently.
		 * See docs/themes-spec.md for the full token contract. These are the
		 * core surfaces; missing others fall back to (or are shimmed from) these.
		 */
		const PACK_REQUIRED_TOKENS = [
			"--dsw-alias-bg-base",
			"--dsw-alias-bg-layer-1",
			"--dsw-alias-brand-primary",
			"--dsw-alias-label-primary",
			"--dsw-alias-label-secondary",
			"--dsw-alias-border-l1",
			"--dsw-alias-border-l2"
		];

		/** Regex for a 3/6-digit hex color. */
		const HEX_RE = /^#[\da-f]{3}(?:[\da-f]{3})?$/i;

		/** true when a value is a syntactically plausible CSS color. */
		function looksLikeColor(value) {
			return typeof value === "string" && (HEX_RE.test(value.trim()) || /^(rgb|rgba|hsl|hsla)\(/.test(value.trim()));
		}

		/** Normalize a hex to #rrggbb lowercase, or null. */
		function normalizeHex(value) {
			const m = HEX_RE.exec(String(value ?? "").trim());
			if (!m) return null;
			let hex = m[0].toLowerCase();
			if (hex.length === 4) hex = "#" + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3];
			return hex;
		}

		/**
		 * Validate a parsed pack manifest structure. Returns a { ok, errors }
		 * result WITHOUT mutating it. On ok, the caller receives a normalized copy
		 * with a guaranteed stable `id` and a merged full token table.
		 */
		function validatePack(data) {
			if (typeof data !== "object" || data === null) return { ok: false, errors: ["not an object"] };
			if (data.format !== PACK_FORMAT) return { ok: false, errors: [`format must be "${PACK_FORMAT}"`] };
			if (data.version !== PACK_VERSION) return { ok: false, errors: [`unsupported pack version ${data.version}`] };
			const manifest = data.manifest;
			if (typeof manifest !== "object" || manifest === null) return { ok: false, errors: ["missing manifest"] };
			if (typeof manifest.id !== "string" || !manifest.id.trim()) return { ok: false, errors: ["manifest.id is required"] };
			const id = PACK_ID_PREFIX + manifest.id;
			// Reserved-name check must run on the UNPREFIXED manifest id: with the
			// prefix prepended this comparison could never be true (a check that
			// looks like a defense but never fires).
			if (manifest.id === "system" || manifest.id === "light" || manifest.id === "dark") return { ok: false, errors: [`"${manifest.id}" collides with a reserved id`] };
			if (typeof manifest.name !== "string" || !manifest.name.trim()) return { ok: false, errors: ["manifest.name is required"] };
			if (manifest.colorScheme !== "light" && manifest.colorScheme !== "dark") return { ok: false, errors: [`colorScheme must be light|dark, got ${manifest.colorScheme}`] };
			if (typeof manifest.tokens !== "object" || manifest.tokens === null) return { ok: false, errors: ["manifest.tokens is required"] };
			const tokens = {};
			const errors = [];
			for (const name of PACK_REQUIRED_TOKENS) {
				const value = manifest.tokens[name];
				if (typeof value !== "string" || !looksLikeColor(value)) errors.push(`token ${name} is missing or not a color`);
				else tokens[name] = value;
			}
			// Copy the remaining user-supplied tokens (already owned/validated colors).
			for (const [name, value] of Object.entries(manifest.tokens)) {
				if (!(name in tokens) && typeof value === "string" && looksLikeColor(value)) tokens[name] = value;
			}
			const accent = manifest.accent ? normalizeHex(manifest.accent) : null;
			const pack = {
				format: PACK_FORMAT,
				version: PACK_VERSION,
				manifest: {
					id: manifest.id,
					name: manifest.name,
					nameZh: typeof manifest.nameZh === "string" ? manifest.nameZh : undefined,
					author: typeof manifest.author === "string" ? manifest.author : "anonymous",
					version: typeof manifest.version === "string" ? manifest.version : "1.0.0",
					description: typeof manifest.description === "string" ? manifest.description : "",
					colorScheme: manifest.colorScheme,
					tokens,
					accent
				}
			};
			if (errors.length) return { ok: false, errors };
			return { ok: true, id, pack };
		}

		/** Turn a validated pack manifest into a ThemeRegistration for the runtime. */
		function packToRegistration(pack) {
			return Object.freeze({
				id: PACK_ID_PREFIX + pack.manifest.id,
				colorScheme: pack.manifest.colorScheme,
				tokens: { ...pack.manifest.tokens }
			});
		}

		/**
		 * In-process registry of imported packs. Kept outside React/localStorage
		 * so a pack can be registered into ctx.theme immediately on import and
		 * re-registered on reload without waiting for a slot mount.
		 */
		const importedPacks = [];
		/** Disposers for every pack we registered into ctx.theme, keyed by id. */
		const packDisposers = new Map();

		/** Register or refresh one pack into the theme runtime (idempotent). */
		function applyPackToTheme(ctx, id, registration) {
			const existing = packDisposers.get(id);
			if (existing) {
				existing(); // dispose old layer → theme reset if it was active
				packDisposers.delete(id);
			}
			packDisposers.set(id, ctx.theme.register(registration));
		}

		/** Dispose all packs (on plugin unload). */
		function disposeAllPacks() {
			for (const dispose of packDisposers.values()) dispose();
			packDisposers.clear();
			importedPacks.length = 0;
		}

		/** Read the persisted pack-manifest list. */
		function readPacks() {
			const raw = readStorage(PACKS_KEY);
			if (raw === null) return [];
			try {
				const parsed = JSON.parse(raw);
				return Array.isArray(parsed) ? parsed : [];
			} catch {
				return [];
			}
		}

		/** Persist the pack-manifest list (removing any entry whose id is empty). */
		function writePacks(packs) {
			writeStorage(PACKS_KEY, JSON.stringify(packs.filter((p) => p && p.id)));
		}

		/** Find a pack manifest by id. */
		function findPack(id) {
			return importedPacks.find((p) => p && p.id === id);
		}

		/** Import a validated pack: register it, add to the in-process + persisted list. */
		function importPack(ctx, result) {
			const { id, pack } = result;
			if (findPack(id)) return { ok: false, error: "a pack with this id is already imported" };
			const registration = packToRegistration(pack);
			try {
				applyPackToTheme(ctx, id, registration);
			} catch (e) {
				return { ok: false, error: "register failed: " + (e && e.message ? e.message : String(e)) };
			}
			const record = { id, manifest: pack.manifest };
			importedPacks.push({ ...record, registration });
			const packs = readPacks();
			packs.push({ id, manifest: pack.manifest });
			writePacks(packs);
			return { ok: true, id, name: pack.manifest.name, colorScheme: pack.manifest.colorScheme };
		}

		/** Remove an imported pack by id (falls back to built-in skin if it was active). */
		function unimportPack(ctx, id) {
			const idx = importedPacks.findIndex((p) => p && p.id === id);
			if (idx === -1) return;
			const [removed] = importedPacks.splice(idx, 1);
			const dispose = packDisposers.get(id);
			if (dispose) {
				dispose();
				packDisposers.delete(id);
			}
			const packs = readPacks().filter((p) => p.id !== id);
			writePacks(packs);
			// If the removed pack was active, fall back to the built-in appearance.
			if (ctx.theme.getTheme().preference === id) ctx.theme.setTheme(DEFAULT_SKIN);
			const favorites = readFavorites().filter((f) => f !== id);
			writeFavorites(favorites);
			return removed && removed.manifest ? removed.manifest.name : id;
		}

		/** Re-register persisted packs on (re)load, before restoring the saved skin. */
		function restorePacks(ctx) {
			for (const record of readPacks()) {
				if (!record || !record.manifest || !record.manifest.tokens) continue;
				const validate = validatePack({ format: PACK_FORMAT, version: PACK_VERSION, manifest: record.manifest });
				if (!validate.ok) continue;
				const regression = packToRegistration(validate.pack);
				try {
					applyPackToTheme(ctx, validate.id, regression);
					importedPacks.push({ id: validate.id, manifest: validate.pack.manifest, registration: regression });
				} catch {
					// skip a pack that fails to re-register
				}
			}
		}

		/** Synthesize the export/share manifest for a built-in skin. */
		function builtinPackManifest(id) {
			const skin = SKINS.find((candidate) => candidate.id === id);
			return skin ? {
				id: skin.id, name: skin.id, author: "dsh-dream-skin", version: "1.0.0",
				description: "", colorScheme: skin.colorScheme, tokens: { ...skin.tokens }, accent: undefined
			} : null;
		}

		/** Export a pack as a downloadable JSON Blob (no server needed). */
		function exportPackAsFile(ctx, id) {
			// Built-in skins export their synthesized manifest (same shape the
			// share link produces) so "导出主题包文件" works for every theme —
			// this is the cross-machine path that does not bake the local
			// DSH origin (random port) into a URL.
			let manifest = null;
			const record = findPack(id);
			if (record) manifest = { ...record.manifest };
			else manifest = builtinPackManifest(id);
			if (!manifest) return false;
			const source = { format: PACK_FORMAT, version: PACK_VERSION, manifest };
			const blob = new Blob([JSON.stringify(source, null, 2)], { type: "application/json" });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = (source.manifest.name || id).toLowerCase().replace(/\s+/g, "-") + ".dsh-theme.json";
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
			return true;
		}

		/** UTF-8 string → standard base64 (same bytes as the old escape/unescape path). */
		function encodeBase64Utf8(value) {
			const bytes = new TextEncoder().encode(value);
			let binary = "";
			for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
			return btoa(binary);
		}

		/** Standard base64 → UTF-8 string (decodes links made by older versions too). */
		function decodeBase64Utf8(value) {
			const binary = atob(value);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
			return new TextDecoder().decode(bytes);
		}

		/** Encode a pack manifest into a shareable URL hash (fragment). */
		function packShareUrl(id) {
			// Built-in skins are shareable too: synthesize a pack manifest from the
			// skin's own token table so "复制分享链接" works for every visible theme,
			// not only imported packs (the silent no-op users read as "broken").
			let manifest = null;
			const record = findPack(id);
			if (record) manifest = record.manifest;
			else manifest = builtinPackManifest(id);
			if (!manifest) return null;
			const payload = { format: PACK_FORMAT, version: PACK_VERSION, manifest };
			let encoded;
			try {
				encoded = encodeBase64Utf8(JSON.stringify(payload));
			} catch {
				return null;
			}
			return window.location.origin + window.location.pathname + "#dream-skin-pack=" + encoded;
		}

		/** Decode a shared pack from a URL hash; null when absent/invalid. */
		function decodeShareUrl(hash) {
			const prefix = "#dream-skin-pack=";
			const idx = hash ? hash.indexOf(prefix) : -1;
			if (idx === -1) return null;
			const raw = hash.slice(idx + prefix.length);
			if (!raw) return null;
			// Boot-path size gate (mirrors the file import's PACK_MAX_BYTES): a
			// pathological/malicious link must not run a giant base64+JSON.parse
			// synchronously during apply().
			if (raw.length > PACK_MAX_BYTES) return null;
			try {
				const json = decodeBase64Utf8(raw);
				const data = JSON.parse(json);
				const validate = validatePack(data);
				return validate.ok ? { id: validate.id, pack: validate.pack } : null;
			} catch {
				return null;
			}
		}

		/** Pull a desired accent from the active skin/registration + pack accent. */
		function resolveAccent(snapshot) {
			const active = snapshot.active;
			const brand = active && active.tokens ? active.tokens["--dsw-alias-brand-primary"] : null;
			return typeof brand === "string" && looksLikeColor(brand) ? brand : null;
		}

		//#region dsh-dream-skin: P0 favorites + surprise-me
		/** Read the favorites id list (built-in skins + imported pack ids). */
		function readFavorites() {
			const raw = readStorage(FAVORITES_KEY);
			if (raw === null) return [];
			try {
				const parsed = JSON.parse(raw);
				return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
			} catch {
				return [];
			}
		}

		/** Persist the favorites list. */
		function writeFavorites(list) {
			writeStorage(FAVORITES_KEY, JSON.stringify(list));
		}

		/** Toggle a favorite id; returns true if it is now favorited. */
		function toggleFavorite(id) {
			const list = readFavorites();
			const idx = list.indexOf(id);
			if (idx === -1) {
				list.push(id);
				writeFavorites(list);
				return true;
			}
			list.splice(idx, 1);
			writeFavorites(list);
			return false;
		}

		/** All applyable theme ids (built-in skins + imported packs). */
		function allThemeIds() {
			const built = SKINS.map((s) => s.id);
			for (const p of importedPacks) if (p && p.id) built.push(p.id);
			return built;
		}

		/** Pick a different random theme id than the current one. */
		function randomThemeId(exclude) {
			const ids = allThemeIds().filter((id) => id !== exclude);
			if (ids.length === 0) return null;
			return ids[Math.floor(Math.random() * ids.length)];
		}
		//#endregion

		//#region dsh-dream-skin: P0 stores + module hooks
		/** Accent row slot store. */
		function createAccentStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({ accent: DEFAULT_ACCENT, base: DEFAULT_ACCENT, revision: -1 }),
				actions: {
					sync: (d, accent, base, revision) => {
						if (revision <= d.revision) return;
						d.accent = accent;
						d.base = base;
						d.revision = revision;
					}
				}
			});
		}

		/** Pack library row slot store (ids + names + favorites + active + suggestion). */
		function createPackStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({ ids: [], names: {}, favorites: [], active: null, suggestion: null, revision: -1 }),
				actions: {
					sync: (d, ids, names, favorites, active, suggestion, revision) => {
						if (revision <= d.revision) return;
						d.ids = ids;
						d.names = names;
						d.favorites = favorites;
						d.active = active;
						d.suggestion = suggestion;
						d.revision = revision;
					}
				}
			});
		}

		/**
		 * Suggested wallpaper gradient for a theme (P0-3 per-skin recommendation).
		 *
		 * Read straight off the skin's own `glow` field instead of a second
		 * hand-maintained map: the two used to drift, so the "suggested
		 * background" could show a different light than the skin it belongs to.
		 */
		function wallpapersSuggestionsFor(activeId) {
			const skin = SKINS.find((s) => s.id === activeId);
			return skin && typeof skin.glow === "string" ? skin.glow : null;
		}

		/**
		 * The authored slider / material numbers for a skin. One skin's wash
		 * strength is another skin's glare — `mist` wants a heavy wash behind
		 * real glass, `midnight` wants almost none — so the shipped look has to
		 * travel with the skin instead of being one global average.
		 */
		function skinDefaultsFor(activeId) {
			const skin = SKINS.find((s) => s.id === activeId);
			return skin && skin.defaults ? skin.defaults : null;
		}

		/**
		 * Storage keys a skin's authored look is allowed to set. Deliberately
		 * excludes anything the user *chose* (the skin id itself, the accent,
		 * the packs, favorites, history) and anything that is a wallpaper
		 * SOURCE (image / url / gradient): those follow the skin only through
		 * the existing `followsSkin()` path, which a user-set wallpaper turns
		 * off. Touching them here would resurrect the shipped wallpaper over a
		 * user's own picture — the exact bug this file already fixed twice.
		 */
		const SKIN_DEFAULT_KEYS = [
			WALLPAPER_OPACITY_KEY,
			WALLPAPER_BLUR_KEY,
			SIDEBAR_OPACITY_KEY,
			COMPOSER_OPACITY_KEY,
			MODAL_OPACITY_KEY,
			MATERIAL_PRESET_KEY,
			WALLPAPER_AUTODIM_KEY
		];

		/**
		 * Apply a skin's authored numbers to every key the user has NOT made
		 * their own.
		 *
		 * The ownership test is the existing factory-provenance machinery: a
		 * value that traces back to a factory seed (or still equals the shipped
		 * default on a key the user never touched) is ours to retune; anything
		 * the user moved belongs to them and is left alone. That is why this
		 * can be called on every skin switch without ever eating a setting.
		 *
		 * Writes are tagged `factory: true` — same rule as the boot seeding —
		 * so they are never pushed into the host's durable file. Re-tuning a
		 * slider for the user is not the user's configuration.
		 */
		function applySkinDefaults(id) {
			const defaults = skinDefaultsFor(id);
			if (!defaults) return;
			const values = {
				[WALLPAPER_OPACITY_KEY]: String(defaults.wallpaperOpacity),
				[WALLPAPER_BLUR_KEY]: String(defaults.wallpaperBlur),
				[SIDEBAR_OPACITY_KEY]: String(defaults.sidebarOpacity),
				[COMPOSER_OPACITY_KEY]: String(defaults.composerOpacity),
				[MODAL_OPACITY_KEY]: String(defaults.modalOpacity),
				[MATERIAL_PRESET_KEY]: String(defaults.material),
				[WALLPAPER_AUTODIM_KEY]: defaults.autodim ? "1" : "0"
			};
			// One batch for the whole retune: the provenance snapshot is a single
			// storage key holding every seeded value, so persisting it per key
			// rewrote it up to seven times for one skin switch (issue #84). The
			// gate in tests/client.smoke.test.cjs budgets the writes and reddens
			// on amplification.
			withFactorySnapshotBatch(() => {
				for (const key of SKIN_DEFAULT_KEYS) {
					const next = values[key];
					if (next === undefined || next === "undefined") continue;
					const current = readStorage(key);
					// A key the user owns is never retuned. `isFactorySeededValue`
					// also answers true for "never touched and still sitting on the
					// shipped default", which is exactly the upgrade path: an
					// existing user who never moved these sliders gets the new
					// authored look, and one who did keeps their numbers.
					if (current !== null && !isFactorySeededValue(key, current)) continue;
					if (current === next) continue;
					// Deliberately NOT `writeSidebarOpacityForSlider`: that path
					// releases the wallpaper link because a DRAG is the user asking
					// for separate control. A skin switch is not the user asking —
					// flipping their "跟随壁纸" checkbox as a side effect of picking
					// a colour would change a visible setting for no visible reason.
					// While linked the value is inert anyway (shadeTokens2 reads the
					// canvas alpha), and it is waiting for the moment they unlink.
					writeStorage(key, next, { factory: true });
				}
			});
		}

		/**
		 * Whether the user has explicitly set a wallpaper of any kind. When false
		 * (no wallpaper from the user), applying a skin can smart-attach that
		 * skin's recommended iOS diffused-glow gradient so the "material" side of
		 * the premium look appears automatically without clobbering a user choice.
		 */
		function userSetWallpaper() {
			const kind = readStorage(WALLPAPER_KIND_KEY);
			if (kind === "url" || kind === "gradient") return true;
			return readWallpaper() !== null;
		}

		/**
		 * Whether the current wallpaper is the active skin's built-in diffused-glow
		 * gradient and should follow when the user switches skins. When true, a skin
		 * switch swaps the wallpaper to the new skin's matching gradient; when the
		 * user has set their own wallpaper, this is false and switching skins leaves
		 * the wallpaper untouched.
		 * Compatibility: before the flag existed (≤0.4.0), a skin auto-attached its
		 * gradient without marking it. So if the current wallpaper is EXACTLY one of
		 * the built-in skin gradients, we still treat it as skin-following even when
		 * the flag is absent — fixing "switching skins didn't swap the background".
		 */
		function followsSkin() {
			if (readStorage(WALLPAPER_FOLLOWS_SKIN_KEY) === "1") return true;
			if (readStorage(WALLPAPER_KIND_KEY) !== "gradient") return false;
			const g = readStorage(WALLPAPER_GRADIENT_KEY);
			if (!g) return false;
			return SKINS.some((s) => wallpapersSuggestionsFor(s.id) === g);
		}

		/** Module-level hooks the PacksRow component uses to import/export/share. */
		let packsImportHandler = null;
		let packExporter = null;
		let packShare = null;

		/** Advanced wallpaper row store: kind + url + gradient + autodim + fill mode + rotation. */
		function createAdvancedWallpaperStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({ kind: "image", url: null, gradient: null, autodim: false, refreshOn: false, refreshHours: DEFAULT_REFRESH_HOURS, fit: DEFAULT_WALLPAPER_FIT, posX: DEFAULT_WALLPAPER_POS, posY: DEFAULT_WALLPAPER_POS, zoom: DEFAULT_WALLPAPER_ZOOM, hasImage: false, rotation: { on: false, mode: DEFAULT_ROTATION_MODE, minutes: DEFAULT_ROTATION_MINUTES, urls: [], source: DEFAULT_ROTATION_SOURCE, folder: "", folderCount: null, folderError: null, performance: false }, revision: -1 }),
				actions: {
					sync: (d, kind, url, gradient, autodim, refreshOn, refreshHours, fit, rotation, posX, posY, zoom, hasImage, performance, revision) => {
						if (revision <= d.revision) return;
						d.kind = kind;
						d.url = url;
						d.gradient = gradient;
						d.autodim = autodim;
						d.refreshOn = refreshOn;
						d.refreshHours = refreshHours;
						d.fit = fit;
						d.rotation = rotation;
						d.posX = posX;
						d.posY = posY;
						d.zoom = zoom;
						// A Boolean, not a storage read inside the render: selectors only re-render
						// when their own slice changes, so "local image picked" must be STATE or the
						// framing group appears only after some other control happens to move.
						d.hasImage = hasImage;
						// Same reason: low power is what makes 「模糊填充」 a no-op (issue #110 drops
						// the bleed layer), and the row has to say it — so it arrives as state.
						d.performance = performance;
						d.revision = revision;
					}
				}
			});
		}

		/** Popup-opacity row store: the current fill weight (0..1) + revision. */
		function createModalOpacityStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({ opacity: DEFAULT_MODAL_OPACITY, revision: -1 }),
				actions: {
					sync: (d, opacity, revision) => {
						if (revision <= d.revision) return;
						d.opacity = opacity;
						d.revision = revision;
					}
				}
			});
		}

		/**
		 * Glass-effect row store: every translucency value in ONE place — wallpaper
		 * opacity/blur, sidebar opacity, composer (input) opacity, popup opacity and
		 * the active material preset — written only by this plugin.
		 */
		function createGlassStore() {
			return (0, _runtime_client.defineStore)({
				init: () => ({
					opacity: DEFAULT_WALLPAPER_OPACITY,
					blur: DEFAULT_WALLPAPER_BLUR,
					sidebarOpacity: DEFAULT_SIDEBAR_OPACITY,
					composerOpacity: DEFAULT_COMPOSER_OPACITY,
					modalOpacity: DEFAULT_MODAL_OPACITY,
					materialPreset: DEFAULT_MATERIAL_PRESET,
					performance: readPerformanceMode(),
					performanceAuto: !isPerformanceExplicit(),
					revision: -1
				}),
				actions: {
					sync: (d, opacity, blur, sidebarOpacity, composerOpacity, modalOpacity, materialPreset, revision, performance, performanceAuto) => {
						if (revision <= d.revision) return;
						d.opacity = opacity;
						d.blur = blur;
						d.sidebarOpacity = sidebarOpacity;
						d.composerOpacity = composerOpacity;
						d.modalOpacity = modalOpacity;
						d.materialPreset = materialPreset;
						// Appended so existing positional callers keep their meaning.
						if (performance !== undefined) d.performance = performance;
						if (performanceAuto !== undefined) d.performanceAuto = performanceAuto;
						d.revision = revision;
					}
				}
			});
		}
		//#endregion

		//#region dsh-dream-skin: P0 accent override
		/** Token names the accent override shades (brand + primary surfaces). */
		const ACCENT_TOKENS = [
			"--dsw-alias-brand-primary",
			"--dsw-alias-state-business-primary",
			"--dsw-alias-button-primary-fill",
			"--dsw-alias-button-primary-dimmed"
		];
		/** Cached accent currently applied (hex or null). */
		let appliedAccent = null;

		/**
		 * Read the persisted accent (`#rrggbb`, `${skinId}` to borrow a skin's
		 * accent, or `system` + null when unset).
		 */
		function readAccent() {
			const raw = readStorage(ACCENT_KEY);
			if (raw === null || raw === DEFAULT_ACCENT) return null;
			if (HEX_RE.test(raw.trim())) return raw.toLowerCase();
			const skin = SKINS.find((s) => s.id === raw.trim());
			return skin ? skin.tokens["--dsw-alias-brand-primary"] : null;
		}

		/** Apply (or clear) the accent override layer. Returns the accent used. */
		function applyAccent(ctx) {
			const accent = readAccent();
			if (accent === null) {
				accentTokenOverrides = {};
				applyCombinedTokenOverrides(ctx);
				appliedAccent = null;
				return null;
			}
			const pair = { light: accent, dark: accent };
			const overrides = {};
			for (const name of ACCENT_TOKENS) overrides[name] = pair;
			accentTokenOverrides = overrides;
			applyCombinedTokenOverrides(ctx);
			appliedAccent = accent;
			return accent;
		}

		/** Set (or clear with null) the accent override. */
		function setAccent(ctx, value) {
			writeStorage(ACCENT_KEY, value === null || value === DEFAULT_ACCENT ? null : String(value));
			return applyAccent(ctx);
		}
		//#endregion

		//#region dsh-dream-skin: P0 wallpaper 2.0 (url / gradient / auto-dim)
		/** Read wallpaper kind (image|url|gradient). */
		function readWallpaperKind() {
			const kind = readStorage(WALLPAPER_KIND_KEY);
			return kind === "url" || kind === "gradient" ? kind : "image";
		}

		/**
		 * The CSS of a SOLID background (W6a / A1): a gradient whose two stops are the
		 * same colour. A solid fill is therefore a wallpaper like any other and needs
		 * no fourth `kind` — the three values stay image|url|gradient (A2's clear walk
		 * and every render gate keep working unchanged).
		 */
		function solidGradientOf(color) {
			return "linear-gradient(0deg, " + color + ", " + color + ")";
		}

		/**
		 * The colour of a same-colour two-stop gradient, or null for a real gradient.
		 * This ONE test separates 「纯色背景」 from 「渐变色」: both are the gradient kind,
		 * so the form the row shows has to be derived from the VALUE instead of from a
		 * new stored field.
		 */
		function solidColorOf(value) {
			if (typeof value !== "string") return null;
			const m = /^linear-gradient\(\s*[-+]?[0-9.]+deg\s*,\s*(#[0-9a-f]{3,8})\s*(?:0%)?\s*,\s*(#[0-9a-f]{3,8})\s*(?:100%)?\s*\)$/i.exec(value.trim());
			if (m === null) return null;
			const color = m[1].toLowerCase();
			return color === m[2].toLowerCase() ? color : null;
		}

		/**
		 * The background FORM the stored state IS (W6a / A3 — derived, never stored):
		 * the gradient kind splits into 纯色 / 渐变 by `solidColorOf`, url splits into
		 * 轮播 / 固定图片 by the rotation switch, and image is always a fixed picture.
		 * `rotation.on` is the only thing that makes a rotation, so "picked the rotation
		 * form but never armed it" CANNOT be stored — the select derives back and the
		 * row says why (see the inline refusal line in the advanced row).
		 */
		function wallpaperFormOf(kind, gradient, rotationOn) {
			if (kind === "gradient") return solidColorOf(gradient) === null ? "gradient" : "solid";
			if (kind === "url" && rotationOn) return "rotation";
			return "fixed";
		}

		/** Read the persistable wallpaper URL string (for url kind). */
		function readWallpaperUrl() {
			const raw = readStorage(WALLPAPER_URL_KEY);
			return raw && raw.length > 4 ? raw : null;
		}

		/**
		 * Whether a string is acceptable as a URL wallpaper. Only image schemes
		 * are allowed (http/https/data:image); javascript:, file:, vbscript: and
		 * friends are refused. Control characters (which would silently corrupt
		 * the CSS value) are rejected too. Quotes/backslashes are fine here —
		 * they are escaped later when the value is embedded into a CSS url().
		 */
		function isSafeWallpaperUrl(value) {
			if (typeof value !== "string" || value.trim().length < 5) return false;
			if (/[\u0000-\u001f\u007f]/.test(value)) return false;
			return /^(https?:|data:image\/)/i.test(value.trim());
		}

		/** Escape a wallpaper URL for embedding inside url("...") in a CSS value. */
		function cssUrlValue(value) {
			return value.replace(/[\\"]/g, (ch) => (ch === "\\" ? "\\\\" : "\\\""));
		}

		/**
		 * Whether a string is acceptable as a gradient wallpaper. The gradient is
		 * applied via `el.style.backgroundImage = …` (a CSSOM property write), so it
		 * cannot escape through `;` or `}` — but a gradient is still a CSS image
		 * value, and legitimate-looking `url()`, `image-set()`, `element()` and
		 * `cross-fade()` functions would make the page silently fetch an
		 * attacker-chosen endpoint (intranet probe / tracking beacon). Host state and
		 * third-party share links can write this value, so we refuse anything that is
		 * not a pure gradient stack.
		 */
		/**
		 * Normalise a CSS value for SECURITY inspection only (A-2.1): strip
		 * `/* *\/` comments, decode `\\XX…` hex escapes (`\75 rl(` IS `url(` to
		 * the CSSOM parser) and `\c` literal escapes. The denylist ran on the
		 * RAW string before, so any escape variant of `url(` walked straight
		 * through it — chasing variants with a bigger denylist never ends, so
		 * the check now runs on the normalised form instead.
		 */
		function normalizeCssForInspection(value) {
			let out = value.replace(/\/\*[\s\S]*?\*\//g, "");
			out = out.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|(.))/g, (_m, hex, ch) => {
				if (hex) {
					const code = parseInt(hex, 16);
					if (code <= 0 || code > 0x10FFFF) return "\uFFFD";
					// R-1 (external review 9.27.0 round 2): CSS decodes escapes
					// FIRST, then a decoded newline/CR/FF outside a string is a
					// line continuation — DELETED, not kept. So `\a` must not
					// INSERT a newline into the inspected form (that produced
					// `u\nrl(`, which the denylist's `url\s*\(` cannot see).
					// NULL decodes to U+FFFD per the CSS spec.
					if (code === 0x0a || code === 0x0d || code === 0x0c) return "";
					if (code === 0) return "\uFFFD";
					return String.fromCodePoint(code);
				}
				return ch === "\n" || ch === "\r" || ch === "\f" ? "" : (ch ?? "");
			});
			return out;
		}

		function isSafeWallpaperGradient(value) {
			if (typeof value !== "string" || value.trim().length < 5) return false;
			const v = value.trim();
			if (/[\u0000-\u001f\u007f]/.test(v)) return false;
			// Inspect the NORMALISED form: escapes and comments are decoded
			// first, then the denylist and the prefix allowlist both run on
			// something the CSSOM parser would see. A value that only decodes
			// into junk fails the prefix test anyway — strictness is the safe
			// direction here (the raw value is what gets stored and applied).
			const n = normalizeCssForInspection(v).trim().toLowerCase();
			// R-1 double gate: decoding itself can introduce control characters
			// (e.g. `\2\0` → "2" + NUL). The normalized form must pass the same
			// control-char fence the raw value is checked against.
			if (/[\u0000-\u001f\u007f]/.test(n)) return false;
			// Refuse any image-fetching or legacy function, wherever it appears.
			if (/(url\s*\(|image-set\s*\(|element\s*\(|cross-fade\s*\(|-moz-element|expression\s*\(|@import|javascript:)/.test(n)) return false;
			// The value must be a gradient stack (a bare color or any other image
			// kind is out of scope here). Legacy vendor prefixes are deliberately
			// NOT admitted (A-2.2 decision): the runtime is evergreen Chromium,
			// `-webkit-linear-gradient` is a different (legacy) grammar, and
			// widening the allowlist invites widening the parser surface.
			return /^(?:linear|radial|conic)-gradient\(/.test(n);
		}

		// A-2.2: "visible degradation" (#50/#51 philosophy) — when the render
		// gate ignores a stored gradient, say so once per value in the console
		// instead of letting the wallpaper silently vanish.
		// R-5 (external review 9.27.0 round 2): the dedupe set is capped to
		// damp warning floods, but on FULL it now evicts the OLDEST entry
		// (insertion-order FIFO) instead of silencing every newer value —
		// Set iteration order is insertion order, so `keys().next()` is the
		// oldest. Silence-after-20 was exactly the phenomenon A-2.2 removed.
		// Window-scoped (not closure-local): one page = one cap across reloads
		// of the module, and the smoke test can fill the cap and watch the
		// eviction — a closure-local Set reset per factory call made the
		// first R-5 case unauditable (the cap could never engage, so the
		// case could never fail).
		const RENDER_GATE_WARN_CAP = 20;
		const renderGateWarned = (window.__DSH_DREAM_SKIN_RENDER_GATE_SEEN__ ??= new Set());
		function warnRenderGateSkip(what, value, reason) {
			try {
				const key = what + "\u0000" + (value || "");
				if (renderGateWarned.has(key)) return;
				if (renderGateWarned.size >= RENDER_GATE_WARN_CAP) {
					const oldest = renderGateWarned.keys().next().value;
					if (oldest !== undefined) renderGateWarned.delete(oldest);
				}
				renderGateWarned.add(key);
				console.warn(`[dsh-dream-skin] stored ${what} was ignored for safety (${reason}):`, String(value).slice(0, 80));
			} catch {}
		}

		/** Read the gradient CSS (for gradient kind). */
		function readWallpaperGradient() {
			const raw = readStorage(WALLPAPER_GRADIENT_KEY);
			return raw && raw.length > 4 ? raw : null;
		}

		/** Whether auto-dim wallpapers while a task is focused. */
		function readWallpaperAutodim() {
			return readStorage(WALLPAPER_AUTODIM_KEY) === "1";
		}

		/** Persist auto-dim. */
		function writeWallpaperAutodim(on) {
			writeStorage(WALLPAPER_AUTODIM_KEY, on ? "1" : "0");
		}

		/** Read the wallpaper fill mode; anything unrecognised falls back to `cover`. */
		function readWallpaperFit() {
			const raw = readStorage(WALLPAPER_FIT_KEY);
			return WALLPAPER_FIT_VALUES.includes(raw) ? raw : DEFAULT_WALLPAPER_FIT;
		}

		/**
		 * Clamp a user-supplied number into [min,max]; NaN falls back to `fallback`.
		 * Writes go through this so a slider event can never persist NaN or a
		 * value outside the range the render layer understands.
		 */
		function clampInteger(value, min, max, fallback) {
			const n = Number(value);
			if (!Number.isFinite(n)) return fallback;
			return Math.min(max, Math.max(min, Math.round(n)));
		}

		/**
		 * Read a framing key as a clamped integer. A bad value is ignored at
		 * render time and deliberately NOT written back (same discipline as `fit`):
		 * a tampered state file must not smuggle anything into background-position
		 * or transform. Argument order mirrors `clampInteger(value, min, max,
		 * fallback)` — only the first parameter differs (key instead of value).
		 */
		function readIntegerKey(key, min, max, fallback) {
			const raw = readStorage(key);
			if (raw === null) return fallback;
			// "" is "not set", not "zero": `Number("") === 0` would clamp the zoom to its
			// 50 % floor instead of the shipped 100 %, i.e. the wrong reading would land on
			// the value that does the most visible damage. Bad values fall back, unread.
			if (typeof raw === "string" && raw.trim() === "") return fallback;
			return clampInteger(raw, min, max, fallback);
		}

		/**
		 * The background-position for one axis. 0 stays a plain "50%" (identical
		 * to the pre-framing render, so an untouched wallpaper does not move);
		 * non-zero offsets use calc so the image can leave the frame entirely —
		 * percentage positioning alone is trapped by (container - image).
		 */
		function axisPosition(offset, unit) {
			if (offset === 0) return "50%";
			return offset < 0 ? `calc(50% - ${-offset}${unit})` : `calc(50% + ${offset}${unit})`;
		}

		/** Wallpaper offset X (-100..100% of the viewport; 0 = centred). */
		function readWallpaperPosX() {
			return readIntegerKey(WALLPAPER_POS_X_KEY, WALLPAPER_POS_MIN, WALLPAPER_POS_MAX, DEFAULT_WALLPAPER_POS);
		}

		/** Wallpaper offset Y (-100..100% of the viewport; 0 = centred). */
		function readWallpaperPosY() {
			return readIntegerKey(WALLPAPER_POS_Y_KEY, WALLPAPER_POS_MIN, WALLPAPER_POS_MAX, DEFAULT_WALLPAPER_POS);
		}

		/** Wallpaper zoom (50–300%; 100 = no scaling). */
		function readWallpaperZoom() {
			return readIntegerKey(WALLPAPER_ZOOM_KEY, WALLPAPER_ZOOM_MIN, WALLPAPER_ZOOM_MAX, DEFAULT_WALLPAPER_ZOOM);
		}

		/**
		 * Put the framing back to the shipped default (centred, 100%). Called when the
		 * picture changes or the fill mode changes: a fresh crop should not inherit the
		 * previous picture's offsets — and "完整显示" only shows the whole photo when
		 * the zoom is identity.
		 */
		function resetWallpaperFraming() {
			writeStorage(WALLPAPER_POS_X_KEY, String(DEFAULT_WALLPAPER_POS));
			writeStorage(WALLPAPER_POS_Y_KEY, String(DEFAULT_WALLPAPER_POS));
			writeStorage(WALLPAPER_ZOOM_KEY, String(DEFAULT_WALLPAPER_ZOOM));
		}

		/**
		 * Strip our own cache-busting `t=<ms-epoch>` parameter from a URL.
		 * Idempotent, and leaves every other query parameter and the fragment
		 * untouched. Only a 13-digit (millisecond epoch) `t` value is treated as
		 * ours, so a user's own short `t=` parameter is never removed.
		 */
		function stripWallpaperBust(url) {
			if (typeof url !== "string" || url.indexOf("t=") === -1) return url;
			const hashIndex = url.indexOf("#");
			const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
			const body = hashIndex === -1 ? url : url.slice(0, hashIndex);
			const qIndex = body.indexOf("?");
			if (qIndex === -1) return url;
			const head = body.slice(0, qIndex);
			const kept = body.slice(qIndex + 1).split("&").filter((part) => part !== "" && !/^t=\d{13}$/.test(part));
			return head + (kept.length > 0 ? `?${kept.join("&")}` : "") + hash;
		}

		/**
		 * Read the scheduled-refresh config {on, hours, lastFiredAt}. The stored
		 * wallpaper URL always stays the user's clean URL — the cache-busting
		 * stamp lives only in `lastFiredAt` and is applied at render time, so a
		 * scheduled refresh can never pollute the persisted URL (blue-team R6).
		 */
		function readWallpaperRefreshConfig() {
			const raw = readStorage(WALLPAPER_REFRESH_KEY);
			if (raw !== null) {
				try {
					const parsed = JSON.parse(raw);
					if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
						const on = parsed.on === 1 || parsed.on === true;
						let hours = Number(parsed.hours);
						if (!Number.isFinite(hours)) hours = DEFAULT_REFRESH_HOURS;
						hours = Math.min(REFRESH_HOURS_MAX, Math.max(REFRESH_HOURS_MIN, Math.round(hours)));
						const lastFiredAt = Number(parsed.lastFiredAt);
						return { on, hours, lastFiredAt: Number.isFinite(lastFiredAt) && lastFiredAt > 0 ? lastFiredAt : 0 };
					}
				} catch { /* corrupt — fall through to default */ }
			}
			return { on: false, hours: DEFAULT_REFRESH_HOURS, lastFiredAt: 0 };
		}

		/** Persist the scheduled-refresh config, preserving lastFiredAt unless given. */
		function writeWallpaperRefreshConfig(cfg) {
			const prev = readWallpaperRefreshConfig();
			const lastFiredAt = Number(cfg.lastFiredAt);
			writeStorage(WALLPAPER_REFRESH_KEY, JSON.stringify({
				on: cfg.on ? 1 : 0,
				hours: Math.min(REFRESH_HOURS_MAX, Math.max(REFRESH_HOURS_MIN, Math.round(Number(cfg.hours) || DEFAULT_REFRESH_HOURS))),
				lastFiredAt: Number.isFinite(lastFiredAt) && lastFiredAt > 0 ? Math.round(lastFiredAt) : prev.lastFiredAt
			}));
		}

		/**
		 * Render-time cache-busting URL: the stored URL stays the user's clean
		 * URL and the stamp is appended only for the CSS value, so scheduled
		 * refreshes never accumulate `?t=` parameters in persisted state
		 * (blue-team R6). The stamp is the last refresh time, so the value is
		 * stable between refreshes (no needless re-downloads).
		 */
		function stampedWallpaperUrl(url, stamp) {
			const clean = stripWallpaperBust(url);
			// Split off any `#fragment` BEFORE appending: a query appended after
			// `#` lands inside the fragment, is never sent to the server, and the
			// browser keeps serving the cached image — i.e. scheduled refresh
			// silently becomes a no-op for every link carrying a fragment
			// (third-party review T1).
			const hashIndex = clean.indexOf("#");
			const hash = hashIndex === -1 ? "" : clean.slice(hashIndex);
			const body = hashIndex === -1 ? clean : clean.slice(0, hashIndex);
			return `${body}${body.includes("?") ? "&" : "?"}t=${stamp}${hash}`;
		}

		// ── scheduled URL-wallpaper refresh (issue #45; blue-team R5/R6) ───────
		// The scheduler lives at MODULE scope and is driven from apply(), never
		// from the settings row's mount callback: a closed (or future-virtualized)
		// settings panel must not be able to stop the schedule (R5). Due-ness is
		// computed from the persisted `lastFiredAt`, never from "when this page
		// happened to open" — so closing DSH overnight cannot reset a 24 h phase
		// (R5). The tick is only a wake-up; the boot catch-up and the
		// visibilitychange catch-up cover restarts, sleeping machines and tabs
		// that were closed for a day.
		let refreshTimer = null;
		let refreshVisibilityHandler = null;
		let refreshNotify = null;

		/** Run one scheduled refresh when due; true when a refresh was committed. */
		function runScheduledWallpaperRefresh(ctx) {
			const cfg = readWallpaperRefreshConfig();
			if (!cfg.on) return false;
			if (readWallpaperKind() !== "url") return false;
			const url = readWallpaperUrl();
			if (url === null || !isSafeWallpaperUrl(url)) return false;
			// One stamp, shared by the preload probe and the persisted value, so the
			// probe verifies exactly the URL that will be rendered (third-party
			// review P3: probe used raw Date.now() while persistence rounded it).
			const stamp = Math.round(Date.now());
			if (cfg.lastFiredAt > 0 && stamp - cfg.lastFiredAt < cfg.hours * 60 * 60 * 1000) return false;
			const clean = stripWallpaperBust(url);
			const commit = () => {
				writeWallpaperRefreshConfig({ on: true, hours: cfg.hours, lastFiredAt: stamp });
				writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
				applyWallpaper2(ctx);
				if (typeof refreshNotify === "function") refreshNotify();
			};
			// Preload before committing: a dead or blocked link keeps the current
			// wallpaper instead of silently blanking it (R6).
			if (typeof Image !== "function") {
				commit();
				return true;
			}
			try {
				const probe = new Image();
				probe.onload = () => { try { commit(); } catch {} };
				probe.onerror = () => {
					try { console.warn("[dsh-dream-skin] scheduled wallpaper refresh could not load the image — keeping the current wallpaper:", clean); } catch {}
				};
				probe.src = stampedWallpaperUrl(clean, stamp);
			} catch {
				commit();
			}
			return true;
		}

		// ── wallpaper rotation (issue #61, second observation) ────────────────
		// Rotation rides the SAME wake-up tick and visibility listener as the
		// scheduled refresh above: there is no second timer, so the per-generation
		// ownership rules below (blue-team B-A-01) cover it unchanged.
		//
		// Phase. Rotation keeps its own `lastRotatedAt`. A rotation commit ALSO
		// writes the refresh config's `lastFiredAt`, because #61 defined that field
		// as "when this image was last (re)fetched" and a rotation is exactly that
		// for the new link: it is the render-time cache-bust stamp, and it re-phases
		// the URL refresh so the two cannot both fetch in one tick.
		let rotationEpoch = 0;
		let rotationInFlight = false;
		let rotationStartedAt = 0;

		/** Clamp a rotation interval to the accepted range; junk reads as the default. */
		function clampRotationMinutes(value) {
			const n = Math.round(Number(value));
			if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return DEFAULT_ROTATION_MINUTES;
			return Math.min(ROTATION_MINUTES_MAX, Math.max(ROTATION_MINUTES_MIN, n));
		}

		/**
		 * Whether one list entry is acceptable. It must pass the same gate as a single
		 * URL wallpaper (`isSafeWallpaperUrl`) and, on top of it, be an http(s) link
		 * of bounded length: `data:image` is admissible as a lone wallpaper but not as
		 * a list entry (see ROTATION_MAX_URLS).
		 */
		function isRotationUrl(value) {
			return typeof value === "string"
				&& value.length <= ROTATION_URL_MAX_LENGTH
				&& /^https?:\/\//i.test(value)
				&& isSafeWallpaperUrl(value);
		}

		/**
		 * The link of one image served by the host half's folder route, in exactly the
		 * shape this plugin builds it: relative to the document (so it resolves under
		 * `dsh-app://app/` in Desktop and under a gateway sub-path alike), the one route
		 * path, a percent-encoded relative image path (at most FOLDER_MAX_DEPTH
		 * subfolders, then the file; the same segment rule as the host route), and a
		 * size-mtime version. It can only ever name this plugin's own route, so it
		 * fetches nothing from another host.
		 *
		 * This is deliberately NOT part of `isSafeWallpaperUrl`: the box where a user
		 * types a link, and every list entry, keep refusing it. Only what the plugin
		 * itself wrote (the render gate, host-state adoption and the rotation commit)
		 * accepts it.
		 */
		function isFolderImagePath(value) {
			if (typeof value !== "string" || value.length > FOLDER_IMAGE_URL_MAX_LENGTH) return false;
			const m = /^auriga\/appearance\/api\/folder\/file\?name=((?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-F]{2})+)&v=\d{1,16}-\d{1,16}$/.exec(value);
			if (m === null) return false;
			let name;
			try {
				name = decodeURIComponent(m[1]);
			} catch {
				return false;
			}
			const segments = name.split("/");
			return segments.length <= FOLDER_MAX_DEPTH + 1 && segments.every((segment) => segment.length > 0 && !/[\\\u0000-\u001f]/.test(segment) && !segment.startsWith("."));
		}

		/** Whether a stored `wallpaper-url` may be painted: a safe link, or one of our folder images. */
		function isRenderableWallpaperUrl(value) {
			return isSafeWallpaperUrl(value) || isFolderImagePath(value);
		}

		/**
		 * Keep the entries that pass the gate, one by one: a bad entry is dropped on
		 * its own and never costs the rest of the list. Clean (no `t=` stamp),
		 * de-duplicated, capped.
		 */
		function normalizeRotationUrls(list) {
			if (!Array.isArray(list)) return [];
			const out = [];
			for (const item of list) {
				if (typeof item !== "string") continue;
				const clean = stripWallpaperBust(item.trim());
				if (!isRotationUrl(clean) || out.includes(clean)) continue;
				out.push(clean);
				if (out.length >= ROTATION_MAX_URLS) break;
			}
			return out;
		}

		/**
		 * Read the rotation config. The list is filtered entry by entry on EVERY read,
		 * so a hand-edited or host-adopted state file can never put an entry past the
		 * gate into a rotation commit.
		 */
		function readWallpaperRotationConfig() {
			const fallback = { on: false, mode: DEFAULT_ROTATION_MODE, minutes: DEFAULT_ROTATION_MINUTES, urls: [], lastRotatedAt: 0, source: DEFAULT_ROTATION_SOURCE };
			const raw = readStorage(WALLPAPER_ROTATION_KEY);
			if (raw === null || raw === undefined || raw === "") return fallback;
			try {
				const parsed = JSON.parse(raw);
				if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
				const last = Number(parsed.lastRotatedAt);
				return {
					on: parsed.on === 1 || parsed.on === true,
					mode: ROTATION_MODES.includes(parsed.mode) ? parsed.mode : DEFAULT_ROTATION_MODE,
					minutes: clampRotationMinutes(parsed.minutes),
					urls: normalizeRotationUrls(parsed.urls),
					lastRotatedAt: Number.isFinite(last) && last > 0 ? last : 0,
					source: ROTATION_SOURCES.includes(parsed.source) ? parsed.source : DEFAULT_ROTATION_SOURCE
				};
			} catch {
				// A corrupt value reads as "rotation never configured"; the next user
				// action rewrites the whole key.
				return fallback;
			}
		}

		/** Merge a patch into the stored rotation config; every field is re-validated. */
		function writeWallpaperRotationConfig(patch) {
			const next = { ...readWallpaperRotationConfig(), ...patch };
			const last = Number(next.lastRotatedAt);
			writeStorage(WALLPAPER_ROTATION_KEY, JSON.stringify({
				on: next.on ? 1 : 0,
				mode: ROTATION_MODES.includes(next.mode) ? next.mode : DEFAULT_ROTATION_MODE,
				minutes: clampRotationMinutes(next.minutes),
				urls: normalizeRotationUrls(next.urls),
				lastRotatedAt: Number.isFinite(last) && last > 0 ? Math.round(last) : 0,
				source: ROTATION_SOURCES.includes(next.source) ? next.source : DEFAULT_ROTATION_SOURCE
			}));
		}

		/**
		 * Field-level rotation reset (11.4.0). Two rules, both learned the hard way:
		 *
		 *  1. Rewrite the SWITCHES, copy `urls` out of the stored string VERBATIM — never
		 *     through readWallpaperRotationConfig(), which de-duplicates, refuses what the render
		 *     gate refuses and caps at 20: merging through it pushed 20 links over a file holding
		 *     25 (blue-team-fix B2/B8), while eight READMEs promise the list is untouched.
		 *  2. Write only what reads as a list. `"null"`, `"{}"`, corrupt JSON, an array, a
		 *     non-array `urls` all pass a "raw is non-empty" test and all flatten to `urls: []`
		 *     in the reader — pushing that over a file the probe never answered about is B1 in a
		 *     costume (B3). Not writing is not pushing, and a value the reader cannot use already
		 *     IS the factory answer, so skipping is not half a reset.
		 *
		 * hostProbeSettled is the other half: on a dynamic-port restart the durable list is only
		 * readable once the probe adopts it; the timeout / {ok:false} exits open that gate WITHOUT
		 * adopting (T6) — hence parkedRotationReset.
		 */
		function resetWallpaperRotationConfig() {
			if (!hostProbeSettled) return false;
			const raw = readStorage(WALLPAPER_ROTATION_KEY);
			if (typeof raw !== "string" || raw === "") return false;
			let stored;
			try { stored = JSON.parse(raw); } catch { return false; }
			if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return false;
			if (!Array.isArray(stored.urls)) return false;
			writeStorage(WALLPAPER_ROTATION_KEY, JSON.stringify({
				on: 0,
				mode: DEFAULT_ROTATION_MODE,
				minutes: DEFAULT_ROTATION_MINUTES,
				source: DEFAULT_ROTATION_SOURCE,
				lastRotatedAt: 0,
				urls: stored.urls
			}));
			return true;
		}
		/**
		 * Pay the rotation segment a reset parked while the probe was in flight, once per settled
		 * exit. Two things retire the debt without writing: no readable list (nothing to reset),
		 * or the USER wrote rotation after the press — the later action outranks the parked one,
		 * else an answer landing seconds late reverts what they set in between (B1/B7). Adoption
		 * is not that write: it fills `stateCache`, never `writtenKeys`.
		 */
		function flushParkedRotationReset() {
			if (!parkedRotationReset) return false;
			parkedRotationReset = false;
			if (writtenKeys.has(WALLPAPER_ROTATION_KEY)) return false;
			return resetWallpaperRotationConfig();
		}

		/** What the settings row shows: the config without its internal phase stamp. */
		function readWallpaperRotationView() {
			const cfg = readWallpaperRotationConfig();
			return {
				on: cfg.on, mode: cfg.mode, minutes: cfg.minutes, urls: cfg.urls,
				source: cfg.source, folder: readWallpaperFolder() ?? "", folderCount: folderInfo.count, folderError: folderInfo.error
			};
		}

		/**
		 * The next links to try, best first, at most ROTATION_MAX_ATTEMPTS. "Where we
		 * are" is the position of the link that is showing; when it is not in the list
		 * (the user applied another link), sequential order starts at the top.
		 */
		function rotationCandidates(cfg, current) {
			const n = cfg.urls.length;
			const base = current === null ? -1 : cfg.urls.indexOf(current);
			const order = [];
			if (cfg.mode === "random") {
				for (let i = 0; i < n; i++) if (i !== base) order.push(i);
				for (let i = order.length - 1; i > 0; i--) {
					const j = Math.floor(Math.random() * (i + 1));
					const swap = order[i];
					order[i] = order[j];
					order[j] = swap;
				}
			} else {
				for (let k = 1; k <= n; k++) {
					const i = (((base + k) % n) + n) % n;
					if (i !== base) order.push(i);
				}
			}
			return order.slice(0, ROTATION_MAX_ATTEMPTS).map((i) => cfg.urls[i]);
		}

		/** The saved folder path, or null when none is set. */
		function readWallpaperFolder() {
			const raw = readStorage(WALLPAPER_FOLDER_KEY);
			return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
		}

		/** What the last listing of the folder said: image count, or the host's error code. */
		let folderInfo = { count: null, error: null };

		/** The folder image's own link: plugin route, encoded name, size-mtime version. Null when it would not pass the gate. */
		function folderImagePath(file) {
			if (file === null || typeof file !== "object" || typeof file.name !== "string") return null;
			const link = `auriga/appearance/api/folder/file?name=${encodeURIComponent(file.name)}&v=${Math.round(Number(file.size))}-${Math.round(Number(file.mtimeMs))}`;
			return isFolderImagePath(link) ? link : null;
		}

		/** The base name a folder image link names, or null for any other link. */
		function folderImageName(link) {
			if (!isFolderImagePath(link)) return null;
			return decodeURIComponent(/name=([^&]+)/.exec(link)[1]);
		}

		/**
		 * Push the user state to the host NOW. The host reads the folder from its state
		 * file, and writes are debounced: a listing asked for right after the folder was
		 * set would otherwise read the previous folder.
		 *
		 * 11.4.2 §5 follow-up: returning early while the boot probe was in flight DROPPED
		 * this push, so an immediate folder-list read the PREVIOUS folder (3 images
		 * expected, 2 observed). The push is now parked and paid once the probe settles —
		 * same shape as scheduleHostSync's pendingHostSync, except the caller AWAITS it:
		 * a listing must not be asked before the host file really names the new folder.
		 * The probe's 4s cap bounds the wait, so this can never hang the listing.
		 */
		async function flushStateToHost() {
			if (hostSyncTimer !== null) {
				clearTimeout(hostSyncTimer);
				hostSyncTimer = null;
			}
			if (!hostProbeSettled) {
				pendingHostSync = true;
				await hostProbeDone;
				// A settled exit saw pendingHostSync and armed its own 200ms debounce.
				// This push already carries every writtenKey, so cancel that duplicate.
				pendingHostSync = false;
				if (hostSyncTimer !== null) {
					clearTimeout(hostSyncTimer);
					hostSyncTimer = null;
				}
			}
			await pushStateToHost();
		}

		/**
		 * Ask the host for the images in the saved folder. Resolves `{files}` or
		 * `{error}` (a host code such as `folder-missing`, or `host-unreachable`);
		 * never rejects. The listing in `folderInfo` follows every answer.
		 */
		async function fetchFolderList() {
			let outcome;
			let controller = null;
			let timer = null;
			try {
				await flushStateToHost();
				// The deadline covers the LISTING request only. Arming it before the
				// push meant a slow (or probe-waiting) flush could burn the budget or
				// abort before the request was even in flight (11.4.2 §5 follow-up).
				controller = typeof AbortController === "function" ? new AbortController() : null;
				timer = controller === null ? null : setTimeout(() => controller.abort(), FOLDER_LIST_TIMEOUT_MS);
				const response = await appearanceHostRequest(HOST_API, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ method: "folder-list" }),
					...(controller === null ? {} : { signal: controller.signal })
				});
				const answer = await response.json();
				if (answer && answer.ok === true && answer.value && Array.isArray(answer.value.files)) {
					outcome = { files: answer.value.files };
				} else {
					outcome = { error: answer && answer.error && typeof answer.error.code === "string" ? answer.error.code : "host-unreachable" };
				}
			} catch {
				// No host half (or it did not answer in time): the rotation reports it as unreachable.
				outcome = { error: "host-unreachable" };
			} finally {
				if (timer !== null) clearTimeout(timer);
			}
			folderInfo = outcome.files ? { count: outcome.files.length, error: null } : { count: null, error: outcome.error };
			if (typeof refreshNotify === "function") refreshNotify();
			return outcome;
		}

		/** Drop whatever rotation is in flight: its late callbacks must not write. */
		function abandonWallpaperRotation() {
			rotationEpoch++;
			rotationInFlight = false;
		}

		/**
		 * Rotate to the next link when due (or at once with `force`); true when an
		 * attempt started. Preload before committing, like the scheduled refresh: a
		 * dead link keeps the current wallpaper, and after ROTATION_MAX_ATTEMPTS dead
		 * links the interval is spent anyway so a list of dead links is retried once
		 * per interval, not once per tick.
		 */
		function runScheduledWallpaperRotation(ctx, force) {
			const cfg = readWallpaperRotationConfig();
			if (!force && !cfg.on) return false;
			if (cfg.source === "links" && cfg.urls.length < ROTATION_MIN_URLS) return false;
			if (cfg.source === "folder" && readWallpaperFolder() === null) return false;
			// Like the URL refresh, rotation only acts while the wallpaper is a link:
			// picking an image or a gradient yourself must not be undone by the timer.
			if (readWallpaperKind() !== "url") return false;
			if (rotationInFlight) {
				// A probe that never answers (a hung server) must not block rotation for
				// the rest of the page's life: past the deadline it is abandoned and the
				// still-due rotation starts again.
				if (Date.now() - rotationStartedAt < ROTATION_PROBE_TIMEOUT_MS) return false;
				abandonWallpaperRotation();
			}
			// A hidden window does not rotate; the visibility catch-up does it on return.
			if (!force && document.visibilityState === "hidden") return false;
			const stamp = Math.round(Date.now());
			const elapsed = stamp - cfg.lastRotatedAt;
			// A clock that went backwards must not freeze the schedule until it catches up.
			if (!force && cfg.lastRotatedAt > 0 && elapsed >= 0 && elapsed < cfg.minutes * 60 * 1000) return false;
			const current = readWallpaperUrl();
			const epoch = rotationEpoch;
			rotationInFlight = true;
			rotationStartedAt = Date.now();
			const commit = (url) => {
				if (epoch !== rotationEpoch) return;
				rotationInFlight = false;
				// The user left the link kind while the probe loaded: nothing to rotate.
				if (readWallpaperKind() !== "url") return;
				// Stamp BEFORE painting (same order as setUrl): the paint reads
				// `lastFiredAt` for its cache-buster, and the probe checked this exact URL.
				const prev = readWallpaperRefreshConfig();
				writeWallpaperRefreshConfig({ on: prev.on, hours: prev.hours, lastFiredAt: stamp });
				writeWallpaperRotationConfig({ lastRotatedAt: stamp });
				// Framing is deliberately NOT reset here. `setUrl` / `setImage` are the user choosing
				// a new composition; rotation only swaps the LINK — timed, or the「next now」button
				// (a command to advance, not to recompose) — so it is not the user changing what is
				// framed. The timer is not the user either, and an automatic event must never
				// overwrite a manual setting (same family as "low-power does not pause rotation").
				// The scheduled URL refresh follows the same RULE — it never resets the framing
				// either — although it is a separate code path. Anyone reading "new picture, new
				// composition" here must not "fix" it: that is #95 again.
				writeStorage(WALLPAPER_URL_KEY, url);
				writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
				applyWallpaper2(ctx);
				if (typeof refreshNotify === "function") refreshNotify();
			};
			const giveUp = (why) => {
				if (epoch !== rotationEpoch) return;
				rotationInFlight = false;
				writeWallpaperRotationConfig({ lastRotatedAt: stamp });
				try { console.warn(`[dsh-dream-skin] wallpaper rotation could not load the next images${why ? ` (${why})` : ""} — keeping the current wallpaper`); } catch {}
			};
			const begin = (pool, shown) => {
				if (epoch !== rotationEpoch) return;
				const queue = rotationCandidates({ urls: pool, mode: cfg.mode }, shown);
				if (queue.length === 0) {
					giveUp("fewer than two images");
					return;
				}
				const step = () => {
					if (epoch !== rotationEpoch) return;
					const url = queue.shift();
					if (url === undefined) {
						giveUp();
						return;
					}
					if (typeof Image !== "function") {
						commit(url);
						return;
					}
					try {
						const probe = new Image();
						probe.onload = () => { try { commit(url); } catch {} };
						probe.onerror = () => { try { step(); } catch {} };
						probe.src = stampedWallpaperUrl(url, stamp);
					} catch {
						commit(url);
					}
				};
				step();
			};
			if (cfg.source === "folder") {
				// The listing is asynchronous, so it is covered by the same epoch as the
				// probe: a teardown, a re-arm or a switch-off while it is in flight drops it.
				fetchFolderList().then((answer) => {
					if (answer.error) {
						giveUp(answer.error);
						return;
					}
					const pool = answer.files.map(folderImagePath).filter((link) => link !== null);
					const shownName = current === null ? null : folderImageName(current);
					const shown = shownName === null ? null : (pool.find((link) => folderImageName(link) === shownName) ?? null);
					begin(pool, shown);
				});
			} else {
				begin(cfg.urls, current === null ? null : stripWallpaperBust(current));
			}
			return true;
		}

		/** One wake-up, at most one fetch: a rotation in progress owns the tick. */
		function runScheduledWallpaperTick(ctx) {
			if (runScheduledWallpaperRotation(ctx, false) || rotationInFlight) return true;
			return runScheduledWallpaperRefresh(ctx);
		}

		/**
		 * (Re)arm the wake-up tick + visibility catch-up. Safe to call repeatedly.
		 *
		 * It returns the resources THIS call created, and `stopArmedRefreshScheduler` releases
		 * exactly those. The module-scope `refreshTimer` / `refreshVisibilityHandler` stay (the
		 * wallpaper-cleared path at `stopWallpaperRefreshScheduler()` still needs a handle to the
		 * current one), but they are not what a teardown may act on: a newer `apply()` overwrites
		 * them, so a stale generation clearing "the timer" would clear the live one (blue team
		 * B-A-01) — and an ownership guard alone does not fix that, it just leaves the stale timer
		 * running for the life of the page. Per-generation handles are the only shape that gets
		 * both halves right.
		 */
		function startWallpaperRefreshScheduler(ctx) {
			stopWallpaperRefreshScheduler();
			runScheduledWallpaperTick(ctx);
			const armed = { timer: null, handler: null };
			if (typeof window.setInterval === "function") {
				armed.timer = window.setInterval(() => {
					try { runScheduledWallpaperTick(ctx); } catch {}
				}, REFRESH_TICK_MS);
				refreshTimer = armed.timer;
			}
			if (typeof document.addEventListener === "function") {
				armed.handler = () => {
					try {
						if (document.visibilityState !== "hidden") runScheduledWallpaperTick(ctx);
					} catch {}
				};
				document.addEventListener("visibilitychange", armed.handler);
				refreshVisibilityHandler = armed.handler;
			}
			return armed;
		}

		/** Release ONE generation's tick and listener — never the one a newer apply armed. */
		function stopArmedRefreshScheduler(armed) {
			abandonWallpaperRotation();
			if (armed.timer !== null) {
				try { window.clearInterval(armed.timer); } catch {}
				if (refreshTimer === armed.timer) refreshTimer = null;
			}
			if (armed.handler !== null && typeof document.removeEventListener === "function") {
				try { document.removeEventListener("visibilitychange", armed.handler); } catch {}
				if (refreshVisibilityHandler === armed.handler) refreshVisibilityHandler = null;
			}
		}

		/** Stop the tick and detach the visibility listener (unmount / re-apply). */
		function stopWallpaperRefreshScheduler() {
			abandonWallpaperRotation();
			if (refreshTimer !== null) {
				try { window.clearInterval(refreshTimer); } catch {}
				refreshTimer = null;
			}
			if (refreshVisibilityHandler !== null && typeof document.removeEventListener === "function") {
				try { document.removeEventListener("visibilitychange", refreshVisibilityHandler); } catch {}
			}
			refreshVisibilityHandler = null;
		}

		/**
		 * Resolve the background-image CSS for the current wallpaper config, or
		 * null when no wallpaper is set.
		 */
		function wallpaperBackgroundCss() {
			const kind = readWallpaperKind();
			if (kind === "gradient") {
				const grad = readWallpaperGradient();
				// Mirror the URL kind's render-time guard: a stored gradient that
				// fails validation (older versions or a tampered state file accepted
				// anything) is ignored at render time — never applied. A-2.2: the
				// ignore is VISIBLE (one console.warn per value), not silent.
				if (grad === null || !isSafeWallpaperGradient(grad)) {
					if (grad !== null) warnRenderGateSkip("gradient wallpaper", grad, "not a plain linear/radial/conic gradient stack");
					return null;
				}
				return grad;
			}
			if (kind === "url") {
				const url = readWallpaperUrl();
				// A stored value that fails validation (older versions accepted
				// anything) is ignored at render time — never applied.
				if (url === null || !isRenderableWallpaperUrl(url)) {
					if (url !== null) warnRenderGateSkip("url wallpaper", url, "scheme not in http(s)/data:image");
					return null;
				}
				// Scheduled-refresh cache-busting is a RENDER-layer concern: the
				// stored URL stays clean and the stamp comes from lastFiredAt.
				// Issue #61: the stamp is applied whenever one exists, not only while
				// the schedule is ON — `lastFiredAt` means "when this URL was last
				// (re)fetched", and a manual "apply link" bumps it too, which is what
				// makes re-applying the same URL actually hit the network again.
				const refresh = readWallpaperRefreshConfig();
				const rendered = refresh.lastFiredAt > 0 ? stampedWallpaperUrl(url, refresh.lastFiredAt) : stripWallpaperBust(url);
				return `url("${cssUrlValue(rendered)}")`;
			}
			// legacy / image
			const data = readWallpaper();
			return data ? `url("${cssUrlValue(data)}")` : null;
		}

		/** Guards against re-entrant wallpaper re-shading (overrideTokens emits theme/change). */
		let _applyingWallpaper = false;

		/**
		 * Orientation of the wallpaper on screen, keyed by its exact background CSS
		 * (the same bytes the layer renders, so a stamp change re-probes). Only the
		 * latest image is kept: a data: wallpaper can be ~2MB, and rotation moves on.
		 * `portrait` is null while the probe is in flight or when it failed.
		 */
		let wallpaperShape = { bg: null, portrait: null };

		/**
		 * Whether the current raster wallpaper is taller than wide. The first call for
		 * an image answers null and starts a probe; the probe's load re-renders the
		 * layer, but only if the same image is still on screen in a live layer — a
		 * rotation step or a teardown in between drops the late answer.
		 */
		function wallpaperIsPortrait(ctx, bg) {
			if (wallpaperShape.bg === bg) return wallpaperShape.portrait;
			wallpaperShape = { bg, portrait: null };
			if (typeof Image !== "function") return null;
			// bg is always url("…") here: a gradient is forced to cover before this is asked.
			// Undo cssUrlValue: the probe must load the URL the layer renders.
			const src = bg.slice(5, -2).replace(/\\(["\\])/g, "$1");
			try {
				const probe = new Image();
				probe.onload = () => {
					if (wallpaperShape.bg !== bg) return;
					wallpaperShape = { bg, portrait: probe.naturalHeight > probe.naturalWidth && probe.naturalWidth > 0 };
					if (!wallpaperShape.portrait || wallpaperEl === null || !document.body.contains(wallpaperEl)) return;
					try { applyWallpaper2(ctx); } catch {}
				};
				probe.src = src;
			} catch {}
			// A probe that settles synchronously (the test harness's Image stub does) has
			// already answered, and its re-render was swallowed by the re-entry guard.
			return wallpaperShape.bg === bg ? wallpaperShape.portrait : null;
		}

		/** Re-render the wallpaper backdrop from the current config. */
		function applyWallpaper2(ctx, snapshot = null) {
			// Re-entrancy guard: overrideTokens() below emits `theme/change`, which our
			// syncSkin listener would answer by calling applyWallpaper2 again — that
			// recursion would overflow the stack. Applying while already applying is a
			// no-op; the first (outermost) call performs the shading.
			if (_applyingWallpaper) return;
			_applyingWallpaper = true;
			try {
				const bg = wallpaperBackgroundCss();
				const urlIsSet = bg !== null;
				if (!urlIsSet) {
					teardownWallpaper(ctx);
					return;
				}
				if (wallpaperEl === null || !document.body.contains(wallpaperEl)) {
					wallpaperEl = document.createElement("div");
					wallpaperEl.style.cssText = "position:fixed;inset:0;z-index:-1;pointer-events:none;background-size:cover;background-position:center;background-repeat:no-repeat;";
					document.body.prepend(wallpaperEl);
				}
				// Low-power mode (issue #110) forces the wallpaper layer flat: a
				// full-viewport `filter: blur()` is a second large offscreen pass
				// on top of every backdrop-filter pane.
				const blur = readPerformanceMode() ? 0 : readWallpaperBlur();
				// A gradient has no intrinsic aspect ratio, so the fill mode is a
				// raster-only concern (issue #61). Framing is raster-only for the same
				// reason: a gradient fills its box by definition, so its only meaningful
				// framing is the default.
				const kindIsGradient = readWallpaperKind() === "gradient";
				const fit = kindIsGradient ? "cover" : readWallpaperFit();
				// A portrait image under contain/blur would leave wide side bands, so it
				// repeats side by side at full height instead (centred copy in the middle).
				// The tiles fill the viewport, which makes the bleed layer pointless.
				const tile = fit !== "cover" && wallpaperIsPortrait(ctx, bg) === true;
				const frameX = kindIsGradient ? DEFAULT_WALLPAPER_POS : readWallpaperPosX();
				const frameY = kindIsGradient ? DEFAULT_WALLPAPER_POS : readWallpaperPosY();
				const zoom = kindIsGradient ? DEFAULT_WALLPAPER_ZOOM : readWallpaperZoom();
				wallpaperEl.style.backgroundImage = bg;
				wallpaperEl.style.backgroundSize = tile ? "auto 100%" : fit === "cover" ? "cover" : "contain";
				wallpaperEl.style.backgroundRepeat = tile ? "repeat-x" : "no-repeat";
				wallpaperEl.style.backgroundPosition = `${axisPosition(frameX, "vw")} ${axisPosition(frameY, "vh")}`;
				// `filter: blur()` is applied BEFORE `transform`, so BOTH the feather radius and
				// the vw/vh offsets are magnified by the zoom: at 200% a 20px blur reads as 40px,
				// and a 100vw offset travels two viewports. Accepted on purpose — framing re-composes
				// the same picture, and the blur slider stays the knob the user owns for it (ONE
				// global value, not per-zoom state). Compensating with `blur * 100 / zoom` would pin
				// the on-screen radius, but the offsets would stay amplified, and the slider
				// would then mean a different CSS value at every zoom level.
				wallpaperEl.style.transform = zoom === DEFAULT_WALLPAPER_ZOOM ? "" : `scale(${zoom / 100})`;
				wallpaperEl.style.filter = blur > 0 ? `blur(${blur}px)` : "none";
				if (fit === "blur" && !tile && !readPerformanceMode()) {
					// Bleed layer: the same image scaled to cover and heavily blurred
					// sits BEHIND the contained image, so the leftover bands read as a
					// halo instead of hard-edged empty strips. Both layers are fixed at
					// z-index -1, so tree order alone decides who paints on top — the
					// bleed must be inserted before `wallpaperEl`, not appended. The
					// overscale keeps the blur from eating a transparent ring into the
					// viewport edges.
					if (wallpaperBleedEl === null || !document.body.contains(wallpaperBleedEl)) {
						wallpaperBleedEl = document.createElement("div");
						wallpaperBleedEl.style.cssText = "position:fixed;inset:0;z-index:-1;pointer-events:none;background-size:cover;background-position:center;background-repeat:no-repeat;transform:scale(1.2);";
						document.body.insertBefore(wallpaperBleedEl, wallpaperEl);
					}
					wallpaperBleedEl.style.backgroundImage = bg;
					wallpaperBleedEl.style.filter = `blur(${blur + WALLPAPER_FIT_BLEED_BLUR}px)`;
					// The halo frames the SAME crop as the image, but its overscale is clamped at
					// the creation value: `1.2 * zoom` alone drops under a viewport-sized box below
					// 83% zoom (1.2 * 0.9 = 1.08 still covers, 1.2 * 0.5 = 0.6 does not), which puts
					// back the hard-edged band #61 exists to remove.
					wallpaperBleedEl.style.backgroundPosition = `${axisPosition(frameX, "vw")} ${axisPosition(frameY, "vh")}`;
					wallpaperBleedEl.style.transform = `scale(${1.2 * Math.max(1, zoom / 100)})`;
				} else if (wallpaperBleedEl !== null) {
					wallpaperBleedEl.remove();
					wallpaperBleedEl = null;
				}
				// Auto-dim lowers the wash opacity when enabled.
				const baseFill = readWallpaperOpacity();
				const wash = readWallpaperAutodim() ? Math.min(baseFill, 0.45) : baseFill;
				shadeTokens2(ctx, wash, snapshot);
			} finally {
				_applyingWallpaper = false;
			}
		}

		/**
		 * Style-only framing update. Framing never changes a token, so this must NOT go
		 * through applyWallpaper2: that path republishes the whole override layer and
		 * emits theme/change on every publish, i.e. once per pixel of a slider drag.
		 */
		function applyWallpaperFrame(ctx) {
			if (wallpaperEl === null || !document.body.contains(wallpaperEl)) {
				// No layer yet (first paint / cleared wallpaper): fall back to the full
				// render so the element and the token layer are created together.
				applyWallpaper2(ctx);
				return;
			}
			const kindIsGradient = readWallpaperKind() === "gradient";
			const frameX = kindIsGradient ? DEFAULT_WALLPAPER_POS : readWallpaperPosX();
			const frameY = kindIsGradient ? DEFAULT_WALLPAPER_POS : readWallpaperPosY();
			const zoom = kindIsGradient ? DEFAULT_WALLPAPER_ZOOM : readWallpaperZoom();
			wallpaperEl.style.backgroundPosition = `${axisPosition(frameX, "vw")} ${axisPosition(frameY, "vh")}`;
			wallpaperEl.style.transform = zoom === DEFAULT_WALLPAPER_ZOOM ? "" : `scale(${zoom / 100})`;
			if (wallpaperBleedEl !== null) {
				// Same crop and the same clamped overscale as the full render — see `applyWallpaper2`.
				wallpaperBleedEl.style.backgroundPosition = `${axisPosition(frameX, "vw")} ${axisPosition(frameY, "vh")}`;
				wallpaperBleedEl.style.transform = `scale(${1.2 * Math.max(1, zoom / 100)})`;
			}
		}

		/**
		 * Publish / retract the root attribute that tells the injected CSS a
		 * wallpaper wash is on screen (WASH_ACTIVE_ATTR). Owned by the only function
		 * that publishes — and the only one that clears — the wash token layer, so the
		 * marker can never describe a layer that is not there.
		 */
		function setWashActive(active) {
			let published = true;
			try {
				const root = document.documentElement;
				// No DOM, or a DOM without attribute support (headless eval / unit sandbox):
				// the token layer is still published, so the mirror follows it — nothing can
				// paint either way.
				if (root && typeof root.setAttribute === "function") {
					if (active) root.setAttribute(WASH_ACTIVE_ATTR, "1");
					else root.removeAttribute(WASH_ACTIVE_ATTR);
				}
			} catch {
				// Blue-team B5: the DOM REFUSED the write. The CSS wash rules cannot apply in
				// that state, so the mirror must not advance — otherwise the readability floor
				// clamps for a wallpaper nobody can see through. (Adjudication T4, stated
				// exactly: the wash TOKENS and the wallpaper element are already published by
				// this point, so the page is left with a wash whose floor is absent. That is the
				// honest outcome — the two disagree in the SAFE direction, toward less
				// clamping — and it is only reachable through a DOM that throws on
				// `setAttribute`, which no browser does; the unit harness is the realistic case.)
				published = false;
			}
			if (!published || washActive === active) return;
			washActive = active;
			onWashFlip?.();
		}

		/**
		 * Park an OPAQUE base colour under the wallpaper image(s). The image is what
		 * the user sees; the colour is only the backdrop while it decodes and the
		 * fallback when it is missing, broken or partly transparent. It is what makes
		 * the Windows frame rule safe: with the frame's own fill gone, something
		 * opaque has to sit behind the translucent surfaces.
		 *
		 * The colour goes on the BOTTOM layer of the stack — the `blur` fill mode's
		 * bleed layer, when one exists — so it can never hide that bleed, which is
		 * the entire point of the mode (issue #61).
		 */
		function applyWallpaperBackdrop(color) {
			try {
				const bottom = wallpaperBleedEl !== null ? wallpaperBleedEl : wallpaperEl;
				if (wallpaperEl !== null) wallpaperEl.style.backgroundColor = wallpaperEl === bottom ? color : "";
				if (wallpaperBleedEl !== null) wallpaperBleedEl.style.backgroundColor = wallpaperBleedEl === bottom ? color : "";
			} catch {
				// document null in a headless eval — the images still paint
			}
		}

		/** Apply the wallpaper's token override layer with a configurable canvas wash. */
		function shadeTokens2(ctx, canvasAlpha, snapshot = null) {
			const current = snapshot || ctx.theme.getTheme();
			// ThemeRuntime composes token override layers into snapshot.active. Reading
			// the active value here would feed our previous wallpaper wash back into the
			// next wash and hide the newly selected skin's raw base/sidebar colors.
			const active = rawActiveTheme(current);
			// When "link sidebar to main canvas" is on (default), the sidebar wash
			// uses the SAME color AND alpha as the main canvas so the two halves
			// don't look split — and, critically, the same value on both sliders
			// now produces the SAME visual result (user review round 2: the old
			// path used the sidebar's own fill token, a different base color, so
			// identical alphas still looked different). When off, the sidebar
			// keeps its own token color under the separately configured alpha.
			const linked = readSidebarLink();
			const sidebarAlpha = linked ? canvasAlpha : readSidebarOpacity();
			const sidebarColor = (scheme) => linked
				? resolveBase(scheme, active)
				: resolveSidebar(scheme, active);
			const overrides = {
				"--dsw-alias-bg-base": {
					light: toRgba(resolveBase("light", active), canvasAlpha),
					dark: toRgba(resolveBase("dark", active), canvasAlpha)
				},
				// Issue #130: the plugin-manager page paints its surfaces from
				// `--dsw-alias-bg-layer-1/2/3`, which every shipped skin authors OPAQUE,
				// so no wallpaper showed through that page. Publish the SAME canvas
				// weight as a percentage on this same channel — one source, so the canvas
				// and the page cannot disagree about what the wallpaper slider says, and
				// teardown retracts it with the rest of the layer instead of leaving a
				// stale value behind.
				[PAGE_FILL_VAR]: {
					light: `${Math.round(canvasAlpha * 100)}%`,
					dark: `${Math.round(canvasAlpha * 100)}%`
				},
				// OPAQUE base color for the composer glass fill (blue-team B1): the
				// ::before fill color-mixes this token at the user's fill weight.
				// Mixing the washed --dsw-alias-bg-base instead would compound the
				// alphas (fill = canvasAlpha × fill%), so dragging the wallpaper
				// slider secretly thinned the input box and light skins + dark
				// wallpapers became unreadable. This token carries NO alpha — the
				// fill weight is decided by the composer slider alone.
				"--dsh-dream-skin-composer-base": {
					light: resolveBase("light", active),
					dark: resolveBase("dark", active)
				},
				// Same OPAQUE value under the modal cards' own name (their readability fill):
				// question / approval card fills mix this instead of the washed
				// `--dsw-alias-bg-base`, so 弹窗不透明度 means what it says whatever the
				// wallpaper slider is doing.
				"--dsh-dream-skin-modal-base": {
					light: resolveBase("light", active),
					dark: resolveBase("dark", active)
				},
				"--dsw-specific-sidebar-fill": {
					light: toRgba(sidebarColor("light"), sidebarAlpha),
					dark: toRgba(sidebarColor("dark"), sidebarAlpha)
				}
			};
			wallpaperTokenOverrides = overrides;
			applyCombinedTokenOverrides(ctx);
			// The wash is live: publish the root marker the Windows frame rule reads
			// (sidebar-transparency leak) and park an OPAQUE base colour under the image, so
			// dropping that frame fill can never expose the document's boot canvas
			// (white on a light profile) through a missing or still-decoding image.
			applyWallpaperBackdrop(resolveBase(active.colorScheme === "light" ? "light" : "dark", active));
			const wasWashed = washActive;
			setWashActive(true);
			// Issue #100: this is one of the two places the wash gate flips, and both
			// floored channels are BAKED token values — nothing recomputes them on its
			// own. Only on the flip, because the wallpaper opacity slider runs this path
			// on every pixel of a drag.
			if (!wasWashed) republishFlooredChannels(ctx);
		}

		/**
		 * Recompute the two channels the wash gate controls (the layer-2 token and the
		 * card fill) after the gate changed under them. Safe from inside
		 * applyWallpaper2/shadeTokens2: the re-entrancy guard absorbs the `theme/change`
		 * this emit causes, exactly as the wallpaper publish above already does.
		 */
		function republishFlooredChannels(ctx) {
			applyModalOpacity();
			if (ctx !== null) applyModalOverlay(ctx);
		}

		// Wallpaper store bookkeeping lives at module scope so the module-level
		// helpers below (removeWallpaper / setWallpaperKind) can refresh the row
		// store. They are bound by apply() via wallpaperBound; before then the
		// optional chain makes syncWallpaper a safe no-op.
		let wallpaperRevision = 0;
		let wallpaperBound = null;
		/** Push the persisted wallpaper state into the Wallpaper row store (if bound). */
		function syncWallpaper() {
			wallpaperRevision += 1;
			// Store the raw data URL (not the CSS url(...) wrapper) so the
			// Wallpaper row can render an <img> preview and test `url !== null`.
			wallpaperBound?.sync(
				readWallpaper(),
				readWallpaperOpacity(),
				readWallpaperBlur(),
				readSidebarOpacity(),
				readWallpaperHistory(),
				wallpaperRevision
			);
		}

		/**
		 * Re-apply every persisted preference to the live UI: imported packs,
		 * the saved skin, the accent override and the wallpaper (including the
		 * sidebar wash opacity). Called once at boot from the localStorage seed
		 * (so the first paint is correct) and again when the host state arrives
		 * over /auriga/appearance/api (so the durable, origin-independent values win).
		 * Safe to call repeatedly: packs are disposed before re-registering,
		 * theme set is idempotent, and applyWallpaper2 has its own re-entrancy
		 * guard.
		 */
		/**
		 * Factory defaults (round-6): the author's shipped look - users get
		 * this exact setup on first launch (nebula skin, the bundled abstract
		 * diffused-glow wallpaper, tuned glass numbers, bing-daily timed URL).
		 * Applied ONLY when a key has no stored value yet: a user who changed
		 * anything keeps their own choice. Dynamic/trail keys (history,
		 * favorites, packs, builtin-last) are deliberately NOT defaulted.
		 *
		 * The slider / material numbers are read from the factory skin's own
		 * `defaults` block rather than restated here. They used to be a second
		 * copy of the same intent, which is how the seeded wash (0.19) and the
		 * skin's authored wash (0.26) ended up disagreeing — pick the skin from
		 * the picker and the look changed, boot fresh and it did not.
		 */
		const FACTORY_SKIN_ID = "ember";
		const FACTORY_SKIN = SKINS.find((s) => s.id === FACTORY_SKIN_ID) || SKINS[0];
		const FACTORY_SKIN_DEFAULTS = FACTORY_SKIN && FACTORY_SKIN.defaults ? FACTORY_SKIN.defaults : {};
		const FACTORY_DEFAULTS = {
			[STORAGE_KEY]: FACTORY_SKIN_ID,
			[WALLPAPER_KIND_KEY]: "image",
			[WALLPAPER_KEY]: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxOTIwIiBoZWlnaHQ9IjEwODAiIHZpZXdCb3g9IjAgMCAxOTIwIDEwODAiIHByZXNlcnZlQXNwZWN0UmF0aW89InhNaWRZTWlkIHNsaWNlIj4KPGRlZnM+CjxsaW5lYXJHcmFkaWVudCBpZD0iYiIgeDE9IjAiIHkxPSIwIiB4Mj0iMSIgeTI9IjEiPgo8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiMwYTBjMTciLz48c3RvcCBvZmZzZXQ9Ii41NSIgc3RvcC1jb2xvcj0iIzA3MDgxMCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzA5MGIxMyIvPgo8L2xpbmVhckdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9InYxIiBjeD0iLjc3IiBjeT0iLjE5IiByPSIuNDAiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI2E0OTZlYSIgc3RvcC1vcGFjaXR5PSIwLjcyIi8+PHN0b3Agb2Zmc2V0PSIuMyIgc3RvcC1jb2xvcj0iI2E0OTZlYSIgc3RvcC1vcGFjaXR5PSIwLjQ4Ii8+PHN0b3Agb2Zmc2V0PSIuNTgiIHN0b3AtY29sb3I9IiNhNDk2ZWEiIHN0b3Atb3BhY2l0eT0iMC4yMSIvPjxzdG9wIG9mZnNldD0iLjgyIiBzdG9wLWNvbG9yPSIjYTQ5NmVhIiBzdG9wLW9wYWNpdHk9IjAuMDUiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNhNDk2ZWEiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0idjAiIGN4PSIuNzciIGN5PSIuMTkiIHI9IjAuMTUyMDAwMDAwMDAwMDAwMDIiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI2NmYzZmZiIgc3RvcC1vcGFjaXR5PSIwLjM0Ii8+PHN0b3Agb2Zmc2V0PSIuMyIgc3RvcC1jb2xvcj0iI2NmYzZmZiIgc3RvcC1vcGFjaXR5PSIwLjE4NzAwMDAwMDAwMDAwMDAzIi8+PHN0b3Agb2Zmc2V0PSIuNTgiIHN0b3AtY29sb3I9IiNjZmM2ZmYiIHN0b3Atb3BhY2l0eT0iMC4wNjEyMDAwMDAwMDAwMDAwMDQiLz48c3RvcCBvZmZzZXQ9Ii44MiIgc3RvcC1jb2xvcj0iI2NmYzZmZiIgc3RvcC1vcGFjaXR5PSIwIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjY2ZjNmZmIiBzdG9wLW9wYWNpdHk9IjAiLz48L3JhZGlhbEdyYWRpZW50Pgo8cmFkaWFsR3JhZGllbnQgaWQ9InQxIiBjeD0iLjE2IiBjeT0iLjg4IiByPSIuNDIiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzQ4YWVjYiIgc3RvcC1vcGFjaXR5PSIwLjU0Ii8+PHN0b3Agb2Zmc2V0PSIuMyIgc3RvcC1jb2xvcj0iIzQ4YWVjYiIgc3RvcC1vcGFjaXR5PSIwLjM1Ii8+PHN0b3Agb2Zmc2V0PSIuNTgiIHN0b3AtY29sb3I9IiM0OGFlY2IiIHN0b3Atb3BhY2l0eT0iMC4xNSIvPjxzdG9wIG9mZnNldD0iLjgyIiBzdG9wLWNvbG9yPSIjNDhhZWNiIiBzdG9wLW9wYWNpdHk9IjAuMDQiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiM0OGFlY2IiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0iYW0iIGN4PSIuNDgiIGN5PSIxLjA0IiByPSIuMzQiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI2Q5OWY2MyIgc3RvcC1vcGFjaXR5PSIwLjQ0Ii8+PHN0b3Agb2Zmc2V0PSIuMyIgc3RvcC1jb2xvcj0iI2Q5OWY2MyIgc3RvcC1vcGFjaXR5PSIwLjI4Ii8+PHN0b3Agb2Zmc2V0PSIuNTgiIHN0b3AtY29sb3I9IiNkOTlmNjMiIHN0b3Atb3BhY2l0eT0iMC4xMSIvPjxzdG9wIG9mZnNldD0iLjgyIiBzdG9wLWNvbG9yPSIjZDk5ZjYzIiBzdG9wLW9wYWNpdHk9IjAuMDMiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNkOTlmNjMiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+CjxyYWRpYWxHcmFkaWVudCBpZD0ibWlkIiBjeD0iLjM4IiBjeT0iLjUyIiByPSIuNTUiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iIzRiM2Y4ZiIgc3RvcC1vcGFjaXR5PSIwLjIiLz48c3RvcCBvZmZzZXQ9Ii4zIiBzdG9wLWNvbG9yPSIjNGIzZjhmIiBzdG9wLW9wYWNpdHk9IjAuMTEwMDAwMDAwMDAwMDAwMDEiLz48c3RvcCBvZmZzZXQ9Ii41OCIgc3RvcC1jb2xvcj0iIzRiM2Y4ZiIgc3RvcC1vcGFjaXR5PSIwLjA0MDAwMDAwMDAwMDAwMDAxIi8+PHN0b3Agb2Zmc2V0PSIuODIiIHN0b3AtY29sb3I9IiM0YjNmOGYiIHN0b3Atb3BhY2l0eT0iMCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzRiM2Y4ZiIgc3RvcC1vcGFjaXR5PSIwIi8+PC9yYWRpYWxHcmFkaWVudD4KPHJhZGlhbEdyYWRpZW50IGlkPSJ2aWciIGN4PSIuNSIgY3k9Ii40NiIgcj0iLjgyIj4KPHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjMDAwIiBzdG9wLW9wYWNpdHk9IjAiLz48c3RvcCBvZmZzZXQ9Ii42IiBzdG9wLWNvbG9yPSIjMDAwIiBzdG9wLW9wYWNpdHk9IjAiLz48c3RvcCBvZmZzZXQ9Ii44OCIgc3RvcC1jb2xvcj0iIzAzMDQwYSIgc3RvcC1vcGFjaXR5PSIwLjIyIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDMwNDBhIiBzdG9wLW9wYWNpdHk9IjAuNDgiLz4KPC9yYWRpYWxHcmFkaWVudD4KPGZpbHRlciBpZD0ibiIgeD0iMCIgeT0iMCIgd2lkdGg9IjEwMCUiIGhlaWdodD0iMTAwJSIgZmlsdGVyVW5pdHM9Im9iamVjdEJvdW5kaW5nQm94IiBwcmltaXRpdmVVbml0cz0idXNlclNwYWNlT25Vc2UiIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiI+CjxmZVR1cmJ1bGVuY2UgdHlwZT0iZnJhY3RhbE5vaXNlIiBiYXNlRnJlcXVlbmN5PSIuODIiIG51bU9jdGF2ZXM9IjEiIHNlZWQ9IjciIHN0aXRjaFRpbGVzPSJzdGl0Y2giIHJlc3VsdD0idCIvPgo8ZmVDb2xvck1hdHJpeCBpbj0idCIgdHlwZT0ibWF0cml4IiB2YWx1ZXM9IjAgMCAwIDAgLjUgMCAwIDAgMCAuNSAwIDAgMCAwIC41IC4zMCAuMzAgLjMwIDAgMCIvPgo8L2ZpbHRlcj4KPHBhdHRlcm4gaWQ9ImdyYWluIiB3aWR0aD0iMTI4IiBoZWlnaHQ9IjEyOCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHJlY3Qgd2lkdGg9IjEyOCIgaGVpZ2h0PSIxMjgiIGZpbHRlcj0idXJsKCNuKSIvPjwvcGF0dGVybj4KPC9kZWZzPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI2IpIi8+CjxyZWN0IHdpZHRoPSIxOTIwIiBoZWlnaHQ9IjEwODAiIGZpbGw9InVybCgjbWlkKSIvPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI3YxKSIvPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI3YwKSIvPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI3QxKSIvPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI2FtKSIvPgo8cmVjdCB3aWR0aD0iMTkyMCIgaGVpZ2h0PSIxMDgwIiBmaWxsPSJ1cmwoI3ZpZykiLz4KPHJlY3Qgd2lkdGg9IjE5MjAiIGhlaWdodD0iMTA4MCIgZmlsbD0idXJsKCNncmFpbikiIG9wYWNpdHk9IjAuMiIvPgoKPC9zdmc+",
			[WALLPAPER_URL_KEY]: "https://uapis.cn/api/v1/image/bing-daily",
			[WALLPAPER_GRADIENT_KEY]: FACTORY_SKIN ? FACTORY_SKIN.glow : "",
			[WALLPAPER_OPACITY_KEY]: String(FACTORY_SKIN_DEFAULTS.wallpaperOpacity ?? 0.19),
			[WALLPAPER_BLUR_KEY]: String(FACTORY_SKIN_DEFAULTS.wallpaperBlur ?? 3),
			// Read from SIDEBAR_DEFAULTS, never restated: the reader fallbacks
			// and this seed share one table (issue #55 review). The skin's own
			// sidebar value is applied later by applySkinDefaults() on the
			// first skin switch; the rail's boot value stays the shared table
			// so a reader that never saw a skin switch still agrees.
			[SIDEBAR_OPACITY_KEY]: String(SIDEBAR_DEFAULTS.opacity),
			[SIDEBAR_LINK_KEY]: SIDEBAR_DEFAULTS.link ? "1" : "0",
			[WALLPAPER_AUTODIM_KEY]: FACTORY_SKIN_DEFAULTS.autodim === false ? "0" : "1",
			[WALLPAPER_FOLLOWS_SKIN_KEY]: "0",
			// Not deferred: on its own a fill mode paints nothing (it only matters
			// once a wallpaper exists), so it cannot cause the #51 flash.
			[WALLPAPER_FIT_KEY]: DEFAULT_WALLPAPER_FIT,
			[COMPOSER_OPACITY_KEY]: String(FACTORY_SKIN_DEFAULTS.composerOpacity ?? 0.4),
			[MODAL_OPACITY_KEY]: String(FACTORY_SKIN_DEFAULTS.modalOpacity ?? 0.94),
			[MATERIAL_PRESET_KEY]: String(FACTORY_SKIN_DEFAULTS.material ?? DEFAULT_MATERIAL_PRESET),
			// Factory refresh OFF (blue-team B7): polling a third-party API on the
			// user's behalf (even hourly) must be an explicit opt-in, never a
			// default. The URL field stays pre-filled; the user enables the
			// schedule themselves. DEFAULT_REFRESH_HOURS (24h) applies once on.
			[WALLPAPER_REFRESH_KEY]: "{\"on\":0,\"hours\":24}"
		};
		/**
		 * Issue #51 (dynamic-port desktop shell): the visible wallpaper keys
		 * are NOT seeded during the boot pass. On an Electron shell whose core
		 * listens on a fresh port every launch the origin changes each start,
		 * so localStorage is ALWAYS empty at boot — "empty storage" here means
		 * "dynamic-port restart", not "first install". Seeding the factory
		 * wallpaper immediately painted the shipped look for one frame before
		 * the host state arrived and overwrote it (the reported flash).
		 * applyFactoryDefaults() parks a callback here instead; loadFromHost
		 * invokes it once the host probe settles, with whether the host state
		 * mentions any wallpaper key AT ALL: present (even "" = user-cleared)
		 * means the host is authoritative and the factory look must not
		 * resurrect; absent (or host unreachable) means no wallpaper decision
		 * exists yet, so the shipped look is seeded then — a few hundred ms
		 * later on a true first install, without ever flashing over a user.
		 */
		let seedDeferredFactoryWallpaper = null;
		const DEFERRED_WALLPAPER_KEYS = [
			WALLPAPER_KIND_KEY, WALLPAPER_KEY, WALLPAPER_URL_KEY, WALLPAPER_GRADIENT_KEY
		];
		/**
		 * Write every factory default that has no stored value yet. Runs at
		 * boot before the persisted-state restore, so first launch paints the
		 * full shipped look; existing users (any stored value present) are
		 * never touched. ONE-SHOT via the factory-applied marker: without it a
		 * user who CLEARS their wallpaper would get the bundled one resurrected
		 * on the next boot (blue-team round-6 fix).
		 */
		function applyFactoryDefaults() {
			// Load the persistent provenance snapshot BEFORE anything reads it
			// (blue-team T1): isFactorySeededValue()/hasUserState() must see the
			// cross-session factory provenance, not just this session's seals.
			loadFactorySnapshot();
			// Blue-team F1: the marker key is new in this build, so EVERY upgrader
			// lacks it — the marker alone cannot distinguish "fresh install" from
			// "existing user who never touched X". Upgraders must keep exactly
			// what they have (an untouched URL-wallpaper user would otherwise get
			// the factory 1h refresh schedule silently switched on). True first
			// install = NO plugin storage at all — probed below; the marker then
			// guards the rare "user cleared a value but kept others" case after.
			// Sentinel-key probing works across the 3-layer storage AND test
			// mocks that don't implement localStorage.length/key().
			// Blue-team B2: the list must cover EVERY user-visible preference key,
			// not just the factory ones — a user who only ever touched the sidebar
			// opacity or the auto-dim switch is still an existing user and must
			// not be force-seeded with the full factory look.
			let hasAnyStoredValue = false;
			const SENTINEL_KEYS = [
				STORAGE_KEY, WALLPAPER_KEY, WALLPAPER_KIND_KEY, WALLPAPER_URL_KEY,
				WALLPAPER_OPACITY_KEY, WALLPAPER_BLUR_KEY, WALLPAPER_HISTORY_KEY,
				WALLPAPER_GRADIENT_KEY, WALLPAPER_AUTODIM_KEY, WALLPAPER_FOLLOWS_SKIN_KEY,
				WALLPAPER_REFRESH_KEY, SIDEBAR_OPACITY_KEY, SIDEBAR_LINK_KEY,
				WALLPAPER_FIT_KEY, WALLPAPER_ROTATION_KEY, WALLPAPER_FOLDER_KEY,
				WALLPAPER_POS_X_KEY, WALLPAPER_POS_Y_KEY, WALLPAPER_ZOOM_KEY,
				ACCENT_KEY, PACKS_KEY, FAVORITES_KEY, BUILTIN_LAST_KEY,
				COMPOSER_OPACITY_KEY, MODAL_OPACITY_KEY, MATERIAL_PRESET_KEY
			];
			for (const sk of SENTINEL_KEYS) {
				if (readStorage(sk) != null) {
					hasAnyStoredValue = true;
					break;
				}
			}
			if (readStorage(FACTORY_APPLIED_KEY) != null || hasAnyStoredValue) {
				// factory:true keeps this bookkeeping write off the host push
				// schedule too (post-release review 🟡-2) — the marker is an
				// internal key and is filtered from patches anyway.
				if (readStorage(FACTORY_APPLIED_KEY) == null) writeStorage(FACTORY_APPLIED_KEY, "1", { factory: true });
				return;
			}
			// Issue #51: split the seeding. Non-visual defaults (skin, accent,
			// opacities, preset…) seed immediately — they are token changes and
			// produce no visible flash even when the host later overrides them.
			// The wallpaper keys park until the host probe settles (see
			// seedDeferredFactoryWallpaper above): on a dynamic-port desktop
			// restart empty localStorage is the NORM, and seeding the shipped
			// wallpaper right away painted it for one frame before the host's
			// durable (possibly cleared) value arrived — the reported flash.
			for (const key of Object.keys(FACTORY_DEFAULTS)) {
				if (DEFERRED_WALLPAPER_KEYS.includes(key)) continue;
				if (readStorage(key) == null) writeStorage(key, FACTORY_DEFAULTS[key], { factory: true });
			}
			seedDeferredFactoryWallpaper = (hostHasWallpaper) => {
				// One-shot: whichever path gets here first (probe success or a
				// subsequent boot pass) consumes the pending seed. Returns whether
				// anything was written, so the caller knows a re-apply is needed.
				seedDeferredFactoryWallpaper = null;
				if (hostHasWallpaper) {
					// The host state mentions a wallpaper key — including null from
					// a user who CLEARED their wallpaper (the push is a full-state
					// replacement, so the key survives with a null value). The host
					// is the durable authority (blue-team B1): seeding the factory
					// look here would resurrect the shipped wallpaper over the
					// user's explicit "no wallpaper" exactly like the round-6 bug.
					return false;
				}
				let wrote = false;
				for (const key of DEFERRED_WALLPAPER_KEYS) {
					if (readStorage(key) == null) {
						writeStorage(key, FACTORY_DEFAULTS[key], { factory: true });
						wrote = true;
					}
				}
				return wrote;
			};
			writeStorage(FACTORY_APPLIED_KEY, "1", { factory: true });
		}

		/**
		 * Factory reset (11.4.0). "Factory" is NOT "delete everything this plugin ever wrote":
		 * several of those keys hold content the user brought in — an imported pack, a starred
		 * list, a folder of photos, the rotation list — and a settings button that quietly
		 * throws those away is data loss wearing the word "default". So the owned keys land in
		 * exactly one of four buckets, and `tests/client.factory_reset.test.cjs` enumerates the
		 * key constants out of the bundle and requires full coverage:
		 *
		 *   FACTORY_DEFAULTS       → written back (the shipped look)
		 *   FACTORY_RESET_ABSENT   → removed ("never set" IS the default)
		 *   FACTORY_RESET_PARTIAL  → field-level (settings back, content kept)
		 *   FACTORY_RESET_KEEP     → untouched, each with the reason
		 *
		 * A new setting in none of them reddens that gate — the only way this table cannot go
		 * stale as the page grows.
		 */
		const FACTORY_RESET_ABSENT = [
			// readAccent() reads null and "system" alike; framing absent reads back as
			// centred (0) / untouched (100%); PERFORMANCE absent is 10.23.0's
			// "follow the system", which is what ships; BUILTIN_LAST is the issue #11
			// memory of what `system` resolved to, which the next boot re-derives.
			ACCENT_KEY, WALLPAPER_POS_X_KEY, WALLPAPER_POS_Y_KEY, WALLPAPER_ZOOM_KEY,
			PERFORMANCE_KEY, BUILTIN_LAST_KEY
		];
		/** Settings inside this key go back; the user's list inside it does not. */
		const FACTORY_RESET_PARTIAL = [WALLPAPER_ROTATION_KEY];
		const FACTORY_RESET_KEEP = {
			[PACKS_KEY]: 'imported theme packs are content the user brought in; deleting them is not a settings change',
			[FAVORITES_KEY]: 'a starred list is the user\u2019s own curation, which no default can re-derive',
			[WALLPAPER_HISTORY_KEY]: 'the recent-images list is user data; a reset that ate it would be unrecoverable',
			[WALLPAPER_FOLDER_KEY]: 'the folder path points at images on THIS machine \u2014 only "a setting" in the sense that it is theirs',
			[FACTORY_APPLIED_KEY]: 'the one-shot seed marker: clearing it would re-seed the shipped look over a user who deliberately cleared a value',
			[FACTORY_SNAPSHOT_KEY]: 'persistent factory provenance \u2014 bookkeeping about where a value came from, not a preference'
		};

		/**
		 * Write every setting back to its factory answer and return the skin id, so the caller
		 * can name it. The repaint is the CALLER's guarded half: "storage says factory" and
		 * "the sheet looks factory" are two promises (blue-team-fix B4).
		 */
		function resetSettingsToFactory() {
			// Retire any rotation attempt in flight first: it read its list before this reset
			// and would stamp `lastRotatedAt` back when its probe answers (T1).
			abandonWallpaperRotation();
			for (const key of Object.keys(FACTORY_DEFAULTS)) writeStorage(key, FACTORY_DEFAULTS[key]);
			for (const key of FACTORY_RESET_ABSENT) writeStorage(key, null);
			// Field-level, and only over a list this session can read; parked while the probe is
			// in flight — resetWallpaperRotationConfig / flushParkedRotationReset.
			if (!resetWallpaperRotationConfig() && !hostProbeSettled) parkedRotationReset = true;
			return FACTORY_DEFAULTS[STORAGE_KEY];
		}

		/**
		 * One-time replacement of wallpapers that earlier releases shipped as the
		 * factory default. Identity is the exact stored-string length + decoded
		 * byte length + cyrb53 of the image bytes, so a false positive against a
		 * user photo is not realistically possible, and the length pre-check
		 * avoids decoding anything on the common path. Idempotent: once replaced,
		 * the new value no longer matches. Write semantics follow the boot probe:
		 * BEFORE the host state settles the swap is PROVISIONAL (factory-sealed —
		 * a durable host value, including a user-cleared "" wallpaper, still
		 * outranks it, issue #51 semantics); AFTER settlement it is a normal
		 * user-state write, so the legacy copy living in
		 * `$DSH_HOME/dream-skin.json` gets replaced too and every origin
		 * converges on the new image.
		 *
		 * Entry 1 (v9.13.0–v9.23.0): a stock photo that does not fit the brand
		 * and carries no distribution license.
		 * Entry 2 (v9.24.0–v9.27.0): a 1200×678 raster of the abstract glow. The
		 * wallpaper layer is `background-size: cover`, so a 2K screen upscales
		 * that raster ~2.1× and its JPEG macroblocks read as visible squares
		 * (Chromium rasterisation of the shipped bytes at 2560×1440: 90% of
		 * horizontally adjacent pixels identical, longest flat run 853px). The
		 * current default is the same three-blob composition drawn as an inline
		 * SVG — smooth at any resolution, 3.4KB instead of 7.0KB.
		 *
		 * Entry 2's triple is RECOMPUTED from the real v9.27.0 bytes by
		 * tests/client.persistence.test.cjs (fixture under tests/fixtures/) —
		 * never retype it from a one-off probe: a hand-copied hash here once
		 * silently disabled the migration on every machine, and no test could
		 * tell, because every other case rewrites the triple to fit its own
		 * synthetic payload.
		 */
		const LEGACY_FACTORY_WALLPAPERS = [
			{ prefix: "data:image/jpeg;base64,", dataUrlLength: 115863, byteLength: 86879, hash: 1042845555783671 },
			{ prefix: "data:image/jpeg;base64,", dataUrlLength: 9619, byteLength: 7197, hash: 7481607271554265 }
		];

		/**
		 * cyrb53 — the identity hash both wallpaper migrations share.
		 *
		 * Shared on purpose: `migrateLegacyFactoryWallpaper()` hashes the DECODED
		 * image bytes (a binary string), `migrateLegacySkinGlow()` hashes the
		 * gradient text directly. Both are "a JS string of char codes", which is
		 * all this needs.
		 */
		function cyrb53(str) {
			let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
			for (let i = 0; i < str.length; i++) {
				const ch = str.charCodeAt(i);
				h1 = Math.imul(h1 ^ ch, 2654435761);
				h2 = Math.imul(h2 ^ ch, 1597334677);
			}
			h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
			h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
			h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
			h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
			return 4294967296 * (2097151 & h2) + (h1 >>> 0);
		}
		function migrateLegacyFactoryWallpaper() {
			try {
				const raw = readStorage(WALLPAPER_KEY);
				if (typeof raw !== "string") return;
				const legacy = LEGACY_FACTORY_WALLPAPERS.find(
					(f) => raw.length === f.dataUrlLength && raw.indexOf(f.prefix) === 0
				);
				if (!legacy) return;
				const bin = atob(raw.slice(legacy.prefix.length));
				if (bin.length !== legacy.byteLength) return;
				if (cyrb53(bin) !== legacy.hash) return;
				// Pre-settle: provisional (factory-sealed) so the arriving host
				// state stays authoritative; post-settle: user-state write that
				// pushes and replaces the legacy copy in the host file (9.26.1
				// adjudication T-02 — plain user write here could resurrect a
				// wallpaper the user had cleared on another origin).
				// ⚠ CONTROLLED EXCEPTION (external review B-5, 9.26.x): this is
				// the ONE place a factory-provenance value is written to the
				// host state file as a user-state push, overriding blue-team
				// B1's "factory never pushes" rule. Justification: the legacy
				// asset is the shipped image nobody actively chose (never a
				// user decision), the swap is triple-fingerprint gated, and
				// pushing is what converges stale copies in dream-skin.json so
				// every origin ends up on the new image. DO NOT "fix" this
				// back to a constant factory-provisional write — the host file
				// would keep the old photo forever and the convergence would
				// silently break. Pinned by a regression test (smoke: migration
				// post-settle push semantics).
				writeStorage(WALLPAPER_KEY, FACTORY_DEFAULTS[WALLPAPER_KEY], hostProbeSettled ? {} : { factory: true });
			} catch {}
		}

		/**
		 * One-time repair of the built-in skin gradients the 10.6.1 redesign
		 * replaced (issue #79).
		 *
		 * `followsSkin()` has a pre-0.4.0 compatibility branch: back then a skin
		 * auto-attached its gradient WITHOUT recording the follows flag, so the
		 * branch infers "this background is ours, follow the skin" from the
		 * stored string being EXACTLY one of the built-in gradients. The 10.6.1
		 * redesign re-rolled every `SKINS[].glow` (the old strings are 230–320
		 * characters, the new ones 399–409), so that branch stopped matching:
		 * a user whose background was still a pre-redesign built-in glow got a
		 * background that no longer follows the skin at all, silently. Measured
		 * before this migration: 0 of 8 old strings still matchable.
		 *
		 * Identity is the same shape as `migrateLegacyFactoryWallpaper()` —
		 * length + a cheap leading-characters filter + cyrb53 — minus the decode
		 * step, which does not apply to a plain gradient string. All eight
		 * 64-character prefixes are distinct, and the exact length plus a 53-bit
		 * hash makes a false positive on a hand-pasted gradient unrealistic.
		 * The hash is RECOMPUTED from the real v10.6.0 strings by
		 * tests/client.smoke.test.cjs (fixture under tests/fixtures/) — never
		 * retype one from a probe: a hand-copied constant already silently
		 * disabled the factory migration once, and no test could tell because
		 * every other case rewrote the triple to fit its own payload.
		 *
		 * Two red lines, both encoded here rather than left to intent:
		 *   - A user's own wallpaper is never touched. `wallpaper-kind` must be
		 *     `gradient`, the string must match a legacy built-in EXACTLY, and
		 *     `wallpaper-follows-skin` must not be `"0"` — the gradient picker
		 *     writes `0` when the user chooses a gradient themselves, so an
		 *     explicit choice is out of scope even when the bytes coincide.
		 *   - The legacy factory photo must never come back: this function only
		 *     ever writes a CURRENT `SKINS[].glow`, never an image.
		 *
		 * Idempotent: the replacement is a current glow, and the "already a
		 * current glow" guard below returns before the fingerprint is even
		 * consulted.
		 */
		/** Set by a provisional (pre-settle) glow repair, consumed post-settle. */
		let glowRepairPending = false;
		const LEGACY_SKIN_GLOWS = [
			{ id: "abyss", length: 314, prefix: "radial-gradient(1100px 620px at 82% -8%, rgba(94, 106, 210, 0.35", hash: 8811821537959957 },
			{ id: "aurora", length: 313, prefix: "radial-gradient(1100px 620px at 84% -8%, rgba(45, 212, 191, 0.30", hash: 2683305136156990 },
			{ id: "nebula", length: 315, prefix: "radial-gradient(1100px 620px at 82% -8%, rgba(139, 124, 246, 0.3", hash: 3162859727811859 },
			{ id: "ember", length: 312, prefix: "radial-gradient(1100px 620px at 84% -8%, rgba(245, 158, 91, 0.28", hash: 4852647481428614 },
			{ id: "midnight", length: 230, prefix: "radial-gradient(1000px 600px at 82% -8%, rgba(124, 140, 255, 0.2", hash: 2213938980548700 },
			{ id: "ivory", length: 319, prefix: "radial-gradient(1000px 560px at 84% -6%, rgba(196, 164, 120, 0.3", hash: 3302994096494149 },
			{ id: "mist", length: 320, prefix: "radial-gradient(1000px 560px at 84% -6%, rgba(159, 190, 245, 0.3", hash: 5350947715464924 },
			{ id: "rose", length: 320, prefix: "radial-gradient(1000px 560px at 84% -6%, rgba(214, 120, 160, 0.2", hash: 4126987134742479 }
		];
		function migrateLegacySkinGlow() {
			try {
				if (readStorage(WALLPAPER_KIND_KEY) !== "gradient") return;
				const raw = readStorage(WALLPAPER_GRADIENT_KEY);
				if (typeof raw !== "string" || raw === "") return;
				// `"0"` is ALWAYS a user action — every write site of it is one
				// (picking an image / URL / gradient, applying from history, the
				// sidebar drag, the committed scheduled refresh). An explicit
				// choice is the red line, so it ends the question here even when
				// the bytes coincide with a legacy built-in.
				if (readStorage(WALLPAPER_FOLLOWS_SKIN_KEY) === "0") return;
				const legacy = LEGACY_SKIN_GLOWS.find(
					(f) => raw.length === f.length && raw.indexOf(f.prefix) === 0 && cyrb53(raw) === f.hash
				);
				if (legacy) {
					// The stored string proves which skin wrote it; the SAVED skin
					// is what "follow the skin" has to mean now, so it wins when it
					// is a built-in that still ships a glow (a pack id has none).
					const saved = readSavedSkin();
					const target = SKINS.find((s) => s.id === saved && typeof s.glow === "string")
						|| SKINS.find((s) => s.id === legacy.id && typeof s.glow === "string");
					if (!target) return;
					// Pre-settle the swap stays PROVISIONAL (factory-sealed), so a
					// durable host value still outranks it; post-settle it is a
					// normal user-state write, which is what converges the stale
					// string sitting in $DSH_HOME/dream-skin.json. Without the
					// post-settle half the host probe would adopt the dead gradient
					// straight back and the background would stay broken forever.
					// ⚠ CONTROLLED EXCEPTION, like the factory-wallpaper migration's:
					// the state written IS the user's config ("this background
					// follows the skin"), it is reachable only through the
					// fingerprint plus the follows-marker gate, and never for a
					// gradient the user chose. Pinned by regression tests (smoke:
					// issue #79 block).
					writeStorage(WALLPAPER_GRADIENT_KEY, target.glow, hostProbeSettled ? {} : { factory: true });
					writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "1", hostProbeSettled ? {} : { factory: true });
					glowRepairPending = !hostProbeSettled;
					return;
				}
				// Second pass. `loadFromHost` adopts over factory-SEALED writes on
				// purpose ("the durable host value always wins"), so when
				// dream-skin.json still holds the dead string, the repair above is
				// adopted straight back and this pass runs on the restored legacy
				// value — the branch above fires again, unsealed. When the host had
				// no gradient key instead, the repaired value survived and what is
				// left is to re-assert the marker as USER state: sealed factory
				// values are never pushed, so without this the marker would never
				// reach dream-skin.json, a dynamic-port restart would re-seed
				// `follows = 0` from FACTORY_DEFAULTS, and the background would stop
				// following again — the exact bug this function exists to fix.
				if (glowRepairPending && hostProbeSettled) {
					glowRepairPending = false;
					if (SKINS.some((s) => wallpapersSuggestionsFor(s.id) === raw)) {
						writeStorage(WALLPAPER_GRADIENT_KEY, raw, {});
						writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "1", {});
					}
				}
			} catch {}
		}

		function restorePersistedState(ctx) {
			applyFactoryDefaults();
			// Swap the legacy factory photo before anything reads the wallpaper.
			migrateLegacyFactoryWallpaper();
			// …and the legacy built-in glows, or a pre-redesign background stops
			// following the skin with no way for the user to know why (issue #79).
			migrateLegacySkinGlow();
			// P0: re-register previously imported packs before restoring a skin,
			// then import any pack shared via URL hash.
			disposeAllPacks();
			restorePacks(ctx);
			tryImportFromHash(ctx);

			// Restore the saved skin (no-op when already current).
			const saved = readSavedSkin();
			if (typeof saved === "string" && saved !== DEFAULT_SKIN && (SKINS.some((skinDefinition) => skinDefinition.id === saved) || importedPacks.some((p) => p.id === saved))) {
				const current = ctx.theme.getTheme().preference;
				if (current !== saved) ctx.theme.setTheme(saved);
			} else {
				// No third-party skin active — restore the last concrete built-in
				// preference (dark/light) the user committed, so a remote browser's
				// process-local ui-theme scope being reset to `system` by a client
				// reload / agent-preset change (issue #11) is corrected here too.
				const builtinLast = readBuiltinLast();
				if (builtinLast !== null) {
					const current = ctx.theme.getTheme().preference;
					if (current !== builtinLast) ctx.theme.setTheme(builtinLast);
				}
			}
			// P0: apply the persisted per-user accent override.
			applyAccent(ctx);

			// The low-power switch resolves from TWO sources once it is automatic
			// (issue #110): the durable map (a pinned "1"/"0") and the OS preference.
			// Boot published the resolution of whatever localStorage held, which on the
			// desktop shell can be empty while the host file already says "0" — so the
			// attribute must be re-published here, before the wallpaper renders against
			// it, or the CSS half and the JS half would disagree by one full frame.
			applyPerformanceMode();

			// Apply + push the wallpaper state (includes the sidebar opacity).
			applyWallpaper2(ctx);
			syncWallpaper();

			// Apply the persisted popup-fill weight so saved modal opacity re-applies.
			applyModalOpacity();
			// Apply the persisted composer (chat input) fill weight so the saved
			// input-box translucency re-applies on boot too.
			applyComposerOpacity();
			// Issue #50: mark the composer card by DOM shape so the glass rules
			// survive host class-hash re-rolls (dsh 0.1.5+).
			startComposerMarker();
			// Apply the persisted glass blur so the composer's backdrop-filter
			// picks up the saved 壁纸模糊 value on boot too.
			applyMaterialBlur();
			// Scale DSH's popup/overlay/menu backgrounds so saved popup opacity takes
			// effect on the real popovers & dropdowns (issue #9 follow-up).
			applyModalOverlay(ctx);
			// Issue #80: `restorePersistedState` runs BEFORE the theme/change
			// listener below is registered (it is called at the top of apply()),
			// so the skin it just restored would otherwise not republish the
			// scheme attribute until the next unrelated theme event. Stamp the
			// settled scheme here as well.
			applySchemeAttr(ctx);
		}

		/** Clear wallpaper (all kinds) and its overrides. */
		function removeWallpaper(ctx) {
			writeStorage(WALLPAPER_KEY, null);
			writeStorage(WALLPAPER_URL_KEY, null);
			writeStorage(WALLPAPER_GRADIENT_KEY, null);
			writeStorage(WALLPAPER_KIND_KEY, null);
			teardownWallpaper(ctx);
			syncWallpaper();
		}

		/** Read recent wallpaper history entries [{kind,value}]. */
		function readWallpaperHistory() {
			const raw = readStorage(WALLPAPER_HISTORY_KEY);
			if (raw === null) return [];
			try {
				const parsed = JSON.parse(raw);
				return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.value === "string") : [];
			} catch {
				return [];
			}
		}

		/**
		 * Whether one recent entry belongs to the form the row is showing (W6a / A4).
		 * There is ONE five-entry list and ONE strip; each form sees the part of that
		 * list it can actually paint, so a gradient form never offers a photo and a
		 * photo form never offers a gradient.
		 */
		function historyMatchesForm(entry, form, kind) {
			if (form === "solid") return entry.kind === "gradient" && solidColorOf(entry.value) !== null;
			if (form === "gradient") return entry.kind === "gradient" && solidColorOf(entry.value) === null;
			if (form === "rotation") return entry.kind === "url";
			return entry.kind === (kind === "image" ? "image" : "url");
		}

		/** The CSS background of one history thumbnail; URL entries need `url("…")`. */
		function historyThumbBackground(entry) {
			return entry.kind === "gradient"
				? entry.value
				: "url(\"" + cssUrlValue(entry.value) + "\") center/cover no-repeat";
		}

		/**
		 * Persist the wallpaper history list — under BOTH caps: at most
		 * `WALLPAPER_HISTORY_MAX` entries, and at most `WALLPAPER_HISTORY_BUDGET` characters.
		 * Oldest entries go first. A single entry larger than the budget is still kept: dropping
		 * the wallpaper the user is actually looking at, in order to make room for one they are
		 * not, would be the worse bug — and `localWrite` reports it if even that one does not fit.
		 */
		function writeWallpaperHistory(list) {
			let keep = list.slice(0, WALLPAPER_HISTORY_MAX);
			while (keep.length > 1 && JSON.stringify(keep).length > WALLPAPER_HISTORY_BUDGET) {
				keep = keep.slice(0, keep.length - 1);
			}
			writeStorage(WALLPAPER_HISTORY_KEY, JSON.stringify(keep));
		}

		/** Record a wallpaper setting into history (dedupe by kind+value, newest first). */
		function pushWallpaperHistory(kind, value) {
			if (value === null || value === undefined || value === "") return;
			const list = readWallpaperHistory();
			const deduped = list.filter((e) => !(e.kind === kind && e.value === value));
			deduped.unshift({ kind, value });
			writeWallpaperHistory(deduped);
		}

		/** Set a wallpaper by kind and value. Returns false when the value was refused. */
		function setWallpaperKind(ctx, kind, value) {
			// The URL kind accepts only validated image URLs; anything else is
			// refused before it can reach storage (history entries, state file
			// or an older session's localStorage all pass through here).
			if (kind === "url" && value !== null && !isSafeWallpaperUrl(value)) return false;
			// The gradient kind is validated the same way — a share link or host
			// state that smuggles a resource-fetching function is refused here and
			// re-checked at render time.
			if (kind === "gradient" && value !== null && !isSafeWallpaperGradient(value)) return false;
			// A different picture (or URL / gradient) is a different composition.
			// Read the previous value BEFORE any write: a read placed after a write
			// would answer a question that has already been half-answered.
			const previousValue = kind === "gradient" ? readWallpaperGradient() : kind === "url" ? readWallpaperUrl() : readWallpaper();
			writeStorage(WALLPAPER_KIND_KEY, kind);
			if (kind === "gradient") {
				writeStorage(WALLPAPER_GRADIENT_KEY, value);
			} else if (kind === "url") {
				writeStorage(WALLPAPER_URL_KEY, value);
			} else {
				writeStorage(WALLPAPER_KEY, value);
			}
			// Gradients never show framing, and the SKIN auto-attach path goes through
			// here — resetting there would spend three storage writes on a skin switch
			// for a value the user cannot even see (#84 keeps that budget tight).
			if (kind !== "gradient" && previousValue !== value) resetWallpaperFraming();
			pushWallpaperHistory(kind, value);
			applyWallpaper2(ctx);
			syncWallpaper();
			return true;
		}

		/**
		 * Apply one recent-wallpaper entry (W6a). The ONE implementation behind both
		 * rows' `applyFromHistory` action, now that the single filtered strip lives on
		 * the advanced row; returns false when the entry carries no usable value, so the
		 * caller can fall back to a plain row refresh.
		 */
		function applyWallpaperFromHistory(ctx, kind, value) {
			const resolvedKind = kind === "gradient" || kind === "url" ? kind : "image";
			if (!value || value.length <= 4) return false;
			setWallpaperKind(ctx, resolvedKind, value);
			// Applying from recent history is a user choice, so it does not follow the
			// skin on later switches.
			writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
			return true;
		}
		//#endregion

		//#region dsh-dream-skin: P0 share-url import
		/** Try to import a pack shared via URL hash; true when one was imported. */
		function tryImportFromHash(ctx) {
			const decoded = decodeShareUrl(window.location.hash);
			if (!decoded) return false;
			// A share whose manifest is a BUILT-IN skin (packShareUrl synthesizes
			// those) must NOT be imported as a pack: that would create a frozen
			// `dream-pack:<id>` duplicate that silently diverges from the real skin
			// on plugin updates. The skin is already registered locally — just
			// select it and clear the hash.
			if (SKINS.some((skin) => skin.id === decoded.pack.manifest.id)) {
				const skinId = decoded.pack.manifest.id;
				try {
					if (ctx.theme.getTheme().preference !== skinId) ctx.theme.setTheme(skinId);
					writeSavedSkin(skinId);
				} catch {
					return false;
				}
				try {
					window.history.replaceState(null, "", window.location.pathname + window.location.search);
				} catch {
					// no-op
				}
				return true;
			}
			try {
				// A pack id already in the local library wins: do NOT let a share link
				// silently overwrite the registration (the library card would then show
				// the old manifest while the runtime uses the new tokens). Keep the
				// existing pack and just record the visit.
				const exists = importedPacks.some((p) => p && p.id === decoded.id);
				if (!exists) {
					applyPackToTheme(ctx, decoded.id, packToRegistration(decoded.pack));
					importedPacks.push({ id: decoded.id, manifest: decoded.pack.manifest, registration: packToRegistration(decoded.pack) });
				}
				const packs = readPacks();
				if (!packs.some((p) => p.id === decoded.id)) packs.push({ id: decoded.id, manifest: decoded.pack.manifest });
				writePacks(packs);
			} catch {
				// A bad import at boot must NOT consume the share link: keep the hash
				// so the user can retry (or notice the failure) on the next load.
				return false;
			}
			// Clear the hash so it doesn't re-import on every reload.
			try {
				window.history.replaceState(null, "", window.location.pathname + window.location.search);
			} catch {
				// no-op
			}
			return true;
		}
		//#endregion

		//#endregion

		//#region dsh-dream-skin: P0 UI rows (accent + packs)
		/** Curated accent presets users can pick with one click. */
		const ACCENT_PRESETS = [
			"#4f83f2", "#2563eb", "#34d399", "#22d3ee", "#a78bfa",
			"#fb923c", "#f87171", "#fbbf24", "#e879f9", "#f472b6",
			"#2dd4bf", "#a3e635"
		];

		/**
		 * Accent row: pick an arbitrary brand-accent color (or clear to follow
		 * the active theme). Uses an `<input type="color">` + the current accent
		 * preview swatch, stacked as an override layer via ctx.theme.
		 */
		function AccentRow({ t, setAccent, clearAccent, useStore }) {
			const accent = useStore((s) => s.accent);
			const base = useStore((s) => s.base);
			const activeValue = accent !== DEFAULT_ACCENT ? accent : base;
			const inputValue = normalizeHex(activeValue) || "#4f83f2";
			// W7a: the hex box needs a DRAFT cell. A box driven straight off the store could
			// not be typed into (only a complete #rrggbb is applied, and an incomplete value
			// never reaches the override layer — a non-hex string reads back as "no accent"),
			// so the draft is local and cleared on blur, when the applied value takes over.
			const hexState = (0, _react.useState)(null);
			const hexDraft = hexState[0];
			const setHexDraft = hexState[1];
			return (0, react_jsx_runtime.jsxs)("div", {
				// W5 zone 1's second block: inside the zone, so spacing — no rule.
				style: blockStyle(false),
				children: [
					// Round-6: hint collapsed into the "?" badge (hover to read).
					SectionHeading({ title: t("accent.title"), help: t("accent.hint") }),
					// Design line 6: the dot row is the answer to the label above it, so the
					// presets carry their own caption instead of trailing the block title.
					(0, react_jsx_runtime.jsx)("span", {
						style: styles.rowText,
						children: t("accent.pickLabel")
					}),
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: ACCENT_PRESETS.map((hex) => (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							title: hex,
							"aria-pressed": activeValue === hex,
							style: {
								...styles.accentPreset,
								background: hex,
								...(activeValue === hex ? { outline: "2px solid var(--dsw-alias-label-primary)", outlineOffset: "1px" } : {})
							},
							onClick: () => setAccent(hex),
							children: null
						}, hex))
					}),
					// Design line 7: 随机选择预选色 sits directly under the presets it draws from.
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							style: styles.button,
							onClick: () => {
								const next = randomAccent();
								setAccent(next);
							},
							children: t("accent.random")
						})
					}),
					// Design line 8: 添加自定义颜色 — a named row holding the hex box and the
					// palette picker. Both write the same override; only a complete #rrggbb
					// reaches the layer, which is what the draft cell above is for.
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: [
							(0, react_jsx_runtime.jsx)("span", {
								style: styles.rowText,
								children: t("accent.addCustom")
							}),
							(0, react_jsx_runtime.jsx)("span", {
								style: { ...styles.accentDot, background: inputValue },
								children: null
							}),
							(0, react_jsx_runtime.jsx)("input", {
								type: "text",
								"aria-label": t("accent.hex"),
								placeholder: "#rrggbb",
								spellCheck: false,
								value: hexDraft === null ? inputValue : hexDraft,
								style: styles.accentHex,
								onChange: (event) => {
									const raw = String(event.target.value).trim();
									setHexDraft(event.target.value);
									if (/^#[0-9a-f]{6}$/i.test(raw)) setAccent(raw.toLowerCase());
								},
								onBlur: () => setHexDraft(null)
							}),
															(0, react_jsx_runtime.jsx)(ColorField, {
									t: t,
									value: inputValue,
									ariaLabel: t("accent.pick"),
									onApply: setAccent
								})
						]
					}),
					// Design line 9: 恢复主题色 keeps an entry of its own, ALWAYS present — an
					// action that only appears while an override is applied is one the user has
					// to find state to reveal.
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							style: { ...styles.button, ...styles.buttonDanger },
							onClick: clearAccent,
							children: t("accent.clear")
						})
					})
				]
			});
		}

		/** Pick a pleasant palette accent that differs from the current one. */
		function randomAccent() {
			const pool = ["#4f83f2", "#34d399", "#a78bfa", "#fb923c", "#f87171", "#22d3ee", "#fbbf24", "#e879f9", "#2dd4bf", "#f472b6", "#60a5fa", "#a3e635"];
			const current = readAccent();
			const candidates = pool.filter((c) => c !== current);
			return candidates[Math.floor(Math.random() * candidates.length)] || "#4f83f2";
		}

		/**
		 * Packs row: import a theme-pack JSON, apply / favorite themes in the
		 * library, export/share the current pack, and "surprise me".
		 */
		function PacksRow({ t, applyId, toggleFavorite, removePack, surprise, resetFactory, useStore }) {
			const packExport = typeof packExporter === "function" ? packExporter : null;
			const ids = useStore((s) => s.ids);
			const names = useStore((s) => s.names);
			const favorites = useStore((s) => s.favorites);
			const active = useStore((s) => s.active);
			// Which card holds the keyboard focus. A group is not focusable itself, but React's
			// onFocus/onBlur bubble from the buttons inside it, so the card lights up as a whole.
			const focusState = (0, _react.useState)(null);
			const focusedCard = focusState[0];
			const setFocusedCard = focusState[1];
			const shareCopiedState = (0, _react.useState)(false);
			const shareCopied = shareCopiedState[0];
			const setShareCopied = shareCopiedState[1];
			// Design line 75: 随机换一个 is a twice-access button, so it needs an arm cell.
			// The arm is view state — nothing about it is stored.
			const surpriseArmedState = (0, _react.useState)(false);
			const surpriseArmed = surpriseArmedState[0];
			const setSurpriseArmed = surpriseArmedState[1];
			// 恢复出厂 is the second twice-access button here and the one with the widest
			// blast radius. View state only; no auto-retract timer (a page-scope handle
			// that needs tearing down, when 取消 already covers "changed my mind").
			const resetArmedState = (0, _react.useState)(false);
			const resetArmed = resetArmedState[0];
			const setResetArmed = resetArmedState[1];
			const fileInput = (0, _react.useRef)(null);
			const importFile = () => { if (fileInput.current) fileInput.current.click(); };

			const onFile = (event) => {
				const file = event.target.files?.[0];
				if (file === void 0) return;
				if (file.size > PACK_MAX_BYTES) {
					event.target.value = "";
					return;
				}
				const reader = new FileReader();
				reader.onerror = () => {
					event.target.value = "";
				};
				reader.onload = () => {
					let data = null;
					try {
						data = JSON.parse(String(reader.result));
					} catch {
						data = null;
					}
					if (data !== null && packsImportHandler) {
						packsImportHandler(null, data); // handler wraps validatePack + importPack
					}
					event.target.value = "";
				};
				reader.readAsText(file);
			};

			/**
			 * Copy the share link with a guaranteed user-visible outcome. Three
			 * layers, because "no reaction" was the reported bug:
			 *   1. nothing shareable active → an alert explains WHY (was: silence);
			 *   2. navigator.clipboard works → the button label flashes "已复制 ✓";
			 *   3. clipboard unavailable / rejected (http remote origins, older
			 *      webviews) → fallback to a hidden textarea + document.execCommand
			 *      copy, and if THAT fails too, an alert shows the URL to copy by hand.
			 */
			const doShare = () => {
				const activeId = (active && ids.indexOf(active) !== -1)
					? active
					// A built-in skin is active (not in the pack ids list): still
					// shareable via its synthesized manifest — unless it is one of
					// the host's own built-in preferences (system/light/dark), which
					// have no tokens of ours to share.
					: (active && SKINS.some((skin) => skin.id === active) ? active : null);
				if (!activeId || !packShare) {
					announceNotice(localeT("packs.shareUnavailable"));
					return;
				}
				const url = packShare(activeId);
				if (!url) {
					announceNotice(localeT("packs.shareUnavailable"));
					return;
				}
				const flashCopied = () => {
					setShareCopied(true);
					setTimeout(() => setShareCopied(false), 1600);
				};
				const legacyCopy = () => {
					try {
						const textarea = document.createElement("textarea");
						textarea.value = url;
						textarea.setAttribute("readonly", "");
						textarea.style.position = "fixed";
						textarea.style.opacity = "0";
						document.body.appendChild(textarea);
						textarea.select();
						const ok = document.execCommand("copy");
						textarea.remove();
						return ok;
					} catch {
						return false;
					}
				};
				let finished = false;
				const succeed = () => {
					if (finished) return;
					finished = true;
					flashCopied();
				};
				const fail = () => {
					if (finished) return;
					finished = true;
					announceNotice(localeT("packs.shareFailed", { url }));
				};
				// Single finished gate: late callbacks after a fallback already ran
				// (or a late success after the failure alert) are ignored, so the
				// button never flashes contradictory feedback twice.
				const fallback = () => {
					if (finished) return;
					if (legacyCopy()) succeed();
					else fail();
				};
				try {
					if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
						// A hung clipboard promise (permission prompt swallowed by some
						// webviews) must not leave the click without ANY reaction — race
						// it against a short timeout that falls back to legacyCopy.
						finished = false;
						Promise.race([
							navigator.clipboard.writeText(url).then(() => { succeed(); }),
							new Promise((resolve) => setTimeout(() => { resolve(); }, 2000))
						]).then(() => {
							fallback();
						}).catch(() => {
							fallback();
						});
					} else {
						fallback();
					}
				} catch {
					fallback();
				}
			};

			return (0, react_jsx_runtime.jsxs)("div", {
				style: blockStyle(true),
				children: [
					// W5 zone 4: 「导入与导出」— the last zone, so nothing follows it and
					// the section ends without a trailing rule.
					ZoneHeading({ title: t("zone.packs") }),
					// docs/settings-theme-ui.md §5, in that order: 导入主题包 → 随机换一个 (twice, because it
					// changes the theme the moment it fires) → 导出主题包 → 复制分享链接.
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: [
							(0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: styles.button,
								onClick: importFile,
								children: t("packs.import")
							}),
							(0, react_jsx_runtime.jsx)("input", {
								ref: fileInput,
								type: "file",
								accept: ".json,.dsh-theme.json,.dsh-theme,application/json",
								style: { display: "none" },
								onChange: onFile
							}),
							// 随机换一个 is a twice-access action: a stray click must not repaint
							// the whole app, so the first click arms the button and names that
							// state, and 取消 sits beside it while armed.
							(0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: surpriseArmed ? { ...styles.button, ...styles.buttonDanger } : styles.button,
								onClick: () => {
									if (!surpriseArmed) {
										setSurpriseArmed(true);
										return;
									}
									setSurpriseArmed(false);
									surprise();
								},
								children: surpriseArmed ? t("packs.surpriseArmed") : t("packs.surprise")
							}),
							surpriseArmed ? (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: styles.textAction,
								onClick: () => setSurpriseArmed(false),
								children: t("packs.surpriseCancel")
							}) : null,
							// Cross-machine sharing path: a theme FILE does not bake the
							// local DSH origin (random port) into the payload, unlike the
							// share link. Works for imported packs AND built-in skins.
							active && packExport ? (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: styles.button,
								onClick: () => {
									// Host built-in preferences (system/light/dark) have no
									// manifest to export — never leave the click silent
									// (blue-team F1): mirror the share button's alert.
									if (!packExport(active)) {
										announceNotice(localeT("packs.shareUnavailable"));
									}
								},
								children: t("packs.export")
							}) : null,
							active && packShare ? (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: {
									...styles.button,
									...(shareCopied ? styles.tinyButtonActive : {})
								},
								onClick: doShare,
								children: shareCopied ? t("packs.shareCopied") : t("packs.share")
							}) : null
						]
					}),
					ids.length > 0 ? (0, react_jsx_runtime.jsxs)("div", {
						style: styles.grid,
						children: ids.map((id) => {
							const fav = favorites.indexOf(id) !== -1;
							const label = names[id] || id;
							// A card is a GROUP, not a button (W2): a button may not contain buttons, and
							// the three actions inside it are real buttons of their own, so the whole
							// card could not be one control. The group is named by the pack's label and
							// carries the applied state on the action that applies it.
							return (0, react_jsx_runtime.jsxs)("div", {
								key: id,
								role: "group",
								"aria-label": label,
								onFocus: () => setFocusedCard(id),
								onBlur: () => setFocusedCard(null),
								style: {
									...styles.card,
									...(active === id ? styles.cardSelected : {}),
									...(focusedCard === id ? styles.cardFocused : {})
								},
								children: [
									(0, react_jsx_runtime.jsx)("span", {
										style: styles.cardLabel,
										children: label
									}),
									(0, react_jsx_runtime.jsxs)("div", {
										style: styles.actionRow,
										children: [
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												"aria-pressed": active === id,
												style: { ...styles.tinyButton },
												onClick: () => applyId(id),
												children: t("packs.apply")
											}),
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: { ...styles.tinyButton, ...(fav ? styles.tinyButtonActive : {}) },
												onClick: () => toggleFavorite(id),
												children: fav ? "★" : "☆"
											}),
											(0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: { ...styles.tinyButton, ...styles.buttonDanger },
												onClick: () => removePack(id),
												children: t("packs.remove")
											})
										]
									})
								]
							});
						})
					}) : NoteLine({ text: t("packs.empty") }),
					// The page's one undo-everything action, at the very bottom, with its
					// scope written out — a destructive button whose reach has to be
					// guessed is a button that gets clicked wrong.
					(0, react_jsx_runtime.jsxs)("div", {
						style: styles.actionRow,
						children: [
							(0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: resetArmed ? { ...styles.button, ...styles.buttonDanger } : styles.button,
								onClick: () => {
									if (!resetArmed) {
										setResetArmed(true);
										return;
									}
									setResetArmed(false);
									if (typeof resetFactory === "function") resetFactory();
								},
								children: resetArmed ? t("packs.resetArmed") : t("packs.reset")
							}),
							resetArmed ? (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: styles.textAction,
								onClick: () => setResetArmed(false),
								children: t("packs.resetCancel")
							}) : null
						]
					})
				]
			});
		}
		//#endregion

		//#region dsh-dream-skin: Appearance settings section
		/**
		 * A dedicated "个性化皮肤" settings section. Hosts the skin, wallpaper,
		 * advanced wallpaper, accent and theme-pack rows — instead of flat rows in
		 * the General section, they live under their own category in the settings
		 * left nav.
		 */
		function DreamSkinSection({ renderSlot }) {
			return (0, react_jsx_runtime.jsx)("div", {
				style: styles.section,
				children: renderSlot("settings.dreamSkin.item", {})
			});
		}
		/** Settings shell replaces its default gear with the icon registered for this section. */
		function DreamSkinNavIcon({ size = 16 }) {
			return (0, react_jsx_runtime.jsxs)("svg", {
				width: size, height: size, viewBox: "0 0 24 24", fill: "none",
				stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round",
				"aria-hidden": true, focusable: false,
				children: [
					(0, react_jsx_runtime.jsx)("circle", { cx: 13.5, cy: 6.5, r: 1.05 }),
					(0, react_jsx_runtime.jsx)("circle", { cx: 17.5, cy: 10.5, r: 1.05 }),
					(0, react_jsx_runtime.jsx)("circle", { cx: 8.5, cy: 7.5, r: 1.05 }),
					(0, react_jsx_runtime.jsx)("circle", { cx: 6.5, cy: 12.5, r: 1.05 }),
					(0, react_jsx_runtime.jsx)("path", { d: "M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" })
				]
			});
		}
		//#endregion
		//#region dsh-dream-skin: client plugin body
		/**
		 * Required services: theme runtime (skins, switching, token override
		 * layers), slots/locale (the settings rows). Persistence is
		 * localStorage, so no settings transport is needed.
		 */
		const inject = [
			"slots",
			"locale",
			"theme"
		];

		/**
		 * Client plugin body: register the curated skins into the theme runtime,
		 * restore the saved skin and wallpaper, keep the rows' stores in sync
		 * with theme/change, and register both rows into Settings → General.
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			// Claim the page BEFORE anything is installed, so the cleanup effect below always
			// carries a number at least as fresh as the residue it might be about to remove.
			const owner = claimPageOwner();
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
			// A new generation must install its OWN token layer. On the hot-reload order
			// "new apply first, old unload second" the retired fiber's cleanup returns early
			// (it no longer owns the page) and never nulls the disposer handle, so without
			// this reset an identical map would be skipped and the new fiber would compose
			// from a layer it never installed (client.fiber.test.cjs measures 0 live layers).
			combinedOverrideSignature = null;
			ctx.effect(() => () => {
				if (holdsPageOwner(owner) && wallpaperPreviewCleanup) wallpaperPreviewCleanup();
			}, "dsh-dream-skin: wallpaper preview");
			// Boot diagnostics snapshot first, before anything can fail: host/desktop
			// tooling always finds `window.__DSH_DREAM_SKIN_STATUS__` once apply ran
			// (the drift probe later fills in `anchors`; skin switches refresh it).
			publishStatus();
			// Register the curated skins, YIELDING on an id collision instead of
			// throwing (blue-team R19). The host's ThemeRuntime.register throws on a
			// duplicate id (`theme "x" is already registered`), and our ids are
			// common words (mist, rose, ember, ivory…) that a third-party theme
			// plugin can plausibly take first. This call is NOT covered by the
			// factory-level dumb-module fallback (that only guards seed resolution),
			// so an unguarded throw here would escape apply(). Yielding degrades the
			// worst case to "one skin missing" — and the user still keeps their own
			// selection, since we only skip registration.
			const takenThemeIds = new Set(
				((ctx.theme.getTheme() || {}).themes || []).map((themeDefinition) => themeDefinition && themeDefinition.id)
			);
			const disposers = [];
			for (const skinDefinition of SKINS) {
				if (takenThemeIds.has(skinDefinition.id)) {
					try { console.warn(`[dsh-dream-skin] skin id "${skinDefinition.id}" is already registered by another plugin — skipping it`); } catch {}
					continue;
				}
				try {
					disposers.push(ctx.theme.register(skinDefinition));
				} catch (err) {
					// Defensive: a host that throws for another reason must not take
					// down the whole shell either.
					try { console.warn(`[dsh-dream-skin] could not register skin "${skinDefinition.id}":`, err && err.message); } catch {}
				}
			}
			ctx.effect(() => () => {
				for (const dispose of disposers) dispose();
			}, "dsh-dream-skin: theme registration");

			// Give DSH's leaf cards (composer, inline warnings, small popovers) a
			// premium liquid-glass material. Safe: these are not ancestors of any
			// fixed dialog, so it cannot re-trigger the settings-modal trapping bug.
			ensureMaterialStyle(ctx);
			// The settings row renders exactly one <select>. Its list is centred from the sheet
			// above: ::picker(select) is a pseudo-element, so an inline style cannot reach it.
			const selectStyle = ensureSelectStyle();
			// Issue #110: publish the low-power switch before the first wallpaper
			// render, so a restart does not paint one blurred frame first.
			applyPerformanceMode();

			// T9: claim the page-scope nav-icon hook for THIS generation of the
			// fiber. `navGeneration` is an identity token, not a value — teardown
			// hands the same token back to disposeNavHook. See armNavHook /
			// disposeNavHook above and the generation note in the nav IIFE.
			const navGeneration = {};
			let navAlive = true;
			armNavHook(navGeneration);
			// Prefer the host-owned icon seat. Keep the DOM hook only for older hosts
			// that do not expose it, and restore that fallback if the seat disappears.
			/* auriga: settings.section.icon omitted — Activity Bar owns the entry */
			// Restore every persisted preference (packs, skin, accent,
			// wallpaper) from the localStorage seed so the first paint is
			// correct; the host state fetched at the end of apply() re-runs
			// this via onHostReady so the durable values win.
			restorePersistedState(ctx);
			// The host ui-theme.preference scope only persists system/light/dark and is
			// adopted asynchronously after load — and RE-adopted on connection reset /
			// settings reload — which can reset a third-party skin restored above.
			// A once-only reassert cannot cover adoptions arriving later or repeated
			// re-adoptions, so use a sticky restore: whenever a saved third-party skin
			// survives while the host falls back to a built-in preference, re-apply it.
			// Writing the saved skin's own theme/change sets preference to the skin id
			// (not built-in), so this never self-triggers. A hard cap stops any
			// pathological adopt-loop. A deliberate Default selection clears the id
			// (via writeSavedSkin -> writeStorage key=null) before the deferred
			// callback reads it, so nothing is restored after an explicit reset.
			let skinRestoreCount = 0;
			const MAX_SKIN_RESTORES = 8;
			let restoreTimer = null;
			const restoreSavedSkin = () => {
				if (skinRestoreCount >= MAX_SKIN_RESTORES) return;
				const savedSkin = readSavedSkin();
				if (typeof savedSkin !== "string" || savedSkin === DEFAULT_SKIN) return;
				const known = SKINS.some((skinDefinition) => skinDefinition.id === savedSkin) || importedPacks.some((p) => p.id === savedSkin);
				if (!known) return;
				const current = ctx.theme.getTheme().preference;
				if (current === savedSkin) {
					// already in effect — reset the budget so an isolated adoption
					// later is still honored; the count is about consecutive failures.
					skinRestoreCount = 0;
					return;
				}
				if (current === "system" || current === "light" || current === "dark") {
					skinRestoreCount += 1;
					// Count the attempt before setTheme(): ThemeRuntime publishes the
					// successful saved-skin theme/change synchronously, and that event
					// resets this consecutive-failure budget below.
					ctx.theme.setTheme(savedSkin);
				}
			};
			const scheduleSkinRestore = () => {
				if (restoreTimer !== null) clearTimeout(restoreTimer);
				restoreTimer = setTimeout(restoreSavedSkin, 0);
			};
			restoreSavedSkin();
			// Built-in preference durability (issue #11): DSH persists the built-in
			// theme only to the host settings file for LOOPBACK browsers; a remote
			// browser keeps `ui-theme.preference` process-local, so a client reload /
			// agent-preset change resets a concrete `dark`/`light` choice back to
			// `system`. We keep our own copy (BUILTIN_LAST_KEY) and re-apply it on a
			// fallback to `system` that arrives in the boot/reset window right after
			// this plugin (re)mounts — the agent-preset-reload shape — while treating
			// a `system` switch that happens later, in a settled session, as an
			// explicit user choice that clears the record.
			let builtinSettled = false;
			let builtinSettleTimer = null;
			const BUILTIN_SETTLE_MS = 2000;
			// A `connection/reset` (which DSH fires when the client transport
			// re-adopts settings, e.g. after an agent-preset change) re-loads the
			// ui-theme scope and can reset a remote browser's process-local built-in
			// preference. Treat a `system` fallback that lands shortly after a reset
			// as a reset, not a deliberate choice.
			let resetPending = false;
			let resetTimer = null;
			const RESET_GRACE_MS = 2000;
			const settleBuiltin = () => {
				if (builtinSettleTimer !== null) clearTimeout(builtinSettleTimer);
				builtinSettleTimer = setTimeout(() => {
					builtinSettleTimer = null;
					builtinSettled = true;
				}, BUILTIN_SETTLE_MS);
			};
			const disarmReset = () => {
				resetPending = false;
				if (resetTimer !== null) { clearTimeout(resetTimer); resetTimer = null; }
			};
			const onBuiltinChange = (snapshot) => {
				const pref = snapshot.preference;
				if (pref === "light" || pref === "dark") {
					// A concrete built-in preference is a deliberate choice (the default
					// is `system`) — record it so a later reload can restore it.
					writeBuiltinLast(pref);
					settleBuiltin();
					return;
				}
				// pref === "system"
				if (readSavedSkinValid()) return; // third-party skin active
				const builtinLast = readBuiltinLast();
				if (builtinLast === null) return;
				if (!builtinSettled || resetPending) {
					// Reset/boot window — this `system` is an adoption reset, not a user
					// choice. Re-apply the recorded concrete preference.
					if (ctx.theme.getTheme().preference !== builtinLast) {
						ctx.theme.setTheme(builtinLast);
						disarmReset();
						settleBuiltin();
					}
				} else {
					// Settled, no reset — the user explicitly chose "system"/"follow OS";
					// drop the stale record so a future reload stays on `system`.
					writeBuiltinLast(null);
				}
			};
			// connection/reset re-arms the "this is a reset" window. Guarded: older /
			// test contexts may not provide the `connection` service, so only subscribe
			// when the event channel exists.
			try {
				ctx.on("connection/reset", () => {
					disarmReset();
					resetPending = true;
					resetTimer = setTimeout(disarmReset, RESET_GRACE_MS);
				});
			} catch {
				// connection service absent — fall back to the settle-window heuristic only
			}
			ctx.on("theme/change", (snapshot) => {
				const savedSkin = readSavedSkin();
				const builtIn = snapshot.preference === "system" || snapshot.preference === "light" || snapshot.preference === "dark";
				if (typeof savedSkin === "string" && savedSkin !== DEFAULT_SKIN) {
					if (snapshot.preference === savedSkin) {
						// A successful restore ends the failure streak. Without this reset,
						// ordinary locale reloads consume the lifetime cap and the ninth
						// reload permanently falls back to Default (issue #36).
						skinRestoreCount = 0;
					} else if (builtIn) {
						scheduleSkinRestore();
					}
				}
				onBuiltinChange(snapshot);
			});
			settleBuiltin();
			disarmReset();
			scheduleSkinRestore();
			ctx.effect(() => () => {
				if (restoreTimer !== null) clearTimeout(restoreTimer);
				if (builtinSettleTimer !== null) clearTimeout(builtinSettleTimer);
				if (resetTimer !== null) clearTimeout(resetTimer);
				// Adversarial-review F4: stop the composer marker's poll timer and
				// disconnect its MutationObserver on teardown instead of leaking.
				// B9 again, one level further: the marker's observer is MODULE-scope like the
				// wash and the sheet, so a stale generation must not stop what the live one is
				// still using — and because its latch never re-armed once cleared, the unguarded
				// stop was PERMANENT rather than transient (see stopComposerMarker). The three
				// timers above are declared inside apply(), so they stay outside the guard.
				if (holdsPageOwner(owner)) stopComposerMarker();
			}, "dsh-dream-skin: sticky skin + built-in restore");
			// Wallpaper bookkeeping. The store revision counter and the sync
			// function live at module scope (see above) so module-level helpers
			// (removeWallpaper / setWallpaperKind) can refresh the row store too;
			// here we only create the store — the persisted wallpaper itself was
			// already applied by restorePersistedState() above.
			const wallpaperStore = createWallpaperStore();
			ctx.effect(() => () => {
				// B9 / T5 (adversarial review 10.6.1, deferred then): a hot reload can unload the
				// OLD fiber AFTER the new one applied. Everything below is module-scope state that
				// the new generation is actively using, so an old generation must not touch any
				// of it — same lock as T9's nav hook, one level up. The number itself is stamped
				// at PAGE scope for exactly the reason in its declaration: a second evaluation of
				// this bundle gets a second module scope, and two private counters cannot arbitrate
				// over one shared `<html>` attribute.
				navAlive = false;
				if (!holdsPageOwner(owner)) return;
				teardownWallpaper();
				teardownMaterial();
				selectStyle.remove();
				const root = document.documentElement;
				root.removeAttribute(SCHEME_ATTR);
				root.removeAttribute("data-dsh-material");
				for (const variable of [COMPOSER_FILL_VAR, LIQUID_THICKNESS_VAR, GLASS_BLUR_VAR, GLASS_TONE_VAR, GLASS_TINT_VAR, MODAL_FILL_VAR]) {
					root.style.removeProperty(variable);
				}
				// The low-power flag is ours; leaving it behind would keep the host's
				// own glass flat after the plugin is gone (same residue rule as the
				// material sheet).
				try { document.documentElement.removeAttribute(PERFORMANCE_ATTR); } catch {}
				// T9: release the nav-icon hook if this generation still owns it.
				disposeNavHook(navGeneration);
				disposeAllPacks();
				popupTokenOverrides = {};
				accentTokenOverrides = {};
				wallpaperTokenOverrides = {};
				combinedOverrideDispose?.();
				combinedOverrideDispose = null;
				// B-A-08: this handle is module-scope and points at a store whose slots die with the
				// fiber. Left bound, the module-level helpers (`removeWallpaper`, `setWallpaperKind`)
				// keep calling `sync` on a dead store; unbound, they take their existing `?.` path.
				wallpaperBound = null;
			}, "dsh-dream-skin: wallpaper + material + nav + packs cleanup");

			const skinStore = createSkinStore();
			let skinBound;
			// Monotonic revision for the skin slot store. Using a locally incrementing
			// counter (instead of the host theme revision) guarantees the store ALWAYS
			// updates on every click — even if theme/change timing races or the host
			// revision doesn't bump as expected — so the selected card follows instantly.
			let skinRevision = 0;
			let wallpaperReshadeTimer = null;
			// Issue #67: deferred popup-fill re-resolve timer for the no-wallpaper
			// path of syncSkin below.
			let popupReshadeTimer = null;
			const syncSkinWith = (id) => {
				skinBound?.sync(id, ++skinRevision);
				// Do NOT re-shade the wallpaper here (issue #29): right after
				// ctx.theme.setTheme(id), the theme snapshot's `active` is not yet the
				// target skin, so shadeTokens2 -> resolveBase/sidebar cannot find the
				// target tokens and falls back to BUILTIN_BASE[scheme] (white for light),
				// writing a wrong wash (e.g. rgba(255,255,255,.8)) that persists until
				// refresh. The correct re-shade is deferred to the theme/change listener
				// (syncSkin), whose snapshot.active is already the settled target skin.
				// When this skin also swaps in a built-in glow gradient, setWallpaperKind
				// re-applies the wallpaper right after, so nothing is left stale.
			};
			const syncSkin = (snapshot) => {
				skinBound?.sync(snapshot.preference, ++skinRevision);
				// Issue #80: the glass constants follow the SKIN's scheme, so the
				// root attribute has to move on every theme/change. Synchronous and
				// FIRST — the deferred wallpaper re-shade below would otherwise
				// leave one frame painting the new skin with the old scheme's rim.
				applySchemeAttr(ctx, snapshot);
				// Theme events are synchronous. Re-shading inside this listener publishes a
				// nested theme/change; a presenter registered after us can then apply the
				// outer (pre-shade) snapshot last, leaving the wallpaper one skin behind.
				// Run after the current event stack instead. Events emitted by our own
				// override happen while _applyingWallpaper is true and must not enqueue a
				// second pass.
				// Issue #67: re-resolve the popup fills for the SETTLED skin here too —
				// applyModalOverlay bakes the active skin's colors (incl. layer-2) into
				// popupTokenOverrides, and without this a skin switch left the dialogs on
				// the previous skin's palette until the next slider move or reload. Both
				// re-resolves publish under the _applyingWallpaper guard: the host's
				// overrideTokens() emits theme/change on EVERY publish, so an unguarded
				// publish would re-enter syncSkin and loop forever.
				if (wallpaperBackgroundCss() !== null && !_applyingWallpaper) {
					if (wallpaperReshadeTimer !== null) clearTimeout(wallpaperReshadeTimer);
					wallpaperReshadeTimer = setTimeout(() => {
						wallpaperReshadeTimer = null;
						applyWallpaper2(ctx, ctx.theme.getTheme());
						_applyingWallpaper = true;
						try { applyModalOverlay(ctx); } finally { _applyingWallpaper = false; }
					}, 0);
				} else if (wallpaperBackgroundCss() === null && !_applyingWallpaper) {
					// No wash live: still re-resolve, deferred like the reshade above so
					// a later-registered presenter never re-applies the outer (pre-
					// override) snapshot after ours.
					if (popupReshadeTimer !== null) clearTimeout(popupReshadeTimer);
					popupReshadeTimer = setTimeout(() => {
						popupReshadeTimer = null;
						_applyingWallpaper = true;
						try { applyModalOverlay(ctx); } finally { _applyingWallpaper = false; }
					}, 0);
				}
			};
			ctx.on("theme/change", syncSkin);
			ctx.effect(() => () => {
				if (wallpaperReshadeTimer !== null) clearTimeout(wallpaperReshadeTimer);
				if (popupReshadeTimer !== null) clearTimeout(popupReshadeTimer);
			}, "dsh-dream-skin: deferred wallpaper re-shade");
			// Keep the Accent row's base color (the active theme's brand color) in
			// sync when the skin/scheme changes — otherwise a row with no custom
			// accent keeps showing the PREVIOUS skin's brand color until remount.
			ctx.on("theme/change", (snapshot) => {
				accentBound?.sync(
					readAccent() || DEFAULT_ACCENT,
					resolveAccent(snapshot) || DEFAULT_ACCENT,
					++accentRevision
				);
			});

			ctx.effect(() => ctx.locale.register(SETTINGS_NS, {
				zh,
				en,
				ja,
				ko,
				es,
				fr,
				de,
				ru
			}), "dsh-dream-skin: settings row dictionaries");

			// Bound translator for non-React code paths (import/remove alerts), so
			// user-facing messages follow the active locale instead of hardcoded text.
			// Fall back to an identity translator when the locale service has no
			// bind() (or registered dictionaries arrive later) — alerts must never
			// take the whole settings section down.
			const localeT = typeof ctx.locale?.bind === "function"
				? ctx.locale.bind(SETTINGS_NS)
				: (key) => key;

			const skinInjected = (actions) => {
				skinBound = actions;
				syncSkin(ctx.theme.getTheme());
				return {
					setSkin: (id) => {
						// Persist first: theme/change is synchronous. Wallpaper re-shading
						// must see the new selection (and Default must already have cleared
						// the old skin) while that event is being handled.
						writeSavedSkin(id);
						ctx.theme.setTheme(id);
						// Deterministically push the new preference into the slot store AND
						// re-shade the wallpaper so the selected card follows immediately,
						// independent of theme/change emission timing.
						syncSkinWith(id);
						// Every skin carries its own matching diffused-glow background.
						// When the wallpaper "follows the skin" (either it's already the
						// built-in glow, or the user has not set a custom wallpaper yet),
						// swapping skins swaps the background to the new skin's gradient.
						// A user-set custom wallpaper is never clobbered.
						const gradient = wallpapersSuggestionsFor(id);
						if (gradient && (followsSkin() || !userSetWallpaper())) {
							setWallpaperKind(ctx, "gradient", gradient);
							writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "1");
						}
						// Each skin ships its own wash / glass / dialog numbers.
						// Retune only the ones the user has not made their own,
						// then repaint: the new numbers are invisible until the
						// wallpaper, the glass blur, the composer fill and the
						// dialog fill are all re-published.
						applySkinDefaults(id);
						applyWallpaper2(ctx);
						applyMaterialBlur();
						applyComposerOpacity();
						applyModalOpacity();
						syncWallpaper();
						syncGlass();
					}
				};
			};
			// Register our own settings section. It appears in the settings left-nav
			// and hosts all skin features (skin, accent, wallpaper, framing, packs).
			//
			// The label is a FUNCTION, the way every first-party host section registers
			// its own (they write `label: () => <bound translator>("nav")` — measured in dsh-client-ui-{account,models,
			// plugins} and dsh-agent-preset on the installed 0.2.1-rc.5): the host renders
			// slot labels verbatim (`resolveSlotLabel` is call-or-return, with no
			// translation pass), so a static Chinese string put Chinese text in the nav of
			// an English host. The fallback is the string this plugin shipped before — with
			// no locale service, or a dictionary that has not landed yet, the row still has
			// to read as ours rather than empty or key-shaped.
			// The eight values live in the dictionaries; `tests/client.settings_ui.test.cjs`
			// pins them against this fallback and against the nav-icon hook, which has to
			// recognise all eight.
			const NAV_FALLBACK = "个性化皮肤";
			const sectionNavLabel = () => {
				try {
					const text = localeT("settings.nav");
					// `localeT` degrades to an identity translator, and an untranslated
					// lookup answers with the key itself; either way the row must still
					// read as ours, not as `settings.nav`.
					return typeof text === "string" && text !== "" && text !== "settings.nav" ? text : NAV_FALLBACK;
				} catch {
					return NAV_FALLBACK;
				}
			};
			ctx.slots.inject("auriga.appearance.body", () => ctx.slots.register({
				name: "auriga.appearance.body",
				id: "auriga-appearance",
				order: 10,
				label: sectionNavLabel,
				locale: SETTINGS_NS,
				children: { "settings.dreamSkin.item": {
					kind: "list",
					scope: "root"
				} }
			}, DreamSkinSection));

			// W5: the item rows are ordered so that one ZONE's blocks are adjacent,
			// and the section reads top to bottom as the design's four zones:
			//   主题与配色  20 skin    25 accent
			//   玻璃效果    30 glass   (its block title IS the zone title)
			//   背景与壁纸  35 wallpaper  40 advanced
			//   导入与导出  45 packs
			// 50 modal stays a THIN registration that renders nothing: the slider it
			// keeps bound lives in the glass zone, and the id is addressed by name
			// from the smoke gate, the wash flip and several storage cases, so it
			// may not leave the id set just because it draws no row.
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "auriga-appearance",
				order: 20,
				store: skinStore,
				locale: SETTINGS_NS,
				inject: skinInjected
			}, SkinRow));

			/**
			 * A locally picked image IS a wallpaper of the image kind (W8). The file picker moved into the
			 * background zone's body row, so the action travels with it — ONE implementation behind both
			 * bags, same name and same meaning as before (the smoke and storage cases still call it through
			 * the dream-skin-wallpaper bag).
			 */
			const applyPickedImage = (url) => {
				// A locally picked image switches the wallpaper back to the image
				// kind — otherwise a previously set gradient/URL would keep
				// winning in wallpaperBackgroundCss() and the preview would lie.
				writeStorage(WALLPAPER_KIND_KEY, "image");
				const previousImage = readWallpaper();
				writeStorage(WALLPAPER_KEY, url);
				// A user-picked image is a custom wallpaper: it no longer follows
				// the skin, so switching skins must not swap it away.
				writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
				pushWallpaperHistory("image", url);
				if (previousImage !== url) resetWallpaperFraming();
				applyWallpaper2(ctx);
				syncWallpaper();
				// `syncAdvWallpaper` is declared below (a const closure). The first
				// call happens after user interaction — long after the declaration
				// has been evaluated — so this forward reference never crosses the
				// TDZ; it is a forward reference by need, not an accident.
				syncAdvWallpaper();
			};
			const wallpaperInjected = (actions) => {
				wallpaperBound = actions;
				syncWallpaper();
				return {
					setWallpaper: applyPickedImage,
					setWallpaperUrl: (url) => {
						setWallpaperKind(ctx, "url", url && url.length > 4 ? url : null);
						writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
						syncAdvWallpaper();
					},
					setWallpaperGradient: (gradient) => {
						setWallpaperKind(ctx, "gradient", gradient && gradient.length > 4 ? gradient : null);
						writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
						syncAdvWallpaper();
					},
					setWallpaperKind,
					setOpacity: (percent) => {
						const value = Math.min(1, Math.max(0, percent / 100));
						writeStorage(WALLPAPER_OPACITY_KEY, String(value));
						// A slider move is a fine-tune WITHIN the chosen material —
						// same rule as GlassRow: the material chips stay put.
						applyWallpaper2(ctx);
						syncWallpaper();
					},
					setSidebarOpacity: (percent) => {
						writeSidebarOpacityForSlider(percent);
						applyWallpaper2(ctx);
						syncWallpaper();
					},
					setSidebarLink: (linked) => {
						writeStorage(SIDEBAR_LINK_KEY, linked ? "1" : "0");
						applyWallpaper2(ctx);
						syncWallpaper();
					},
					setBlur: (px) => {
						const value = Math.min(60, Math.max(0, px));
						writeStorage(WALLPAPER_BLUR_KEY, String(value));
						applyWallpaper2(ctx);
						// Keep the glass surfaces in step with the wallpaper slider
						// (the blur key feeds the wallpaper filter AND GLASS_BLUR_VAR
						// via applyMaterialBlur — refresh it so both stay live).
						applyMaterialBlur();
						syncWallpaper();
					},
					setAutodim: (on) => {
						writeWallpaperAutodim(!!on);
						applyWallpaper2(ctx);
						syncWallpaper();
					},
					applyFromHistory: (kind, value) => {
						if (!applyWallpaperFromHistory(ctx, kind, value)) syncWallpaper();
						syncAdvWallpaper();
					},
					clearWallpaper: () => {
						removeWallpaper(ctx);
						syncAdvWallpaper();
					}
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-wallpaper",
				order: 35,
				store: wallpaperStore,
				locale: SETTINGS_NS,
				inject: wallpaperInjected
			}, WallpaperRow));

			// P0: advanced wallpaper row (kind url / gradient / autodim).
			const advWallpaperStore = createAdvancedWallpaperStore();
			let advWallpaperBound;
			let advWallpaperRevision = 0;
			const syncAdvWallpaper = () => {
				advWallpaperBound?.sync(
					readWallpaperKind(),
					readWallpaperUrl(),
					readWallpaperGradient(),
					readWallpaperAutodim(),
					readWallpaperRefreshConfig().on,
					readWallpaperRefreshConfig().hours,
					readWallpaperFit(),
					readWallpaperRotationView(),
					readWallpaperPosX(),
					readWallpaperPosY(),
					readWallpaperZoom(),
					readWallpaper() !== null,
					readPerformanceMode(),
					++advWallpaperRevision
				);
			};
			// W12: the host's directory service. `ctx.get` needs no `inject` entry and returns
			// undefined when nothing provides it, so a bare host degrades (the picker says so
			// in its own line) instead of holding this plugin's fiber open.
			const uiWorkspaceService = () => {
				try {
					return ctx.get("uiWorkspace") || null;
				} catch {
					return null;
				}
			};
			const advWallpaperInjected = (actions) => {
				advWallpaperBound = actions;
				syncAdvWallpaper();
				// Scheduled refresh (issue #45) is owned by the module-scope
				// scheduler (see startWallpaperRefreshScheduler) so it survives a
				// closed settings panel; these actions only (re)arm it.
				return {
					setKind: (kind) => {
						if (kind !== "image" && kind !== "url" && kind !== "gradient") return;
						writeStorage(WALLPAPER_KIND_KEY, kind);
						applyWallpaper2(ctx);
						syncAdvWallpaper();
						startWallpaperRefreshScheduler(ctx);
					},
					setUrl: (url) => {
						const raw = typeof url === "string" ? url.trim() : "";
						// Mis-click guard (R13): the URL box is uncontrolled (defaultValue),
						// so a stray "Apply" click sends "". Nothing to apply must change
						// NOTHING — not the stored URL, not the kind. This branch used to
						// write kind="url" with a null value when no URL was stored yet, and
						// the url kind paints nothing without a value. What the author
						// actually observed on his own machine was that end state: a blank
						// background, because the kind had been left on「图片链接」with an
						// empty box — not a wallpaper that got deleted. Clearing has its own
						// button (clearAll / "清除壁纸").
						if (raw === "" || raw.length <= 4) return;
						if (!isSafeWallpaperUrl(raw)) {
							announceNotice(localeT("bg2.urlInvalid"));
							return;
						}
						// Store the clean URL: any `t=<ms>` stamp (from this plugin
						// or a pasted link) is stripped so persisted state never
						// carries cache-busting noise (R6).
						const clean = stripWallpaperBust(raw);
						// Issue #61: an explicit "apply link" is a request to fetch that
						// link NOW. Without a fresh stamp the rendered CSS is byte-identical
						// to the previous one and the browser answers from cache, so
						// re-applying (e.g. a daily-wallpaper API that has just rolled over)
						// did nothing until a page reload. Bumping `lastFiredAt` also
						// re-phases the schedule, which is the honest reading: we just
						// fetched, so the next automatic one is a full interval away.
						// ORDER MATTERS: `setWallpaperKind` is what paints, and the paint
						// reads `lastFiredAt` to decide the cache-buster — stamping after it
						// would leave the click rendering the very request the cache already
						// holds (the shape of the original bug, caught by the smoke test).
						const prev = readWallpaperRefreshConfig();
						const stamp = Math.round(Date.now());
						writeWallpaperRefreshConfig({ on: prev.on, hours: prev.hours, lastFiredAt: stamp });
						// A link the user just chose stays for a full rotation interval; the
						// key is only touched when rotation is actually on, so a user who never
						// used rotation never gets the key.
						if (readWallpaperRotationConfig().on) writeWallpaperRotationConfig({ lastRotatedAt: stamp });
						setWallpaperKind(ctx, "url", clean);
						writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
						syncAdvWallpaper();
						startWallpaperRefreshScheduler(ctx);
						// Best-effort preload check: a dead link gets a one-shot
						// notice instead of silently showing nothing. Probe the exact
						// URL that will render (same rule as the scheduler, review P3).
						const probe = new Image();
						probe.onerror = () => { announceNotice(localeT("bg2.urlLoadFailed")); };
						probe.src = stampedWallpaperUrl(clean, stamp);
					},
					setGradient: (gradient) => {
						setWallpaperKind(ctx, "gradient", gradient && gradient.length > 4 ? gradient : null);
						writeStorage(WALLPAPER_FOLLOWS_SKIN_KEY, "0");
						syncAdvWallpaper();
					},
					// W8: the local file picker lives on this row, so its action does too — same
					// implementation as the image row's bag (applyPickedImage), not a second one.
					setWallpaper: applyPickedImage,
					// W6a: the recent strip lives on this row now, so the entry action it
					// calls is the SAME one the image row has — one implementation behind
					// both bags (applyWallpaperFromHistory), same name and parameters.
					applyFromHistory: (kind, value) => {
						if (!applyWallpaperFromHistory(ctx, kind, value)) syncWallpaper();
						syncAdvWallpaper();
					},
					setAutodim: (on) => {
						writeWallpaperAutodim(!!on);
						applyWallpaper2(ctx);
						syncAdvWallpaper();
					},
					setFit: (fit) => {
						// Whitelist before persisting: a hand-edited state file must not
						// be able to smuggle an arbitrary CSS value into background-size.
						if (!WALLPAPER_FIT_VALUES.includes(fit)) return;
						const fitChanged = readWallpaperFit() !== fit;
						writeStorage(WALLPAPER_FIT_KEY, fit);
						if (fitChanged) resetWallpaperFraming();
						applyWallpaper2(ctx);
						syncAdvWallpaper();
					},
					setFrameX: (value) => {
						writeStorage(WALLPAPER_POS_X_KEY, String(clampInteger(value, WALLPAPER_POS_MIN, WALLPAPER_POS_MAX, DEFAULT_WALLPAPER_POS)));
						applyWallpaperFrame(ctx);
						syncAdvWallpaper();
					},
					setFrameY: (value) => {
						writeStorage(WALLPAPER_POS_Y_KEY, String(clampInteger(value, WALLPAPER_POS_MIN, WALLPAPER_POS_MAX, DEFAULT_WALLPAPER_POS)));
						applyWallpaperFrame(ctx);
						syncAdvWallpaper();
					},
					setFrameZoom: (value) => {
						writeStorage(WALLPAPER_ZOOM_KEY, String(clampInteger(value, WALLPAPER_ZOOM_MIN, WALLPAPER_ZOOM_MAX, DEFAULT_WALLPAPER_ZOOM)));
						applyWallpaperFrame(ctx);
						syncAdvWallpaper();
					},
					resetFrame: () => {
						resetWallpaperFraming();
						applyWallpaperFrame(ctx);
						syncAdvWallpaper();
					},
					setRefresh: (on, hours) => {
						const cfg = readWallpaperRefreshConfig();
						const hoursNext = Number.isFinite(Number(hours)) ? Number(hours) : cfg.hours;
						// Validate BEFORE persisting (third-party review T2): the alert
						// used to fire after the config was already written, so a refused
						// toggle still landed as `on:1` in storage.
						if (on && readWallpaperKind() !== "url") {
							// Nothing to refresh yet — the user must pick a URL kind first.
							announceNotice(localeT("bg2.refreshUrlOnly"));
							syncAdvWallpaper();
							return;
						}
						writeWallpaperRefreshConfig({ on: !!on, hours: hoursNext });
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
					},
					setRotation: async (on) => {
						const cfg = readWallpaperRotationConfig();
						if (on) {
							// Validate BEFORE persisting (same rule as setRefresh): a refused
							// toggle must not land as `on` in storage. Every refusal answers with the
							// reason key, because the row prints it in place of the dismissed alert.
							if (readWallpaperKind() !== "url") {
								announceNotice(localeT("bg2.rotationUrlOnly"));
								syncAdvWallpaper();
								return { ok: false, reason: "bg2.rotationUrlOnly" };
							}
							if (cfg.source === "folder") {
								// The folder is checked by asking the host, which is asynchronous;
								// the links path below has no await, so it still writes at once.
								if (readWallpaperFolder() === null) {
									announceNotice(localeT("bg2.rotationFolderUnset"));
									syncAdvWallpaper();
									return { ok: false, reason: "bg2.rotationFolderUnset" };
								}
								const answer = await fetchFolderList();
								if (answer.error) {
									const reason = FOLDER_ERROR_KEYS[answer.error] || FOLDER_ERROR_KEYS["host-unreachable"];
									announceNotice(localeT(reason));
									syncAdvWallpaper();
									return { ok: false, reason };
								}
								if (answer.files.length < ROTATION_MIN_URLS) {
									announceNotice(localeT("bg2.rotationNeedTwo"));
									syncAdvWallpaper();
									return { ok: false, reason: "bg2.rotationNeedTwo" };
								}
							} else if (cfg.urls.length < ROTATION_MIN_URLS) {
								announceNotice(localeT("bg2.rotationNeedTwo"));
								syncAdvWallpaper();
								return { ok: false, reason: "bg2.rotationNeedTwo" };
							}
							// Enabling starts a fresh interval: the user is looking at a
							// wallpaper they can see, and an old stamp must not fire at once.
							writeWallpaperRotationConfig({ on: true, lastRotatedAt: Math.round(Date.now()) });
						} else if (cfg.on) {
							writeWallpaperRotationConfig({ on: false });
						}
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
						return { ok: true };
					},
					setRotationList: (text) => {
						const raw = typeof text === "string" ? text : "";
						// Mis-click guard (R13): saving an empty box changes nothing.
						if (raw.trim() === "") return;
						const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
						const urls = normalizeRotationUrls(lines);
						const refused = lines.filter((line) => !isRotationUrl(stripWallpaperBust(line))).length;
						if (urls.length === 0) {
							announceNotice(localeT("bg2.rotationNoValid"));
							syncAdvWallpaper();
							return;
						}
						if (refused > 0) {
							announceNotice(localeT("bg2.rotationDropped", { n: String(refused) }));
						}
						const cfg = readWallpaperRotationConfig();
						// `on` implies at least two entries: a shorter list switches it off.
						const stillOn = cfg.on && urls.length >= ROTATION_MIN_URLS;
						writeWallpaperRotationConfig({ urls, on: stillOn });
						if (cfg.on && !stillOn) {
							announceNotice(localeT("bg2.rotationNeedTwo"));
						}
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
					},
					setRotationSource: (source) => {
						if (!ROTATION_SOURCES.includes(source)) return;
						const cfg = readWallpaperRotationConfig();
						if (cfg.source === source) return;
						// A new source is a new pool that has not been checked yet, so the
						// schedule goes off and has to be switched on again (which checks it).
						writeWallpaperRotationConfig({ source, on: false });
						if (source === "folder" && readWallpaperFolder() !== null) fetchFolderList();
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
					},
					setRotationFolder: async (text) => {
						const raw = typeof text === "string" ? text.trim() : "";
						// Mis-click guard (R13): saving an empty box changes nothing.
						if (raw === "") return null;
						if (raw.length > FOLDER_PATH_MAX_LENGTH || /[\u0000-\u001f]/.test(raw)) {
							announceNotice(localeT("bg2.rotationFolderInvalid"));
							return null;
						}
						// The route reads the folder from the settings, never from a request, so the write
						// has to land first and the listing is what judges it. A refused path is KEPT and
						// reported (the row shows what the user typed next to the reason); restoring the old
						// folder instead would make the box they just filled in vanish without a word.
						writeStorage(WALLPAPER_FOLDER_KEY, raw);
						const answer = await fetchFolderList();
						const cfg = readWallpaperRotationConfig();
						// `on` implies a usable pool: a folder that cannot supply two images switches it off.
						if (cfg.on && cfg.source === "folder" && (answer.error || answer.files.length < ROTATION_MIN_URLS)) {
							writeWallpaperRotationConfig({ on: false });
							announceNotice(localeT(answer.error ? (FOLDER_ERROR_KEYS[answer.error] || FOLDER_ERROR_KEYS["host-unreachable"]) : "bg2.rotationNeedTwo"));
						}
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
						return answer;
					},
					// m00460 + m00556 (user): the folder button asks DSH for the dialog, through the
					// same uiWorkspace.pickDirectory() the host calls for 新增工作空间. The plugin used
					// to raise its OWN dialog from its host half, and that copy failed twice over: on a
					// desktop the window opened BEHIND the browser, so the button read as dead while the
					// request sat open for its ten-minute budget (measured 2026-10-29), and on WSL a
					// stock image has neither zenity nor kdialog, so the path could only ever fail.
					// One owner for that dialog — DSH's — and no fallback of ours: the service either
					// exists and answers, or the row says this build has no picker.
					pickFolder: async () => {
						const service = uiWorkspaceService();
						if (service === null || typeof service.pickDirectory !== "function") return { unavailable: true };
						try {
							const picked = await service.pickDirectory();
							if (typeof picked !== "string" || picked === "") return { cancelled: true };
							return { path: picked };
						} catch {
							return { unavailable: true };
						}
					},
					// Deleting the folder row is deleting the folder SETTING, never the background
					// form: the key goes away and the listing forgets its old answer. The switch
					// used to go off here as well, and that was the whole of m02127 — the form is
					// DERIVED from `rotation.on` (wallpaperFormOf), so turning it off dropped the
					// row back to 固定图片 · 图片链接 the moment the last folder went, which is
					// exactly the screen a user needs in order to point the slideshow at the next
					// folder. An armed slideshow with no folder is already inert —
					// runScheduledWallpaperRotation refuses it before it lists anything — and the
					// row's own branch shows 还没有添加文件夹 beside the button that fixes it.
					clearRotationFolder: () => {
						writeStorage(WALLPAPER_FOLDER_KEY, null);
						fetchFolderList();
						startWallpaperRefreshScheduler(ctx);
						syncAdvWallpaper();
					},
					setRotationMode: (mode) => {
						if (!ROTATION_MODES.includes(mode)) return;
						writeWallpaperRotationConfig({ mode });
						syncAdvWallpaper();
					},
					setRotationMinutes: (minutes) => {
						writeWallpaperRotationConfig({ minutes: clampRotationMinutes(minutes) });
						syncAdvWallpaper();
					},
					rotateNow: async () => {
						if (readWallpaperKind() !== "url") {
							announceNotice(localeT("bg2.rotationUrlOnly"));
							return;
						}
						const cfg = readWallpaperRotationConfig();
						if (cfg.source === "folder") {
							if (readWallpaperFolder() === null) {
								announceNotice(localeT("bg2.rotationFolderUnset"));
								return;
							}
							const answer = await fetchFolderList();
							if (answer.error || answer.files.length < ROTATION_MIN_URLS) {
								announceNotice(localeT(answer.error ? (FOLDER_ERROR_KEYS[answer.error] || FOLDER_ERROR_KEYS["host-unreachable"]) : "bg2.rotationNeedTwo"));
								return;
							}
						} else if (cfg.urls.length < ROTATION_MIN_URLS) {
							announceNotice(localeT("bg2.rotationNeedTwo"));
							return;
						}
						runScheduledWallpaperRotation(ctx, true);
					},
					clearAll: () => {
						removeWallpaper(ctx);
						stopWallpaperRefreshScheduler();
						// The list is the user's own typing, so clearing the wallpaper keeps it;
						// what must not survive is the schedule and its phase, or a NEW wallpaper
						// would inherit the old one's countdown (the T3 rule, below).
						if (readStorage(WALLPAPER_ROTATION_KEY) !== null) writeWallpaperRotationConfig({ on: false, lastRotatedAt: 0 });
						// "Clear wallpaper" returns the whole feature to its default
						// state: dropping the stored config (rather than writing a
						// default one) also sidesteps the writer's "keep previous
						// lastFiredAt" rule, so a NEW wallpaper can never inherit the
						// deleted one's phase and fire immediately (third-party T3).
						writeStorage(WALLPAPER_REFRESH_KEY, null);
						syncAdvWallpaper();
					}
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-wallpaper-advanced",
				order: 40,
				store: advWallpaperStore,
				locale: SETTINGS_NS,
				inject: advWallpaperInjected
			}, WallpaperAdvancedRow));

			// Glass-effect row (统一「玻璃效果」组): material presets + every
			// opacity/blur slider in ONE group so the translucency controls are
			// never scattered across the section (cognitive-cost review).
			const glassStore = createGlassStore();
			let glassBound;
			let glassRevision = 0;
			const syncGlass = () => {
				glassBound?.sync(
					readWallpaperOpacity(),
					readWallpaperBlur(),
					readSidebarOpacity(),
					readComposerOpacity(),
					readModalOpacity(),
					readMaterialPreset(),
					++glassRevision,
					readPerformanceMode(),
					!isPerformanceExplicit()
				);
			};
			/**
			 * Repaint everything the low-power switch owns, in one frame: the CSS
			 * switch, the menu floor, the wallpaper's blur and the row's controls.
			 * Three callers need exactly this (the checkbox, the "back to automatic"
			 * action, and the OS preference flipping while the page is open), and a
			 * half-list is how issue #115 shipped — the toggle moved the attribute and
			 * left the popup token layer on its old fill until the next reload.
			 */
			const rerenderLowPower = () => {
				applyPerformanceMode();
				applyModalOverlay(ctx);
				applyWallpaper2(ctx);
				syncGlass();
			};
			const modalOpacityStore = createModalOpacityStore();
			let modalOpacityBound;
			let modalOpacityRevision = 0;
			const setSharedModalOpacity = (percent) => {
				const clamped = writeModalOpacity(percent / 100);
				applyModalOpacity();
				applyModalOverlay(ctx);
				modalOpacityBound?.sync(clamped, ++modalOpacityRevision);
				syncGlass();
			};
			const glassInjected = (actions) => {
				glassBound = actions;
				syncGlass();
				return {
					setMaterialPreset: (id) => {
						const preset = MATERIAL_PRESETS.find((p) => p.id === id);
						if (!preset) return;
						// Round-5 semantics (user decision): the material chip is a PURE
						// STYLE switch — it only changes the material character (the
						// glass look / blur character). It must NEVER touch the slider
						// numbers: whatever the user tuned stays until they tune it.
						// The blur knob owns the blur; the material just applies its
						// character on top (applyMaterialBlur reads the slider value).
						writeMaterialPreset(id);
						applyMaterialBlur();
						// Issue #67 follow-up: the published composer fill weight is
						// material-remapped now, so re-publish it when the material
						// identity changes. Slider numbers stay put (round-5
						// semantics — the chip never touches them).
						applyComposerOpacity();
						syncGlass();
					},
					setPerformance: (on) => {
						// Pin the choice: a stored "1"/"0" outranks the OS preference until
						// the row hands it back (setPerformanceAuto).
						writeStorage(PERFORMANCE_KEY, on ? "1" : "0");
						rerenderLowPower();
					},
					setPerformanceAuto: () => {
						// Drop the key rather than writing a third sentinel value: the
						// automatic state is the absence of a pinned choice, which is also
						// what a fresh install and an older build's file look like, so no
						// migration and no new value shape in the durable map.
						writeStorage(PERFORMANCE_KEY, null);
						rerenderLowPower();
					},
					setOpacity: (percent) => {
						const value = Math.min(1, Math.max(0, percent / 100));
						writeStorage(WALLPAPER_OPACITY_KEY, String(value));
						// A slider move is a fine-tune WITHIN the chosen material — the
						// material chips stay put (frosted remains frosted); only the
						// numbers drift. Two materials, no third "clear" state.
						applyWallpaper2(ctx);
						syncWallpaper();
						syncGlass();
					},
					setBlur: (px) => {
						const value = Math.min(60, Math.max(0, px));
						writeStorage(WALLPAPER_BLUR_KEY, String(value));
						applyWallpaper2(ctx);
						// Blur also feeds the live glass blur (composer / popups).
						applyMaterialBlur();
						syncWallpaper();
						syncGlass();
					},
					setSidebarOpacity: (percent) => {
						writeSidebarOpacityForSlider(percent);
						applyWallpaper2(ctx);
						syncWallpaper();
						syncGlass();
					},
					setSidebarLink: (linked) => {
						writeStorage(SIDEBAR_LINK_KEY, linked ? "1" : "0");
						applyWallpaper2(ctx);
						syncWallpaper();
						syncGlass();
					},
					setComposerOpacity: (percent) => {
						writeComposerOpacity(percent / 100);
						applyComposerOpacity();
						syncGlass();
					},
					setModalOpacity: setSharedModalOpacity
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-glass",
				order: 30,
				store: glassStore,
				locale: SETTINGS_NS,
				inject: glassInjected
			}, GlassRow));

			// Popup / option-card fill opacity row (legacy slot): the slider lives in
			// the glass row above; this keeps the modal store binding alive so the
			// shared setModalOpacity action can refresh it without remounting.
			const syncModalOpacity = () => {
				modalOpacityBound?.sync(readModalOpacity(), ++modalOpacityRevision);
			};
			// Issue #100: the wash, not the slider, decides whether the readability floor
			// is clamping this channel — so adding or removing a wallpaper has to re-render
			// the row. Both rows are otherwise only synced by their own actions, which means
			// a wallpaper cleared from the Wallpaper row would leave the 弹窗滑杆 still
			// claiming the floor applies.
			const washFlipHook = () => { syncGlass(); syncModalOpacity(); };
			onWashFlip = washFlipHook;
			// Clear only if the hook is still OURS: a re-`apply()` replaces it with the new
			// generation's closures, and an old generation tearing down afterwards must not
			// disarm the live one (the same identity discipline the nav hook uses).
			ctx.effect(() => () => { if (onWashFlip === washFlipHook) onWashFlip = null; }, "dsh-dream-skin: wash-flip hook");
			// Issue #110 follow-up: "automatic" reads the OS reduce-transparency
			// preference, and that preference can change while the page is open. The
			// listener is declared HERE, in this fiber's own scope, and disposed by
			// this fiber's effect — not at module scope: a retired generation must not
			// keep re-rendering the live one's tokens (same identity discipline as the
			// hook above, and the reason the timers in the sticky-restore effect sit
			// outside the page-owner guard).
			const perfMql = reducedTransparencyQuery();
			if (perfMql !== null && typeof perfMql.addEventListener === "function") {
				const perfHandler = () => {
					// Only while the choice is automatic. A pinned checkbox outranks the
					// OS, and an OS flip must not silently revoke what the user set.
					if (isPerformanceExplicit()) return;
					rerenderLowPower();
				};
				try {
					perfMql.addEventListener("change", perfHandler);
					ctx.effect(() => () => {
						if (typeof perfMql.removeEventListener === "function") {
							try { perfMql.removeEventListener("change", perfHandler); } catch {}
						}
					}, "dsh-dream-skin: reduce-transparency watch");
				} catch {
					// An engine that knows the media feature but not the listener API still
					// gets the boot-time resolution (readPerformanceMode above); this
					// subscription is only the live half.
				}
			}
			const modalOpacityInjected = (actions) => {
				modalOpacityBound = actions;
				syncModalOpacity();
				return {
					// Legacy action kept for compatibility (older tests / external
					// callers): forwards to the same shared logic the glass row uses,
					// INCLUDING the glass-store sync so both sliders stay in step.
					setOpacity: setSharedModalOpacity
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-modal-opacity",
				order: 50,
				store: modalOpacityStore,
				locale: SETTINGS_NS,
				inject: modalOpacityInjected
			}, () => null));

			// P0: per-user accent override row.
			const accentStore = createAccentStore();
			let accentBound;
			let accentRevision = 0;
			// One place that pushes the CURRENT stored accent into the row's store: the
			// theme/change listener does this on a switch, and a reset needs it because
			// clearing the accent key while the skin already IS the factory one fires no
			// theme event at all.
			const syncAccent = () => accentBound?.sync(
				readAccent() || DEFAULT_ACCENT,
				resolveAccent(ctx.theme.getTheme()) || DEFAULT_ACCENT,
				++accentRevision
			);
			const accentInjected = (actions) => {
				accentBound = actions;
				const base = resolveAccent(ctx.theme.getTheme()) || DEFAULT_ACCENT;
				// First sync must pass the store guard (`revision <= d.revision` rejects
				// when init revision is -1), so use the same monotonic counter as the
				// user actions — otherwise a saved accent never reaches the row UI on reload.
				accentBound?.sync(readAccent() || DEFAULT_ACCENT, base, ++accentRevision);
				return {
					setAccent: (value) => {
						const applied = setAccent(ctx, value === DEFAULT_ACCENT ? null : value);
						accentBound?.sync(
							applied || DEFAULT_ACCENT,
							resolveAccent(ctx.theme.getTheme()) || DEFAULT_ACCENT,
							++accentRevision
						);
					},
					clearAccent: () => {
						setAccent(ctx, null);
						accentBound?.sync(
							DEFAULT_ACCENT,
							resolveAccent(ctx.theme.getTheme()) || DEFAULT_ACCENT,
							++accentRevision
						);
					}
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-accent",
				order: 25,
				store: accentStore,
				locale: SETTINGS_NS,
				inject: accentInjected
			}, AccentRow));

			// P0: theme-pack library + favorites + surprise-me row.
			const packStore = createPackStore();
			let packBound;
			let packRevision = 0;
			const syncPack = () => {
				const current = ctx.theme.getTheme().preference;
				// Carry a name lookup so the pack library renders manifest.name instead
				// of the raw `dream-pack:` id on each card.
				const names = {};
				for (const p of importedPacks) if (p && p.id) names[p.id] = p.manifest?.name || p.id;
				packBound?.sync(importedPacks.map((p) => p.id), names, readFavorites(), current, wallpapersSuggestionsFor(current), ++packRevision);
			};
			const refreshSurprise = () => {
				const id = randomThemeId(ctx.theme.getTheme().preference);
				if (id !== null) {
					ctx.theme.setTheme(id);
					writeSavedSkin(id);
				}
				syncPack();
				syncSkin(ctx.theme.getTheme());
			};
			const packInjected = (actions) => {
				packBound = actions;
				syncPack();
				return {
					applyId: (id) => {
						ctx.theme.setTheme(id);
						writeSavedSkin(id);
						syncPack();
						syncSkin(ctx.theme.getTheme());
					},
					toggleFavorite: (id) => {
						toggleFavorite(id);
						syncPack();
					},
					removePack: (id) => {
						const name = unimportPack(ctx, id);
						syncPack();
						syncSkin(ctx.theme.getTheme());
						if (name) { announceNotice(localeT("packs.removed", { name })); }
					},
					surprise: refreshSurprise,
					/**
					 * 恢复出厂 (11.4.0): the row arms the click, so this runs only on the
					 * confirm. Afterwards every store that reads from storage has to be
					 * re-synced by hand — `restorePersistedState` repaints the PAGE, but a
					 * row fed only by user actions or theme events would keep showing the
					 * value the user just undid.
					 */
					resetFactory: () => {
						// Blue-team-fix B4: two promises, two guards. The WRITE phase is what this
						// button promises, so if it throws we say nothing — "restored" over
						// half-restored storage would be the lie. The repaint (boot's own
						// `restorePersistedState`, then every row store only user actions feed) is
						// guarded as one block, and a throw there is logged, not announced-away:
						// the storage IS on factory values, a stale row is one interaction behind.
						// No "reset failed" copy: eight dictionary strings, and the file is at its
						// declared ceiling.
						let skinId = null;
						try { skinId = resetSettingsToFactory(); }
						catch (err) { try { console.warn("[dsh-dream-skin] factory reset stopped partway", err); } catch {} }
						if (skinId === null) return null;
						try {
							restorePersistedState(ctx);
							syncSkin(ctx.theme.getTheme());
							syncAccent();
							syncAdvWallpaper();
							syncGlass();
							syncModalOpacity();
							syncPack();
							syncWallpaper();
							publishStatus();
						} catch (err) {
							try { console.warn("[dsh-dream-skin] factory reset repainted partially", err); } catch {}
						}
						// Named, not coded: the row removes a card by `manifest.name`, so reporting
						// the raw `nebula` was the one message no table translated (B5).
						try { announceNotice(localeT("packs.resetDone", { skin: localeT("skin." + skinId) })); } catch {}
						return skinId;
					}
				};
			};
			ctx.slots.inject("settings.dreamSkin.item", () => ctx.slots.register({
				name: "settings.dreamSkin.item",
				id: "dream-skin-packs",
				order: 45,
				store: packStore,
				locale: SETTINGS_NS,
				inject: packInjected
			}, PacksRow));

			// Wire the shared "import a file" handler exposed to PacksRow via a
			// small module-level hook (the file input lives in the row component).
			packsImportHandler = (_ignoredCtx, data) => {
				const validate = (typeof data === "object" && data !== null) ? validatePack(data) : { ok: false, errors: ["invalid JSON or empty pack"] };
				if (!validate.ok) {
					announceNotice(localeT("packs.rejected", { errors: (validate.errors || []).join("\n") }));
					return { ok: false };
				}
				// A manifest whose id is a BUILT-IN skin (typical source: our own
				// "导出主题包文件" for a built-in skin) must NOT be imported as a
				// frozen dream-pack:<id> copy — same rule as the hash path. The
				// skin is already registered locally: just select it.
				if (validate.manifest && SKINS.some((skin) => skin.id === validate.manifest.id)) {
					const skinId = validate.manifest.id;
					// Switch OUTSIDE the try: a failed setTheme must not be reported
					// as a successful import (blue-team F2).
					let switched = false;
					try {
						if (ctx.theme.getTheme().preference !== skinId) ctx.theme.setTheme(skinId);
						writeSavedSkin(skinId);
						syncSkin(ctx.theme.getTheme());
						syncPack();
						switched = true;
					} catch {}
					announceNotice(localeT("packs.imported", { name: skinId }));
					return switched ? { ok: true, name: skinId } : { ok: false, error: "theme switch failed" };
				}
				const result = importPack(ctx, validate);
				try {
					if (!result.ok) announceNotice(localeT("packs.importFailed", { error: result.error }));
					else { syncPack(); announceNotice(localeT("packs.imported", { name: result.name })); }
				} catch {}
				return result;
			};
			packExporter = (id) => exportPackAsFile(ctx, id);
			packShare = (id) => packShareUrl(id);

			// Scheduled URL-wallpaper refresh (issue #45): armed from apply() so it
			// is independent of whether the settings panel is open (blue-team R5),
			// and torn down with the fiber on unmount / plugin re-apply.
			refreshNotify = () => { try { syncAdvWallpaper(); } catch {} };
			const myRefreshNotify = refreshNotify;
			const armedRefresh = startWallpaperRefreshScheduler(ctx);
			ctx.effect(() => () => {
				// B-A-01 (blue team 10.10.0): the tick, the `visibilitychange` listener and
				// `refreshNotify` are page-scope state that a newer `apply()` overwrites, so this
				// teardown works on the handles THIS apply created. Unguarded, a stale unload
				// cancelled the LIVE generation's 60s tick, detached its listener and pointed
				// `refreshNotify` at nothing — and issue #45's scheduled URL refresh stayed dead
				// until the next apply() re-armed it (the sheet would have been repainted by then;
				// a timer is not, so this one never announced itself as "the skin vanished").
				stopArmedRefreshScheduler(armedRefresh);
				if (refreshNotify === myRefreshNotify) refreshNotify = null;
			}, "dsh-dream-skin: wallpaper refresh scheduler");

			// Host-backed persistence: fetch the durable state ($DSH_HOME/
			// dream-skin.json) and re-apply it once it arrives, so the saved
			// skin / wallpaper / accent / packs survive the desktop app's
			// per-launch random port (which changes the origin and would
			// otherwise orphan the localStorage copy).
			onHostReady = myOnHostReady;
			loadFromHost(owner);
			// B-4: apply() ran to completion — only now may the snapshot say
			// "ready". The async host adoption re-publishes later and inherits
			// this flag (publishStatus merges, never retracts).
			applyCompleted = true;
			publishStatus();
		}
		//#endregion

		exports.SETTINGS_NS = SETTINGS_NS;
		exports.SKINS = SKINS;
		exports.DEFAULT_SKIN = DEFAULT_SKIN;
		// The factory-reset buckets, exported as DATA so the gate that asks "does the
		// reset reach every key this plugin owns" can answer it against the same table
		// the button uses, instead of a copy that can drift from it.
		exports.FACTORY_DEFAULTS = FACTORY_DEFAULTS;
		exports.FACTORY_RESET_ABSENT = FACTORY_RESET_ABSENT;
		exports.FACTORY_RESET_PARTIAL = FACTORY_RESET_PARTIAL;
		exports.FACTORY_RESET_KEEP = FACTORY_RESET_KEEP;
		exports.install = apply;
		exports.apply = function aurigaAppearanceNoop() {};
		exports.inject = [];
		exports.__aurigaAppearanceInject = inject;
		return module.exports;
	}
});

/* [调色板/绘画板 (Lucide palette classic)] settings nav 齿轮替换 — 与 dsh-memory/dsh-achievements 同款图标库方案 */
/* Blue-team B4: this IIFE sits OUTSIDE the loader's downgrade path — a throw
 * here would surface as "entries did not activate" and take down the web
 * shell. It is cosmetic, so ANY failure is swallowed: head/body may not exist
 * yet (script injected before <body> parses), MutationObserver may be
 * unavailable in stripped webviews. */
;(function () {
  try {
  var MARKER = "data-dsh-dream-skin-nav"
  var SHEET_ID = "dsh-dream-skin-nav-icon"
  var NAV_STATUS_KEY = "__DSH_DREAM_SKIN_NAV__"
  // T7 (adversarial review 10.5.0): the ONLY nav row this hook may paint is the
  // settings section THIS plugin registers — keyed by its FULL label string. Since
  // 11.3.0 that label is resolved per locale (`label: () => sectionNavLabel()`), so
  // the hook has to know every string the section can answer with. Substring/marker
  // games painted rows we never declared; see the matcher's own comment below for the
  // measured walk-ons. `tests/client.settings_ui.test.cjs` requires this list to equal
  // the eight `settings.nav` dictionary values — a copy that drifts is a row we stop
  // painting, or worse, a row we start painting that is not ours.
  var NAV_ROW_LABELS = [
    "个性化皮肤",
    "Theme / Appearance",
    "テーマ / 外観",
    "테마 / 외관",
    "Tema / Apariencia",
    "Thème / Apparence",
    "Theme / Aussehen",
    "Тема / Оформление"
  ]
  var mask = "%3Csvg%20xmlns%3D'http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg'%20width%3D'24'%20height%3D'24'%20viewBox%3D'0%200%2024%2024'%20fill%3D'none'%20stroke%3D'black'%20stroke-width%3D'2'%20stroke-linecap%3D'round'%20stroke-linejoin%3D'round'%3E%3Ccircle%20cx%3D%2213.5%22%20cy%3D%226.5%22%20r%3D%221.05%22%2F%3E%3Ccircle%20cx%3D%2217.5%22%20cy%3D%2210.5%22%20r%3D%221.05%22%2F%3E%3Ccircle%20cx%3D%228.5%22%20cy%3D%227.5%22%20r%3D%221.05%22%2F%3E%3Ccircle%20cx%3D%226.5%22%20cy%3D%2212.5%22%20r%3D%221.05%22%2F%3E%3Cpath%20d%3D'M12%202C6.5%202%202%206.5%202%2012s4.5%2010%2010%2010c.926%200%201.648-.746%201.648-1.688%200-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64%201.64%200%200%201%201.668-1.668h1.996c3.051%200%205.555-2.503%205.555-5.554C21.965%206.012%2017.461%202%2012%202z'%2F%3E%3C%2Fsvg%3E"
  var css = "[" + MARKER + "] > svg:first-child,[" + MARKER + "] > span:first-child:has(svg){display:none}" +
    "[" + MARKER + "]::before{content:\"\";flex:none;width:16px;height:16px;background:currentColor;" +
    "-webkit-mask:url(\"data:image/svg+xml," + mask + "\") center/contain no-repeat;" +
    "mask:url(\"data:image/svg+xml," + mask + "\") center/contain no-repeat}"
  // Idempotent + self-reporting (10.5.0 pre-release audit, hardened by the
  // blue-team pass). A bundle evaluated twice on a long-lived page used to append a
  // SECOND identical sheet and install a SECOND body observer (measured live: two
  // style#dsh-dream-skin-nav-icon nodes). The lock cannot live on the sheet node:
  // node-scoped flags broke in both directions — replace the node and the next copy
  // armed a second observer while `sheets` still read 1 (B3), and a copy that ran
  // before <body> existed claimed the flag WITHOUT arming anything, so the icon
  // stayed un-replaced for the rest of the page's life while the report looked
  // exactly like "settings panel closed" (B1). The lock is therefore the published
  // `armed` flag on the window-level report, and it is set only once an observer is
  // really installed — the owning copy watches document.body, so it keeps working
  // even when our sheet node gets replaced.
  var owned = false
  // T9 (adversarial review 10.5.0): teardown / re-arm control for the fiber.
  // `generation` is the identity of the copy currently claiming the hook —
  // arm(gen) stamps it (first line, before ANY early return), dispose(gen)
  // refuses to tear down unless the caller still holds it. That is what keeps
  // a hot reload's order B ("new copy applied first, old fiber unloads
  // second") from killing a live hook: the new generation's arm() call lands
  // on the surviving copy (through the published handles) and re-stamps it, so
  // the old copy's stale dispose no-ops. dclHandler/mo/sheetEl/markedEls are
  // the residue handles dispose needs; all page-scope, none exported.
  var generation = null
  var dclHandler = null
  var mo = null
  var sheetEl = null
  var markedEls = []
  function publishedState() {
    try { return window[NAV_STATUS_KEY] || null } catch { return null }
  }
  function report(dialogs, buttons, marked) {
    try {
      var sheets = 0
      try { sheets = document.querySelectorAll("style#" + SHEET_ID).length; } catch {}
      var snapshot = {
        sheets: sheets, dialogs: dialogs, buttons: buttons, marked: marked,
        // `armed` is what separates "this page has no hook" from "the panel is
        // simply closed"; the counts alone cannot tell those apart.
        armed: owned === true, checkedAt: Date.now()
      }
      // T9: the fiber lifecycle needs to dispose (unload) and re-arm (re-apply)
      // this page-scope hook. The control handles ride THIS published object as
      // NON-ENUMERABLE members: no fourth window global to spend, and
      // Object.keys(…) stays exactly the six counters above, so existing
      // consumers see no change. Both are function declarations below —
      // hoisted, so report() may run before their source position.
      Object.defineProperty(snapshot, "arm", { value: arm, enumerable: false, configurable: true })
      Object.defineProperty(snapshot, "dispose", { value: dispose, enumerable: false, configurable: true })
      window[NAV_STATUS_KEY] = snapshot
    } catch {}
  }
  // The sheet is adopted by id, style elements only, so a foreign node wearing our
  // id is never rewritten (same rule as the material sheet). Extracted into a
  // function (T9) so a dispose→re-arm on one page re-adopts the SAME node instead
  // of stacking a second sheet, and so a re-apply can heal a sheet a host head
  // rebuild removed underneath us.
  function ensureSheet() {
    var style = null
    try {
      var existingSheets = document.querySelectorAll("style#" + SHEET_ID)
      style = existingSheets && existingSheets.length ? existingSheets[0] : null
    } catch { style = null }
    if (style === null) {
      style = document.createElement("style")
      style.id = SHEET_ID
      ;(document.head || document.body).append(style)
    }
    style.textContent = css
    sheetEl = style
  }
  var scheduled = false
  var sync = function () {
    // T9: the ONE live gate of the wake path. A wake queued (rAF or the 120ms
    // fallback) just before dispose must not re-mark or re-report for a dead
    // fiber — and the gate lives HERE only, because a second guard deeper in
    // would absorb a break of this one and mutation testing could not see it
    // (same redundant-door rule as the late-correction observer).
    if (!owned) return
    // Streaming chat mutates the DOM many times a second; a full nav scan per
    // mutation batch was pure cost. Coalesce into one wake per frame.
    scheduled = false
    try {
      var dialogs = 0
      var buttons = 0
      var marked = 0
      var nextMarked = []
      // One full-document scan, not two: the nav work is scoped to each dialog's own
      // subtree. Measured in Chrome: 1.59ms -> 0.61ms per wake at 60k nodes, same counts
      // and marks. Both counts stay LIVE re-reads — `sheets` must be (T6: the only metric
      // that exposes duplicate injection), and `dialogs` separates open from closed.
      var dialogList = document.querySelectorAll("[role=\"dialog\"]")
      dialogs = dialogList.length
      // A button under two nested dialogs matches both subtrees; paint it once.
      var seen = new Set()
      for (var di = 0; di < dialogList.length; di++) {
        for (var b of dialogList[di].querySelectorAll("nav button")) {
          if (seen.has(b)) continue
          seen.add(b)
          buttons++
          var label = (b.textContent || "").trim()
          // The match key is the FULL label WE declare for our own settings row —
          // `label: "个性化皮肤"` (see the settings.section registration in the
          // factory; NAV_ROW_LABELS above). Two earlier clauses were walk-ons (L1,
          // re-adjudicated by 10.5.0 T7): a substring test for "Theme" alone also
          // painted rows we never declared — measured live, a third-party
          // `Theme Shop` row — and a bare 「皮肤」 is not ours either: on host
          // 0.2.0-rc.1 that row belongs to another plugin
          // (@linxin666/dsh-client-ui-skin-center, `dsh --profile web --dump-config`).
          // Both painted OUR palette over SOMEONE ELSE'S nav icon and hid their
          // original <svg>. Full-string containment keeps host decorations around
          // our row tolerable while refusing anything that merely shares a word.
          // Trade-off stated plainly: if a future host renders our row without the
          // exact label, we lose the icon (decorative loss, visible as marked:0 &&
          // armed:1) — we never gain a foreign row.
          var mm = false
          for (var ni = 0; ni < NAV_ROW_LABELS.length && mm === false; ni++) mm = label.indexOf(NAV_ROW_LABELS[ni]) !== -1
          if (mm) { b.setAttribute(MARKER, ""); marked++; nextMarked.push(b) }
          else b.removeAttribute(MARKER)
        }
      }
      markedEls = nextMarked
      report(dialogs, buttons, marked)
    } catch {}
  }
  var wake = function () {
    if (scheduled) return
    scheduled = true
    var run = function () {
      if (!scheduled) return
      scheduled = false
      sync()
    }
    // Paint-synchronous when the page actually gets frames...
    if (typeof requestAnimationFrame === "function") {
      try { requestAnimationFrame(run); } catch {}
    }
    // ... and a timer on top of it, because Chromium stops handing out frames to a
    // hidden or fully occluded window: without this the icon marking AND the
    // self-report would freeze at whatever the last painted frame saw. Note what
    // this does NOT do — it is not a periodic re-check. A page with zero DOM
    // mutations never wakes, so `checkedAt` can legitimately age; that is what the
    // timestamp and `armed` are for. Whichever of the two arrives first clears the
    // flag and the other becomes a no-op.
    try { setTimeout(run, 120); } catch {}
  }
  // T9 teardown: remove everything this copy put on the page — observer, the
  // one-shot DCL recovery, our marks, our sheet — and republish a final
  // `armed:false` snapshot so tooling reads "hook gone", never a stale live
  // count. The generation gate makes stale disposes no-ops (see the state
  // comment at the top of this IIFE); the surviving copy re-stamps `generation`
  // on every arm(gen), so exactly one dispose — the newest generation's — wins.
  function dispose(gen) {
    try {
      if (gen !== generation) return
      generation = null
      owned = false
      if (mo !== null) {
        try { mo.disconnect() } catch {}
        mo = null
      }
      if (dclHandler !== null) {
        try { document.removeEventListener("DOMContentLoaded", dclHandler) } catch {}
        dclHandler = null
      }
      for (var i = 0; i < markedEls.length; i++) {
        try { markedEls[i].removeAttribute(MARKER) } catch {}
      }
      markedEls = []
      if (sheetEl !== null) {
        try { sheetEl.remove() } catch {}
        sheetEl = null
      }
      report(0, 0, 0)
    } catch {}
  }
  function arm(gen) {
    try {
      // Stamp FIRST: even the early-return paths (already-armed page, body
      // missing) must leave THIS generation as the current claim — otherwise
      // the matching dispose would be refused forever and the hook stuck.
      if (gen !== undefined) generation = gen
      if (owned) {
        // Same page, same copy, re-applied (the host can re-enter apply()):
        // just refresh — and heal the sheet in case a head rebuild removed it.
        ensureSheet()
        sync()
        return
      }
      var st = publishedState()
      if (st && st.armed === true) return
      if (!document.body) {
        if (dclHandler === null) {
          dclHandler = function () { dclHandler = null; arm() }
          document.addEventListener("DOMContentLoaded", dclHandler, { once: true })
        }
        report(0, 0, 0)
        return
      }
      var moNew = null
      try {
        moNew = new MutationObserver(wake)
        moNew.observe(document.body, { subtree: true, childList: true, characterData: true })
      } catch { moNew = null }
      if (moNew === null) { report(0, 0, 0); return }
      mo = moNew
      owned = true
      ensureSheet()
      sync()
    } catch {}
  }
  report(0, 0, 0)
  } catch {}
})()


/** Native DSH main surface; Auriga settings live in its own tab. */
// @ts-nocheck — browser ModuleLoader globals
window.__ModuleLoader__.load({
  id: 'auriga-dsh/client',
  factory(require) {
    const NAV_NAME = 'Auriga';
    const BRAND_NAME = 'Auriga DSH';
    const React = require('react');
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives');
    const { IconUsersOutlineRegular, IconUsersOutlineMedium } = primitives;
    const probe = (name) =>
      typeof primitives?.[name] === 'function' ||
      (typeof primitives?.[name] === 'object' && primitives[name] !== null)
        ? primitives[name]
        : undefined;
    const HostModal = probe('Modal');
    const HostButton = probe('Button');
    const HostStateDot = probe('StateDot');
    const HostMenu = probe('Menu');
    const IconSettingsOutlineMedium = probe('IconSettingsOutlineMedium');
    const IconUserOutlineMedium = probe('IconUserOutlineMedium');
    const IconEllipsisOutlineMedium = probe('IconEllipsisOutlineMedium');
    const IconDownloadOutlineMedium = probe('IconDownloadOutlineMedium');
    const h = React.createElement;
    const NS = 'auriga.shell';
    const PANEL_ID = 'auriga-team';
    const ELEMENT = 'auriga-team-panel';
    const loadedPanels = new WeakMap();
    const zh = {
      remoteAgents: '远程子 Agent',
      agentsTitle: '子 Agent',
      localAgents: '本地子 Agent',
      agentIdle: '空闲',
      agentUnavailable: '暂不可用',
      remoteProgress: '执行进度',
      remoteQuestion: '等待回答',
      remoteAsk: '请求补充信息',
      remoteAnswer: '发送回答',
      remoteSteer: '补充指令',
      remoteReplyHint: '回答远端的问题',
      remoteSteerHint: '向正在执行的任务补充指令',
      agentLocalHint: '向本地子 Agent 发送指令',
      remoteSteered: '补充指令已提交',
      remoteAnswered: '回答已提交',
      remoteAskAnswered: '已回答',
      remoteAskUnanswered: '未获回答',
      remoteDownloaded: '已下载',
      remoteTextLimit: '内容过长，请缩短后再发送。',
      remoteSendError: '未能确认送达，请核对任务进度后再决定是否重发。',
      remoteReason: '原因',
      remoteDenied: '对方未接受本次联系',
      remoteOffline: '暂时无法联系目标设备',
      remoteUnauthorized: '当前身份无权执行该操作',
      remoteQuota: '已达使用上限',
      remoteModel: '模型调用失败',
      remoteModelRoute: '模型请求返回 404，请检查模型和服务路由',
      remoteWorkspace: '工作区不可用',
      remoteOutput: '最终答复为空或超出长度限制',
      remoteUnknownHint: '仍在等待远端确认，请勿重复委派。',
      remoteAttach: '提交附件',
      remoteDownload: '下载',
      remoteDownloadError: '无法下载附件，请刷新任务后重试。',
      remoteContactPending: '等待建立远端会话',
      remoteOverload: '接收端繁忙',
      remoteConflict: '任务或会话状态已变化',
      remoteRegistration: '本机会话未就绪',
      remoteProtocol: '消息格式或协议不兼容',
      remoteSubmission: '任务提交失败',
      remoteModelOffline: '模型不可用',
      remoteModelBlocked: '模型请求被拒绝',
      remoteModelLimit: '模型已达使用上限',
      remoteMixedInput: '本轮包含其他输入，无法单独回传答复',
      remoteTask: '远程任务',
      remoteRequest: '委派远程任务',
      remoteList: '查看远程任务',
      remoteGet: '读取远程结果',
      remoteStop: '请求中止',
      remoteIncoming: '受托执行',
      remoteRound: '轮次',
      remoteError: '暂时无法读取远程任务，请重试。',
      remoteStopError: '未能确认中止请求，请先刷新状态。',
      remoteResult: '远端答复',
      remoteInspect: '查看调用详情',
      remoteEmpty: '本会话没有远程任务',
      remoteSending: '正在委派',
      remoteWaiting: '等待接收',
      remoteAccepted: '已接收',
      remoteRunning: '执行中',
      remoteStopping: '正在停止',
      remoteCancelled: '已停止',
      remoteCompleted: '已完成',
      remoteFailed: '执行失败',
      remoteUnknown: '结果待确认',
      remoteErrorCall: '调用失败',
      remoteRecorded: '已提交',
      remoteAtCall: '调用时状态',
      remoteTotal: '任务数',
      remoteElapsed: '用时',
      updateAvailable: '新版本',
      updateRequired: '需要更新',
      updateDownloading: '下载中',
      updatePreparing: '准备中',
      updateRestart: '安装并重启',
      updateReady: '待重启',
      updateReopen: '关闭并重新打开 Auriga DSH 以安装更新',
      updateFailed: '更新失败，点击重试',
      updateRetry: '重试更新',
      loginOtherWindow:
        '\u5df2\u5728\u5176\u4ed6\u7a97\u53e3\u767b\u5f55\u4e2d',
      loginWindowUnsupported:
        '\u5f53\u524d\u6d4f\u89c8\u5668\u4e0d\u652f\u6301\u5b89\u5168\u7684\u591a\u7a97\u53e3\u767b\u5f55\uff0c\u8bf7\u4f7f\u7528\u6258\u76d8\u5907\u7528\u767b\u5f55',
      panel: NAV_NAME,
      loading: '正在加载…',
      failed: '加载失败',
      retry: '重试',
      refresh: '刷新状态',
      authRequired: '需要重新登录平台',
      dismiss: '关闭',
      connection: '总部连接',
      tools: '工具',
      about: '关于',
      mode: '运行模式',
      managed: '系统托管',
      standalone: '独立模式',
      connect: '连接模式',
      unconfigured: '尚未配置总部连接',
      connected: '平台已连接',
      disconnected: '平台连接暂不可用',
      endpoint: '本机通信端点',
      received: '已接受的消息',
      conversation: '在会话中使用 Team 工具',
      logout: '退出本机登录',
      connectHint:
        '接收消息会创建 DSH 会话。退出平台后，已启动的任务继续运行。',
      packageHint: '当前界面随插件安装包提供。尚未接通总部认证与资源服务。',
      uiSource: '界面来源',
      package: '插件安装包',
      signed: '已验证的平台清单',
      protocol: '协议版本',
      pluginVersion: '插件版本',
      panelVersion: '界面版本',
      ready: '已读取托管配置与已验证的界面清单',
      managedHint:
        '连接由系统提供，无法在此修改。此状态不代表资源读写或安装已获授权。',
      unavailableHint:
        '当前无法读取托管状态。连接模式与独立模式尚未接入宿主设置。',
      deployment: '默认部署位置',
      notWired: '尚未接入',
      toolsHint: '新建工具的默认部署位置将在工具创建能力接入后提供。',
      security: '账号、认证与安全',
      securityHint:
        '账号资料、认证关联、安全与协作偏好尚未接入 Auriga DSH 设置；需迁移原有功能。',
      auth: '登录状态已失效，请重新登录后重试。',
      forbidden: '没有读取托管状态的权限。',
      missing: '当前宿主尚未接入 Auriga DSH 托管设置。',
      unsupported: '协议不受支持，请升级插件。',
      verification: '界面清单验证未通过，请检查受信发行配置。',
      unavailable: '暂时无法加载，请稍后重试。',
      inbox: '邮件',
      consent: '首联授权',
      consentMissing: '首联授权尚未接入当前宿主。',
      external: '外部消息',
      previewHint: '仅供预览，不会发送给模型。允许建立对话不代表允许自动执行。',
      onceHint:
        '允许本次仅可使用一次；中断、超时或失败后也不能重复使用，请重新发起请求。',
      cooldownHint:
        '此来源处于拒绝冷却期，请等待冷却结束后再允许；不会自动重试批准，也不会保存未来允许规则。',
      verified: '经核实的来源（DSH / 用户）',
      conversationLayer: '建立对话',
      executionLayer: '自动执行',
      allow_once: '允许本次',
      allow_source: '总是允许',
      deny: '拒绝',
      block: '屏蔽',
      source_node: '此 DSH',
      source_user: '此用户的所有 DSH',
      scope: '持续规则范围',
      chooseScope: '请选择范围',
      ask_each: '每次询问（推荐）',
      ask_eachHint: '每次首联都需确认',
      same_org: '同组织自动允许',
      same_orgHint: '同组织来源自动放行',
      allowlist: '仅白名单自动允许',
      allowlistHint: '仅名单内来源自动放行',
      deny_all: '全部拒绝',
      deny_allHint: '拒绝全部首联请求',
      conversationLayerHint: '是否允许对方建立对话',
      executionLayerHint: '是否允许自动执行工具',
      defaultPolicy: '默认授权策略',
      allowLists: '授权名单',
      listOpen: '查看',
      listCount: '项',
      locked: '由组织政策锁定，来源版本：',
      persistent: '总是允许名单',
      blocked: '屏蔽名单',
      revoke: '撤销',
      empty: '暂无待处理请求',
      noRules: '暂无规则',
      revokeHint: '撤销后重新核权；已执行的动作无法撤回，拒绝冷却仍然有效。',
      listSearch: '搜索名单',
      tab_overview: '首页',
      tab_market: '资源市场',
      tab_market_short: '市场',
      tab_mine: '我的资源',
      tab_mine_short: '资源',
      nativeInventory: '本机资源',
      nativePlugins: '插件',
      nativeSkills: '技能',
      nativeRefresh: '刷新',
      nativeEnabled: '已启用',
      nativeDisabled: '已停用',
      nativeLoading: '正在读取本机资源…',
      nativeUnavailable: '未能读取本机资源，请重试。',
      nativeStale: '刷新失败，仍显示上次读取的本机资源。',
      nativePartial: '部分本机资源状态暂时无法确认。',
      nativeEmpty: '未发现已安装的资源。',
      platformManagementOffline: '平台资源暂不可用，当前仅显示本机资源。',
      tab_team: 'Team 工具',
      tab_team_short: '团队',
      tab_inbox: '邮件',
      tab_settings: '设置',
      gotoSettings: '前往设置',
      tab_appearance: '主题',
      tab_memwiki: '记忆',
      appearanceUnavailable: '主题暂不可用。',
      appearanceEnabled: '使用 Auriga 主题',
      nav_expand: '展开导航',
      nav_collapse: '收起导航',
      nav_label: 'Auriga 导航',
      signedOut: '未登录',
      localIdentity: '本机身份',
      uacMethod: 'UAC 扫码',
      uacPrompt: '使用公司 App 扫码登录本机，平台断开时也可登录。',
      uacStart: '获取二维码',
      uacRetry: '重新获取二维码',
      uacQr: '本机登录二维码',
      uac_waiting: '请扫码登录',
      uac_scanned: '已扫码，请在手机上确认',
      uac_verifying: '正在校验登录',
      uac_authenticated: '登录成功',
      uac_expired: '二维码已过期，请重新获取',
      uac_denied: '本次登录已被拒绝',
      uac_rejected: '登录未通过校验',
      uac_unavailable: '公司登录服务暂不可用，请稍后重试',
      uacSsoAppBound: '当前浏览器不支持静默 SSO，请直接扫码登录。',
      uacSsoUnreadable:
        '浏览器凭据库暂不可读（可能被占用）。可关闭浏览器后重启 Auriga，或直接扫码登录。',
      uacDestinationRejected:
        '公司登录地址与受控配置不一致，请管理员核对地址清单及 DNS 后重试。',
      uacDnsUnavailable: '公司登录域名暂时无法解析，请检查公司网络后重试。',
      uacSsoRejected: '浏览器登录凭据已失效，请扫码重新登录。',
      uac_cancelled: '已取消登录',
      uac_failed: '登录失败，请重新获取二维码',
      uacValidity: '剩余有效期',
      uacWarning: '请仅为本人扫码，不要转发二维码或共享屏幕。',
      uacExpiredRescan: '登录已失效，请重新扫码。',
      uacUnavailable: '暂时无法完成操作，请稍后重试。',
      uacConfigInvalid: '本机扫码配置不完整或无效，请联系管理员检查配置。',
      uacStorageUnavailable: '本机身份存储不可用，请联系管理员。',
      uacOwnerDomain:
        '本机工号绑定与当前企业登录配置不一致，请联系管理员核对。',
      uacSignedIn: '已登录本机',
      uacLocalHint:
        '本机身份只用于本机 DSH；资源市场、Team 工具等平台功能仍需登录平台。',
      uacLogout: '退出本机登录',
      ownerBound: '本机已绑定工号，只允许该工号登录。',
      ownerMismatch: '工号与本机绑定的主人不一致',
      empNo: '工号',
      department: '部门',
      uacTab: '公司扫码登录',
      teamTab: '团队账号登录',
      loginModalTitle: '登录 Auriga DSH',
      switchToTeamLogin: '使用团队账号登录',
      switchToUacLogin: '使用公司扫码登录',
      otherLoginMethods: '其他登录方式',
      skipLocalDsh: '暂不登录',
      uacRefresh: '点击刷新',
      launcherSettings: '设置',
      launcherSignIn: '未登录',
      launcherUnknown: '身份状态未知',
      launcherLocal: '本地身份已登录',
      launcherLocalSignedOut: '本地身份未登录',
      launcherLocalUnknown: '本地身份状态未知',
      launcherLocalUnconfigured: '本地身份未配置',
      launcherPlatform: '平台已连接',
      launcherPlatformSignedIn: '平台已登录，连接不可用',
      launcherPlatformUnknown: '平台状态未知',
      launcherPlatformOffline: '平台未连接',
      loginEntryUnavailable: '登录界面暂未就绪，请在设置中重试。',
      launcherSignOut: '退出登录',
      launcherSignOutFailed: '退出登录失败，请重试。',
      launcherMore: '更多',
      launcherSignedIn: '已登录',
      launcherMenu: '账号与设置菜单',
      loginTime: '登录时间',
      revalidation: '定期复验',
      revalidationOk: '正常',
      revalidationRetrying: '复验暂不可达，正在重试',
      platformMismatch:
        '平台账号与本机 UAC 工号不一致，请退出平台并用本人账号登录。',
      platformMatched: '平台账号和本机 UAC 工号一致。',
      platformLogout: '退出平台',
      reference: '关联编号',
      cancel: '取消',
      platformCard: '平台连接',
      platform_managed: '系统托管',
      platform_unconfigured: '未配置平台',
      platform_authenticating: '正在登录平台',
      platform_unreachable: '平台不可达',
      platform_recovering: '平台不可达，正在自动恢复',
      platform_reauth: '平台登录已过期',
      platform_signedOut: '未登录平台',
      platform_connected: '平台已连接',
      platform_degraded: '已登录，平台连接不可用',
      platformHint_managed: '连接由系统提供，无法在此修改。',
      platformHint_unconfigured: '在“设置”中填写团队平台地址后即可登录平台。',
      platformHint_authenticating: '请完成当前登录和设备确认。',
      platformHint_unreachable: '本机 DSH 照常可用；网络恢复后可重新连接。',
      platformHint_recovering: '正在使用已有身份恢复平台连接。',
      platformHint_reauth: '请重新登录平台；本机 DSH 和已有任务不受影响。',
      platformHint_signedOut: '登录平台后可使用资源市场、Team 工具和云端互通。',
      platformHint_connected: '平台认证有效，可使用已获授权的平台资源。',
      platformHint_degraded: '平台登录信息已保留，请检查平台连接或稍后重试。',
      platformHint_brokerUnavailable:
        '本机平台认证服务未就绪（请查看系统托盘的平台状态提示，可能是本地凭据目录权限受限或安全软件拦截）。本机 DSH 仍可正常使用。',
      platformHint_accessDisabled:
        '平台已停用此登录来源或成员。请联系团队管理员。',
      loginBrowserHint: '请在系统浏览器完成本站登录，并核对当前设备的用户码。',
      loginLinking: '正在连接平台，请稍候。',
      automaticPlatformLink: '正在自动连接平台…',
      loginRateLimited: '平台请求过于频繁，请稍后再试。',
      loginProofBackoff: '平台暂不可达，稍后将自动重试身份验证。',
      loginProofRequired:
        '平台无法验证本机身份。可以重试，或请管理员核对平台配置。',
      loginPlatformFailed: '平台连接需要重试',
      retryLocalUac: '用本机身份重新连接平台',
      homeTitle: '探索未至之境',
      homeTagline: '连接智能，拓展无限可能。',
      overviewLocal: '本地登录',
      overviewCloud: '云平台',
      marketWelcome: '发现团队共享资源',
      marketIntro: '连接云平台后即可安装插件和技能。本机资源仍可使用。',
      mailWelcome: '收发团队邮件',
      mailIntro: '连接云平台，查看来信、回复邮件和处理待办。',
      teamWelcome: 'Team 群聊暂未开放',
      teamIntro: '未来可在同一个会话中与多位团队成员协作。',
      teamMail: '前往邮件',
      cloudOff: '云平台未连接',
      cloudUnknown: '云平台状态未知',
      cloudOn: '云平台已连接',
      cloudBusy: '正在重新连接…',
      cloudFailed: '未能重新连接，请检查平台设置或稍后重试。',
      cloudVerify: '验证身份',
      cloudConfigure: '请先在设置中填写平台地址。',

      completePlatformStep: '完成平台验证',
      overviewTeam: 'Team',
      overviewTeamPlaceholder: '暂未开放',
      overviewNetwork: '消息网络',
      overviewStatusOn: '已登录',
      overviewStatusOff: '未登录',
      overviewCloudOff: '未连接',
      overviewNetworkOn: '就绪',
      overviewNetworkOff: '未就绪',
      overviewMessagingStarting: '正在准备收发',
      overviewMessagingRecovering: '正在恢复收发',
      overviewMessagingUnavailable: '收发异常',
      overviewLocalOnly: '本地功能仍可用，部分云平台功能暂不可用。',
      loginDetails: '错误详情',
      loginCompare: '请核对门户预填的确认码与此处一致，仅确认自己发起的登录：',
      loginRejected: '平台拒绝了登录请求，请联系管理员检查客户端配置。',
      loginBadCredentials: '口令或验证码错误，请重试。',
      loginMethods: '扫码或使用团队账号登录平台。',
      platformLogin: '登录平台',
      platformInlineLogin: '扫码或团队账号登录',
      configurePlatform: '配置平台地址',
      reconnect: '重新连接',
      loginDone: '平台登录成功。',
      loginExpired: '设备登录已过期，请重新登录。',
      loginUnreachable: '暂时无法连接平台，请稍后重试。',
      loginCancelled: '已取消平台登录。',
      loginDenied: '登录已拒绝，可重新登录。',
      identityLabel: '成员',
      platformNeeded: '此功能需要平台身份。请先在“设置”登录平台或检查连接。',
    };
    const en = {
      remoteAgents: 'Remote agents',
      agentsTitle: 'Subagents',
      localAgents: 'Local agents',
      agentIdle: 'Idle',
      agentUnavailable: 'Unavailable',
      remoteProgress: 'Progress',
      remoteQuestion: 'Awaiting reply',
      remoteAsk: 'Ask for input',
      remoteAnswer: 'Send reply',
      remoteSteer: 'Steer',
      remoteReplyHint: 'Answer the remote agent’s question',
      remoteSteerHint: 'Add instructions to this running task',
      agentLocalHint: 'Send instructions to the local subagent',
      remoteSteered: 'Instructions submitted',
      remoteAnswered: 'Reply submitted',
      remoteAskAnswered: 'Answered',
      remoteAskUnanswered: 'No answer received',
      remoteDownloaded: 'Downloaded',
      remoteTextLimit: 'Shorten your message before sending.',
      remoteSendError:
        'Delivery unconfirmed. Check progress before sending again.',
      remoteReason: 'Reason',
      remoteDenied: 'Contact declined',
      remoteOffline: 'Target device unavailable',
      remoteUnauthorized: 'You do not have permission for this action',
      remoteQuota: 'Usage limit reached',
      remoteModel: 'Model request failed',
      remoteModelRoute:
        'Model request returned 404. Check the model and service route.',
      remoteWorkspace: 'Workspace unavailable',
      remoteOutput: 'The final answer was empty or too long',
      remoteUnknownHint: 'Waiting for confirmation. Do not resubmit the task.',
      remoteAttach: 'Attach file',
      remoteDownload: 'Download',
      remoteDownloadError: 'Download failed. Refresh the task and try again.',
      remoteContactPending: 'Waiting for a remote session',
      remoteOverload: 'Recipient busy',
      remoteConflict: 'Task or session state changed',
      remoteRegistration: 'Local session not ready',
      remoteProtocol: 'Incompatible message format or protocol',
      remoteSubmission: 'Task submission failed',
      remoteModelOffline: 'Model unavailable',
      remoteModelBlocked: 'Model request denied',
      remoteModelLimit: 'Model usage limit reached',
      remoteMixedInput:
        'Other input in this turn prevents sharing a separate result',
      remoteTask: 'Remote task',
      remoteRequest: 'Delegate a remote task',
      remoteList: 'List remote tasks',
      remoteGet: 'Read remote result',
      remoteStop: 'Request stop',
      remoteIncoming: 'Incoming task',
      remoteRound: 'Round',
      remoteError: 'Remote tasks are unavailable. Try again.',
      remoteStopError: 'Stop request unconfirmed. Refresh the status first.',
      remoteResult: 'Remote reply',
      remoteInspect: 'Inspect call',
      remoteEmpty: 'No remote tasks in this session',
      remoteSending: 'Sending',
      remoteWaiting: 'Awaiting receipt',
      remoteAccepted: 'Received',
      remoteRunning: 'Running',
      remoteStopping: 'Stopping',
      remoteCancelled: 'Stopped',
      remoteCompleted: 'Completed',
      remoteFailed: 'Failed',
      remoteUnknown: 'Outcome unknown',
      remoteErrorCall: 'Call failed',
      remoteRecorded: 'Submitted',
      remoteAtCall: 'Status at invocation',
      remoteTotal: 'Tasks',
      remoteElapsed: 'Elapsed',
      updateAvailable: 'New version',
      updateRequired: 'Update required',
      updateDownloading: 'Downloading',
      updatePreparing: 'Preparing',
      updateRestart: 'Install and restart',
      updateReady: 'Restart pending',
      updateReopen: 'Close and reopen Auriga DSH to install the update',
      updateFailed: 'Update failed. Click to retry',
      updateRetry: 'Retry update',
      loginOtherWindow: 'Sign-in is active in another window',
      loginWindowUnsupported:
        'This browser cannot coordinate sign-in windows. Use browser sign-in from the tray.',
      panel: NAV_NAME,
      loading: 'Loading…',
      failed: 'Failed to load',
      retry: 'Retry',
      refresh: 'Refresh status',
      authRequired: 'Platform sign-in required',
      dismiss: 'Dismiss',
      connection: 'Headquarters connection',
      tools: 'Tools',
      about: 'About',
      mode: 'Runtime mode',
      managed: 'System managed',
      standalone: 'Standalone',
      connect: 'Connect',
      unconfigured: 'Headquarters connection is not configured',
      connected: 'Platform connected',
      disconnected: 'Platform connection unavailable',
      endpoint: 'Local communication endpoint',
      received: 'Accepted messages',
      conversation: 'Use Team tools in a conversation',
      logout: 'Sign out locally',
      connectHint:
        'Incoming messages create DSH sessions. Existing tasks continue after you sign out of the platform.',
      packageHint:
        'This UI ships with the plugin package. Headquarters authentication and resource services are not connected yet.',
      uiSource: 'UI source',
      package: 'Plugin package',
      signed: 'Verified platform manifest',
      protocol: 'Protocol version',
      pluginVersion: 'Plugin version',
      panelVersion: 'UI version',
      ready: 'Managed configuration and verified UI manifest loaded',
      managedHint:
        'The system supplies this connection. Resource access and installation require their own authorization.',
      unavailableHint:
        'Managed status is unavailable. Connect and standalone modes are not wired to host settings yet.',
      deployment: 'Default deployment location',
      notWired: 'Not connected yet',
      toolsHint:
        'The default deployment location will be available when tool creation is connected.',
      security: 'Account, authentication and security',
      securityHint:
        'Account details, identity linking, security and collaboration preferences still require migration into Auriga DSH settings.',
      auth: 'Your sign-in has expired. Sign in again and retry.',
      forbidden: 'You do not have permission to read managed status.',
      missing: 'This host has not connected Auriga DSH managed settings.',
      unsupported: 'Unsupported protocol. Upgrade the plugin.',
      verification:
        'UI manifest verification failed. Check the trusted release configuration.',
      unavailable: 'Temporarily unavailable. Try again later.',
      inbox: 'Mail',
      consent: 'First-contact authorization',
      consentMissing:
        'First-contact authorization is not connected to this host.',
      external: 'External message',
      previewHint:
        'Preview only; never sent to a model. Opening a conversation does not permit automatic execution.',
      onceHint:
        'An allow-once permission can be used only once. Interruption, timeout or failure does not restore it; submit a new request.',
      cooldownHint:
        'This source is in a rejection cooldown; wait until it ends before allowing. Approval is never retried automatically and no future allow rule is saved.',
      verified: 'Verified source (DSH / user)',
      conversationLayer: 'Open conversation',
      executionLayer: 'Automatic execution',
      allow_once: 'Allow once',
      allow_source: 'Always allow',
      deny: 'Deny',
      block: 'Block',
      source_node: 'This DSH',
      source_user: 'All DSH nodes of this user',
      scope: 'Persistent rule scope',
      chooseScope: 'Choose a scope',
      ask_each: 'Ask each time (recommended)',
      ask_eachHint: 'Confirm every first contact',
      same_org: 'Automatically allow same organization',
      same_orgHint: 'Auto-allow sources from the same organization',
      allowlist: 'Automatically allow listed sources only',
      allowlistHint: 'Auto-allow listed sources only',
      deny_all: 'Deny all',
      deny_allHint: 'Deny every first-contact request',
      conversationLayerHint: 'Whether peers may open a conversation',
      executionLayerHint: 'Whether automatic tool execution is allowed',
      defaultPolicy: 'Default authorization policy',
      allowLists: 'Authorization lists',
      listOpen: 'View',
      listCount: 'items',
      locked: 'Locked by organization policy, source revision: ',
      persistent: 'Always-allow list',
      blocked: 'Block list',
      revoke: 'Revoke',
      empty: 'No pending requests',
      noRules: 'No rules',
      revokeHint:
        'Revocation requires authorization again. Completed actions cannot be undone; rejection cooldowns remain active.',
      listSearch: 'Search list',
      tab_overview: 'Home',
      tab_market: 'Marketplace',
      tab_market_short: 'Market',
      tab_mine: 'My resources',
      tab_mine_short: 'Library',
      nativeInventory: 'Local resources',
      nativePlugins: 'Plugins',
      nativeSkills: 'Skills',
      nativeRefresh: 'Refresh',
      nativeEnabled: 'Enabled',
      nativeDisabled: 'Disabled',
      nativeLoading: 'Reading local resources…',
      nativeUnavailable: 'Could not read local resources. Try again.',
      nativeStale: 'Refresh failed. Showing the last local inventory.',
      nativePartial: 'Some local resource states could not be confirmed.',
      nativeEmpty: 'No installed resources found.',
      platformManagementOffline:
        'Platform resources are unavailable. Showing local resources only.',
      tab_team: 'Team tools',
      tab_team_short: 'Team',
      tab_inbox: 'Mail',
      tab_settings: 'Settings',
      gotoSettings: 'Go to Settings',
      tab_appearance: 'Theme',
      tab_memwiki: 'Memory',
      appearanceUnavailable: 'Theme settings are unavailable.',
      appearanceEnabled: 'Use Auriga theme',
      nav_expand: 'Expand navigation',
      nav_collapse: 'Collapse navigation',
      nav_label: 'Auriga navigation',
      signedOut: 'Signed out',
      localIdentity: 'Local identity',
      uacMethod: 'UAC scan',
      uacPrompt:
        'Scan with the company app to sign in locally, even when the platform is offline.',
      uacStart: 'Get QR code',
      uacRetry: 'New QR code',
      uacQr: 'Local sign-in QR code',
      uac_waiting: 'Scan to sign in',
      uac_scanned: 'Scanned. Confirm on your phone',
      uac_verifying: 'Verifying sign-in',
      uac_authenticated: 'Signed in',
      uac_expired: 'QR code expired. Request a new code.',
      uac_denied: 'Sign-in was denied',
      uac_rejected: 'Sign-in did not pass verification',
      uac_unavailable: 'Company sign-in is unavailable. Try again later.',
      uacSsoAppBound:
        'This browser does not support silent SSO. Scan the QR code to sign in.',
      uacSsoUnreadable:
        'The browser credential store cannot be read and may be locked. Close the browser and restart Auriga, or scan the QR code.',
      uacDestinationRejected:
        'The company sign-in address does not match the approved configuration. Ask an administrator to check the address list and DNS.',
      uacDnsUnavailable:
        'The company sign-in hostname cannot be resolved. Check the company network and retry.',
      uacSsoRejected:
        'The browser sign-in has expired. Scan the QR code to sign in again.',
      uac_cancelled: 'Sign-in cancelled',
      uac_failed: 'Sign-in failed. Request a new code.',
      uacValidity: 'Expires in',
      uacWarning:
        'Scan only for yourself. Do not share this code or your screen.',
      uacExpiredRescan: 'Your sign-in expired. Scan again.',
      uacUnavailable: 'Temporarily unavailable. Try again later.',
      uacConfigInvalid:
        'Local QR sign-in configuration is invalid. Contact your administrator.',
      uacStorageUnavailable:
        'Local identity storage is unavailable. Contact your administrator.',
      uacOwnerDomain:
        'The local owner binding does not match this organization’s sign-in configuration. Contact your administrator.',
      uacSignedIn: 'Signed in locally',
      uacLocalHint:
        'The local identity applies only to this DSH. Marketplace, Team tools and other platform features still require platform sign-in.',
      uacLogout: 'Sign out locally',
      ownerBound:
        'This device is bound to its owner; only that employee can sign in.',
      ownerMismatch: 'Employee does not match the bound owner',
      empNo: 'Employee no.',
      department: 'Department',
      uacTab: 'Company QR sign-in',
      teamTab: 'Team account',
      loginModalTitle: 'Sign in to Auriga DSH',
      switchToTeamLogin: 'Sign in with team account',
      switchToUacLogin: 'Use company QR sign-in',
      otherLoginMethods: 'Other sign-in methods',
      skipLocalDsh: 'Not now',
      uacRefresh: 'Tap to refresh',
      launcherSettings: 'Settings',
      launcherSignIn: 'Signed out',
      launcherUnknown: 'Identity status unknown',
      launcherLocal: 'Local identity signed in',
      launcherLocalSignedOut: 'Local identity signed out',
      launcherLocalUnknown: 'Local identity status unknown',
      launcherLocalUnconfigured: 'Local identity not configured',
      launcherPlatform: 'Platform connected',
      launcherPlatformSignedIn: 'Platform signed in, connection unavailable',
      launcherPlatformUnknown: 'Platform status unknown',
      launcherPlatformOffline: 'Platform disconnected',
      loginEntryUnavailable: 'Sign-in is not ready. Retry from Settings.',
      launcherSignOut: 'Sign out',
      launcherSignOutFailed: 'Could not sign out. Try again.',
      launcherMore: 'More',
      launcherSignedIn: 'Signed in',
      launcherMenu: 'Account and settings menu',
      loginTime: 'Signed in',
      revalidation: 'Revalidation',
      revalidationOk: 'OK',
      revalidationRetrying: 'Revalidation unreachable; retrying',
      platformMismatch:
        'The platform account differs from the local UAC employee. Sign out of the platform and sign in with your own account.',
      platformMatched: 'The platform account and local UAC employee match.',
      platformLogout: 'Sign out of the platform',
      reference: 'Reference',
      cancel: 'Cancel',
      platformCard: 'Platform connection',
      platform_managed: 'System managed',
      platform_unconfigured: 'Platform not configured',
      platform_authenticating: 'Signing in to platform',
      platform_unreachable: 'Platform unreachable',
      platform_recovering: 'Platform unreachable; reconnecting',
      platform_reauth: 'Platform sign-in expired',
      platform_signedOut: 'Not signed in to platform',
      platform_connected: 'Platform connected',
      platform_degraded: 'Signed in; platform connection unavailable',
      platformHint_managed: 'The system supplies this connection.',
      platformHint_unconfigured:
        'Enter your team platform address in Settings, then sign in.',
      platformHint_authenticating:
        'Complete this sign-in and device confirmation.',
      platformHint_unreachable:
        'Local DSH keeps working. Reconnect when the network returns.',
      platformHint_recovering: 'Reconnecting with the existing identity.',
      platformHint_reauth:
        'Sign in to the platform again. Local DSH and running tasks are unaffected.',
      platformHint_signedOut:
        'Sign in to use Marketplace, Team tools and cloud interop.',
      platformHint_connected:
        'Platform authentication is valid. Authorized platform resources are available.',
      platformHint_degraded:
        'Platform sign-in is retained. Check the platform connection or retry shortly.',
      platformHint_brokerUnavailable:
        'Local platform sign-in service is unavailable (check the system tray status for permission or security software issues). Local DSH remains available.',
      platformHint_accessDisabled:
        'The platform disabled this member or sign-in method. Contact your team administrator.',
      loginLinking: 'Connecting to the platform. Please wait.',
      automaticPlatformLink: 'Connecting to the platform automatically…',
      loginRateLimited: 'Too many platform requests. Please try later.',
      loginProofBackoff:
        'Platform verification will retry automatically after a delay.',
      loginProofRequired:
        'The platform could not verify your local identity. Try again or ask your administrator to check the platform configuration.',
      loginPlatformFailed: 'Platform connection needs attention',
      retryLocalUac: 'Reconnect with local identity',
      homeTitle: 'Explore the uncharted',
      homeTagline: 'Connect intelligence. Expand what’s possible.',
      overviewLocal: 'Local sign-in',
      overviewCloud: 'Cloud platform',
      marketWelcome: 'Discover shared resources',
      marketIntro:
        'Connect to install plugins and skills. Local resources remain available.',
      mailWelcome: 'Team mail',
      mailIntro: 'Connect to read messages, reply and manage to-dos.',
      teamWelcome: 'Team chat is not available yet',
      teamIntro:
        'Collaborate with multiple team members in one conversation when this feature becomes available.',
      teamMail: 'Open mail',
      cloudOff: 'Cloud disconnected',
      cloudUnknown: 'Cloud status unknown',
      cloudOn: 'Cloud connected',
      cloudBusy: 'Reconnecting…',
      cloudFailed: 'Could not reconnect. Check platform settings or try again.',
      cloudVerify: 'Verify identity',
      cloudConfigure: 'Enter your platform address in Settings first.',

      completePlatformStep: 'Complete platform verification',
      overviewTeam: 'Team',
      overviewTeamPlaceholder: 'Not available yet',
      overviewNetwork: 'Message network',
      overviewStatusOn: 'Signed in',
      overviewStatusOff: 'Signed out',
      overviewCloudOff: 'Disconnected',
      overviewNetworkOn: 'Ready',
      overviewNetworkOff: 'Not ready',
      overviewMessagingStarting: 'Starting messaging',
      overviewMessagingRecovering: 'Restoring messaging',
      overviewMessagingUnavailable: 'Messaging unavailable',
      overviewLocalOnly:
        'Local features remain available; some cloud features are temporarily unavailable.',
      loginDetails: 'Error details',
      loginBrowserHint:
        'Finish sign-in in your system browser and compare the code for this device.',
      loginCompare:
        'Check that the portal confirmation code matches. Only approve a login you started:',
      loginRejected:
        'The platform rejected sign-in. Ask your administrator to check the client configuration.',
      loginBadCredentials:
        'Incorrect password or verification code. Try again.',
      loginMethods:
        'Sign in with your system browser, or scan a code or use a team account here.',
      platformLogin: 'Sign in to platform',
      platformBrowserLogin: 'Sign in with system browser',
      platformInlineLogin: 'Scan or team account',
      configurePlatform: 'Configure platform',
      reconnect: 'Reconnect',
      loginDone: 'Signed in to the platform.',
      loginExpired: 'Device sign-in expired. Sign in again.',
      loginUnreachable: 'Cannot reach the platform. Try again later.',
      loginCancelled: 'Platform sign-in cancelled.',
      loginDenied: 'Sign-in was denied. You can try again.',
      identityLabel: 'Member',
      platformNeeded:
        'This feature needs a platform identity. Sign in or check the connection in Settings.',
    };
    const css = `
:where(.auriga-shell,.auriga-login-modal,.auriga-launcher-root){--auriga-line:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 16%,var(--dsw-alias-bg-layer-1,Canvas));--auriga-line-strong:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 28%,var(--dsw-alias-bg-layer-1,Canvas));--auriga-radius-sm:6px;--auriga-radius-md:8px;--auriga-radius-lg:12px;--auriga-radius-xl:16px;--auriga-shadow-card:0 2px 10px rgba(0,0,0,.04);--auriga-shadow-float:0 12px 32px rgba(0,0,0,.14)}
.auriga-login-modal{box-sizing:border-box;pointer-events:auto;position:fixed;inset:0;margin:auto;z-index:1000;width:min(368px,calc(100vw - 32px));max-height:85vh;overflow:auto;padding:22px;border:1px solid var(--auriga-line);border-radius:16px;background:var(--dsw-alias-bg-layer-1,Canvas);color:var(--dsw-alias-label-primary,CanvasText);font:inherit;box-shadow:0 20px 48px rgba(0,0,0,.22),0 0 0 100vmax rgba(0,0,0,.42)}

.auriga-shell{box-sizing:border-box;color:var(--dsw-alias-label-primary,inherit);font:inherit;min-width:0}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh,.auriga-home-carousel-controls button){font:inherit;padding:5px 10px;border:1px solid var(--auriga-line);border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);cursor:pointer}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):hover,.auriga-tabs-fallback button:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):focus-visible,.auriga-nav-item:focus-visible,.auriga-nav-toggle:focus-visible,.auriga-settings-nav-item:focus-visible,.auriga-setting-icon-btn:focus-visible,.auriga-tabs-fallback button:focus-visible,.auriga-login-switch:focus-visible,.auriga-login-skip:focus-visible,.auriga-login-link:focus-visible,.auriga-login-close:focus-visible,.auriga-login-uac-refresh:focus-visible,.auriga-shell summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}
.auriga-shell button:not(.auriga-host-control,.auriga-nav-item,.auriga-nav-toggle,.auriga-settings-nav-item,.auriga-setting-icon-btn,.auriga-setting-switch,.auriga-setting-action,.auriga-tabs button,.auriga-tabs-fallback button,.auriga-login-switch,.auriga-login-skip,.auriga-login-link,.auriga-login-close,.auriga-login-uac-refresh):disabled{opacity:.5;cursor:default}
.auriga-shell-status{padding:14px 0;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.auriga-settings{box-sizing:border-box;height:100%;min-height:0;padding:0;font-size:14px;line-height:1.5;display:flex;flex-direction:column;overflow:hidden}
.auriga-settings>h2{font-size:22px;font-weight:600;margin:0 0 8px;padding:16px 24px 0;flex:none}
.auriga-settings-shell{flex:1;min-height:0;display:flex;overflow:hidden}
.auriga-settings-nav{box-sizing:border-box;flex:none;width:188px;height:100%;overflow:auto;padding:12px 10px;border:0;border-inline-end:1px solid var(--auriga-line);background:transparent}
.auriga-settings-search{box-sizing:border-box;width:100%;height:32px;margin:0 0 12px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-md);background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:12.5px;transition:border-color .15s ease,box-shadow .15s ease}
.auriga-settings-search:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,currentColor);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary,#1f6feb) 18%,transparent)}
.auriga-settings-nav-group{margin-bottom:16px}
.auriga-settings-nav-group-label{padding:4px 10px 8px;font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));text-transform:uppercase}
.auriga-settings-nav-item{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;height:36px;margin:0 0 2px;padding:0 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:13px;text-align:start;cursor:pointer}
.auriga-settings-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-settings-nav-item[aria-current=page]{background:var(--dsw-alias-interactive-bg-selected,var(--dsw-alias-bg-layer-2,transparent));color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit));font-weight:600}
.auriga-settings-nav-icon{flex:none;display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center}
.auriga-settings-nav-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.auriga-settings-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.auriga-settings-main-inner{flex:1;min-height:0;min-width:0;overflow:auto;padding:clamp(12px,3vw,32px);width:100%;box-sizing:border-box;margin:0}
.auriga-settings-notice{flex:none;margin:0;padding:10px clamp(12px,3vw,32px) 16px;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-settings-panel[hidden]{display:none}
.auriga-settings-page-title{margin:0 0 20px;font-size:22px;font-weight:600;line-height:1.3}
.auriga-settings-section{margin:0 0 24px}
.auriga-settings-section-title{margin:0 0 8px;font-size:14px;font-weight:600}
.auriga-settings-section-desc{margin:0 0 12px;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-settings-section-body{display:flex;flex-direction:column;gap:0}
.auriga-setting-row{display:flex;align-items:center;justify-content:space-between;gap:16px;box-sizing:border-box;min-height:44px;padding:0;border-bottom:1px solid var(--auriga-line)}
.auriga-setting-row.is-readonly{display:grid;grid-template-columns:minmax(96px,140px) minmax(0,1fr);align-items:center;column-gap:12px;min-height:44px}
.auriga-setting-row.is-readonly.has-copy{grid-template-columns:minmax(96px,140px) minmax(0,1fr) 28px}
.auriga-setting-row.is-status{display:grid;grid-template-columns:minmax(0,1fr) auto 80px;align-items:center;column-gap:16px;min-height:44px;padding:0;border-bottom:1px solid var(--auriga-line)}
.auriga-setting-row-stack{flex-direction:column;align-items:stretch;min-height:0}
.auriga-setting-row-meta{min-width:0;flex:1;display:flex;align-items:center;gap:10px}
.auriga-setting-row-icon{flex:none;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-row-copy{min-width:0;flex:1}
.auriga-setting-row-label{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-row.is-status .auriga-setting-row-label{color:var(--dsw-alias-label-primary,inherit);font-weight:500}
.auriga-setting-row-desc{margin-top:2px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-setting-row-control{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0}
.auriga-setting-row-stack .auriga-setting-row-control{width:100%;justify-content:stretch}
.auriga-setting-row-status{min-width:0;display:flex;align-items:center;justify-content:flex-end}
.auriga-setting-row-action{display:flex;align-items:center;justify-content:flex-end;width:80px;min-width:80px}
.auriga-setting-row-action-slot{display:block;width:100%;min-height:28px}
.auriga-setting-row-action-slot.is-icon{width:28px;min-width:28px;min-height:28px}
.auriga-setting-row-actions{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.auriga-setting-input{box-sizing:border-box;width:100%;min-width:180px;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit}
.auriga-setting-textarea{height:auto;padding:8px 10px;resize:vertical}
.auriga-setting-filepicker{position:relative;display:flex;align-items:center;gap:6px;min-width:0;flex:1}
.auriga-setting-filepicker-input{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);border:0}
.auriga-setting-filepicker-trigger{box-sizing:border-box;display:inline-flex;align-items:center;min-width:0;flex:1;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit;text-align:start;cursor:pointer}
.auriga-setting-filepicker-trigger:disabled{opacity:.5;cursor:default}
.auriga-setting-filepicker-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-filepicker-placeholder{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-setting-filepicker-clear{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}
.auriga-setting-filepicker-clear:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-filepicker-clear:disabled{opacity:.5;cursor:default}
.auriga-network-info{display:flex;flex-direction:column;gap:0;min-width:0}
.auriga-network-info-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:40px;border-bottom:1px solid var(--auriga-line)}
.auriga-network-info-row:last-child{border-bottom:0}
.auriga-network-info-label{flex:none;font-size:13px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-network-info-value{min-width:0;flex:1;display:flex;align-items:center;justify-content:flex-end;gap:6px;font-size:14px;color:var(--dsw-alias-label-primary,inherit)}
.auriga-network-info-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:end}
.auriga-control-import-row{display:flex;align-items:center;gap:8px;min-width:0}
.auriga-control-import-row .auriga-setting-filepicker{flex:1}
.auriga-control-import-row .auriga-setting-action{flex:none;min-width:88px}
.auriga-setting-action,.auriga-settings a.auriga-setting-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:0;min-height:32px;padding:0 12px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;cursor:pointer;text-decoration:none}
.auriga-setting-action.has-icon{gap:6px}
.auriga-setting-action-icon{flex:none}
.auriga-setting-action.is-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit)}
.auriga-setting-action.is-danger{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit));border-color:var(--dsw-alias-state-error-primary,currentColor);background:transparent}
.auriga-setting-action.is-quiet{border-color:transparent;background:transparent;padding-inline:8px}
.auriga-setting-action.is-compact{min-height:28px;padding:0 10px;border-radius:6px;font-size:12px}
.auriga-setting-action.is-danger.is-compact{border-color:var(--auriga-line);color:var(--dsw-alias-label-secondary,inherit);background:transparent}
.auriga-setting-action.is-danger.is-compact:hover{border-color:var(--dsw-alias-state-error-primary,currentColor);color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit));background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-setting-action:disabled{opacity:.5;cursor:default}
.auriga-setting-icon-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}
.auriga-setting-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-icon-btn:disabled{opacity:.5;cursor:default}
.auriga-setting-icon-btn.is-success{color:var(--dsw-alias-state-success-primary,#5f8f6a)}
.auriga-setting-icon-btn.is-busy svg{animation:auriga-settings-spin .8s linear infinite}
@keyframes auriga-settings-spin{to{transform:rotate(360deg)}}
.auriga-setting-actions{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
.auriga-setting-status{margin:8px 0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-setting-status.is-error{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit))}
.auriga-setting-status.is-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,inherit))}
.auriga-status-indicator{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:2px 10px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 5%,transparent);font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-status-indicator.is-success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 12%,transparent)}
.auriga-status-indicator.is-warn,.auriga-status-indicator.is-processing{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 12%,transparent)}
.auriga-status-indicator.is-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#dc2626) 12%,transparent)}
.auriga-status-indicator-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,currentColor))}
.auriga-status-indicator-label{line-height:1.3}
.auriga-status-indicator.is-success{color:var(--dsw-alias-state-success-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-success .auriga-status-indicator-dot{background:var(--dsw-alias-state-success-primary,#5f8f6a)}
.auriga-status-indicator.is-processing{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-processing .auriga-status-indicator-dot{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-status-indicator.is-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary,inherit))}
.auriga-status-indicator.is-warn .auriga-status-indicator-dot{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-status-indicator.is-error{color:var(--dsw-alias-state-error-label,var(--dsw-alias-state-error-primary,inherit))}
.auriga-status-indicator.is-error .auriga-status-indicator-dot{background:var(--dsw-alias-state-error-primary,currentColor)}
.auriga-status-indicator.is-idle{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-switch{position:relative;width:40px;height:22px;padding:0;border:0;border-radius:999px;background:var(--dsw-alias-bg-layer-2,transparent);cursor:pointer;flex:none}
.auriga-setting-switch::after{content:"";position:absolute;top:2px;inset-inline-start:2px;width:18px;height:18px;border-radius:50%;background:var(--dsw-alias-bg-layer-1,Canvas);transition:transform 150ms ease}
.auriga-setting-switch[aria-checked=true]{background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-setting-switch[aria-checked=true]::after{transform:translateX(18px)}
.auriga-setting-select{position:relative;min-width:140px}
.auriga-setting-select-trigger{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:140px;height:36px;padding:0 10px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font:inherit;cursor:pointer}
.auriga-network-choice{max-width:min(360px,48vw);text-overflow:ellipsis;color-scheme:inherit}
.auriga-setting-select-menu{position:absolute;z-index:5;inset-inline-end:0;top:calc(100% + 4px);min-width:100%;padding:4px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,Canvas))}
.auriga-setting-select-option{display:block;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}
.auriga-setting-select-option:hover,.auriga-setting-select-option[aria-selected=true],.auriga-setting-select-option.is-selected{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-setting-select.is-rich{min-width:220px}
.auriga-setting-select-option.is-rich{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.auriga-setting-select-option-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-setting-select-option-label{font-size:13px;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-setting-select-option-desc{font-size:12px;line-height:1.35;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-select-check{flex:none;margin-top:2px;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit))}
.auriga-consent-settings{display:flex;flex-direction:column;gap:0;min-width:0}
.auriga-consent-settings>.auriga-settings-card{margin-bottom:24px}
.auriga-consent-settings>.auriga-settings-card:last-child{margin-bottom:0}
.auriga-consent-list-entry{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:8px 10px;margin:0 -10px;border-radius:var(--auriga-radius-md);border-bottom:1px solid var(--auriga-line);cursor:pointer;list-style:none;transition:background-color .15s ease}
.auriga-consent-list-entry:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.08))}
.auriga-consent-list-entry:last-of-type{border-bottom:0}
.auriga-consent-list-entry-meta{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-consent-list-entry-title{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent-list-entry-count{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-list-panel{padding:8px 0 4px;display:flex;flex-direction:column;gap:0;max-height:320px;overflow:auto}
.auriga-consent-member{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:6px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-consent-member:last-child{border-bottom:0}
.auriga-consent-member-copy{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}
.auriga-consent-member-name{display:flex;align-items:baseline;gap:8px;min-width:0;flex-wrap:wrap}
.auriga-consent-member-primary{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent-member-secondary{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-member-desc{font-size:12px;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-consent-list-search{margin:0 0 8px}
.auriga-setting-readonly{display:flex;align-items:center;gap:8px;max-width:100%}
.auriga-setting-readonly-value-wrap{min-width:0;display:flex;align-items:center;justify-content:flex-end}
.auriga-setting-readonly-value{color:var(--dsw-alias-label-primary,inherit);overflow-wrap:anywhere;text-align:end;font-size:14px;line-height:1.35}
.auriga-setting-readonly-value.is-muted{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-account-card{box-sizing:border-box;margin:0 0 24px;padding:16px 18px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-account-card-header{display:flex;align-items:center;justify-content:space-between;gap:12px}
.auriga-account-card-profile{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.auriga-account-avatar{flex:none;width:48px;height:48px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:16px;font-weight:600}
.auriga-account-card-identity{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.auriga-account-card-name{font-size:20px;font-weight:600;line-height:1.2;overflow-wrap:normal}
.auriga-account-card-empno{font-size:13px;line-height:1.2;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-account-card-refresh{flex:none;display:flex;align-items:center}
.auriga-account-card-status{margin-top:14px;padding-top:4px;border-top:1px solid var(--auriga-line)}
.auriga-account-card-status .auriga-setting-row.is-status:last-child{border-bottom:0}
.auriga-sidebar-footer{display:flex;align-items:center;gap:6px;flex:1;min-width:0}
.auriga-sidebar-footer[data-collapsed]{flex-direction:column-reverse;gap:4px}
.auriga-sidebar-update{--auriga-update-color:var(--dsw-alias-brand-primary,#6096f5);box-sizing:border-box;min-height:28px;max-width:60%;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:none;padding:0 7px;border:1px solid color-mix(in srgb,var(--auriga-update-color) 32%,transparent);border-radius:6px;background:color-mix(in srgb,var(--auriga-update-color) 8%,transparent);color:var(--auriga-update-color);font:inherit;font-size:12px;line-height:1.2;white-space:nowrap;font-variant-numeric:tabular-nums}
button.auriga-sidebar-update{cursor:pointer}
button.auriga-sidebar-update:hover{background:color-mix(in srgb,var(--auriga-update-color) 16%,transparent)}
button.auriga-sidebar-update:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.auriga-sidebar-update[data-ready]{--auriga-update-color:var(--dsw-alias-state-success-primary,#5f8f6a);border-color:color-mix(in srgb,var(--auriga-update-color) 48%,transparent);background:color-mix(in srgb,var(--auriga-update-color) 14%,transparent);font-weight:500}
.auriga-sidebar-update[data-error]{--auriga-update-color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-secondary,CanvasText))}
.auriga-sidebar-update[data-collapsed]{width:36px;max-width:none;padding:0}
.auriga-remote-trigger,.auriga-remote-summary{font:inherit;background:transparent;color:var(--dsw-alias-label-secondary,inherit);border:0;display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;border-radius:var(--dsw-radius-md,6px);font-size:13px;padding:3px 6px}
.auriga-remote-trigger:hover,.auriga-remote-list summary:hover,.auriga-remote-summary:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-remote-list{min-width:0;width:min(100%,calc(100vw - 64px));max-height:min(64vh,560px);overflow:auto;overflow-wrap:anywhere;overscroll-behavior:contain;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}
.auriga-remote-list h4{margin:12px 0 2px;font-size:12px;font-weight:550;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-local{padding:6px 4px}
.auriga-remote-list summary>.auriga-remote-line{display:inline-flex;width:calc(100% - 22px);vertical-align:middle}
.auriga-remote-list summary>small{display:block;margin-inline-start:18px}
.auriga-remote-preview{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;margin:3px 0 0 18px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-list details[open] .auriga-remote-preview{display:none}
.auriga-remote-list summary [data-attention=true]{color:var(--dsw-alias-state-warn-primary,inherit)}
.auriga-remote-progress{padding-inline-start:20px;margin:4px 0 8px;max-height:11em;overflow:auto;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-question{padding:6px 10px;margin:8px 0;background:var(--dsw-alias-bg-layer-2,transparent);border-inline-start:2px solid var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-remote-compose{display:flex;flex-direction:column;gap:6px;margin:8px 0}
.auriga-remote-compose textarea{font:inherit;color:inherit;box-sizing:border-box;width:100%;resize:vertical;min-height:54px;padding:6px 9px;border:1px solid var(--dsw-alias-border-l4,currentColor);border-radius:var(--dsw-radius-md,6px);background:var(--dsw-alias-bg-layer-1,transparent)}
.auriga-remote-compose .auriga-remote-line{justify-content:flex-end}
.auriga-remote-file{margin-top:8px}
.auriga-remote-list [role=status]{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-remote-list section+section{margin-top:6px;border-top:1px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-list .auriga-remote-line>*{min-width:0}
@media(max-width:480px){.auriga-remote-list .auriga-remote-line{gap:5px}.auriga-remote-list details section{padding-inline:4px}}
.auriga-remote-list details+details{border-top:1px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-list summary{cursor:pointer;padding:9px 4px}
.auriga-remote-list small,.auriga-remote-call small{font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}
.auriga-remote-list section{padding:6px 8px 10px 16px;overflow-wrap:anywhere}
.auriga-remote-line{display:flex;align-items:center;gap:9px;flex-wrap:wrap;overflow-wrap:anywhere}
.auriga-remote-line>strong{font-weight:510;margin-inline-end:auto}
.auriga-remote-list [role=alert],.auriga-remote-call [role=alert]{color:var(--dsw-alias-state-danger-primary,inherit)}
.auriga-remote-text{white-space:pre-wrap;overflow-wrap:anywhere;margin:5px 0 0;max-height:16em;overflow:auto;unicode-bidi:plaintext;user-select:text}
.auriga-remote-call{font:inherit;font-size:13px;color:var(--dsw-alias-label-secondary,inherit);min-width:0;overflow-wrap:anywhere}
.auriga-remote-call summary{cursor:pointer;padding:4px 0;user-select:none}
.auriga-remote-call>div{padding:6px 12px;border-inline-start:2px solid var(--dsw-alias-border-l4,currentColor)}
.auriga-remote-trigger:focus-visible,.auriga-remote-summary:focus-visible,.auriga-remote-call summary:focus-visible,.auriga-remote-list summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,currentColor);outline-offset:2px}
.auriga-sidebar-update-label{overflow:hidden;text-overflow:ellipsis}
.auriga-sidebar-update-spinner{box-sizing:border-box;width:12px;height:12px;flex:none;border:1px solid currentColor;border-right-color:transparent;border-radius:50%;animation:auriga-sidebar-update-spin 1s linear infinite}
@keyframes auriga-sidebar-update-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.auriga-sidebar-update-spinner{animation:none}}
.auriga-platform-card{box-sizing:border-box;margin:0 0 24px;padding:20px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-platform-card-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.auriga-platform-card-brand{display:flex;align-items:center;gap:10px;min-width:0}
.auriga-platform-card-icon{flex:none;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-platform-card-title{font-size:16px;font-weight:600;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-platform-card-body{min-width:0}
.auriga-platform-card-fields{display:flex;flex-direction:column;gap:14px}
.auriga-platform-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.auriga-platform-field-label{font-size:12px;line-height:1.3;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-platform-address{position:relative;display:flex;align-items:center}
.auriga-platform-address-icon{position:absolute;inset-inline-start:12px;z-index:1;color:var(--dsw-alias-label-secondary,inherit);pointer-events:none}
.auriga-platform-address .auriga-setting-input{padding-inline-start:36px}
.auriga-platform-card-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:16px}
.auriga-platform-card .auriga-setting-status{margin:12px 0 0}
.auriga-settings-card{box-sizing:border-box;margin:0 0 20px;padding:20px 22px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-lg);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent));box-shadow:var(--auriga-shadow-card);transition:border-color .15s ease}
.auriga-settings-card-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:8px}
.auriga-settings-card-header>.auriga-setting-action,.auriga-settings-card-header>.auriga-status-indicator{flex:none;margin-top:0}
.auriga-settings-card-brand{display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1}
.auriga-settings-card-icon{flex:none;margin-top:2px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.auriga-settings-card-title{font-size:16px;font-weight:600;line-height:1.3;color:var(--dsw-alias-label-primary,inherit)}
.auriga-settings-card-desc{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-header+.auriga-settings-card-body{margin-top:8px}
.auriga-settings-card-body{min-width:0;display:flex;flex-direction:column;gap:0}
.auriga-settings-card-body>.auriga-setting-row:last-child{border-bottom:0}
.auriga-settings-card-group{display:flex;flex-direction:column;gap:6px;margin-top:16px;min-width:0}
.auriga-settings-card-group-label{font-size:14px;font-weight:500;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-group-hint{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-settings-card-group-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:16px;margin-bottom:8px}
.auriga-settings-card-group-head .auriga-settings-card-group-label{margin:0}
.auriga-settings-card-empty{margin:0;padding:12px 0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card .auriga-setting-status{margin:12px 0 0}
.auriga-settings-card-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:16px}
.auriga-settings-card-footer-left{min-width:0;flex:1;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-settings-card-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-inline-start:auto}
.auriga-proxy-rules{display:flex;flex-direction:column;gap:0;min-width:0;container-type:inline-size}
.auriga-proxy-rule{display:grid;grid-template-columns:auto minmax(0,1.2fr) minmax(100px,0.8fr) minmax(0,1fr) auto auto auto;gap:6px;align-items:center;padding:8px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-proxy-rule:last-child{border-bottom:0}
.auriga-proxy-rule .auriga-setting-input{min-width:0;height:32px}
.auriga-proxy-rule .auriga-setting-select{min-width:100px}
.auriga-proxy-rule .auriga-setting-select-trigger{height:32px;min-width:100px}
@container (max-width:640px){
  .auriga-proxy-rule{display:flex;flex-wrap:wrap;row-gap:8px;padding:12px 0}
  .auriga-proxy-rule .auriga-setting-input:first-of-type{flex:1 0 calc(100% - 46px)}
  .auriga-proxy-rule .auriga-setting-select{flex:0 0 100px}
  .auriga-proxy-rule .auriga-setting-input:last-of-type{flex:1 0 calc(100% - 106px)}
  .auriga-proxy-rule .auriga-setting-action{white-space:nowrap}
  .auriga-proxy-rule .auriga-setting-action:nth-last-child(3){margin-inline-start:auto}
}
.auriga-proxy-test-row{display:flex;align-items:center;gap:8px;min-width:0}
.auriga-proxy-test-row .auriga-setting-input{flex:1;min-width:0}
.auriga-proxy-test-row .auriga-setting-action{flex:none;min-width:96px}
.auriga-proxy-test-result{margin-top:12px;display:flex;flex-direction:column;gap:6px;min-width:0}
.auriga-proxy-test-result-detail{margin:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-desktop-summary-card{box-sizing:border-box;margin:0 0 24px;padding:20px;border:1px solid var(--auriga-line);border-radius:10px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,transparent))}
.auriga-desktop-summary-header{display:flex;align-items:center;justify-content:space-between;gap:16px}
.auriga-desktop-summary-brand{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.auriga-desktop-summary-logo{flex:none;border-radius:12px}
.auriga-desktop-summary-copy{min-width:0;display:flex;flex-direction:column;gap:4px}
.auriga-desktop-summary-title{font-size:20px;font-weight:600;line-height:1.2;color:var(--dsw-alias-label-primary,inherit)}
.auriga-desktop-summary-version{font-size:13px;line-height:1.3;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-desktop-summary-action{flex:none;display:flex;align-items:center}
.auriga-desktop-summary-body{margin-top:16px;display:flex;flex-direction:column;gap:10px;min-width:0}
.auriga-desktop-summary-body .auriga-setting-status{margin:0}
.auriga-desktop-progress-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.auriga-setting-progress{display:grid;gap:8px;margin:0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-setting-progress progress{width:100%;height:6px}
.auriga-setting{padding:14px 0;border-bottom:1px solid var(--auriga-line);display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.auriga-setting>span:first-child{flex:1}.auriga-setting-value{color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-settings-content{width:100%}
.auriga-status-card{border:1px solid var(--auriga-line);border-radius:10px;padding:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.auriga-status-card p:first-child{font-size:14px;font-weight:600;flex:1;min-width:220px;color:inherit}.auriga-status-card p{margin:0}.auriga-status-card p+ p{flex-basis:100%;order:2}
.auriga-consent{padding:16px 0;min-width:0;overflow:auto}
.auriga-consent.auriga-consent-settings{padding:0}
.auriga-consent article{padding:16px 0;border-bottom:1px solid var(--auriga-line)}
.auriga-consent pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-height:12em;overflow:auto;unicode-bidi:plaintext}
.auriga-consent select{font:inherit;max-width:100%;padding:6px 9px;border:1px solid var(--auriga-line);border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-consent select:focus-visible{outline:2px solid var(--dsw-alias-label-secondary,currentColor)}
.auriga-consent-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.auriga-consent p{overflow-wrap:anywhere}.auriga-consent small{color:var(--dsw-alias-label-secondary,inherit)}
.auriga-consent-list>summary{list-style:none}
.auriga-consent-list>summary::-webkit-details-marker{display:none}
.auriga-app{height:100%;display:flex;flex-direction:row;gap:0;padding:0;overflow:hidden;min-height:0}
.auriga-activity-bar{box-sizing:border-box;flex:none;width:64px;height:100%;min-height:0;display:flex;flex-direction:column;padding:8px 6px;border-inline-end:1px solid var(--auriga-line);background:var(--dsw-alias-bg-layer-1,transparent);transition:width 180ms ease;overflow:hidden}
.auriga-app[data-nav-expanded=true] .auriga-activity-bar{width:176px}
.auriga-activity-bar-top{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;display:flex;flex-direction:column;gap:4px}
.auriga-activity-bar-bottom{flex:none;display:flex;flex-direction:column;gap:4px;margin-top:8px;padding-top:8px;border-top:1px solid var(--auriga-line)}
.auriga-nav-toggle,.auriga-nav-item{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;cursor:pointer;transition:background-color 150ms ease,color 150ms ease}
.auriga-nav-toggle{flex:none;height:36px;margin-bottom:4px;gap:8px}
.auriga-app[data-nav-expanded=true] .auriga-nav-toggle{justify-content:flex-start;padding:0 10px}
.auriga-nav-item{position:relative;flex-direction:column;gap:4px;min-height:52px;padding:8px 4px;text-align:center}
.auriga-app[data-nav-expanded=true] .auriga-nav-item{flex-direction:row;justify-content:flex-start;gap:10px;min-height:36px;height:36px;padding:0 10px;text-align:start}
.auriga-nav-item:hover,.auriga-nav-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-primary,inherit)}
.auriga-nav-item[aria-current=page]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#1f6feb) 10%,var(--dsw-alias-bg-layer-2,transparent));color:var(--dsw-alias-state-business-primary,var(--dsw-alias-label-primary,inherit))}
.auriga-nav-item[aria-current=page]::before{content:"";position:absolute;inset-inline-start:0;top:50%;transform:translateY(-50%);width:3px;height:18px;border-radius:0 3px 3px 0;background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-nav-item[aria-current=page] .auriga-nav-label{color:inherit;font-weight:600}
.auriga-nav-item:disabled{opacity:.45;cursor:default}
.auriga-nav-icon{display:inline-flex;flex:none;width:20px;height:20px;align-items:center;justify-content:center}
.auriga-nav-label{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:1.2;color:inherit}
.auriga-app[data-nav-expanded=true] .auriga-nav-label{font-size:13px;line-height:1.3}
.auriga-nav-badge{position:absolute;top:4px;inset-inline-end:4px;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-state-business-primary,currentColor);color:var(--dsw-alias-bg-layer-1,Canvas);font-size:10px;line-height:16px;font-weight:600;font-variant-numeric:tabular-nums}
.auriga-app[data-nav-expanded=true] .auriga-nav-badge{position:static;margin-inline-start:auto}
.auriga-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.auriga-main-body{flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;padding:20px 24px 0}
@keyframes auriga-toast-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}
.auriga-banner{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 14px;border:1px solid var(--auriga-line);border-inline-start:3px solid var(--dsw-alias-state-business-primary,#1f6feb);border-radius:var(--auriga-radius-md);background:var(--dsw-alias-bg-layer-2,Canvas);box-shadow:var(--auriga-shadow-card);font-size:13px;flex:none;margin:12px 24px 0;animation:auriga-toast-in .18s ease-out}
.auriga-banner[data-level=success]{border-inline-start-color:var(--dsw-alias-state-success-primary,#16a34a)}
.auriga-banner[data-level=warning]{border-inline-start-color:var(--dsw-alias-state-warn-primary,#d97706)}
.auriga-banner[data-level=error]{border-inline-start-color:var(--dsw-alias-state-error-primary,#dc2626)}
.auriga-main>.auriga-banner{margin-inline:24px}
.auriga-tabs-scroll{box-sizing:border-box;flex:none;min-width:0;width:100%;overflow-x:auto}
.auriga-tabs{box-sizing:border-box;min-width:max-content;width:100%;white-space:nowrap}
.auriga-tabs button{flex:none;white-space:nowrap}
.auriga-tabs-fallback{display:flex;gap:4px;border-bottom:1px solid var(--auriga-line)}
.auriga-tabs-fallback>button{font:inherit;cursor:pointer;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:8px 12px;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}
.auriga-tabs-fallback>button[aria-selected=true]{color:var(--dsw-alias-label-primary,inherit);border-bottom-color:var(--dsw-alias-state-business-primary,currentColor);font-weight:600}
.auriga-tabpanel{min-width:0;min-height:0;flex:1;overflow:auto}.auriga-tabpanel[hidden],.auriga-panel-mount>auriga-team-panel[hidden]{display:none!important}
.auriga-tabpanel:has(>.auriga-panel-mount>auriga-team-panel):not([hidden]){display:flex;flex-direction:column;overflow:hidden}
.auriga-panel-mount{display:contents}.auriga-panel-mount>auriga-team-panel{flex:1;min-height:0}
.auriga-home {
  box-sizing: border-box; height: 100%; min-height: 0; min-width: 0; overflow: auto;
  container-type: size;
  --home-ink: var(--dsw-alias-label-primary, CanvasText);
  --home-muted: var(--dsw-alias-label-secondary, var(--home-ink));
  --home-accent: var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, var(--home-ink)));
  --home-surface: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, Canvas));
  --home-base: var(--dsw-alias-bg-base, Canvas);
  --home-line: var(--dsw-alias-border-l3, var(--auriga-line));
  --home-art-base: color-mix(in oklab, var(--home-base) 93%, var(--home-accent));
  --home-art-panel: color-mix(in oklab, var(--home-surface) 76%, var(--home-accent));
  --home-art-edge: color-mix(in oklab, var(--home-accent) 66%, var(--home-ink));
  --home-art-detail: color-mix(in oklab, var(--home-ink) 57%, var(--home-accent));
  --home-art-highlight: color-mix(in oklab, var(--home-ink) 88%, var(--home-accent));
  --home-art-halo: color-mix(in oklab, var(--home-art-edge) 20%, transparent);
}
.auriga-home-inner {
  --home-inset: clamp(14px, 3cqi, 32px);
  --home-radius: calc(var(--auriga-radius-xl) + 4px);
  box-sizing: border-box; width: 100%; max-width: 1264px; margin-inline: auto;
  padding: clamp(12px, 4cqh, 28px) clamp(12px, 3.2cqi, 40px);
  display: grid; gap: clamp(10px, 2.4cqh, 18px);
}
.auriga-home-header, .auriga-home-carousel {
  min-width: 0; border: 1px solid var(--auriga-line); border-radius: var(--home-radius);
  color: var(--home-ink);
}
.auriga-home-header {
  padding: clamp(10px, 2.5cqh, 18px) var(--home-inset);
  background: color-mix(in oklab, var(--home-surface) 65%, Canvas);
}
.auriga-home-masthead {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px;
}
.auriga-home-brand { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 680; }
.auriga-home-brand svg { flex: none; }
.auriga-home-version {
  padding: 4px 8px; border: 1px solid var(--auriga-line); border-radius: var(--auriga-radius-md);
  background: var(--dsw-alias-bg-layer-2, transparent); color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.auriga-home-header h1 {
  margin: clamp(8px, 1.8cqh, 14px) 0 0;
  font-size: clamp(24px, min(4.4cqi, 6.8cqh), 46px); font-weight: 720;
  line-height: 1.14; letter-spacing: -.035em; overflow-wrap: anywhere;
}
.auriga-home-header p {
  margin: 5px 0 0; color: color-mix(in oklab, var(--home-ink) 78%, var(--home-muted));
  font-size: clamp(13px, 1.6cqi, 16px); line-height: 1.5;
}
.auriga-home-states {
  display: flex; flex-wrap: wrap; gap: 6px; padding: 0; margin: 10px 0 0; list-style: none;
}
.auriga-home-state {
  box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; max-width: 100%;
  padding: 3px 8px; border: 1px solid var(--auriga-line); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, transparent); font-size: 12px; line-height: 1.45;
  overflow-wrap: anywhere;
}
.auriga-home-state-label { color: var(--dsw-alias-label-secondary, inherit); }
.auriga-home-state strong { font-weight: 600; }
.auriga-home-state-dot {
  flex: none; width: 6px; height: 6px; border-radius: 50%;
  background: var(--dsw-alias-label-tertiary, currentColor);
}
.auriga-home-state-dot[data-tone="success"] { background: var(--dsw-alias-state-success-primary, #5f8f6a); }
.auriga-home-state-dot[data-tone="warn"] { background: var(--dsw-alias-state-warn-primary, currentColor); }
.auriga-home-carousel {
  position: relative; display: grid; grid-template-rows: 1fr auto;
  box-sizing: border-box; min-height: clamp(210px, min(35cqi, 52cqh), 350px);
  padding: 0 var(--home-inset) 10px; background: var(--home-surface);
}
.auriga-home-poster {
  display: grid; grid-template-columns: minmax(0, 53fr) minmax(0, 47fr);
  align-items: center; min-width: 0; gap: 12px; padding-block: 12px 6px;
}
@keyframes auriga-home-poster-enter {
  from { opacity: .55; transform: translateY(3px); }
  to { opacity: 1; transform: translateY(0); }
}
.auriga-home-poster-text { min-width: 0; overflow-wrap: anywhere; }
.auriga-home-poster-copy { animation: auriga-home-poster-enter .24s ease-out both; }
.auriga-home-poster-sizer { display: none; }
.auriga-home-poster-label {
  display: flex; flex-wrap: wrap; align-items: center; gap: 7px 11px;
  color: var(--home-ink); font-size: clamp(12px, 1.55cqi, 16px); font-weight: 650; line-height: 1.35;
}
.auriga-home-poster-label::before {
  content: ""; flex: none; width: 15px; height: 2px; border-radius: 1px; background: var(--home-art-edge);
}
.auriga-home-poster-badge {
  padding: 3px 7px; border: 1px solid var(--home-line); border-radius: 999px;
  background: color-mix(in oklab, var(--home-surface) 84%, var(--home-accent)); font-size: 11px;
}
.auriga-home-poster h2 {
  margin: 8px 0 0; max-width: 12em; font-size: clamp(21px, min(4cqi, 6cqh), 42px);
  font-weight: 720; line-height: 1.14; letter-spacing: -.033em; text-wrap: balance;
}
.auriga-home-poster p {
  margin: 8px 0 0; max-width: 30em; color: var(--home-muted);
  font-size: clamp(13px, 1.53cqi, 16px); line-height: 1.55; text-wrap: pretty;
}
.auriga-home-art {
  display: block; width: 100%; height: clamp(128px, min(25cqi, 41cqh), 240px);
  pointer-events: none;
  animation: auriga-home-poster-enter .27s ease-out both;
}
.auriga-home-carousel-controls {
  display: flex; align-items: center; justify-content: space-between; gap: 4px;
}
.auriga-home-pages, .auriga-home-arrows { display: flex; align-items: center; gap: 5px; }
.auriga-home-carousel-controls button {
  display: grid; place-items: center; box-sizing: border-box; cursor: pointer;
  font: inherit; color: var(--home-ink);
}
.auriga-home-pages button {
  width: 25px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent;
}
.auriga-home-pages button::before {
  content: ""; width: 7px; height: 7px; border-radius: 999px; background: var(--home-muted);
}
.auriga-home-pages button:hover::before { background: var(--home-ink); }
.auriga-home-pages button[aria-current="true"]::before { width: 18px; background: var(--home-art-edge); }
.auriga-home-arrow {
  width: 32px; height: 32px; padding: 0; border: 1px solid var(--home-line);
  border-radius: 50%; background: var(--home-surface);
}
.auriga-home-arrow:hover { background: var(--home-art-panel); }
.auriga-home-carousel-controls button:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--home-art-edge)); outline-offset: 2px; }
.auriga-home-announcement {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
@container (max-width: 520px) {
  .auriga-home-carousel { min-height: 0; }
  .auriga-home-poster {
    grid-template-columns: minmax(0, 1fr); gap: 8px;
  }
  /* Reserve the tallest wrapped caption so the navigation stays in place. */
  .auriga-home-poster-text { display: grid; align-items: center; }
  .auriga-home-poster-copy, .auriga-home-poster-sizer { grid-area: 1 / 1; }
  .auriga-home-poster-sizer { display: block; visibility: hidden; }
  .auriga-home-poster h2 { max-width: none; font-size: clamp(21px, 5.4cqi, 29px); }
  .auriga-home-art { height: clamp(90px, min(36cqi, 27cqh), 176px); }
}
@container (max-width: 290px) {
  .auriga-home-carousel-controls { flex-wrap: wrap; }
  .auriga-home-pages, .auriga-home-arrows { gap: 2px; }
  .auriga-home-pages button { width: clamp(16px, 7.6cqi, 22px); }
  .auriga-home-pages button::before { max-width: 100%; }
  .auriga-home-arrow { width: 30px; height: 30px; }
}
@container (min-width: 521px) and (max-height: 540px) {
  .auriga-home-inner { padding-block: 10px; gap: 8px; }
  .auriga-home-header { padding-block: 10px; }
  .auriga-home-carousel { min-height: clamp(180px, 48cqh, 220px); }
  .auriga-home-art { height: clamp(100px, 35cqh, 160px); }
}
@media (prefers-reduced-motion: reduce) {
  .auriga-home-poster-copy, .auriga-home-art { animation: none; }
}
.auriga-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px;width:100%;padding-bottom:24px}
.auriga-card{border:1px solid var(--auriga-line);border-radius:12px;padding:18px 20px;display:flex;flex-direction:column;gap:10px;min-width:0;background:var(--dsw-alias-bg-layer-1,transparent)}
.auriga-card header{display:flex;align-items:center;justify-content:space-between;gap:8px}
.auriga-card h3{font-size:15px;font-weight:600;margin:0}
.auriga-card p{margin:0;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.auriga-card dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:0;font-size:13px}
.auriga-card dt{color:var(--dsw-alias-label-tertiary,inherit)}.auriga-card dd{margin:0;overflow-wrap:anywhere}
.auriga-badge{font-size:12px;padding:2px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-secondary,inherit)}
.auriga-row{display:flex;align-items:center;gap:8px;font-size:14px}
.auriga-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary,currentColor)}
.auriga-dot[data-tone=done]{background:var(--dsw-alias-state-success-primary,currentColor)}
.auriga-dot[data-tone=warning]{background:var(--dsw-alias-state-warn-primary,currentColor)}
.auriga-dot[data-tone=error]{background:var(--dsw-alias-state-error-primary,currentColor)}
.auriga-dot[data-tone=ongoing]{background:var(--dsw-alias-state-business-primary,currentColor)}
.auriga-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
.auriga-shell button.auriga-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit)}
.auriga-scan{display:flex;gap:20px;align-items:flex-start;flex-wrap:wrap}
.auriga-scan-side{flex:1;min-width:200px;display:flex;flex-direction:column;gap:8px}
.auriga-lead{color:var(--dsw-alias-label-primary,inherit)!important;font-size:14px!important;font-weight:600}
.auriga-qr{position:relative;width:168px;height:168px;margin:0;flex:none;border:1px solid var(--auriga-line);border-radius:8px;overflow:hidden}
.auriga-qr svg{display:block}
.auriga-qr-empty{display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-2,transparent);text-align:center;font-size:12px;padding:12px;box-sizing:border-box;color:var(--dsw-alias-label-tertiary,inherit)}
.auriga-qr-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:12px;text-align:center;font-weight:600;background:var(--dsw-alias-bg-layer-1,transparent);opacity:.92;color:var(--dsw-alias-label-primary,inherit)}
.auriga-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,inherit))!important}
.auriga-muted{color:var(--dsw-alias-label-tertiary,inherit)!important}
.auriga-ref{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}

.auriga-tabpanel:has(.auriga-cloud-page):not([hidden]){overflow:auto}
.auriga-tabpanel>.auriga-mail-host:has(>.auriga-cloud-page){height:100%}
.auriga-cloud-page{box-sizing:border-box;min-height:100%;display:flex;flex-direction:column;padding-bottom:16px}
.auriga-cloud-head,.auriga-cloud-foot,.auriga-cloud-strip,.auriga-cloud-state{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.auriga-cloud-head,.auriga-cloud-strip{justify-content:space-between}
.auriga-cloud-head strong{font-size:16px;font-weight:600}
.auriga-cloud-state,.auriga-cloud-strip{font-size:13px;color:var(--dsw-alias-label-secondary,inherit);gap:7px}
.auriga-cloud-strip{margin:12px 0;padding:10px 14px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2563eb) 7%,transparent)}
.auriga-cloud-body{margin:auto;text-align:center;padding:24px 0 clamp(32px,9vh,110px);max-width:100%;overflow-wrap:anywhere}
.auriga-cloud-body svg.auriga-cloud-art{display:block;width:min(244px,100%);height:auto;margin:0 auto 14px;color:var(--dsw-alias-state-business-primary,#2563eb);--paper:color-mix(in srgb,currentColor 10%,var(--dsw-alias-bg-layer-1,Canvas))}
.auriga-cloud-body h2{font-size:22px;font-weight:600;line-height:1.4;margin:0}
.auriga-cloud-body p{max-width:380px;margin:9px auto 0;line-height:1.8;font-size:14px;color:var(--dsw-alias-label-secondary,inherit);text-wrap:balance}
.auriga-cloud-body .auriga-cloud-foot{justify-content:center;margin-top:22px}
.auriga-cloud-foot button{min-height:34px;min-width:96px}
.auriga-shell .auriga-cloud-foot button.auriga-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,#2563eb));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,white)}
.auriga-shell .auriga-cloud-foot button.auriga-primary:hover{filter:brightness(.94)}
@media(max-height:540px),(max-width:540px){.auriga-cloud-body svg.auriga-cloud-art{width:min(164px,100%)}.auriga-cloud-body{padding:14px 0}.auriga-cloud-body h2{font-size:19px}}
.auriga-blocked{max-width:520px;margin:32px auto;padding:24px 26px;border:1px solid var(--auriga-line);border-radius:var(--auriga-radius-lg);background:var(--dsw-alias-bg-layer-2,transparent);box-shadow:var(--auriga-shadow-card);display:flex;flex-direction:column;gap:12px}
.auriga-blocked p{margin:0;color:var(--dsw-alias-label-secondary,inherit);font-size:13px}
.auriga-blocked button{align-self:flex-start}
.auriga-brand-name{display:inline-flex;align-items:baseline;font-size:16px;font-weight:700;letter-spacing:.02em;color:var(--dsw-alias-label-primary,inherit);white-space:nowrap}
.auriga-launcher-root{flex:1;min-width:0;position:relative}.auriga-launcher-anchor{width:100%}.auriga-launcher-trigger{user-select:none;display:flex;align-items:center;width:100%;height:44px;gap:8px;padding:6px;border:0;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:14px;cursor:pointer;text-align:left}.auriga-launcher-trigger[data-collapsed="true"]{box-sizing:border-box;width:36px;height:36px;justify-content:center;gap:0;padding:0}.auriga-launcher-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}.auriga-launcher-trigger[data-signed-out="true"]:not([data-collapsed="true"]){height:36px;padding:6px}.auriga-launcher-avatar{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;border-radius:50%;background:var(--dsw-alias-brand-primary,#1f6feb);color:#fff;font-size:12px;font-weight:600;line-height:1;overflow:hidden}.auriga-launcher-avatar[data-signed-out="true"]{background:var(--dsw-alias-bg-skeleton,rgba(128,128,128,.18));color:var(--dsw-alias-label-secondary,inherit)}.auriga-launcher-text{display:flex;flex-direction:row;align-items:baseline;gap:8px;min-width:0;flex:1;line-height:1.25}.auriga-launcher-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}.auriga-launcher-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:none;font-size:12px;font-weight:400;color:var(--dsw-alias-label-primary,inherit);opacity:.82}.auriga-launcher-fallback-menu{position:absolute;left:0;bottom:calc(100% + 6px);min-width:168px;padding:4px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--auriga-line-strong);background:var(--dsw-alias-bg-elevated,#fff);box-shadow:0 8px 24px rgba(0,0,0,.16);z-index:100;display:flex;flex-direction:column;gap:2px}.auriga-launcher-fallback-item{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;cursor:pointer;text-align:left}.auriga-launcher-fallback-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}
.auriga-tools{margin:0;padding-left:18px;font-size:13px;display:grid;gap:4px}
.auriga-app>.auriga-settings,.auriga-tabpanel .auriga-settings{padding:0;height:100%;min-height:0}
.auriga-tabpanel:has(>.auriga-settings):not([hidden]){overflow:hidden;display:flex;flex-direction:column}
.auriga-tabpanel>.auriga-settings{flex:1;min-height:0}
.auriga-tabpanel:has(>.auriga-home):not([hidden]){overflow:hidden;display:flex;flex-direction:column;padding:0}
.auriga-tabpanel>.auriga-home{flex:1;min-height:0}
.auriga-appearance-page{box-sizing:border-box;height:100%;min-height:0;overflow:auto;padding:16px 20px 24px;display:flex;flex-direction:column;gap:12px}
.auriga-appearance-page>:first-child{min-width:0}
.auriga-appearance-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:0 12px;border:1px solid var(--auriga-line);border-radius:8px;font-size:14px}
.auriga-appearance-toggle .auriga-setting-switch:not([aria-checked=true]){background:color-mix(in srgb,var(--dsw-alias-label-secondary,CanvasText) 30%,var(--dsw-alias-bg-layer-1,Canvas));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dsw-alias-label-secondary,CanvasText) 45%,transparent)}
.auriga-appearance-toggle .auriga-setting-switch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,currentColor);outline-offset:2px}
.auriga-appearance-toggle .auriga-setting-switch:disabled{opacity:.5;cursor:default}
.auriga-memory-page{height:100%;min-height:0;overflow:auto;padding:clamp(12px,3vw,32px);box-sizing:border-box;container-type:inline-size}
.auriga-memory-content{max-width:1024px;margin-inline:auto;font-size:14px;line-height:1.5}
.auriga-memory-content .auriga-settings-card{margin-bottom:16px}
.auriga-memory-content .auriga-settings-card-header{flex-wrap:wrap;align-items:center}
.auriga-memory-content .auriga-settings-card-title{margin:0}
.auriga-memory-content .auriga-setting-row{padding-block:8px}
.auriga-memory-content .auriga-setting-row-label{overflow-wrap:anywhere}
.auriga-memory-content .auriga-setting-row-control,.auriga-memory-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;max-width:100%}
.auriga-memory-content .auriga-setting-input{min-width:0}
.auriga-memory-content :is(.auriga-setting-action,.auriga-setting-input,.auriga-setting-switch):focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,currentColor));outline-offset:2px}
.auriga-memory-toggle{display:inline-flex;align-items:center;gap:6px;font-size:13px}
.auriga-memory-toggle .auriga-setting-switch:not([aria-checked=true]){background:var(--dsw-alias-bg-layer-3,GrayText)}
.auriga-memory-toggle .auriga-setting-switch:disabled{opacity:.5;cursor:default}
.auriga-memory-content .auriga-setting-action:not(:disabled):not(.is-primary):hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.auriga-memory-path,.auriga-memory-secret-value{display:block;overflow-wrap:anywhere;white-space:pre-wrap}
.auriga-memory-form{display:grid;gap:8px;margin-top:12px;min-width:0}
.auriga-memory-form label{font-weight:500}
.auriga-memory-list{margin:4px 0 0;padding-inline-start:20px;overflow-wrap:anywhere}
.auriga-memory-diagnostic{margin-top:12px}
.auriga-memory-summary{display:flex;align-items:baseline;gap:8px 20px;flex-wrap:wrap}
.auriga-memory-summary strong{font-variant-numeric:tabular-nums}
@container (max-width:560px){.auriga-memory-content .auriga-setting-row{flex-direction:column;align-items:stretch;gap:8px}.auriga-memory-content .auriga-setting-row-control{justify-content:flex-start}}

@keyframes auriga-qr-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
.auriga-platform-login-dialog{width:min(368px,calc(100vw - 32px));max-width:calc(100vw - 32px);border-radius:16px;box-shadow:0 20px 48px rgba(0,0,0,.18)}
.auriga-login-header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px}
.auriga-login-title{margin:0;font-size:16px;font-weight:600;letter-spacing:-.01em;line-height:1.35;color:var(--dsw-alias-label-primary,inherit);text-align:left}
.auriga-login-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-size:18px;line-height:1;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-content{display:flex;flex-direction:column;gap:14px;min-width:0}
.auriga-login-stage{min-height:248px;display:flex;flex-direction:column;justify-content:center;min-width:0}
.auriga-login-content .auriga-login-card{margin:0;padding:0;border:0;background:transparent;box-shadow:none;gap:12px}
.auriga-login-uac-panel{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;width:100%;min-height:248px;padding:4px 0}
.auriga-login-uac-frame{box-sizing:border-box;position:relative;width:184px;height:184px;padding:12px;flex:none;display:flex;align-items:center;justify-content:center;background:#fff;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 12%,transparent);border-radius:14px;box-shadow:0 6px 20px rgba(0,0,0,.07);overflow:hidden;transition:border-color .2s ease,box-shadow .2s ease}
.auriga-login-uac-frame[data-state="scanned"],.auriga-login-uac-frame[data-state="verifying"]{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 55%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 18%,transparent),0 6px 20px rgba(0,0,0,.06)}
.auriga-login-uac-frame svg{display:block;width:100%;height:100%}
.auriga-login-uac-placeholder{width:100%;height:100%;border-radius:8px;background:linear-gradient(90deg,rgba(128,128,128,.08) 25%,rgba(128,128,128,.16) 50%,rgba(128,128,128,.08) 75%);background-size:200% 100%;animation:auriga-qr-shimmer 1.4s ease-in-out infinite}
.auriga-login-uac-refresh{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;width:100%;height:100%;margin:0;padding:12px;border:0;border-radius:10px;background:rgba(15,23,42,.04);color:#334155;font:inherit;font-size:13px;font-weight:500;line-height:1.35;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-uac-refresh svg{width:22px;height:22px;transition:transform .25s ease}
.auriga-login-uac-refresh:hover{background:rgba(15,23,42,.08);color:#0f172a}
.auriga-login-uac-refresh:hover svg{transform:rotate(90deg)}
.auriga-login-uac-refresh:disabled{opacity:.6;cursor:default}
.auriga-login-uac-overlay{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:14px;text-align:center;font-size:13px;font-weight:600;line-height:1.45;background:rgba(255,255,255,.88);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);color:#0f172a}
.auriga-login-ttl{width:184px;height:3px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 10%,transparent);overflow:hidden}
.auriga-login-ttl>span{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb));transform-origin:left center;transition:transform .2s linear}
.auriga-login-uac-caption{margin:0;font-size:13px;font-weight:500;line-height:1.45;color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-uac-ttl{margin:-4px 0 0;font-size:12px;font-weight:400;line-height:1.4;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.auriga-login-error{margin:0;padding:8px 12px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 10%,transparent);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit);text-align:center;max-width:296px}
.auriga-login-card .auriga-scan{display:flex;flex-direction:column;align-items:center;gap:14px;width:100%}
.auriga-login-card .auriga-qr{align-self:center;width:auto;height:auto;margin:0;border:0;border-radius:0;overflow:visible;background:transparent;display:flex;flex-direction:column;align-items:center}
.auriga-login-card .auriga-qr-frame{position:relative;display:inline-flex;padding:12px;border-radius:14px;background:#fff;border:1px solid color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 12%,transparent);box-shadow:0 6px 20px rgba(0,0,0,.07);overflow:hidden}
.auriga-login-card .auriga-qr svg{display:block}
.auriga-login-card .auriga-qr figcaption{position:static;margin-top:10px;padding:0;text-align:center;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-size:12px}
.auriga-login-card .auriga-qr .auriga-qr-overlay{position:absolute;inset:0;margin:0;border-radius:14px;background:rgba(255,255,255,.88);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);color:#0f172a;font-size:13px;font-weight:600}
.auriga-login-card .auriga-scan form{width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:10px}
.auriga-login-card .auriga-scan form h4{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-card .auriga-scan form label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.auriga-login-card .auriga-scan form input:not([type=checkbox]),.auriga-login-card .auriga-scan form select{box-sizing:border-box;width:100%;padding:8px 11px;border:1px solid var(--auriga-line);border-radius:8px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font:inherit;font-size:13px;transition:border-color .15s ease,box-shadow .15s ease}
.auriga-login-card .auriga-scan form input:not([type=checkbox]):focus,.auriga-login-card .auriga-scan form select:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb));box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#1f6feb)) 20%,transparent)}
.auriga-login-card .auriga-scan form button[type=submit]{width:100%;min-height:38px;margin-top:4px;border-radius:8px;background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary,transparent));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,inherit);font-weight:500;cursor:pointer;transition:filter .15s ease}
.auriga-login-card .auriga-scan form button[type=submit]:hover:not(:disabled){filter:brightness(1.06)}
.auriga-login-card>.auriga-actions{justify-content:center;margin-top:4px}
.auriga-login-switch-wrap{display:flex;justify-content:center;flex-wrap:wrap;gap:8px}
.auriga-login-footer{display:flex;align-items:center;justify-content:center;gap:6px;padding-top:10px;border-top:1px solid var(--auriga-line)}
.auriga-login-footer-sep{width:1px;height:10px;background:color-mix(in srgb,var(--dsw-alias-label-primary,CanvasText) 18%,transparent);flex:none}
.auriga-login-link,.auriga-login-switch,.auriga-login-skip{margin:0;padding:4px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font:inherit;font-size:12px;line-height:1.4;cursor:pointer;transition:background-color .15s ease,color .15s ease}
.auriga-login-link:hover,.auriga-login-switch:hover,.auriga-login-skip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.1));color:var(--dsw-alias-label-primary,inherit)}
.auriga-login-link:disabled,.auriga-login-switch:disabled,.auriga-login-skip:disabled{opacity:.5;cursor:default}
`;
    function failure(reason = 'unavailable') {
      if (
        ![
          'auth',
          'forbidden',
          'missing',
          'unsupported',
          'verification',
          'unavailable',
        ].includes(reason)
      )
        reason = 'unavailable';
      return Object.assign(new Error('Auriga DSH surface unavailable'), {
        reason,
      });
    }
    // Only local categories reach UI state. Server detail/code can contain private data.
    function responseFailure(response, body) {
      if (response.status === 401) return failure('auth');
      if (response.status === 403) return failure('forbidden');
      if (response.status === 404) return failure('missing');
      if (
        response.status === 426 ||
        body?.code === 'plugin.protocol_unsupported'
      )
        return failure('unsupported');
      if (
        [
          'common.unauthenticated',
          'common.validation_failed',
          'common.precondition_failed',
        ].includes(body?.code)
      )
        return failure('verification');
      return failure();
    }
    function localURL(path) {
      const base = new URL(document.baseURI);
      const url = new URL(path, document.baseURI);
      if (
        url.origin !== base.origin ||
        url.protocol !== base.protocol ||
        url.host !== base.host ||
        url.username ||
        url.password
      )
        throw failure('verification');
      return url;
    }
    function bootstrapView(body) {
      if (!['managed', 'standalone', 'connect'].includes(body?.mode))
        throw failure('missing');
      if (body.protocol !== 1) throw failure('unsupported');
      const manifest = body.manifest;
      const version = (value) =>
        typeof value === 'string' &&
        /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
      if (body.mode !== 'managed') {
        const panel = body.localPanel;
        if (
          !['unconfigured', 'connected', 'disconnected'].includes(
            body.status,
          ) ||
          (body.status !== 'unconfigured' &&
            typeof body.connection?.connected !== 'boolean') ||
          panel?.source !== 'package' ||
          panel.entry !== 'auriga/local-panel.js' ||
          !version(body.pluginVersion) ||
          !version(panel.version) ||
          !/^sha384-[A-Za-z0-9+/=]+$/.test(panel.integrity)
        )
          throw failure('verification');
        return {
          mode: body.mode,
          protocol: body.protocol,
          pluginVersion: body.pluginVersion,
          panelVersion: panel.version,
          source: 'package',
          entry: localURL(panel.entry).href,
          integrity: panel.integrity,
          connection: body.connection,
          memberResourcesAvailable: body.memberResourcesAvailable === true,
          fetch:
            body.mode === 'connect'
              ? makeFetch({ fetchBase: localURL('auriga/resources/').href })
              : undefined,
        };
      }
      if (
        !version(body.pluginVersion) ||
        !version(manifest?.version) ||
        typeof body.panelBase !== 'string' ||
        typeof body.fetchBase !== 'string' ||
        !/^[A-Za-z0-9._/-]+$/.test(manifest?.entry) ||
        manifest.entry
          .split('/')
          .some((part) => !part || part === '.' || part === '..')
      )
        throw failure('verification');
      const integrity = manifest.integrity?.[manifest.entry];
      if (
        typeof integrity !== 'string' ||
        !/^sha(256|384|512)-[A-Za-z0-9+/=]+$/.test(integrity)
      )
        throw failure('verification');
      const view = {
        mode: body.mode,
        protocol: body.protocol,
        pluginVersion: body.pluginVersion,
        panelVersion: manifest.version,
        entry: localURL(body.panelBase + manifest.entry).href,
        integrity,
        fetchBase: localURL(body.fetchBase).href,
        source: 'signed',
        resourceDistributionAvailable:
          body.resourceDistributionAvailable === true,
      };
      if (body.resourceIdentity !== undefined) {
        const identity = body.resourceIdentity;
        const uuid =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        if (
          !identity ||
          ![identity.instanceId, identity.tenantId, identity.ownerId].every(
            (id) => typeof id === 'string' && uuid.test(id),
          )
        )
          throw failure('verification');
        view.resourceIdentity = {
          instanceId: identity.instanceId,
          tenantId: identity.tenantId,
          ownerId: identity.ownerId,
        };
      }
      view.fetch = makeFetch(view);
      return view;
    }
    function makeFetch(boot) {
      const base = new URL(boot.fetchBase);
      return (path, init) => {
        if (
          typeof path !== 'string' ||
          /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(path)
        )
          return Promise.reject(
            new TypeError('context.fetch only accepts platform API paths'),
          );
        const url = new URL(path.replace(/^\/+/, ''), base);
        if (
          url.origin !== base.origin ||
          url.protocol !== base.protocol ||
          url.host !== base.host
        )
          return Promise.reject(
            new TypeError('context.fetch only accepts same-origin paths'),
          );
        return fetch(url, {
          ...init,
          credentials: boot.mode === 'managed' ? 'omit' : 'same-origin',
          redirect: 'manual',
        });
      };
    }
    // Uses only the public rc.3 Connection observables. Entry recovery never
    // replaces the native transport or replays a lifecycle/API write.
    function installEntryRecovery(ctx) {
      const connection = ctx.connection;
      if (
        !['state', 'generation'].every(
          (name) =>
            typeof connection?.[name]?.getSnapshot === 'function' &&
            typeof connection?.[name]?.subscribe === 'function',
        )
      ) {
        console.warn(
          'Auriga DSH entry recovery unavailable: Connection observables missing',
        );
        return () => {};
      }
      let base;
      try {
        base = new URL(document.baseURI);
      } catch {
        return () => {};
      }
      if (
        window.top !== window ||
        !['http:', 'https:'].includes(base.protocol) ||
        base.origin !== window.location.origin ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        !(
          /^\/i\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/$/.test(
            base.pathname,
          ) || base.pathname === '/'
        ) ||
        !window.location.pathname.startsWith(base.pathname)
      ) {
        console.info(
          'auriga.entry_recovery ' +
            JSON.stringify({
              event: 'scope_skipped',
              reason: 'unsupported_location',
            }),
        );
        return () => {};
      }
      const key = 'auriga.entry-recovery:' + base.pathname;
      let closed = false,
        navigated = false,
        epoch = 0,
        attempts = 0,
        settled = false;
      let generation = connection.generation.getSnapshot();
      // Timers are cancellable resources; deadlines are facts about this loss
      // cycle and must survive document visibility and browser wake events.
      let request, retryTimer, cycleTimer, deadline, lossStartedAt;
      let availability = false,
        qualifiedShortReads = 0;
      let nextProbeAt = 0;
      const now = () => window.performance.now();
      const trace = (event, reason, status) => {
        try {
          const state = connection.state.getSnapshot();
          console.info(
            'auriga.entry_recovery ' +
              JSON.stringify({
                event,
                reason,
                attempt: attempts,
                phase: availability ? 'availability' : 'short',
                state: ['connected', 'connecting', 'disconnected'].includes(
                  state,
                )
                  ? state
                  : 'initial',
                elapsedMs:
                  lossStartedAt === undefined
                    ? 0
                    : Math.max(0, Math.round(now() - lossStartedAt)),
                ...(Number.isInteger(status) && status >= 100 && status < 600
                  ? { status }
                  : {}),
              }),
          );
        } catch {
          /* diagnostics cannot change recovery or authorization */
        }
      };
      const cleanups = [];
      const cancel = () => {
        epoch++;
        if (request)
          nextProbeAt = Math.max(
            nextProbeAt,
            now() + (availability ? 10000 : 2000),
          );
        request?.abort();
        request = undefined;
        clearTimeout(retryTimer);
        retryTimer = undefined;
        clearTimeout(cycleTimer);
        cycleTimer = undefined;
      };
      const blocked = () => {
        try {
          return window.sessionStorage.getItem(key) !== null;
        } catch {
          return true;
        } // no automatic navigation without the loop fence
      };
      const pending = () =>
        ['connecting', 'disconnected'].includes(
          connection.state.getSnapshot(),
        ) && connection.generation.getSnapshot() === undefined;
      const current = (version) =>
        !closed &&
        !navigated &&
        epoch === version &&
        pending() &&
        deadline !== undefined &&
        now() < deadline &&
        !document.hidden;
      const scheduleProbe = (delay) => {
        const version = epoch;
        const timer = setTimeout(() => {
          if (closed || epoch !== version || retryTimer !== timer) return;
          retryTimer = undefined;
          void probe();
        }, delay);
        retryTimer = timer;
      };
      async function probe() {
        if (
          closed ||
          navigated ||
          request ||
          retryTimer ||
          settled ||
          attempts >= (availability ? 6 : 3) ||
          blocked() ||
          !pending() ||
          document.hidden
        )
          return;
        if (deadline === undefined || now() >= deadline) {
          trace('cycle_stopped', 'deadline');
          settled = true;
          cancel();
          return;
        }
        if (now() < nextProbeAt) {
          scheduleProbe(nextProbeAt - now());
          return;
        }
        const version = epoch,
          readDeadline = Math.min(deadline, now() + 6000),
          controller = new AbortController();
        if (cycleTimer === undefined) {
          const until = deadline;
          cycleTimer = setTimeout(() => {
            if (closed || epoch !== version || deadline !== until) return;
            trace('cycle_stopped', 'deadline');
            settled = true;
            cancel();
          }, deadline - now());
        }
        request = controller;
        attempts++;
        trace('probe_started', 'read_only');
        let abort;
        const cancelled = new Promise((_, reject) => {
          abort = () => reject(new Error('entry probe cancelled'));
          controller.signal.addEventListener('abort', abort, { once: true });
        });
        const readTimer = setTimeout(() => {
          if (request !== controller) return;
          trace('probe_timed_out', 'read_deadline');
          controller.abort();
        }, readDeadline - now());
        let outcome = 'stop';
        let status;
        try {
          outcome = await Promise.race([
            (async () => {
              // The existing exact health route bypasses interaction activity;
              // probing the native document would incorrectly touch idle time.
              const response = await fetch(
                new URL('_auriga/health', base).href,
                {
                  method: 'GET',
                  credentials: 'same-origin',
                  redirect: 'error',
                  cache: 'no-store',
                  headers: { Accept: 'application/problem+json' },
                  signal: controller.signal,
                },
              );
              status = response.status;
              if (
                [502, 503].includes(response.status) ||
                (!availability && response.status === 504)
              )
                return 'retry';
              if (
                response.status !== 401 ||
                response.headers.get('X-Auriga-Instance-Entry') !==
                  'required' ||
                !response.headers
                  .get('Content-Type')
                  ?.startsWith('application/problem+json')
              )
                return 'stop';
              const problem = await response.json().catch(() => null);
              return problem?.code === 'edge.unauthorized' &&
                problem.status === 401 &&
                problem.detail === 'instance cookie required'
                ? 'recover'
                : 'stop';
            })(),
            cancelled,
          ]);
        } catch (error) {
          outcome =
            controller.signal.aborted || error?.name === 'AbortError'
              ? 'stop'
              : 'retry';
        } finally {
          clearTimeout(readTimer);
          // Browser timers may run after a response continuation. The deadline
          // remains authoritative for HTTP, body and network-error completion.
          if (now() >= readDeadline) {
            outcome = 'stop';
            if (!controller.signal.aborted) {
              trace('probe_timed_out', 'read_deadline');
              controller.abort();
            }
          }
          controller.signal.removeEventListener('abort', abort);
          if (request === controller) request = undefined;
        }
        trace('probe_completed', outcome, status);
        if (!current(version)) return;
        if (outcome === 'recover' && !controller.signal.aborted && !blocked()) {
          navigated = true;
          trace('navigation', 'edge_entry_required');
          cancel();
          // The top-level GET receives edge's fixed normal-open recovery page.
          // That page owns the tab marker and trusted cross-origin portal hop.
          window.location.replace(base.href);
        } else if (outcome === 'retry') {
          if (
            !availability &&
            !controller.signal.aborted &&
            (status === undefined || [502, 503].includes(status))
          )
            qualifiedShortReads++;
          // A missing edge is not an authentication verdict. Only three
          // completed availability failures admit the three low-frequency reads.
          // Their absolute cap remains anchored to the original connection loss.
          if (!availability && attempts === 3 && qualifiedShortReads === 3) {
            availability = true;
            trace('availability_wait', 'edge_unavailable', status);
          }
          if (attempts < (availability ? 6 : 3)) {
            const delay = availability ? 10000 : 2000;
            nextProbeAt = now() + delay;
            scheduleProbe(delay);
          } else {
            trace('cycle_stopped', 'attempt_limit', status);
            settled = true;
            clearTimeout(cycleTimer);
            cycleTimer = undefined;
          }
        } else {
          trace('cycle_stopped', 'non_entry_reply', status);
          settled = true;
          clearTimeout(cycleTimer);
          cycleTimer = undefined;
        }
      }
      const changed = (trigger = 'connection') => {
        if (closed) return;
        trace('trigger', trigger);
        const next = connection.generation.getSnapshot();
        if (next !== generation) {
          cancel();
          generation = next;
          attempts = 0;
          settled = false;
          deadline = undefined;
          lossStartedAt = undefined;
          availability = false;
          qualifiedShortReads = 0;
          nextProbeAt = 0;
        }
        if (connection.state.getSnapshot() === 'connected' && next) {
          cancel();
          attempts = 0;
          settled = false;
          deadline = undefined;
          lossStartedAt = undefined;
          availability = false;
          qualifiedShortReads = 0;
          nextProbeAt = 0;
          try {
            window.sessionStorage.removeItem(key);
          } catch {
            /* retain fail-closed loop fence */
          }
        } else if (!pending()) cancel();
        else {
          lossStartedAt ??= now();
          deadline ??= lossStartedAt + 60000;
          if (document.hidden) cancel();
          else void probe();
        }
      };
      const resume = (trigger) => {
        if (!closed && !request) {
          changed(trigger);
        }
      };
      const stop = () => {
        if (closed) return;
        closed = true;
        trace('disposed', 'lifecycle');
        cancel();
        cleanups
          .splice(0)
          .reverse()
          .forEach((cleanup) => cleanup());
      };
      cleanups.push(
        connection.state.subscribe(() => changed('state')),
        connection.generation.subscribe(() => changed('generation')),
      );
      for (const event of ['focus', 'online']) {
        const wake = () => resume(event);
        window.addEventListener(event, wake);
        cleanups.push(() => window.removeEventListener(event, wake));
      }
      const visibility = () => changed('visibility');
      document.addEventListener('visibilitychange', visibility);
      cleanups.push(() =>
        document.removeEventListener('visibilitychange', visibility),
      );
      window.addEventListener('pagehide', stop);
      cleanups.push(() => window.removeEventListener('pagehide', stop));
      trace('installed', 'public_connection');
      changed('initial');
      return stop;
    }
    return {
      inject: ['slots', 'locale', 'theme'],
      apply(ctx) {
        const dedicatedHost = globalThis.__AURIGA_DEDICATED_BROWSER__;
        const DedicatedInbox = dedicatedHost?.inbox(ctx, React, primitives);
        const hostFetch = async (input, options) => {
          if (!dedicatedHost) return fetch(input, options);
          const url = localURL(input).href;
          if (url === localURL('auriga/settings/network-preferences').href) {
            const result = await dedicatedHost.messagePreferences(
              options?.body ? JSON.parse(options.body) : undefined,
              options?.signal,
            );
            if (result.ok) return Response.json(result.value);
            const status = result.error?.code === 'common.conflict' ? 409 : 503;
            return Response.json({ reason: result.error?.code }, { status });
          }
          if ((options?.method ?? 'GET') !== 'GET')
            return fetch(input, options);
          if (url === localURL('auriga/shell/messaging/snapshot').href) {
            const state = await dedicatedHost.readStatus(options?.signal);
            return Response.json({
              receivePreferenceRevision: state.receivePreferenceRevision,
            });
          }
          const shell = url === localURL('auriga/shell/status').href;
          if (!shell && url !== localURL('auriga/settings/state').href)
            return fetch(input, options);
          const status = await dedicatedHost.readStatus(options?.signal);
          if (shell)
            return Response.json({
              mode: 'managed',
              configured: true,
              loggedIn: true,
              connected: true,
              account: {
                subject: status.subject,
                displayName: 'Auriga 托管身份',
              },
              network: {
                connected: status.messagingReady === true,
                role: status.role,
                systemAddress: status.systemAddress,
              },
              capabilities: { consent: false },
            });
          return Response.json({
            mode: 'managed',
            deployment: 'cloud',
            platformOrigin: window.location.origin,
            activeOrigin: window.location.origin,
            messagingConfigured: status.messagingConfigured,
            exportAvailable: false,
          });
        };
        globalThis.__AURIGA_SHARED_BROWSER__?.installMessaging(
          ctx,
          React,
          primitives,
        );
        // Resolve optional RPC services by their full names. Reading a property
        // on the remote namespace still requires a Cordis inject declaration.
        const getPluginManager = () => ctx.get?.('remote.pluginManager');
        const listInstalled = async () => {
          try {
            const result = await ctx.get?.('remote.pluginInventory')?.list();
            if (result?.ok === true) {
              try {
                const bundles = await getPluginManager()?.listBundles?.();
                if (bundles?.ok === true && Array.isArray(bundles.value))
                  return {
                    ...result.value,
                    bundles: bundles.value.map((row) => ({
                      name: row.name,
                      version: row.version,
                      rows: row.rows?.map((entry) => ({
                        moduleName: entry.moduleName,
                      })),
                    })),
                  };
              } catch {
                /* Public inventory remains usable when management metadata is unavailable. */
              }
              return result.value;
            }
          } catch {
            /* Host errors must not cross the panel boundary. */
          }
          throw failure();
        };
        const createNativePluginManager = () => {
          const managementErrorZh = {
            'management-required': '插件管理所需，无法停用或卸载。',
            unaddressable: '该组件没有可管理的配置项。',
            'unknown-plugin': '找不到该插件。',
            'invalid-spec': '插件名称或版本格式无效。',
            'ambiguous-install': '安装请求匹配了多个插件。',
            'not-bundle': '此包未声明为插件组合包。',
            'not-removable': '此插件无法卸载。',
            'stop-profile': '请先关闭当前运行环境。',
            'bundle-in-use': '此插件仍在使用中。',
            'stale-approval': '确认已过期，请重新操作。',
            'incompatible-version': '此插件与当前 DSH 版本不兼容。',
            'operation-error': 'DSH 报告了插件操作错误。',
          };
          const formatNativeError = (error) => {
            if (error == null || error === '') return undefined;
            if (typeof error === 'string') return error;
            if (typeof error === 'object') {
              const message =
                (typeof error.message === 'string' && error.message.trim()) ||
                (typeof error.diagnostic === 'string' &&
                  error.diagnostic.trim()) ||
                '';
              const code =
                typeof error.code === 'string' ? error.code.trim() : '';
              if (
                !ctx.locale.getLocale().active.startsWith('en') &&
                Object.hasOwn(managementErrorZh, code)
              ) {
                const status = managementErrorZh[code];
                return message && message !== code
                  ? `${status} ${message}`
                  : status;
              }
              if (message && code && message !== code)
                return `${message} (${code})`;
              if (message) return message;
              if (code) return code;
            }
            return String(error);
          };
          const unwrap = (res) => {
            if (res?.ok !== true)
              throw new Error(
                formatNativeError(res?.error) || 'plugin_rpc_failed',
              );
            if (res.value?.error)
              throw new Error(
                formatNativeError(res.value.error) || 'plugin_rpc_failed',
              );
            return res.value;
          };
          const unwrapList = (res, label) => {
            if (res?.ok !== true)
              throw new Error(
                formatNativeError(res?.error) || `${label}_failed`,
              );
            if (!Array.isArray(res.value)) throw new Error(`${label}_invalid`);
            return res.value;
          };
          return {
            async inspect(packageName) {
              const api = getPluginManager();
              if (!api || typeof api.listBundles !== 'function') return null;
              const [bundlesRes, pluginsRes] = await Promise.all([
                api.listBundles(),
                typeof api.listPlugins === 'function'
                  ? api.listPlugins()
                  : Promise.resolve({ ok: true, value: [] }),
              ]);
              const bundles = unwrapList(bundlesRes, 'list_bundles');
              const plugins =
                typeof api.listPlugins === 'function'
                  ? unwrapList(pluginsRes, 'list_plugins')
                  : [];
              const row = bundles.find((item) => item?.name === packageName);
              if (!row) return null;
              const byEntryId = new Map();
              for (const entry of plugins) {
                if (entry?.entryId) byEntryId.set(entry.entryId, entry);
              }
              const members = Array.isArray(row.rows) ? row.rows : [];
              const seen = new Set();
              const components = [];
              for (const member of members) {
                const live = member?.entryId
                  ? byEntryId.get(member.entryId)
                  : undefined;
                const entryId = live?.entryId ?? member?.entryId;
                const identity =
                  entryId ||
                  member?.rowId ||
                  live?.moduleName ||
                  member?.moduleName;
                if (!identity || seen.has(identity)) continue;
                seen.add(identity);
                components.push({
                  entryId: entryId || undefined,
                  moduleName:
                    live?.moduleName ?? member?.moduleName ?? row.name,
                  title:
                    live?.title ?? member?.title ?? live?.name ?? member?.name,
                  description: live?.description ?? member?.description,
                  meta: member?.meta ?? live?.meta,
                  enabled: Boolean(live?.enabled ?? member?.enabled),
                  fiberPhase: live?.fiberPhase ?? member?.fiberPhase,
                  error: formatNativeError(live?.error ?? member?.error),
                });
              }
              return {
                name: row.name,
                version: row.version,
                description: row.description,
                meta: row.meta,
                enabled: Boolean(row.enabled),
                installed: Boolean(row.installed),
                removable: row.removable !== false,
                source: typeof row.source === 'string' ? row.source : undefined,
                error: formatNativeError(row.error),
                components,
              };
            },
            async setBundleEnabled(name, enabled) {
              const api = getPluginManager();
              if (!api || typeof api.setBundleEnabled !== 'function')
                throw new Error('plugin_manager_unavailable');
              // Host PluginManager uses positional args, not an options object.
              const value = unwrap(await api.setBundleEnabled(name, enabled));
              return {
                restartRequired: value?.application === 'restart-required',
              };
            },
            async setPluginEnabled(entryId, enabled) {
              const api = getPluginManager();
              if (!api || typeof api.setPluginEnabled !== 'function')
                throw new Error('plugin_manager_unavailable');
              const value = unwrap(
                await api.setPluginEnabled(entryId, enabled),
              );
              return {
                restartRequired: value?.application === 'restart-required',
              };
            },
            async removeBundle(name) {
              const api = getPluginManager();
              if (!api || typeof api.removeBundle !== 'function')
                throw new Error('plugin_manager_unavailable');
              const value = unwrap(await api.removeBundle(name));
              return {
                restartRequired: value?.application === 'restart-required',
              };
            },
          };
        };
        const nativePluginManager = createNativePluginManager();
        const memberRequest = async (action, input, signal) => {
          let csrf;
          if (input !== undefined) {
            const status = await fetch(localURL('auriga/shell/status'), {
              signal,
              credentials: 'same-origin',
              redirect: 'error',
              cache: 'no-store',
            });
            if (!status.ok) throw failure('auth');
            const state = await status.json();
            if (!state.loggedIn || !state.csrf) throw failure('auth');
            csrf = state.csrf;
          }
          const response = await fetch(
            localURL('auriga/resources/local/' + action),
            {
              signal,
              credentials: 'same-origin',
              redirect: 'error',
              cache: 'no-store',
              ...(input === undefined
                ? {}
                : {
                    method: 'POST',
                    headers: {
                      'content-type': 'application/json',
                      'X-Auriga-CSRF': csrf,
                    },
                    body: JSON.stringify(input),
                  }),
            },
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok) {
            const code = body.code;
            const reason = [
              'resource.signature_invalid',
              'resource.digest_mismatch',
            ].includes(code)
              ? 'verification'
              : code === 'resource.storage_unavailable'
                ? 'setup'
                : ['common.conflict', 'common.precondition_failed'].includes(
                      code,
                    )
                  ? 'conflict'
                  : response.status === 401
                    ? 'auth'
                    : response.status === 403
                      ? 'forbidden'
                      : 'unavailable';
            throw Object.assign(failure(reason), {
              reason,
              resourceReason: body.reason,
              trace: /^[a-f0-9]{32}$/.test(body.trace_id)
                ? body.trace_id
                : undefined,
            });
          }
          return body;
        };
        const memberResources = {
          list: (signal) => memberRequest('installations', undefined, signal),
          apply: (input, signal) => memberRequest('actions', input, signal),
        };
        let disposed = false;
        const cleanups = [];
        const own = (cleanup) => {
          if (typeof cleanup !== 'function') return undefined;
          let active = true;
          const once = () => {
            if (active) {
              active = false;
              cleanup();
            }
          };
          cleanups.push(once);
          return once;
        };
        // Both Cordis disposal and an explicit host disposal are idempotent.
        const effect = (install, label) => {
          const cleanup = own(install());
          ctx.effect?.(() => cleanup, label);
        };
        effect(
          () =>
            ctx.inject?.(['connection'], (scope) => {
              scope.effect(
                () => installEntryRecovery(scope),
                'auriga-shell: entry recovery',
              );
            }),
          'auriga-shell: entry connection',
        );
        effect(
          () => ctx.locale.register(NS, { zh, en }),
          'auriga-shell: dictionaries',
        );
        const t = ctx.locale.bind(NS);
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        own(() => style.remove());
        const hostScheme = (snapshot) =>
          ['dark', 'light'].includes(snapshot?.active?.colorScheme)
            ? snapshot.active.colorScheme
            : undefined;
        const listeners = new Set();
        const state = {
          locale: ctx.locale.getLocale().active,
          theme: hostScheme(ctx.theme?.getTheme()),
          toast: undefined,
        };
        const emit = () => {
          if (!disposed) listeners.forEach((fn) => fn());
        };
        effect(
          () =>
            ctx.on('locale/change', (snapshot) => {
              state.locale = snapshot.active;
              emit();
            }),
          'auriga-shell: locale',
        );
        effect(
          () =>
            ctx.on('theme/change', (snapshot) => {
              state.theme = hostScheme(snapshot);
              emit();
            }),
          'auriga-shell: theme',
        );
        const controllers = new Set();
        const timers = new Set();
        const scripts = new Set();
        const later = (fn, delay) => {
          const timer = setTimeout(() => {
            timers.delete(timer);
            fn();
          }, delay);
          timers.add(timer);
          return timer;
        };
        const clearTimer = (timer) => {
          clearTimeout(timer);
          timers.delete(timer);
        };
        // Profile-local presentation only. No receipts, platform identity or
        // mutation capability is stored or inferred from these native rows.
        let nativeSnapshot;
        let nativePending;
        let nativeFailed = false;
        let nativeReadAt = 0;
        const readNativeInventory = (refresh = false) => {
          if (disposed || nativePending) return nativePending;
          const complete =
            !nativeFailed &&
            nativeSnapshot?.availability.plugins === 'available' &&
            nativeSnapshot?.availability.skills === 'available';
          if (
            !refresh &&
            nativeReadAt &&
            Date.now() - nativeReadAt < (complete ? 30_000 : 2_000)
          )
            return;
          const controller = new AbortController();
          controllers.add(controller);
          const timeout = later(() => controller.abort(), 10_000);
          nativePending = Promise.resolve()
            .then(async () => {
              const response = await fetch(
                localURL('auriga/resources/catalog/local-inventory'),
                {
                  credentials: 'same-origin',
                  redirect: 'error',
                  cache: 'no-store',
                  signal: controller.signal,
                  ...(refresh
                    ? { headers: { 'X-Auriga-Inventory-Refresh': '1' } }
                    : {}),
                },
              );
              if (!response.ok) {
                if ([401, 403].includes(response.status))
                  nativeSnapshot = undefined;
                throw failure();
              }
              const value = await response.json();
              if (
                !Array.isArray(value?.localResources) ||
                value.localResources.length > 10000 ||
                !['plugins', 'skills'].every((kind) =>
                  ['available', 'unknown'].includes(
                    value.localInventory?.[kind],
                  ),
                )
              )
                throw failure();
              const rows = new Map();
              for (const row of value.localResources) {
                if (
                  !['skill', 'plugin'].includes(row?.kind) ||
                  typeof row.name !== 'string' ||
                  !row.name ||
                  row.name.length > 1024
                )
                  throw failure();
                const id = row.kind + ':' + row.name;
                rows.set(id, {
                  id,
                  kind: row.kind,
                  name: row.name,
                  enabled:
                    typeof row.enabled === 'boolean' ? row.enabled : undefined,
                  version:
                    typeof row.version === 'string'
                      ? row.version.slice(0, 128)
                      : '',
                });
              }
              // A partial observation does not prove a previous row was removed.
              for (const row of nativeSnapshot?.rows ?? []) {
                if (
                  !rows.has(row.id) &&
                  value.localInventory[
                    row.kind === 'plugin' ? 'plugins' : 'skills'
                  ] === 'unknown'
                )
                  rows.set(row.id, row);
              }
              if (!disposed && !controller.signal.aborted) {
                nativeSnapshot = {
                  rows: [...rows.values()],
                  availability: value.localInventory,
                };
                nativeFailed = false;
              }
            })
            .catch(() => {
              nativeFailed = true;
            })
            .finally(() => {
              nativeReadAt = Date.now();
              nativePending = undefined;
              clearTimer(timeout);
              controllers.delete(controller);
              emit();
            });
          emit();
          return nativePending;
        };
        const requestBootstrap = async (signal) => {
          if (dedicatedHost) {
            const status = await dedicatedHost.readStatus(signal);
            return {
              mode: 'managed',
              source: 'native',
              connection: { connected: true },
              messagingConfigured: status.messagingConfigured,
            };
          }
          const controller = new AbortController();
          controllers.add(controller);
          const abort = () => controller.abort();
          signal.addEventListener('abort', abort, { once: true });
          const timer = later(abort, 15_000);
          try {
            if (disposed || signal.aborted) throw failure();
            // An abort race also settles non-cooperative host fetch implementations.
            return await Promise.race([
              (async () => {
                const response = await fetch(localURL('auriga/bootstrap'), {
                  credentials: 'same-origin',
                  cache: 'no-store',
                  redirect: 'error',
                  signal: controller.signal,
                });
                const body = await response.json().catch(() => ({}));
                if (!response.ok) throw responseFailure(response, body);
                return bootstrapView(body);
              })(),
              new Promise((_, reject) =>
                controller.signal.addEventListener(
                  'abort',
                  () => reject(failure()),
                  { once: true },
                ),
              ),
            ]);
          } catch (error) {
            throw failure(error?.reason);
          } finally {
            clearTimer(timer);
            signal.removeEventListener('abort', abort);
            controllers.delete(controller);
          }
        };
        let panelPending;
        const ensurePanel = (boot, signal) => {
          if (disposed || signal.aborted) return Promise.reject(failure());
          const identity = `${boot.source}:${boot.entry}:${boot.integrity}`;
          let pending = panelPending;
          if (pending && pending.identity !== identity)
            return Promise.reject(failure('verification'));
          let script;
          if (!pending) {
            const existing = customElements.get(ELEMENT);
            if (existing)
              return loadedPanels.get(existing) === identity
                ? Promise.resolve()
                : Promise.reject(failure('verification'));
            // A fresh URL fragment isolates this attempt in the browser module map.
            // The network resource and its manifest SRI remain unchanged.
            const moduleURL = new URL(boot.entry);
            moduleURL.hash =
              'auriga-' +
              Array.from(
                window.crypto.getRandomValues(new Uint32Array(4)),
                (n) => n.toString(16),
              ).join('-');
            const el = document.createElement('script');
            el.type = 'module';
            el.src = moduleURL.href;
            el.integrity = boot.integrity;
            el.crossOrigin = 'anonymous';
            el.dataset.aurigaPanel = '';
            const waiters = new Set();
            const finish = (error) => {
              if (!scripts.delete(el)) return;
              panelPending = undefined;
              clearTimer(timer);
              el.onload = null;
              el.onerror = null;
              el.remove();
              for (const settle of waiters) settle(error);
            };
            const cancel = () => finish(failure());
            const timer = later(cancel, 10_000);
            scripts.add(el);
            el.onload = async () => {
              try {
                // onload proves this exact URL passed browser SRI. Import the same
                // cached module namespace, never a second unverified module URL.
                const module = await import(moduleURL.href);
                if (!scripts.has(el) || disposed) return;
                const Constructor = module.AurigaTeamPanel;
                if (
                  typeof Constructor !== 'function' ||
                  !(Constructor.prototype instanceof window.HTMLElement) ||
                  customElements.get(ELEMENT) !== Constructor
                )
                  throw failure('verification');
                loadedPanels.set(Constructor, identity);
                finish();
              } catch {
                finish(failure('verification'));
              }
            };
            el.onerror = cancel;
            el.cancel = cancel;
            panelPending = pending = { identity, waiters, cancel };
            script = el;
          }
          return new Promise((resolve, reject) => {
            const settle = (error) => {
              signal.removeEventListener('abort', abort);
              pending.waiters.delete(settle);
              if (error) reject(error);
              else resolve();
            };
            const abort = () => {
              settle(failure());
              if (pending.waiters.size === 0) pending.cancel();
            };
            pending.waiters.add(settle);
            signal.addEventListener('abort', abort, { once: true });
            if (script) document.head.append(script);
          });
        };

        const useHostState = () => {
          const [, bump] = React.useReducer((n) => n + 1, 0);
          React.useEffect(() => {
            listeners.add(bump);
            return () => listeners.delete(bump);
          }, []);
          return state;
        };
        let readyBoot;
        let selectedTab = 'overview';
        let panelElement;
        let detachPanel;
        const useBootstrap = (panel = false) => {
          const [phase, setPhase] = React.useState(() =>
            readyBoot
              ? { status: 'ready', boot: readyBoot }
              : { status: 'loading' },
          );
          const [attempt, setAttempt] = React.useState(0);
          React.useEffect(() => {
            if (readyBoot && attempt === 0) {
              setPhase((current) =>
                current.boot === readyBoot && current.status === 'ready'
                  ? current
                  : { status: 'ready', boot: readyBoot },
              );
              return;
            }
            let alive = true;
            let currentBoot;
            const controller = new AbortController();
            setPhase({ status: 'loading' });
            requestBootstrap(controller.signal)
              .then(async (boot) => {
                currentBoot = boot;
                if (panel && boot.source !== 'native' && alive && !disposed) {
                  setPhase({ status: 'loading', boot });
                  await ensurePanel(boot, controller.signal);
                  if (alive && !disposed) readyBoot = boot;
                }
                if (alive && !disposed) setPhase({ status: 'ready', boot });
              })
              .catch((error) => {
                if (alive && !disposed)
                  setPhase({
                    status: 'error',
                    reason: error?.reason ?? 'unavailable',
                    boot: currentBoot,
                  });
              });
            return () => {
              alive = false;
              controller.abort();
            };
          }, [attempt]);
          return [phase, () => setAttempt((n) => n + 1)];
        };
        const notice = (phase, retry, refresh = false) =>
          h(
            'div',
            {
              className: 'auriga-shell-status',
              role: phase.status === 'error' ? 'alert' : 'status',
              'aria-live': 'polite',
            },
            h(
              'span',
              null,
              t(
                phase.status === 'loading'
                  ? 'loading'
                  : phase.status === 'ready'
                    ? phase.boot.source === 'package'
                      ? phase.boot.connection
                        ? phase.boot.connection.connected
                          ? 'connected'
                          : 'disconnected'
                        : 'unconfigured'
                      : 'ready'
                    : phase.reason,
              ),
            ),
            phase.status !== 'loading' &&
              h(
                'button',
                { type: 'button', onClick: retry },
                t(refresh && phase.status === 'ready' ? 'refresh' : 'retry'),
              ),
          );
        const consentRequest = async (action, input) => {
          const write = input !== undefined;
          let csrf;
          {
            const channel = statusChannels[shellStatusPath];
            let state = channel.get().value;
            if (write || !state) state = await channel.read();
            if (!state) throw failure();
            if (state.capabilities?.consent !== true) {
              if (!write) return null;
              throw failure('auth');
            }
            if (
              write &&
              (!state.loggedIn || (state.mode !== 'managed' && !state.csrf))
            )
              throw failure('auth');
            csrf = state.csrf;
          }
          const response = await fetch(
            localURL('auriga/shell/consent/' + action),
            {
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              ...(write
                ? {
                    method: 'POST',
                    headers: {
                      'content-type': 'application/json',
                      ...(csrf ? { 'X-Auriga-CSRF': csrf } : {}),
                    },
                    body: JSON.stringify(input),
                  }
                : {}),
            },
          );
          const body = await response.json().catch(() => ({}));
          if (!response.ok)
            throw Object.assign(failure(), {
              reason: body.reason === 'cooldown' ? 'cooldown' : 'unavailable',
            });
          return body;
        };
        const consentBridge = {
          snapshot: () => consentRequest('snapshot'),
          decide: (input) => consentRequest('decide', input),
          setDefault: (layer, mode) =>
            consentRequest('default', { layer, mode }),
          revoke: (input) => consentRequest('revoke', input),
        };
        function ConsentSection({ settings = false, receiveAtNode = false }) {
          useHostState();
          const api = consentBridge;
          const readSnapshot = async () => {
            const snapshot = await api.snapshot();
            if (snapshot === null) return null;
            if (
              !snapshot ||
              !Array.isArray(snapshot.pending) ||
              !Array.isArray(snapshot.rules) ||
              !Number.isSafeInteger(snapshot.policyRevision) ||
              !snapshot.defaults ||
              !['conversation', 'execution'].every((layer) =>
                ['ask_each', 'same_org', 'allowlist', 'deny_all'].includes(
                  snapshot.defaults[layer],
                ),
              ) ||
              snapshot.organization?.available !== true ||
              typeof snapshot.organization.revision !== 'string' ||
              !['conversation', 'execution'].every((layer) =>
                ['allow', 'ask_each', 'deny_all'].includes(
                  snapshot.organization[layer],
                ),
              )
            )
              throw failure();
            return snapshot;
          };
          const [view, setView] = React.useState(null);
          const [status, setStatus] = React.useState('checking');
          const [revision, reload] = React.useReducer((n) => n + 1, 0);
          const [scopes, setScopes] = React.useState({});
          const [listQuery, setListQuery] = React.useState({
            allow_source: '',
            block: '',
          });
          const [openSelect, setOpenSelect] = React.useState('');
          const active = React.useRef(false);
          const busy = React.useRef(false);
          const generation = React.useRef(0);
          React.useEffect(() => {
            generation.current++;
            active.current = true;
            let current = true;
            setView(null);
            setStatus('checking');
            setOpenSelect('');
            if (api) {
              Promise.resolve()
                .then(() => readSnapshot())
                .then(
                  (snapshot) => {
                    if (current) {
                      setView(snapshot);
                      setStatus(snapshot === null ? 'unsupported' : 'ready');
                    }
                  },
                  () => {
                    if (current) setStatus('failed');
                  },
                );
            }
            return () => {
              current = false;
              active.current = false;
            };
          }, [api, revision]);
          React.useEffect(() => {
            if (!openSelect) return;
            const close = () => setOpenSelect('');
            const timer = setTimeout(() => {
              document.addEventListener('click', close);
            }, 0);
            return () => {
              clearTimeout(timer);
              document.removeEventListener('click', close);
            };
          }, [openSelect]);
          const change = async (operation) => {
            if (busy.current || !active.current) return;
            const attempt = generation.current;
            const current = () =>
              active.current && generation.current === attempt;
            busy.current = true;
            setStatus('loading');
            setView(null);
            try {
              await operation();
              if (!current()) return;
              const snapshot = await readSnapshot();
              if (current()) {
                setView(snapshot);
                setStatus(snapshot === null ? 'unsupported' : 'ready');
              }
            } catch (error) {
              // A rejected or uncertain write is never replayed automatically.
              if (current()) {
                setView(null);
                setStatus(error?.reason === 'cooldown' ? 'cooldown' : 'failed');
              }
            } finally {
              busy.current = false;
            }
          };
          const layerName = (layer) =>
            t(
              layer === 'conversation' ? 'conversationLayer' : 'executionLayer',
            );
          const layers = receiveAtNode
            ? ['execution']
            : ['conversation', 'execution'];
          const sourceName = (source) =>
            `${source.realm}.${source.node} / ${source.userId}`;
          const memberPrimary = (source) => {
            for (const key of ['displayName', 'name', 'userId']) {
              const value = source?.[key];
              if (typeof value === 'string' && value.trim())
                return value.trim();
            }
            return '';
          };
          const memberSecondary = (source) => {
            for (const key of ['empNo', 'employeeNo']) {
              const value = source?.[key];
              if (typeof value === 'string' && value.trim())
                return value.trim();
            }
            const node = [source?.realm, source?.node]
              .filter((v) => typeof v === 'string' && v.trim())
              .join('.');
            return node;
          };
          const memberDepartment = (source) => {
            const value = source?.department;
            return typeof value === 'string' && value.trim()
              ? value.trim()
              : '';
          };
          const modeOptions = [
            'ask_each',
            'same_org',
            'allowlist',
            'deny_all',
          ].map((mode) => ({
            value: mode,
            label: t(mode),
            description: t(mode + 'Hint'),
          }));
          const iconSvg = (paths, size = 18) =>
            h(
              'svg',
              {
                width: size,
                height: size,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.8,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
                'aria-hidden': true,
                className: 'auriga-settings-card-icon',
              },
              ...paths.map((d, i) => h('path', { key: i, d })),
            );
          const settingsContent =
            status === 'ready' &&
            h(
              React.Fragment,
              null,
              h(
                'section',
                { className: 'auriga-settings-card' },
                h(
                  'div',
                  { className: 'auriga-settings-card-header' },
                  h(
                    'div',
                    { className: 'auriga-settings-card-brand' },
                    iconSvg([
                      'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
                      'm9 12 2 2 4-4',
                    ]),
                    h(
                      'span',
                      { className: 'auriga-settings-card-title' },
                      t('defaultPolicy'),
                    ),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'auriga-setting-action is-quiet is-compact',
                      onClick: () => reload(),
                    },
                    t('refresh'),
                  ),
                ),
                h(
                  'div',
                  { className: 'auriga-settings-card-body' },
                  ...layers.map((layer) => {
                    const locked = view.organization[layer] !== 'allow';
                    const value = locked
                      ? view.organization[layer]
                      : view.defaults[layer];
                    return h(
                      'div',
                      { key: layer },
                      h(
                        'div',
                        { className: 'auriga-setting-row' },
                        h(
                          'div',
                          { className: 'auriga-setting-row-meta' },
                          h(
                            'div',
                            { className: 'auriga-setting-row-copy' },
                            h(
                              'div',
                              { className: 'auriga-setting-row-label' },
                              layerName(layer),
                            ),
                            h(
                              'div',
                              { className: 'auriga-setting-row-desc' },
                              t(
                                layer === 'conversation'
                                  ? 'conversationLayerHint'
                                  : 'executionLayerHint',
                              ),
                            ),
                          ),
                        ),
                        h(
                          'div',
                          { className: 'auriga-setting-row-control' },
                          (() => {
                            const open = openSelect === layer;
                            const selected =
                              modeOptions.find((o) => o.value === value) ??
                              modeOptions[0];
                            return h(
                              'div',
                              {
                                className:
                                  'auriga-setting-select is-rich' +
                                  (open ? ' is-open' : ''),
                              },
                              h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'auriga-setting-select-trigger',
                                  'aria-label': layerName(layer),
                                  'aria-haspopup': 'listbox',
                                  'aria-expanded': open,
                                  disabled: !!locked,
                                  onClick: (event) => {
                                    event.stopPropagation();
                                    if (!locked)
                                      setOpenSelect(open ? '' : layer);
                                  },
                                },
                                selected?.label ?? value ?? '',
                                h(
                                  'span',
                                  {
                                    className: 'auriga-setting-select-chevron',
                                    'aria-hidden': true,
                                  },
                                  '▾',
                                ),
                              ),
                              open &&
                                h(
                                  'div',
                                  {
                                    className: 'auriga-setting-select-menu',
                                    role: 'listbox',
                                  },
                                  ...modeOptions.map((option) => {
                                    const active = option.value === value;
                                    return h(
                                      'button',
                                      {
                                        key: option.value,
                                        type: 'button',
                                        role: 'option',
                                        className:
                                          'auriga-setting-select-option is-rich' +
                                          (active ? ' is-selected' : ''),
                                        'aria-selected': active,
                                        onClick: (event) => {
                                          event.stopPropagation();
                                          setOpenSelect('');
                                          if (option.value !== value && !locked)
                                            return change(() =>
                                              api.setDefault(
                                                layer,
                                                option.value,
                                              ),
                                            );
                                        },
                                      },
                                      h(
                                        'span',
                                        {
                                          className:
                                            'auriga-setting-select-option-copy',
                                        },
                                        h(
                                          'span',
                                          {
                                            className:
                                              'auriga-setting-select-option-label',
                                          },
                                          option.label,
                                        ),
                                        option.description
                                          ? h(
                                              'span',
                                              {
                                                className:
                                                  'auriga-setting-select-option-desc',
                                              },
                                              option.description,
                                            )
                                          : null,
                                      ),
                                      active
                                        ? h(
                                            'svg',
                                            {
                                              className:
                                                'auriga-setting-select-check',
                                              width: 14,
                                              height: 14,
                                              viewBox: '0 0 24 24',
                                              fill: 'none',
                                              stroke: 'currentColor',
                                              strokeWidth: 1.8,
                                              strokeLinecap: 'round',
                                              strokeLinejoin: 'round',
                                              'aria-hidden': true,
                                            },
                                            h('path', {
                                              d: 'M20 6 9 17l-5-5',
                                            }),
                                          )
                                        : null,
                                    );
                                  }),
                                ),
                            );
                          })(),
                        ),
                      ),
                      locked &&
                        h(
                          'p',
                          { className: 'auriga-settings-card-group-hint' },
                          t('locked') + view.organization.revision,
                        ),
                    );
                  }),
                ),
              ),
              h(
                'section',
                { className: 'auriga-settings-card' },
                h(
                  'div',
                  { className: 'auriga-settings-card-header' },
                  h(
                    'div',
                    { className: 'auriga-settings-card-brand' },
                    iconSvg([
                      'm3 17 2 2 4-4',
                      'm3 7 2 2 4-4',
                      'M13 6h8',
                      'M13 12h8',
                      'M13 18h8',
                    ]),
                    h(
                      'span',
                      { className: 'auriga-settings-card-title' },
                      t('allowLists'),
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'auriga-settings-card-body' },
                  ...['allow_source', 'block'].map((choice) => {
                    const rules = view.rules.filter(
                      (rule) =>
                        rule.choice === choice &&
                        (!receiveAtNode || rule.layer === 'execution'),
                    );
                    const query = (listQuery[choice] || '')
                      .trim()
                      .toLowerCase();
                    const visible = query
                      ? rules.filter((rule) => {
                          const hay = [
                            memberPrimary(rule.source),
                            memberSecondary(rule.source),
                            memberDepartment(rule.source),
                            sourceName(rule.source),
                            layerName(rule.layer),
                            t(rule.scope),
                          ]
                            .filter(Boolean)
                            .join(' ')
                            .toLowerCase();
                          return hay.includes(query);
                        })
                      : rules;
                    return h(
                      'details',
                      { key: choice, className: 'auriga-consent-list' },
                      h(
                        'summary',
                        { className: 'auriga-consent-list-entry' },
                        h(
                          'div',
                          { className: 'auriga-consent-list-entry-meta' },
                          h(
                            'div',
                            { className: 'auriga-consent-list-entry-title' },
                            t(choice === 'block' ? 'blocked' : 'persistent'),
                          ),
                          h(
                            'div',
                            { className: 'auriga-consent-list-entry-count' },
                            `${rules.length} ${t('listCount')}`,
                          ),
                        ),
                        h(
                          'span',
                          { className: 'auriga-consent-list-entry-count' },
                          t('listOpen'),
                        ),
                      ),
                      h(
                        'div',
                        { className: 'auriga-consent-list-panel' },
                        rules.length > 8 &&
                          h('input', {
                            className:
                              'auriga-setting-input auriga-consent-list-search',
                            'aria-label': t('listSearch'),
                            placeholder: t('listSearch'),
                            value: listQuery[choice] || '',
                            onChange: (event) =>
                              setListQuery((old) => ({
                                ...old,
                                [choice]: event.target.value,
                              })),
                          }),
                        rules.length === 0 &&
                          h(
                            'p',
                            { className: 'auriga-settings-card-empty' },
                            t('noRules'),
                          ),
                        ...visible.map((rule) => {
                          const primary = memberPrimary(rule.source);
                          const secondary = memberSecondary(rule.source);
                          const department = memberDepartment(rule.source);
                          return h(
                            'div',
                            {
                              key: rule.id,
                              className: 'auriga-consent-member',
                            },
                            h(
                              'div',
                              { className: 'auriga-consent-member-copy' },
                              h(
                                'div',
                                { className: 'auriga-consent-member-name' },
                                h(
                                  'span',
                                  {
                                    className: 'auriga-consent-member-primary',
                                  },
                                  primary || sourceName(rule.source),
                                ),
                                secondary
                                  ? h(
                                      'span',
                                      {
                                        className:
                                          'auriga-consent-member-secondary',
                                      },
                                      secondary,
                                    )
                                  : null,
                              ),
                              h(
                                'div',
                                { className: 'auriga-consent-member-desc' },
                                [
                                  layerName(rule.layer),
                                  t(rule.scope),
                                  department,
                                ]
                                  .filter(Boolean)
                                  .join(' · '),
                              ),
                            ),
                            h(
                              'button',
                              {
                                type: 'button',
                                className:
                                  'auriga-setting-action is-compact is-quiet',
                                onClick: () =>
                                  change(() =>
                                    api.revoke({
                                      layer: rule.layer,
                                      ruleId: rule.id,
                                    }),
                                  ),
                              },
                              t('revoke'),
                            ),
                          );
                        }),
                      ),
                    );
                  }),
                  h(
                    'p',
                    { className: 'auriga-settings-card-group-hint' },
                    t('revokeHint'),
                  ),
                ),
              ),
            );
          const pending =
            status === 'ready'
              ? view.pending.filter(
                  (row) => !receiveAtNode || row.request.layer === 'execution',
                )
              : [];
          const pendingContent =
            status === 'ready' &&
            (!settings || (receiveAtNode && pending.length > 0)) &&
            h(
              'div',
              null,
              h('p', null, t('previewHint')),
              h('p', null, t('onceHint')),
              pending.length === 0 && h('p', null, t('empty')),
              ...pending.map((row) => {
                const { layer, requestId } = row.request;
                const key = JSON.stringify([layer, requestId]);
                const scope = scopes[key] ?? '';
                return h(
                  'article',
                  { key },
                  h('h4', null, layerName(layer)),
                  h('p', null, t('verified') + ': ' + sourceName(row.source)),
                  h('strong', null, t('external')),
                  // Text child only: no markdown, HTML or automatic link handling.
                  h(
                    'pre',
                    { dir: 'auto' },
                    String(row.preview ?? '').slice(0, 1000),
                  ),
                  h(
                    'label',
                    null,
                    t('scope'),
                    h(
                      'select',
                      {
                        'aria-label': t('scope') + ' · ' + layerName(layer),
                        value: scope,
                        onChange: (event) =>
                          setScopes((old) => ({
                            ...old,
                            [key]: event.target.value,
                          })),
                      },
                      h('option', { value: '' }, t('chooseScope')),
                      ...['source_node', 'source_user'].map((value) =>
                        h('option', { key: value, value }, t(value)),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'auriga-consent-actions' },
                    ...['allow_once', 'allow_source', 'deny', 'block'].map(
                      (choice) =>
                        h(
                          'button',
                          {
                            key: choice,
                            type: 'button',
                            disabled:
                              (choice === 'allow_source' ||
                                choice === 'block') &&
                              !scope,
                            onClick: () => {
                              if (
                                (choice === 'allow_source' ||
                                  choice === 'block') &&
                                !scope
                              )
                                return;
                              return change(() =>
                                api.decide({
                                  layer,
                                  requestId,
                                  choice,
                                  ...(choice === 'allow_source' ||
                                  choice === 'block'
                                    ? { sourceScope: scope }
                                    : {}),
                                  expectedRevision: view.policyRevision,
                                }),
                              );
                            },
                          },
                          t(choice),
                        ),
                    ),
                  ),
                );
              }),
            );
          const content = !api
            ? h('p', { role: 'status' }, t('consentMissing'))
            : status !== 'ready'
              ? h(
                  'div',
                  { role: 'status' },
                  t(
                    status === 'loading'
                      ? 'loading'
                      : status === 'cooldown'
                        ? 'cooldownHint'
                        : 'unavailable',
                  ),
                  status !== 'loading' &&
                    h(
                      'button',
                      { type: 'button', onClick: () => reload() },
                      t('retry'),
                    ),
                )
              : settings
                ? h(React.Fragment, null, settingsContent, pendingContent)
                : pendingContent;
          if (status === 'checking' || status === 'unsupported') return null;
          return h(
            'section',
            {
              className:
                'auriga-consent' + (settings ? ' auriga-consent-settings' : ''),
              'aria-label': t(
                settings
                  ? receiveAtNode
                    ? 'executionLayer'
                    : 'consent'
                  : 'inbox',
              ),
            },
            !settings && h('h3', null, t('inbox')),
            !settings &&
              api &&
              status === 'ready' &&
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => reload(),
                },
                t('refresh'),
              ),
            content,
          );
        }
        function Settings({ embedded = false, gotoOverview } = {}) {
          const host = useHostState();
          const [phase, retry] = useBootstrap();
          const boot = phase.status === 'ready' ? phase.boot : undefined;
          const [View, setView] = React.useState(null);
          const [loadFailed, setLoadFailed] = React.useState(false);
          React.useEffect(() => {
            let live = true;
            import(localURL('auriga/settings/view.js'))
              .then((module) => {
                if (live && !disposed)
                  setView(() =>
                    module.createSettingsView(React, {
                      localURL,
                      fetcher: hostFetch,
                      openLogin: (mode) => openPlatformLogin(mode),
                      subscribeIdentity,
                      identityChanged,
                      useLocalStatus,
                      dedicatedClient: Boolean(dedicatedHost),
                      beginShellSignOut,
                      navigate: (url) => window.location.assign(url),
                    }),
                  );
              })
              .catch(() => {
                if (live && !disposed) setLoadFailed(true);
              });
            return () => {
              live = false;
            };
          }, []);
          return h(
            'section',
            {
              className: 'auriga-shell auriga-settings',
              'aria-label': t('panel'),
            },
            !embedded && h('h2', null, t('panel')),
            // Keep a stable sibling slot so loading notice mount/unmount does
            // not remount the settings view (and drop in-flight state reads).
            h(
              'div',
              {
                className: 'auriga-settings-phase',
                hidden: phase.status === 'ready' || undefined,
              },
              phase.status !== 'ready' ? notice(phase, retry, true) : null,
            ),
            View
              ? h(View, {
                  locale: host.locale,
                  boot,
                  consent: (receiveAtNode) =>
                    h(ConsentSection, { settings: true, receiveAtNode }),
                  gotoOverview,
                })
              : h(
                  'p',
                  { role: 'status' },
                  t(loadFailed ? 'unavailable' : 'loading'),
                ),
          );
        }
        const navigate = (to) => {
          if (to === 'session:new') ctx.get('uiWorkspace')?.startSession?.();
          else if (/^https?:\/\//i.test(to))
            window.open(to, '_blank', 'noopener,noreferrer');
        };
        let toastTimer;
        const notify = (detail) => {
          if (disposed) return;
          state.toast = {
            level: detail?.level ?? 'info',
            message: String(detail?.message ?? ''),
          };
          emit();
          clearTimer(toastTimer);
          toastTimer = later(() => {
            state.toast = undefined;
            emit();
          }, 4000);
        };
        const desktopListeners = new Set();
        let desktopSnapshot = null;
        let desktopPolling;
        let desktopActionPending = false;
        const setDesktopSnapshot = (value) => {
          // The launcher observes this local-only updater even when Main has
          // never mounted. Warm native reads once, never the cloud catalogue.
          const firstDesktop = !desktopSnapshot && value;
          desktopSnapshot = value;
          if (firstDesktop && !value.required) void readNativeInventory();
          for (const listener of desktopListeners) listener(value);
        };
        const readDesktopUpdate = async (action, signal) => {
          const response = await fetch(localURL('auriga/settings/desktop'), {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            signal,
            ...(action
              ? {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Auriga-Settings': '1',
                  },
                  body: JSON.stringify({ action }),
                }
              : {}),
          });
          if (!response.ok) throw failure();
          const result = await response.json();
          if (action) return result;
          const runningVersion =
            result.desktopVersion ?? result.desktop?.currentVersion;
          if (runningVersion) return { ...result.desktop, runningVersion };
          return result.desktop;
        };
        const desktopAction = async (action) => {
          if (desktopActionPending || disposed) return;
          desktopActionPending = true;
          setDesktopSnapshot({ ...desktopSnapshot, action });
          try {
            const value = await readDesktopUpdate(action);
            if (!disposed)
              setDesktopSnapshot({
                ...value,
                runningVersion: desktopSnapshot?.runningVersion,
              });
          } catch {
            if (!disposed)
              setDesktopSnapshot({
                ...desktopSnapshot,
                action: undefined,
                error: 'updateFailed',
              });
          } finally {
            desktopActionPending = false;
          }
        };
        function useDesktopUpdate() {
          const [desktop, setDesktop] = React.useState(desktopSnapshot);
          React.useEffect(() => {
            desktopListeners.add(setDesktop);
            setDesktop(desktopSnapshot);
            if (!desktopPolling) {
              const controller = new AbortController();
              let updating = false;
              const refresh = async () => {
                if (updating || desktopActionPending || disposed) return;
                const previous = desktopSnapshot;
                updating = true;
                try {
                  const value = await readDesktopUpdate(
                    undefined,
                    controller.signal,
                  );
                  if (
                    !controller.signal.aborted &&
                    !disposed &&
                    previous === desktopSnapshot
                  )
                    setDesktopSnapshot(value);
                } catch {
                  // Keep the last display on transient failures.
                } finally {
                  updating = false;
                }
              };
              let timer;
              const nextDelay = () =>
                desktopSnapshot?.downloading ||
                desktopSnapshot?.transferActive ||
                desktopSnapshot?.busy ||
                desktopSnapshot?.action
                  ? 1000
                  : 15000;
              const schedule = () => {
                if (controller.signal.aborted || disposed) return;
                timer = setTimeout(async () => {
                  await refresh();
                  schedule();
                }, nextDelay());
              };
              void refresh().finally(schedule);
              desktopPolling = () => {
                controller.abort();
                clearTimeout(timer);
              };
            }
            return () => {
              desktopListeners.delete(setDesktop);
              if (!desktopListeners.size) {
                desktopPolling?.();
                desktopPolling = undefined;
              }
            };
          }, []);
          return desktop;
        }
        const identityListeners = new Set();
        const subscribeIdentity = (listener) => {
          identityListeners.add(listener);
          return () => identityListeners.delete(listener);
        };
        const identityChanged = (signedOutRoute) => {
          for (const [path, channel] of Object.entries(statusChannels))
            channel.invalidate(path === signedOutRoute);
          for (const listener of identityListeners) listener(signedOutRoute);
        };
        let desktopCatalog;
        let catalogSuspended = false;
        // Local logout fence: ignore authenticated status/catalog while the
        // explicit sign-out round-trip is outstanding (hang or 503).
        let shellSignOutFence = 0;
        const verifiedPanel = () => {
          const panel = customElements.get(ELEMENT);
          return panel && loadedPanels.has(panel) ? panel : undefined;
        };
        const suspendDesktopCatalog = () => {
          if (!desktopCatalog || catalogSuspended) return;
          catalogSuspended = true;
          cancelCatalogWarmup();
          verifiedPanel()?.suspendCatalog?.(desktopCatalog);
          emit();
        };
        const panelContext = (boot, catalogSession) => ({
          mode: boot.mode,
          protocol: boot.protocol,
          locale: state.locale,
          theme: state.theme,
          apiBase: '',
          fetch: boot.fetch,
          listInstalled,
          nativePluginManager:
            boot.mode !== 'managed' &&
            typeof getPluginManager()?.listBundles === 'function'
              ? nativePluginManager
              : undefined,
          memberResources:
            boot.mode === 'connect' && boot.memberResourcesAvailable
              ? memberResources
              : undefined,
          resourceIdentity: boot.resourceIdentity,
          resourceDistributionAvailable: boot.resourceDistributionAvailable,
          catalogSession,
        });
        let prefetchTimer;
        let prefetchController;
        let warmedScope;
        const cancelCatalogWarmup = () => {
          clearTimer(prefetchTimer);
          prefetchTimer = undefined;
          prefetchController?.abort();
          prefetchController = undefined;
          warmedScope = undefined;
        };
        const warmCatalog = () => {
          const scope = desktopCatalog;
          if (
            !scope ||
            catalogSuspended ||
            prefetchTimer ||
            prefetchController ||
            warmedScope === scope
          )
            return;
          prefetchTimer = later(async () => {
            prefetchTimer = undefined;
            const controller = new AbortController();
            prefetchController = controller;
            try {
              const boot =
                readyBoot ?? (await requestBootstrap(controller.signal));
              if (
                boot.mode !== 'connect' ||
                controller.signal.aborted ||
                disposed
              )
                return;
              await ensurePanel(boot, controller.signal);
              if (
                controller.signal.aborted ||
                disposed ||
                desktopCatalog !== scope ||
                catalogSuspended
              )
                return;
              readyBoot ??= boot;
              const status = await verifiedPanel()?.prefetchCatalog?.(
                panelContext(readyBoot, scope),
              );
              if (
                !controller.signal.aborted &&
                !disposed &&
                desktopCatalog === scope
              ) {
                warmedScope = scope;
                if (status === 401 || status === 403) suspendDesktopCatalog();
              }
            } catch {
              // The next authenticated status can retry an interrupted warmup.
            } finally {
              if (prefetchController === controller)
                prefetchController = undefined;
            }
          }, 600);
        };
        const destroyPanelState = () => {
          cancelCatalogWarmup();
          if (panelElement?.context?.catalogSession && panelElement.destroy)
            panelElement.destroy();
          else {
            if (desktopCatalog) verifiedPanel()?.clearCatalog?.(desktopCatalog);
            if (panelElement?.destroy) panelElement.destroy();
            else if (panelElement) panelElement.context = undefined;
          }
          desktopCatalog = undefined;
          catalogSuspended = false;
        };
        const catalogGenerationOf = (account) =>
          typeof account?.catalogGeneration === 'string' &&
          /^[0-9a-f]{64}$/.test(account.catalogGeneration)
            ? account.catalogGeneration
            : undefined;
        const updateDesktopCatalog = (status) => {
          if (status?.mode === 'managed' || readyBoot?.mode === 'managed')
            return;
          if (
            typeof status?.loggedIn !== 'boolean' ||
            (shellSignOutFence && status.loggedIn)
          )
            return;
          // Explicit session termination discards the scoped presentation.
          if (
            !status.loggedIn ||
            ['signed_out', 'revoked', 'reauth_required'].includes(
              status.platform,
            )
          ) {
            if (desktopCatalog || panelElement?.context?.mode === 'connect') {
              destroyPanelState();
              emit();
            }
            return;
          }
          const ownerId = status.account?.subject;
          if (typeof ownerId !== 'string' || !ownerId) return;
          const generation = catalogGenerationOf(status.account);
          if (
            desktopCatalog?.ownerId === ownerId &&
            desktopCatalog?.generation === generation
          ) {
            if (
              catalogSuspended &&
              !status.statusStale &&
              !status.recovering &&
              (status.platform === undefined ||
                status.platform === 'authenticated')
            ) {
              catalogSuspended = false;
              verifiedPanel()?.resumeCatalog?.(desktopCatalog);
            }
            if (
              !status.statusStale &&
              !status.recovering &&
              (status.platform === undefined ||
                status.platform === 'authenticated')
            )
              warmCatalog();
            return;
          }
          // Real generation change (identity/device fence) replaces the scope.
          if (desktopCatalog) destroyPanelState();
          desktopCatalog = Object.freeze({ ownerId, generation });
          if (
            !status.statusStale &&
            !status.recovering &&
            (status.platform === undefined ||
              status.platform === 'authenticated')
          )
            warmCatalog();
          emit();
        };
        const shellStatusPath = 'auriga/shell/status';
        const uacStatusPath = 'auriga/uac/status';
        const handoffDuration = 12000;
        // Track one foreground handoff per local login across all view subscribers.
        let localLogin;
        let handoffTimer;
        const reportHandoffExit = (reason) => {
          void fetch(localURL('auriga/settings/handoff/' + reason), {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              'x-auriga-settings': '1',
            },
            body: '{}',
          }).catch(() => {});
        };
        const reconcilePlatformHandoff = (path, value) => {
          const wasLinking = handoffTimer !== undefined;
          const now = Date.now();
          if (path === uacStatusPath) {
            if (
              value?.available &&
              value.state === 'authenticated' &&
              !value.reason &&
              !value.statusStale &&
              (!localLogin || localLogin.loginAt !== value.loginAt)
            ) {
              const loginAt = Date.parse(value.loginAt);
              const observedLogin = localLogin === null;
              clearTimer(handoffTimer);
              handoffTimer = undefined;
              localLogin = {
                loginAt: value.loginAt,
                freshUntil:
                  (observedLogin
                    ? now
                    : Math.min(now, Number.isFinite(loginAt) ? loginAt : 0)) +
                  handoffDuration,
                used: false,
              };
            } else if (
              value === null ||
              value?.available === false ||
              value?.state === 'signed_out'
            ) {
              localLogin = null;
            }
          }
          const shell =
            path === shellStatusPath
              ? value
              : statusChannels[shellStatusPath].get().value;
          const eligible =
            localLogin &&
            shell?.configured &&
            !shell.statusStale &&
            shell.brokerAvailable !== false &&
            !shell.loggedIn &&
            !shell.connected &&
            !shell.loginError &&
            !['unreachable', 'reauth_required', 'revoked'].includes(
              shell.platform,
            ) &&
            (shell.localUacProof ||
              (!shell.inlineLogin && !shell.deviceAttempt));
          if (!eligible) {
            clearTimer(handoffTimer);
            handoffTimer = undefined;
            if (wasLinking)
              reportHandoffExit(
                shell?.loggedIn && shell?.connected
                  ? 'exchange_completed'
                  : shell?.loginError ||
                      shell?.brokerAvailable === false ||
                      ['unreachable', 'reauth_required', 'revoked'].includes(
                        shell?.platform,
                      )
                    ? 'exchange_failed'
                    : 'followup_cancelled',
              );
          } else if (!localLogin.used) {
            const remaining = localLogin.freshUntil - now;
            // A page opened mid-exchange can see proof before it sees a fresh login.
            if (remaining > 0 || shell.localUacProof) {
              localLogin.used = true;
              handoffTimer = later(
                () => {
                  handoffTimer = undefined;
                  reportHandoffExit('followup_elapsed');
                  statusChannels[shellStatusPath].handoffChanged();
                },
                remaining > 0 ? remaining : handoffDuration,
              );
            }
          }
          return wasLinking !== (handoffTimer !== undefined);
        };
        const uacPending = (value) =>
          value?.state === 'signed_out' &&
          ['waiting', 'scanned', 'verifying'].includes(value.challenge?.state);
        const createStatusChannel = (path) => {
          const shell = path === shellStatusPath;
          const subscribers = new Map();
          let snapshot = { value: undefined, error: undefined };
          let projectedSnapshot;
          let failures = 0;
          let revision = 0;
          let refreshAgain = false;
          let timer;
          let request;
          let pending;
          let cadence;
          let paused = false;
          const notifyStatus = () => {
            for (const listener of subscribers.keys()) listener();
          };
          const publish = (value, error) => {
            snapshot = { value, error };
            projectedSnapshot = undefined;
            if (reconcilePlatformHandoff(path, value) && !shell)
              statusChannels[shellStatusPath].handoffChanged();
            notifyStatus();
          };
          const set = (value) => {
            revision++;
            failures = 0;
            if (shell && value) updateDesktopCatalog(value);
            publish(value);
          };
          const delay = () => {
            const interval = Math.min(...subscribers.values());
            if (!Number.isFinite(interval)) return interval;
            if (document.hidden) return 15000;
            return shell && handoffTimer !== undefined ? 800 : interval;
          };
          const schedule = () => {
            clearTimer(timer);
            timer = undefined;
            cadence = delay();
            if (!disposed && Number.isFinite(cadence) && !pending)
              timer = later(read, cadence);
          };
          const read = () => {
            if (disposed) return Promise.resolve();
            if (pending) return pending;
            clearTimer(timer);
            timer = undefined;
            const started = revision;
            const active = new AbortController();
            request = active;
            const timeout = later(() => active.abort(), 5000);
            const readStatus = async () => {
              const response = await hostFetch(localURL(path), {
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'error',
                signal: active.signal,
              });
              if (!response.ok) return { status: response.status };
              const value = await response.json();
              const valid = shell
                ? typeof value?.loggedIn === 'boolean'
                : typeof value?.available === 'boolean';
              return valid ? { value } : { error: 'invalidState' };
            };
            const cancelled = new Promise((resolve) =>
              active.signal.addEventListener(
                'abort',
                () => resolve({ error: 'timeout' }),
                { once: true },
              ),
            );
            pending = Promise.race([readStatus(), cancelled])
              .catch(() => ({ error: 'loadNetwork' }))
              .then((result) => {
                if (disposed || started !== revision) return;
                const { status, error } = result;
                let { value } = result;
                if (status === 401 || status === 403) {
                  failures = 0;
                  if (shell) suspendDesktopCatalog();
                  publish(null, status === 401 ? 'auth' : 'forbidden');
                  return;
                }
                if (value) {
                  if (shell && shellSignOutFence && value.loggedIn) return;
                  if (
                    shell &&
                    ['signed_out', 'revoked', 'reauth_required'].includes(
                      value.platform,
                    )
                  )
                    value = {
                      ...value,
                      loggedIn: false,
                      connected: false,
                      account: null,
                    };
                  failures = 0;
                  if (shell) updateDesktopCatalog(value);
                  if (
                    !shell &&
                    value.available &&
                    value.state === 'signed_out' &&
                    !value.challenge &&
                    !value.reason &&
                    !value.lastOutcome &&
                    uacPending(snapshot.value)
                  )
                    value = { ...value, challenge: snapshot.value.challenge };
                  publish(value);
                  return value;
                }
                const previous = snapshot.value;
                if (shell && ++failures < 3 && previous) return;
                const stale = shell
                  ? previous?.loggedIn
                    ? {
                        ...previous,
                        connected: false,
                        recovering: true,
                        statusStale: true,
                        platform: 'unreachable',
                      }
                    : previous && { ...previous, statusStale: true }
                  : previous?.state === 'authenticated'
                    ? { ...previous, csrf: undefined, statusStale: true }
                    : previous?.available
                      ? { available: true, reason: 'status_unavailable' }
                      : null;
                publish(stale ?? null, error ?? 'statusHttp:' + status);
              })
              .finally(() => {
                pending = request = undefined;
                clearTimer(timeout);
                const refresh = refreshAgain;
                refreshAgain = false;
                if (!disposed && Number.isFinite(delay()) && refresh)
                  void read();
                else schedule();
              });
            return pending;
          };
          return {
            get() {
              if (!shell || handoffTimer === undefined) return snapshot;
              return (projectedSnapshot ??= {
                ...snapshot,
                value: { ...snapshot.value, automaticPlatformLink: true },
              });
            },
            handoffChanged() {
              projectedSnapshot = undefined;
              schedule();
              notifyStatus();
            },
            read,
            set,
            invalidate(signedOut) {
              revision++;
              refreshAgain = !!pending;
              request?.abort();
              if (signedOut) set(null);
              if (Number.isFinite(delay())) void read();
            },
            visibility() {
              if (!Number.isFinite(delay())) return;
              if (document.hidden) schedule();
              else void read();
            },
            subscribe(listener, interval) {
              const wasPolling = Number.isFinite(delay());
              subscribers.set(listener, interval);
              if (
                !wasPolling &&
                Number.isFinite(delay()) &&
                (paused || snapshot.value === undefined)
              ) {
                paused = false;
                if (request?.signal.aborted) refreshAgain = true;
                void read();
              } else if (cadence !== delay() || !timer) schedule();
              return () => {
                subscribers.delete(listener);
                const nextDelay = delay();
                if (cadence === nextDelay && Number.isFinite(nextDelay)) return;
                if (!Number.isFinite(nextDelay) && Number.isFinite(interval)) {
                  paused = true;
                  if (request) {
                    revision++;
                    request.abort();
                  }
                }
                schedule();
              };
            },
            dispose() {
              subscribers.clear();
              clearTimer(timer);
              request?.abort();
              snapshot = {};
            },
          };
        };
        const statusChannels = {
          [shellStatusPath]: createStatusChannel(shellStatusPath),
          [uacStatusPath]: createStatusChannel(uacStatusPath),
        };
        effect(() => {
          let lastOnlineReconnect = 0;
          const changed = () => {
            for (const channel of Object.values(statusChannels))
              channel.visibility();
          };
          const onOnline = () => {
            for (const channel of Object.values(statusChannels))
              channel.invalidate(false);
            const currentShell = statusChannels[shellStatusPath]?.get?.().value;
            const now = Date.now();
            if (
              now - lastOnlineReconnect > 5000 &&
              currentShell &&
              (currentShell.platform === 'unreachable' ||
                currentShell.recovering ||
                (currentShell.loggedIn && !currentShell.connected))
            ) {
              lastOnlineReconnect = now;
              void fetch(localURL('auriga/shell/command'), {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  ...(currentShell.csrf
                    ? { 'x-auriga-csrf': currentShell.csrf }
                    : {}),
                },
                body: JSON.stringify({ action: 'reconnect' }),
              })
                .then(() => statusChannels[shellStatusPath]?.read?.())
                .catch(() => {});
            }
          };
          document.addEventListener('visibilitychange', changed);
          window.addEventListener('online', onOnline);
          return () => {
            document.removeEventListener('visibilitychange', changed);
            window.removeEventListener('online', onOnline);
            for (const channel of Object.values(statusChannels))
              channel.dispose();
          };
        }, 'auriga-shell: local status');
        const useLocalStatus = (path, interval, enabled) => {
          const channel = statusChannels[path];
          const [, bump] = React.useReducer((n) => n + 1, 0);
          React.useEffect(() => {
            const stop = channel.subscribe(bump, enabled ? interval : Infinity);
            bump();
            return stop;
          }, [channel, interval, enabled]);
          const { value, error } = channel.get();
          return [value, channel.read, channel.set, error];
        };
        const beginShellSignOut = () => {
          shellSignOutFence++;
          const channel = statusChannels[shellStatusPath];
          channel.set({
            ...channel.get().value,
            loggedIn: false,
            connected: false,
            recovering: false,
            account: null,
            platform: 'signed_out',
          });
          return () => {
            shellSignOutFence--;
            if (!disposed) channel.invalidate(false);
          };
        };
        const postLocal = async (path, csrf, body = {}, signal) => {
          const release =
            path === 'auriga/shell/command' && body.action === 'logout'
              ? beginShellSignOut()
              : undefined;
          try {
            const response = await fetch(localURL(path), {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal,
              headers: {
                'content-type': 'application/json',
                ...(csrf ? { 'X-Auriga-CSRF': csrf } : {}),
              },
              body: JSON.stringify(body),
            });
            if (!response.ok)
              throw Object.assign(failure(), { status: response.status });
            const value = await response.json();
            let signedOutRoute;
            if (path === 'auriga/shell/command' && body.action === 'logout') {
              signedOutRoute = 'auriga/shell/status';
            } else if (path === 'auriga/uac/logout') {
              signedOutRoute = 'auriga/uac/status';
            }
            // The modal consumes pending QR results directly. Waking every
            // identity subscriber on each waiting poll only duplicates status GETs.
            if (!path.startsWith('auriga/uac/') || !uacPending(value))
              identityChanged(signedOutRoute);
            return value;
          } finally {
            release?.();
          }
        };
        // Native host controls when the public primitives expose them;
        // plain semantic elements otherwise (capability probe, no version pin).
        const Action = ({ primary = false, className, children, ...props }) =>
          HostButton
            ? h(
                HostButton,
                {
                  variant: primary ? 'primary' : 'outline',
                  size: 'sm',
                  ...props,
                  className: ['auriga-host-control', className]
                    .filter(Boolean)
                    .join(' '),
                },
                children,
              )
            : h(
                'button',
                {
                  type: 'button',
                  ...props,
                  className:
                    [primary ? 'auriga-primary' : '', className]
                      .filter(Boolean)
                      .join(' ') || undefined,
                },
                children,
              );
        const Dot = ({ tone }) =>
          HostStateDot
            ? h(HostStateDot, { state: tone, size: 8 })
            : h('span', {
                className: 'auriga-dot',
                'data-tone': tone,
                'aria-hidden': true,
              });
        const NAV_EXPANDED_KEY = 'auriga.activityBar.expanded';
        const AURIGA_NAV_ENTRIES = [
          {
            id: 'overview',
            labelKey: 'tab_overview',
            shortLabelKey: 'tab_overview',
            icon: 'House',
            route: 'overview',
            group: 'workspace',
            order: 10,
            placement: 'top',
          },
          {
            id: 'market',
            labelKey: 'tab_market',
            shortLabelKey: 'tab_market_short',
            icon: 'Store',
            route: 'market',
            group: 'workspace',
            order: 20,
            placement: 'top',
          },
          {
            id: 'mine',
            labelKey: 'tab_mine',
            shortLabelKey: 'tab_mine_short',
            icon: 'LibraryBig',
            route: 'mine',
            group: 'workspace',
            order: 30,
            placement: 'top',
          },
          {
            id: 'team',
            labelKey: 'tab_team',
            shortLabelKey: 'tab_team_short',
            icon: 'UsersRound',
            route: 'team',
            group: 'workspace',
            order: 40,
            placement: 'top',
          },
          {
            id: 'inbox',
            labelKey: 'tab_inbox',
            shortLabelKey: 'tab_inbox',
            icon: 'Inbox',
            route: 'inbox',
            group: 'system',
            order: 10,
            placement: 'bottom',
          },
          {
            id: 'appearance',
            labelKey: 'tab_appearance',
            shortLabelKey: 'tab_appearance',
            icon: 'Palette',
            route: 'appearance',
            group: 'system',
            order: 15,
            placement: 'bottom',
          },
          {
            id: 'settings',
            labelKey: 'tab_settings',
            shortLabelKey: 'tab_settings',
            icon: 'Settings',
            route: 'settings',
            group: 'system',
            order: 20,
            placement: 'bottom',
          },
        ];
        function createAurigaNavigationRegistry(seed = AURIGA_NAV_ENTRIES) {
          const entries = seed.map((entry) => ({ ...entry }));
          const sortEntries = () =>
            entries.sort(
              (a, b) =>
                (a.order ?? 0) - (b.order ?? 0) ||
                String(a.id).localeCompare(String(b.id)),
            );
          sortEntries();
          return {
            register(entry) {
              const index = entries.findIndex((item) => item.id === entry.id);
              if (index >= 0) entries.splice(index, 1, { ...entry });
              else entries.push({ ...entry });
              sortEntries();
              return this;
            },
            list(placement, ctx = {}) {
              return entries.filter((item) => {
                if (item.placement !== placement) return false;
                if (item.visible === false) return false;
                if (typeof item.visible === 'function' && !item.visible(ctx))
                  return false;
                if (
                  item.permission &&
                  typeof ctx.can === 'function' &&
                  !ctx.can(item.permission)
                )
                  return false;
                return true;
              });
            },
            get(id) {
              return entries.find((item) => item.id === id);
            },
          };
        }
        const aurigaNavRegistry = createAurigaNavigationRegistry();
        let Memory;
        try {
          ({ Memory } = require('auriga-dsh/memwiki'));
        } catch {
          /* The local memory module ships with Auriga Desktop. */
        }
        if (Memory) {
          aurigaNavRegistry.register({
            id: 'memwiki',
            labelKey: 'tab_memwiki',
            icon: 'Notebook',
            route: 'memwiki',
            group: 'system',
            order: 17,
            placement: 'bottom',
          });
        }
        function lucideIcon(children, props = {}) {
          return h(
            'svg',
            {
              xmlns: 'http://www.w3.org/2000/svg',
              width: 20,
              height: 20,
              viewBox: '0 0 24 24',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.8,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': true,
              focusable: 'false',
              ...props,
            },
            ...children,
          );
        }
        const AurigaIcons = {
          Notebook: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'cover',
                  x: 5,
                  y: 3,
                  width: 15,
                  height: 18,
                  rx: 2,
                }),
                h('path', { key: 'binding', d: 'M3 7h4m-4 5h4m-4 5h4' }),
                h('path', { key: 'label', d: 'M11 8h5m-5 4h5' }),
              ],
              props,
            ),
          ScanQrCode: (props) =>
            lucideIcon(
              [
                h('path', { key: 'a', d: 'M17 12v4a1 1 0 0 1-1 1h-4' }),
                h('path', { key: 'b', d: 'M17 3h2a2 2 0 0 1 2 2v2' }),
                h('path', { key: 'c', d: 'M17 8V7' }),
                h('path', { key: 'd', d: 'M21 17v2a2 2 0 0 1-2 2h-2' }),
                h('path', { key: 'e', d: 'M3 7V5a2 2 0 0 1 2-2h2' }),
                h('path', { key: 'f', d: 'M7 17h.01' }),
                h('path', { key: 'g', d: 'M7 21H5a2 2 0 0 1-2-2v-2' }),
                h('rect', {
                  key: 'h',
                  x: '7',
                  y: '7',
                  width: '5',
                  height: '5',
                  rx: '1',
                }),
              ],
              { width: 28, height: 28, ...props },
            ),
          House: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'house',
                  d: 'm3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm6 11v-7h6v7',
                }),
              ],
              props,
            ),
          Store: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'm2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7',
                }),
                h('path', {
                  key: 'b',
                  d: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8',
                }),
                h('path', {
                  key: 'c',
                  d: 'M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4',
                }),
                h('path', { key: 'd', d: 'M2 7h20' }),
                h('path', {
                  key: 'e',
                  d: 'M22 7v3a2 2 0 0 1-2 2 2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7',
                }),
              ],
              props,
            ),
          LibraryBig: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '8',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '1',
                }),
                h('path', { key: 'b', d: 'M7 3v18' }),
                h('path', {
                  key: 'c',
                  d: 'M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z',
                }),
              ],
              props,
            ),
          UsersRound: (props) =>
            lucideIcon(
              [
                h('path', { key: 'a', d: 'M18 21a8 8 0 0 0-16 0' }),
                h('circle', { key: 'b', cx: '10', cy: '8', r: '5' }),
                h('path', {
                  key: 'c',
                  d: 'M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3',
                }),
              ],
              props,
            ),
          Inbox: (props) =>
            lucideIcon(
              [
                h('polyline', {
                  key: 'a',
                  points: '22 12 16 12 14 15 10 15 8 12 2 12',
                }),
                h('path', {
                  key: 'b',
                  d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
                }),
              ],
              props,
            ),
          Settings: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
                }),
                h('circle', { key: 'b', cx: '12', cy: '12', r: '3' }),
              ],
              props,
            ),
          PanelLeftOpen: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '18',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '2',
                }),
                h('path', { key: 'b', d: 'M9 3v18' }),
                h('path', { key: 'c', d: 'm14 9 3 3-3 3' }),
              ],
              props,
            ),
          PanelLeftClose: (props) =>
            lucideIcon(
              [
                h('rect', {
                  key: 'a',
                  width: '18',
                  height: '18',
                  x: '3',
                  y: '3',
                  rx: '2',
                }),
                h('path', { key: 'b', d: 'M9 3v18' }),
                h('path', { key: 'c', d: 'm16 15-3-3 3-3' }),
              ],
              props,
            ),
          RefreshCw: (props) =>
            lucideIcon(
              [
                h('path', {
                  key: 'a',
                  d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
                }),
                h('path', { key: 'b', d: 'M21 3v5h-5' }),
                h('path', {
                  key: 'c',
                  d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
                }),
                h('path', { key: 'd', d: 'M8 16H3v5' }),
              ],
              { width: 20, height: 20, ...props },
            ),
          Palette: (props) =>
            lucideIcon(
              [
                h('circle', { key: 'a', cx: '13.5', cy: '6.5', r: '.5' }),
                h('circle', { key: 'b', cx: '17.5', cy: '10.5', r: '.5' }),
                h('circle', { key: 'c', cx: '8.5', cy: '7.5', r: '.5' }),
                h('circle', { key: 'd', cx: '6.5', cy: '12.5', r: '.5' }),
                h('path', {
                  key: 'e',
                  d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z',
                }),
              ],
              props,
            ),
        };
        function readNavExpanded() {
          try {
            return localStorage.getItem(NAV_EXPANDED_KEY) === '1';
          } catch {
            return false;
          }
        }
        function writeNavExpanded(expanded) {
          try {
            localStorage.setItem(NAV_EXPANDED_KEY, expanded ? '1' : '0');
          } catch {
            /* private mode */
          }
        }
        function AurigaNavigationItem({
          item,
          active,
          expanded,
          badge,
          onSelect,
          onKeyNav,
        }) {
          const label = t(item.labelKey);
          const shortLabel = t(item.shortLabelKey || item.labelKey);
          const Icon = AurigaIcons[item.icon];
          const disabled =
            item.disabled === true ||
            (typeof item.disabled === 'function' && item.disabled());
          const shown = expanded ? label : shortLabel;
          return h(
            'button',
            {
              type: 'button',
              id: 'auriga-tab-' + item.id,
              className: 'auriga-nav-item',
              'aria-current': active ? 'page' : undefined,
              'aria-controls': 'auriga-panel-' + item.id,
              'aria-label': label,
              title: expanded ? undefined : label,
              disabled: disabled || undefined,
              tabIndex: active ? 0 : -1,
              onClick: () => !disabled && onSelect(item.route),
              onKeyDown: onKeyNav,
            },
            h('span', { className: 'auriga-nav-icon' }, Icon && h(Icon)),
            h('span', { className: 'auriga-nav-label' }, shown),
            badge
              ? h(
                  'span',
                  { className: 'auriga-nav-badge', 'aria-hidden': true },
                  badge > 99 ? '99+' : String(badge),
                )
              : null,
          );
        }
        function AurigaActivityBar({
          value,
          onChange,
          expanded,
          onToggle,
          badges = {},
          showInbox = true,
        }) {
          const top = aurigaNavRegistry.list('top');
          const bottom = aurigaNavRegistry
            .list('bottom')
            .filter((item) => showInbox || item.id !== 'inbox');
          const items = [...top, ...bottom];
          const focusNav = (event, index) => {
            const next = {
              ArrowUp: (index + items.length - 1) % items.length,
              ArrowDown: (index + 1) % items.length,
              ArrowLeft: (index + items.length - 1) % items.length,
              ArrowRight: (index + 1) % items.length,
              Home: 0,
              End: items.length - 1,
            }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = items[next];
            onChange(target.route);
            event.currentTarget
              .closest('.auriga-activity-bar')
              ?.querySelector('#auriga-tab-' + target.id)
              ?.focus();
          };
          const ToggleIcon = expanded
            ? AurigaIcons.PanelLeftClose
            : AurigaIcons.PanelLeftOpen;
          return h(
            'nav',
            {
              className: 'auriga-activity-bar',
              'aria-label': t('nav_label'),
            },
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-nav-toggle',
                'aria-label': t(expanded ? 'nav_collapse' : 'nav_expand'),
                'aria-expanded': expanded,
                title: t(expanded ? 'nav_collapse' : 'nav_expand'),
                onClick: onToggle,
              },
              h('span', { className: 'auriga-nav-icon' }, h(ToggleIcon)),
              expanded
                ? h(
                    'span',
                    { className: 'auriga-nav-label' },
                    t('nav_collapse'),
                  )
                : null,
            ),
            h(
              'div',
              { className: 'auriga-activity-bar-top', role: 'list' },
              ...top.map((item, index) =>
                h(AurigaNavigationItem, {
                  key: item.id,
                  item,
                  active: value === item.route,
                  expanded,
                  badge: badges[item.id],
                  onSelect: onChange,
                  onKeyNav: (event) => focusNav(event, index),
                }),
              ),
            ),
            h(
              'div',
              { className: 'auriga-activity-bar-bottom', role: 'list' },
              ...bottom.map((item, index) =>
                h(AurigaNavigationItem, {
                  key: item.id,
                  item,
                  active: value === item.route,
                  expanded,
                  badge: badges[item.id],
                  onSelect: onChange,
                  onKeyNav: (event) => focusNav(event, top.length + index),
                }),
              ),
            ),
          );
        }
        function AurigaLayout({
          tab,
          onTabChange,
          expanded,
          onToggleExpanded,
          showInbox,
          badges,
          banners,
          children,
        }) {
          return h(
            'div',
            {
              className: 'auriga-shell auriga-app',
              'data-nav-expanded': expanded ? 'true' : 'false',
            },
            h(AurigaActivityBar, {
              value: tab,
              onChange: onTabChange,
              expanded,
              onToggle: onToggleExpanded,
              showInbox,
              badges,
            }),
            h(
              'div',
              { className: 'auriga-main' },
              ...(banners || []),
              h('div', { className: 'auriga-main-body' }, children),
            ),
          );
        }
        // One empty/blocked state for every tab: what happened and the next step.
        const Blocked = ({ tone = 'idle', title, detail, action }) =>
          h(
            'div',
            { className: 'auriga-blocked', role: 'status' },
            h(
              'div',
              { className: 'auriga-row' },
              h(Dot, { tone }),
              h('strong', null, title),
            ),
            detail && h('p', null, detail),
            action,
          );
        // Platform session projection from the shell status route.
        const platformView = (boot, shell) => {
          if (boot?.mode === 'managed')
            return { kind: 'managed', tone: 'done' };
          if (boot?.mode === 'standalone' || shell?.configured === false)
            return { kind: 'unconfigured', tone: 'idle' };
          if (!shell) return { kind: 'unreachable', tone: 'warning' };
          if (
            !shell.loggedIn &&
            (shell.statusStale || shell.brokerAvailable === false)
          )
            return { kind: 'unreachable', tone: 'warning' };
          if (
            shell.automaticPlatformLink ||
            shell.platform === 'authenticating'
          )
            return { kind: 'authenticating', tone: 'ongoing' };
          if (!shell.loggedIn)
            return {
              kind:
                shell.platform === 'unreachable' || !shell.brokerAvailable
                  ? 'unreachable'
                  : ['revoked', 'reauth_required'].includes(shell.platform)
                    ? 'reauth'
                    : 'signedOut',
              tone: shell.platform === 'unreachable' ? 'warning' : 'idle',
            };
          // Only unreachable is soft-recovering; terminal states offer sign-in.
          if (
            shell.platform === 'revoked' ||
            shell.platform === 'reauth_required'
          )
            return { kind: 'reauth', tone: 'warning' };
          if (shell.recovering || shell.platform === 'unreachable')
            return { kind: 'recovering', tone: 'warning' };
          return shell.connected
            ? { kind: 'connected', tone: 'done' }
            : { kind: 'degraded', tone: 'warning' };
        };
        function LocalIdentityCard({
          uac,
          setUac,
          reload,
          active,
          modal = false,
        }) {
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const opened = React.useRef(false);
          const operation = React.useRef(0);
          const mounted = React.useRef(true);
          const requestAbort = React.useRef(null);
          React.useEffect(() => {
            mounted.current = true;
            return () => {
              mounted.current = false;
              requestAbort.current?.abort();
            };
          }, []);
          const challenge =
            uac.challenge?.state === 'authenticated'
              ? undefined
              : uac.challenge;
          const diagnosticKey = {
            v20_app_bound: 'uacSsoAppBound',
            browser_store_unreadable: 'uacSsoUnreadable',
            destination_not_allowed: 'uacDestinationRejected',
            dns_address_mismatch: 'uacDestinationRejected',
            dns_unavailable: 'uacDnsUnavailable',
            token_rejected: 'uacSsoRejected',
          }[
            uac.configurationDiagnostic ??
              challenge?.failureCode ??
              uac.ssoDiagnostic
          ];
          const pending =
            challenge &&
            ['waiting', 'scanned', 'verifying'].includes(challenge.state);
          React.useEffect(() => {
            if (!active || !pending || busy) return undefined;
            let live = true;
            let timer;
            const controller = new AbortController();
            const poll = () => {
              const started = operation.current;
              postLocal(
                'auriga/uac/poll',
                uac.csrf,
                { id: challenge.id },
                controller.signal,
              )
                .then((next) => {
                  if (
                    live &&
                    mounted.current &&
                    !disposed &&
                    started === operation.current
                  )
                    setUac(next);
                })
                .catch(() => {
                  if (live && mounted.current && !disposed) reload();
                })
                .finally(() => {
                  if (live && mounted.current && !disposed)
                    timer = setTimeout(poll, 2000);
                });
            };
            timer = setTimeout(poll, 2000);
            return () => {
              live = false;
              controller.abort();
              clearTimeout(timer);
            };
          }, [active, pending, busy, challenge?.id, uac.csrf]);
          const run = (path, body) => {
            operation.current++;
            requestAbort.current?.abort();
            const controller = new AbortController();
            requestAbort.current = controller;
            setBusy(true);
            setError('');
            postLocal(path, uac.csrf, body, controller.signal)
              .then((next) => {
                if (disposed) return;
                if (!mounted.current || controller.signal.aborted) {
                  if (
                    path === 'auriga/uac/start' &&
                    next?.challenge?.id &&
                    ['waiting', 'scanned', 'verifying'].includes(
                      next.challenge.state,
                    ) &&
                    (next.csrf || uac.csrf)
                  ) {
                    postLocal('auriga/uac/cancel', next.csrf || uac.csrf, {
                      id: next.challenge.id,
                    }).catch(() => {});
                  }
                  return;
                }
                setUac(next);
              })
              .catch(() => {
                if (!disposed && mounted.current && !controller.signal.aborted)
                  setError(t('uacUnavailable'));
              })
              .finally(() => {
                if (!disposed && mounted.current && !controller.signal.aborted)
                  setBusy(false);
              });
          };
          const signedIn = uac.state === 'authenticated';
          const challengeStarted = React.useRef(null);
          const [, setTtlTick] = React.useState(0);
          React.useEffect(() => {
            if (!active || opened.current || uac.reason) return;
            opened.current = true;
            if (!signedIn && !challenge && (modal || !uac.lastOutcome))
              run('auriga/uac/start', { automatic: true });
          }, [active, signedIn, challenge, uac.reason, modal, uac.lastOutcome]);
          React.useEffect(() => {
            if (!modal || !pending || !challenge?.expiresAt) return undefined;
            if (challengeStarted.current?.id !== challenge.id) {
              challengeStarted.current = {
                id: challenge.id,
                at: Date.now(),
                expiresAt: Date.parse(challenge.expiresAt),
              };
            }
            const timer = setInterval(() => setTtlTick((n) => n + 1), 200);
            return () => clearInterval(timer);
          }, [modal, pending, challenge?.id, challenge?.expiresAt]);
          if (uac.reason)
            return h(Blocked, {
              tone: 'warning',
              title: t('localIdentity'),
              detail: diagnosticKey
                ? t(diagnosticKey)
                : t(
                    {
                      invalid: 'uacConfigInvalid',
                      storage: 'uacStorageUnavailable',
                      owner_domain: 'uacOwnerDomain',
                    }[uac.reason] ?? 'uacUnavailable',
                  ),
              action: h(Action, { onClick: reload }, t('refresh')),
            });
          const seconds = challenge
            ? Math.max(
                0,
                Math.round(
                  (Date.parse(challenge.expiresAt) - Date.now()) / 1000,
                ),
              )
            : 0;
          if (modal && !signedIn) {
            const needsRefresh =
              !pending &&
              !!challenge &&
              ['expired', 'denied', 'rejected', 'failed', 'cancelled'].includes(
                challenge.state,
              );
            const blockingError =
              error ||
              (needsRefresh && challenge.failureCode === 'owner_mismatch'
                ? t('ownerMismatch')
                : '') ||
              (uac.lastOutcome && uac.lastOutcome.startsWith('revalidation')
                ? t('uacExpiredRescan')
                : '');
            const started = challengeStarted.current;
            const expiresAt = challenge?.expiresAt
              ? Date.parse(challenge.expiresAt)
              : NaN;
            const totalMs =
              started?.id === challenge?.id &&
              Number.isFinite(expiresAt) &&
              expiresAt > started.at
                ? expiresAt - started.at
                : Number.isFinite(expiresAt)
                  ? Math.max(expiresAt - Date.now(), 1)
                  : 1;
            const remainingMs = Number.isFinite(expiresAt)
              ? Math.max(0, expiresAt - Date.now())
              : 0;
            const ttlRatio = pending
              ? Math.max(0, Math.min(1, remainingMs / totalMs))
              : 0;
            const overlayText =
              challenge?.state === 'scanned'
                ? t('uac_scanned')
                : challenge?.state === 'verifying'
                  ? t('uac_verifying')
                  : '';
            const showRefresh =
              needsRefresh ||
              (!pending && !busy && !challenge && !!blockingError);
            return h(
              'section',
              {
                className: 'auriga-card auriga-login-card',
                'aria-label': t('uacTab'),
              },
              h(
                'div',
                { className: 'auriga-login-uac-panel' },
                h(
                  'div',
                  {
                    className: 'auriga-login-uac-frame',
                    'data-state':
                      challenge?.state || (busy ? 'loading' : 'idle'),
                  },
                  showRefresh
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'auriga-login-uac-refresh',
                          disabled: busy,
                          onClick: () => run('auriga/uac/start'),
                        },
                        h(AurigaIcons.RefreshCw, { 'aria-hidden': true }),
                        t('uacRefresh'),
                      )
                    : challenge?.qr && pending
                      ? [
                          h(
                            'svg',
                            {
                              key: 'qr',
                              viewBox: `0 0 ${challenge.qr.size} ${challenge.qr.size}`,
                              width: 160,
                              height: 160,
                              role: 'img',
                              'aria-label': t('uacQr'),
                            },
                            h('rect', {
                              width: challenge.qr.size,
                              height: challenge.qr.size,
                              fill: '#fff',
                            }),
                            h('path', {
                              d: challenge.qr.path,
                              fill: '#000',
                            }),
                          ),
                          overlayText &&
                            h(
                              'div',
                              {
                                key: 'overlay',
                                className: 'auriga-login-uac-overlay',
                                role: 'status',
                              },
                              overlayText,
                            ),
                        ]
                      : pending && overlayText
                        ? h(
                            'div',
                            {
                              className: 'auriga-login-uac-overlay',
                              role: 'status',
                            },
                            overlayText,
                          )
                        : h('div', {
                            className: 'auriga-login-uac-placeholder',
                            'aria-hidden': true,
                          }),
                ),
                h(
                  'div',
                  {
                    className: 'auriga-login-ttl',
                    role: 'progressbar',
                    'aria-valuemin': 0,
                    'aria-valuemax': 100,
                    'aria-valuenow': Math.round(ttlRatio * 100),
                    'aria-hidden': !pending,
                  },
                  h('span', {
                    style: { transform: `scaleX(${ttlRatio})` },
                  }),
                ),
                h(
                  'p',
                  {
                    className: 'auriga-login-uac-caption',
                    role: 'status',
                    'aria-live': 'polite',
                  },
                  t('uacTab'),
                ),
                blockingError &&
                  h(
                    'p',
                    { role: 'alert', className: 'auriga-login-error' },
                    blockingError,
                  ),
              ),
            );
          }
          return h(
            'section',
            {
              className: modal
                ? 'auriga-card auriga-login-card'
                : 'auriga-card',
              'aria-label': t('localIdentity'),
            },
            !modal &&
              h(
                'header',
                null,
                h('h3', null, t('localIdentity')),
                h('span', { className: 'auriga-badge' }, t('uacMethod')),
              ),
            !signedIn &&
              diagnosticKey &&
              h('p', { role: 'status' }, t(diagnosticKey)),
            signedIn
              ? h(
                  'div',
                  { className: 'auriga-facts' },
                  h(
                    'div',
                    { className: 'auriga-row' },
                    h(Dot, { tone: 'done' }),
                    h('strong', null, t('uacSignedIn')),
                  ),
                  h(
                    'dl',
                    null,
                    h('dt', null, t('empNo')),
                    h('dd', null, uac.empNo),
                    uac.displayName && h('dt', null, t('identityLabel')),
                    uac.displayName && h('dd', null, uac.displayName),
                    uac.department && h('dt', null, t('department')),
                    uac.department && h('dd', null, uac.department),
                    h('dt', null, t('loginTime')),
                    h(
                      'dd',
                      null,
                      new Date(uac.loginAt).toLocaleString(state.locale),
                    ),
                    h('dt', null, t('revalidation')),
                    h(
                      'dd',
                      null,
                      t(
                        uac.statusStale || uac.revalidation === 'retrying'
                          ? 'revalidationRetrying'
                          : 'revalidationOk',
                      ),
                    ),
                  ),
                  uac.platformLink === 'mismatch' &&
                    h(
                      'p',
                      { role: 'alert', className: 'auriga-warn' },
                      t('platformMismatch'),
                    ),
                  uac.platformLink === 'matched' &&
                    h('p', null, t('platformMatched')),
                  h('p', null, t('uacLocalHint')),
                  h(
                    'div',
                    { className: 'auriga-actions' },
                    h(
                      Action,
                      {
                        disabled: busy || uac.statusStale,
                        onClick: () => run('auriga/uac/logout'),
                      },
                      t('uacLogout'),
                    ),
                  ),
                )
              : h(
                  'div',
                  { className: 'auriga-scan' },
                  pending && challenge.qr
                    ? h(
                        'figure',
                        {
                          className: 'auriga-qr',
                          'data-state': challenge.state,
                        },
                        h(
                          'svg',
                          {
                            viewBox: `0 0 ${challenge.qr.size} ${challenge.qr.size}`,
                            width: 168,
                            height: 168,
                            role: 'img',
                            'aria-label': t('uacQr'),
                          },
                          h('rect', {
                            width: challenge.qr.size,
                            height: challenge.qr.size,
                            fill: '#fff',
                          }),
                          h('path', { d: challenge.qr.path, fill: '#000' }),
                        ),
                        challenge.state === 'scanned' &&
                          h(
                            'figcaption',
                            { className: 'auriga-qr-overlay' },
                            t('uac_scanned'),
                          ),
                      )
                    : h(
                        'div',
                        {
                          className: 'auriga-qr auriga-qr-empty',
                          'aria-hidden': true,
                        },
                        h(
                          'span',
                          null,
                          challenge ? t('uac_' + challenge.state) : '',
                        ),
                      ),
                  h(
                    'div',
                    { className: 'auriga-scan-side' },
                    h(
                      'p',
                      {
                        role: 'status',
                        'aria-live': 'polite',
                        className: 'auriga-lead',
                      },
                      challenge
                        ? t('uac_' + challenge.state) +
                            (challenge.failureCode === 'owner_mismatch'
                              ? ' · ' + t('ownerMismatch')
                              : '')
                        : uac.lastOutcome &&
                            uac.lastOutcome.startsWith('revalidation')
                          ? t('uacExpiredRescan')
                          : t('uacPrompt'),
                    ),
                    pending &&
                      h('p', null, t('uacValidity') + ' ' + seconds + 's'),
                    h('p', null, t('uacWarning')),
                    uac.ownerBound && h('p', null, t('ownerBound')),
                    error &&
                      h(
                        'p',
                        { role: 'alert', className: 'auriga-warn' },
                        error,
                      ),
                    h(
                      'div',
                      { className: 'auriga-actions' },
                      pending
                        ? h(
                            Action,
                            {
                              disabled: busy,
                              onClick: () =>
                                run('auriga/uac/cancel', { id: challenge.id }),
                            },
                            t('cancel'),
                          )
                        : h(
                            Action,
                            {
                              primary: true,
                              disabled: busy,
                              onClick: () => run('auriga/uac/start'),
                            },
                            t(challenge ? 'uacRetry' : 'uacStart'),
                          ),
                    ),
                    challenge?.correlationId &&
                      h(
                        'small',
                        { className: 'auriga-ref' },
                        t('reference') +
                          ' ' +
                          challenge.correlationId.slice(0, 8),
                      ),
                  ),
                ),
          );
        }
        const launchLoginFragment = [
          '#auriga=login',
          '#auriga=platform-login',
        ].includes(window.location.hash);
        let loginOverlayAvailable = false;
        const loginRequests = new Set();
        const openPlatformLogin = (action) => {
          if (!loginRequests.size) return false;
          loginRequests.forEach((open) => open(action));
          return true;
        };
        function PlatformLogin() {
          const local = ['127.0.0.1', '[::1]', 'localhost'].includes(
            window.location.hostname,
          );
          const [open, setOpen] = React.useState(false);
          const [settled, setSettled] = React.useState(false);
          const [ownsLogin, setOwnsLogin] = React.useState(false);
          const [request, setRequest] = React.useState(0);
          const [loginTab, setLoginTab] = React.useState('uac');
          const attempted = React.useRef(false);
          const loginAction = React.useRef('inline_login');
          const manual = React.useRef(false);
          const manualPlatform = React.useRef(false);
          const cancellation = React.useRef(null);
          const uacAuthenticated = React.useRef(false);
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            open && ownsLogin ? 2000 : 15000,
            local &&
              (!settled || (open && ownsLogin) || uacAuthenticated.current),
          );
          const [uac, reloadUac, setUac] = useLocalStatus(
            'auriga/uac/status',
            open ? 2000 : 15000,
            local &&
              (!settled || (open && ownsLogin) || uacAuthenticated.current),
          );
          const hasLocalUac = !!uac?.available;
          const hasLocalUacRef = React.useRef(hasLocalUac);
          hasLocalUacRef.current = hasLocalUac;
          const uacSignedIn = hasLocalUac && uac.state === 'authenticated';
          // A failed status read cannot establish that the company session ended.
          // This ref only governs polling and the automatic dialog.
          if (uac?.available === false || uac?.state === 'signed_out')
            uacAuthenticated.current = false;
          else if (uacSignedIn) uacAuthenticated.current = true;
          const platformAvailable =
            !!shell?.configured && !!shell?.brokerAvailable;
          const show = (action) => {
            loginAction.current = 'inline_login';
            manual.current = true;
            manualPlatform.current = action === 'platform';
            setLoginTab(
              action !== 'platform' && hasLocalUacRef.current
                ? 'uac'
                : 'platform',
            );
            setSettled(false);
            reloadShell();
            reloadUac();
            setRequest((n) => n + 1);
          };
          const cancelLocalLogin = () => {
            if (!uac?.available || !uac.csrf || uac.state !== 'signed_out')
              return;
            // Even a failed or expired QR can coexist with a startup retry.
            // Before the QR arrives, suppress only automatic recovery.
            const id = uac.challenge?.id;
            postLocal(
              'auriga/uac/cancel',
              uac.csrf,
              id ? { id } : { automatic: true },
            )
              .then((next) => {
                if (!disposed) setUac(next);
              })
              .catch(() => {});
          };
          const cancelPlatformIfActive = () => {
            if (
              !shell?.csrf ||
              !(
                ownsLogin ||
                shell.inlineLogin ||
                shell.platform === 'authenticating'
              )
            )
              return;
            cancellation.current = postLocal(
              'auriga/shell/command',
              shell.csrf,
              { action: 'cancel_login' },
            ).catch(() => {});
          };
          const skip = () => {
            attempted.current = true;
            manual.current = false;
            manualPlatform.current = false;
            try {
              window.sessionStorage.setItem('auriga.login.skipped', '1');
            } catch {
              /* The in-memory attempt also suppresses automatic reopening. */
            }
            cancelPlatformIfActive();
            cancelLocalLogin();
            setOpen(false);
            setSettled(true);
          };
          const switchMode = (next) => {
            if (next === 'platform') {
              cancelLocalLogin();
              attempted.current = false;
              manualPlatform.current = true;
              setLoginTab('platform');
              return;
            }
            cancelPlatformIfActive();
            attempted.current = false;
            manualPlatform.current = false;
            setLoginTab('uac');
          };
          React.useEffect(() => {
            loginRequests.add(show);
            const onHash = () => {
              if (window.location.hash !== '#auriga=platform-login') return;
              window.history.replaceState(
                null,
                '',
                window.location.pathname + window.location.search,
              );
              // A tray navigation is automatic: it must respect the session skip.
              setSettled(false);
              reloadShell();
              reloadUac();
            };
            window.addEventListener('hashchange', onHash);
            onHash();
            return () => {
              loginRequests.delete(show);
              window.removeEventListener('hashchange', onHash);
            };
          }, []);
          React.useEffect(() => {
            if (!local || (shell === undefined && uac === undefined)) return;
            if (uac === undefined && !manualPlatform.current) return;
            // shell must be loaded before readiness: !shell?.configured is true
            // when shell is still undefined and would freeze status polling.
            if (shell === undefined) return;
            // Retry startup readiness slowly until the IPC broker appears (when no local UAC).
            setSettled(
              hasLocalUac ||
                (!!shell && (!shell.configured || !!shell.brokerAvailable)),
            );
            const needsPlatform =
              platformAvailable &&
              !shell?.loggedIn &&
              (!shell.automaticPlatformLink ||
                shell.inlineLogin?.step?.type === 'form');
            if (
              !manualPlatform.current &&
              !manual.current &&
              (uacAuthenticated.current ||
                (!open &&
                  uac?.state === 'signed_out' &&
                  [
                    'revalidation_rejected',
                    'revalidation_unreachable',
                    'user_logout',
                  ].includes(uac.lastOutcome)))
            ) {
              setOpen(false);
              return;
            }
            if (hasLocalUac) {
              if (uacSignedIn && !needsPlatform) {
                manualPlatform.current = false;
                setOpen(false);
                return;
              }
              if (manualPlatform.current && !needsPlatform) {
                manualPlatform.current = false;
                setOpen(false);
                return;
              }
            } else if (!needsPlatform) {
              if (manual.current && !shell?.loggedIn) {
                manual.current = false;
                setOpen(true);
                return;
              }
              manualPlatform.current = false;
              setOpen(false);
              return;
            }
            let skipped = false;
            try {
              skipped =
                window.sessionStorage.getItem('auriga.login.skipped') === '1';
            } catch {
              /* Storage is optional; attempted still guards this mount. */
            }
            if (manual.current || (!attempted.current && !skipped)) {
              const wasManualPlatform = manualPlatform.current;
              manual.current = false;
              attempted.current = false;
              const targetTab =
                wasManualPlatform || (uacSignedIn && needsPlatform)
                  ? 'platform'
                  : hasLocalUac
                    ? 'uac'
                    : 'platform';
              setLoginTab(targetTab);
              setOpen(true);
            }
          }, [
            shell,
            uac,
            request,
            hasLocalUac,
            uacSignedIn,
            platformAvailable,
          ]);
          React.useEffect(() => {
            if (!open || loginTab !== 'platform' || !platformAvailable) return;
            const controller = new AbortController();
            let live = true,
              release;
            const locks = window.navigator?.locks;
            if (typeof locks?.request !== 'function') return;
            locks
              .request(
                'auriga-platform-login',
                { signal: controller.signal },
                async () => {
                  if (!live) return;
                  // Refresh after obtaining the lock: a previous window may have
                  // authenticated or cancelled while this window was waiting.
                  const current = await reloadShell();
                  if (!live) return;
                  if (
                    !current?.configured ||
                    !current?.brokerAvailable ||
                    current.loggedIn
                  )
                    return;
                  setOwnsLogin(true);
                  await new Promise((resolve) => {
                    release = resolve;
                  });
                },
              )
              .catch(() => {});
            return () => {
              live = false;
              controller.abort();
              setOwnsLogin(false);
              Promise.resolve(cancellation.current).finally(() => release?.());
            };
          }, [open, loginTab, platformAvailable]);
          React.useEffect(() => {
            if (
              !open ||
              loginTab !== 'platform' ||
              !ownsLogin ||
              attempted.current ||
              !shell?.csrf ||
              !shell.configured ||
              !shell.brokerAvailable ||
              shell.automaticPlatformLink ||
              shell.loggedIn
            )
              return;
            attempted.current = true;
            if (shell.inlineLogin || shell.platform === 'authenticating')
              return;
            if (uacSignedIn && !manualPlatform.current) return;
            postLocal('auriga/shell/command', shell.csrf, {
              action: loginAction.current,
            })
              .catch(() => {})
              .finally(reloadShell);
          }, [open, loginTab, ownsLogin, shell, uacSignedIn]);
          if (!open) return null;
          const activeTab =
            hasLocalUac && (loginTab === 'uac' || !platformAvailable)
              ? 'uac'
              : 'platform';
          const showSwitch = hasLocalUac && platformAvailable;
          const content = h(
            'div',
            { className: 'auriga-shell auriga-login-content' },
            !HostModal &&
              h(
                'header',
                { className: 'auriga-login-header' },
                h(
                  'h3',
                  { className: 'auriga-login-title' },
                  t('loginModalTitle'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-login-close',
                    'aria-label': t('cancel'),
                    onClick: skip,
                  },
                  '×',
                ),
              ),
            h(
              'div',
              { className: 'auriga-login-stage' },
              activeTab === 'uac'
                ? h(LocalIdentityCard, {
                    uac,
                    setUac,
                    reload: reloadUac,
                    active: open && activeTab === 'uac',
                    modal: true,
                  })
                : ownsLogin || !platformAvailable
                  ? h(PlatformCard, {
                      boot: { mode: 'connect' },
                      localSignedIn: uacSignedIn,
                      shell,
                      reloadShell,
                      modal: true,
                    })
                  : h(
                      'p',
                      { role: 'status', className: 'auriga-login-error' },
                      t(
                        typeof window.navigator?.locks?.request === 'function'
                          ? 'loginOtherWindow'
                          : 'loginWindowUnsupported',
                      ),
                    ),
            ),
            h(
              'div',
              { className: 'auriga-login-footer' },
              showSwitch &&
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-login-link',
                    onClick: () =>
                      switchMode(activeTab === 'uac' ? 'platform' : 'uac'),
                  },
                  t(
                    activeTab === 'uac'
                      ? 'otherLoginMethods'
                      : 'switchToUacLogin',
                  ),
                ),
              showSwitch &&
                h('span', {
                  className: 'auriga-login-footer-sep',
                  'aria-hidden': true,
                }),
              h(
                'button',
                {
                  type: 'button',
                  className: 'auriga-login-link auriga-login-skip',
                  onClick: skip,
                },
                t('skipLocalDsh'),
              ),
            ),
          );
          return HostModal
            ? h(
                HostModal,
                {
                  open: true,
                  className: 'auriga-platform-login-dialog',
                  onClose: skip,
                  title: t('loginModalTitle'),
                  closeLabel: t('cancel'),
                },
                content,
              )
            : h(
                'dialog',
                {
                  ref: (dialog) => {
                    if (!dialog || dialog.open) return;
                    if (typeof dialog.showModal === 'function')
                      dialog.showModal();
                    else dialog.open = true;
                  },
                  className: 'auriga-login-modal',
                  'aria-modal': true,
                  'aria-label': t('loginModalTitle'),
                  onCancel: (e) => {
                    e.preventDefault();
                    skip();
                  },
                },
                content,
              );
        }
        function PlatformCard({
          boot,
          shell,
          reloadShell,
          gotoSettings,
          localSignedIn = false,
          modal = false,
        }) {
          const [busy, setBusy] = React.useState(false);
          const [outcome, setOutcome] = React.useState('');
          const [inlineFallback, setInlineFallback] = React.useState(false);
          const intent = React.useRef(null);
          const mounted = React.useRef(true);
          const commandAbort = React.useRef(null);
          React.useEffect(() => {
            mounted.current = true;
            return () => {
              mounted.current = false;
              commandAbort.current?.abort();
            };
          }, []);
          const view = platformView(boot, shell);
          const resident = shell?.loggedIn || shell?.resumeAvailable === true;
          const proofBackoff =
            shell?.localUacProof && shell.platform === 'unreachable';
          const canRetryLocal =
            !shell?.automaticPlatformLink &&
            !proofBackoff &&
            (shell?.canRetryLocalUac === true ||
              (view.kind === 'unreachable' && !resident && localSignedIn));
          const proofFailed = canRetryLocal && !!shell?.loginError;
          const previous = React.useRef(view.kind);
          React.useEffect(() => {
            const before = previous.current;
            previous.current = view.kind;
            if (before !== 'authenticating' || view.kind === 'authenticating')
              return;
            setOutcome(
              view.kind === 'connected' || view.kind === 'degraded'
                ? 'loginDone'
                : view.kind === 'reauth'
                  ? shell?.reason === 'expired'
                    ? 'loginExpired'
                    : ''
                  : view.kind === 'unreachable'
                    ? 'loginUnreachable'
                    : intent.current === 'cancel'
                      ? 'loginCancelled'
                      : 'loginDenied',
            );
            intent.current = null;
          }, [view.kind]);
          const command = (action, input) => {
            intent.current = action === 'cancel_login' ? 'cancel' : action;
            setBusy(true);
            setOutcome('');
            let controller;
            if (action !== 'logout' && action !== 'cancel_login') {
              commandAbort.current?.abort();
              controller = new AbortController();
              commandAbort.current = controller;
            }
            postLocal(
              'auriga/shell/command',
              shell?.csrf,
              {
                action,
                ...(input ? { input } : {}),
              },
              controller?.signal,
            )
              .catch((error) => {
                if (
                  !disposed &&
                  mounted.current &&
                  !controller?.signal.aborted &&
                  error.status !== 409
                )
                  setOutcome('loginUnreachable');
              })
              .finally(() => {
                if (disposed) return;
                if (!mounted.current || controller?.signal.aborted) return;
                setBusy(false);
                reloadShell();
              });
          };
          const inline = shell?.inlineLogin;
          React.useEffect(() => {
            if (
              (!modal && loginOverlayAvailable && !inlineFallback) ||
              !inline ||
              inline.step.type !== 'qr' ||
              busy
            )
              return;
            const timer = setTimeout(
              () => command('inline_advance', { operation: 'poll' }),
              2000,
            );
            return () => clearTimeout(timer);
          }, [inline, busy, modal, inlineFallback]);
          const localized = (text) => text?.[state.locale] ?? text?.en ?? '';
          const altProviders = (inline?.providers ?? []).filter(
            (provider) => provider.id !== inline?.providerId,
          );
          const inlineView =
            inline &&
            h(
              'div',
              { className: 'auriga-scan' },
              !modal &&
                inline.providers.length > 1 &&
                h(
                  'div',
                  { className: 'auriga-actions' },
                  ...inline.providers.map((provider) =>
                    h(
                      'button',
                      {
                        key: provider.id,
                        type: 'button',
                        disabled: busy,
                        onClick: () => {
                          if (provider.id !== inline.providerId)
                            command('inline_advance', {
                              operation: 'select',
                              providerId: provider.id,
                            });
                        },
                      },
                      localized(provider.displayName),
                    ),
                  ),
                ),
              inline.step.type === 'qr' &&
                inline.qr &&
                h(
                  'figure',
                  { className: 'auriga-qr', 'data-state': inline.step.status },
                  h(
                    'div',
                    { className: 'auriga-qr-frame' },
                    h(
                      'svg',
                      {
                        viewBox: `0 0 ${inline.qr.size} ${inline.qr.size}`,
                        width: modal ? 160 : 168,
                        height: modal ? 160 : 168,
                        role: 'img',
                        'aria-label': t('uacQr'),
                      },
                      h('rect', {
                        width: inline.qr.size,
                        height: inline.qr.size,
                        fill: '#fff',
                      }),
                      h('path', { d: inline.qr.path, fill: '#000' }),
                    ),
                  ),
                  h(
                    'figcaption',
                    { role: 'status' },
                    t('uac_' + inline.step.status),
                  ),
                ),
              inline.step.type === 'form' &&
                h(
                  'form',
                  {
                    key: inline.providerId + inline.step.formId,
                    onSubmit: (event) => {
                      event.preventDefault();
                      const values = {};
                      for (const field of inline.step.fields) {
                        if (field.kind === 'info') continue;
                        const control = event.currentTarget.elements.namedItem(
                          field.name,
                        );
                        if (control)
                          values[field.name] =
                            field.kind === 'checkbox'
                              ? control.checked
                              : control.value;
                      }
                      event.currentTarget.reset();
                      command('inline_advance', {
                        operation: 'submit',
                        formId: inline.step.formId,
                        values,
                      });
                    },
                  },
                  inline.step.title &&
                    h('h4', null, localized(inline.step.title)),
                  inline.step.error &&
                    h(
                      'p',
                      {
                        role: 'alert',
                        className: modal ? 'auriga-login-error' : undefined,
                      },
                      inline.step.error.code === 'iam.invalid_credentials'
                        ? t('loginBadCredentials')
                        : localized(inline.step.error.message) ||
                            inline.step.error.code,
                    ),
                  ...inline.step.fields.map((field) =>
                    h(
                      'label',
                      { key: field.name },
                      field.kind !== 'hidden' &&
                        (localized(field.label) || field.name),
                      field.kind === 'info'
                        ? h('p', null, localized(field.help))
                        : field.kind === 'select'
                          ? h(
                              'select',
                              {
                                name: field.name,
                                disabled: busy,
                                required: field.required,
                              },
                              ...(field.options ?? []).map((option) =>
                                h(
                                  'option',
                                  { key: option.value, value: option.value },
                                  localized(option.label),
                                ),
                              ),
                            )
                          : h('input', {
                              name: field.name,
                              type: [
                                'password',
                                'checkbox',
                                'hidden',
                                'email',
                                'tel',
                              ].includes(field.kind)
                                ? field.kind
                                : 'text',
                              autoComplete: field.autocomplete,
                              required: field.required,
                              maxLength: field.maxLength,
                              defaultValue:
                                typeof field.value === 'string'
                                  ? field.value
                                  : undefined,
                              disabled: busy,
                            }),
                    ),
                  ),
                  h(
                    'button',
                    { type: 'submit', disabled: busy },
                    localized(inline.step.submitLabel) || t('platformLogin'),
                  ),
                ),
              modal &&
                altProviders.length > 0 &&
                h(
                  'div',
                  { className: 'auriga-login-switch-wrap' },
                  ...altProviders.map((provider) =>
                    h(
                      'button',
                      {
                        key: provider.id,
                        type: 'button',
                        className: 'auriga-login-switch',
                        disabled: busy,
                        onClick: () =>
                          command('inline_advance', {
                            operation: 'select',
                            providerId: provider.id,
                          }),
                      },
                      localized(provider.displayName),
                    ),
                  ),
                ),
            );
          const account = shell?.account;
          const hint = [
            'source_disabled',
            'admin_disabled',
            'member_disabled',
          ].includes(shell?.reason)
            ? 'accessDisabled'
            : view.kind === 'unreachable' && !shell?.brokerAvailable
              ? 'brokerUnavailable'
              : view.kind;
          return h(
            'section',
            {
              className: modal
                ? 'auriga-card auriga-login-card'
                : 'auriga-card',
              'aria-label': t('platformCard'),
            },
            !modal && h('header', null, h('h3', null, t('platformCard'))),
            !modal &&
              h(
                'div',
                { className: 'auriga-row' },
                h(Dot, { tone: view.tone }),
                h(
                  'strong',
                  { role: 'status' },
                  t(
                    proofFailed
                      ? 'loginPlatformFailed'
                      : 'platform_' + view.kind,
                  ),
                ),
              ),
            !modal && !proofFailed && h('p', null, t('platformHint_' + hint)),
            shell?.loggedIn &&
              h(
                'dl',
                null,
                account?.displayName && h('dt', null, t('identityLabel')),
                account?.displayName && h('dd', null, account.displayName),
                boot?.connection?.endpointId && h('dt', null, t('endpoint')),
                boot?.connection?.endpointId &&
                  h('dd', null, boot.connection.endpointId),
                h('dt', null, t('received')),
                h('dd', null, String(boot?.connection?.received ?? 0)),
              ),
            view.kind === 'authenticating' &&
              !inline &&
              h(
                'p',
                {
                  role: 'status',
                  className: modal ? 'auriga-login-uac-ttl' : undefined,
                },
                shell?.automaticPlatformLink
                  ? t('automaticPlatformLink')
                  : modal
                    ? t(shell?.localUacProof ? 'loginLinking' : 'loading')
                    : t(
                        shell?.localUacProof
                          ? 'loginLinking'
                          : 'loginBrowserHint',
                      ),
              ),
            !modal &&
              !canRetryLocal &&
              ['signedOut', 'reauth'].includes(view.kind) &&
              h('p', { className: 'auriga-muted' }, t('loginMethods')),
            (modal ||
              !loginOverlayAvailable ||
              inlineFallback ||
              shell?.localUacProof) &&
              inlineView,
            !modal &&
              view.kind === 'authenticating' &&
              !inline &&
              shell?.deviceAttempt &&
              h(
                'p',
                { role: 'status', 'aria-live': 'polite' },
                t('loginCompare'),
                ' ',
                h('strong', null, shell.deviceAttempt.userCode),
              ),
            proofBackoff && h('p', { role: 'status' }, t('loginProofBackoff')),
            shell?.reason === 'rate_limited' &&
              view.kind === 'unreachable' &&
              h(
                'p',
                {
                  role: 'status',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginRateLimited'),
              ),
            [
              'iam.uac_proof_subject_required',
              'iam.uac_proof_rejected',
              'iam.uac_proof_provider_required',
            ].includes(shell?.loginError?.code) &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginProofRequired'),
              ),
            shell?.reason === 'platform_rejected' &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t('loginRejected'),
              ),
            shell?.reason === 'login_denied' &&
              h(
                'p',
                {
                  role: 'alert',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t(
                  shell?.loginError?.code === 'iam.invalid_credentials'
                    ? 'loginBadCredentials'
                    : 'loginDenied',
                ),
              ),
            !modal &&
              shell?.loginError &&
              h(
                'details',
                { className: 'auriga-muted' },
                h('summary', null, t('loginDetails')),
                shell.loginError.code,
                ' / ',
                shell.loginError.correlationId,
              ),
            outcome &&
              h(
                'p',
                {
                  role: 'status',
                  'aria-live': 'polite',
                  className: modal ? 'auriga-login-error' : undefined,
                },
                t(outcome),
              ),
            (!modal || !inline || inline.step.type !== 'form') &&
              h(
                'div',
                { className: 'auriga-actions' },
                view.kind === 'unconfigured' &&
                  typeof gotoSettings === 'function' &&
                  h(
                    Action,
                    { primary: true, onClick: gotoSettings },
                    t('configurePlatform'),
                  ),
                canRetryLocal &&
                  h(
                    Action,
                    {
                      primary: true,
                      disabled: busy || !shell?.csrf,
                      onClick: () => command('retry_local_uac'),
                    },
                    t('retryLocalUac'),
                  ),
                ['signedOut', 'reauth'].includes(view.kind) &&
                  h(
                    Action,
                    {
                      primary: !canRetryLocal,
                      disabled: busy || !shell?.csrf,
                      onClick: !modal
                        ? () => {
                            if (
                              !openPlatformLogin(
                                canRetryLocal ? 'platform' : 'inline_login',
                              )
                            ) {
                              setInlineFallback(true);
                              command('inline_login');
                            }
                          }
                        : () => command('inline_login'),
                    },
                    t(modal ? 'platformLogin' : 'platformInlineLogin'),
                  ),
                view.kind === 'authenticating' &&
                  h(
                    Action,
                    { disabled: busy, onClick: () => command('cancel_login') },
                    t('cancel'),
                  ),
                !proofBackoff &&
                  !canRetryLocal &&
                  [
                    'unreachable',
                    'recovering',
                    'degraded',
                    'connected',
                  ].includes(view.kind) &&
                  h(
                    Action,
                    {
                      disabled: busy,
                      onClick:
                        resident && view.kind !== 'connected' && shell?.csrf
                          ? () => command('reconnect')
                          : reloadShell,
                    },
                    t(
                      view.kind === 'connected' || !resident || !shell?.csrf
                        ? 'refresh'
                        : 'reconnect',
                    ),
                  ),
                shell?.loggedIn &&
                  h(
                    Action,
                    { disabled: busy, onClick: () => command('logout') },
                    t('platformLogout'),
                  ),
              ),
          );
        }
        function localProfile(uac, shell) {
          if (
            uac?.available !== true ||
            uac.reason ||
            uac.state !== 'authenticated'
          )
            return undefined;
          const matched =
            shell?.loggedIn === true &&
            uac.platformLink === 'matched' &&
            typeof uac.platformBinding === 'string' &&
            /^[0-9a-f]{64}$/.test(uac.platformBinding) &&
            uac.platformBinding === shell.account?.profileBinding;
          return { ...(matched ? shell.account : {}), ...uac };
        }

        function safeAvatar(value) {
          if (
            typeof value !== 'string' ||
            value.length > 2048 ||
            !/^https?:\/\//.test(value) ||
            /[\s"'<>\\]/.test(value) ||
            Array.from(value).some(
              (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
            )
          )
            return undefined;
          try {
            const url = new URL(value);
            if (
              url.hostname &&
              !url.username &&
              !url.password &&
              !url.hash &&
              url.port !== '0'
            )
              return url;
          } catch {
            /* Optional profile data. */
          }
        }

        // Only reuse a successfully displayed URL for the current, verified
        // session. Browser HTTP caching owns image bytes; no avatar proxy.
        const avatarCacheKey = 'auriga.account-avatar.v1';
        const avatarCacheTtl = 60 * 60 * 1000;
        function cacheAvatar(scope, url) {
          if (!scope || !url || url.search) return;
          try {
            window.sessionStorage.setItem(
              avatarCacheKey,
              JSON.stringify({
                scope,
                url: url.href,
                expires: Date.now() + avatarCacheTtl,
              }),
            );
          } catch {
            /* Browser storage is optional. */
          }
        }
        function cachedAvatar(scope) {
          if (!scope) return undefined;
          try {
            const saved = JSON.parse(
              window.sessionStorage.getItem(avatarCacheKey),
            );
            if (saved?.scope === scope && saved.expires > Date.now()) {
              const url = safeAvatar(saved.url);
              if (url && !url.search) return url;
            }
          } catch {
            /* Browser storage is optional. */
          }
        }
        function clearAvatar() {
          try {
            window.sessionStorage.removeItem(avatarCacheKey);
          } catch {
            /* Optional. */
          }
        }
        function avatarScope(local, account) {
          if (local) {
            // An inherited platform photo is scoped to BOTH live identities so
            // an old platform photo can never fill a missing local avatar.
            if (!local.empNo || !local.loginAt) return undefined;
            const binding =
              typeof account?.profileBinding === 'string' &&
              /^[0-9a-f]{64}$/.test(account.profileBinding) &&
              local.platformLink === 'matched' &&
              local.platformBinding === account.profileBinding;
            return JSON.stringify([
              'uac',
              local.empNo,
              local.loginAt,
              binding ? account.profileBinding : null,
            ]);
          }
          if (
            typeof account?.profileBinding === 'string' &&
            /^[0-9a-f]{64}$/.test(account.profileBinding)
          )
            return JSON.stringify(['platform', account.profileBinding]);
        }
        function useAvatar(
          candidate,
          scope,
          size,
          fallback,
          signedOut = false,
        ) {
          const url = safeAvatar(candidate) ?? cachedAvatar(scope);
          const src = url?.href;
          const key = src ? JSON.stringify([scope, src]) : undefined;
          const [failure, setFailure] = React.useState(null);
          const [loaded, setLoaded] = React.useState(null);
          const active = React.useRef(null);
          active.current = key;
          const errors = failure?.key === key ? (failure?.count ?? 0) : 0;
          const waiting = errors > 0 && !failure.retry;
          React.useEffect(() => {
            if (signedOut) clearAvatar();
          }, [signedOut]);
          React.useEffect(() => {
            if (!waiting || errors > 2) return undefined;
            const timer = setTimeout(
              () => {
                setFailure((current) =>
                  current === failure ? { ...current, retry: true } : current,
                );
              },
              errors === 1 ? 1500 : 6000,
            );
            return () => clearTimeout(timer);
          }, [waiting, errors, failure]);
          if (!src || waiting) return fallback;
          return h(
            'span',
            { className: 'auriga-avatar-image' },
            loaded !== key ? fallback : null,
            h('img', {
              key: `${key}:${errors}`,
              src,
              alt: '',
              width: size,
              height: size,
              referrerPolicy: 'no-referrer',
              draggable: false,
              style: { opacity: loaded === key ? 1 : 0 },
              onLoad: () => {
                if (active.current !== key) return;
                setLoaded(key);
                cacheAvatar(scope, url);
              },
              onError: () => {
                if (active.current !== key) return;
                setLoaded(null);
                setFailure({ key, count: errors + 1, retry: false });
              },
            }),
          );
        }

        function MailHome({ shell, active, onBadge, generation }) {
          const [View, setView] = React.useState(null);
          const [failed, setFailed] = React.useState(false);
          React.useEffect(() => {
            if (!active || View) return;
            let live = true;
            setFailed(false);
            import(localURL('auriga/shell-ui/mail.js?view=mail'))
              .then((module) => {
                if (live && !disposed)
                  setView(() => module.createMailUI(React, Action));
              })
              .catch(() => {
                if (live && !disposed) setFailed(true);
              });
            return () => {
              live = false;
            };
          }, [active, !!View]);
          React.useEffect(() => () => onBadge(0), []);
          const request = async (action, input = {}, signal) => {
            if (disposed || shellSignOutFence)
              throw new Error('common.unauthenticated');
            const response = await fetch(
              localURL('auriga/shell/mail/' + action),
              {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                redirect: 'error',
                signal,
                headers: {
                  'content-type': 'application/json',
                  'X-Auriga-CSRF': shell.csrf,
                },
                body: JSON.stringify({ generation, input }),
              },
            );
            const value = await response.json();
            if (!response.ok) throw new Error(value.code);
            return value;
          };
          const available =
            !shell.statusStale &&
            !shell.recovering &&
            shell.platform === 'authenticated';
          React.useEffect(() => {
            if (!available) {
              onBadge(0);
              return;
            }
            if (active) return;
            const control = new AbortController();
            let checking = false;
            async function refresh() {
              if (document.hidden || checking || control.signal.aborted) return;
              checking = true;
              try {
                const value = await request('unread', {}, control.signal);
                if (
                  !control.signal.aborted &&
                  Number.isInteger(value?.unreadCount)
                )
                  onBadge(value.unreadCount);
              } catch {
                if (!control.signal.aborted) onBadge(0);
              } finally {
                checking = false;
              }
            }
            void refresh();
            const timer = setInterval(refresh, 60000);
            document.addEventListener('visibilitychange', refresh);
            return () => {
              control.abort();
              clearInterval(timer);
              document.removeEventListener('visibilitychange', refresh);
            };
          }, [active, available, generation, shell.csrf]);
          if (!View)
            return (
              active &&
              h(Blocked, {
                title: t('inbox'),
                detail: t(failed ? 'failed' : 'loading'),
              })
            );
          return h(View, {
            request,
            active,
            onBadge,
            account: shell.account,
            locale: ctx.locale.getLocale().active,
          });
        }

        function useCloudView() {
          const [View, setView] = React.useState(null);
          const [loadFailed, setLoadFailed] = React.useState(false);
          const [fallback, setFallback] = React.useState(null);
          React.useEffect(() => {
            let live = true;
            import(localURL('auriga/shell-ui/overview.js?view=home'))
              .then((module) => {
                if (live && !disposed)
                  setView(() => module.createOverviewUI(React));
              })
              .catch(() => {
                if (!live || disposed) return;
                setLoadFailed(true);
                // Cloud actions must still work if only the Home module failed.
                import(localURL('auriga/settings/ui.js'))
                  .then((module) => {
                    if (live && !disposed) setFallback(module);
                  })
                  .catch(() => {});
              });
            return () => {
              live = false;
            };
          }, []);
          return { View, loadFailed, connectionUI: View ?? fallback };
        }
        function OverviewHome({
          shell,
          uac,
          version,
          active,
          View,
          loadFailed,
        }) {
          const locale = ctx.locale.getLocale().active;
          const local = localProfile(uac, shell);
          if (!View)
            return h(
              'div',
              {
                className: 'auriga-home',
                role: loadFailed ? 'alert' : 'status',
              },
              h(
                'div',
                { className: 'auriga-home-inner' },
                t(loadFailed ? 'failed' : 'loading'),
              ),
            );
          const localSignedIn = !!local;
          const cloud = View.platformConnectionView(shell, localSignedIn);
          const cloudLabel = View.platformConnectionLabel(cloud.label, locale);
          const localRechecking =
            localSignedIn &&
            (uac.statusStale || uac.revalidation === 'retrying');
          const networkLinked =
            !shell?.statusStale && shell?.network?.connected === true;
          const messaging = shell?.network?.messagingState;
          const networkReady =
            networkLinked && (messaging === undefined || messaging === 'ready');
          const statusItems = [
            {
              id: 'local',
              tone: localRechecking
                ? 'warn'
                : localSignedIn
                  ? 'success'
                  : 'idle',
              label: t('overviewLocal'),
              detail: localRechecking
                ? t('revalidationRetrying')
                : localSignedIn
                  ? t('overviewStatusOn')
                  : t('overviewStatusOff'),
            },
            {
              id: 'cloud',
              tone:
                cloud.label === 'platformConnected'
                  ? 'success'
                  : cloud.label === 'platformDisconnected'
                    ? 'idle'
                    : 'warn',
              label: t('overviewCloud'),
              detail: cloudLabel,
            },
            {
              id: 'team',
              tone: 'idle',
              label: t('overviewTeam'),
              detail: t('overviewTeamPlaceholder'),
            },
            {
              id: 'network',
              tone: networkReady ? 'success' : networkLinked ? 'warn' : 'idle',
              label: t('overviewNetwork'),
              detail: !networkLinked
                ? t('overviewNetworkOff')
                : networkReady
                  ? t('overviewNetworkOn')
                  : messaging === 'starting'
                    ? t('overviewMessagingStarting')
                    : messaging === 'recovering'
                      ? t('overviewMessagingRecovering')
                      : t('overviewMessagingUnavailable'),
            },
          ];
          return h(View.OverviewPage, {
            brand: h(BrandMark, { size: 30 }),
            title: t('homeTitle'),
            tagline: t('homeTagline'),
            version,
            items: statusItems,
            locale,
            active,
          });
        }
        const appearanceKey = 'auriga.theme.enabled';
        const themeState = { enabled: false, busy: false, failed: false };
        try {
          themeState.enabled =
            window.localStorage.getItem(appearanceKey) === 'true';
        } catch {
          /* This window can still change its theme without local storage. */
        }
        let appearance;
        try {
          const module = require('auriga-dsh/appearance');
          let standaloneDreamSkin = false;
          try {
            require('dsh-dream-skin');
            standaloneDreamSkin = true;
          } catch {
            /* Only the Auriga-integrated theme is controlled here. */
          }
          if (
            !standaloneDreamSkin &&
            module.__aurigaAppearanceInject?.length &&
            ctx.inject &&
            typeof module.install === 'function'
          )
            appearance = module;
        } catch {
          /* Older web hosts can load the Auriga shell without the theme bundle. */
        }
        let appearanceScope;
        const startAppearance = () => {
          if (disposed) return;
          appearanceScope ??= ctx.inject(
            appearance.__aurigaAppearanceInject,
            function aurigaTheme(scope) {
              appearance.install(scope);
            },
          );
          return appearanceScope;
        };
        const stopAppearance = async () => {
          const scope = appearanceScope;
          appearanceScope = undefined;
          await scope?.dispose();
        };
        const toggleAppearance = async () => {
          if (themeState.busy || disposed) return;
          const next = !themeState.enabled;
          themeState.busy = true;
          themeState.failed = false;
          emit();
          try {
            if (next) await startAppearance();
            else await stopAppearance();
            themeState.enabled = next;
            try {
              window.localStorage.setItem(appearanceKey, String(next));
            } catch {
              /* The current theme is already applied. */
            }
          } catch {
            themeState.failed = true;
            if (next) await stopAppearance().catch(() => {});
          } finally {
            themeState.busy = false;
            emit();
          }
        };
        function ThemePage({ renderSlot }) {
          useHostState();
          const { enabled, busy, failed } = themeState;
          return h(
            'div',
            {
              className: 'auriga-appearance-page',
              'data-testid': 'auriga-appearance',
            },
            appearance &&
              h(
                'div',
                { className: 'auriga-appearance-toggle' },
                h('span', null, t('appearanceEnabled')),
                h('button', {
                  type: 'button',
                  className: 'auriga-setting-switch',
                  role: 'switch',
                  'aria-label': t('appearanceEnabled'),
                  'aria-checked': enabled ? 'true' : 'false',
                  disabled: busy,
                  onClick: toggleAppearance,
                }),
              ),
            (!appearance ||
              failed ||
              (enabled && typeof renderSlot !== 'function')) &&
              h(
                'p',
                { className: 'auriga-muted', role: 'status' },
                t('appearanceUnavailable'),
              ),
            appearance &&
              enabled &&
              typeof renderSlot === 'function' &&
              renderSlot('auriga.appearance.body', {}),
          );
        }
        function NativeInventory() {
          const rows = nativeSnapshot?.rows ?? [];
          return h(
            'section',
            {
              className: 'auriga-card auriga-local-inventory',
              'aria-label': t('nativeInventory'),
            },
            h(
              'div',
              { className: 'auriga-row' },
              h('h3', null, t('nativeInventory')),
              h(
                'button',
                {
                  type: 'button',
                  disabled: !!nativePending,
                  onClick: () => void readNativeInventory(true),
                },
                t('nativeRefresh'),
              ),
            ),
            (nativeFailed || !nativeSnapshot) &&
              h(
                'p',
                { role: 'status' },
                t(
                  nativeFailed
                    ? nativeSnapshot
                      ? 'nativeStale'
                      : 'nativeUnavailable'
                    : 'nativeLoading',
                ),
              ),
            nativeSnapshot &&
              ['plugin', 'skill'].map((kind) => {
                const list = rows.filter((row) => row.kind === kind);
                const partial =
                  nativeSnapshot.availability[
                    kind === 'plugin' ? 'plugins' : 'skills'
                  ] !== 'available';
                return h(
                  'div',
                  { key: kind },
                  h(
                    'h4',
                    null,
                    t(kind === 'plugin' ? 'nativePlugins' : 'nativeSkills'),
                  ),
                  list.length > 0 &&
                    h(
                      'ul',
                      null,
                      ...list.map((row) =>
                        h(
                          'li',
                          { key: row.id },
                          row.name,
                          row.version && ' · ' + row.version,
                          typeof row.enabled === 'boolean' &&
                            ' · ' +
                              t(
                                row.enabled
                                  ? 'nativeEnabled'
                                  : 'nativeDisabled',
                              ),
                        ),
                      ),
                    ),
                  (partial || !list.length) &&
                    h(
                      'p',
                      { className: 'auriga-muted' },
                      t(partial ? 'nativePartial' : 'nativeEmpty'),
                    ),
                );
              }),
          );
        }
        const PanelMount = ({ mountRef }) =>
          h('div', { ref: mountRef, className: 'auriga-panel-mount' });
        function CloudArt({ page }) {
          const path = (d, props) => h('path', { d, ...props });
          const paper = { fill: 'var(--paper)' },
            face = { fill: 'currentColor' },
            white = { stroke: 'white' };
          return h(
            'svg',
            {
              className: 'auriga-cloud-art',
              'aria-hidden': true,
              viewBox: '0 0 240 140',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.8,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
            h('ellipse', {
              cx: 120,
              cy: 119,
              rx: 46,
              ry: 4,
              ...face,
              opacity: 0.09,
              stroke: 'none',
            }),
            h(
              'g',
              { opacity: 0.45, strokeWidth: 1.2 },
              path('M29 86Q7 34 90 56T202 90Q236 70 179 36', {
                strokeDasharray: '3 5',
              }),
              h('circle', { cx: 34, cy: 92, r: 3 }),
              h('circle', { cx: 176, cy: 35, r: 3 }),
              path('M63 91l-12 17m129-10 21-15'),
            ),
            path(
              'M62 23q1 11 11 12-10 1-11 12-1-11-11-12 10-1 11-12M190 55q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9',
              { ...face, stroke: 'none' },
            ),
            path('M51 108h.1M201 83h.1M180 98h.1M63 91h.1', { strokeWidth: 3 }),
            page === 'team'
              ? h(
                  'g',
                  null,
                  path(
                    'M105 74V45q0-10 10-10h39q10 0 10 10v26q0 10-10 10h-1v13l-16-13h-22q-10 0-10-7Z',
                    paper,
                  ),
                  path(
                    'M78 66q0-10 10-10h42q10 0 10 10v23q0 10-10 10h-22l-18 13V99h-2q-10 0-10-10Z',
                    face,
                  ),
                  path('M98 78h24', {
                    ...white,
                    strokeWidth: 5,
                    strokeDasharray: '.1 11',
                  }),
                )
              : page === 'inbox'
                ? h(
                    'g',
                    null,
                    path('M78 61l42-32 42 32v43H78z', paper),
                    h('rect', {
                      x: 90,
                      y: 40,
                      width: 60,
                      height: 55,
                      rx: 5,
                      fill: 'var(--dsw-alias-bg-layer-1,Canvas)',
                    }),
                    path('M102 53h35m-35 9h24'),
                    path('M78 61l42 27 42-27v39q0 5-6 5H84q-6 0-6-5Z', face),
                    path('M81 102l29-20m49 20-29-20', {
                      ...white,
                      opacity: 0.7,
                    }),
                  )
                : h(
                    'g',
                    null,
                    path('M82 50l38-19 38 19v43l-38 20-38-20z', paper),
                    path('M120 70l38-20v43l-38 20z', {
                      ...face,
                      fillOpacity: 0.65,
                    }),
                    path(
                      'M82 50l38 20 38-20M120 70v43M101 41l38 19v14l7-4V56l-38-19M92 79l12 6m-12 1 8 4',
                    ),
                  ),
          );
        }
        function Main({ renderSlot } = {}) {
          const desktop = useDesktopUpdate();
          const host = useHostState();
          const [phase, retry] = useBootstrap(true);
          const [authRequired, setAuthRequired] = React.useState(false);
          const [tab, updateTab] = React.useState(() => selectedTab);
          const setTab = (value) => {
            selectedTab = value;
            updateTab(value);
          };
          const [navExpanded, setNavExpanded] = React.useState(readNavExpanded);
          const [inboxBadge, setInboxBadge] = React.useState(0);
          const ref = React.useRef(null);
          const boot = phase.status === 'ready' ? phase.boot : undefined;
          // Desktop is a loopback DSH host. Start its identity route even
          // when the resource bundle is missing or has failed integrity checks.
          const local =
            !dedicatedHost &&
            (phase.boot
              ? phase.boot.mode !== 'managed'
              : ['127.0.0.1', '[::1]', 'localhost'].includes(
                  window.location.hostname,
                ));
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            4000,
            // Managed instances also expose platform status on Home.
            local || phase.boot?.mode === 'managed',
          );
          const [uac] = useLocalStatus('auriga/uac/status', 15000, local);
          // The dedicated per-session panel requires the legacy messaging capability.
          // A headquarters operator controls node receipt in Network settings instead.
          const showInbox =
            !dedicatedHost || boot?.messagingConfigured === true;
          React.useEffect(() => {
            if (boot && !showInbox && tab === 'inbox') setTab('settings');
          }, [boot, showInbox, tab]);
          const nativeDesktop =
            !!dedicatedHost ||
            (phase.boot ? phase.boot.mode !== 'managed' : !!desktop);
          const nativeMine = nativeDesktop && tab === 'mine';
          React.useEffect(() => {
            if (nativeDesktop && !desktop?.required) void readNativeInventory();
          }, [nativeDesktop, !!desktop?.required, nativeMine]);
          const platform = platformView(phase.boot, local ? shell : undefined);
          const { View, loadFailed, connectionUI } = useCloudView();
          const [connecting, setConnecting] = React.useState(false);
          const inFlight = React.useRef(false);
          const catalogSession =
            boot?.mode === 'connect' &&
            desktopCatalog &&
            (!shell?.account?.subject ||
              (desktopCatalog.ownerId === shell.account.subject &&
                desktopCatalog.generation ===
                  catalogGenerationOf(shell.account)))
              ? desktopCatalog
              : undefined;
          const resourcesReady =
            !!boot &&
            boot.source !== 'native' &&
            (boot.mode === 'managed' ||
              (boot.mode === 'connect' &&
                (!!catalogSession || shell?.loggedIn === true)));
          const managementReady =
            boot?.mode === 'connect' &&
            !desktop?.required &&
            shell?.loggedIn === true &&
            !shell.statusStale &&
            !shell.recovering &&
            !catalogSuspended &&
            !authRequired &&
            !shellSignOutFence &&
            (shell.platform === undefined ||
              shell.platform === 'authenticated');
          // The signed panel combines native inventory and scoped platform
          // resources. Keep native-only access independent of the cloud gate.
          const unifiedMine = nativeMine && managementReady && !!catalogSession;
          // Older brokers may authenticate without supplying a catalog scope.
          // Preserve the legacy platform view, but never reuse a mismatched scope.
          const legacyMine = nativeMine && managementReady && !desktopCatalog;
          const showMinePanel = unifiedMine || legacyMine;
          React.useEffect(() => {
            const container = ref.current;
            if (!container || !boot || !verifiedPanel()) return;
            if (!panelElement) {
              panelElement = document.createElement(ELEMENT);
              panelElement.setAttribute('tabs', 'host');
              const root = panelElement.shadowRoot;
              if (root) {
                // Activity Bar owns navigation.
                const chrome = document.createElement('style');
                chrome.textContent =
                  'aside.resources > .resource-header,aside.resources > nav[role="tablist"]{display:none}';
                root.append(chrome);
              }
            }
            const el = panelElement;
            detachPanel?.();
            const onNav = (ev) => navigate(ev.detail?.to);
            const onNotify = (ev) => notify(ev.detail);
            const onAuth = () => {
              if (local && desktopCatalog) {
                // Wait for the regular poll before resuming a denied catalog.
                suspendDesktopCatalog();
                return;
              }
              setAuthRequired(true);
              if (local) void reloadShell();
            };
            el.addEventListener('auriga-navigate', onNav);
            el.addEventListener('auriga-notify', onNotify);
            el.addEventListener('auriga-auth-required', onAuth);
            container.append(el);
            const cleanup = () => {
              el.removeEventListener('auriga-navigate', onNav);
              el.removeEventListener('auriga-notify', onNotify);
              el.removeEventListener('auriga-auth-required', onAuth);
              if (el.parentNode === container) el.remove();
              if (detachPanel === cleanup) detachPanel = undefined;
              const index = cleanups.indexOf(cleanup);
              if (index >= 0) cleanups.splice(index, 1);
            };
            detachPanel = cleanup;
            cleanups.push(cleanup);
            return cleanup;
          }, [boot]);
          React.useEffect(() => {
            const el = panelElement;
            if (!el || !boot) return;
            el.hidden =
              !!desktop?.required ||
              !resourcesReady ||
              (nativeMine && !showMinePanel);
            if (resourcesReady || boot.mode === 'standalone') {
              const next = panelContext(boot, catalogSession);
              if (
                !el.context ||
                Object.keys(next).some((key) => next[key] !== el.context[key])
              )
                el.context = next;
            } else if (el.context && !desktopCatalog) el.context = undefined;
          }, [
            boot,
            resourcesReady,
            catalogSession,
            host.locale,
            host.theme,
            nativeMine,
            showMinePanel,
            !!desktop?.required,
          ]);
          React.useEffect(() => {
            if (
              shell?.loggedIn === true &&
              !shell.statusStale &&
              !shell.recovering &&
              (shell.platform === undefined ||
                shell.platform === 'authenticated')
            )
              setAuthRequired(false);
          }, [shell]);
          React.useEffect(() => {
            if (
              resourcesReady &&
              panelElement?.context &&
              !panelElement.hidden &&
              (tab === 'market' || tab === 'mine')
            )
              panelElement.showTab?.(tab);
          }, [
            tab,
            boot,
            catalogSession,
            resourcesReady,
            showMinePanel,
            !!desktop?.required,
          ]);
          React.useEffect(() => {
            if (local) return;
            let cancelled = false;
            const refreshBadge = () => {
              Promise.resolve()
                .then(() => consentBridge?.snapshot?.())
                .then((snapshot) => {
                  if (cancelled) return;
                  const count = Array.isArray(snapshot?.pending)
                    ? snapshot.pending.length
                    : 0;
                  setInboxBadge(count);
                })
                .catch(() => {
                  if (!cancelled) setInboxBadge(0);
                });
            };
            const onVis = () => {
              if (!document.hidden) refreshBadge();
            };
            refreshBadge();
            const timer = setInterval(() => {
              if (!document.hidden) refreshBadge();
            }, 15000);
            document.addEventListener('visibilitychange', onVis);
            return () => {
              cancelled = true;
              clearInterval(timer);
              document.removeEventListener('visibilitychange', onVis);
            };
          }, [local, tab]);
          React.useEffect(() => {
            const onKeyDown = (event) => {
              if (
                (event.metaKey || event.ctrlKey) &&
                !event.shiftKey &&
                !event.altKey &&
                event.key === ','
              ) {
                event.preventDefault();
                setTab('settings');
              }
            };
            window.addEventListener('keydown', onKeyDown);
            return () => window.removeEventListener('keydown', onKeyDown);
          }, []);
          const toggleNavExpanded = () => {
            setNavExpanded((current) => {
              const next = !current;
              writeNavExpanded(next);
              return next;
            });
          };

          const cloud =
            local && connectionUI
              ? connectionUI.platformConnectionView(
                  shell,
                  !!localProfile(uac, shell),
                )
              : null;
          const configured = platform.kind !== 'unconfigured';
          const cloudAction = local && configured ? cloud?.action : null;
          const command = ['reconnect', 'retry_local_uac'].includes(
            cloudAction,
          );
          const busy =
            connecting ||
            !!desktop?.required ||
            !!shellSignOutFence ||
            (command && !shell?.csrf);
          const reconnect = async () => {
            if (busy || inFlight.current || !cloudAction) return;
            if (cloudAction === 'refresh') return reloadShell();
            if (!command) {
              if (
                !openPlatformLogin(
                  cloudAction === 'verify' ? 'platform' : undefined,
                )
              )
                notify({
                  level: 'warning',
                  message: t('loginEntryUnavailable'),
                });
              return;
            }
            inFlight.current = true;
            setConnecting(true);
            const controller = new AbortController();
            const timeout = later(() => controller.abort(), 35000);
            try {
              await postLocal(
                'auriga/shell/command',
                shell.csrf,
                { action: cloudAction },
                controller.signal,
              );
            } catch {
              if (!disposed)
                notify({ level: 'warning', message: t('cloudFailed') });
            } finally {
              clearTimer(timeout);
              if (!disposed) await reloadShell();
              inFlight.current = false;
              if (!disposed) setConnecting(false);
            }
          };
          const cloudActions = () =>
            h(
              'div',
              { className: 'auriga-cloud-foot' },
              cloudAction &&
                cloudAction !== 'configure' &&
                h(
                  Action,
                  { primary: true, disabled: busy, onClick: reconnect },
                  t(
                    connecting
                      ? 'cloudBusy'
                      : cloudAction === 'refresh'
                        ? 'refresh'
                        : cloudAction === 'verify'
                          ? 'cloudVerify'
                          : 'reconnect',
                  ),
                ),
              h(
                Action,
                { primary: !configured, onClick: () => setTab('settings') },
                t('gotoSettings'),
              ),
            );
          const cloudPage = (page) => {
            const team = page === 'team';
            const connected =
              platform.kind === 'managed'
                ? boot?.connection?.connected === true
                : cloud?.label === 'platformConnected';
            const ready = team && connected;
            const hint = !configured
              ? t('cloudConfigure')
              : cloud &&
                  ![
                    'platformConnected',
                    'platformSignedIn',
                    'platformAwaiting',
                    'platformDisconnected',
                  ].includes(cloud.label)
                ? connectionUI.platformConnectionLabel(
                    cloud.label,
                    ctx.locale.getLocale().active,
                  )
                : null;
            return h(
              'div',
              { className: 'auriga-cloud-page' },
              h(
                'div',
                { className: 'auriga-cloud-head' },
                h('strong', null, t('tab_' + page)),
                h(
                  'span',
                  { className: 'auriga-cloud-state', role: 'status' },
                  h(Dot, {
                    tone: connected ? 'done' : connecting ? 'ongoing' : 'idle',
                  }),
                  t(
                    connected
                      ? 'cloudOn'
                      : connecting
                        ? 'cloudBusy'
                        : local &&
                            (!cloud || cloud.label === 'connectionUnknown')
                          ? 'cloudUnknown'
                          : 'cloudOff',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'auriga-cloud-body' },
                h(CloudArt, { page }),
                h(
                  'h2',
                  null,
                  t(
                    team
                      ? 'teamWelcome'
                      : page === 'market'
                        ? 'marketWelcome'
                        : 'mailWelcome',
                  ),
                ),
                h(
                  'p',
                  null,
                  hint ||
                    t(
                      team
                        ? 'teamIntro'
                        : page === 'market'
                          ? 'marketIntro'
                          : 'mailIntro',
                    ),
                ),
                ready
                  ? local &&
                      showInbox &&
                      shell?.platform === 'authenticated' &&
                      shell?.csrf &&
                      catalogGenerationOf(shell.account) &&
                      !desktop?.required &&
                      !shellSignOutFence &&
                      h(
                        'div',
                        { className: 'auriga-cloud-foot' },
                        h(
                          Action,
                          { onClick: () => setTab('inbox') },
                          t('teamMail'),
                        ),
                      )
                  : cloudActions(),
              ),
            );
          };
          const panel = (id, ...children) =>
            h(
              'section',
              {
                role: 'tabpanel',
                id: 'auriga-panel-' + id,
                'aria-labelledby': 'auriga-tab-' + id,
                className: 'auriga-tabpanel',
                hidden: tab !== id,
              },
              ...children,
            );
          const resourceTab = tab === 'market' || tab === 'mine';
          const banners = [
            host.toast &&
              h(
                'div',
                {
                  key: 'host-toast',
                  role: 'status',
                  'data-level': host.toast.level,
                  className: 'auriga-banner',
                },
                host.toast.message,
              ),
          ].filter(Boolean);
          return h(
            AurigaLayout,
            {
              tab,
              onTabChange: setTab,
              expanded: navExpanded,
              onToggleExpanded: toggleNavExpanded,
              badges: { inbox: inboxBadge || undefined },
              showInbox,
              banners,
            },
            panel(
              'overview',
              h(OverviewHome, {
                View,
                loadFailed,
                shell,
                uac: local ? uac : undefined,
                version: desktop?.runningVersion,
                active: tab === 'overview',
              }),
            ),
            panel(tab === 'mine' ? 'market' : 'mine'),
            panel(
              tab === 'mine' ? 'mine' : 'market',
              boot && h(PanelMount, { key: 'resource-mount', mountRef: ref }),
              nativeMine &&
                !desktop?.required &&
                !unifiedMine &&
                h(NativeInventory),
              nativeMine &&
                !desktop?.required &&
                !showMinePanel &&
                phase.status === 'ready' &&
                h(
                  'div',
                  { className: 'auriga-cloud-strip' },
                  h('span', null, t('platformManagementOffline')),
                  cloudActions(),
                ),
              phase.status !== 'ready'
                ? resourceTab &&
                    (!nativeMine || phase.status === 'error') &&
                    notice(phase, retry)
                : !nativeMine &&
                    !resourcesReady &&
                    resourceTab &&
                    cloudPage(tab),
              authRequired &&
                h(
                  'div',
                  { role: 'status', className: 'auriga-banner' },
                  h('span', null, t('authRequired')),
                  h(
                    Action,
                    { onClick: () => setAuthRequired(false) },
                    t('dismiss'),
                  ),
                ),
            ),
            panel('team', cloudPage('team')),
            showInbox &&
              panel(
                'inbox',
                local
                  ? shell?.loggedIn &&
                    shell.csrf &&
                    !shellSignOutFence &&
                    !desktop?.required &&
                    catalogGenerationOf(shell.account)
                    ? h(
                        'div',
                        { className: 'auriga-mail-host' },
                        (shell.statusStale ||
                          shell.recovering ||
                          shell.platform !== 'authenticated') &&
                          cloudPage('inbox'),
                        h(
                          'div',
                          {
                            hidden:
                              !!shell.statusStale ||
                              !!shell.recovering ||
                              shell.platform !== 'authenticated',
                          },
                          h(MailHome, {
                            key: catalogGenerationOf(shell.account),
                            generation: catalogGenerationOf(shell.account),
                            shell,
                            active:
                              tab === 'inbox' &&
                              !shell.statusStale &&
                              !shell.recovering &&
                              shell.platform === 'authenticated',
                            onBadge: setInboxBadge,
                          }),
                        ),
                      )
                    : cloudPage('inbox')
                  : DedicatedInbox
                    ? h(DedicatedInbox)
                    : h(ConsentSection),
              ),
            panel(
              'appearance',
              tab === 'appearance' && h(ThemePage, { renderSlot }),
            ),
            Memory &&
              panel(
                'memwiki',
                tab === 'memwiki' &&
                  h(
                    'div',
                    { className: 'auriga-memory-page' },
                    h(Memory, { title: t('tab_memwiki') }),
                  ),
              ),
            panel(
              'settings',
              tab === 'settings' &&
                h(Settings, {
                  embedded: true,
                  gotoOverview: () => setTab('overview'),
                }),
            ),
          );
        }
        effect(() => {
          try {
            return ctx.slots.inject('auriga.platform-card', () =>
              ctx.slots.register(
                {
                  name: 'auriga.platform-card',
                  locale: NS,
                },
                PlatformCard,
              ),
            );
          } catch {
            /* Hosts without this seat skip the login-card harness registration. */
          }
        }, 'auriga-shell: platform card harness');
        effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  locale: NS,
                  label: () => t('panel'),
                },
                ({ size, active }) =>
                  h(active ? IconUsersOutlineMedium : IconUsersOutlineRegular, {
                    size,
                    'aria-hidden': true,
                  }),
              ),
            ),
          'auriga-shell: sidebar',
        );
        // The native external catalog is per activation. This session-scoped
        // view folds follow-ups by the stable handle, never by target address.
        const remoteStates = new Map([
          ['sending', 'remoteSending'],
          ['waiting', 'remoteWaiting'],
          ['accepted', 'remoteAccepted'],
          ['running', 'remoteRunning'],
          ['stopping', 'remoteStopping'],
          ['cancelled', 'remoteCancelled'],
          ['completed', 'remoteCompleted'],
          ['failed', 'remoteFailed'],
          ['unknown', 'remoteUnknown'],
          ['submitted', 'remoteRecorded'],
          ['request_submitted', 'remoteRecorded'],
          ['error', 'remoteErrorCall'],
        ]);
        const callTitles = new Map([
          ['get', 'remoteGet'],
          ['list', 'remoteList'],
          ['cancel', 'remoteStop'],
          ['steer', 'remoteSteer'],
          ['answer', 'remoteAnswer'],
          ['ask', 'remoteAsk'],
          ['progress', 'remoteProgress'],
          ['attach', 'remoteAttach'],
          ['download', 'remoteDownload'],
        ]);
        const remoteErrors = new Map([
          ['network.contact_denied', 'remoteDenied'],
          ['network.target_unavailable', 'remoteOffline'],
          ['network.contact_pending', 'remoteContactPending'],
          ['network.unauthorized', 'remoteUnauthorized'],
          ['network.quota_exceeded', 'remoteQuota'],
          ['network.local_registration_required', 'remoteRegistration'],
          ['network.protocol_error', 'remoteProtocol'],
          ['network.conflict', 'remoteConflict'],
          ['network.overloaded', 'remoteOverload'],
          ['network.outcome_unknown', 'remoteUnknown'],
          ['submission_failed', 'remoteSubmission'],
          ['workspace_unavailable', 'remoteWorkspace'],
          ['model_unavailable', 'remoteModelOffline'],
          ['model_request_failed', 'remoteModel'],
          ['model_route_not_found', 'remoteModelRoute'],
          ['model_blocked', 'remoteModelBlocked'],
          ['model_limit', 'remoteModelLimit'],
          ['execution_failed', 'remoteFailed'],
          ['mixed_input', 'remoteMixedInput'],
          ['result_too_large', 'remoteOutput'],
          ['empty_result', 'remoteOutput'],
        ]);
        const remoteActive = (row) =>
          [
            'sending',
            'waiting',
            'accepted',
            'running',
            'stopping',
            'unknown',
          ].includes(row.status);
        const hasQuestion = (row) =>
          ['running', 'unknown'].includes(row.status) &&
          typeof row.question === 'string' &&
          !!row.question.trim() &&
          typeof row.questionId === 'string' &&
          !!row.questionId;
        const remoteStatus = (row) =>
          t(
            hasQuestion(row)
              ? 'remoteQuestion'
              : (remoteStates.get(row.status) ?? 'remoteUnknown'),
          );
        const remoteTone = (row) =>
          hasQuestion(row) || row.status === 'unknown'
            ? 'warning'
            : row.status === 'failed'
              ? 'error'
              : row.status === 'completed'
                ? 'done'
                : remoteActive(row)
                  ? 'ongoing'
                  : 'idle';
        const progressOf = (row) =>
          Array.isArray(row.progress)
            ? row.progress.filter(
                (item) => typeof item === 'string' && item.trim(),
              )
            : [];
        const remoteReason = (row) =>
          remoteErrors.has(row.errorCode) &&
          h(
            'div',
            null,
            t('remoteReason'),
            ' · ',
            t(remoteErrors.get(row.errorCode)),
          );
        const remoteResult = (row) =>
          row.side !== 'worker' &&
          ['completed', 'failed'].includes(row.status) &&
          typeof row.text === 'string' &&
          row.text &&
          h(
            'div',
            { className: 'auriga-remote-text', dir: 'auto' },
            h('small', null, t('remoteResult')),
            h('br'),
            row.text,
          );
        const remoteId = (value) =>
          typeof value === 'string' &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
        const remoteAddress = (value) =>
          typeof value === 'string' &&
          /^aur1:(?:[1-9a-f][0-9a-f]{0,15}\.){1,2}(?:0|[1-9a-f][0-9a-f]{0,15})$/.test(
            value,
          );
        function groupRemote(tasks) {
          if (!Array.isArray(tasks)) throw failure();
          const groups = new Map();
          for (const row of tasks) {
            if (
              !remoteId(row?.taskId) ||
              !remoteId(row.roundId) ||
              !remoteAddress(row.target) ||
              (row.side !== undefined &&
                row.side !== 'parent' &&
                row.side !== 'worker') ||
              !remoteStates.has(row.status) ||
              !Number.isFinite(row.created) ||
              !Number.isFinite(row.updated)
            )
              continue;
            const key =
              (row.side === 'worker' ? 'worker' : 'parent') + row.taskId;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
          }
          return [...groups.values()].sort(
            (a, b) => b.at(-1).updated - a.at(-1).updated,
          );
        }
        function remoteTime(row) {
          const seconds = Math.max(
            0,
            Math.floor(
              ((remoteActive(row) && row.status !== 'unknown'
                ? Date.now()
                : row.updated) -
                row.created) /
                1000,
            ),
          );
          return [
            Math.floor(seconds / 60),
            String(seconds % 60).padStart(2, '0'),
          ].join(':');
        }
        const sharedHost = globalThis.__AURIGA_SHARED_BROWSER__;
        function remoteState(owner, generation) {
          const state = statusChannels[shellStatusPath].get().value;
          if (
            shellSignOutFence ||
            !state?.loggedIn ||
            !state.csrf ||
            state.statusStale ||
            state.account?.subject !== owner ||
            catalogGenerationOf(state.account) !== generation
          )
            throw failure();
          return state;
        }
        async function remoteRead(input, signal, owner, generation) {
          if (dedicatedHost || sharedHost) {
            const rpc = dedicatedHost
              ? globalThis.__DSH_TRANSPORT__?.rpc
              : sharedHost.rpc;
            const result = await rpc.call(
              '/api',
              dedicatedHost
                ? 'aurigaDedicated/remoteTasks'
                : 'aurigaShared/remoteTasks',
              { args: dedicatedHost ? input : { request: input } },
              signal,
            );
            if (!result.ok) throw failure();
            return result.value;
          }
          const state = remoteState(owner, generation);
          const response = await fetch(
            localURL('auriga/shell/messaging/remote'),
            {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              redirect: 'error',
              signal,
              headers: {
                'content-type': 'application/json',
                'X-Auriga-CSRF': state.csrf,
              },
              body: JSON.stringify(input),
            },
          );
          if (!response.ok) throw failure();
          return response.json();
        }
        const isFile = (file) =>
          typeof file?.id === 'string' &&
          /^[0-9a-f]{64}$/.test(file.id) &&
          typeof file.sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(file.sha256) &&
          Number.isSafeInteger(file.size) &&
          file.size >= 0 &&
          file.size <= 524288 &&
          typeof file.name === 'string' &&
          file.name.length > 0 &&
          file.name.length <= 120 &&
          file.name === file.name.trim() &&
          !file.name.endsWith('.') &&
          !/[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(file.name) &&
          !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(file.name);
        async function saveFile(file, result, check) {
          if (
            !isFile(file) ||
            result.name !== file.name ||
            typeof result.data !== 'string' ||
            result.data.length !== 4 * Math.ceil(file.size / 3)
          )
            throw failure();
          const raw = window.atob(result.data);
          if (raw.length !== file.size) throw failure();
          const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
          // The host checks integrity before serving any bytes. On secure
          // origins, verify the file also matches the selected listing.
          if (window.crypto?.subtle) {
            const hash = await window.crypto.subtle.digest('SHA-256', bytes);
            const hex = Array.from(new Uint8Array(hash), (b) =>
              b.toString(16).padStart(2, '0'),
            ).join('');
            if (hex !== file.sha256) throw failure();
          }
          check();
          const url = URL.createObjectURL(
            new window.Blob([bytes], { type: 'application/octet-stream' }),
          );
          const link = document.createElement('a');
          try {
            link.download = file.name;
            link.href = url;
            document.body.append(link);
            link.click();
          } finally {
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }
        function localList(rows) {
          if (!Array.isArray(rows)) return [];
          return rows.filter(
            (row) =>
              typeof row?.id === 'string' &&
              row.id &&
              typeof row.name === 'string' &&
              row.name &&
              [
                'running',
                'inactive',
                'unavailable',
                'unsupported',
                'corrupt',
              ].includes(row.status),
          );
        }
        const remoteTarget = (row) => ({
          taskId: row.taskId,
          roundId: row.roundId,
        });
        function messageTarget(row) {
          if (row.side === 'worker') return;
          if (hasQuestion(row))
            return {
              action: 'answer',
              ...remoteTarget(row),
              questionId: row.questionId,
            };
          if (row.status === 'running' && !row.question)
            return { action: 'steer', ...remoteTarget(row) };
        }
        const localTarget = (row) =>
          row.canSteer === true
            ? { action: 'localSteer', agentId: row.id }
            : undefined;
        function RemoteList({
          sessionId,
          owner,
          generation,
          revision,
          running,
        }) {
          const [groups, setGroups] = React.useState([]);
          const [locals, setLocals] = React.useState([]);
          const [open, setOpen] = React.useState(false);
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState('');
          const [notice, setNotice] = React.useState('');
          const [drafts, setDrafts] = React.useState(new Map());
          const [refresh, bump] = React.useReducer((n) => n + 1, 0);
          const pending = React.useRef();
          const list = async (input = { action: 'list' }, file) => {
            if (pending.current?.write || disposed) return;
            pending.current?.abort();
            const request = new AbortController();
            request.write = input.action !== 'list';
            pending.current = request;
            controllers.add(request);
            const timer = later(() => request.abort(), 6000);
            if (request.write) {
              setBusy(true);
              setNotice('');
            }
            const check = () => {
              if (
                disposed ||
                request.signal.aborted ||
                pending.current !== request
              )
                throw failure();
              if (!sharedHost && !dedicatedHost) remoteState(owner, generation);
            };
            try {
              const result = await remoteRead(
                { sessionId, ...input },
                request.signal,
                owner,
                generation,
              );
              check();
              if (file) {
                await saveFile(file, result, check);
              } else {
                const remote = groupRemote(result.tasks);
                const local = localList(result.localAgents);
                setGroups(remote);
                setLocals(local);
                // Keep drafts only while that exact agent, round and
                // question are still addressable in the fresh snapshot.
                setDrafts((previous) => {
                  if (!previous.size) return previous;
                  const keys = new Set(
                    [
                      ...remote.flat().map(messageTarget),
                      ...local.map(localTarget),
                    ]
                      .filter(Boolean)
                      .map((value) => JSON.stringify(value)),
                  );
                  if (input.text) {
                    const { text: _text, ...target } = input;
                    keys.delete(JSON.stringify(target));
                  }
                  return new Map(
                    [...previous].filter(([key]) => keys.has(key)),
                  );
                });
                if (input.text)
                  setNotice(
                    input.action === 'answer'
                      ? 'remoteAnswered'
                      : 'remoteSteered',
                  );
              }
              setError('');
            } catch {
              if (!disposed && pending.current === request) {
                setGroups([]);
                setLocals([]);
                setDrafts(new Map());
                setNotice('');
                setError(
                  file
                    ? 'remoteDownloadError'
                    : input.text
                      ? 'remoteSendError'
                      : request.write
                        ? 'remoteStopError'
                        : 'remoteError',
                );
              }
            } finally {
              clearTimer(timer);
              controllers.delete(request);
              if (pending.current === request) {
                pending.current = undefined;
                if (!disposed) setBusy(false);
              }
            }
          };
          React.useEffect(
            () => () => {
              const request = pending.current;
              pending.current = undefined;
              request?.abort();
            },
            [],
          );
          React.useEffect(() => {
            void list();
          }, [revision, running, open, refresh]);
          const active =
            groups.some((rounds) => rounds.some(remoteActive)) ||
            locals.some((row) => row.status === 'running');
          const attention = groups.some((rounds) => rounds.some(hasQuestion));
          React.useEffect(() => {
            if (busy || (!active && !open)) return;
            const wake = () => {
              if (!document.hidden && !pending.current) bump();
            };
            const timer = later(wake, open ? (active ? 2000 : 5000) : 15000);
            document.addEventListener('visibilitychange', wake);
            return () => {
              clearTimer(timer);
              document.removeEventListener('visibilitychange', wake);
            };
          }, [open, busy, groups, active]);
          const total = groups.length + locals.length;
          if (!open && !total && !revision) return null;
          const close = () => {
            setOpen(false);
            setNotice('');
          };
          const compose = (target) => {
            if (!target) return null;
            const answer = target.action === 'answer';
            const key = JSON.stringify(target);
            const value = drafts.get(key) ?? '';
            const text = value.trim();
            const tooLong =
              text.length > 1000 ||
              new TextEncoder().encode(text).length > 2048;
            const hint = t(
              answer
                ? 'remoteReplyHint'
                : target.action === 'localSteer'
                  ? 'agentLocalHint'
                  : 'remoteSteerHint',
            );
            return h(
              'div',
              { className: 'auriga-remote-compose', key },
              h('textarea', {
                rows: 2,
                dir: 'auto',
                value,
                placeholder: hint,
                'aria-label': hint,
                'aria-invalid': tooLong,
                disabled: busy,
                onChange: (event) => {
                  const next = event.target.value;
                  setNotice('');
                  setDrafts((previous) => new Map(previous).set(key, next));
                },
              }),
              h(
                'div',
                { className: 'auriga-remote-line' },
                tooLong && h('small', { role: 'alert' }, t('remoteTextLimit')),
                h(
                  Action,
                  {
                    disabled: busy || !text || tooLong,
                    primary: true,
                    onClick: () => list({ ...target, text }),
                  },
                  t(answer ? 'remoteAnswer' : 'remoteSteer'),
                ),
              ),
            );
          };
          const stop = (target) =>
            h(
              Action,
              { disabled: busy, onClick: () => list(target) },
              t('remoteStop'),
            );
          const files = (row) =>
            row.side !== 'worker' &&
            Array.isArray(row.artifacts) &&
            row.artifacts.filter(isFile).map((file) =>
              h(
                'div',
                {
                  key: file.id,
                  className: 'auriga-remote-line auriga-remote-file',
                },
                h('strong', { dir: 'auto' }, file.name),
                h(
                  'small',
                  null,
                  file.size < 1024
                    ? file.size + ' B'
                    : (file.size / 1024).toFixed(1) + ' KiB',
                ),
                h(
                  Action,
                  {
                    disabled: busy,
                    'aria-label': t('remoteDownload') + ' ' + file.name,
                    onClick: () =>
                      list(
                        {
                          action: 'download',
                          ...remoteTarget(row),
                          artifactId: file.id,
                        },
                        file,
                      ),
                  },
                  IconDownloadOutlineMedium &&
                    h(IconDownloadOutlineMedium, {
                      size: 14,
                      'aria-hidden': true,
                    }),
                  t('remoteDownload'),
                ),
              ),
            );
          const localRow = (row) => {
            const live = row.status === 'running';
            return h(
              'details',
              { key: row.id },
              h(
                'summary',
                null,
                h(
                  'span',
                  { className: 'auriga-remote-line' },
                  h(Dot, {
                    tone: live
                      ? 'ongoing'
                      : row.status === 'inactive'
                        ? 'idle'
                        : 'warning',
                  }),
                  h('strong', { dir: 'auto' }, row.name),
                  t(
                    live
                      ? 'remoteRunning'
                      : row.status === 'inactive'
                        ? 'agentIdle'
                        : 'agentUnavailable',
                  ),
                ),
              ),
              h(
                'section',
                null,
                typeof row.description === 'string' &&
                  row.description &&
                  h(
                    'div',
                    { className: 'auriga-remote-text', dir: 'auto' },
                    row.description,
                  ),
                h(
                  'div',
                  { className: 'auriga-remote-line' },
                  h('strong', null, h('small', null, row.id)),
                  row.canCancel === true &&
                    stop({ action: 'localCancel', agentId: row.id }),
                ),
                compose(localTarget(row)),
              ),
            );
          };
          const round = (row, index) => {
            const progress = progressOf(row);
            return h(
              'section',
              { key: row.roundId },
              h(
                'div',
                { className: 'auriga-remote-line' },
                h(
                  'strong',
                  null,
                  t('remoteRound'),
                  ' ',
                  String(index + 1),
                  ' · ',
                  remoteStatus(row),
                ),
                h('small', null, t('remoteElapsed'), ' ', remoteTime(row)),
                remoteActive(row) &&
                  row.status !== 'stopping' &&
                  stop({ action: 'cancel', ...remoteTarget(row) }),
              ),
              typeof row.title === 'string' &&
                row.title &&
                h(
                  'div',
                  { dir: 'auto', className: 'auriga-remote-text' },
                  row.title,
                ),
              row.status === 'unknown' &&
                h('small', null, t('remoteUnknownHint')),
              remoteReason(row),
              progress.length > 0 &&
                h(
                  'div',
                  null,
                  h('small', null, t('remoteProgress')),
                  h(
                    'ol',
                    { className: 'auriga-remote-progress' },
                    progress.map((line, i) =>
                      h('li', { key: i, dir: 'auto' }, line),
                    ),
                  ),
                ),
              hasQuestion(row) &&
                h(
                  'div',
                  { className: 'auriga-remote-question' },
                  h('small', null, t('remoteQuestion')),
                  h(
                    'div',
                    { dir: 'auto', className: 'auriga-remote-text' },
                    row.question,
                  ),
                ),
              compose(messageTarget(row)),
              remoteResult(row),
              files(row),
            );
          };
          const remoteRow = (rounds) => {
            const latest = rounds.at(-1);
            const current =
              rounds.find(hasQuestion) ?? rounds.find(remoteActive) ?? latest;
            const title =
              typeof current.title === 'string' && current.title.trim();
            const preview = hasQuestion(current)
              ? current.question
              : current.status === 'running' && progressOf(current).at(-1);
            return h(
              'details',
              { key: latest.taskId + latest.side },
              h(
                'summary',
                null,
                h(
                  'span',
                  { className: 'auriga-remote-line' },
                  h(Dot, { tone: remoteTone(current) }),
                  h(
                    'strong',
                    { dir: 'auto' },
                    title
                      ? title.slice(0, 72) + (title.length > 72 ? '…' : '')
                      : latest.target,
                  ),
                  h(
                    'span',
                    { 'data-attention': hasQuestion(current) },
                    remoteStatus(current),
                  ),
                ),
                h(
                  'small',
                  null,
                  current.side === 'worker' && t('remoteIncoming') + ' · ',
                  title && latest.target + ' · ',
                  '#' + latest.taskId.slice(0, 8),
                  ' · ',
                  t('remoteRound'),
                  ' ',
                  String(rounds.length),
                ),
                preview &&
                  h(
                    'span',
                    { className: 'auriga-remote-preview', dir: 'auto' },
                    preview,
                  ),
              ),
              rounds.map(round),
            );
          };
          return h(
            React.Fragment,
            null,
            h(
              'button',
              {
                type: 'button',
                className: 'auriga-remote-trigger',
                'aria-haspopup': 'dialog',
                'aria-expanded': open,
                onClick: () => setOpen(true),
              },
              active && h(Dot, { tone: attention ? 'warning' : 'ongoing' }),
              t(locals.length ? 'agentsTitle' : 'remoteAgents') +
                (total ? ' ' + total : '') +
                (attention ? ' · ' + t('remoteQuestion') : ''),
            ),
            open &&
              h(
                HostModal,
                {
                  open: true,
                  onClose: close,
                  title: t('agentsTitle'),
                  closeLabel: t('dismiss'),
                },
                h(
                  'div',
                  { className: 'auriga-remote-list' },
                  h(
                    'div',
                    { className: 'auriga-remote-line' },
                    h('strong', null, t('remoteTotal'), ' ', String(total)),
                    h(
                      Action,
                      {
                        disabled: busy,
                        onClick: () => {
                          setNotice('');
                          bump();
                        },
                      },
                      t('refresh'),
                    ),
                  ),
                  error && h('p', { role: 'alert' }, t(error)),
                  notice && h('p', { role: 'status' }, t(notice)),
                  !error && !total && h('p', null, t('remoteEmpty')),
                  locals.length > 0 && h('h4', null, t('localAgents')),
                  locals.map(localRow),
                  groups.length > 0 && h('h4', null, t('remoteAgents')),
                  groups.map(remoteRow),
                ),
              ),
          );
        }
        function RemoteHeader({ sessionId, useSessions, useSessionStatus }) {
          const [shell] = useLocalStatus(
            shellStatusPath,
            15000,
            !sharedHost && !dedicatedHost,
          );
          const revision = useSessions(
            (state) =>
              state.projectionsBySession[sessionId]?.values?.subagentCatalog
                ?.length ?? 0,
          );
          const running = useSessionStatus(
            (status) => !!status.get(sessionId)?.running,
          );
          if (
            !sessionId ||
            (!sharedHost &&
              !dedicatedHost &&
              (!shell?.loggedIn || !shell.csrf || shell.statusStale))
          )
            return null;
          const owner = shell?.account?.subject;
          return h(RemoteList, {
            key: JSON.stringify([
              owner,
              catalogGenerationOf(shell?.account),
              sessionId,
            ]),
            sessionId,
            owner,
            generation: catalogGenerationOf(shell?.account),
            revision,
            running,
          });
        }
        // Tool history is a snapshot only. Stopping a task always uses the
        // authenticated live session view, never IDs from model output.
        function remoteCallStatus(action, data) {
          if (action === 'ask') {
            if (data?.status === 'answered') return t('remoteAskAnswered');
            if (data?.status === 'unanswered') return t('remoteAskUnanswered');
          }
          if (data && !Object.hasOwn(data, 'status')) {
            if (action === 'attach' && isFile(data)) return t('remoteRecorded');
            if (
              action === 'download' &&
              typeof data.name === 'string' &&
              data.name &&
              typeof data.data === 'string' &&
              data.data.length > 0 &&
              data.data.length % 4 === 0 &&
              /^[A-Za-z0-9+/]+={0,2}$/.test(data.data)
            )
              return t('remoteDownloaded');
          }
          return remoteStatus(data ?? {});
        }
        function RemoteCall({ phase, block, inspect }) {
          const action = block.args?.action;
          const title = t(callTitles.get(action) ?? 'remoteRequest');
          let data;
          if (phase === 'result' && !block.isError) {
            try {
              data = JSON.parse(
                block.content.find((b) => b.type === 'text')?.text,
              );
            } catch {
              /* keep the native inspector */
            }
          }
          const rows = (
            Array.isArray(data?.tasks) ? data.tasks : [data]
          ).filter(
            (row) => row && remoteId(row.taskId) && remoteAddress(row.target),
          );
          const label =
            phase !== 'result'
              ? t('remoteRunning')
              : rows.length === 1
                ? remoteStatus(rows[0])
                : rows.length || data?.status === 'ok'
                  ? t('remoteTotal') + ' ' + rows.length
                  : block.isError
                    ? t('remoteErrorCall')
                    : remoteCallStatus(action, data);
          return h(
            'details',
            { className: 'auriga-remote-call' },
            h(
              'summary',
              null,
              title,
              ' · ',
              label,
              rows.length === 1 ? ' · ' + rows[0].target : null,
            ),
            h(
              'div',
              null,
              h('small', null, t('remoteAtCall')),
              rows.map((row) =>
                h(
                  'div',
                  { key: row.taskId + row.roundId },
                  row.target,
                  ' · ',
                  remoteStatus(row),
                  ' · #',
                  row.taskId.slice(0, 8),
                  remoteReason(row),
                  remoteResult(row),
                ),
              ),
              inspect &&
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'auriga-remote-summary',
                    onClick: inspect,
                  },
                  t('remoteInspect'),
                ),
            ),
          );
        }
        function registerRemote(options, component) {
          effect(() => {
            try {
              return ctx.slots.inject(options.name, () =>
                ctx.slots.register({ ...options, locale: NS }, component),
              );
            } catch {
              /* Hosts without this optional seat keep native rendering. */
            }
          }, 'auriga-shell: ' + options.name);
        }
        if (HostModal)
          registerRemote(
            {
              name: 'conversation.session.header.actions',
              id: 'auriga-remote-agents',
              order: 11,
            },
            RemoteHeader,
          );
        registerRemote(
          { name: 'tool.call.toolview', key: 'auriga_send_message' },
          RemoteCall,
        );
        // Public sidebar brand slots (single, root scope). A dynamically
        // registered occupant shadows the shipped brand; disposal restores it.
        const brandShapes = [
          ['rect', { width: 64, height: 64, rx: 16, fill: '#10283b' }],
          [
            'path',
            {
              d: 'M32 12 51.97 26.51 44.34 49.99H19.66L12.03 26.51Z',
              stroke: '#8fb9d6',
              strokeWidth: 3,
              strokeLinejoin: 'round',
            },
          ],
          [
            'path',
            {
              d: 'M23.5 44 32 23l8.5 21M26.5 37h11',
              stroke: '#e8f0f7',
              strokeWidth: 3,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            },
          ],
          ...[
            [32, 12],
            [51.97, 26.51],
            [44.34, 49.99],
            [19.66, 49.99],
            [12.03, 26.51],
          ].map(([cx, cy]) => ['circle', { cx, cy, r: 3, fill: '#8fb9d6' }]),
        ];
        const brandViewBox = '0 0 64 64';
        const BrandMark = ({ size = 24, className } = {}) =>
          h(
            'svg',
            {
              width: size,
              height: size,
              viewBox: brandViewBox,
              fill: 'none',
              'aria-hidden': true,
              className: ['auriga-brand-mark', className]
                .filter(Boolean)
                .join(' '),
            },
            ...brandShapes.map(([tag, props], key) =>
              h(tag, { ...props, key }),
            ),
          );
        const BrandName = () =>
          h('span', { className: 'auriga-brand-name' }, BRAND_NAME);
        effect(() => {
          const title = document.head.querySelector?.('title');
          if (!title || typeof window.MutationObserver !== 'function') return;
          const stockBrand = /(^| — )(?:DeepSeek Harness|DSH Local Build|DSH)$/;
          const icon = document.createElement('link');
          icon.rel = 'icon';
          icon.type = 'image/svg+xml';
          icon.setAttribute('sizes', 'any');
          const namespace = 'http://www.w3.org/2000/svg';
          const svg = document.createElementNS(namespace, 'svg');
          svg.setAttribute('xmlns', namespace);
          svg.setAttribute('viewBox', brandViewBox);
          svg.setAttribute('fill', 'none');
          for (const [tag, props] of brandShapes) {
            const shape = document.createElementNS(namespace, tag);
            for (const [name, value] of Object.entries(props)) {
              const attribute = name.replace(
                /[A-Z]/g,
                (letter) => '-' + letter.toLowerCase(),
              );
              shape.setAttribute(attribute, value);
            }
            svg.append(shape);
          }
          icon.href = 'data:image/svg+xml,' + encodeURIComponent(svg.outerHTML);
          let originalTitle;
          let brandedTitle;
          const update = () => {
            const current = document.title;
            if (!stockBrand.test(current)) {
              if (current !== brandedTitle) icon.remove();
              return;
            }
            originalTitle = current;
            brandedTitle = current.replace(stockBrand, '$1' + BRAND_NAME);
            document.title = brandedTitle;
            if (!icon.isConnected) document.head.append(icon);
          };
          // The host keeps ownership of the selected session's title.
          const observer = new window.MutationObserver(update);
          observer.observe(title, {
            childList: true,
            characterData: true,
            subtree: true,
          });
          update();
          return () => {
            observer.disconnect();
            icon.remove();
            if (originalTitle !== undefined && document.title === brandedTitle)
              document.title = originalTitle;
          };
        }, 'auriga-shell: browser tab brand');
        effect(
          () =>
            ctx.slots.inject('sidebar.brand.mark', () =>
              ctx.slots.register(
                { name: 'sidebar.brand.mark', priority: -1 },
                BrandMark,
              ),
            ),
          'auriga-shell: brand mark',
        );
        effect(() => {
          try {
            return ctx.slots.inject('conversation.hero.brand.mark', () =>
              ctx.slots.register(
                { name: 'conversation.hero.brand.mark', priority: -1 },
                BrandMark,
              ),
            );
          } catch {
            /* Older hosts without the hero brand seat keep the shipped mark. */
          }
        }, 'auriga-shell: hero brand mark');
        effect(
          () =>
            ctx.slots.inject('sidebar.brand.name', () =>
              ctx.slots.register(
                { name: 'sidebar.brand.name', priority: -1 },
                BrandName,
              ),
            ),
          'auriga-shell: brand name',
        );
        function AurigaAccountLauncher({
          wide = true,
          settingsShortcut,
          openSettings,
        } = {}) {
          const local = ['127.0.0.1', '[::1]', 'localhost'].includes(
            window.location.hostname,
          );
          const desktop = useDesktopUpdate();
          const footer = (account) =>
            h(
              'div',
              {
                className: 'auriga-sidebar-footer',
                'data-collapsed': !wide || undefined,
              },
              account,
              desktopUpdateControl(desktop, wide),
            );
          const [open, setOpen] = React.useState(false);
          const [busy, setBusy] = React.useState(false);
          const trigger = React.useRef(null);
          const [shell, reloadShell] = useLocalStatus(
            'auriga/shell/status',
            15000,
            local,
          );
          const [uac, reloadUac] = useLocalStatus(
            'auriga/uac/status',
            15000,
            local,
          );
          const hasLocalUac = !!uac?.available;
          const uacSignedIn =
            hasLocalUac && !uac.reason && uac.state === 'authenticated';
          const platformSignedIn = !!shell?.loggedIn;
          // Local identity owns the account presentation whenever configured.
          // Platform authentication remains an independent second layer.
          const signedIn = hasLocalUac
            ? uacSignedIn
            : uac?.available === false && platformSignedIn;
          const unknown = hasLocalUac
            ? !!uac.reason || !uac.state
            : !uac || !shell;
          const localAccount = localProfile(uac, shell);
          const account = platformSignedIn ? shell.account : undefined;
          const selectedProfile =
            localAccount ?? (signedIn ? account : undefined);
          const displayName =
            typeof selectedProfile?.displayName === 'string'
              ? selectedProfile.displayName.trim()
              : '';
          const empNo =
            signedIn && typeof selectedProfile?.empNo === 'string'
              ? selectedProfile.empNo.trim()
              : '';
          const primaryLabel = signedIn
            ? displayName || empNo || t('launcherSignedIn')
            : t(unknown ? 'launcherUnknown' : 'launcherSignIn');
          const secondaryLabel =
            signedIn && displayName && empNo && !displayName.includes(empNo)
              ? empNo
              : '';
          const avatarGlyph = signedIn
            ? displayName
              ? Array.from(displayName)[0].toUpperCase()
              : empNo
                ? empNo.slice(-2)
                : 'A'
            : null;
          const beginSignIn = () => {
            setOpen(false);
            if (!openPlatformLogin()) {
              notify({ level: 'warning', message: t('loginEntryUnavailable') });
              ctx.get?.('layout')?.selectPanel?.(PANEL_ID);
            }
          };
          const signOut = async () => {
            if (busy) return;
            setBusy(true);
            setOpen(false);
            try {
              if (uacSignedIn)
                await postLocal('auriga/uac/logout', uac.csrf, {});
              if (platformSignedIn)
                await postLocal('auriga/shell/command', shell.csrf, {
                  action: 'logout',
                });
            } catch {
              if (!disposed)
                notify({
                  level: 'warning',
                  message: t('launcherSignOutFailed'),
                });
            } finally {
              if (!disposed) {
                setBusy(false);
                reloadUac();
                reloadShell();
              }
            }
          };
          const signedOut =
            !signedIn &&
            (hasLocalUac
              ? !uac.reason && uac.state === 'signed_out'
              : uac?.available === false && shell?.loggedIn === false);
          const avatar = useAvatar(
            selectedProfile?.avatarUrl,
            signedIn ? avatarScope(localAccount, account) : undefined,
            24,
            avatarGlyph,
            signedOut,
          );
          const avatarNode = h(
            'span',
            {
              className: 'auriga-launcher-avatar',
              'data-signed-out': !signedIn && !unknown ? 'true' : undefined,
              'aria-hidden': true,
            },
            signedIn
              ? avatar
              : IconUserOutlineMedium
                ? h(IconUserOutlineMedium, { size: 14 })
                : IconEllipsisOutlineMedium
                  ? h(IconEllipsisOutlineMedium, { size: 14 })
                  : '?',
          );
          const signedOutClick = !signedIn;
          const triggerButton = h(
            'button',
            {
              ref: trigger,
              type: 'button',
              className: 'auriga-launcher-trigger',
              'data-collapsed': !wide ? 'true' : undefined,
              'data-signed-out': !signedIn && !unknown ? 'true' : undefined,
              'aria-label': signedOutClick ? primaryLabel : t('launcherMenu'),
              ...(signedOutClick
                ? {}
                : {
                    'aria-haspopup': 'menu',
                    'aria-expanded': open,
                  }),
              title: secondaryLabel
                ? primaryLabel + ' (' + secondaryLabel + ')'
                : primaryLabel,
              onClick: signedOutClick
                ? beginSignIn
                : () => setOpen((value) => !value),
            },
            avatarNode,
            wide &&
              h(
                'span',
                { className: 'auriga-launcher-text' },
                h('span', { className: 'auriga-launcher-name' }, primaryLabel),
                secondaryLabel &&
                  h(
                    'span',
                    { className: 'auriga-launcher-sub' },
                    secondaryLabel,
                  ),
              ),
          );
          if (signedOutClick)
            return footer(
              h(
                'div',
                {
                  className: 'auriga-launcher-root',
                  style: {
                    display: 'flex',
                    flexDirection: wide ? 'row' : 'column',
                    alignItems: 'center',
                  },
                },
                triggerButton,
                openSettings &&
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'auriga-launcher-trigger',
                      'data-collapsed': 'true',
                      'aria-label': t('launcherSettings'),
                      title: t('launcherSettings'),
                      style: { flexShrink: 0 },
                      onClick: openSettings,
                    },
                    IconSettingsOutlineMedium
                      ? h(IconSettingsOutlineMedium, { size: 16 })
                      : '⚙',
                  ),
              ),
            );
          const items = [
            {
              id: 'settings',
              label: t('launcherSettings'),
              ...(IconSettingsOutlineMedium
                ? { icon: h(IconSettingsOutlineMedium, { size: 16 }) }
                : {}),
              ...(settingsShortcut !== undefined
                ? { shortcut: settingsShortcut }
                : {}),
            },
            ...(uacSignedIn || platformSignedIn
              ? [
                  {
                    id: 'signout',
                    label: t('launcherSignOut'),
                    disabled: busy,
                  },
                ]
              : []),
          ];
          const onSelect = (id) => {
            if (id === 'settings') {
              setOpen(false);
              trigger.current?.focus();
              openSettings?.();
            } else if (id === 'signout') {
              signOut();
            }
          };
          if (HostMenu)
            return footer(
              h(
                'div',
                { className: 'auriga-launcher-root' },
                h(HostMenu, {
                  open,
                  side: 'top',
                  portal: true,
                  autoFocus: true,
                  className: 'auriga-launcher-anchor',
                  anchor: triggerButton,
                  items,
                  onClose: () => setOpen(false),
                  onSelect,
                }),
              ),
            );
          return footer(
            h(
              'div',
              { className: 'auriga-launcher-root' },
              triggerButton,
              open &&
                h(
                  'div',
                  {
                    className: 'auriga-launcher-fallback-menu',
                    role: 'menu',
                    'aria-label': t('launcherMenu'),
                  },
                  ...items.map((item) =>
                    h(
                      'button',
                      {
                        key: item.id,
                        type: 'button',
                        role: 'menuitem',
                        className: 'auriga-launcher-fallback-item',
                        disabled: !!item.disabled,
                        onClick: () => onSelect(item.id),
                      },
                      item.label,
                    ),
                  ),
                ),
            ),
          );
        }
        function desktopUpdateControl(desktop, wide) {
          if (desktop && !desktop.confirmationRequired) {
            const downloading =
              desktop.downloading ||
              (desktop.transferActive && desktop.phase === 'downloading');
            const working =
              downloading ||
              desktop.transferActive ||
              desktop.action ||
              (desktop.busy && (desktop.available || desktop.required));
            const ready = desktop.restartRequired;
            const failed = !!desktop.error;
            const label = t(
              downloading
                ? 'updateDownloading'
                : working
                  ? 'updatePreparing'
                  : failed && (!ready || desktop.canRestart)
                    ? 'updateRetry'
                    : ready
                      ? desktop.canRestart
                        ? 'updateRestart'
                        : 'updateReady'
                      : desktop.required
                        ? 'updateRequired'
                        : 'updateAvailable',
            );
            if (
              working ||
              ready ||
              failed ||
              desktop.available ||
              desktop.required
            ) {
              const percentage =
                downloading &&
                Number.isFinite(desktop.downloadedBytes) &&
                desktop.totalBytes > 0
                  ? Math.min(
                      100,
                      Math.max(
                        0,
                        Math.floor(
                          (100 * desktop.downloadedBytes) / desktop.totalBytes,
                        ),
                      ),
                    )
                  : undefined;
              const action = working
                ? undefined
                : ready
                  ? desktop.canRestart && 'restart'
                  : desktop.available
                    ? 'update'
                    : 'check';
              const targetVer =
                (ready && desktop.pendingVersion) ||
                (typeof desktop.available?.version === 'string'
                  ? desktop.available.version
                  : typeof desktop.available === 'string'
                    ? desktop.available
                    : '');
              const title = working
                ? percentage !== undefined
                  ? `${label} ${percentage}%`
                  : label
                : ready && !desktop.canRestart
                  ? t('updateReopen')
                  : failed
                    ? t('updateFailed')
                    : targetVer
                      ? `v${targetVer} · ${label}`
                      : label;
              return h(
                action ? 'button' : 'span',
                {
                  className: 'auriga-sidebar-update',
                  'data-collapsed': !wide || undefined,
                  'data-ready':
                    !working && ready && desktop.canRestart ? true : undefined,
                  'data-error': !working && failed ? true : undefined,
                  title,
                  'aria-label': label,
                  ...(action
                    ? { type: 'button', onClick: () => desktopAction(action) }
                    : working
                      ? { role: 'progressbar', 'aria-valuenow': percentage }
                      : { role: 'status' }),
                },
                working
                  ? (wide || percentage === undefined) &&
                      h('span', {
                        className: 'auriga-sidebar-update-spinner',
                        'aria-hidden': true,
                      })
                  : IconDownloadOutlineMedium
                    ? h(IconDownloadOutlineMedium, {
                        size: 14,
                        'aria-hidden': true,
                      })
                    : h('span', { 'aria-hidden': true }, '↓'),
                (percentage !== undefined || wide) &&
                  h(
                    'span',
                    { className: 'auriga-sidebar-update-label' },
                    percentage === undefined ? label : percentage + '%',
                  ),
              );
            }
          }
          return null;
        }
        effect(() => {
          try {
            return ctx.slots.inject('settings.launcher', () =>
              ctx.slots.register(
                {
                  name: 'settings.launcher',
                  priority: -1,
                  locale: NS,
                },
                AurigaAccountLauncher,
              ),
            );
          } catch {
            /* Older hosts without settings.launcher keep their default footer. */
          }
        }, 'auriga-shell: account launcher');
        effect(() => {
          try {
            return ctx.slots.inject('shell.overlay', () => {
              loginOverlayAvailable = true;
              const remove = ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'auriga-platform-login',
                  locale: NS,
                },
                PlatformLogin,
              );
              return () => {
                loginOverlayAvailable = false;
                remove?.();
              };
            });
          } catch {
            // Older hosts may lack the public overlay seat.
            loginOverlayAvailable = false;
          }
        }, 'auriga-shell: platform login');
        let launchSelected = false;
        effect(
          () =>
            ctx.slots.inject('main', () => {
              const unregister = ctx.slots.register(
                {
                  name: 'main',
                  key: PANEL_ID,
                  locale: NS,
                  children: {
                    'auriga.appearance.body': {
                      kind: 'single',
                      scope: 'root',
                    },
                  },
                },
                Main,
              );
              // The browser retains this fragment through native admission.
              // It only selects an existing panel after the host loads it.
              const navigate =
                launchLoginFragment ||
                ['#auriga=login', '#auriga=platform-login'].includes(
                  window.location.hash,
                )
                  ? ctx.inject?.(['layout'], (scope) => {
                      if (!launchSelected && !disposed) {
                        scope.layout.selectPanel(PANEL_ID);
                        launchSelected = true;
                        window.history.replaceState(
                          null,
                          '',
                          window.location.pathname + window.location.search,
                        );
                      }
                    })
                  : undefined;
              return () => {
                if (typeof navigate === 'function') navigate();
                if (typeof unregister === 'function') unregister();
              };
            }),
          'auriga-shell: main',
        );
        if (appearance && themeState.enabled) {
          void Promise.resolve()
            .then(startAppearance)
            .catch(() => {
              themeState.failed = true;
              emit();
            });
        }
        // Model providers, discovery, editing and streams belong to DSH's
        // native Models settings and llm-pi-ai; no Auriga model UI is mounted.
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          destroyPanelState();
          panelElement?.remove();
          panelElement = readyBoot = undefined;
          selectedTab = 'overview';
          controllers.forEach((controller) => controller.abort());
          controllers.clear();
          scripts.forEach((el) => el.cancel());
          scripts.clear();
          timers.forEach(clearTimeout);
          timers.clear();
          for (const cleanup of cleanups.slice().reverse()) cleanup();
          cleanups.length = 0;
          void stopAppearance().catch(() => {});
          listeners.clear();
          state.toast = undefined;
        };
        ctx.effect?.(() => dispose, 'auriga-shell: lifecycle');
        return dispose;
      },
    };
  },
});

