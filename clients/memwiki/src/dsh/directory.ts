import { spawn } from 'node:child_process'
import { MemwikiError } from '../types.ts'

export const canOpen = process.platform === 'win32' || process.platform === 'darwin' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)

export async function openDirectory(dir: string): Promise<void> {
  if (!canOpen) throw new MemwikiError('INVALID_META', '当前主机没有可用的文件管理器')
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, [dir], { stdio: 'ignore', detached: true, windowsHide: false })
    child.once('error', () => reject(new MemwikiError('INVALID_META', '无法打开文件管理器')))
    child.once('spawn', () => { child.unref(); resolve() })
  })
}
