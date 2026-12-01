/**
 * DSH 的主目录。
 *
 * 优先读 `DSH_HOME`——有些用户把整个 `.dsh` 搬到别的盘；
 * 没有设置时才回退到用户目录下的 `.dsh`。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

export function dshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}
