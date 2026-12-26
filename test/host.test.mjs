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

async function writeSession({ id = SESSION_ID, cwd = CWD, eventList = events, frames = 3, headerOverrides = {} } = {}) {
  const project = manager.__test__.projectKey(cwd)
  const dir = path.join(home, 'sessions', project, manager.__test__.encodeSegment(id))
  await fsp.mkdir(dir, { recursive: true })
  const log = path.join(dir, 'session.v4.jsonl.zstd')
  const headerLine = JSON.stringify({ ...header, ...(id === SESSION_ID ? {} : { id }), ...headerOverrides })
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

test('Host fence accepts loopback and rejects prefixed attacker domains', () => {
  const allowed = manager.__test__.hostAllowed
  assert.equal(allowed('127.0.0.1', '127.0.0.1'), true)
  assert.equal(allowed('127.0.0.1:8127', '127.0.0.1'), true)
  assert.equal(allowed('localhost:8127', '127.0.0.1'), true)
  assert.equal(allowed('[::1]:8127', '127.0.0.1'), true)
  // A DNS-rebinding domain may legally begin with 127; only a full dotted
  // loopback quad is an address. A userinfo-shaped authority must not smuggle
  // a loopback host either.
  assert.equal(allowed('127.attacker.example', '127.0.0.1'), false)
  assert.equal(allowed('127.0.0.1.attacker.example', '127.0.0.1'), false)
  assert.equal(allowed('evil.example', '127.0.0.1'), false)
  assert.equal(allowed('evil.example@127.0.0.1', '127.0.0.1'), false)
  assert.equal(allowed('127.0.0.1:99999', '127.0.0.1'), false)
  assert.equal(allowed('127.0.0.1', '127.0.0.1'), true)
})

test('fork inherited cut tracks the tagged marker, not an ancestor resume marker', () => {
  const cut = manager.__test__.inheritedCut
  const events = [
    { type: 'turn/start', data: { turn: 0 } },
    { type: 'session/end-seed', data: {} },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'session/end-seed', data: { inherited: true } },
    { type: 'turn/start', data: { turn: 2 } },
  ]
  assert.equal(cut(events, 0, true), 3)
  assert.equal(cut(events, 0, false), 0)
  assert.equal(cut([], 7, true), 7)
  // The final inherited marker wins if a copied ancestor also had one.
  assert.equal(cut([
    { type: 'session/end-seed', data: { inherited: true } },
    { type: 'session/end-seed', data: { inherited: true } },
  ], 0, true), 1)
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

  // The rebuilt projection must not point one seq past the last folded event:
  // a cache cursor at finalEvents.length would skip the next appended event.
  const cache = JSON.parse(await fsp.readFile(
    path.join(home, 'storages', 'session_projcache', 'sessions', `${SESSION_ID}.json`),
    'utf8',
  ))
  assert.equal(cache.record.rows.sessionListMetadata.seq, 3)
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


test('turn renumbering never rewrites arbitrary tool payload keys named turn', async () => {
  const id = 'session-toolmeta-0001'
  const eventList = [
    { seq: 0, time: 1765000001000, type: 'turn/start', data: { turn: 0 } },
    { seq: 1, time: 1765000002000, type: 'user/message', data: { turn: 0, content: [{ type: 'text', text: '第一轮的问题' }] } },
    { seq: 2, time: 1765000003000, type: 'assistant/message', data: { turn: 0, content: [{ type: 'text', text: '第一轮的回答' }] } },
    { seq: 3, time: 1765000004000, type: 'turn/end', data: { turn: 0 } },
    { seq: 4, time: 1765000005000, type: 'turn/start', data: { turn: 1 } },
    { seq: 5, time: 1765000006000, type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: '删掉的问题' }] } },
    { seq: 6, time: 1765000007000, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: '删掉的回答' }] } },
    { seq: 7, time: 1765000008000, type: 'turn/end', data: { turn: 1 } },
    { seq: 8, time: 1765000009000, type: 'turn/start', data: { turn: 2 } },
    { seq: 9, time: 1765000010000, type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: '保留的问题' }] } },
    { seq: 10, time: 1765000011000, type: 'tool/call', data: { turn: 2, name: 'demo', callId: 'c1', arguments: '{}' } },
    { seq: 11, time: 1765000012000, type: 'tool/result', data: { turn: 2, callId: 'c1', content: 'ok', meta: { turn: 2, turnNumber: 2, nested: { turn: 2 } } } },
    { seq: 12, time: 1765000013000, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: '保留的回答' }] } },
    { seq: 13, time: 1765000014000, type: 'turn/end', data: { turn: 2 } },
  ]
  await writeSession({ id, eventList })
  await manager.__test__.deleteMessages({}, id, [1])
  const log = await manager.__test__.readSessionLog(id)
  const result = log.events.find((event) => event.type === 'tool/result')
  assert.equal(result.data.turn, 1, 'structural turn is renumbered')
  assert.deepEqual(result.data.meta, { turn: 2, turnNumber: 2, nested: { turn: 2 } }, 'opaque tool meta is untouched')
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

