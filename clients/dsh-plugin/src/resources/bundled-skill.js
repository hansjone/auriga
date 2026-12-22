import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** Register an Auriga-packaged skill using the DSH lifecycle.
 * @param {any} ctx @param {'auriga-resource-submit'|'auriga-resource-admin'|'skill-creator'|'auriga-messaging'|'auriga-mail'|'auriga-plugin-postgres'} name */
export function installBundledSkill(ctx, name) {
  ctx.inject(['skills'], (/** @type {any} */ host) => {
    if (typeof host.skills?.register !== 'function') return;
    const raw = readFileSync(
      new URL(`../../skills/${name}/SKILL.md`, import.meta.url),
      'utf8',
    );
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
    const metadata = frontmatter && parse(frontmatter[1]);
    const content = frontmatter && raw.slice(frontmatter[0].length).trim();
    if (
      metadata?.name !== name ||
      typeof metadata.description !== 'string' ||
      !metadata.description.trim() ||
      !content
    )
      throw new Error(`auriga-dsh: invalid packaged skill ${name}`);
    host.skills.register({
      name,
      description: metadata.description,
      provider: 'auriga-dsh',
      source: 'bundled',
      invocation: { modelInvocable: true, userInvocable: true },
      content,
    });
  });
}
