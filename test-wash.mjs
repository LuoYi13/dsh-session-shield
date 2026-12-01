import { washSessionFile, listSessionFiles, findSessionFile } from './lib/wash.js'
import { parseRules } from './lib/core.js'
import { copyFileSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let pass = 0
let fail = 0
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass += 1; console.log('ok   ' + label) }
  else { fail += 1; console.log('FAIL ' + label + '\n  got      ' + JSON.stringify(actual) + '\n  expected ' + JSON.stringify(expected)) }
}

const all = listSessionFiles()
check('能列出会话文件', all.length > 0, true)
check('每条都有 id 和路径', all.every((item) => typeof item.id === 'string' && item.file.endsWith('session.v4.jsonl.zstd')), true)

const first = all[0]
check('按 id 找得到', findSessionFile(first.id) !== null, true)
check('找不到的返回 null', findSessionFile('session-not-exist-xxxx'), null)

const tmp = join(tmpdir(), 'wash-unit-test.zstd')
copyFileSync(first.file, tmp)

const rules = parseRules('user')
const dry = washSessionFile(tmp, rules, '[已过滤]', false)
check('干跑有命中', dry.hits > 0, true)
check('干跑不写', dry.written, false)

const applied = washSessionFile(tmp, rules, '[已过滤]', true)
check('apply 写了', applied.written, true)
check('备份存在', existsSync(applied.backup), true)

const after = washSessionFile(tmp, rules, '[已过滤]', false)
check('洗完再跑命中归零', after.hits, 0)
check('帧数保持', after.frames, applied.frames)

try { unlinkSync(tmp) } catch {}
try { unlinkSync(applied.backup) } catch {}

console.log('')
console.log(pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)
