/**
 * 会话防护修复的浏览器一半：设置页里的完整管理器。
 *
 * 结构：
 *  - 默认替换词
 *  - 「添加词语」：展开违禁词 + 替换词两个输入框
 *  - 「批量添加」：多行输入，每行一个，全部用默认替换词
 *  - 列表：违禁词只读，替换词可直接改，可删除
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-shield',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NAMESPACE = 'word-shield'
    const PREFIX = 'b64:'
    const DEFAULT_REPLACEMENT = '[已过滤]'

    function decodeWords(stored) {
      if (typeof stored !== 'string' || stored === '') return ''
      if (!stored.startsWith(PREFIX)) return stored
      try {
        const binary = atob(stored.slice(PREFIX.length))
        const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0))
        return new TextDecoder().decode(bytes)
      } catch {
        return ''
      }
    }

    function encodeWords(plain) {
      if (typeof plain !== 'string' || plain === '') return ''
      const bytes = new TextEncoder().encode(plain)
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return PREFIX + btoa(binary)
    }

    /** 文本 -> 条目数组。replace 为 null 表示用默认。 */
    function parseEntries(text) {
      if (typeof text !== 'string' || text === '') return []
      const out = []
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim()
        if (line === '' || line.startsWith('#')) continue
        const sep = line.indexOf('=>')
        if (sep < 0) {
          out.push({ word: line, replace: null })
          continue
        }
        const head = line.slice(0, sep).trim()
        const tail = line.slice(sep + 2).trim()
        if (head === '') continue
        out.push({ word: head, replace: tail === '' ? null : tail })
      }
      return out
    }

    /** 条目数组 -> 文本。 */
    function serializeEntries(entries) {
      return entries
        .filter((entry) => entry !== null && typeof entry.word === 'string' && entry.word !== '')
        .map((entry) => (entry.replace === null || entry.replace === '' ? entry.word : entry.word + ' => ' + entry.replace))
        .join('\n')
    }

    /** 会话 id 太长时截断显示。 */
    function shortId(id) {
      return id.length > 36 ? id.slice(0, 18) + '…' + id.slice(-8) : id
    }

    /** 教程内容：点顶部按钮展开。 */
    const TUTORIAL = [
      {
        title: '它做什么',
        lines: [
          '命中的词在消息发给模型之前换成替换文本，让它在离开机器前就消失。',
          '覆盖三处：你发的消息和群消息、工具返回的内容（读文件、网页、命令输出）、以及读取词表文件本身。',
          '图片里的字不经过这里，那是另一条路。',
        ],
      },
      {
        title: '添加一个词',
        lines: [
          '点「添加词语」，填违禁词，替换词可以留空（留空就用默认值）。',
          '保存后它出现在下面的列表里，立即生效，不用重启。',
        ],
      },
      {
        title: '批量添加',
        lines: [
          '「批量添加」那个框里一行写一个词，点「批量加入」。',
          '这批全部用默认替换词；想在列表里单独改，加完再改。',
        ],
      },
      {
        title: '改替换词',
        lines: [
          '列表每行右边那个输入框就是替换词，直接改，点别处（失焦）自动保存。',
          '违禁词本身不能改。要改只能删掉这一条再加新的。',
        ],
      },
      {
        title: '删除',
        lines: ['列表行末尾的「删除」，点一下就删，立即生效。'],
      },
      {
        title: '默认替换词',
        lines: ['最上面那个输入框。没在列表里单独指定替换词的，全用它。'],
      },
      {
        title: '会话崩了怎么办',
        lines: [
          '第一步，回想你最后发的那条消息，把可疑的词加进上面的列表。',
          '第二步，到下面「会话修复」找到那间会话。点「检查」只统计命中几处，不动文件。',
          '第三步，数字确认无误，点「修复」。它会先把原文件备份一份再写。',
          '第四步，重启 DSH，进那间会话发句话试试。',
          '正在运行的会话不能修，按钮是灰的。先切到别的会话再回来。',
          'onebot 这类插件会一直持有群聊会话，所以群里那间永远显示运行中。那种关掉 DSH，用包里带的 tools\\wash-session.mjs 洗，用法写在 README 里。',
          '列表只显示未归档的会话。归档了的已经不再使用、也不会被读取，所以不出现；真要修它，先去把它取消归档，它就会回到列表里。',
          '修完备份留在原文件旁边，文件名带 .bak-wash-时间戳，读不了就用它还原。',
        ],
      },
      {
        title: '长文本自动测试',
        lines: [
          '最下面那个大框，把怀疑含违禁词的长文本贴进去，点「开始自动测试」。',
          '它把文本按句切开，用二分法一段段发给模型，看哪段会拒答，最后缩到最短片段，列在下面。',
          '确认无误点「保存到词表」，这些片段会进上面的列表，替换词按默认值。',
          '列表里每一项都能单独移除，不想留的删掉再保存。',
          '注意：它真的会调用模型，每个片段一次请求，是花 token 的；请求多了可能被风控记数，别拿它当日常工具刷。',
        ],
      },
      {
        title: '保护开关',
        lines: [
          '词表存在独立文件 .dsh\\word-shield\\store.json，是明文。',
          '开着：拒绝任何参数里出现这个文件路径的工具调用，我读不到它。',
          '关掉：不拦，我能读到里面的词。',
          '改完点保存才生效。',
        ],
      },
      {
        title: '命令（在输入框里打）',
        lines: [
          '/shield add 词　加一条',
          '/shield add re:正则　加一条正则规则',
          '/shield remove 序号　删一条',
          '/shield list　看列表',
          '/shield replace 文本　改默认替换词',
          '/shield status　看计数和开关状态',
          '/shield sessions　列出会话和标题',
          '/shield fix 会话id　干跑，只统计命中',
          '/shield fix 会话id apply　真洗，会先备份',
          '命令由客户端解析，不经过模型，所以命令里的词不会变成对话内容。',
        ],
      },
    ]

    const S = {
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        padding: '16px 18px',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.25))',
        borderRadius: '10px',
        background: 'var(--dsw-alias-bg-elevated, transparent)',
        maxWidth: '760px',
      },
      title: { margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--dsw-alias-label-primary, inherit)' },
      hint: { margin: 0, fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' },
      label: { fontSize: '12px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary, inherit)' },
      block: { display: 'flex', flexDirection: 'column', gap: '8px' },
      input: {
        boxSizing: 'border-box',
        padding: '7px 10px',
        fontFamily: 'inherit',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-primary, inherit)',
        background: 'var(--dsw-alias-bg-base, transparent)',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.3))',
        borderRadius: '8px',
      },
      textarea: {
        boxSizing: 'border-box',
        width: '100%',
        minHeight: '84px',
        resize: 'vertical',
        padding: '8px 10px',
        fontFamily: 'inherit',
        fontSize: '13px',
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-primary, inherit)',
        background: 'var(--dsw-alias-bg-base, transparent)',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.3))',
        borderRadius: '8px',
      },
      row: { display: 'flex', alignItems: 'center', gap: '8px' },
      button: {
        padding: '6px 14px',
        fontFamily: 'inherit',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-on-accent, #fff)',
        background: 'var(--dsw-alias-bg-accent, #3b82f6)',
        border: 'none',
        borderRadius: '8px',
        cursor: 'pointer',
      },
      buttonGhost: {
        padding: '6px 12px',
        fontFamily: 'inherit',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-secondary, inherit)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.3))',
        borderRadius: '8px',
        cursor: 'pointer',
      },
      buttonDanger: {
        padding: '5px 10px',
        fontFamily: 'inherit',
        fontSize: '12px',
        color: 'var(--dsw-alias-state-error-primary, #e5484d)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.3))',
        borderRadius: '8px',
        cursor: 'pointer',
      },
      list: { display: 'flex', flexDirection: 'column', gap: '6px' },
      item: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        padding: '6px 8px',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.2))',
        borderRadius: '8px',
      },
      word: {
        flex: '0 0 auto',
        maxWidth: '40%',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontSize: '13px',
        color: 'var(--dsw-alias-label-primary, inherit)',
      },
      status: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' },
      error: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary, #e5484d)' },
      empty: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))', padding: '6px 2px' },
      help: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px 16px',
        border: '1px solid var(--dsw-alias-border-default, rgba(128,128,128,0.3))',
        borderRadius: '10px',
        background: 'var(--dsw-alias-bg-base, transparent)',
      },
      helpSection: { display: 'flex', flexDirection: 'column', gap: '4px' },
      helpTitle: { margin: 0, fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary, inherit)' },
      helpLine: { margin: 0, fontSize: '12px', lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary, inherit)' },
      disclaimer: { margin: 0, fontSize: '11px', lineHeight: 1.7, color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.75))' },
    }

    function ShieldSection() {
      const [ready, setReady] = React.useState(false)
      const [loadError, setLoadError] = React.useState('')
      const [entries, setEntries] = React.useState([])
      const [defaultRep, setDefaultRep] = React.useState(DEFAULT_REPLACEMENT)
      const [protect, setProtect] = React.useState(true)
      const [adding, setAdding] = React.useState(false)
      const [newWord, setNewWord] = React.useState('')
      const [newRep, setNewRep] = React.useState('')
      const [bulk, setBulk] = React.useState('')
      const [status, setStatus] = React.useState('')
      const [error, setError] = React.useState('')
      const [sessions, setSessions] = React.useState([])
      const [sessionNote, setSessionNote] = React.useState('')
      const [sessionBusy, setSessionBusy] = React.useState('')
      const [probeInput, setProbeInput] = React.useState('')
      const [probeHits, setProbeHits] = React.useState([])
      const [probeNote, setProbeNote] = React.useState('')
      const [probeBusy, setProbeBusy] = React.useState(false)
      const [showHelp, setShowHelp] = React.useState(false)

      React.useEffect(() => {
        let cancelled = false
        const load = async () => {
          try {
            const response = await fetch('/word-shield/state', { cache: 'no-store' })
            const body = await response.json()
            if (cancelled) return
            if (body === null || body === undefined || body.ok !== true) {
              setLoadError(String(body !== null && body !== undefined && body.error ? body.error : '读取词表失败'))
              return
            }
            setEntries(parseEntries(Array.isArray(body.rules) ? body.rules.join('\n') : ''))
            setDefaultRep(typeof body.replacement === 'string' && body.replacement !== '' ? body.replacement : DEFAULT_REPLACEMENT)
            setProtect(body.protect !== false)
            setReady(true)
            setLoadError('')
          } catch (thrown) {
            if (!cancelled) setLoadError(String(thrown !== null && thrown !== undefined && thrown.message ? thrown.message : thrown))
          }
        }
        void load()
        return () => { cancelled = true }
      }, [])

      const report = (text) => {
        setStatus(text)
        setError('')
      }

      const loadSessions = async () => {
        setSessionNote('读取中…')
        try {
          const response = await fetch('/word-shield/sessions', { cache: 'no-store' })
          const body = await response.json()
          if (body !== null && body !== undefined && body.ok === true) {
            setSessions(Array.isArray(body.sessions) ? body.sessions : [])
            setSessionNote('')
          } else {
            setSessionNote('读取失败：' + String(body !== null && body !== undefined && body.error ? body.error : '未知原因'))
          }
        } catch (thrown) {
          setSessionNote('读取失败：' + String(thrown !== null && thrown !== undefined && thrown.message ? thrown.message : thrown))
        }
      }

      React.useEffect(() => { void loadSessions() }, [])

      const fixSession = async (id, apply) => {
        setSessionBusy(id)
        try {
          const response = await fetch(
            '/word-shield/fix?id=' + encodeURIComponent(id) + '&apply=' + (apply ? '1' : '0'),
            { method: 'POST' },
          )
          const body = await response.json()
          if (body === null || body === undefined || body.ok !== true) {
            setSessionNote('失败：' + String(body !== null && body !== undefined && body.error ? body.error : '未知原因'))
            return
          }
          if (body.written === true) {
            setSessionNote(id + '：命中 ' + body.hits + ' 处，已写回，备份在 ' + String(body.backup))
            await loadSessions()
          } else {
            setSessionNote(id + '：命中 ' + body.hits + ' 处，未改动文件')
          }
        } catch (thrown) {
          setSessionNote('失败：' + String(thrown !== null && thrown !== undefined && thrown.message ? thrown.message : thrown))
        } finally {
          setSessionBusy('')
        }
      }

      const runProbe = async () => {
        const text = probeInput.trim()
        if (text === '') {
          setProbeNote('先贴一段文本。')
          return
        }
        setProbeBusy(true)
        setProbeHits([])
        setProbeNote('测试中，句子多的话要等一会儿…')
        try {
          const response = await fetch('/word-shield/probe', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text }),
          })
          const body = await response.json()
          if (body === null || body === undefined || body.ok !== true) {
            setProbeNote('失败：' + String(body !== null && body !== undefined && body.error ? body.error : '未知原因'))
            return
          }
          setProbeHits(Array.isArray(body.hits) ? body.hits : [])
          const tail = body.budgetHit === true ? '，请求预算用完，可能没找全' : ''
          setProbeNote('用了 ' + body.used + ' 次请求，找到 ' + (Array.isArray(body.hits) ? body.hits.length : 0) + ' 个' + tail)
        } catch (thrown) {
          setProbeNote('失败：' + String(thrown !== null && thrown !== undefined && thrown.message ? thrown.message : thrown))
        } finally {
          setProbeBusy(false)
        }
      }

      const saveProbeHits = async () => {
        if (probeHits.length === 0) return
        const next = [...entries]
        for (const word of probeHits) {
          if (next.some((entry) => entry.word === word)) continue
          next.push({ word, replace: null })
        }
        if (await persist(next)) {
          setProbeInput('')
          setProbeHits([])
          setProbeNote('已加入上面的词表')
        }
      }

      const removeProbeHit = (index) => {
        setProbeHits((old) => old.filter((_, i) => i !== index))
      }

      const persist = async (nextEntries, nextDefault, nextProtect) => {
        const list = nextEntries === undefined ? entries : nextEntries
        const rep = nextDefault === undefined ? defaultRep : nextDefault
        const guard = nextProtect === undefined ? protect : nextProtect
        const rules = serializeEntries(list)
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '')
        try {
          const response = await fetch('/word-shield/save', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              rules,
              replacement: rep === '' ? DEFAULT_REPLACEMENT : rep,
              protect: guard,
              fixSurrogates: true,
            }),
          })
          const body = await response.json()
          if (body === null || body === undefined || body.ok !== true) {
            setError(String(body !== null && body !== undefined && body.error ? body.error : '保存失败'))
            return false
          }
          setEntries(list)
          setDefaultRep(rep === '' ? DEFAULT_REPLACEMENT : rep)
          setProtect(guard)
          return true
        } catch (thrown) {
          setError(String(thrown !== null && thrown !== undefined && thrown.message ? thrown.message : thrown))
          return false
        }
      }

      const addOne = async () => {
        const word = newWord.trim()
        if (word === '') return
        if (entries.some((entry) => entry.word === word)) {
          setError('这个词已经在列表里了')
          return
        }
        const next = [...entries, { word, replace: newRep.trim() === '' ? null : newRep.trim() }]
        if (await persist(next)) {
          setNewWord('')
          setNewRep('')
          setAdding(false)
          report('已添加')
        }
      }

      const addBulk = async () => {
        const incoming = bulk
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line !== '' && !line.startsWith('#'))
        if (incoming.length === 0) return
        const next = [...entries]
        let added = 0
        for (const word of incoming) {
          if (next.some((entry) => entry.word === word)) continue
          next.push({ word, replace: null })
          added += 1
        }
        if (added === 0) {
          setError('这些都已经在列表里了')
          return
        }
        if (await persist(next)) {
          setBulk('')
          report('批量加入 ' + added + ' 个')
        }
      }

      const removeAt = async (index) => {
        const next = entries.filter((_, i) => i !== index)
        if (await persist(next)) report('已删除')
      }

      const changeReplace = async (index, text) => {
        const next = entries.map((entry, i) => (i === index ? { ...entry, replace: text.trim() === '' ? null : text.trim() } : entry))
        if (await persist(next)) report('已更新替换词')
      }

      if (!ready) {
        return h('div', { style: S.card },
          h('p', { style: S.title }, '会话防护修复'),
          h('p', { style: S.hint }, loadError === '' ? '读取中…' : loadError))
      }

      return h('div', { style: S.card },
        h('div', { style: S.row },
          h('p', { style: { ...S.title, flex: '1 1 0' } }, '会话防护修复'),
          h('button', {
            style: S.button,
            type: 'button',
            onClick: () => setShowHelp((value) => !value),
          }, showHelp ? '收起教程' : '使用教程')),
        showHelp
          ? h('div', { style: S.help },
              TUTORIAL.map((section) =>
                h('div', { key: section.title, style: S.helpSection },
                  h('p', { style: S.helpTitle }, section.title),
                  section.lines.map((line, index) => h('p', { key: section.title + '#' + index, style: S.helpLine }, line)))))
          : null,
        h('p', { style: S.hint }, '命中的词在消息发给模型之前换成替换文本。只处理文字，图片里的字不在这里。'),

        h('div', { style: S.block },
          h('label', { style: S.label }, '默认替换词（没单独指定的都用它）'),
          h('input', {
            style: S.input,
            value: defaultRep,
            spellCheck: false,
            onChange: (event) => setDefaultRep(event.target.value),
            onBlur: () => { void persist(undefined, defaultRep) },
          })),

        h('div', { style: S.block },
          adding
            ? h('div', { style: S.block },
                h('div', { style: S.row },
                  h('input', {
                    style: { ...S.input, flex: '1 1 0' },
                    placeholder: '违禁词',
                    value: newWord,
                    spellCheck: false,
                    onChange: (event) => setNewWord(event.target.value),
                  }),
                  h('input', {
                    style: { ...S.input, flex: '1 1 0' },
                    placeholder: '替换成（留空用默认）',
                    value: newRep,
                    spellCheck: false,
                    onChange: (event) => setNewRep(event.target.value),
                  })),
                h('div', { style: S.row },
                  h('button', { style: S.button, type: 'button', onClick: addOne }, '保存'),
                  h('button', {
                    style: S.buttonGhost,
                    type: 'button',
                    onClick: () => { setAdding(false); setNewWord(''); setNewRep('') },
                  }, '取消')))
            : h('button', {
                style: S.button,
                type: 'button',
                onClick: () => { setAdding(true); setError('') },
              }, '添加词语')),

        h('div', { style: S.block },
          h('label', { style: S.label }, '批量添加（每行一个，全部用默认替换词）'),
          h('textarea', {
            style: S.textarea,
            placeholder: '一行一个违禁词',
            value: bulk,
            spellCheck: false,
            onChange: (event) => setBulk(event.target.value),
          }),
          h('div', { style: S.row },
            h('button', { style: S.button, type: 'button', onClick: addBulk }, '批量加入'))),

        h('div', { style: S.block },
          h('label', { style: S.label }, '列表（' + entries.length + ' 条，违禁词不可改）'),
          entries.length === 0
            ? h('div', { style: S.empty }, '还没有词。')
            : h('div', { style: S.list },
                entries.map((entry, index) =>
                  h('div', { key: entry.word + '#' + index, style: S.item },
                    h('span', { style: S.word, title: entry.word }, entry.word),
                    h('input', {
                      style: { ...S.input, flex: '1 1 0' },
                      value: entry.replace === null ? '' : entry.replace,
                      placeholder: '默认：' + defaultRep,
                      spellCheck: false,
                      onChange: (event) => {
                        const text = event.target.value
                        setEntries((old) => old.map((item, i) => (i === index ? { ...item, replace: text === '' ? null : text } : item)))
                      },
                      onBlur: (event) => { void changeReplace(index, event.target.value) },
                    }),
                    h('button', {
                      style: S.buttonDanger,
                      type: 'button',
                      onClick: () => { void removeAt(index) },
                    }, '删除'))))),

        h('div', { style: S.block },
          h('div', { style: S.row },
            h('span', { style: S.label }, '会话修复（用当前词表洗掉某个会话历史里的词）'),
            h('button', { style: S.buttonGhost, type: 'button', onClick: () => { void loadSessions() } }, '刷新列表')),
          sessions.length === 0
            ? h('div', { style: S.empty }, sessionNote === '' ? '没有会话文件。' : sessionNote)
            : h('div', { style: S.list },
                sessions.slice(0, 20).map((item) =>
                  h('div', { key: item.id, style: S.item },
                    h('span', { style: { ...S.word, maxWidth: '38%' }, title: item.id }, (typeof item.title === 'string' && item.title !== '') ? item.title : shortId(item.id)),
                    h('span', { style: S.hint }, Math.round(item.bytes / 1024) + 'KB'),
                    item.live ? h('span', { style: S.hint }, '运行中') : null,
                    h('span', { style: { flex: '1 1 0' } }),
                    h('button', {
                      style: S.buttonGhost,
                      type: 'button',
                      disabled: item.live || sessionBusy === item.id,
                      onClick: () => { void fixSession(item.id, false) },
                    }, '检查'),
                    h('button', {
                      style: S.button,
                      type: 'button',
                      disabled: item.live || sessionBusy === item.id,
                      onClick: () => { void fixSession(item.id, true) },
                    }, '修复')))),
          sessionNote === '' ? null : h('div', { style: S.status }, sessionNote)),

        h('label', { style: { ...S.row, cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: protect,
            onChange: (event) => { void persist(undefined, undefined, event.target.checked) },
          }),
          h('span', { style: S.label }, '保护：词表编码存储，并拒绝读取配置文件')),

        h('div', { style: S.block },
          h('span', { style: S.label }, '探测器：贴一段长文本，自动找出会让模型拒答的片段'),
          h('textarea', {
            style: { ...S.textarea, minHeight: '120px' },
            placeholder: '把怀疑含违禁词的长文本贴这里',
            value: probeInput,
            spellCheck: false,
            onChange: (event) => setProbeInput(event.target.value),
          }),
          h('div', { style: S.row },
            h('button', {
              style: S.button,
              type: 'button',
              disabled: probeBusy,
              onClick: () => { void runProbe() },
            }, probeBusy ? '测试中…' : '开始自动测试'),
            probeNote === '' ? null : h('span', { style: S.status }, probeNote)),
          probeHits.length === 0
            ? null
            : h('div', { style: S.block },
                h('span', { style: S.label }, '发现 ' + probeHits.length + ' 个片段（确认后保存）'),
                h('div', { style: S.list },
                  probeHits.map((word, index) =>
                    h('div', { key: word + '#' + index, style: S.item },
                      h('span', { style: { ...S.word, flex: '1 1 0', maxWidth: 'none' } }, word),
                      h('button', { style: S.buttonDanger, type: 'button', onClick: () => removeProbeHit(index) }, '移除')))),
                h('div', { style: S.row },
                  h('button', { style: S.button, type: 'button', onClick: () => { void saveProbeHits() } }, '保存到词表')))),

        h('div', { style: S.row },
          status === '' ? null : h('span', { style: S.status }, status),
          error === '' ? null : h('span', { style: S.error }, error)),

        h('p', { style: S.disclaimer },
          '免责声明：本插件是本地运行的第三方工具，按现状提供，不提供任何保证。只做字面与正则匹配，图片、语音、模型改写、以及更底层的构造都能绕过它；base64 是编码不是加密；洗会话会直接修改会话日志文件，虽会先备份，仍请自行确认后再动手；探测器会真实调用模型并消耗 token，频繁调用可能触发账号侧风控。使用造成的会话损坏、数据丢失、账号受限等后果，由使用者自行承担。'))

    }

    return {
      inject: ['slots'],
      apply(ctx) {
        function Section() {
          return h(ShieldSection)
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: 'word-shield', order: 60, label: () => '会话防护修复' },
            Section,
          ),
        )
      },
    }
  },
})
