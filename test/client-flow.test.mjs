/**
 * Client interaction test: render the Settings section into a jsdom document,
 * mock the host surface, then drive load → select → confirm-batch-delete and
 * delete-message flows. Catches the wiring mistakes unit tests cannot.
 *
 *   npm i --no-save jsdom
 *   node --test test/client-flow.test.mjs
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { JSDOM } = require('jsdom')

const rows = [
  {
    id: 'session-aaa',
    title: '演示对话',
    cwd: '/home/user/demo',
    workspaceTitle: 'demo',
    updatedAt: 1765000010000,
    sizeBytes: 20480,
    archived: false,
    pinned: false,
    live: false,
    eventCount: 10,
  },
]

let dom
let container
let React
let ReactDOMClient
let act
let writes

before(async () => {
  dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://localhost:3080/',
    pretendToBeVisual: true,
  })
  global.window = dom.window
  global.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
  global.IS_REACT_ACT_ENVIRONMENT = true
  global.HTMLElement = dom.window.HTMLElement
  global.Event = dom.window.Event

  writes = []
  global.fetch = async (url, init) => {
    const target = String(url)
    const body = init && init.body ? JSON.parse(init.body) : undefined
    writes.push({ url: target, method: (init && init.method) || 'GET', body })
    if (target.includes('trash')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, items: [] }) }
    }
    if (target.includes('messages/export')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, markdown: '# 演示', filename: 'a.md' }) }
    }
    if (target.includes('messages/restore')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, restoredFrom: 'b.jsonl' }) }
    }
    if (target.includes('messages/delete')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, removedTurns: [0], backup: 'session-aaa.20261206110123.jsonl' }),
      }
    }
    if (target.includes('delete')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, results: [{ id: 'session-aaa' }], failed: 0 }) }
    }
    if (target.includes('messages')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          sessionId: 'session-aaa',
          title: '演示对话',
          totalEvents: 4,
          turns: [
            { index: 0, startedAt: 1765000001000, events: 2, toolCalls: 0, user: '第一轮的问题', assistant: '第一轮的回答' },
            { index: 1, startedAt: 1765000005000, events: 2, toolCalls: 1, user: '第二轮的问题', assistant: '第二轮的回答' },
          ],
        }),
      }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, rows }) }
  }

  React = require('react')
  ReactDOMClient = require('react-dom/client')
  act = require('react-dom/test-utils').act

  container = document.getElementById('root')
})

after(async () => {
  // Timers scheduled by the panel are cleared on unmount; give React one tick
  // to settle before the process drops the jsdom globals.
  await new Promise((resolve) => setTimeout(resolve, 50))
  dom.window.close()
})

test('loads rows, selects one, confirms and posts a batch delete', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let plugin
  const loaded = []
  global.window.__ModuleLoader__ = {
    load: (definition) => {
      plugin = definition.factory((name) => {
        if (name === 'react') return React
        throw new Error(`unexpected require: ${name}`)
      })
    },
  }
  const run = new Function('window', source)
  run(global.window)

  plugin.apply({
    effect: (callback) => callback(),
    locale: { register() {}, bind: () => (key) => key },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => loaded.push({ options, component }),
    },
  })
  const panel = loaded.find((entry) => entry.options.name === 'settings.section')
  assert.ok(panel, 'settings section registered')

  const root = ReactDOMClient.createRoot(container)
  await act(async () => {
    root.render(React.createElement(panel.component, {}))
  })
  await act(async () => {})

  assert.match(container.textContent, /演示对话/)
  assert.match(container.textContent, /共 1 个对话/)

  const check = container.querySelector('.smx-row-check')
  assert.ok(check, 'row checkbox exists')
  await act(async () => {
    check.click()
  })
  assert.match(container.textContent, /已选 1 个/)

  const deleteButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '删除')
  await act(async () => {
    deleteButton.click()
  })
  assert.match(container.textContent, /删除选中的会话？/)

  const confirmButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '移入回收站')
  await act(async () => {
    confirmButton.click()
  })
  await act(async () => {})

  const deletion = writes.find((write) => write.url.includes('/__dsh-session-manager/delete'))
  assert.ok(deletion, 'delete route called')
  assert.equal(deletion.method, 'POST')
  assert.deepEqual(deletion.body, { ids: ['session-aaa'] })
  assert.match(container.textContent, /操作完成/)

  await act(async () => {
    root.unmount()
  })
})

test('opens the turn drawer for one conversation', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let plugin
  const loaded = []
  global.window.__ModuleLoader__ = {
    load: (definition) => {
      plugin = definition.factory((name) => {
        if (name === 'react') return React
        throw new Error(`unexpected require: ${name}`)
      })
    },
  }
  const run = new Function('window', source)
  run(global.window)
  plugin.apply({
    effect: (callback) => callback(),
    locale: { register() {}, bind: () => (key) => key },
    slots: {
      inject: (name, callback) => callback(),
      register: (options, component) => loaded.push({ options, component }),
    },
  })

  const panel = loaded.find((entry) => entry.options.name === 'settings.section')
  const root = ReactDOMClient.createRoot(container)
  await act(async () => {
    root.render(React.createElement(panel.component, {}))
  })
  await act(async () => {})

  const messagesButton = [...container.querySelectorAll('button')].find((button) => button.textContent === '消息')
  await act(async () => {
    messagesButton.click()
  })
  await act(async () => {})

  assert.match(container.textContent, /第一轮的问题/)
  assert.match(container.textContent, /第二轮的回答/)
  assert.match(container.textContent, /第 1 轮/)

  // Message-level selection: four bubbles, each with its own checkbox.
  const bubbles = [...container.querySelectorAll('.smx-bubble-head input')]
  assert.equal(bubbles.length, 4)
  await act(async () => {
    bubbles[0].click()
  })
  assert.match(container.textContent, /已选 1 条/)

  const removeMessages = [...container.querySelectorAll('button')].find((button) => button.textContent === '删除消息')
  await act(async () => {
    removeMessages.click()
  })
  assert.match(container.textContent, /删除选中的消息？/)
  // Deleting a user message takes its assistant reply with it, so the dialog
  // must spell that out and count the whole turn (2 messages), not 1.
  assert.match(container.textContent, /将删除 2 条消息（删除提问会连同该轮回复一起删除）/)

  const confirm = [...container.querySelectorAll('button')].filter((button) => button.textContent === '删除').pop()
  await act(async () => {
    confirm.click()
  })
  await act(async () => {})

  const deletion = writes.find((write) => write.url.includes('messages/delete'))
  assert.deepEqual(deletion.body, { sessionId: 'session-aaa', messages: [{ turn: 0, role: 'user' }] })
  assert.match(container.textContent, /已删除 2 条消息/)

  const undo = [...container.querySelectorAll('button')].find((button) => button.textContent === '撤销')
  assert.ok(undo, 'undo button rides the toast')
  await act(async () => {
    undo.click()
  })
  await act(async () => {})
  const restore = writes.find((write) => write.url.includes('messages/restore'))
  assert.deepEqual(restore.body, { sessionId: 'session-aaa', backup: 'session-aaa.20261206110123.jsonl' })
  assert.match(container.textContent, /已撤销删除/)

  await act(async () => {
    root.unmount()
  })
})
