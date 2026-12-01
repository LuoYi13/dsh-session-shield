/**
 * 会话历史清洗：读写 session.v4.jsonl.zstd。
 *
 * 会话文件是多个 zstd 帧拼接的，Node 的整块解压只认第一帧，所以按 zstd 帧格式自己切分。
 * 只用当前词表里的规则，替换文本跟平时一致：逐条的用自己的，没写的用默认值。
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { zstdDecompressSync, zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { dshHome } from './home.js'

const ZSTD_MAGIC = 0xfd2fb528
const SESSION_FILE = 'session.v4.jsonl.zstd'

/** 把拼接的 zstd 流切成单帧。 */
export function splitFrames(buf) {
  const frames = []
  let pos = 0
  while (pos < buf.length) {
    const start = pos
    if (buf.readUInt32LE(pos) !== ZSTD_MAGIC) throw new Error('不是 zstd 帧，偏移 ' + pos)
    pos += 4
    const fhd = buf[pos]
    pos += 1
    const fcsFlag = fhd >> 6
    const singleSegment = (fhd >> 5) & 1
    const checksum = (fhd >> 2) & 1
    const dictIdFlag = fhd & 3
    if (!singleSegment) pos += 1
    pos += [0, 1, 2, 4][dictIdFlag]
    if (fcsFlag === 0) {
      if (singleSegment) pos += 1
    } else {
      pos += [0, 2, 4, 8][fcsFlag]
    }
    while (true) {
      if (pos + 3 > buf.length) throw new Error('块头越界')
      const bh = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16)
      pos += 3
      const last = bh & 1
      const size = bh >>> 3
      pos += size
      if (pos > buf.length) throw new Error('块数据越界')
      if (last) break
    }
    if (checksum) pos += 4
    frames.push(buf.subarray(start, pos))
  }
  return frames
}

/** 用词表规则替换一个字符串。 */
function applyRules(text, rules, fallback, counter) {
  if (typeof text !== 'string' || text === '') return text
  let out = text
  for (const rule of rules.literals) {
    if (out.includes(rule.match)) {
      const rep = rule.replace === null ? fallback : rule.replace
      const parts = out.split(rule.match)
      counter.hits += parts.length - 1
      out = parts.join(rep)
    }
  }
  for (const rule of rules.regexes) {
    rule.regex.lastIndex = 0
    if (!rule.regex.test(out)) continue
    rule.regex.lastIndex = 0
    const rep = rule.replace === null ? fallback : rule.replace
    out = out.replace(rule.regex, () => {
      counter.hits += 1
      return rep
    })
  }
  return out
}

function walkValue(value, rules, fallback, counter, depth = 0) {
  if (depth > 40) return value
  if (typeof value === 'string') return applyRules(value, rules, fallback, counter)
  if (Array.isArray(value)) return value.map((item) => walkValue(item, rules, fallback, counter, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) {
      out[key] = walkValue(value[key], rules, fallback, counter, depth + 1)
    }
    return out
  }
  return value
}

/** 替换一段 JSONL 文本；解析失败的行退回纯文本替换。 */
export function replaceInText(text, rules, fallback, counter) {
  const lines = text.split('\n')
  const out = lines.map((line) => {
    if (line.trim() === '') return line
    let parsed
    try {
      parsed = JSON.parse(line)
    } catch {
      return applyRules(line, rules, fallback, counter)
    }
    return JSON.stringify(walkValue(parsed, rules, fallback, counter))
  })
  return out.join('\n')
}

/**
 * 清洗一个会话文件。
 * @param file session.v4.jsonl.zstd 路径
 * @param rules parseRules 的结果
 * @param fallback 默认替换文本
 * @param apply 是否真写（false 只统计）
 */
export function washSessionFile(file, rules, fallback, apply) {
  if (!existsSync(file)) throw new Error('文件不存在：' + file)
  const buf = readFileSync(file)
  const frames = splitFrames(buf)
  const counter = { hits: 0 }
  const rebuilt = []
  for (const frame of frames) {
    const text = zstdDecompressSync(frame).toString('utf8')
    const replaced = replaceInText(text, rules, fallback, counter)
    rebuilt.push(zstdCompressSync(Buffer.from(replaced, 'utf8')))
  }
  const result = { file, frames: frames.length, hits: counter.hits, written: false, backup: '' }
  if (!apply || counter.hits === 0) return result
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = file + '.bak-wash-' + stamp
  copyFileSync(file, backup)
  writeFileSync(file, Buffer.concat(rebuilt))
  result.written = true
  result.backup = backup
  return result
}

/** 从投影缓存里读会话标题；读不到返回空串。只读标题这一个字段。 */
export function readSessionTitle(id) {
  const file = join(dshHome(), 'storages', 'session_projcache', 'sessions', id + '.json')
  if (!existsSync(file)) return ''
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const title = data !== null && data !== undefined && data.record !== undefined && data.record.rows !== undefined
      ? data.record.rows.title
      : undefined
    return title !== undefined && title !== null && typeof title.val === 'string' ? title.val : ''
  } catch {
    return ''
  }
}

/** 列出所有会话文件：id、标题、路径、字节数、修改时间。 */
export function listSessionFiles() {
  const root = join(dshHome(), 'sessions')
  if (!existsSync(root)) return []
  const out = []
  for (const workspace of readdirSync(root)) {
    const workspaceDir = join(root, workspace)
    let entries
    try {
      entries = readdirSync(workspaceDir)
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = join(workspaceDir, entry, SESSION_FILE)
      if (!existsSync(file)) continue
      try {
        const info = statSync(file)
        out.push({ id: entry, title: readSessionTitle(entry), file, bytes: info.size, modified: info.mtimeMs })
      } catch {
        // 读不到就跳过
      }
    }
  }
  out.sort((a, b) => b.modified - a.modified)
  return out
}

/** 按会话 id 找文件。 */
export function findSessionFile(id) {
  const hits = listSessionFiles().filter((item) => item.id === id)
  if (hits.length === 0) return null
  return hits[0]
}