test('deleting an inherited fork turn rebinds the live Session with its marker index', async () => {
  const id = 'session-fork-0001'
  const forkEvents = [
    { seq: 0, time: 1765000020000, type: 'turn/start', data: { turn: 0 } },
    { seq: 1, time: 1765000020100, type: 'user/message', data: { turn: 0, content: [{ type: 'text', text: '父会话问题' }] } },
    { seq: 2, time: 1765000020200, type: 'assistant/message', data: { turn: 0, content: [{ type: 'text', text: '父会话回答' }] } },
    { seq: 3, time: 1765000020300, type: 'turn/end', data: { turn: 0 } },
    { seq: 4, time: 1765000020400, type: 'session/end-seed', data: {} },
    { seq: 5, time: 1765000020500, type: 'turn/start', data: { turn: 1 } },
    { seq: 6, time: 1765000020600, type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: 'fork 后问题' }] } },
    { seq: 7, time: 1765000020700, type: 'assistant/message', data: { turn: 1, content: [{ type: 'text', text: 'fork 后回答' }] } },
    { seq: 8, time: 1765000020800, type: 'turn/end', data: { turn: 1 } },
    { seq: 9, time: 1765000020900, type: 'session/end-seed', data: { inherited: true } },
    { seq: 10, time: 1765000021000, type: 'turn/start', data: { turn: 2 } },
    { seq: 11, time: 1765000021100, type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: 'fork 第二轮问题' }] } },
    { seq: 12, time: 1765000021200, type: 'assistant/message', data: { turn: 2, content: [{ type: 'text', text: 'fork 第二轮回答' }] } },
    { seq: 13, time: 1765000021300, type: 'turn/end', data: { turn: 2 } },
  ]
  await writeSession({ id, eventList: forkEvents, headerOverrides: { isSeeded: true } })

  const cuts = []
  const fakeAgent = { phase: { kind: 'idle', lastTurn: 2 }, requestHeaderLogged: true }
  const fakeSession = {
    header: { ...header, id, isSeeded: true },
    inheritedEventCount: 9,
    surface: { contentGeneration: 1 },
    surfaceManager: { projections: [] },
    // The live Session kept a header fold from before the deleted turn.
    headerFold: { config: { provider: 'mock', model: 'mock' } },
    headerFoldSeq: 14,
    requestHeader() { return this.headerFold },
  }
  fakeSession.constructor = class {
    static create(_id, seed, sessionHeader, inheritedEventCount) {
      cuts.push(inheritedEventCount)
      return {
        log: seed,
        header: sessionHeader,
        inheritedEventCount,
        surfaceManager: { projections: [] },
        surface: { contentGeneration: 1 },
        firstLiveSeq: seed.length,
        firstLifecycleSeq: inheritedEventCount,
        headerFold: undefined,
        headerFoldSeq: 0,
        contextFold: undefined,
        contextFoldSeq: 0,
        toolHistoryProjection: undefined,
        toolHistorySeq: 0,
      }
    }
  }
  const ctx = {
    get: (key) => {
      if (key === 'sessions') return { get: () => fakeSession, flush: async () => {} }
      if (key === 'agents') return { get: () => fakeAgent }
      return undefined
    },
    emit() {},
  }

  await manager.__test__.deleteMessages(ctx, id, [0])
  // Parent turn 0 disappears; the ordinary marker stays and the tagged
  // marker moves from index 9 to 5.
  assert.deepEqual(cuts, [5])
  assert.equal(fakeSession.inheritedEventCount, 5)
  assert.equal(manager.__test__.inheritedCut(fakeSession.log, 0, true), 5)
  // The rebuilt log has no request/header event, so the stale fold must not
  // survive. The loop's logged-header flag has to drop with it or the next
  // turn calls requestProposal(undefined) and crashes on adapterDefaults.
  assert.equal(fakeSession.headerFold, undefined)
  assert.equal(fakeSession.headerFoldSeq, 0)
  assert.equal(fakeAgent.requestHeaderLogged, false)
})


