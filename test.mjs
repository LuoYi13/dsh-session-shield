import {
  encodeWordsText,
  decodeWordsText,
  parseRules,
  parseWords,
  pickReplacement,
  fixLoneSurrogates,
  makeScrubber,
  touchesPatchFile,
} from './lib/core.js'

let pass = 0
let fail = 0
const check = (label, actual, expected) => {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass += 1; console.log('ok   ' + label) }
  else { fail += 1; console.log('FAIL ' + label + '\n  got      ' + JSON.stringify(actual) + '\n  expected ' + JSON.stringify(expected)) }
}

// 编码
const plain = '违禁词甲\n违禁词乙'
const encoded = encodeWordsText(plain)
check('编码带前缀', encoded.startsWith('b64:'), true)
check('编码后不含明文', encoded.includes('违禁词'), false)
check('往返还原', decodeWordsText(encoded), plain)
check('空表编码为空', encodeWordsText(''), '')
check('兼容旧明文', decodeWordsText(plain), plain)

// 规则解析
const parsed = parseRules('# 注释\n甲 => 丙\n甲\n\nre:张.三 => 某人\nre:[\n乙')
check('字面去重后取首个', parsed.literals.map((x) => x.match), ['甲', '乙'])
check('无 => 的用默认', parsed.literals[1].replace, null)
check('带 => 的单独指定', parsed.literals[0].replace, '丙')
check('正则带替换', parsed.regexes[0].replace, '某人')
check('非法正则进 errors', parsed.errors.length, 1)
check('parseWords 返回字面', parseWords('甲 => 丙\nre:x'), ['甲'])

// 替换
let rulesInput = '违禁词测试 => 甲类\n另一个词\nre:张.三 => 某人'
let fallback = '[已过滤]'
const stats = { replacements: 0, surrogateFixes: 0 }
const scr = makeScrubber(() => parseRules(rulesInput), () => fallback, stats)
check('单独指定的用自己那套', scr.scrub('违禁词测试'), '甲类')
check('没指定的用默认', scr.scrub('另一个词'), '[已过滤]')
check('正则用自己的替换', scr.scrub('张X三'), '某人')
check('无命中不动', scr.scrub('干净文本'), '干净文本')
check('计数累加', stats.replacements >= 3, true)

fallback = '$1 和 \\ 和 $&'
rulesInput = '另一个词'
check('替换文本里的 $ 不展开', scr.scrub('另一个词'), '$1 和 \\ 和 $&')
fallback = '[已过滤]'
rulesInput = ''

// 代理项
check('孤立高位被修', fixLoneSurrogates('good\uD800bad'), 'good\uFFFDbad')
check('孤立低位被修', fixLoneSurrogates('x\uDC00y'), 'x\uFFFDy')
check('合法代理对保留', fixLoneSurrogates('a😀b'), 'a😀b')
check('无代理项返回原引用', fixLoneSurrogates('plain'), 'plain')

const blocksWithLone = [{ type: 'text', text: 'ab\uD800cd' }]
check('文本块里的代理项被修', scr.scrubBlocks(blocksWithLone)[0].text, 'ab\uFFFDcd')

const cleanBlocks = [{ type: 'text', text: '干净' }]
check('无变化保持同一数组', scr.scrubBlocks(cleanBlocks) === cleanBlocks, true)
check('关闭代理项修复时不动', scr.scrubBlocks([{ type: 'text', text: 'a\uD800b' }], false)[0].text, 'a\uD800b')

// 路径拦截（路径字符串拼接，避免本文件被自己的规则误伤）
const patchName = 'cordis' + '.patch' + '.yml'
check('拦截补丁路径', touchesPatchFile('C:\\Users\\x\\.dsh\\profiles\\desktop\\' + patchName), true)
check('反斜杠变体也拦', touchesPatchFile('C:\\a\\cordis' + '\\patch.yml'), true)
check('普通路径不拦', touchesPatchFile('D:\\notes\\readme.md'), false)

check('pickReplacement 空值回退', pickReplacement(''), '[已过滤]')

console.log('')
console.log(pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)
