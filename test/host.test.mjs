/**
 * Host-half tests. They build a throwaway DSH_HOME with real zstd artifacts
 * (multi-frame, exactly like the JSONL backend writes them) and drive the same
 * functions the HTTP route calls.
 *
 *   node --test test/
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'

let home
let manager

const SESSION_ID = 'session-test-0001'
const CWD = '/home/user/demo-project'

const header = {
  type: 'session',
  version: 4,
  id: SESSION_ID,
  createdAt: 1765000000000,
  cwd: CWD,
}

const events = [
  { seq: 0, time: 1765000001000, type: 'turn/start', data: { turn: 0 } },
  { seq: 1, time: 1765000002000, type: 'user/message', data: { turn: 0, content: [{ type: 'text', text: '第一轮的问题' }] } },
  { seq: 2, time: 1765000003000, type: 'assistant/message', data: { turn: 0, content: [{ type: 'text', text: '第一轮的回答' }] } },
  { seq: 3, time: 1765000004000, type: 'turn/end', data: { turn: 0 } },
  { seq: 4, time: 1765000005000, type: 'turn/start', data: { turn: 1 } },
  { seq: 5, time: 1765000006000, type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '第二轮的问题' }] } },
  { seq: 6, time: 1765000007000, type: 'tool/call', data: { turn: 1, name: 'bash', callId: 'c1', arguments: '{"command":"ls"}' } },
  { seq: 7, time: 1765000008000, type: 'tool/result', data: { turn: 1, callId: 'c1', content: 'a.txt' } },
  { seq: 8, time: 1765000009000, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: '第二轮的回答' }] } },
  { seq: 9, time: 1765000010000, type: 'turn/end', data: { turn: 1 } },
]

function frame(lines) {
  return zstdCompressSync(Buffer.from(`${lines.join('\n')}\n`, 'utf8'))
}

async function writeSession({ id = SESSION_ID, cwd = CWD, eventList = events, frames = 3 } = {}) {
  const project = manager.__test__.projectKey(cwd)
  const dir = path.join(home, 'sessions', project, manager.__test__.encodeSegment(id))
  await fsp.mkdir(dir, { recursive: true })
  const log = path.join(dir, 'session.v4.jsonl.zstd')
  const headerLine = JSON.stringify(id === SESSION_ID ? header : { ...header, id })
  const perFrame = Math.ceil(eventList.length / frames)
  const chunks = [frame([headerLine])]
  for (let index = 0; index < eventList.length; index += perFrame) {
    chunks.push(frame(eventList.slice(index, index + perFrame).map((event) => JSON.stringify(event))))
  }
  await fsp.writeFile(log, Buffer.concat(chunks))
  const cache = path.join(home, 'storages', 'session_projcache', 'sessions')
  await fsp.mkdir(cache, { recursive: true })
  await fsp.writeFile(
    path.join(cache, `${id}.json`),
    JSON.stringify({ ver: 7, rows: { title: { seq: 9, val: '演示对话' } } }),
    'utf8',
  )
  return { dir, log }
}

before(async () => {
  home = await fsp.mkdtemp(path.join(tmpdir(), 'dsh-sm-'))
  process.env.DSH_HOME = home
  manager = await import('../index.js')
  await writeSession()
})

after(async () => {
  await fsp.rm(home, { recursive: true, force: true })
})

test('path escapes match the JSONL backend shape', () => {
  assert.equal(manager.__test__.projectKey('/home/user/demo-project'), '--home-user-demo-project--')
  assert.equal(manager.__test__.encodeSegment('session-test-0001'), 'session-test-0001')
  assert.equal(manager.__test__.encodeSegment('a/b'), 'a~002Fb')
})

test('a multi-frame log reads back in full', async () => {
  const log = await manager.__test__.readSessionLog(SESSION_ID)
  assert.equal(log.events.length, 10)
  assert.equal(log.header.id, SESSION_ID)
  assert.equal(log.compressed, true)
})

test('turns fold with tool calls accounted for', async () => {
  const log = await manager.__test__.readSessionLog(SESSION_ID)
  const turns = manager.__test__.foldTurns(log.events)
  assert.equal(turns.size, 2)
  assert.equal(turns.get(0).user.join(''), '第一轮的问题')
  assert.equal(turns.get(0).assistant.join(''), '第一轮的回答')
  assert.equal(turns.get(1).toolCalls, 1)
})

test('listing merges disk rows, projection titles and archive state', async () => {
  const ctx = {
    get: (key) => {
      if (key === 'workspaceRegistry') {
        return {
          archivedSessionIds: [SESSION_ID],
          pinnedSessionIds: [],
          list: () => [
            { id: 'ws-1', title: 'demo-project', path: CWD, sessionIds: [SESSION_ID] },
          ],
        }
      }
      return undefined
    },
  }
  const data = await manager.__test__.listSessions(ctx)
  const row = data.rows.find((item) => item.id === SESSION_ID)
  assert.ok(row, 'the on-disk session is listed')
  assert.equal(row.title, '演示对话')
  assert.equal(row.archived, true)
  assert.equal(row.workspaceTitle, 'demo-project')
  assert.ok(row.sizeBytes > 0)
})

test('message digest exposes both turns', async () => {
  const digest = await manager.__test__.messageDigest({}, SESSION_ID)
  assert.equal(digest.title, '演示对话')
  assert.equal(digest.turns.length, 2)
  assert.equal(digest.turns[1].toolCalls, 1)
  assert.match(digest.turns[0].user, /第一轮的问题/)
})

test('export renders markdown for the chosen turns', async () => {
  const data = await manager.__test__.exportMessages({}, SESSION_ID, [1])
  assert.match(data.markdown, /# 演示对话/)
  assert.match(data.markdown, /第二轮的回答/)
  assert.doesNotMatch(data.markdown, /第一轮的回答/)
})

test('deleting a turn rewrites, renumbers and keeps a backup', async () => {
  await writeSession()
  const result = await manager.__test__.deleteMessages({}, SESSION_ID, [1])
  assert.deepEqual(result.removedTurns, [1])
  assert.equal(result.remainingTurns, 1)
  assert.ok(await fsp.stat(result.backup))

  const log = await manager.__test__.readSessionLog(SESSION_ID)
  assert.equal(log.events.length, 4)
  assert.equal(log.events[0].seq, 0)
  assert.deepEqual(
    log.events.map((event) => event.seq),
    [0, 1, 2, 3],
  )
  assert.equal(log.header.id, SESSION_ID)

  const turns = manager.__test__.foldTurns(log.events)
  assert.equal(turns.size, 1)
  assert.equal(turns.get(0).assistant.join(''), '第一轮的回答')
})

test('deleting only the assistant side keeps the user bubble and turn', async () => {
  await writeSession()
  const result = await manager.__test__.deleteMessages({}, SESSION_ID, [], [{ turn: 1, role: 'assistant' }])
  assert.deepEqual(result.removedTurns, [])
  assert.equal(result.removedMessages, 1)
  assert.equal(result.remainingTurns, 2)

  const log = await manager.__test__.readSessionLog(SESSION_ID)
  const turns = manager.__test__.foldTurns(log.events)
  assert.equal(turns.size, 2)
  assert.equal(turns.get(1).user.join(''), '第二轮的问题')
  assert.equal(turns.get(1).assistant.join(''), '')
  assert.equal(turns.get(1).toolCalls, 0)
  assert.equal(log.events[0].seq, 0)
  assert.deepEqual(log.events.map((event) => event.seq), log.events.map((_, index) => index))
})

test('deleting only the user side removes the whole turn', async () => {
  await writeSession()
  const result = await manager.__test__.deleteMessages({}, SESSION_ID, [], [{ turn: 0, role: 'user' }])
  assert.deepEqual(result.removedTurns, [0])
  assert.equal(result.remainingTurns, 1)

  const log = await manager.__test__.readSessionLog(SESSION_ID)
  const turns = manager.__test__.foldTurns(log.events)
  assert.equal(turns.size, 1)
  assert.equal([...turns.values()][0].user.join(''), '第二轮的问题')
})

test('selecting both sides removes the whole turn', async () => {
  await writeSession()
  const result = await manager.__test__.deleteMessages({}, SESSION_ID, [], [
    { turn: 1, role: 'user' },
    { turn: 1, role: 'assistant' },
  ])
  assert.deepEqual(result.removedTurns, [1])
  assert.equal(result.remainingTurns, 1)
  const turns = manager.__test__.foldTurns((await manager.__test__.readSessionLog(SESSION_ID)).events)
  assert.equal(turns.size, 1)
  assert.equal(turns.get(0).assistant.join(''), '第一轮的回答')
})

test('refusing to delete every message keeps the log intact', async () => {
  await writeSession()
  await assert.rejects(
    () => manager.__test__.deleteMessages({}, SESSION_ID, [], [
      { turn: 0, role: 'user' },
      { turn: 0, role: 'assistant' },
      { turn: 1, role: 'user' },
      { turn: 1, role: 'assistant' },
    ]),
    /至少保留一条消息/,
  )
  assert.equal((await manager.__test__.readSessionLog(SESSION_ID)).events.length, events.length)
})

test('a message deletion can be undone from its backup', async () => {
  await writeSession()
  const removed = await manager.__test__.deleteMessages({}, SESSION_ID, [1])
  assert.ok(removed.backup)
  const shrunk = await manager.__test__.readSessionLog(SESSION_ID)
  assert.equal(manager.__test__.foldTurns(shrunk.events).size, 1)

  const restored = await manager.__test__.restoreMessages({ emit() {} }, SESSION_ID, removed.backup)
  assert.equal(restored.restoredFrom, removed.backup.split('/').pop())
  const back = await manager.__test__.readSessionLog(SESSION_ID)
  assert.equal(manager.__test__.foldTurns(back.events).size, 2)
  assert.equal(back.events.length, events.length)

  await assert.rejects(
    () => manager.__test__.restoreMessages({}, SESSION_ID, '../../etc/passwd'),
    /无效|不属于/,
  )
})

test('refusing to delete every turn keeps the log intact', async () => {
  await writeSession()
  const before = (await manager.__test__.readSessionLog(SESSION_ID)).events.length
  await assert.rejects(() => manager.__test__.deleteMessages({}, SESSION_ID, [0, 1]), /至少保留一轮/)
  const after = (await manager.__test__.readSessionLog(SESSION_ID)).events.length
  assert.equal(after, before)
})

test('delete moves the session into the recycle bin and restore puts it back', async () => {
  const original = await writeSession()
  const removed = await manager.__test__.deleteSession({ emit() {} }, SESSION_ID)
  assert.equal(removed.trashed, true)
  assert.equal(await fsp.stat(original.dir).then(() => true, () => false), false, 'directory moved away')

  const items = await manager.__test__.listTrash()
  const item = items.find((entry) => entry.id === SESSION_ID)
  assert.ok(item)
  assert.equal(item.title, '演示对话')

  await manager.__test__.restoreTrash({}, item.trashId)
  assert.equal(await fsp.stat(original.dir).then(() => true, () => false), true)
  const restored = await manager.__test__.readSessionLog(SESSION_ID)
  assert.equal(restored.events.length, 10)
})

test('the HTTP surface answers list and rejects unknown routes', async () => {
  const registered = []
  const ctx = {
    effect: (callback) => callback(),
    get: (key) => {
      if (key === 'webServer') {
        return {
          register: (route) => {
            registered.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
    emit() {},
  }
  manager.apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].path, '/__dsh-session-manager')

  const asJson = async (method, url, payload) => {
    const response = await manager.__test__.handleRoute(
      {} ,
      new Request(`http://dsh.local${url}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-dsh-session-manager': '1' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      }),
    )
    return { status: response.status, body: JSON.parse(await response.text()) }
  }

  const list = await asJson('GET', '/__dsh-session-manager/list')
  assert.equal(list.status, 200)
  assert.ok(list.body.rows.length >= 1)

  const missing = await asJson('GET', '/__dsh-session-manager/nope')
  assert.equal(missing.status, 404)

  const badDelete = await asJson('POST', '/__dsh-session-manager/delete', { ids: [] })
  assert.equal(badDelete.status, 200)
  assert.equal(badDelete.body.results.length, 0)
})

test('deleting turns drops delivery markers instead of leaving dangling throughSeq', async () => {
  const deliveryEvents = [
    { seq: 0, time: 1765000001000, type: 'turn/start', data: { turn: 0 } },
    { seq: 1, time: 1765000002000, type: 'user/message', data: { turn: 0, content: [{ type: 'text', text: '保留的问题' }] } },
    { seq: 2, time: 1765000002500, type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'session-delivery-0001', sessionFormatVersion: 4, throughSeq: 1 } },
    { seq: 3, time: 1765000003000, type: 'assistant/message', data: { turn: 0, content: [{ type: 'text', text: '保留的回答' }] } },
    { seq: 4, time: 1765000004000, type: 'turn/end', data: { turn: 0 } },
    { seq: 5, time: 1765000005000, type: 'turn/start', data: { turn: 1 } },
    { seq: 6, time: 1765000006000, type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '删掉的问题' }] } },
    { seq: 7, time: 1765000007000, type: 'session-log-deepseek/delivery-accepted', data: { sessionId: 'session-delivery-0001', sessionFormatVersion: 4, throughSeq: 6 } },
    { seq: 8, time: 1765000008000, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: '删掉的回答' }] } },
    { seq: 9, time: 1765000009000, type: 'turn/end', data: { turn: 1 } },
  ]
  await writeSession({ id: 'session-delivery-0001', eventList: deliveryEvents })
  await manager.__test__.deleteMessages({}, 'session-delivery-0001', [1])
  const log = await manager.__test__.readSessionLog('session-delivery-0001')
  assert.equal(log.events.some((event) => String(event.type).startsWith('session-log-deepseek/')), false)
  assert.deepEqual(log.events.map((event) => event.seq), log.events.map((_, index) => index))
})


test('a deletion backup cannot be restored after five minutes', async () => {
  const id = 'session-expiry-0001'
  await writeSession({ id })
  const removed = await manager.__test__.deleteMessages({ emit() {} }, id, [0])
  const old = new Date(Date.now() - 6 * 60 * 1000)
  await fsp.utimes(removed.backup, old, old)
  await assert.rejects(
    () => manager.__test__.restoreMessages({ emit() {} }, id, removed.backup),
    /5 分钟/,
  )
})


test('deleting a compacted message invalidates that summary; undo restores it', async () => {
  const id = 'session-compaction-0001'
  const compacted = [
    ...events,
    { seq: 10, time: 1765000011000, type: 'compaction/summary', data: { compactionId: 'c1', sourceCommandId: 'cmd-1', shadowedSeqs: [1, 2], shadowedRange: { start: 1, end: 2 }, summary: [{ type: 'text', text: '摘要里包含第一轮内容' }] } },
    { seq: 11, time: 1765000012000, type: 'user/message', sourceEventSeqs: [1, 2], surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, data: { id: 'summary-message', content: [{ type: 'text', text: '摘要里包含第一轮内容' }] } },
    { seq: 12, time: 1765000013000, type: 'command/run', data: { commandId: 'cmd-1', name: 'compact', args: '' } },
    { seq: 13, time: 1765000014000, type: 'command/done', data: { commandId: 'cmd-1', kind: 'success', text: 'Compacted', sourceEventSeq: 10 } },
  ]
  await writeSession({ id, eventList: compacted })
  const removed = await manager.__test__.deleteMessages({ emit() {} }, id, [0])
  const after = await manager.__test__.readSessionLog(id)
  assert.ok(!after.events.some((event) => event.type === 'compaction/summary'))
  assert.ok(!after.events.some((event) => event.surfaceOp?.op === 'replace'))
  assert.ok(!JSON.stringify(after.events).includes('摘要里包含第一轮内容'))
  assert.ok(!after.events.some((event) => event.type === 'command/run' || event.type === 'command/done'))
  assert.ok(!after.events.some((event) => event.data?.sourceEventSeq !== undefined))
  await manager.__test__.restoreMessages({ emit() {} }, id, removed.backup)
  const undone = await manager.__test__.readSessionLog(id)
  assert.ok(undone.events.some((event) => event.type === 'compaction/summary'))
})
