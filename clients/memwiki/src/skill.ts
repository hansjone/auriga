import type { Context } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

interface SkillContext extends Context {
  skills: {
    register(input: {
      name: string
      description: string
      provider: string
      source: 'bundled'
      invocation: { modelInvocable: boolean; userInvocable: boolean }
      content: string
    }): () => void
  }
}

export function installMemorySkill(ctx: Context): void {
  ctx.inject(['skills'], scoped => {
    const host = scoped as SkillContext
    const raw = readFileSync(new URL('../skills/memwiki/SKILL.md', import.meta.url), 'utf8')
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
    const metadata = frontmatter && parse(frontmatter[1])
    const content = frontmatter && raw.slice(frontmatter[0].length).trim()
    if (metadata?.name !== 'memwiki' || typeof metadata.description !== 'string' ||
        !metadata.description.trim() || !content) {
      throw new Error('auriga-dsh: invalid packaged memory skill')
    }
    host.skills.register({
      name: metadata.name,
      description: metadata.description,
      provider: 'auriga-dsh',
      source: 'bundled',
      invocation: { modelInvocable: true, userInvocable: true },
      content,
    })
  })
}
