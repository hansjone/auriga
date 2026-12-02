import { createElement } from 'react'
import { MemwikiApi } from './api.ts'
import { MemwikiPage } from './MemwikiPage.tsx'

const api = new MemwikiApi()

export function Memory() {
  return createElement(MemwikiPage, { api })
}
