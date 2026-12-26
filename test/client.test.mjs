/**
 * Client-half smoke test: load client.js the way the DSH client module loader
 * does, mount the Settings section through the slot registry, and render it
 * with react-dom/server. This catches syntax and render-time crashes without a
 * browser; behaviour is exercised by the host tests.
 *
 *   npm i --no-save react react-dom
 *   node --test test/client.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)

test('the client entry registers one Settings section that renders', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

  let plugin
  const window = {
    __ModuleLoader__: {
      load: (definition) => {
        plugin = definition.factory((name) => {
          if (name === 'react') return require('react')
          throw new Error(`unexpected require: ${name}`)
        })
      },
    },
  }

  // The client bundle is written for the loader's window global.
  const run = new Function('window', source)
  run(window)

  assert.ok(plugin, 'the module loader received a plugin')
  assert.deepEqual(plugin.inject, ['slots'])

  const sections = []
  const menus = []
  const ctx = {
    contextMenus: {
      register: (input) => {
        menus.push(input)
        return () => {}
      },
      notify: () => {},
    },
    effect: (callback) => {
      callback()
    },
    locale: {
      register() {},
      bind: () => (key) => key,
    },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        sections.push({ options, component })
      },
    },
  }
  plugin.apply(ctx)

  assert.equal(sections.length, 5, 'header button + two message delete buttons + inline bar + settings section')
  const panel = sections.find((section) => section.options.name === 'settings.section')
  assert.ok(panel)
  assert.equal(sections[0].options.name, 'conversation.session.header.actions')
  const headerMarkup = renderToStaticMarkup(sections[0].component({ sessionId: 'demo-session' }))
  assert.match(headerMarkup, /多选消息/)
  const names = sections.map((section) => section.options.name)
  assert.ok(!sections.some((section) => section.options.id === 'dsh-session-manager.picker'), 'no separate picker surface is registered')
  const assistantAction = sections.find((section) => section.options.id === 'dsh-session-manager.delete-assistant')
  assert.equal(assistantAction.options.name, 'conversation.chat.assistant-actions')
  const userAction = sections.find((section) => section.options.id === 'dsh-session-manager.delete-user')
  assert.equal(userAction.options.name, 'conversation.chat.user-actions')
  const deleteMarkup = renderToStaticMarkup(assistantAction.component({ sessionId: 'demo-session', messageId: 'msg-1' }))
  assert.match(deleteMarkup, /class="smx-msgdel"/)
  assert.match(deleteMarkup, /aria-label="删除这条消息"/)
  assert.ok(!names.includes('conversation.chat.user.before'))
  assert.ok(!names.includes('conversation.chat.turnTail'))
  assert.equal(panel.options.label(), '会话管理')

  assert.equal(menus.length, 2, 'session row + session header menus')
  assert.equal(menus[0].target, 'session')
  assert.equal(menus[1].target, 'sessionHeader')
  const headerItems = menus[1].resolve({ sessionId: 'demo-session' })
  assert.equal(headerItems.length, 1)
  assert.equal(headerItems[0].label, '多选消息')
  const items = menus[0].resolve({ sessionId: 'demo-session', displayTitle: 'Demo' })
  assert.equal(items.length, 3)
  assert.equal(items[0].label, '多选消息')
  assert.equal(items[1].label, '删除')
  assert.equal(items[1].danger, true)
  assert.deepEqual(items[1].icon, { key: 'workspace.delete' })
  assert.equal(items[2].label, '更多')
  assert.equal(items[2].children.length, 2)
  assert.equal(items[2].children[0].label, '导出 Markdown')
  assert.deepEqual(menus[0].resolve({}), [], 'a menu without a session id contributes nothing')

  const markup = renderToStaticMarkup(panel.component({}))
  assert.match(markup, /会话管理/)
  assert.match(markup, /所有对话/)
  assert.match(markup, /回收站/)
  assert.match(markup, /搜索标题、ID 或路径/)
  assert.ok(markup.length > 800, 'the panel renders its full shell')
})

test('DSH 0.3 cordis: optional services are read via ctx.get and late contextMenus still installs', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

  let plugin
  const window = {
    __ModuleLoader__: {
      load: (definition) => {
        plugin = definition.factory((name) => {
          if (name === 'react') return require('react')
          throw new Error(`unexpected require: ${name}`)
        })
      },
    },
  }
  new Function('window', source)(window)

  const sections = []
  const menus = []
  const provided = {
    locale: { register() {}, bind: () => (key) => key },
  }
  let pendingInject
  // Mirrors the cordis 4 context proxy: a service that was NOT declared in
  // `inject` throws on direct property access, while ctx.get() answers.
  const base = {
    effect: (callback) => callback(),
    get: (name) => provided[name],
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => {
        sections.push({ options, component })
      },
    },
    inject: (deps, callback) => {
      pendingInject = { deps, callback }
    },
  }
  const ctx = new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop === 'contextMenus' || prop === 'locale' || prop === 'sessions') {
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      }
      return undefined
    },
  })

  plugin.apply(ctx)

  assert.equal(sections.length, 5, 'panel and slots still register without direct service access')
  const panel = sections.find((section) => section.options.name === 'settings.section')
  assert.equal(panel.options.label(), '会话管理')
  assert.equal(menus.length, 0, 'contextMenus is not available yet')
  assert.ok(pendingInject, 'menu install waits on a child fiber for contextMenus')
  assert.deepEqual(pendingInject.deps, ['contextMenus'])

  const lateMenus = {
    register: (input) => {
      menus.push(input)
      return () => {}
    },
    notify: () => {},
  }
  provided.contextMenus = lateMenus
  pendingInject.callback({ get: (name) => provided[name] })
  assert.equal(menus.length, 2, 'late contextMenus registers both menus')
  assert.equal(menus[0].target, 'session')
  assert.equal(menus[1].target, 'sessionHeader')
})

test('0.1.42: turn-aware delete counts, session switch exits selection, panel refreshes the open chat', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  // Counts and the "keep at least one message" guard follow turns: a selected
  // user prompt also takes its assistant reply with it.
  assert.match(source, /function deletionSummary\(turns, selection\)/)
  assert.match(source, /summary\.remaining <= 0/)
  assert.match(source, /删除提问会连同该轮回复一起删除/)
  // Opening another conversation ends the inline selection instead of leaving
  // a stale bar that still acts on the previous conversation.
  assert.match(source, /sessionId: props\.sessionId/)
  assert.match(source, /if \(store\.sessionId !== sessionId\) store\.exit\(\)/)
  // Deleting from the Settings drawer refreshes the conversation that stays
  // open behind the dialog, and the panel copy matches what the chips mean.
  assert.equal((source.match(/onSessionChanged\(detail\.sessionId\)/g) || []).length, 2)
  assert.match(source, /onSessionChanged: \(sessionId\) =>/)
  assert.match(source, /tab === 'trash'\s*\?\s*translate\('回收站共 \{n\} 项'\)/)
  assert.match(source, /translate\('运行中'\)/)
})

test('0.1.43: editing another session from the panel keeps the open conversation on screen', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  // reloadSessionInPlace only re-opens the conversation that is actually on
  // screen; editing a non-open session from the settings drawer must not switch
  // the user away from the conversation they were reading.
  assert.match(source, /let activeSessionId/)
  assert.match(source, /activeSessionId === undefined \|\| activeSessionId === sessionId/)
  // Message components of the open conversation record which session is shown.
  assert.equal((source.match(/activeSessionId = sessionId/g) || []).length, 3)
})

test('0.1.43: delete requests carry the message ids the selection was built from', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal((source.match(/const messageId = role === 'user' \? row\?\.userMessageId : row\?\.assistantMessageId/g) || []).length, 2)
  assert.match(source, /typeof messageId === 'string' && messageId\.length > 0 \? \{ messageId \} : \{\}/)
})

test('0.1.43: "takes the reply along" copy only appears when the turn actually has a reply', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(source, /if \(turn\.assistant\) \{\s*effective\.add\(`\$\{turn\.index\}:assistant`\)\s*wholeTurn = true\s*\}/)
})

test('0.1.44: undo toasts stay reachable for the whole undo window and never cover each other', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  // Guard / error toasts must not sit exactly on top of the 5-minute undo toast.
  assert.match(source, /function undoToastVisible\(\)/)
  assert.equal((source.match(/smx-toast-stacked/g) || []).length, 4, 'three toast renderers + the CSS rule')
  assert.match(source, /\.smx-toast\.smx-toast-stacked \{ bottom: 96px; \}/)
  // The settings drawer undo toast now lives for the whole 5-minute undo window
  // and can be dismissed, matching the inline selection toast.
  assert.match(source, /toastTimer\.current = setTimeout\(\(\) => setToast\(null\), action \? UNDO_WINDOW_MS : 2600\)/)
  assert.match(source, /'aria-label': translate\('关闭'\)/)
  assert.match(source, /onClose: \(\) => setToast\(null\)/)
})

test('0.1.45: English copy covers every translated label', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const table = source.match(/const EN = \{([\s\S]*?)\n    \}/)
  assert.ok(table, 'EN dictionary is present')
  const keys = new Set([...table[1].matchAll(/^\s*'((?:[^'\\]|\\.)*)':/gm)].map((match) => match[1]))
  for (const match of source.matchAll(/translate\('((?:[^'\\]|\\.)*)'/g)) {
    assert.ok(keys.has(match[1]), `missing English translation for ${match[1]}`)
  }
  assert.match(source, /row\.workspaceTitle \|\| translate\('未分组'\)/)
  assert.match(source, /const ZH = Object\.fromEntries\(Object\.keys\(EN\)\.map\(\(key\) => \[key, key\]\)\)/)
  assert.match(source, /locale\.register\(NAMESPACE, 'zh', ZH\)/)
  assert.doesNotMatch(source, /locale\.register\(NAMESPACE, 'zh', \{\}\)/, 'empty zh dict falls through DSH zh->en fallback')
  assert.match(source, /translate\('\{n\} 轮'\)/)
  assert.match(source, /translate\('删除后 5 分钟内可撤销'\)/)
  assert.match(source, /'aria-label': translate\('关闭'\)/)
  assert.match(source, /translate\('所有对话（\{n\}）'\)/)
  assert.match(source, /translate\('回收站（\{n\}）'\)/)
})

test('0.1.45: selected-message Markdown uses the same ordinals as the drawer', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  // Real DSH logs number turns from 1, so `turn.index + 1` labelled turn 5
  // as turn 6. Count the rows in display order, exactly like TurnCard.
  assert.doesNotMatch(source, /## 第 \$\{turn\.index \+ 1\} 轮/)
  assert.match(source, /const buildMarkdown = \(\) => \{\s*const lines = \[`# \$\{detail\.title \|\| detail\.sessionId\}`, ''\]\s*let ordinal = 0\s*for \(const turn of detail\.turns\) \{\s*ordinal \+= 1/)
  assert.match(source, /## \$\{translate\('第 \{n\} 轮'\)\.replace\('\{n\}', String\(ordinal\)\)\}/)
})
