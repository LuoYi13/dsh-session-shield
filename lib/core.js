/**
 * 词语护盾的纯逻辑：编码/解码词表、解析规则、替换命中项、修非法代理项。
 * 不依赖 DSH，便于单测。
 *
 * 规则写法（每行一条）：
 *   普通词              用全局默认替换文本
 *   普通词 => 某文本     这条单独替换成「某文本」
 *   re:正则 => 某文本    正则同理
 *   # 开头              注释
 */

const B64_PREFIX = 'b64:'
const SURROGATE = /[\uD800-\uDFFF]/
const SEPARATOR = '=>'
// 拼接写法：避免本文件被自己的路径拦截误伤。
const PATCH_MARKERS = ['cordis' + '.patch', 'cordis' + '\\patch', 'cordis' + '/patch']

/** 把用户写的明文词表编码成存入配置的字符串。空表返回空串。 */
export function encodeWordsText(plain) {
  if (typeof plain !== 'string' || plain === '') return ''
  return B64_PREFIX + Buffer.from(plain, 'utf8').toString('base64')
}

/** 把配置里的字符串还原成明文词表；兼容早期明文。 */
export function decodeWordsText(stored) {
  if (typeof stored !== 'string' || stored === '') return ''
  if (!stored.startsWith(B64_PREFIX)) return stored
  try {
    return Buffer.from(stored.slice(B64_PREFIX.length), 'base64').toString('utf8')
  } catch {
    return ''
  }
}

/**
 * 解析词表。`replace` 为 null 表示该条用全局默认替换文本。
 * @returns {{ literals: Array<{match: string, replace: string|null}>, regexes: Array<{regex: RegExp, replace: string|null}>, errors: string[] }}
 */
export function parseRules(raw) {
  const literals = []
  const regexes = []
  const errors = []
  const seen = new Set()
  if (typeof raw !== 'string' || raw === '') return { literals, regexes, errors }
  for (const line of raw.split(/\r?\n/)) {
    const entry = line.trim()
    if (entry === '' || entry.startsWith('#')) continue
    const sep = entry.indexOf(SEPARATOR)
    const head = (sep >= 0 ? entry.slice(0, sep) : entry).trim()
    const tail = sep >= 0 ? entry.slice(sep + SEPARATOR.length).trim() : ''
    if (head === '') continue
    const replace = tail === '' ? null : tail
    if (head.startsWith('re:')) {
      const source = head.slice(3).trim()
      if (source === '') continue
      try {
        regexes.push({ regex: new RegExp(source, 'g'), replace })
      } catch {
        errors.push(entry)
      }
      continue
    }
    if (seen.has(head)) continue
    seen.add(head)
    literals.push({ match: head, replace })
  }
  return { literals, regexes, errors }
}

/** 多行文本切成字面词；保留给简单调用方。 */
export function parseWords(raw) {
  return parseRules(raw).literals.map((item) => item.match)
}

/** 占位文本：空值回退到默认。 */
export function pickReplacement(raw) {
  return typeof raw === 'string' && raw !== '' ? raw : '[已过滤]'
}

/**
 * 把孤立的 UTF-16 代理项换成 U+FFFD。半对代理项会让 provider 把整条请求判成非法 JSON。
 * 没有代理项时返回原引用，调用方可以据此跳过替换。
 */
export function fixLoneSurrogates(text) {
  if (typeof text !== 'string' || text === '' || !SURROGATE.test(text)) return text
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1]
        i += 1
      } else {
        out += '\uFFFD'
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += '\uFFFD'
    } else {
      out += text[i]
    }
  }
  return out
}

/** 参数里是否碰到了 profile 的补丁文件路径。 */
export function touchesPatchFile(value, depth = 0) {
  if (depth > 4) return false
  if (typeof value === 'string') {
    const lower = value.toLowerCase()
    return PATCH_MARKERS.some((marker) => lower.includes(marker))
  }
  if (Array.isArray(value)) return value.some((item) => touchesPatchFile(item, depth + 1))
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) {
      if (touchesPatchFile(item, depth + 1)) return true
    }
  }
  return false
}

/**
 * 生成一个替换器。规则和默认替换文本在每次替换时重新读取，设置改动即时生效。
 * @param getRules 返回 parseRules 的结果
 * @param getReplacement 返回全局默认替换文本
 * @param stats 可选的计数对象，会被就地累加
 */
export function makeScrubber(getRules, getReplacement, stats) {
  const bump = (field, by) => {
    if (stats !== undefined && stats !== null) stats[field] = (stats[field] ?? 0) + by
  }

  const scrub = (text) => {
    if (typeof text !== 'string') return text
    const rules = getRules()
    if (rules.literals.length === 0 && rules.regexes.length === 0) return text
    const fallback = getReplacement()
    let out = text

    for (const rule of rules.literals) {
      if (out.includes(rule.match)) {
        const rep = rule.replace === null ? fallback : rule.replace
        const parts = out.split(rule.match)
        bump('replacements', parts.length - 1)
        out = parts.join(rep)
      }
    }
    for (const rule of rules.regexes) {
      rule.regex.lastIndex = 0
      if (!rule.regex.test(out)) continue
      rule.regex.lastIndex = 0
      const rep = rule.replace === null ? fallback : rule.replace
      let hits = 0
      // 用函数形式返回，避免替换文本里的 $ 被当成替换模式
      out = out.replace(rule.regex, () => {
        hits += 1
        return rep
      })
      bump('replacements', hits)
    }
    return out
  }

  const scrubBlocks = (blocks, useSurrogates = true) => {
    if (!Array.isArray(blocks)) return blocks
    let changed = false
    const out = blocks.map((block) => {
      if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
        const fixed = useSurrogates ? fixLoneSurrogates(block.text) : block.text
        if (fixed !== block.text) bump('surrogateFixes', 1)
        const text = scrub(fixed)
        if (text !== block.text) {
          changed = true
          return { ...block, text }
        }
      }
      return block
    })
    return changed ? out : blocks
  }

  return { scrub, scrubBlocks }
}
