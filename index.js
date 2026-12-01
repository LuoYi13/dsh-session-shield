/**
 * 会话防护修复。
 *
 * 防：词表命中的文本在离开机器前替换——`agent/pre-step` 改进入批次，
 *     `tools/post-execute` 改工具结果，孤立代理项修成 U+FFFD。
 * 修：会话崩了能洗历史（`lib/wash.js`），长文本能探出触发片段（`lib/probe.js`）。
 *
 * 词表存在独立的 JSON 文件里（`lib/store.js`），不再写进 profile 的配置补丁。
 * 这样配置文件本身恢复可读（排障、备份不受影响），拦截只需要封这一个文件。
 */
import { decodeWordsText, parseRules, pickReplacement, makeScrubber } from './lib/core.js'
import { washSessionFile, findSessionFile, listSessionFiles } from './lib/wash.js'
import { probeText } from './lib/probe.js'
import { readStore, writeStore, storeExists, defaultStore, storePath } from './lib/store.js'

// schemastery 是 CJS 包；用动态导入兜住，解析不到也要让插件本体能起来。
let schemasteryModule = null
try {
  schemasteryModule = await import('@deepseek-ai/schemastery')
} catch {
  schemasteryModule = null
}
const Schema = schemasteryModule === null ? null : (schemasteryModule.default ?? schemasteryModule)

export const name = 'word-shield'

export const inject = ['commands', 'settings', 'agents', 'webServer', 'llm', 'workspaceRegistry']

/**
 * 只剩两个字段，用来把早期的词表从配置里搬出来。搬完会清空。
 * 现在的词表在 ~/.dsh/word-shield/store.json。
 */
export const Config =
  Schema === null
    ? undefined
    : Schema.object({
        wordsText: Schema.string().default('').volatile(),
        replacement: Schema.string().default('[已过滤]').volatile(),
      })

// 拼接写法：避免本文件被自己的路径规则误伤。
const PROTECTED_MARKERS = ['word-shield' + '\\store', 'word-shield' + '/store']

