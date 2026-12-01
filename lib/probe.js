/**
 * 违禁词探测：把一段长文本切成句子，二分找出会让模型拒答的最短片段。
 *
 * 判定方式跟实际崩溃同源：单独发一次请求，看返回的停因是不是 refusal。
 * 请求独立发出，不经过任何会话历史，炸的只是那一次调用。
 *
 * 请求数按二分增长：一段长文里藏一个词，大约 log2(句数) + log2(字数) 次。
 */
import { pickReplacement } from './core.js'

const REFUSAL_HINT = /refusal|MALFORMED_RESPONSE|Content Exists Risk/i
const DELAY_MS = 150

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 按句末标点和换行切句，保留标点；过短的句子并进前一句。 */
export function splitSentences(text) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const parts = text
    .split(/(?<=[。！？!?\n])/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
  const out = []
  for (const part of parts) {
    const last = out.length === 0 ? undefined : out[out.length - 1]
    if (last !== undefined && (last.length < 12 || part.length < 12)) {
      out[out.length - 1] = last + part
      continue
    }
    out.push(part)
  }
  return out
}

/** 发一次请求，看是不是被拒。 */
async function triggersRefusal(ctx, text, selection) {
  const options = {
    provider: selection.provider,
    model: selection.model,
    maxTokens: 8,
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  }
  if (selection.reasoningEffort !== undefined) options.reasoningEffort = selection.reasoningEffort
  try {
    const stream = ctx.llm.stream(options)
    for await (const chunk of stream) {
      if (chunk !== null && chunk !== undefined && chunk.type === 'finish') {
        const reason = chunk.reason
        if (reason !== null && reason !== undefined) {
          if (reason.kind === 'refusal') return true
          if (reason.kind === 'error') {
            const message = String(reason.failure !== undefined && reason.failure !== null ? reason.failure.message : '')
            if (REFUSAL_HINT.test(message)) return true
          }
        }
        return false
      }
    }
    return false
  } catch (error) {
    const message = String(error !== null && error !== undefined && error.message ? error.message : error)
    if (REFUSAL_HINT.test(message)) return true
    throw new Error('探测请求失败：' + message)
  }
}

/** 在已经确认会触发的句子内部继续二分，缩到最短。 */
async function narrowSentence(ctx, sentence, selection, budget, state) {
  let current = sentence
  while (current.length > 2) {
    if (state.used >= budget) break
    const mid = Math.floor(current.length / 2)
    const left = current.slice(0, mid)
    const right = current.slice(mid)
    state.used += 1
    await delay(DELAY_MS)
    if (await triggersRefusal(ctx, left, selection)) {
      current = left
      continue
    }
    state.used += 1
    await delay(DELAY_MS)
    if (await triggersRefusal(ctx, right, selection)) {
      current = right
      continue
    }
    break
  }
  return current
}

/**
 * 探测一段文本。
 * @param ctx 插件上下文（要能拿到 ctx.llm）
 * @param text 待测文本
 * @param selection 模型选择 { provider, model, reasoningEffort? }
 * @param budget 最多发多少次请求
 * @returns { hits: string[], used: number, budgetHit: boolean }
 */
export async function probeText(ctx, text, selection, budget) {
  const segments = splitSentences(text)
  const hits = []
  const state = { used: 0 }
  const limit = typeof budget === 'number' && budget > 0 ? budget : 80
  let budgetHit = false

  const scan = async (parts) => {
    if (parts.length === 0) return
    if (state.used >= limit) {
      budgetHit = true
      return
    }
    const joined = parts.join('')
    if (joined.trim() === '') return
    state.used += 1
    await delay(DELAY_MS)
    let bad
    try {
      bad = await triggersRefusal(ctx, joined, selection)
    } catch (error) {
      throw error
    }
    if (!bad) return
    if (parts.length === 1) {
      const minimal = await narrowSentence(ctx, parts[0], selection, limit, state)
      if (minimal.trim() !== '' && !hits.includes(minimal)) hits.push(minimal)
      return
    }
    const mid = Math.floor(parts.length / 2)
    await scan(parts.slice(0, mid))
    await scan(parts.slice(mid))
  }

  await scan(segments)
  return { hits, used: state.used, budgetHit }
}
