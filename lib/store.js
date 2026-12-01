/**
 * 词表的独立存储：挪出 profile 的配置补丁，单独放一个 JSON 文件。
 *
 * 这样配置文件本身可以恢复可读（排障、备份不受影响），而拦截只需要封这一个文件。
 * 文件里是明文；保护靠"不让人读到它"，不靠编码。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { dshHome } from './home.js'

const DEFAULT_REPLACEMENT = '[已过滤]'

const DEFAULTS = { replacement: DEFAULT_REPLACEMENT, rules: [], protect: true, fixSurrogates: true }

/** 词表文件的固定位置。 */
export function storePath() {
  return join(dshHome(), 'word-shield', 'store.json')
}

/**
 * 读词表。文件不存在或坏了返回 null，调用方据此决定是否迁移或空转。
 * @returns {{ replacement: string, rules: string[], protect: boolean, fixSurrogates: boolean } | null}
 */
export function readStore() {
  const file = storePath()
  if (!existsSync(file)) return null
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (data === null || typeof data !== 'object') return null
    return {
      replacement: typeof data.replacement === 'string' && data.replacement !== '' ? data.replacement : DEFAULTS.replacement,
      rules: Array.isArray(data.rules) ? data.rules.filter((item) => typeof item === 'string' && item.trim() !== '') : [],
      protect: data.protect !== false,
      fixSurrogates: data.fixSurrogates !== false,
    }
  } catch {
    return null
  }
}

/** 写词表，返回是否成功。 */
export function writeStore(state) {
  const file = storePath()
  try {
    mkdirSync(dirname(file), { recursive: true })
    const payload = {
      replacement: typeof state.replacement === 'string' && state.replacement !== '' ? state.replacement : DEFAULTS.replacement,
      rules: Array.isArray(state.rules) ? state.rules : [],
      protect: state.protect !== false,
      fixSurrogates: state.fixSurrogates !== false,
    }
    writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    return true
  } catch {
    return false
  }
}

/** 词表文件是否已经存在。 */
export function storeExists() {
  return existsSync(storePath())
}

/** 默认值，调用方在文件缺失时用。 */
export function defaultStore() {
  return { ...DEFAULTS, rules: [] }
}