export function apply(ctx, config) {
  const valueOf = (field, fallback) => {
    const ref = config !== null && typeof config === 'object' ? config[field] : undefined
    if (ref !== null && ref !== undefined && typeof ref.get === 'function') return ref.get()
    if (typeof ref === 'string' || typeof ref === 'boolean') return ref
    return fallback
  }

  const stats = { replacements: 0, surrogateFixes: 0, preStep: 0, postExecute: 0, denied: 0 }

  // ---------------------------------------------------------------- 存储
  let cached = null
  const getStore = () => {
    if (cached === null) cached = readStore() ?? defaultStore()
    return cached
  }
  const saveStore = (state) => {
    const ok = writeStore(state)
    if (ok) cached = null
    return ok
  }

  // 早期版本把词表存在配置里（b64）。第一次跑新版本时搬出来，再把老字段清空。
  const migrate = () => {
    if (storeExists()) return
    const oldText = valueOf('wordsText', '')
    const oldReplacement = valueOf('replacement', '[已过滤]')
    const plain = decodeWordsText(oldText)
    const rules = plain
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
    writeStore({
      rules,
      replacement: typeof oldReplacement === 'string' && oldReplacement !== '' ? oldReplacement : '[已过滤]',
      protect: true,
      fixSurrogates: true,
    })
    cached = null
    if (typeof oldText === 'string' && oldText !== '') {
      void (async () => {
        try {
          const entry = ctx.fiber !== undefined ? ctx.fiber.entry : undefined
          if (entry !== undefined && ctx.settings !== undefined) {
            const ns = String(entry.id).replace(/^include:/, '')
            await ctx.settings.update(ns, { wordsText: '' })
          }
        } catch {
          // 清不掉也无妨，文件那边已经是准的
        }
      })()
    }
  }
  migrate()

  const getRules = () => parseRules(getStore().rules.join('\n'))
  const getReplacement = () => pickReplacement(getStore().replacement)
  const scr = makeScrubber(getRules, getReplacement, stats)

  const protectOn = () => getStore().protect !== false
  const surrogatesOn = () => getStore().fixSurrogates !== false

  /** 只检查路径/命令参数，不扫文件内容。 */
  const pathArgumentOf = (exec) => {
    if (exec === null || typeof exec !== 'object') return ''
    const toolName = String(exec.name === undefined ? '' : exec.name)
    const args = exec.arguments
    if (args === null || typeof args !== 'object') return ''
    const pick = (key) => (typeof args[key] === 'string' ? args[key] : '')
    if (toolName === 'read' || toolName === 'grep' || toolName === 'glob') return pick('path') + '\n' + pick('file_path')
    if (toolName === 'write' || toolName === 'edit') return pick('file_path')
    if (toolName === 'pwsh' || toolName === 'bash') return pick('command') + '\n' + pick('workdir')
    return ''
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    let blocked = false
    try {
      const target = pathArgumentOf(exec).toLowerCase()
      blocked = protectOn() && target !== '' && PROTECTED_MARKERS.some((marker) => target.includes(marker))
    } catch {
      blocked = false
    }
    if (blocked) {
      stats.denied += 1
      return {
        kind: 'deny',
        reason: '这个词表文件被会话防护修复列为禁区，不通过工具读取。要改词表请用设置页或 /shield 命令。',
      }
    }
    return next()
  })

  ctx.on('agent/pre-step', async (_payload, next) => {
    const decision = await next()
    try {
      stats.preStep += 1
      if (decision === null || decision === undefined || decision.kind !== 'enter') return decision
      if (!Array.isArray(decision.messages)) return decision
      const useSurrogates = surrogatesOn()
      let changed = false
      const messages = decision.messages.map((message) => {
        if (message === null || typeof message !== 'object' || !Array.isArray(message.content)) return message
        const content = scr.scrubBlocks(message.content, useSurrogates)
        if (content === message.content) return message
        changed = true
        return { ...message, content }
      })
      return changed ? { ...decision, messages } : decision
    } catch {
      return decision
    }
  })

  ctx.on('tools/post-execute', async (_exec, result, next) => {
    const decision = await next()
    try {
      stats.postExecute += 1
      if (decision === null || decision === undefined || decision.kind !== 'accept') return decision
      const useSurrogates = surrogatesOn()
      if (decision.content !== undefined) {
        const content = scr.scrubBlocks(decision.content, useSurrogates)
        return content === decision.content ? decision : { ...decision, content }
      }
      if (!('value' in decision) && result !== null && typeof result === 'object' && Array.isArray(result.content)) {
        const content = scr.scrubBlocks(result.content, useSurrogates)
        return content === result.content ? decision : { kind: 'accept', content }
      }
      return decision
    } catch {
      return decision
    }
  })

  // ---------------------------------------------------------------- 本地接口
  const LOCAL_ORIGIN = /^(?:dsh-app:|https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$)/i
  const replyJson = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const guardRequest = (req, res) => {
    let rejected
    try {
      const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
      rejected =
        connection !== undefined && typeof connection.requestRejection === 'function'
          ? connection.requestRejection(req)
          : undefined
    } catch {
      rejected = undefined
    }
    if (rejected !== undefined) {
      res.writeHead(rejected, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('rejected')
      return true
    }
    const headers = req.headers === undefined ? {} : req.headers
    const site = String(headers['sec-fetch-site'] === undefined ? '' : headers['sec-fetch-site']).toLowerCase()
    const origin = String(headers.origin === undefined ? '' : headers.origin).trim()
    if (site === 'cross-site' || (origin !== '' && !LOCAL_ORIGIN.test(origin))) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return true
    }
    return false
  }
  const readBody = (req, limitBytes) =>
    new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > limitBytes) {
          reject(new Error('请求体太大'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', (error) => reject(error))
    })

  const archivedIds = () => {
    try {
      const registry = ctx.workspaceRegistry
      const ids = registry !== undefined && registry !== null ? registry.archivedSessionIds : undefined
      if (Array.isArray(ids)) return new Set(ids)
      if (ids instanceof Set) return ids
    } catch {
      // 读不到就当没有归档
    }
    return new Set()
  }

  const modelSelectionOf = () => {
    try {
      const agents = typeof ctx.agents.list === 'function' ? ctx.agents.list() : []
      for (const agent of agents) {
        if (agent === null || agent === undefined) continue
        if (agent.model === undefined || agent.model === null) continue
        if (typeof agent.model.current !== 'function') continue
        const current = agent.model.current()
        if (current === undefined || current === null) continue
        if (typeof current.provider !== 'string' || typeof current.model !== 'string') continue
        return { provider: current.provider, model: current.model, reasoningEffort: current.reasoningEffort }
      }
    } catch {
      return undefined
    }
    return undefined
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/word-shield/state',
      handler: async (req, res) => {
        try {
          if (guardRequest(req, res)) return
          const state = getStore()
          replyJson(res, 200, {
            ok: true,
            rules: state.rules,
            replacement: state.replacement,
            protect: state.protect !== false,
            fixSurrogates: state.fixSurrogates !== false,
          })
        } catch (error) {
          replyJson(res, 500, { ok: false, error: String(error !== null && error !== undefined && error.message ? error.message : error) })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/word-shield/save',
      handler: async (req, res) => {
        try {
          if (guardRequest(req, res)) return
          if (req.method !== 'POST') {
            replyJson(res, 405, { ok: false, error: '只接受 POST' })
            return
          }
          const raw = await readBody(req, 500000)
          let payload
          try {
            payload = JSON.parse(raw)
          } catch {
            replyJson(res, 400, { ok: false, error: '请求体不是 JSON' })
            return
          }
          const rules = Array.isArray(payload !== null && payload !== undefined ? payload.rules : undefined)
            ? payload.rules.filter((item) => typeof item === 'string' && item.trim() !== '')
            : []
          const replacement =
            typeof payload.replacement === 'string' && payload.replacement !== '' ? payload.replacement : '[已过滤]'
          const ok = saveStore({
            rules,
            replacement,
            protect: payload.protect !== false,
            fixSurrogates: payload.fixSurrogates !== false,
          })
          if (!ok) {
            replyJson(res, 500, { ok: false, error: '写词表文件失败' })
            return
          }
          replyJson(res, 200, { ok: true })
        } catch (error) {
          replyJson(res, 500, { ok: false, error: String(error !== null && error !== undefined && error.message ? error.message : error) })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/word-shield/sessions',
      handler: async (req, res) => {
        try {
          if (guardRequest(req, res)) return
          const archived = archivedIds()
          const list = listSessionFiles()
            .filter((item) => !archived.has(item.id))
            .slice(0, 60)
            .map((item) => ({
              id: item.id,
              title: item.title,
              bytes: item.bytes,
              modified: item.modified,
              live: typeof ctx.agents.get === 'function' && ctx.agents.get(item.id) !== undefined,
            }))
          replyJson(res, 200, { ok: true, sessions: list })
        } catch (error) {
          replyJson(res, 500, { ok: false, error: String(error !== null && error !== undefined && error.message ? error.message : error) })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/word-shield/fix',
      handler: async (req, res) => {
        try {
          if (guardRequest(req, res)) return
          const url = new URL(req.url === undefined ? '/' : req.url, 'http://127.0.0.1')
          const id = url.searchParams.get('id') === null ? '' : url.searchParams.get('id')
          const apply = url.searchParams.get('apply') === '1'
          if (id === '') {
            replyJson(res, 400, { ok: false, error: '缺少会话 id' })
            return
          }
          const live = typeof ctx.agents.get === 'function' ? ctx.agents.get(id) : undefined
          if (live !== undefined && live !== null) {
            replyJson(res, 409, { ok: false, error: '这间会话正在运行，先切走再洗' })
            return
          }
          const found = findSessionFile(id)
          if (found === null) {
            replyJson(res, 404, { ok: false, error: '没找到这个会话' })
            return
          }
          const rules = getRules()
          if (rules.literals.length === 0 && rules.regexes.length === 0) {
            replyJson(res, 400, { ok: false, error: '词表是空的' })
            return
          }
          const result = washSessionFile(found.file, rules, getReplacement(), apply)
          replyJson(res, 200, { ok: true, frames: result.frames, hits: result.hits, written: result.written, backup: result.backup })
        } catch (error) {
          replyJson(res, 500, { ok: false, error: String(error !== null && error !== undefined && error.message ? error.message : error) })
        }
      },
    }),
  )

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'exact',
      path: '/word-shield/probe',
      handler: async (req, res) => {
        try {
          if (guardRequest(req, res)) return
          if (req.method !== 'POST') {
            replyJson(res, 405, { ok: false, error: '只接受 POST' })
            return
          }
          const selection = modelSelectionOf()
          if (selection === undefined) {
            replyJson(res, 400, { ok: false, error: '拿不到模型选择，先在任意会话里发一条消息再试' })
            return
          }
          const raw = await readBody(req, 200000)
          let payload
          try {
            payload = JSON.parse(raw)
          } catch {
            replyJson(res, 400, { ok: false, error: '请求体不是 JSON' })
            return
          }
          const text = payload !== null && payload !== undefined && typeof payload.text === 'string' ? payload.text : ''
          if (text.trim() === '') {
            replyJson(res, 400, { ok: false, error: '文本是空的' })
            return
          }
          const budget = payload !== null && payload !== undefined && typeof payload.budget === 'number' ? payload.budget : 80
          const result = await probeText(ctx, text, selection, budget)
          replyJson(res, 200, { ok: true, hits: result.hits, used: result.used, budgetHit: result.budgetHit })
        } catch (error) {
          replyJson(res, 500, { ok: false, error: String(error !== null && error !== undefined && error.message ? error.message : error) })
        }
      },
    }),
  )

  // ---------------------------------------------------------------- 命令
  ctx.effect(() => {
    const commands = ctx.commands
    if (commands === undefined || typeof commands.register !== 'function') return () => {}

    const applyRules = (rules, replacement) => {
      if (!saveStore({ ...getStore(), rules, replacement })) return '写词表文件失败'
      return true
    }

    const disposer = commands.register({
      name: 'shield',
      description: '管理会话防护修复：加词、删词、换占位文本、查看状态、洗会话',
      input: { hint: 'add <词或 re:正则> | remove <序号> | list | replace <文本> | status | sessions | fix <id> [apply]' },
      recordInput: false,
      handler: async ({ rawInput }) => {
        const text = typeof rawInput === 'string' ? rawInput.trim() : ''
        const space = text.indexOf(' ')
        const verb = (space === -1 ? text : text.slice(0, space)).toLowerCase()
        const rest = (space === -1 ? '' : text.slice(space + 1)).trim()
        const state = getStore()
        const lines = state.rules.slice()

        const describeLine = (line, index) => {
          const sep = line.indexOf('=>')
          const head = (sep >= 0 ? line.slice(0, sep) : line).trim()
          const tail = sep >= 0 ? line.slice(sep + 2).trim() : ''
          const suffix = tail === '' ? '（用默认）' : ' => ' + tail
          if (head.startsWith('re:')) return `${index + 1}. [正则] ${head.slice(3).trim()}${suffix}`
          return `${index + 1}. ${'*'.repeat(Math.min(head.length, 8))}（${head.length} 字符）${suffix}`
        }

        if (verb === '' || verb === 'list') {
          const rules = getRules()
          const header = `共 ${lines.length} 条：字面 ${rules.literals.length}，正则 ${rules.regexes.length}，替换为「${state.replacement}」`
          const bad = rules.errors.length === 0 ? [] : ['正则编译失败：', ...rules.errors.map((e) => `  ${e}`)]
          return { kind: 'success', text: [header, ...lines.map(describeLine), ...bad].join('\n') }
        }

        if (verb === 'status') {
          const rules = getRules()
          return {
            kind: 'success',
            text: [
              `规则 ${lines.length} 条（字面 ${rules.literals.length} / 正则 ${rules.regexes.length}）`,
              `占位文本：${state.replacement}`,
              `保护开关：${state.protect ? '开' : '关'}　代理项修复：${state.fixSurrogates ? '开' : '关'}`,
              `替换次数 ${stats.replacements}，代理项修复 ${stats.surrogateFixes}`,
              `pre-step ${stats.preStep} 次，post-execute ${stats.postExecute} 次，读取拦截 ${stats.denied} 次`,
              `词表文件：${storePath()}`,
            ].join('\n'),
          }
        }

        if (verb === 'sessions') {
          const archived = archivedIds()
          const all = listSessionFiles().filter((item) => !archived.has(item.id))
          if (all.length === 0) return { kind: 'success', text: '没有未归档的会话文件。' }
          const rows = all.slice(0, 15).map((item) => {
            const kb = Math.round(item.bytes / 1024)
            const when = new Date(item.modified).toLocaleString('zh-CN', { hour12: false })
            const title = typeof item.title === 'string' && item.title !== '' ? item.title : '（无标题）'
            return `${title}  ${item.id}  ${kb}KB  ${when}`
          })
          return {
            kind: 'success',
            text: [`共 ${all.length} 个未归档会话，最近 15 个：`, ...rows, '', '清洗用：/shield fix <会话id>，确认后加 apply'].join('\n'),
          }
        }

        if (verb === 'fix') {
          const parts = rest.split(/\s+/).filter((item) => item !== '')
          const targetId = parts[0]
          const apply = parts[1] === 'apply'
          if (targetId === undefined) {
            return { kind: 'error', text: '用法：/shield fix <会话id> [apply]。先 /shield sessions 看 id。' }
          }
          const live = typeof ctx.agents.get === 'function' ? ctx.agents.get(targetId) : undefined
          if (live !== undefined && live !== null) {
            return { kind: 'error', text: '这间会话正在运行，不能直接改它的文件。先切到别的会话再洗。' }
          }
          const found = findSessionFile(targetId)
          if (found === null) return { kind: 'error', text: '没找到这个会话：' + targetId }
          const rules = getRules()
          if (rules.literals.length === 0 && rules.regexes.length === 0) {
            return { kind: 'error', text: '词表是空的，没有可洗的东西。' }
          }
          try {
            const result = washSessionFile(found.file, rules, getReplacement(), apply)
            const out = [`会话 ${targetId}，${result.frames} 帧，命中 ${result.hits} 处`]
            if (apply) {
              if (result.written) {
                out.push('已写回，备份：' + result.backup)
                out.push('重启 DSH 后进那间会话确认。')
              } else {
                out.push('没有命中，文件未改动。')
              }
            } else {
              out.push('干跑，没有改动。确认后加 apply：/shield fix ' + targetId + ' apply')
            }
            return { kind: 'success', text: out.join('\n') }
          } catch (error) {
            return { kind: 'error', text: '清洗失败：' + String(error !== null && error !== undefined && error.message ? error.message : error) }
          }
        }

        if (verb === 'add') {
          if (rest === '') return { kind: 'error', text: '用法：/shield add <词>，正则写成 re:模式' }
          if (lines.includes(rest)) return { kind: 'success', text: '这条已经在表里了。' }
          lines.push(rest)
          const result = applyRules(lines, state.replacement)
          return result === true
            ? { kind: 'success', text: `已加入，现在共 ${lines.length} 条。` }
            : { kind: 'error', text: `保存失败：${result}` }
        }

        if (verb === 'remove') {
          const index = Number.parseInt(rest, 10)
          if (!Number.isInteger(index) || index < 1 || index > lines.length) {
            return { kind: 'error', text: `序号要在 1 到 ${lines.length} 之间。` }
          }
          lines.splice(index - 1, 1)
          const result = applyRules(lines, state.replacement)
          return result === true
            ? { kind: 'success', text: `已移除第 ${index} 条，还剩 ${lines.length} 条。` }
            : { kind: 'error', text: `保存失败：${result}` }
        }

        if (verb === 'replace') {
          if (rest === '') return { kind: 'error', text: '用法：/shield replace <占位文本>' }
          const result = applyRules(lines, rest)
          return result === true
            ? { kind: 'success', text: `占位文本已改为「${rest}」。` }
            : { kind: 'error', text: `保存失败：${result}` }
        }

        return { kind: 'error', text: '可用：add / remove / list / replace / status / sessions / fix' }
      },
    })
    return () => {
      if (typeof disposer === 'function') disposer()
    }
  })
}
