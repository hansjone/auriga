import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { refuse } from './trust.js';
import { createHash } from 'node:crypto';

function resolveScopeModule() {
  // Keep the running CLI's scope instance for separately installed plugins.
  // Desktop's launcher is outside upstream/app, but its bundled plugin is not.
  const entry = process.argv[1];
  if (entry) {
    try {
      return createRequire(resolve(entry)).resolve('@deepseek-ai/dsh-scope');
    } catch (error) {
      if (
        /** @type {NodeJS.ErrnoException} */ (error).code !== 'MODULE_NOT_FOUND'
      )
        throw error;
    }
  }
  return createRequire(import.meta.url).resolve('@deepseek-ai/dsh-scope');
}

// A directory rename can leave a filesystem watcher watching the retired
// directory. Use the public provider lifecycle to invalidate the host views.
// Only the existing filesystem provider can supply the selected skill.
function directorySignal(/** @type {any} */ skills) {
  if (typeof skills?.registerProvider !== 'function') return;
  /** @type {(() => void) | undefined} */
  let invalidate;
  try {
    skills.registerProvider((/** @type {any} */ control) => {
      invalidate = () => control.invalidate();
      return {
        name: 'auriga-catalog-changes',
        async list() {
          return [];
        },
        async get() {
          return undefined;
        },
      };
    });
    return invalidate;
  } catch {
    // Discovery is still available on older hosts or if the name is taken.
    return undefined;
  }
}

/** Explicit new-session observation uses public DSH services and scopeOf export.
 * A missing capability cannot be turned into a successful installation report.
 * @param {any} ctx
 * @param {boolean} [portal] */
export function catalogHost(ctx, portal = false) {
  /** @type {any} */
  let skillsCtx = null;
  /** @type {(() => void) | undefined} */
  let invalidate;
  /** @type {any} */
  let sessionCtx = null;
  const usesCordisInject = typeof ctx?.inject === 'function';
  if (usesCordisInject) {
    ctx.inject(['skills'], (/** @type {any} */ scoped) => {
      skillsCtx = scoped;
      if (portal) invalidate = directorySignal(scoped.skills);
      scoped.effect?.(() => () => {
        if (skillsCtx !== scoped) return;
        skillsCtx = null;
        invalidate = undefined;
      });
    });
    ctx.inject(['sessionController'], (/** @type {any} */ scoped) => {
      sessionCtx = scoped;
      scoped.effect?.(() => () => {
        if (sessionCtx === scoped) sessionCtx = null;
      });
    });
  }
  const getSkills = () => (usesCordisInject ? skillsCtx?.skills : ctx?.skills);
  const getSessionController = () =>
    usesCordisInject ? sessionCtx?.sessionController : ctx?.sessionController;
  return {
    directoryChanged() {
      if (!invalidate) return false;
      try {
        invalidate();
        return true;
      } catch {
        // A failed notification must not turn a committed install into a failed write.
        return false;
      }
    },
    /** Read all globally visible native skills without loading content or creating sessions. */
    async list() {
      const skills = getSkills();
      if (typeof skills?.list !== 'function')
        refuse(
          'resource.apply_failed',
          'DSH skills host capability is unavailable',
        );
      // skills.list for the current cwd is a complete observation; only an
      // explicit snapshot may report incomplete discovery as unknown.
      const snapshot =
        typeof skills.snapshot === 'function'
          ? await skills.snapshot({ cwd: process.cwd() })
          : {
              skills: await skills.list({ cwd: process.cwd() }),
              complete: true,
            };
      if (!Array.isArray(snapshot.skills))
        refuse(
          'resource.apply_failed',
          'DSH skills host returned an invalid skill list',
        );
      return {
        ...snapshot,
        skills: snapshot.skills.filter(
          (/** @type {any} */ row) =>
            !(
              row.source === 'bundled' &&
              /(?:^|[\\/])@deepseek-ai[\\/]/.test(row.path ?? '')
            ),
        ),
      };
    },
    /** Public, read-only known-root check; never creates a session. @param {string} name */
    async inspect(name) {
      const skills = getSkills();
      if (typeof skills?.list !== 'function') return [{ provider: 'unknown' }];
      try {
        return (await skills.list({ cwd: process.cwd() }))
          .filter((/** @type {any} */ row) => row.name === name)
          .map((/** @type {any} */ row) => ({
            provider: row.provider,
            path: row.path,
          }));
      } catch {
        return [{ provider: 'unknown' }];
      }
    },
    /** @param {string} name @param {string} preset */
    async observe(name, preset = 'standard') {
      const skills = getSkills();
      const sessionController = getSessionController();
      if (
        !['cordis', 'standard', 'ptc'].includes(preset) ||
        !sessionController?.create ||
        !sessionController?.resolveAgent ||
        !skills?.list ||
        !skills?.get
      )
        refuse(
          'resource.apply_failed',
          `DSH skill observer host capability is unavailable (preset=${String(preset)})`,
        );
      const { scopeOf } = await import(
        pathToFileURL(resolveScopeModule()).href
      );
      const session = await sessionController.create({
        cwd: process.cwd(),
        agentPreset: preset,
      });
      const resolved = await sessionController.resolveAgent(session.sessionId);
      if (!resolved.agent || resolved.error)
        refuse(
          'resource.apply_failed',
          resolved.error
            ? `Failed to resolve DSH agent: ${typeof resolved.error?.message === 'string' && resolved.error.message.trim() ? resolved.error.message.trim() : String(resolved.error)}`
            : 'Failed to resolve DSH agent for skill observation',
        );
      const scope = scopeOf(resolved.agent.ctx);
      if (!scope)
        refuse(
          'resource.apply_failed',
          'Failed to resolve DSH agent scope for skill observation',
        );
      const options = { cwd: process.cwd(), scope },
        rows = await skills.list(options),
        found = rows.find((/** @type {any} */ row) => row.name === name);
      const loaded = await skills.get(name, options);
      if (!found || !loaded)
        return { state: 'pending_restart', sessionId: session.sessionId };
      return {
        state: 'observed',
        provider: found.provider,
        path: found.path,
        sessionId: session.sessionId,
        contentDigest:
          'sha256:' +
          createHash('sha256')
            .update(String(loaded.content).trim())
            .digest('hex'),
      };
    },
  };
}
