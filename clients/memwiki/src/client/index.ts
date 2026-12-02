import { createElement } from 'react'
import { MemwikiApi } from './api.ts'
import { MemwikiPage } from './MemwikiPage.tsx'

const api = new MemwikiApi()

export function Memory({ title }: { title: string }) {
  return createElement(MemwikiPage, { api, title })
}
