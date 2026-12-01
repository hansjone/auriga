import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { refuse } from './trust.js';
import { createHash } from 'node:crypto';
/** Explicit new-session observation uses public DSH services and scopeOf export.
 * A missing capability cannot be turned into a successful installation report.
 * @param {any} ctx */
export function catalogHost(ctx) {
  /** @type {any} */
  let skillsCtx = null;
  /** @type {any} */
  let sessionCtx = null;
  const usesCordisInject = typeof ctx?.inject === 'function';
  if (usesCordisInject) {
    ctx.inject(['skills'], (/** @type {any} */ scoped) => {
      skillsCtx = scoped;
      scoped.on?.('dispose', () => {
        if (skillsCtx === scoped) skillsCtx = null;
      });
    });
    ctx.inject(['sessionController'], (/** @type {any} */ scoped) => {
      sessionCtx = scoped;
      scoped.on?.('dispose', () => {
        if (sessionCtx === scoped) sessionCtx = null;
      });
    });
  }
  const getSkills = () => (usesCordisInject ? skillsCtx?.skills : ctx?.skills);
  const getSessionController = () =>
    usesCordisInject ? sessionCtx?.sessionController : ctx?.sessionController;
  return {
    /** Read all globally visible native skills without loading content or creating sessions. */
    async list() {
      const skills = getSkills();
      if (typeof skills?.list !== 'function') refuse('resource.apply_failed');
      // skills.list for the current cwd is a complete observation; only an
      // explicit snapshot may report incomplete discovery as unknown.
      const snapshot =
        typeof skills.snapshot === 'function'
          ? await skills.snapshot({ cwd: process.cwd() })
          : {
              skills: await skills.list({ cwd: process.cwd() }),
              complete: true,
            };
      if (!Array.isArray(snapshot.skills)) refuse('resource.apply_failed');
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
        !skills?.get ||
        !process.argv[1]
      )
        refuse('resource.apply_failed');
      const require = createRequire(resolve(process.argv[1]));
      const { scopeOf } = await import(
        pathToFileURL(require.resolve('@deepseek-ai/dsh-scope')).href
      );
      const session = await sessionController.create({
        cwd: process.cwd(),
        agentPreset: preset,
      });
      const resolved = await sessionController.resolveAgent(session.sessionId);
      if (!resolved.agent || resolved.error) refuse('resource.apply_failed');
      const scope = scopeOf(resolved.agent.ctx);
      if (!scope) refuse('resource.apply_failed');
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
