#!/usr/bin/env node
/**
 * 关掉 DSH 之后的命令行洗会话工具。
 *
 * 为什么需要它：插件界面上的「修复」会拒绝正在运行的会话，而 onebot 之类的插件
 * 会一直持有群聊会话，导致界面那条路走不通。DSH 停掉时没有进程持锁，用这个脚本直接改文件。
 *
 * 用当前词表（store.json）里的规则，不需要另外输入词。
 *
 * 用法：
 *   node tools/wash-session.mjs list                 列出会话
 *   node tools/wash-session.mjs <会话id>             检测，只统计命中，不动文件
 *   node tools/wash-session.mjs <会话id> apply       修复，先备份再写
 */
import { readStore, defaultStore, storePath } from '../lib/store.js'
import { washSessionFile, findSessionFile, listSessionFiles } from '../lib/wash.js'
import { parseRules, pickReplacement } from '../lib/core.js'

const args = process.argv.slice(2)
const command = args[0] === undefined ? '' : args[0]
const apply = args[1] === 'apply'

function loadRules() {
  const state = readStore() ?? defaultStore()
  return {
    rules: parseRules(state.rules.join('\n')),
    replacement: pickReplacement(state.replacement),
    source: storePath(),
  }
}

function printList() {
  const all = listSessionFiles()
  if (all.length === 0) {
    console.log('没有找到任何会话文件。')
    return
  }
  console.log(`共 ${all.length} 个会话文件：\n`)
  for (const item of all) {
    const kb = Math.round(item.bytes / 1024)
    const when = new Date(item.modified).toLocaleString('zh-CN', { hour12: false })
    const title = item.title === '' ? '（无标题）' : item.title
    console.log(`${title}`)
    console.log(`  ${item.id}  ${kb}KB  ${when}`)
  }
}

if (command === '' || command === 'list' || command === '--list') {
  printList()
  console.log('\n检测：node tools/wash-session.mjs <会话id>')
  console.log('修复：node tools/wash-session.mjs <会话id> apply')
  process.exit(0)
}

const { rules, replacement, source } = loadRules()
if (rules.literals.length === 0 && rules.regexes.length === 0) {
  console.error(`词表是空的，没有可洗的东西。词表文件：${source}`)
  process.exit(1)
}

const found = findSessionFile(command)
if (found === null) {
  console.error(`没找到这个会话：${command}`)
  console.error('用 node tools/wash-session.mjs list 看可用的会话 id。')
  process.exit(1)
}

try {
  const result = washSessionFile(found.file, rules, replacement, apply)
  console.log(`会话 ${command}：${result.frames} 帧，命中 ${result.hits} 处`)
  if (!apply) {
    console.log('这是检测，没有改动文件。确认后加 apply 重新跑一遍：')
    console.log(`  node tools/wash-session.mjs ${command} apply`)
  } else if (result.written) {
    console.log('已修复。备份：' + result.backup)
    console.log('重新打开 DSH，进那间会话发一句话确认。')
  } else {
    console.log('没有命中，文件未改动。')
  }
} catch (error) {
  console.error('失败：' + String(error !== null && error !== undefined && error.message ? error.message : error))
  process.exit(1)
}
