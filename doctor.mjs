#!/usr/bin/env node
/**
 * 一行命令自检：装进 profile 之后到底缺了什么。
 *
 * 在 DSH profile 目录里运行（就是含 package.json / cordis.yml 的那层）：
 *   node node_modules/dsh-session-manager/doctor.mjs
 *
 * 它只读文件、不启动宿主、不改任何配置，输出一份结论 + 缺失项 + 建议。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'

const SELF = 'dsh-session-manager'
const WEB_APP = '@deepseek-ai/dsh-web-app'

const UI_DEPS = ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-settings']

const resolvable = (base, spec) => {
  try {
    createRequire(base).resolve(`${spec}/package.json`)
    return true
  } catch {
    return false
  }
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

const exists = (file) => existsSync(file)

function dshHomeOf(cwd) {
  if (process.env.DSH_HOME) return { dir: process.env.DSH_HOME, from: 'DSH_HOME 环境变量' }
  const home = path.join(homedir(), '.dsh')
  if (exists(home)) return { dir: home, from: '默认 ~/.dsh' }
  // 允许直接在一个 profile 目录里跑：退到 profiles 的上一层
  const parent = path.dirname(cwd)
  if (path.basename(parent) === 'profiles' && exists(parent)) return { dir: path.dirname(parent), from: '从当前 profile 目录推断' }
  return { dir: home, from: '默认 ~/.dsh（不存在）' }
}

function dshVersionFrom(start) {
  let dir = start
  for (let i = 0; i < 10; i += 1) {
    const file = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
    const found = exists(file) ? readJson(file) : undefined
    if (found?.version) return found.version
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return undefined
}

function installedVersion(profileDir) {
  const file = path.join(profileDir, 'node_modules', SELF, 'package.json')
  const found = exists(file) ? readJson(file) : undefined
  return found?.version ?? undefined
}

const lines = []
const say = (text = '') => lines.push(text)
const ok = (text) => say(`  ✓ ${text}`)
const bad = (text) => say(`  ✗ ${text}`)

const cwd = process.cwd()
const home = dshHomeOf(cwd)

say(`${SELF} 自检`)
say(`  当前目录   ${cwd}`)
say(`  DSH_HOME   ${home.dir}（${home.from}）`)

const profilesRoot = path.join(home.dir, 'profiles')
const profiles = exists(profilesRoot)
  ? readdirSync(profilesRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : []
say(`  profiles   ${profiles.length > 0 ? profiles.join(', ') : '（没有找到任何 profile）'}`)
say()

if (profiles.length === 0) {
  bad('找不到 profiles 目录，说明 DSH_HOME 不对；请把 DSH_HOME 指向你实际使用的那个')
  say()
}

let anyGood = false
for (const profile of profiles) {
  const dir = path.join(profilesRoot, profile)
  const pkg = exists(path.join(dir, 'package.json')) ? readJson(path.join(dir, 'package.json')) : undefined
  const bundles = pkg?.dsh?.profile?.bundles ?? []
  const hasSelf = bundles.includes(SELF)
  const hasWebApp = bundles.includes(WEB_APP)
  const version = installedVersion(dir)

  say(`profile "${profile}"`)
  if (!hasSelf) {
    say('  · 未安装本插件')
  } else {
    say(`  · 插件版本  ${version ?? '（node_modules 里没有，装了一半？）'}`)
    ok('已写进 dsh.profile.bundles')
    if (hasWebApp) {
      ok(`bundles 含 ${WEB_APP}`)
      anyGood = true
    } else {
      bad(`bundles 缺 ${WEB_APP}：这个 profile 没有 \`webServer\` 服务，设置面板与 HTTP 路由都不会出现`)
      say('    → 这是「装了没反应」最常见的原因。用一个 web profile 装：')
      say(`      dsh plugin --profile web add <tgz 路径>`)
    }
  }
  if (hasSelf && version === undefined) {
    bad('插件目录缺失，重装一次：dsh plugin --profile ' + profile + ' add <tgz 路径>')
  }
  say()
}

// 前端包的注入目标：缺了它们，宿主端一切正常但设置里不会出现面板
say('前端依赖')
for (const dep of UI_DEPS) {
  if (resolvable(path.join(cwd, 'noop.js'), dep) || resolvable(path.join(profilesRoot, 'noop.js'), dep)) ok(dep)
  else bad(`${dep} 解析不到：客户端模块无法加载，设置 → 会话管理 可能不出现`)
}
say()

const dshVersion = dshVersionFrom(cwd) ?? dshVersionFrom(profilesRoot) ?? '未知'
say(`DSH 版本     ${dshVersion}`)
say(`Node 版本    ${process.version}`)

const nodeParts = process.versions.node.split('.').map(Number)
const zstdOk = nodeParts[0] > 22 || (nodeParts[0] === 22 && nodeParts[1] >= 15)
if (zstdOk) ok('Node 带 zstd，消息视图可用')
else bad(`Node ${process.version} 没有 zstd，消息视图会报错；需要 Node ≥ 22.15`)

say()
if (anyGood) {
  ok('至少有一个 profile 具备运行条件。重启该 profile 的宿主后，在浏览器打开 设置 → 会话管理')
  say('    仍看不到面板？先看宿主启动日志里有没有 [session-manager] 开头的行，再执行：')
  say('    curl -s http://127.0.0.1:<端口>/__dsh-session-manager/health')
} else {
  bad('没有任何 profile 同时满足「装了插件 + 有 web 端」，插件因此不会被挂载')
}

process.stdout.write(`${lines.join('\n')}\n`)