test('LAN and reverse-proxy requests require DSH Connection admission', async () => {
  const invoke = async (host, extraHeaders = {}, rejection, remoteAddress = '127.0.0.1') => {
    const registered = []
    const ctx = {
      effect: (callback) => callback(),
      get: (key) => {
        if (key === 'webServer') {
          return {
            host: '127.0.0.1',
            register: (route) => {
              registered.push(route)
              return () => {}
            },
          }
        }
        if (key === 'connection' && rejection !== 'absent') {
          return { requestRejection: () => rejection }
        }
        return undefined
      },
      emit() {},
    }
    manager.apply(ctx)
    const response = {
      status: 0,
      body: '',
      writeHead(status) { this.status = status },
      end(body) { this.body = String(body ?? '') },
    }
    await registered[0].handler(
      {
        method: 'GET',
        url: '/__dsh-session-manager/list',
        headers: { host, ...extraHeaders },
        socket: { remoteAddress },
      },
      response,
    )
    return { status: response.status, body: response.body }
  }

  // Loopback without forwarding headers keeps the local no-cookie fast path.
  assert.equal((await invoke('127.0.0.1:8127', {}, 'absent')).status, 200)
  // A remote socket must never borrow that fast path by forging Host.
  assert.equal((await invoke('127.0.0.1:8127', {}, 403, '192.168.1.9')).status, 403)
  assert.equal((await invoke('127.0.0.1:8127', {}, undefined, '192.168.1.9')).status, 200)
  // A real proxy hop arrives over loopback but carries forwarded headers;
  // it must not inherit the local no-cookie fast path.
  assert.equal((await invoke('127.0.0.1:8127', { 'x-forwarded-host': 'dsh.example.com' }, 'absent')).status, 403)
  // LAN / proxy host + authenticated DSH session.
  assert.equal((await invoke('dsh.example.com', {}, undefined)).status, 200)
  assert.equal((await invoke('192.168.1.5:8127', {}, undefined)).status, 200)
  // No cookie or a rejected Host/Origin never reaches the plugin.
  assert.equal((await invoke('192.168.1.5:8127', {}, 401)).status, 401)
  assert.equal((await invoke('evil.example', {}, 403)).status, 403)
  // A malformed Connection service must fail closed.
  const missing = await invoke('192.168.1.5:8127', {}, 'absent')
  assert.equal(missing.status, 403)
  assert.match(missing.body, /非可信/)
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

test('renaming the session after a delete does not block undo and the new title survives', async () => {
  const id = 'session-rename-undo-0001'
  await writeSession({ id })
  const removed = await manager.__test__.deleteMessages({ emit() {} }, id, [0])
  const afterDelete = await manager.__test__.readSessionLog(id)
  const nextSeq = afterDelete.events.length
  await writeSession({
    id,
    eventList: [
      ...afterDelete.events,
      {
        seq: nextSeq,
        time: Date.now(),
        type: 'session/title',
        data: { title: '重命名后的标题', messageSeqs: [], source: { kind: 'user' } },
      },
    ],
  })

  const result = await manager.__test__.restoreMessages({ emit() {} }, id, removed.backup)
  assert.equal(result.events, 11, 'ten restored events plus the preserved rename')
  const restored = await manager.__test__.readSessionLog(id)
  assert.deepEqual(restored.events.map((event) => event.seq), restored.events.map((_, index) => index))
  assert.equal(manager.__test__.foldTurns(restored.events).size, 2)
  const titleEvent = restored.events.findLast((event) => event.type === 'session/title')
  assert.equal(titleEvent.data.title, '重命名后的标题')
  const cache = JSON.parse(await fsp.readFile(
    path.join(home, 'storages', 'session_projcache', 'sessions', `${id}.json`),
    'utf8',
  ))
  assert.equal(cache.record.rows.title.val, '重命名后的标题')
})

test('a real message appended after a delete still refuses undo', async () => {
  const id = 'session-new-message-undo-0001'
  await writeSession({ id })
  const removed = await manager.__test__.deleteMessages({ emit() {} }, id, [0])
  const afterDelete = await manager.__test__.readSessionLog(id)
  await writeSession({
    id,
    eventList: [
      ...afterDelete.events,
      {
        seq: afterDelete.events.length,
        time: Date.now(),
        type: 'user/message',
        data: { turn: 1, content: [{ type: 'text', text: '删除之后又发的新消息' }] },
      },
    ],
  })
  await assert.rejects(
    () => manager.__test__.restoreMessages({ emit() {} }, id, removed.backup),
    /已有新消息/,
  )
  assert.equal(await fsp.stat(removed.backup).then(() => true, () => false), true, 'backup kept after a refused undo')
  const stillLive = await manager.__test__.readSessionLog(id)
  assert.equal(stillLive.events.length, 7, 'six surviving events plus the new message')
  assert.match(JSON.stringify(stillLive.events), /删除之后又发的新消息/)
})

test('restoring a trashed session emits the full SessionSummary the client needs', async () => {
  const id = 'session-trash-summary-0001'
  await writeSession({ id })
  const removed = await manager.__test__.deleteSession({ emit() {} }, id)
  const calls = []
  const summary = {
    sessionId: id,
    updatedAt: 1765000010000,
    agentAvailable: false,
    formatStatus: 'current',
    running: false,
    blank: false,
    cwd: CWD,
    projections: { kind: 'cached', values: { title: '演示对话' } },
  }
  const emitted = []
  const ctx = {
    emit: (name, payload) => emitted.push([name, payload]),
    get: (key) => (key === 'sessionController'
      ? { listState: { summarizeCold: (input) => { calls.push(input); return summary } } }
      : undefined),
  }
  await manager.__test__.restoreTrash(ctx, removed.trashId)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].header.id, id)
  assert.equal(calls[0].formatStatus, 'current')
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0][0], 'api-session/added')
  assert.deepEqual(emitted[0][1], summary)

  // Without the controller the event must still be a SessionSummary object,
  // never the bare id string that rendered an unnamed row under 未分组.
  const removedAgain = await manager.__test__.deleteSession({ emit() {} }, id)
  const fallback = []
  await manager.__test__.restoreTrash({ emit: (name, payload) => fallback.push([name, payload]) }, removedAgain.trashId)
  assert.equal(fallback.length, 1)
  assert.equal(typeof fallback[0][1], 'object')
  assert.equal(fallback[0][1].sessionId, id)
  assert.equal(fallback[0][1].projections.values.title, '演示对话')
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

