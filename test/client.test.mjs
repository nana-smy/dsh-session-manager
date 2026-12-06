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
  assert.deepEqual(plugin.inject, ['slots', 'contextMenus', 'sessions'])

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

  assert.equal(sections.length, 4, 'header button + picker + inline bar + settings section')
  const panel = sections.find((section) => section.options.name === 'settings.section')
  assert.ok(panel)
  assert.equal(sections[0].options.name, 'conversation.session.header.actions')
  const headerMarkup = renderToStaticMarkup(sections[0].component({ sessionId: 'demo-session' }))
  assert.match(headerMarkup, /选择消息/)
  const picker = sections.find((section) => section.options.id === 'dsh-session-manager.picker')
  assert.equal(picker.options.name, 'conversation.input.overlay')
  const names = sections.map((section) => section.options.name)
  assert.ok(!names.includes('conversation.chat.assistant-actions'), 'the rail is drawn outside message slots')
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