/* ------------------------------------------------------------------------- *
 * 0.1.34 audit regressions.
 * ------------------------------------------------------------------------- */

const post = (url, payload) => manager.__test__.handleRoute(
  { emit() {} },
  new Request(`http://dsh.local${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-session-manager': '1' },
    body: JSON.stringify(payload),
  }),
)

test('a batch whose ids are all invalid is rejected, not reported as success', async () => {
  const response = await post('/__dsh-session-manager/delete', { ids: ['../etc', 'has space', ''] })
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.match(body.message, /合法/)

  const turns = await post('/__dsh-session-manager/messages/delete', { sessionId: SESSION_ID, turns: [-1, 'x'] })
  assert.equal(turns.status, 400)
})

test('an empty valid list still succeeds so a cleared selection is a no-op', async () => {
  const response = await post('/__dsh-session-manager/delete', { ids: [] })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.deepEqual(body.results, [])
})

test('asking for an unknown session answers 404, not 500', async () => {
  const response = await manager.__test__.handleRoute(
    { emit() {} },
    new Request('http://dsh.local/__dsh-session-manager/messages?sessionId=session-does-not-exist'),
  )
  assert.equal(response.status, 404)
  const body = await response.json()
  assert.equal(body.ok, false)
})

test('health reports version and the services this host provides', async () => {
  const response = await manager.__test__.handleRoute(
    { emit() {}, get: (key) => (key === 'webServer' ? {} : undefined) },
    new Request('http://dsh.local/__dsh-session-manager/health'),
  )
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(typeof body.version, 'string')
  assert.equal(body.services.webServer, true)
  assert.equal(body.services.sessionPersistence, false)
  assert.equal(body.ready, false)
  assert.match(body.hint, /sessionPersistence/)
})

test('a trash entry whose original directory escapes sessions is refused', async () => {
  const trashId = 'escape-test-0001'
  const dir = path.join(home, 'storages', 'session-manager', 'trash', trashId)
  await fsp.mkdir(path.join(dir, 'payload-0'), { recursive: true })
  await fsp.writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id: SESSION_ID, deletedAt: Date.now(), dirs: [{ payload: 'payload-0', original: path.join(home, 'outside') }] }),
    'utf8',
  )
  await assert.rejects(() => manager.__test__.restoreTrash({ emit() {} }, trashId), /不在 sessions 目录内/)
  assert.equal(await fsp.stat(path.join(home, 'outside')).then(() => true, () => false), false)

  // A payload name that is not one of ours is refused as well.
  await fsp.writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ id: SESSION_ID, deletedAt: Date.now(), dirs: [{ payload: '../../x', original: path.join(home, 'sessions', 'g', 's') }] }),
    'utf8',
  )
  await assert.rejects(() => manager.__test__.restoreTrash({ emit() {} }, trashId), /非法的 payload 名/)
})

test('restore refuses to overwrite an existing session directory', async () => {
  const original = await writeSession({ id: 'session-restore-exists' })
  const removed = await manager.__test__.deleteSession({ emit() {} }, 'session-restore-exists')
  assert.equal(removed.trashed, true)
  await writeSession({ id: 'session-restore-exists' })
  await assert.rejects(
    () => manager.__test__.restoreTrash({ emit() {} }, removed.trashId),
    /原目录已存在/,
  )
  assert.equal(await fsp.stat(original.dir).then(() => true, () => false), true)
})

test('a delete that fails partway rolls every moved payload back', async () => {
  const id = 'session-multidir-0001'
  const first = await writeSession({ id, cwd: '/home/user/project-a' })
  const second = await writeSession({ id, cwd: '/home/user/project-b' })
  assert.notEqual(first.dir, second.dir)

  const realRename = fsp.rename
  fsp.rename = async (from, to) => {
    if (String(to).endsWith('payload-1')) throw Object.assign(new Error('EBUSY: busy'), { code: 'EBUSY' })
    return realRename(from, to)
  }
  try {
    await assert.rejects(() => manager.__test__.deleteSession({ emit() {} }, id), /仍被占用/)
  } finally {
    fsp.rename = realRename
  }
  // Both directories are back where they were, and nothing is stranded in trash.
  assert.equal(await fsp.stat(first.dir).then(() => true, () => false), true, 'first payload rolled back')
  assert.equal(await fsp.stat(second.dir).then(() => true, () => false), true, 'second was never moved')
  const trash = await manager.__test__.listTrash()
  assert.equal(trash.some((item) => item.id === id), false, 'no half-written trash entry')
})

test('editing a non-live session never claims persistence write ownership', async () => {
  const id = 'session-idle-0001'
  await writeSession({ id })
  const opens = []
  const handle = { close: async () => {}, flush: async () => {}, append: async () => {} }
  const ctx = {
    get: (key) => {
      if (key === 'sessions') return { get: () => undefined, flush: async () => {} }
      if (key === 'agents') return { get: () => undefined }
      if (key === 'sessionPersistence') {
        return {
          tracker: { writers: new Map() },
          open: async (sessionId, mode) => {
            opens.push({ sessionId, mode })
            return handle
          },
        }
      }
      return undefined
    },
    emit() {},
  }
  const deleted = await manager.__test__.deleteMessages(ctx, id, [], [{ turn: 1, role: 'assistant' }])
  assert.ok(deleted.backup, 'delete keeps a backup')
  assert.equal(opens.length, 0, 'deleting a session that is not live must not open a write handle')
  const restored = await manager.__test__.restoreMessages(ctx, id, deleted.backup)
  assert.equal(restored.restoredFrom, path.basename(deleted.backup))
  assert.equal(opens.length, 0, 'undoing in a session that is not live must not open a write handle either')
})

test('stale message ids are rejected instead of deleting a shifted turn', async () => {
  const id = 'session-stale-0001'
  const list = [
    { seq: 0, time: 1765000101000, type: 'turn/start', data: { turn: 0 } },
    { seq: 1, time: 1765000102000, type: 'user/message', data: { turn: 0, id: 'u-turn-0', content: [{ type: 'text', text: '第一轮的问题' }] } },
    { seq: 2, time: 1765000103000, type: 'assistant/message', data: { turn: 0, message: { id: 'a-turn-0', content: [{ type: 'text', text: '第一轮的回答' }] } } },
    { seq: 3, time: 1765000104000, type: 'turn/end', data: { turn: 0 } },
    { seq: 4, time: 1765000105000, type: 'turn/start', data: { turn: 1 } },
    { seq: 5, time: 1765000106000, type: 'user/message', data: { turn: 1, id: 'u-turn-1', content: [{ type: 'text', text: '第二轮的问题' }] } },
    { seq: 6, time: 1765000107000, type: 'assistant/message', data: { turn: 1, message: { id: 'a-turn-1', content: [{ type: 'text', text: '第二轮的回答' }] } } },
    { seq: 7, time: 1765000108000, type: 'turn/end', data: { turn: 1 } },
  ]
  await writeSession({ id, eventList: list })
  const ctx = { get: () => undefined, emit() {} }
  await assert.rejects(
    () => manager.__test__.deleteMessages(ctx, id, [], [{ turn: 0, role: 'user', messageId: 'u-turn-1' }]),
    /会话内容已在别处发生变化/,
  )
  await assert.rejects(
    () => manager.__test__.deleteMessages(ctx, id, [], [{ turn: 1, role: 'assistant', messageId: 'a-turn-0' }]),
    /会话内容已在别处发生变化/,
  )
  // A fresh selection still deletes the intended message.
  const result = await manager.__test__.deleteMessages(ctx, id, [], [{ turn: 1, role: 'assistant', messageId: 'a-turn-1' }])
  assert.equal(result.removedMessages, 1)
  const after = manager.__test__.foldTurns((await manager.__test__.readSessionLog(id)).events)
  assert.equal(after.get(0).assistant.join(''), '第一轮的回答')
  assert.equal(after.get(1).assistant.join(''), '')
})

test('HTTP payload keeps the per-message id so stale selections can be detected', () => {
  const rows = manager.__test__.messagesOf({
    messages: [
      { turn: 2, role: 'user', messageId: 'u-2' },
      { turn: 2, role: 'user', messageId: 'u-2-dup' },
      { turn: 3, role: 'assistant' },
    ],
  })
  assert.deepEqual(rows, [
    { turn: 2, role: 'user', messageId: 'u-2' },
    { turn: 3, role: 'assistant' },
  ])
})
