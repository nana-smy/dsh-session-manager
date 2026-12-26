/**
 * dsh-session-manager — host half.
 *
 * The DSH sidebar only offers "archive", which hides a conversation but keeps
 * it on disk; and the session log has no message-level editing. This plugin
 * adds both, behind one same-origin HTTP surface:
 *
 *   GET  /__dsh-session-manager/list            session rows for the panel
 *   GET  /__dsh-session-manager/trash           recycle-bin entries
 *   GET  /__dsh-session-manager/messages?id=…   one session's turns
 *   POST /__dsh-session-manager/delete          { ids: [] }  → move to trash
 *   POST /__dsh-session-manager/archive         { ids: [] }
 *   POST /__dsh-session-manager/unarchive       { ids: [] }
 *   POST /__dsh-session-manager/pin             { ids: [] } / unpin
 *   POST /__dsh-session-manager/restore         { trashIds: [] }
 *   POST /__dsh-session-manager/purge           { trashIds: [] }
 *   POST /__dsh-session-manager/messages/delete { sessionId, turns: [] }
 *   POST /__dsh-session-manager/messages/export { sessionId, turns: [] }
 *
 * Session deletion is recoverable: the whole session directory is moved into
 * `<DSH_HOME>/storages/session-manager/trash/<id>/`, with a meta.json that
 * keeps everything needed to put it back (original directory, projection-cache
 * shard, owning workspace). Entries expire after 30 days.
 *
 * Message deletion rewrites the append-only log of one closed session: the
 * selected turns are dropped, remaining events are renumbered to stay
 * contiguous, the original artifact is copied to `<…>/backups/` first, and the
 * new artifact is verified by re-parsing it before it replaces the old one.
 * A session that is still live is disposed (flushed) before any rewrite, so a
 * write-behind buffer can never resurrect the deleted events.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, promises as fsp, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as zlib from 'node:zlib'

export const name = 'dsh-session-manager'
/**
 * No hard injections on purpose. `dsh plugin add` only appends a name to
 * `dsh.profile.bundles`, so which services a profile provides is not known up
 * front: without `@deepseek-ai/dsh-web-app` there is no `webServer`, and older
 * builds may name the session store differently. Declaring any of them as a
 * hard dependency leaves the whole plugin `pending`, which makes a correct
 * install look completely dead — that is the failure users report. Everything
 * is resolved at call time instead, and the missing piece is named in the log.
 */
export const inject = []

const ROUTE_PREFIX = '/__dsh-session-manager'

const WEB_APP_BUNDLE = '@deepseek-ai/dsh-web-app'

/** Keep in sync with package.json; printed at activation so a log proves mount. */
const VERSION = '0.1.45'

/** Best-effort DSH version of the host that loaded us (pnpm paths are deep). */
function dshVersion() {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.url))
    for (let i = 0; i < 16; i += 1) {
      const candidate = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
      if (existsSync(candidate)) return JSON.parse(readFileSync(candidate, 'utf8')).version ?? 'unknown'
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
  } catch { /* diagnostics only */ }
  return 'unknown'
}

/**
 * Which profile are we installed into, and what does its bundle list say?
 * `dsh plugin add` only appends a name to `dsh.profile.bundles`, so that list —
 * not module resolvability — decides whether `webServer` can ever exist: the
 * web app package is usually present in the host's own node_modules while the
 * profile still does not load it.
 */
function profileInfo() {
  const root = path.join(dshHome(), 'profiles')
  const selfDir = realDir(path.dirname(fileURLToPath(import.meta.url)))
  let names = []
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return undefined
  }
  const candidates = []
  for (const entry of names) {
    const pluginDir = path.join(root, entry, 'node_modules', name)
    if (!existsSync(path.join(pluginDir, 'package.json'))) continue
    let bundles = []
    try {
      const manifest = JSON.parse(readFileSync(path.join(root, entry, 'package.json'), 'utf8'))
      bundles = manifest?.dsh?.profile?.bundles ?? []
    } catch { /* treat as unreadable */ }
    candidates.push({ name: entry, bundles, exact: realDir(pluginDir) === selfDir })
  }
  return candidates.find((entry) => entry.exact) ?? candidates[0]
}

/** Real path, so pnpm symlinks in different profiles do not look identical. */
function realDir(target) {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

/** Which services this profile actually exposes, for the log line and /health. */
function servicesOf(ctx) {
  const keys = ['webServer', 'sessionPersistence', 'sessions', 'agents', 'workspaceRegistry', 'sessionProjections', 'tokenMeter', 'connection', 'contextMenus', 'slots']
  const found = {}
  for (const key of keys) found[key] = service(ctx, key) !== undefined
  return found
}
const MAX_BODY_BYTES = 1024 * 1024
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
/** Skip the recycle bin and wipe the artifacts outright. */
const HARD_DELETE = process.env.DSH_SESSION_MANAGER_HARD_DELETE === '1'

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@~-]{0,199}$/
const SAFE_SEGMENT = /^[A-Za-z0-9._-]$/

/* ------------------------------------------------------------------------- *
 * Small helpers.
 * ------------------------------------------------------------------------- */

const warn = (...args) => {
  try {
    console.warn('[session-manager]', ...args)
  } catch {
    /* console may be gone during shutdown */
  }
}

const textOf = (error) => (error instanceof Error ? error.message : String(error))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Resolve an optional service without hard-failing when a profile lacks it. */
function service(ctx, key) {
  try {
    const found = ctx.get?.(key)
    if (found) return found
  } catch {
    /* optional access */
  }
  try {
    return ctx[key]
  } catch {
    return undefined
  }
}

function dshHome() {
  const fromEnv = process.env.DSH_HOME
  return typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : path.join(homedir(), '.dsh')
}

const sessionsRoot = () => path.join(dshHome(), 'sessions')
const trashRoot = () => path.join(dshHome(), 'storages', 'session-manager', 'trash')
const backupRoot = () => path.join(dshHome(), 'storages', 'session-manager', 'backups')
const UNDO_WINDOW_MS = 5 * 60 * 1000
// Built from SAFE_ID so a backup written for ANY acceptable session id is also
// recognised by the pruner. A stricter pattern here silently keeps backups of
// ids containing `.`/`:`/`@`/`~` forever, while the restore path (which uses
// SAFE_ID) still accepts them.
const BACKUP_NAME = new RegExp(`^[A-Za-z0-9][A-Za-z0-9._:@~-]{0,199}\.\d{14,17}\.jsonl(\.zstd)?$`)

/**
 * One mutating transaction per session at a time. Two overlapping deletes
 * would otherwise read the same log, each rewrite a different turn number, and
 * the later write would silently undo the earlier one (DSH's persistence
 * handle also throws "Cannot read properties of null (reading 'close')").
 * Rejecting the second operation is safer than remapping its now-stale turn
 * index against the first operation's result.
 */
/** Parse a bare Host authority strictly. URL's userinfo parsing (`a@127.0.0.1`) must not smuggle a hostname. */
function hostnameFromHeader(hostHeader) {
  if (typeof hostHeader !== 'string') return undefined
  const value = hostHeader.trim()
  if (value === '' || /[\s/\\@]/.test(value)) return undefined
  let hostname
  let port
  if (value.startsWith('[')) {
    const match = /^\[([0-9A-Fa-f:.%]+)\](?::(\d{1,5}))?$/.exec(value)
    if (match === null) return undefined
    hostname = match[1]
    port = match[2]
  } else {
    const match = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(value)
    if (match === null) return undefined
    hostname = match[1]
    port = match[2]
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return undefined
  const zoneAt = hostname.indexOf('%')
  return (zoneAt === -1 ? hostname : hostname.slice(0, zoneAt)).toLowerCase()
}

/** True for a local browser authority: 127/8, localhost, or ::1. */
function isLoopbackAuthority(hostHeader) {
  const hostname = hostnameFromHeader(hostHeader)
  if (hostname === 'localhost' || hostname === '::1') return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname ?? '')
  if (ipv4 === null) return false
  const octets = ipv4.slice(1).map(Number)
  return octets.every((value) => value <= 255) && octets[0] === 127
}

/** True only for a socket address that is actually loopback. A forged Host
 * header does not make a remote LAN client local. IPv4-mapped IPv6 peer
 * addresses (`::ffff:127.0.0.1`) are unwrapped first. */
function isLoopbackSocket(address) {
  if (typeof address !== 'string') return false
  let value = address.trim().toLowerCase()
  if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length)
  if (value === '::1' || value === 'localhost') return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value)
  if (ipv4 === null) return false
  const octets = ipv4.slice(1).map(Number)
  return octets.every((part) => part <= 255) && octets[0] === 127
}

/**
 * A reverse proxy may terminate TLS and forward to this process over loopback.
 * In that case the socket is local but the caller is not, so the plugin must
 * ask DSH's own Connection service to verify its Host fence and signed session
 * cookie. This covers LAN bind addresses and proxy domains without duplicating
 * DSH's `trustedHosts` list here.
 */
function forwardedRequest(headers) {
  return ['forwarded', 'x-forwarded-host', 'x-forwarded-for', 'x-forwarded-proto', 'x-real-ip']
    .some((name) => headers?.[name] !== undefined)
}

function hostAllowed(hostHeader, bindHost) {
  const hostname = hostnameFromHeader(hostHeader)
  if (hostname === undefined) return false
  if (hostname === 'localhost' || hostname === '::1') return true
  // Match a whole dotted-quad loopback address, not a string prefix: a domain
  // like `127.attacker.example` must not pass just because it starts with 127.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname)
  if (ipv4 !== null) {
    const octets = ipv4.slice(1).map(Number)
    if (octets.every((value) => value <= 255) && octets[0] === 127) return true
  }
  const bind = String(bindHost ?? '').split('%')[0].replace(/^\[|\]$/g, '').toLowerCase()
  return bind !== '' && hostname === bind
}

const SESSION_MUTATIONS = new Map()
async function withSessionMutation(sessionId, task) {
  if (SESSION_MUTATIONS.has(sessionId)) {
    throw new Error('同一会话正在执行另一个删除或撤销操作，请稍后再试')
  }
  const token = Symbol(sessionId)
  SESSION_MUTATIONS.set(sessionId, token)
  try {
    return await task()
  } finally {
    if (SESSION_MUTATIONS.get(sessionId) === token) SESSION_MUTATIONS.delete(sessionId)
  }
}

/**
 * Delete backups that are past the five minute undo window. The restore route
 * also checks the file's age, so a slow cleanup tick can never resurrect a
 * message after the deadline.
 */
async function pruneExpiredBackups(now = Date.now()) {
  let entries
  try {
    entries = await fsp.readdir(backupRoot())
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
  let removed = 0
  for (const name of entries) {
    const isUndoMeta = name.endsWith('.undo.json')
    const backupName = isUndoMeta ? name.slice(0, -'.undo.json'.length) : name
    if (!BACKUP_NAME.test(backupName)) continue
    const file = path.join(backupRoot(), name)
    let stat
    try {
      stat = await fsp.stat(file)
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    if (now - stat.mtimeMs <= UNDO_WINDOW_MS) continue
    await fsp.unlink(file).catch((error) => {
      if (error?.code !== 'ENOENT') throw error
    })
    removed += 1
  }
  return removed
}
const projCacheDir = () => path.join(dshHome(), 'storages', 'session_projcache', 'sessions')

/* ------------------------------------------------------------------------- *
 * Path escapes, mirrored from @deepseek-ai/dsh-session-persistence-jsonl.
 * `projectKey()` builds the cwd group directory, `encodeSegment()` the session
 * directory. Keeping the mirror means we can find an artifact even when the
 * persistence service cannot answer.
 * ------------------------------------------------------------------------- */

function encodeSegment(raw) {
  if (raw.length === 0) throw new Error('cannot encode an empty path segment')
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && SAFE_SEGMENT.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i += 1) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && SAFE_SEGMENT.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/* ------------------------------------------------------------------------- *
 * Session artifacts.
 * ------------------------------------------------------------------------- */

const isDirectory = async (candidate) => {
  try {
    return (await fsp.stat(candidate)).isDirectory()
  } catch {
    return false
  }
}

/** Every directory that may hold this session, without trusting one layout. */
async function locateSessionDirs(ctx, sessionId) {
  const root = sessionsRoot()
  const found = new Set()
  const persistence = ctx === undefined ? undefined : service(ctx, 'sessionPersistence')
  if (persistence && typeof persistence.stat === 'function') {
    try {
      const snapshot = await persistence.stat(sessionId)
      const cwd = snapshot?.header?.cwd ?? snapshot?.meta?.cwd
      if (typeof cwd === 'string' && cwd.length > 0) {
        const exact = path.join(root, projectKey(cwd), encodeSegment(sessionId))
        if (await isDirectory(exact)) found.add(exact)
      }
    } catch {
      /* the scan below is the fallback */
    }
  }
  let groups = []
  try {
    groups = await fsp.readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code !== 'ENOENT') warn('readdir sessions failed', textOf(error))
    return [...found]
  }
  const escaped = encodeSegment(sessionId)
  for (const group of groups) {
    if (!group.isDirectory()) continue
    for (const candidate of new Set([escaped, sessionId])) {
      const dir = path.join(root, group.name, candidate)
      if (await isDirectory(dir)) found.add(dir)
    }
  }
  return [...found]
}

/** One pass over the sessions root: session id → its directory. */
async function indexSessionDirs() {
  const map = new Map()
  let groups = []
  try {
    groups = await fsp.readdir(sessionsRoot(), { withFileTypes: true })
  } catch {
    return map
  }
  for (const group of groups) {
    if (!group.isDirectory()) continue
    let entries = []
    try {
      entries = await fsp.readdir(path.join(sessionsRoot(), group.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const full = path.join(sessionsRoot(), group.name, entry.name)
      if (!map.has(entry.name)) map.set(entry.name, full)
    }
  }
  return map
}

const isLogName = (fileName) => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(fileName)

function logGeneration(fileName) {
  const match = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/.exec(fileName)
  const version = match?.[1]
  return version === undefined ? 0 : Number(version)
}

/** The newest log artifact inside one session directory. */
async function findLogIn(dir) {
  let entries = []
  try {
    entries = await fsp.readdir(dir)
  } catch {
    return undefined
  }
  const candidates = entries
    .filter(isLogName)
    .map((fileName) => ({ fileName, generation: logGeneration(fileName) }))
    .sort((left, right) => right.generation - left.generation)
  return candidates.length > 0 ? path.join(dir, candidates[0].fileName) : undefined
}

async function findSessionLog(sessionId) {
  for (const dir of await locateSessionDirs(undefined, sessionId)) {
    const log = await findLogIn(dir)
    if (log !== undefined) return { dir, log }
  }
  return undefined
}

/** Split a concatenated zstd stream into frames (DSH appends one frame per batch). */
function splitZstdFrames(buffer) {
  const frames = []
  let start = -1
  for (let i = 0; i + 4 <= buffer.length; i += 1) {
    if (
      buffer[i] === ZSTD_MAGIC[0] &&
      buffer[i + 1] === ZSTD_MAGIC[1] &&
      buffer[i + 2] === ZSTD_MAGIC[2] &&
      buffer[i + 3] === ZSTD_MAGIC[3]
    ) {
      if (start >= 0) frames.push(buffer.subarray(start, i))
      start = i
      i += 3
    }
  }
  if (start >= 0) frames.push(buffer.subarray(start))
  return frames
}

/** Decode one log artifact; multi-frame zstd is the normal case, not an edge. */
function decompressFrame(buffer) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('当前 Node 运行时不支持 zstd，无法读写会话日志')
  }
  return zlib.zstdDecompressSync(buffer).toString('utf8')
}

function decodeLogBuffer(buffer, compressed) {
  if (!compressed) return buffer.toString('utf8')
  // `zstdDecompressSync` stops after the first frame and DSH appends one frame
  // per flush, so a whole-buffer decompress silently drops every event after
  // the first batch. Split first, always.
  const frames = splitZstdFrames(buffer)
  if (frames.length > 1) return frames.map(decompressFrame).join('')
  return decompressFrame(buffer)
}

/** Read + parse one session log. The header line is kept verbatim. */
async function readSessionLog(sessionId) {
  const found = await findSessionLog(sessionId)
  if (found === undefined) throw new Error('找不到这个会话的日志文件')
  const buffer = await fsp.readFile(found.log)
  const compressed = found.log.endsWith('.zstd')
  const plaintext = decodeLogBuffer(buffer, compressed)
  const lines = plaintext.split('\n').filter((line) => line.trim().length > 0)
  if (lines.length === 0) throw new Error('会话日志是空的')
  const header = JSON.parse(lines[0])
  const events = []
  for (let i = 1; i < lines.length; i += 1) {
    try {
      events.push(JSON.parse(lines[i]))
    } catch {
      /* a torn tail fragment is the documented crash shape: drop it */
    }
  }
  return { ...found, compressed, headerLine: lines[0], header, events }
}

/* ------------------------------------------------------------------------- *
 * Projection cache (title / turn outline / last activity).
 * ------------------------------------------------------------------------- */

function rowValue(row) {
  if (row === null || typeof row !== 'object') return row
  if ('val' in row) return row.val
  if ('value' in row) return row.value
  return row
}

async function readProjection(sessionId) {
  for (const fileName of new Set([`${sessionId}.json`, `${encodeSegment(sessionId)}.json`])) {
    try {
      const parsed = JSON.parse(await fsp.readFile(path.join(projCacheDir(), fileName), 'utf8'))
      if (parsed === null || typeof parsed !== 'object') continue
      const rows = parsed.rows ?? parsed.record?.rows ?? {}
      const title = rowValue(rows.title)
      return {
        raw: parsed,
        title: typeof title === 'string' && title.trim() ? title.trim() : undefined,
        lastPromptAt: rowValue(rows.sessionListMetadata)?.lastPromptAt,
        stats: rowValue(rows.sessionStats),
        turnOutline: rowValue(rows.turnOutline),
      }
    } catch {
      /* try the next name */
    }
  }
  return undefined
}

/**
 * DSH's list/title projection cache is deleted together with the rewritten
 * session. Missing cells fold lazily from events for a live session, but the
 * cached list reader then has no title and falls back to the workspace name
 * ("demo") until another turn regenerates it. Keep a minimal title-only record
 * so deleting a message does not visibly rename the conversation.
 */
function isHumanUserEvent(event) {
  if (event?.type !== 'user/message') return false
  if (event?.data?.source?.kind === 'user') return true
  const content = event?.data?.content
  const text = Array.isArray(content) ? content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('') : ''
  return !text.trimStart().startsWith('<system-reminder')
}

function inheritedCut(events, fallback = 0, isSeeded = false) {
  // Normal sessions also carry an untagged `session/end-seed` marker, and a
  // fork's copied parent prefix can contain one or more of those. Only the
  // LAST marker tagged `inherited: true` is the fork's cut; DSH validates that
  // the inherited count names the final inherited marker. Taking the first
  // marker would lock onto an ancestor's ordinary resume marker instead.
  if (isSeeded !== true) return 0
  let cut = -1
  for (const [index, event] of events.entries()) {
    if (event?.type === 'session/end-seed' && event?.data?.inherited === true) cut = index
  }
  if (cut >= 0) return cut
  return Number.isSafeInteger(fallback) && fallback >= 0 ? fallback : 0
}

async function writeTitleProjection(sessionId, title, seq, header, inheritedEventCount = 0, lastPromptAt) {
  const cleanTitle = typeof title === 'string' ? title.trim() : ''
  const promptTime = Number.isSafeInteger(lastPromptAt) ? lastPromptAt : undefined
  if (cleanTitle === '' && promptTime === undefined) return
  const identity = {
    formatVersion: Number.isSafeInteger(header?.version) ? header.version : 4,
    createdAt: Number.isSafeInteger(header?.createdAt) ? header.createdAt : 0,
    cwd: typeof header?.cwd === 'string' ? header.cwd : '',
    isSeeded: header?.isSeeded === true,
    inheritedEventCount: Number.isSafeInteger(inheritedEventCount) && inheritedEventCount >= 0 ? inheritedEventCount : 0,
  }
  const rowSeq = Number.isSafeInteger(seq) ? seq : 0
  const rows = {}
  if (cleanTitle !== '') rows.title = { ver: 1, seq: rowSeq, val: cleanTitle }
  // The sidebar sorts and labels rows from this projection, independently of
  // the title. A title-only cache kept the name but made the conversation fall
  // back to its creation time after a delete. Rebuild the tiny metadata row too.
  if (promptTime !== undefined) {
    rows.sessionListMetadata = { ver: 1, seq: rowSeq, val: { blank: false, lastPromptAt: promptTime } }
  }
  const record = {
    version: 7,
    record: { identity, rows },
  }
  await fsp.mkdir(projCacheDir(), { recursive: true }).catch(() => undefined)
  await fsp
    .writeFile(path.join(projCacheDir(), `${sessionId}.json`), JSON.stringify(record), 'utf8')
    .catch(() => undefined)
}

async function removeProjection(sessionId) {
  for (const fileName of new Set([`${sessionId}.json`, `${encodeSegment(sessionId)}.json`])) {
    try {
      await fsp.rm(path.join(projCacheDir(), fileName), { force: true })
    } catch {
      /* a stale cache row refolds from the log */
    }
  }
}

/* ------------------------------------------------------------------------- *
 * Session listing.
 * ------------------------------------------------------------------------- */

function headerFacts(row) {
  if (row === null || typeof row !== 'object') return undefined
  const nested = row.header ?? row.meta
  const source = nested && typeof nested === 'object' ? nested : row
  if (typeof source.id !== 'string') return undefined
  return {
    id: source.id,
    cwd: typeof source.cwd === 'string' ? source.cwd : undefined,
    createdAt: typeof source.createdAt === 'number' ? source.createdAt : undefined,
    eventCount: typeof row.eventCount === 'number' ? row.eventCount : undefined,
    sizeBytes: typeof row.sizeBytes === 'number' ? row.sizeBytes : undefined,
  }
}

async function listSessions(ctx) {
  const persistence = service(ctx, 'sessionPersistence')
  const registry = service(ctx, 'workspaceRegistry')
  const store = service(ctx, 'sessions')

  let listed = []
  try {
    listed = (await persistence?.list?.()) ?? []
  } catch (error) {
    warn('sessionPersistence.list failed', textOf(error))
  }

  const archived = new Set()
  try {
    for (const id of registry?.archivedSessionIds ?? []) archived.add(id)
  } catch {
    /* older core: no archive set */
  }
  const pinned = new Set()
  try {
    for (const id of registry?.pinnedSessionIds ?? []) pinned.add(id)
  } catch {
    /* older core: no pin set */
  }

  const workspaceOf = new Map()
  try {
    for (const workspace of registry?.list?.() ?? []) {
      for (const id of workspace.sessionIds ?? []) {
        if (!workspaceOf.has(id)) {
          workspaceOf.set(id, { id: workspace.id, title: workspace.title, path: workspace.path })
        }
      }
    }
  } catch {
    /* the panel still works with ungrouped sessions */
  }

  const dirs = await indexSessionDirs()
  const state = { archived, pinned, workspaceOf, store }

  const rows = []
  const seen = new Set()
  for (const row of listed) {
    const fact = headerFacts(row)
    if (fact === undefined || seen.has(fact.id)) continue
    seen.add(fact.id)
    rows.push(await buildRow(fact, dirs.get(fact.id), state))
  }
  for (const [id, dir] of dirs) {
    if (seen.has(id)) continue
    seen.add(id)
    rows.push(await buildRow({ id }, dir, state))
  }

  rows.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.title.localeCompare(right.title))
  return { rows, trashCount: (await listTrash()).length }
}

async function buildRow(fact, dir, state) {
  const projection = await readProjection(fact.id)
  let sizeBytes = fact.sizeBytes
  let updatedAt
  let logPath
  if (dir !== undefined) {
    logPath = await findLogIn(dir)
    if (logPath !== undefined) {
      try {
        const info = await fsp.stat(logPath)
        sizeBytes = sizeBytes ?? info.size
        updatedAt = info.mtimeMs
      } catch {
        /* size stays unknown */
      }
    }
  }
  if (updatedAt === undefined && typeof projection?.lastPromptAt === 'number') {
    updatedAt = projection.lastPromptAt
  }
  const workspace = state.workspaceOf.get(fact.id)
  let live = false
  try {
    live = Boolean(state.store?.get?.(fact.id))
  } catch {
    live = false
  }
  return {
    id: fact.id,
    title: projection?.title || (fact.cwd ? path.basename(fact.cwd) : '') || fact.id,
    cwd: fact.cwd,
    createdAt: fact.createdAt,
    updatedAt,
    sizeBytes,
    eventCount: fact.eventCount,
    workspaceId: workspace?.id,
    workspaceTitle: workspace?.title,
    archived: state.archived.has(fact.id),
    pinned: state.pinned.has(fact.id),
    live,
    logPath,
  }
}

/* ------------------------------------------------------------------------- *
 * Live-session disposal, workspace accounting.
 * ------------------------------------------------------------------------- */

async function disposeLive(ctx, sessionId) {
  const store = service(ctx, 'sessions')
  let live
  try {
    live = store?.get?.(sessionId)
  } catch {
    live = undefined
  }
  if (!live) return false
  const liveMap = store.store instanceof Map ? store.store : undefined
  try {
    if (typeof live.log?.dispose === 'function') live.log.dispose()
    else if (typeof live.log?.close === 'function') live.log.close()
    if (liveMap !== undefined) liveMap.delete(sessionId)
    if (typeof store.dispose === 'function') store.dispose(sessionId)
    else if (typeof live.detach === 'function') live.detach()
    // The session store and the agent registry are separate maps that share
    // the session id. Dropping only the session entry leaves the old Agent
    // object holding the pre-rewrite seq counter; the next append then starts
    // at the old high-water mark and DSH rejects the log with
    // "session event stream skipped seq N". Remove the agent entry too.
    const agents = service(ctx, 'agents')
    const agentMap = agents?.store instanceof Map ? agents.store : undefined
    if (agentMap !== undefined) agentMap.delete(sessionId)
  } catch (error) {
    warn('dispose failed', sessionId, textOf(error))
    return false
  }
  // The retirement flush drains the write-behind buffer; wait for it to land.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await sleep(100)
    try {
      if (!store.get?.(sessionId)) break
    } catch {
      break
    }
  }
  return true
}

async function detachAccounting(ctx, sessionId) {
  const registry = service(ctx, 'workspaceRegistry')
  const steps = []
  if (registry && typeof registry.list === 'function') {
    for (const workspace of registry.list()) {
      const ids = workspace?.sessionIds
      if (!Array.isArray(ids) || !ids.includes(sessionId)) continue
      try {
        await workspace.detachSession(sessionId)
        steps.push('detached')
      } catch (error) {
        steps.push('detach-failed: ' + textOf(error))
      }
    }
  }
  for (const [method, label] of [
    ['unarchiveSession', 'unarchived'],
    ['unpinSession', 'unpinned'],
  ]) {
    if (typeof registry?.[method] !== 'function') continue
    try {
      await registry[method](sessionId)
      steps.push(label)
    } catch {
      /* not in that set */
    }
  }
  return steps
}

function announceRemoval(ctx, sessionId) {
  try {
    ctx.emit?.('api-session/removed', sessionId)
  } catch (error) {
    warn('announceRemoval failed', textOf(error))
  }
}

/* ------------------------------------------------------------------------- *
 * Recycle bin.
 * ------------------------------------------------------------------------- */

async function listTrash() {
  const root = trashRoot()
  let entries = []
  try {
    entries = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const items = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(root, entry.name, 'meta.json'), 'utf8'))
      if (meta?.id === undefined) continue
      items.push({
        trashId: entry.name,
        id: meta.id,
        title: meta.title ?? meta.id,
        cwd: meta.cwd,
        deletedAt: meta.deletedAt,
        expiresAt: (meta.deletedAt ?? 0) + TRASH_RETENTION_MS,
        sizeBytes: meta.sizeBytes,
        dirs: meta.dirs ?? [],
        hasPayload: (meta.dirs ?? []).length > 0,
      })
    } catch {
      /* a half-written entry is skipped, never fatal */
    }
  }
  items.sort((left, right) => (right.deletedAt ?? 0) - (left.deletedAt ?? 0))
  return items
}

async function dirSize(dir) {
  let total = 0
  try {
    const entries = await fsp.readdir(dir, { recursive: true })
    for (const entry of entries) {
      try {
        total += (await fsp.stat(path.join(dir, entry))).size
      } catch {
        /* subdirectory or vanished file */
      }
    }
  } catch {
    /* unknown size */
  }
  return total
}

async function movePath(source, target) {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  try {
    await fsp.rename(source, target)
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
    await fsp.cp(source, target, { recursive: true })
    await fsp.rm(source, { recursive: true, force: true })
  }
}

async function deleteSession(ctx, sessionId) {
  if (!SAFE_ID.test(sessionId)) throw new Error('非法的会话 ID')
  const projection = await readProjection(sessionId)
  const disposed = await disposeLive(ctx, sessionId)
  const dirs = await locateSessionDirs(ctx, sessionId)
  const located = dirs.length > 0 ? await findLogIn(dirs[0]) : undefined

  if (dirs.length === 0 && !HARD_DELETE) {
    // No artifacts: just drop the accounting rows so the row leaves every list.
    await removeProjection(sessionId)
    const steps = await detachAccounting(ctx, sessionId)
    announceRemoval(ctx, sessionId)
    return { id: sessionId, trashed: false, disposed, steps }
  }

  if (HARD_DELETE) {
    for (const dir of dirs) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    await removeProjection(sessionId)
    await detachAccounting(ctx, sessionId)
    announceRemoval(ctx, sessionId)
    return { id: sessionId, trashed: false, hard: true, disposed }
  }

  const trashId = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`
  const target = path.join(trashRoot(), trashId)
  const header = await headerOf(ctx, sessionId)
  const workspace = await workspaceOfSession(ctx, sessionId)
  const meta = {
    id: sessionId,
    title: projection?.title,
    cwd: header?.cwd,
    createdAt: header?.createdAt,
    deletedAt: Date.now(),
    sizeBytes: dirs.length > 0 ? await dirSize(dirs[0]) : undefined,
    projection: projection?.raw,
    logPath: located,
    workspaceId: workspace?.id,
    dirs: [],
  }
  // A session can resolve to more than one directory (same id under several
  // cwd groups). Writing meta.json only after every move succeeded meant that a
  // failure on the second move left the first payload in the trash with no
  // meta.json: invisible to the recycle bin and gone from the session list.
  // Record the entry first, append after each successful move, and roll the
  // already-moved payloads back if any move fails.
  await fsp.mkdir(target, { recursive: true })
  const metaFile = path.join(target, 'meta.json')
  await fsp.writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8')
  for (const [index, dir] of dirs.entries()) {
    const payload = path.join(target, `payload-${index}`)
    try {
      await movePath(dir, payload)
    } catch (error) {
      const stranded = []
      for (const moved of [...meta.dirs].reverse()) {
        const payloadPath = path.join(target, moved.payload)
        try {
          await movePath(payloadPath, moved.original)
        } catch {
          // Keep the entry (and its meta.json) so the payload stays visible in
          // the recycle bin and can be restored; wiping the folder here would
          // destroy the only copy.
          stranded.push(moved.payload)
        }
      }
      if (stranded.length === 0) await fsp.rm(target, { recursive: true, force: true }).catch(() => undefined)
      else {
        meta.dirs = meta.dirs.filter((entry) => stranded.includes(entry.payload))
        await fsp.writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8').catch(() => undefined)
        warn('delete rolled back partially; kept in trash', sessionId, stranded.join(','))
      }
      throw new Error(`会话数据仍被占用，请切到别的对话后重试：${textOf(error)}`)
    }
    meta.dirs.push({ payload: `payload-${index}`, original: dir })
    await fsp.writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8')
  }
  await removeProjection(sessionId)
  await detachAccounting(ctx, sessionId)
  announceRemoval(ctx, sessionId)
  return { id: sessionId, trashed: true, trashId, disposed, dirs: meta.dirs.length }
}

async function headerOf(ctx, sessionId) {
  const persistence = service(ctx, 'sessionPersistence')
  try {
    const snapshot = await persistence?.stat?.(sessionId)
    return snapshot?.header ?? snapshot?.meta
  } catch {
    return undefined
  }
}

async function workspaceOfSession(ctx, sessionId) {
  const registry = service(ctx, 'workspaceRegistry')
  try {
    for (const workspace of registry?.list?.() ?? []) {
      if ((workspace.sessionIds ?? []).includes(sessionId)) {
        return { id: workspace.id, title: workspace.title, path: workspace.path }
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

async function restoreTrash(ctx, trashId) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(trashId)) throw new Error('非法的回收站条目')
  const dir = path.join(trashRoot(), trashId)
  const meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'))
  if (!SAFE_ID.test(meta.id)) throw new Error('回收站条目损坏')
  // meta.json is a plain file under DSH_HOME; never let a hand-edited or
  // corrupted entry move a directory outside the sessions root or the trash.
  const sessionsBase = path.resolve(sessionsRoot())
  for (const entry of meta.dirs ?? []) {
    if (typeof entry?.payload !== 'string' || !/^payload-\d+$/.test(entry.payload)) {
      throw new Error(`回收站条目损坏：非法的 payload 名 ${String(entry?.payload)}`)
    }
    if (typeof entry?.original !== 'string') throw new Error('回收站条目损坏：缺少原始目录')
    const original = path.resolve(entry.original)
    if (original !== sessionsBase && !original.startsWith(sessionsBase + path.sep)) {
      throw new Error('回收站条目损坏：原始目录不在 sessions 目录内')
    }
    const payload = path.join(dir, entry.payload)
    if (!(await isDirectory(payload))) continue
    if (await isDirectory(original)) {
      throw new Error(`原目录已存在，无法恢复（${original}）。请先处理同名会话后再试`)
    }
    await movePath(payload, original)
  }
  if (meta.projection !== undefined) {
    try {
      await fsp.mkdir(projCacheDir(), { recursive: true })
      await fsp.writeFile(path.join(projCacheDir(), `${meta.id}.json`), JSON.stringify(meta.projection), 'utf8')
    } catch (error) {
      warn('projection restore failed', textOf(error))
    }
  }
  const registry = service(ctx, 'workspaceRegistry')
  let workspace
  try {
    if (typeof registry?.get === 'function' && meta.workspaceId) workspace = registry.get(meta.workspaceId)
    if (workspace === undefined && typeof registry?.resolveByPath === 'function') {
      workspace = await registry.resolveByPath(meta.cwd)
    }
    if (workspace === undefined && typeof registry?.list === 'function') {
      workspace = (registry.list() ?? []).find((candidate) => candidate?.path === meta.cwd)
    }
    if (workspace !== undefined) await workspace.attachSession?.(meta.id)
  } catch {
    /* the workspace may be gone; keep the session available from its URL */
  }
  let log
  try {
    log = await readSessionLog(meta.id)
  } catch {
    log = undefined
  }
  await fsp.rm(dir, { recursive: true, force: true })
  try {
    ctx.emit?.('api-session/added', restoredSessionSummary(ctx, meta, log))
  } catch {
    /* the panel refresh covers it */
  }
  return { trashId, id: meta.id, restored: true }
}

/**
 * Build the full SessionSummary DSH's client expects on `api-session/added`.
 * Emitting the bare id made the client merge `summary.sessionId === undefined`,
 * which rendered the restored session as an unnamed row under 未分组 until a
 * full page reload refreshed the list.
 */
function restoredSessionSummary(ctx, meta, log) {
  const header = log?.header
  const title = typeof meta.title === 'string' && meta.title.trim() !== '' ? meta.title.trim() : undefined
  try {
    const controller = service(ctx, 'sessionController')
    const listState = controller?.listState
    if (header !== undefined && typeof listState?.summarizeCold === 'function') {
      const summary = listState.summarizeCold({ header, formatStatus: 'current' })
      if (summary !== null && typeof summary === 'object' && summary.sessionId === meta.id) {
        const values = { ...(summary.projections?.values ?? {}) }
        if (title !== undefined && (typeof values.title !== 'string' || values.title.trim() === '')) {
          values.title = title
          return { ...summary, projections: { kind: summary.projections?.kind ?? 'cached', values } }
        }
        return summary
      }
    }
  } catch (error) {
    warn('restore summary failed', meta.id, textOf(error))
  }
  const rows = meta.projection?.record?.rows ?? {}
  const promptTime = Number.isSafeInteger(rows.sessionListMetadata?.val?.lastPromptAt)
    ? rows.sessionListMetadata.val.lastPromptAt
    : 0
  const createdAt = Number.isSafeInteger(meta.createdAt) ? meta.createdAt : 0
  return {
    sessionId: meta.id,
    updatedAt: Math.max(createdAt, promptTime),
    agentAvailable: false,
    formatStatus: 'current',
    running: false,
    blank: false,
    ...(typeof meta.cwd === 'string' && meta.cwd.length > 0 ? { cwd: meta.cwd } : {}),
    projections: { kind: 'cached', values: { title: title ?? meta.id } },
  }
}

async function purgeTrash(trashId) {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(trashId)) throw new Error('非法的回收站条目')
  await fsp.rm(path.join(trashRoot(), trashId), { recursive: true, force: true })
  return { trashId, purged: true }
}

async function purgeExpired() {
  for (const item of await listTrash()) {
    if ((item.deletedAt ?? 0) + TRASH_RETENTION_MS > Date.now()) continue
    try {
      await purgeTrash(item.trashId)
    } catch (error) {
      warn('trash expiry failed', textOf(error))
    }
  }
}

/* ------------------------------------------------------------------------- *
 * Messages: turns, export, deletion.
 * ------------------------------------------------------------------------- */

function textFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part === null || typeof part !== 'object') return ''
        // Reasoning is model scratch work, never part of the answer. Export,
        // copy and the drawer must show the final prose only.
        if (part.type === 'reasoning' || part.type === 'thinking' || part.type === 'analysis') return ''
        if (typeof part.text === 'string') return part.text
        if (part.type === 'image' || part.type === 'image_url') return '[图片]'
        if (Array.isArray(part.content)) return textFromContent(part.content)
        return ''
      })
      .filter((part) => part.length > 0)
      .join('\n')
  }
  if (content !== null && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text
    if (Array.isArray(content.content)) return textFromContent(content.content)
    if (Array.isArray(content.blocks)) return textFromContent(content.blocks)
  }
  return ''
}

function eventText(event) {
  const data = event?.data ?? {}
  return textFromContent(data.content ?? data.message?.content ?? data.text ?? '')
}

function turnIndexOf(event) {
  const data = event?.data
  if (typeof data?.turn === 'number' && Number.isInteger(data.turn)) return data.turn
  if (typeof event?.turn === 'number' && Number.isInteger(event.turn)) return event.turn
  return undefined
}

/** Assign every event to a turn; events before the first turn stay at -1. */
function foldTurns(events) {
  const turns = new Map()
  let current = -1
  for (const event of events) {
    const explicit = turnIndexOf(event)
    if (explicit !== undefined) current = explicit
    else if (event?.type === 'turn/start') current += 1
    const index = explicit ?? current
    if (index < 0) continue
    let turn = turns.get(index)
    if (turn === undefined) {
      turn = { index, events: [], user: [], assistant: [], toolCalls: 0, startedAt: undefined, endedAt: undefined, userMessageIds: [], userRpcIds: [], assistantMessageIds: [] }
      turns.set(index, turn)
    }
    turn.events.push(event)
    const time = typeof event?.time === 'number' ? event.time : undefined
    if (time !== undefined) {
      turn.startedAt = turn.startedAt ?? time
      turn.endedAt = time
    }
    if (event?.type === 'user/message') {
      turn.user.push(eventText(event))
      const messageId = event?.data?.id
      const rpcId = event?.data?.source?.rpcId
      if (typeof messageId === 'string' && !turn.userMessageIds.includes(messageId)) turn.userMessageIds.push(messageId)
      if (typeof rpcId === 'string' && !turn.userRpcIds.includes(rpcId)) turn.userRpcIds.push(rpcId)
    } else if (event?.type === 'assistant/message') {
      turn.assistant.push(eventText(event))
      const messageId = event?.data?.message?.id
      if (typeof messageId === 'string' && !turn.assistantMessageIds.includes(messageId)) turn.assistantMessageIds.push(messageId)
    }
    else if (event?.type === 'assistant/chunk') {
      const chunk = eventText(event)
      if (chunk) turn.chunks = (turn.chunks ?? '') + chunk
    } else if (event?.type === 'tool/call') turn.toolCalls += 1
  }
  return turns
}

const clamp = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)

function stripMeta(text) {
  return String(text ?? '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .trim()
}

async function messageDigest(ctx, sessionId) {
  const log = await readSessionLog(sessionId)
  const projection = await readProjection(sessionId)
  const turns = foldTurns(log.events)
  const list = [...turns.values()]
    .sort((left, right) => left.index - right.index)
    .map((turn) => {
      const user = stripMeta(turn.user.join('\n'))
      const assistant = stripMeta(turn.assistant.join('\n') || (turn.chunks ?? ''))
      return {
        index: turn.index,
        startSeq: turn.events[0]?.seq,
        startedAt: turn.startedAt,
        endedAt: turn.endedAt,
        events: turn.events.length,
        toolCalls: turn.toolCalls,
        user: clamp(user, 3000),
        assistant: clamp(assistant, 3000),
        userFull: user.length,
        assistantFull: assistant.length,
        userMessageId: turn.userMessageIds[0],
        userMessageIds: turn.userMessageIds,
        userRpcId: turn.userRpcIds[0],
        userRpcIds: turn.userRpcIds,
        assistantMessageId: turn.assistantMessageIds[0],
        assistantMessageIds: turn.assistantMessageIds,
      }
    })
  return {
    sessionId,
    title: projection?.title ?? log.header?.title ?? '',
    cwd: log.header?.cwd,
    logPath: log.log,
    totalEvents: log.events.length,
    turns: list,
  }
}

function turnMarkdown(sessionId, title, turns, note) {
  const lines = [`# ${title || sessionId}`, '', `> 会话 \`${sessionId}\`${note ? ` · ${note}` : ''}`, '']
  let ordinal = 0
  for (const turn of turns) {
    ordinal += 1
    lines.push(`## 第 ${ordinal} 轮`, '')
    const user = stripMeta(turn.user)
    const assistant = stripMeta(turn.assistant)
    if (user) lines.push('**用户**', '', user, '')
    if (assistant) lines.push('**助手**', '', assistant, '')
    if (!turn.user && !turn.assistant) lines.push('_（这一轮没有可导出的文本）_', '')
  }
  return lines.join('\n')
}

async function exportMessages(ctx, sessionId, selected) {
  const log = await readSessionLog(sessionId)
  const projection = await readProjection(sessionId)
  const turns = foldTurns(log.events)
  const wanted = selected === undefined ? [...turns.keys()].sort((a, b) => a - b) : selected
  const rows = wanted
    .filter((index) => turns.has(index))
    .map((index) => {
      const turn = turns.get(index)
      return {
        index,
        user: turn.user.join('\n').trim(),
        assistant: (turn.assistant.join('\n').trim() || (turn.chunks ?? '').trim()),
      }
    })
  return {
    markdown: turnMarkdown(sessionId, projection?.title ?? '', rows),
    filename: `${(projection?.title || sessionId).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40)}.md`,
    turns: rows.length,
  }
}

/**
 * Delete whole turns from one session log.
 *
 * Events are renumbered because sequence numbers are a contiguous space the
 * persistence layer validates on every read; dropping entries without renumbering
 * would make the artifact unreadable. The original file is copied to the backup
 * directory first and the rewrite is verified before the original is replaced.
 */
function rebuildAgentContextViews(agent, session) {
  // ReactLoopAgent captures RuntimeContextProjection and SystemPromptProjection
  // at construction. They keep the pre-delete surface in memory even after the
  // Session log is rebound, so the next model request can still include the
  // deleted turn and omit the just-sent message. Rebuild both against the
  // rebound Session; the inbox/model readers resolve state dynamically.
  try {
    if (agent?.runtimeContext?.constructor) {
      agent.runtimeContext = new agent.runtimeContext.constructor(agent.ctx, session)
    }
    if (agent?.systemPrompt?.constructor) {
      agent.systemPrompt = new agent.systemPrompt.constructor(session)
    }
    if (agent !== undefined) agent.requestSurfaceGeneration = session.surface.contentGeneration
  } catch { /* best effort; never block the rewrite */ }
}

function syncAgentTurnCounter(agent, events) {
  const lastTurn = events.reduce((max, event) => (
    event?.type === 'turn/start' && Number.isSafeInteger(event?.data?.turn)
      ? Math.max(max, event.data.turn)
      : max
  ), 0)
  const phase = agent?.phase
  if (phase === undefined || (phase.kind !== 'idle' && phase.kind !== 'maintenance')) return
  phase.lastTurn = lastTurn
}

function clearSessionProjectionCaches(ctx, session) {
  // Every registered projection keeps a WeakMap cell keyed by the live
  // Session object. Rewriting the log in place leaves those cells at the old
  // cursor: TokenMeter sees stale priced nodes, and the agent's turn-boundary
  // projection keeps a stale nextTurn, so the next /compact starts at turn 4
  // after the log was renumbered to 2. Drop every cell for this Session and
  // let each projection replay from the renumbered log.
  const projections = service(ctx, 'sessionProjections')
  try {
    const registrations = projections?.registrations
    if (registrations?.values !== undefined) {
      for (const registration of registrations.values()) registration?.cells?.delete?.(session)
    }
  } catch { /* internal shape changed; fall through to token-meter eviction */ }
  const meter = service(ctx, 'tokenMeter')
  try { meter?.states?.delete?.(session) } catch { /* best effort */ }
}

/**
 * DSH 0.3 rebind: a Session now owns its events through `session.data`
 * (SessionData) and is constructed with `Session.fromData(data, { mode })`.
 * After the log file is rewritten, re-open the persisted data (which yields a
 * fresh write handle over the new log), rebuild a detached Session over it,
 * and swap the live Session's fields in place so every existing reference
 * (Agent, RPC handles, web observers) sees the renumbered transcript. The
 * restore constructor may append an end-seed marker; flushing the data writes
 * that marker so the file and memory agree on the next sequence number.
 * @returns the rebuilt Session, or null when this DSH build has no 0.3 shape.
 */
async function rebindLiveSession03(ctx, liveSession, sessionId) {
  if (liveSession === undefined) return null
  const sessionData = service(ctx, 'sessionData')
  const SessionClass = liveSession.constructor
  if (sessionData === undefined || typeof sessionData.open !== 'function') return null
  if (SessionClass === undefined || typeof SessionClass.fromData !== 'function') return null
  const oldData = liveSession.data
  let data
  try {
    data = await sessionData.open(sessionId, { mode: 'write' })
    const sessions = service(ctx, 'sessions')
    const projections = liveSession.surfaceManager?.projections ?? sessions?.messageProjections ?? []
    const rebuilt = SessionClass.fromData(data, { mode: 'restore', projections })
    await data.flush().catch(() => undefined)
    liveSession.data = data
    liveSession.log = rebuilt.log
    liveSession.surfaceManager = rebuilt.surfaceManager
    liveSession.header = rebuilt.header
    liveSession.firstLiveSeq = rebuilt.firstLiveSeq
    liveSession.firstLifecycleSeq = rebuilt.firstLifecycleSeq
    liveSession.inheritedEventCount = rebuilt.inheritedEventCount
    liveSession.eventsSnapshot = undefined
    liveSession.derived = []
    liveSession.derivedNodes = 0
    liveSession.derivedGeneration = -1
    if (oldData !== undefined && oldData !== data && typeof oldData.close === 'function') {
      await oldData.close().catch(() => undefined)
    }
    return rebuilt
  } catch (error) {
    if (data !== undefined && typeof data.close === 'function') await data.close().catch(() => undefined)
    warn('0.3 live session rebind failed', sessionId, textOf(error))
    return null
  }
}

function renumberTurnData(events) {
  const order = []
  for (const event of events) {
    if (event?.type === 'turn/start' && Number.isSafeInteger(event?.data?.turn) && !order.includes(event.data.turn)) {
      order.push(event.data.turn)
    }
  }
  const base = order.length > 0 && order[0] > 0 ? 1 : 0
  const map = new Map(order.map((value, index) => [value, base + index]))
  // Rewrite ONLY the structural turn fields at the top level of event data.
  // A recursive walk would also rewrite arbitrary tool arguments/results/meta
  // that happen to contain a key named `turn` (perfectly legal JSON), silently
  // corrupting user data when an earlier turn is deleted.
  const remap = (event) => {
    const data = event?.data
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return event
    let changed = false
    const next = { ...data }
    for (const key of ['turn', 'turnNumber']) {
      if (Number.isSafeInteger(data[key]) && map.has(data[key])) {
        next[key] = map.get(data[key])
        changed = true
      }
    }
    return changed ? { ...event, data: next } : event
  }
  return events.map((event) => ({ ...remap(event), seq: event.seq }))
}

async function deleteMessagesLocked(ctx, sessionId, selected, selectedParts) {
  const log = await readSessionLog(sessionId)
  const turns = foldTurns(log.events)
  const targets = selected.filter((index) => turns.has(index)).sort((a, b) => a - b)
  const parts = Array.isArray(selectedParts) ? selectedParts : []
  if (targets.length === 0 && parts.length === 0) throw new Error('没有选中可删除的消息')
  if (targets.length >= turns.size && parts.length === 0) throw new Error('至少保留一轮对话；要清空请直接删除整个会话')
  for (const part of parts) {
    if (!turns.has(part.turn)) throw new Error(`没有第 ${part.turn} 轮对话`)
  }

  // Do NOT detach the live session here. The web client keeps an RPC handle
  // to the existing Agent object; removing the registry entries leaves that
  // handle pointing at a log that no longer exists on disk and the next send
  // is silently dropped. Flush first, rewrite the file, then rebind the same
  // Session object to the renumbered event array in place.
  const liveSessions = service(ctx, 'sessions')
  const liveAgents = service(ctx, 'agents')
  const liveSession = liveSessions?.get?.(sessionId)
  const liveAgent = liveAgents?.get?.(sessionId)
  if (liveAgent?.phase?.kind === 'running') {
    throw new Error('当前会话正在生成回复，请等本轮结束后再删除消息')
  }
  if (liveSession !== undefined) await liveSessions.flush(liveSession).catch(() => undefined)
  // Re-read after the flush: it may have appended the final drain.
  const liveLog = await readSessionLog(sessionId)
  const liveTurns = foldTurns(liveLog.events)
  const rolesByTurn = new Map()
  for (const part of parts) {
    if (part.role !== 'user' && part.role !== 'assistant') throw new Error('无效的消息角色')
    // The client sends the message id it saw when the selection was built.
    // Another tab / device may have deleted a turn in between, which shifts
    // every later turn index; without this check the same {turn, role} would
    // silently delete a different message. A missing id (older client or API
    // caller) keeps working on turn numbers alone.
    if (typeof part.messageId === 'string' && part.messageId.length > 0) {
      const turn = liveTurns.get(part.turn)
      const ids = part.role === 'user' ? turn?.userMessageIds : turn?.assistantMessageIds
      if (!Array.isArray(ids) || !ids.includes(part.messageId)) {
        throw new Error('会话内容已在别处发生变化，请重新选择要删除的消息')
      }
    }
    const set = rolesByTurn.get(part.turn) ?? new Set()
    set.add(part.role)
    rolesByTurn.set(part.turn, set)
  }
  // Deleting the user side takes the whole turn: DSH's surface validator
  // requires every turn that starts with a system head to be opened by its user
  // message, so an assistant reply left without its prompt makes the stored log
  // unreadable ("system/message requires a protected first surface head"). An
  // assistant-only deletion is valid and keeps the user bubble.
  const wholeTurns = new Set()
  for (const [index, roleSet] of rolesByTurn) {
    const turn = liveTurns.get(index)
    if (turn === undefined) continue
    if (roleSet.has('user')) wholeTurns.add(index)
  }
  const isAssistantSide = (event) => {
    const type = event?.type
    // Keep step/start and step/end even when the assistant message goes away.
    // DSH validates that system/message sits inside an open turn and step; a
    // surviving user turn without its step pair is rejected on reload as
    // "system/message does not match an open turn and step".
    return typeof type === 'string'
      && (type.startsWith('assistant/') || type.startsWith('tool/'))
  }
  // The first system message is the session's protected surface head. DSH
  // refuses a stored log whose first turn does not open with it, so when the
  // first turn is deleted the head is carried into the new first turn instead
  // of disappearing with the turn.
  const protectedHead = liveLog.events.find((event) => event?.type === 'system/message')
  let headNeedsRehome = false
  let kept = []
  let keptMessages = 0
  const deletedSeqs = new Set()
  for (const event of liveLog.events) {
    // Seed boundaries are lifecycle markers, not turn content. `foldTurns`
    // attaches unnumbered events to the surrounding turn, so deleting that
    // turn would otherwise drop the marker. A fork's tagged marker must
    // survive even when its boundary turn is deleted, or the inherited cut
    // moves to the wrong place.
    if (event?.type === 'session/end-seed') {
      kept.push(event)
      continue
    }
    const explicit = turnIndexOf(event)
    let index = explicit
    if (index === undefined) {
      index = -1
      for (const [turnIndex, turn] of liveTurns) {
        if (turn.events.includes(event)) index = turnIndex
      }
    }
    const drop = (index >= 0 && (selected.includes(index) || wholeTurns.has(index)))
      || (rolesByTurn.get(index)?.has('user') && event?.type === 'user/message')
      || (rolesByTurn.get(index)?.has('assistant') && isAssistantSide(event))
    if (drop) {
      if (protectedHead !== undefined && event === protectedHead) headNeedsRehome = true
      else if (Number.isSafeInteger(event?.seq)) deletedSeqs.add(event.seq)
      continue
    }
    kept.push(event)
    if (event?.type === 'user/message' || event?.type === 'assistant/message' || event?.type === 'assistant/chunk') keptMessages += 1
  }
  if (keptMessages === 0) throw new Error('至少保留一条消息；要清空请直接删除整个会话')
  if (headNeedsRehome && protectedHead !== undefined) {
    const firstStep = kept.findIndex((event) => event?.type === 'step/start')
    if (firstStep < 0) throw new Error('找不到新首轮的 step，无法保留系统头')
    const head = { ...protectedHead, data: { ...protectedHead.data } }
    kept.splice(firstStep + 1, 0, head)
  }
  // Compaction summaries are single model-written text blocks. If one shadowed
  // a deleted message, there is no reliable way to cut only those sentences
  // out, so invalidate that summary and its replacement whole. The original
  // surviving messages are still in the log and become visible again; the
  // backup keeps the compacted form for undo.
  if (deletedSeqs.size > 0) {
    const affectedCompactions = new Set()
    const affectedCommandIds = new Set()
    for (const event of liveLog.events) {
      if (event?.type !== 'compaction/summary') continue
      const shadowed = event?.data?.shadowedSeqs
      if (!Array.isArray(shadowed) || !shadowed.some((seq) => deletedSeqs.has(seq))) continue
      if (typeof event?.data?.compactionId === 'string') affectedCompactions.add(event.data.compactionId)
      if (typeof event?.data?.sourceCommandId === 'string') affectedCommandIds.add(event.data.sourceCommandId)
    }
    kept = kept.filter((event) => {
      const type = typeof event?.type === 'string' ? event.type : ''
      if (type.startsWith('compaction/')) {
        if (event?.data?.compactionId !== undefined && affectedCompactions.has(event.data.compactionId)) return false
        const shadowed = event?.data?.shadowedSeqs
        if (Array.isArray(shadowed) && shadowed.some((seq) => deletedSeqs.has(seq))) return false
      }
      // A manual /compact leaves a command/run + command/done pair whose
      // sourceEventSeq points at the summary event. Removing that summary
      // without removing the command pair leaves a dangling seq and DSH
      // rejects the log on reload ("command sourceEventSeq must name an
      // earlier event"). Drop the pair together with the compaction.
      if ((type === 'command/run' || type === 'command/done')
        && typeof event?.data?.commandId === 'string'
        && affectedCommandIds.has(event.data.commandId)) return false
      if (event?.surfaceOp?.op === 'replace'
        && Array.isArray(event?.sourceEventSeqs)
        && event.sourceEventSeqs.some((seq) => deletedSeqs.has(seq))) return false
      return true
    })
  }
  // A fork inherits the parent's pending-input queue, whose splice events can
  // reference a deleted message or lose the insert that balanced a remaining
  // removal. The child starts as a fresh branch, so drop the whole queue rather
  // than reconstruct splice pairs; committed turns are unaffected.
  kept = kept.filter((event) => event?.type !== 'agent/inbox/spliced')
  // Delivery-accepted markers point back at earlier sequence numbers via
  // `throughSeq`; renumbering the surviving events would leave those pointers
  // dangling and DSH rejects the whole log on reload. The markers are runtime
  // bookkeeping, not conversation data, so drop them together with their range.
  kept = kept.filter((event) => !(typeof event?.type === 'string' && event.type.startsWith('session-log-deepseek/')))
  // The title event lives inside the turn that produced it. When that turn is
  // deleted the log would lose its only title, and DSH falls back to
  //「未命名」after the projection cache is dropped. Carry the title text over
  // (with its message references cleared/retargeted) so an in-place delete
  // keeps the same title, exactly like deleting a message on Doubao.
  const titleEvent = [...liveLog.events].reverse().find((event) => event?.type === 'session/title' && event?.data && typeof event.data.title === 'string' && event.data.title.trim() !== '')
  kept = kept.filter((event) => event?.type !== 'session/title' && event?.type !== 'session/title-llm-request')
  if (titleEvent !== undefined) kept.push({ ...titleEvent })
  // A forked (seeded) session must keep its inherited end-seed markers even
  // when the deleted range happens to be the last turn. Those markers live
  // after the turn payload, so a naive turn filter drops them.
  const seedMarkers = liveLog.events.filter((event) => event?.type === 'session/end-seed')
  if (seedMarkers.length > 0 && !kept.some((event) => event?.type === 'session/end-seed')) {
    let lastTurn = -1
    for (let index = 0; index < kept.length; index += 1) {
      const type = kept[index]?.type
      if (typeof type === 'string' && (type.startsWith('turn/') || type.startsWith('step/') || type.endsWith('/message'))) {
        lastTurn = index
      }
    }
    let insertAt = kept.length
    for (let index = lastTurn + 1; index < kept.length; index += 1) {
      if (kept[index]?.type === 'session/title') {
        insertAt = index
        break
      }
    }
    kept.splice(insertAt, 0, ...seedMarkers.map((event) => ({ ...event })))
  }

  const backupDir = backupRoot()
  await fsp.mkdir(backupDir, { recursive: true })
  await pruneExpiredBackups().catch(() => undefined)
  // Millisecond precision: two deletes in the same second must not share a
  // backup path, otherwise the second copy silently overwrites the first and
  // "撤销" restores the wrong state.
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17)
  const backupName = `${sessionId}.${stamp}${liveLog.compressed ? '.jsonl.zstd' : '.jsonl'}`
  await fsp.copyFile(liveLog.log, path.join(backupDir, backupName))

  const seqToIndex = new Map(kept.map((event, index) => [event?.seq, index]))
  const isHumanUser = isHumanUserEvent
  const humanIndexes = kept.map((event, index) => (isHumanUser(event) ? index : -1)).filter((index) => index >= 0)
  const lastPromptAt = [...kept].reverse().find(isHumanUser)?.time
  const remapSeq = (value) => {
    if (!Number.isSafeInteger(value)) return undefined
    return seqToIndex.has(value) ? seqToIndex.get(value) : undefined
  }
  const remapSeqList = (values) => values.map(remapSeq).filter((value) => Number.isSafeInteger(value))
  const renumbered = renumberTurnData(kept.map((event, index) => {
    const copy = { ...event, seq: index }
    // Every seq-bearing reference survives renumbering only if its target
    // survived too. command/done.sourceEventSeq is the immediate example;
    // surface replacement spans and compaction shadow lists use the same rule.
    if (copy.data !== undefined && typeof copy.data === 'object') {
      if (Number.isSafeInteger(copy.data.sourceEventSeq)) {
        const mapped = remapSeq(copy.data.sourceEventSeq)
        if (mapped === undefined) delete copy.data.sourceEventSeq
        else copy.data.sourceEventSeq = mapped
      }
      if (Array.isArray(copy.data.shadowedSeqs)) {
        copy.data.shadowedSeqs = remapSeqList(copy.data.shadowedSeqs)
      }
      if (copy.data.shadowedRange && typeof copy.data.shadowedRange === 'object') {
        const range = { ...copy.data.shadowedRange }
        for (const key of ['start', 'end']) {
          if (!Number.isSafeInteger(range[key])) continue
          const mapped = remapSeq(range[key])
          if (mapped === undefined) delete range[key]
          else range[key] = mapped
        }
        copy.data.shadowedRange = range
      }
    }
    if (Array.isArray(copy.sourceEventSeqs)) copy.sourceEventSeqs = remapSeqList(copy.sourceEventSeqs)
    if (copy.surfaceOp && typeof copy.surfaceOp === 'object') {
      const op = { ...copy.surfaceOp }
      for (const key of ['startSeq', 'endSeq']) {
        if (!Number.isSafeInteger(op[key])) continue
        const mapped = remapSeq(op[key])
        if (mapped === undefined) delete op[key]
        else op[key] = mapped
      }
      copy.surfaceOp = op
    }
    if (copy.type === 'session/title' && copy.data !== undefined) {
      if (copy.data.source?.kind === 'user') {
        // A user-chosen title must not cite any message.
        copy.data = { ...copy.data, messageSeqs: [] }
      } else {
        // The carried title may point at a deleted message; retarget it at the
        // first surviving human message (or keep zero refs when none remain).
        const refs = Array.isArray(copy.data.messageSeqs) ? copy.data.messageSeqs : []
        const mapped = refs.map((seq) => seqToIndex.get(seq)).filter((value) => humanIndexes.includes(value))
        copy.data = { ...copy.data, messageSeqs: mapped.length > 0 ? mapped : humanIndexes.slice(0, 1) }
      }
    }
    return copy
  }))
  // Rebuild a Session over the renumbered events so a live agent can be
  // rebound without a host restart. A seeded (forked) Session requires its
  // inherited marker index; passing undefined throws and silently leaves the
  // live Session bound to the pre-delete log. The constructor appends the
  // normal end-seed marker for ordinary sessions, so include that marker in
  // the file and keep the next append's seq aligned.
  const rebuiltCut = inheritedCut(renumbered, liveSession?.inheritedEventCount, liveLog.header?.isSeeded)
  let rebuiltLive = null
  if (liveSession !== undefined && liveAgent !== undefined && typeof liveSession.constructor?.create === 'function') {
    try {
      rebuiltLive = liveSession.constructor.create(sessionId, renumbered.map((event) => ({ ...event })), liveSession.header, rebuiltCut, liveSession.surfaceManager?.projections ?? [])
    } catch { rebuiltLive = null }
  }
  const finalEvents = rebuiltLive === null ? renumbered : rebuiltLive.log
  const plaintext = [liveLog.headerLine, ...finalEvents.map((event) => JSON.stringify(event))].join('\n') + '\n'
  let payload = Buffer.from(plaintext, 'utf8')
  if (liveLog.compressed) {
    if (typeof zlib.zstdCompressSync !== 'function') {
      throw new Error('当前 Node 运行时不支持 zstd，无法重写会话日志')
    }
    const level = zlib.constants?.ZSTD_c_compressionLevel
    const pack = (value) =>
      typeof level === 'number'
        ? zlib.zstdCompressSync(Buffer.from(value, 'utf8'), { params: { [level]: 3 } })
        : zlib.zstdCompressSync(Buffer.from(value, 'utf8'))
    // DSH stores the header as its own zstd frame, followed by event frames.
    const headerFrame = pack(liveLog.headerLine + '\n')
    const bodyFrame = pack(finalEvents.map((event) => JSON.stringify(event)).join('\n') + '\n')
    payload = Buffer.concat([headerFrame, bodyFrame])
  }

  const tempPath = `${liveLog.log}.tmp-${randomUUID().slice(0, 8)}`
  await fsp.writeFile(tempPath, payload)
  // Verify the artifact before it can replace the original.
  const check = decodeLogBuffer(await fsp.readFile(tempPath), liveLog.compressed)
  const checkLines = check.split('\n').filter((line) => line.trim().length > 0)
  JSON.parse(checkLines[0])
  if (checkLines.length !== finalEvents.length + 1) {
    await fsp.rm(tempPath, { force: true })
    throw new Error('重写校验失败，已保留原日志')
  }
  // The undo guard must exist before the live log changes: if the process dies
  // between the rename and this write, a later undo would find no postSeq and
  // could overwrite messages that arrived after the delete.
  await fsp.writeFile(path.join(backupDir, `${backupName}.undo.json`), JSON.stringify({ postSeq: finalEvents.length }), 'utf8').catch(() => undefined)
  await fsp.rename(tempPath, liveLog.log)
  await removeProjection(sessionId)
  await writeTitleProjection(sessionId, titleEvent?.data?.title, Math.max(0, finalEvents.length - 1), liveLog.header, inheritedCut(finalEvents, liveSession?.inheritedEventCount, liveLog.header?.isSeeded), lastPromptAt)
  if (rebuiltLive !== null && liveSession !== undefined) {
    liveSession.log = rebuiltLive.log
    liveSession.surfaceManager = rebuiltLive.surfaceManager
    liveSession.header = rebuiltLive.header
    liveSession.eventsSnapshot = undefined
    liveSession.firstLiveSeq = rebuiltLive.firstLiveSeq
    liveSession.firstLifecycleSeq = rebuiltLive.firstLifecycleSeq
    liveSession.inheritedEventCount = rebuiltLive.inheritedEventCount
    // Session.deriveMessages() caches derived transcript and refreshes only on
    // contentGeneration change. A rebuilt SurfaceManager can reuse the same
    // generation, leaving the request built from the pre-delete transcript.
    liveSession.derived = []
    liveSession.derivedNodes = 0
    liveSession.derivedGeneration = -1
    // Session caches fold snapshots by log length. Reusing the old Session
    // object after assigning a shorter log can leave headerFoldSeq beyond the
    // new end, so requestHeader() keeps returning a header whose events were
    // deleted (or undefined). Rebuild them from the fresh Session.
    for (const key of ['headerFold', 'headerFoldSeq', 'contextFold', 'contextFoldSeq', 'toolHistoryProjection', 'toolHistorySeq']) {
      liveSession[key] = rebuiltLive[key]
    }
    // The loop remembers whether it has logged a header. If the header event
    // was inside the deleted range, that flag stays true while requestHeader()
    // returns undefined; the next turn then calls requestProposal(undefined)
    // and fails with "Cannot read properties of undefined (reading
    // 'adapterDefaults')". An agent that had no baseline header is exactly a
    // freshly reopened one, so clear the flag and let the next request log an
    // initial header. If a baseline survived, keep the existing path.
    try { liveAgent.requestHeaderLogged = liveSession.requestHeader() !== undefined } catch { liveAgent.requestHeaderLogged = false }
    clearSessionProjectionCaches(ctx, liveSession)
    syncAgentTurnCounter(liveAgent, finalEvents)
    rebuildAgentContextViews(liveAgent, liveSession)
  }
  // The persistence layer keeps its own write cursor, opened before the
  // rewrite. Rewriting the file behind that handle leaves the cursor on the
  // old length, so the next append fails with "append seq mismatch". Close it
  // and open a fresh write handle over the renumbered file; live routing
  // (`writers.get(id)`) then points at the new cursor.
  const persistence = service(ctx, 'sessionPersistence')
  const oldHandle = persistence?.tracker?.writers?.get?.(sessionId)
  if (oldHandle !== undefined && typeof oldHandle.close === 'function') {
    await oldHandle.close().catch((error) => warn('old persistence handle close failed', sessionId, textOf(error)))
  }
  let rebound03 = null
  if (rebuiltLive === null && liveSession !== undefined && liveAgent !== undefined) {
    rebound03 = await rebindLiveSession03(ctx, liveSession, sessionId)
    if (rebound03 !== null) {
      // The 0.3 restore constructor appends an end-seed marker and flush()
      // writes it to the log. That marker is ours, not a new user message, so
      // move the undo guard past it or undo would refuse as if the user had
      // sent something after the delete.
      await fsp.writeFile(
        path.join(backupDir, `${backupName}.undo.json`),
        JSON.stringify({ postSeq: liveSession.log.length }),
        'utf8',
      ).catch(() => undefined)
      try { liveAgent.requestHeaderLogged = liveSession.requestHeader() !== undefined } catch { liveAgent.requestHeaderLogged = false }
      clearSessionProjectionCaches(ctx, liveSession)
      syncAgentTurnCounter(liveAgent, liveSession.log)
      rebuildAgentContextViews(liveAgent, liveSession)
    }
  }
  // Only a live session needs its writer taken over. Opening a write handle for
  // a session that is not loaded would claim single-writer ownership with no
  // owner to release it, and the next prompt in that session would fail with
  // "session already in use" (SessionAlreadyOwnedError) until the process
  // restarts — the file rewrite itself needs no handle.
  if (rebound03 === null && liveSession !== undefined && typeof persistence?.open === 'function') {
    await persistence.open(sessionId, 'write').catch((error) => warn('persistence reopen failed', sessionId, textOf(error)))
  }
  return {
    sessionId,
    removedTurns: [...new Set([...targets, ...wholeTurns])],
    removedMessages: parts.length,
    remainingTurns: liveTurns.size - new Set([...targets, ...wholeTurns]).size,
    remainingEvents: renumbered.length,
    backup: path.join(backupDir, backupName),
  }
}

async function deleteMessages(ctx, sessionId, selected, selectedParts) {
  return withSessionMutation(sessionId, () => deleteMessagesLocked(ctx, sessionId, selected, selectedParts))
}

/**
 * Put a message-deletion backup back in place (the "撤销" on the drawer toast).
 *
 * Only files this plugin wrote are accepted: the basename must start with the
 * session id and live inside the backup directory. The copy is verified before
 * it replaces the live log.
 */
async function restoreMessagesLocked(ctx, sessionId, backup) {
  const name = path.basename(String(backup || ''))
  if (!new RegExp(`^${SAFE_ID.source.slice(1, -1)}\\.\\d{14,17}\\.jsonl(\\.zstd)?$`).test(name)) {
    throw new Error('无效的消息备份文件名')
  }
  if (!name.startsWith(`${sessionId}.`)) throw new Error('备份不属于这个会话')
  const file = path.join(backupRoot(), name)
  const stat = await fsp.stat(file)
  if (Date.now() - stat.mtimeMs > UNDO_WINDOW_MS) {
    await fsp.unlink(file).catch(() => undefined)
    await fsp.unlink(`${file}.undo.json`).catch(() => undefined)
    throw new Error('备份已超过 5 分钟，撤销已失效')
  }

  const source = file.endsWith('.zstd')
  const liveSessions = service(ctx, 'sessions')
  const liveAgents = service(ctx, 'agents')
  const liveSession = liveSessions?.get?.(sessionId)
  const liveAgent = liveAgents?.get?.(sessionId)
  if (liveAgent?.phase?.kind === 'running') {
    throw new Error('当前会话正在生成回复，请等本轮结束后再撤销')
  }
  if (liveSession !== undefined) await liveSessions.flush(liveSession).catch(() => undefined)
  const live = await readSessionLog(sessionId).catch(() => undefined)
  const target = live?.log
  if (!target) throw new Error('找不到会话日志，无法恢复')
  const targetCompressed = target.endsWith('.zstd')
  const undoMetaPath = `${file}.undo.json`
  let preservedTitleEvent
  try {
    const meta = JSON.parse(await fsp.readFile(undoMetaPath, 'utf8'))
    if (Number.isSafeInteger(meta?.postSeq) && live.events.length > meta.postSeq) {
      // A rename appends a `session/title` event without adding any message.
      // Treating every post-delete event as "new message" refused a valid undo,
      // and overwriting the log would drop that rename unless we carry it over.
      const extra = live.events.slice(meta.postSeq)
      const unexpected = extra.find((event) => event?.type !== 'session/title' && event?.type !== 'session/end-seed')
      if (unexpected !== undefined) {
        throw new Error('删除后已有新消息，撤销会使这些消息丢失，已拒绝撤销')
      }
      preservedTitleEvent = [...extra]
        .reverse()
        .find((event) => event?.type === 'session/title' && typeof event?.data?.title === 'string' && event.data.title.trim() !== '')
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const backupText = decodeLogBuffer(await fsp.readFile(file), source)
  const backupLines = backupText.split('\n').filter((line) => line.trim().length > 0)
  JSON.parse(backupLines[0])
  const backupEvents = backupLines.slice(1).map((line) => JSON.parse(line))
  const restoreEvents = preservedTitleEvent === undefined
    ? backupEvents
    : [
        ...backupEvents,
        {
          ...preservedTitleEvent,
          seq: backupEvents.reduce((max, event) => Math.max(max, Number.isSafeInteger(event?.seq) ? event.seq : -1), -1) + 1,
        },
      ]

  // Rebuild over the restored events so the file and the live Session agree on
  // the appended end-seed marker; otherwise the next send starts one seq ahead.
  // Seeded (forked) sessions also require the inherited marker index.
  const rebuiltCut = inheritedCut(restoreEvents, liveSession?.inheritedEventCount, live.header?.isSeeded)
  let rebuiltLive = null
  if (liveSession !== undefined && liveAgent !== undefined && typeof liveSession.constructor?.create === 'function') {
    try {
      rebuiltLive = liveSession.constructor.create(sessionId, restoreEvents.map((event) => ({ ...event })), liveSession.header, rebuiltCut, liveSession.surfaceManager?.projections ?? [])
    } catch { rebuiltLive = null }
  }
  const finalEvents = rebuiltLive === null ? restoreEvents : rebuiltLive.log
  const plaintext = [live.headerLine, ...finalEvents.map((event) => JSON.stringify(event))].join('\n') + '\n'
  // A zstd session log is one frame containing exactly the header line, then
  // event frames. Compressing the whole plaintext into one frame makes the
  // persistence backend reject the file (`first frame is not exactly one
  // header line`), so keep the split used by the delete rewrite.
  let buffer
  if (targetCompressed) {
    if (typeof zlib.zstdCompressSync !== 'function') throw new Error('当前 Node 运行时不支持 zstd')
    const level = zlib.constants?.ZSTD_c_compressionLevel
    const pack = (value) =>
      typeof level === 'number'
        ? zlib.zstdCompressSync(Buffer.from(value, 'utf8'), { params: { [level]: 3 } })
        : zlib.zstdCompressSync(Buffer.from(value, 'utf8'))
    buffer = Buffer.concat([
      pack(live.headerLine + '\n'),
      pack(finalEvents.map((event) => JSON.stringify(event)).join('\n') + '\n'),
    ])
  } else {
    buffer = Buffer.from(plaintext, 'utf8')
  }

  const tempPath = `${target}.restore-${randomUUID().slice(0, 8)}`
  await fsp.writeFile(tempPath, buffer)
  const check = decodeLogBuffer(await fsp.readFile(tempPath), targetCompressed)
  const lines = check.split('\n').filter((line) => line.trim().length > 0)
  JSON.parse(lines[0])
  if (lines.length !== finalEvents.length + 1) throw new Error('恢复校验失败，原日志未改动')
  await fsp.rename(tempPath, target)
  await removeProjection(sessionId)
  await writeTitleProjection(
    sessionId,
    [...restoreEvents].reverse().find((event) => event?.type === 'session/title' && typeof event?.data?.title === 'string' && event.data.title.trim() !== '')?.data?.title,
    Math.max(0, finalEvents.length - 1),
    live.header,
    inheritedCut(finalEvents, liveSession?.inheritedEventCount, live.header?.isSeeded),
    [...restoreEvents].reverse().find(isHumanUserEvent)?.time,
  )
  if (rebuiltLive !== null && liveSession !== undefined) {
    liveSession.log = rebuiltLive.log
    liveSession.surfaceManager = rebuiltLive.surfaceManager
    liveSession.header = rebuiltLive.header
    liveSession.eventsSnapshot = undefined
    liveSession.firstLiveSeq = rebuiltLive.firstLiveSeq
    liveSession.firstLifecycleSeq = rebuiltLive.firstLifecycleSeq
    liveSession.inheritedEventCount = rebuiltLive.inheritedEventCount
    liveSession.derived = []
    liveSession.derivedNodes = 0
    liveSession.derivedGeneration = -1
    // Session caches fold snapshots by log length. Reusing the old Session
    // object after assigning a shorter log can leave headerFoldSeq beyond the
    // new end, so requestHeader() keeps returning a header whose events were
    // deleted (or undefined). Rebuild them from the fresh Session.
    for (const key of ['headerFold', 'headerFoldSeq', 'contextFold', 'contextFoldSeq', 'toolHistoryProjection', 'toolHistorySeq']) {
      liveSession[key] = rebuiltLive[key]
    }
    // The loop remembers whether it has logged a header. If the header event
    // was inside the deleted range, that flag stays true while requestHeader()
    // returns undefined; the next turn then calls requestProposal(undefined)
    // and fails with "Cannot read properties of undefined (reading
    // 'adapterDefaults')". An agent that had no baseline header is exactly a
    // freshly reopened one, so clear the flag and let the next request log an
    // initial header. If a baseline survived, keep the existing path.
    try { liveAgent.requestHeaderLogged = liveSession.requestHeader() !== undefined } catch { liveAgent.requestHeaderLogged = false }
    clearSessionProjectionCaches(ctx, liveSession)
    syncAgentTurnCounter(liveAgent, finalEvents)
    rebuildAgentContextViews(liveAgent, liveSession)
  }
  const persistence = service(ctx, 'sessionPersistence')
  const oldHandle = persistence?.tracker?.writers?.get?.(sessionId)
  if (oldHandle !== undefined && typeof oldHandle.close === 'function') {
    await oldHandle.close().catch((error) => warn('undo persistence handle close failed', sessionId, textOf(error)))
  }
  let rebound03 = null
  if (rebuiltLive === null && liveSession !== undefined && liveAgent !== undefined) {
    rebound03 = await rebindLiveSession03(ctx, liveSession, sessionId)
    if (rebound03 !== null) {
      try { liveAgent.requestHeaderLogged = liveSession.requestHeader() !== undefined } catch { liveAgent.requestHeaderLogged = false }
      clearSessionProjectionCaches(ctx, liveSession)
      syncAgentTurnCounter(liveAgent, liveSession.log)
      rebuildAgentContextViews(liveAgent, liveSession)
    }
  }
  // Same ownership rule as deleteMessagesLocked: never take a write handle for
  // a session that is not live, or its next prompt fails as "already in use".
  if (rebound03 === null && liveSession !== undefined && typeof persistence?.open === 'function') {
    await persistence.open(sessionId, 'write').catch((error) => warn('undo persistence reopen failed', sessionId, textOf(error)))
  }
  await fsp.unlink(file).catch(() => undefined)
  await fsp.unlink(`${file}.undo.json`).catch(() => undefined)
  return { sessionId, restoredFrom: name, events: liveSession !== undefined ? liveSession.log.length : finalEvents.length }
}

async function restoreMessages(ctx, sessionId, backup) {
  return withSessionMutation(sessionId, () => restoreMessagesLocked(ctx, sessionId, backup))
}

async function compressLogText(text) {
  if (typeof zlib.zstdCompressSync !== 'function') throw new Error('当前 Node 运行时不支持 zstd')
  const level = zlib.constants?.ZSTD_c_compressionLevel
  return typeof level === 'number'
    ? zlib.zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [level]: 3 } })
    : zlib.zstdCompressSync(Buffer.from(text, 'utf8'))
}

/* ------------------------------------------------------------------------- *
 * HTTP surface.
 * ------------------------------------------------------------------------- */

const json = (status, value) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })

const fail = (status, message, extra) => json(status, { ok: false, message, ...extra })

function readBody(request) {
  return request.text().then((raw) => {
    if (raw.length > MAX_BODY_BYTES) throw new Error('request body too large')
    if (!raw.trim()) return {}
    return JSON.parse(raw)
  })
}

const idsOf = (payload) => {
  const ids = payload?.ids ?? payload?.sessionIds
  if (!Array.isArray(ids)) throw new Error('缺少会话 ID 列表')
  const valid = ids.filter((id) => typeof id === 'string' && SAFE_ID.test(id))
  // Filtering every entry away and answering `ok: true, failed: 0` would tell
  // the UI the batch succeeded while nothing happened.
  if (ids.length > 0 && valid.length === 0) throw new Error('会话 ID 列表里没有合法的 ID')
  return valid
}

const turnsOf = (payload) => {
  const turns = payload?.turns
  if (!Array.isArray(turns)) throw new Error('缺少轮次列表')
  const valid = turns.filter((index) => Number.isInteger(index) && index >= 0)
  if (turns.length > 0 && valid.length === 0) throw new Error('轮次列表里没有合法的轮次')
  return [...new Set(valid)].sort((a, b) => a - b)
}

const messagesOf = (payload) => {
  const messages = payload?.messages
  if (!Array.isArray(messages)) return []
  const seen = new Set()
  const rows = []
  for (const item of messages) {
    if (!Number.isInteger(item?.turn) || item.turn < 0) throw new Error('消息缺少合法的轮次')
    if (item.role !== 'user' && item.role !== 'assistant') throw new Error('消息缺少合法角色')
    const key = `${item.turn}:${item.role}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      turn: item.turn,
      role: item.role,
      ...(typeof item.messageId === 'string' && item.messageId.length > 0 ? { messageId: item.messageId } : {}),
    })
  }
  return rows
}

async function handleRoute(ctx, request) {
  const url = new URL(request.url, 'http://dsh.local')
  const route = url.pathname.replace(/\/+$/, '')
  const method = request.method ?? 'GET'

  if (method === 'GET' && (route === ROUTE_PREFIX || route === `${ROUTE_PREFIX}/`)) {
    return json(200, {
      ok: true,
      name,
      version: VERSION,
      dsh: dshVersion(),
      services: servicesOf(ctx),
      operations: ['list', 'trash', 'messages', 'delete', 'archive', 'pin', 'restore', 'purge'],
    })
  }
  if (method === 'GET' && route === `${ROUTE_PREFIX}/health`) {
    const services = servicesOf(ctx)
    return json(200, {
      ok: true,
      name,
      version: VERSION,
      dsh: dshVersion(),
      node: process.version,
      dshHome: dshHome(),
      services,
      ready: services.webServer === true && services.sessionPersistence === true,
      hint: services.webServer !== true
        ? 'webServer 未提供：当前 profile 缺 @deepseek-ai/dsh-web-app，设置面板不会出现'
        : (services.sessionPersistence !== true
          ? 'sessionPersistence 未提供：DSH 版本可能与该插件所需的服务名不一致'
          : ''),
    })
  }
  if (method === 'GET' && route === `${ROUTE_PREFIX}/list`) {
    return json(200, { ok: true, ...(await listSessions(ctx)) })
  }
  if (method === 'GET' && route === `${ROUTE_PREFIX}/trash`) {
    return json(200, { ok: true, items: await listTrash() })
  }
  if (method === 'GET' && route === `${ROUTE_PREFIX}/messages`) {
    const sessionId = url.searchParams.get('sessionId') ?? url.searchParams.get('id')
    if (sessionId === null || !SAFE_ID.test(sessionId)) return fail(400, '缺少合法的会话 ID')
    try {
      return json(200, { ok: true, ...(await messageDigest(ctx, sessionId)) })
    } catch (error) {
      // A missing or unreadable log is the client's problem to show, not a
      // server fault; the outer handler would otherwise label it 500.
      return fail(404, textOf(error))
    }
  }
  if (method !== 'POST') return fail(404, '未知的接口')

  let payload
  try {
    payload = await readBody(request)
  } catch (error) {
    return fail(400, `请求内容无法解析：${textOf(error)}`)
  }
  const action = route.slice(ROUTE_PREFIX.length + 1)

  try {
    if (action === 'delete') {
      const ids = idsOf(payload)
      const results = []
      for (const id of ids) {
        try {
          results.push(await deleteSession(ctx, id))
        } catch (error) {
          results.push({ id, error: textOf(error) })
        }
      }
      return json(200, { ok: true, results, failed: results.filter((row) => row.error).length })
    }
    if (action === 'restore' || action === 'purge') {
      const trashIds = payload?.trashIds
      if (!Array.isArray(trashIds)) throw new Error('缺少回收站条目')
      const results = []
      for (const trashId of trashIds) {
        try {
          results.push(action === 'restore' ? await restoreTrash(ctx, trashId) : await purgeTrash(trashId))
        } catch (error) {
          results.push({ trashId, error: textOf(error) })
        }
      }
      return json(200, { ok: true, results, failed: results.filter((row) => row.error).length })
    }
    if (action === 'archive' || action === 'unarchive' || action === 'pin' || action === 'unpin') {
      if (payload?.trashIds) throw new Error('not a trash action')
      const ids = idsOf(payload)
      const registry = service(ctx, 'workspaceRegistry')
      const methodName = {
        archive: 'archiveSession',
        unarchive: 'unarchiveSession',
        pin: 'pinSession',
        unpin: 'unpinSession',
      }[action]
      if (typeof registry?.[methodName] !== 'function') {
        return fail(501, `当前 DSH 核心没有 workspaceRegistry.${methodName} 接口`)
      }
      const results = []
      for (const id of ids) {
        try {
          await registry[methodName](id, action === 'archive' ? { stopActivity: false } : undefined)
          results.push({ id })
        } catch (error) {
          results.push({ id, error: textOf(error) })
        }
      }
      return json(200, { ok: true, results, failed: results.filter((row) => row.error).length })
    }
    if (action === 'messages/delete') {
      const sessionId = payload?.sessionId
      if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) throw new Error('缺少合法的会话 ID')
      const messages = messagesOf(payload)
      const turns = Array.isArray(payload?.turns) ? turnsOf(payload) : []
      return json(200, { ok: true, ...(await deleteMessages(ctx, sessionId, turns, messages)) })
    }
    if (action === 'messages/restore') {
      const sessionId = payload?.sessionId
      if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) throw new Error('缺少合法的会话 ID')
      return json(200, { ok: true, ...(await restoreMessages(ctx, sessionId, payload?.backup)) })
    }
    if (action === 'messages/export') {
      const sessionId = payload?.sessionId
      if (typeof sessionId !== 'string' || !SAFE_ID.test(sessionId)) throw new Error('缺少合法的会话 ID')
      const selected = payload?.turns === undefined ? undefined : turnsOf(payload)
      return json(200, { ok: true, ...(await exportMessages(ctx, sessionId, selected)) })
    }
    return fail(404, '未知的操作')
  } catch (error) {
    warn(action, textOf(error))
    return fail(400, textOf(error))
  }
}

/* ------------------------------------------------------------------------- *
 * Plugin entry.
 * ------------------------------------------------------------------------- */

export function apply(ctx) {
  // `connection` is mounted after this plugin during DSH boot. Resolve it per
  // request instead of caching an undefined value at apply time; otherwise LAN
  // and reverse-proxy requests always fall into the fail-closed 403 branch.
  const connectionOf = () => service(ctx, 'connection')
  const register = (callback) => {
    if (typeof ctx.effect === 'function') {
      try {
        ctx.effect(callback)
        return
      } catch {
        /* fall through to a bare call */
      }
    }
    callback()
  }

  const mountRoutes = (webServer) =>
    register(() =>
      webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req, res) => {
          try {
            const site = req.headers['sec-fetch-site']
            if (site && site !== 'same-origin' && site !== 'none') {
              res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '拒绝跨站请求' }))
              return
            }
            // Locality is decided by the real peer socket, never by the Host
            // header alone: a LAN client can send `Host: 127.0.0.1` and would
            // otherwise skip DSH's cookie check entirely. Only a loopback
            // socket with a loopback Host and no proxy headers is a direct
            // local browser. A loopback socket carrying forwarding headers can
            // still be a reverse proxy, so it goes through DSH admission too.
            // LAN bind addresses and proxy domains likewise use DSH's
            // trustedHosts + signed-cookie check; the plugin must not grant
            // remote access on its own.
            if (isLoopbackSocket(req.socket?.remoteAddress) && isLoopbackAuthority(req.headers.host) && !forwardedRequest(req.headers)) {
              if (!hostAllowed(req.headers.host, webServer.host)) {
                res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
                res.end(JSON.stringify({ ok: false, message: '拒绝非本机 Host 请求' }))
                return
              }
            } else {
              let rejection
              try {
                const connection = connectionOf()
                rejection = typeof connection?.requestRejection === 'function'
                  ? connection.requestRejection(req)
                  : 403
              } catch {
                rejection = 403
              }
              if (rejection !== undefined) {
                const status = rejection === 401 ? 401 : 403
                res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
                res.end(JSON.stringify({
                  ok: false,
                  message: status === 401 ? '请先登录 DSH Web' : '拒绝非可信 Host 或跨站请求',
                }))
                return
              }
            }
            // A custom header cannot be attached by a cross-site HTML form and
            // forces a CORS preflight for a cross-site fetch. Host + Fetch
            // Metadata already fence the route; this is the third independent
            // layer for older browsers or clients that omit Sec-Fetch-Site.
            const mutating = req.method !== undefined && req.method !== 'GET' && req.method !== 'HEAD'
            if (mutating && req.headers['x-dsh-session-manager'] !== '1') {
              res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ ok: false, message: '缺少会话管理请求标识' }))
              return
            }
            const response = await handleRoute(ctx, toRequest(req))
            res.writeHead(response.status, Object.fromEntries(response.headers))
            res.end(await response.text())
          } catch (error) {
            warn('route failed', textOf(error))
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ ok: false, message: textOf(error) }))
          }
        },
      }),
    )

  const webServer = service(ctx, 'webServer')
  const mounted = webServer !== undefined && typeof webServer.register === 'function'
  const info = profileInfo()
  const webBundled = info === undefined || info.bundles.includes(WEB_APP_BUNDLE)
  const services = servicesOf(ctx)
  const flag = (key) => (services[key] ? 'on' : 'off')

  // One line, always, whatever the profile looks like. Its presence alone
  // proves the plugin code ran — which is what every "installed but nothing
  // happened" report is really asking.
  warn(
    `v${VERSION} · DSH ${dshVersion()} · Node ${process.version} · `
    + `webServer=${flag('webServer')} sessionPersistence=${flag('sessionPersistence')} `
    + `· ${mounted ? '路由已挂载' : (webBundled ? '等待 webServer' : '路由未挂载')}`,
  )

  const routeTimers = []
  if (mounted) {
    mountRoutes(webServer)
  } else if (!webBundled) {
    // Definite: this profile's bundle list has no web app, so `webServer` can
    // never appear. Say so now, synchronously — such a profile blocks the host
    // event loop, so a delayed warning would never be printed at all.
    warn(
      `profile "${info?.name ?? '?'}" 的 dsh.profile.bundles 缺 ${WEB_APP_BUNDLE}：不会有 webServer 服务，`
      + '设置 → 会话管理 不会出现、HTTP 路由也不会注册。把插件装进 web profile'
      + '（dsh plugin --profile web add <tgz>），或运行 node node_modules/dsh-session-manager/doctor.mjs 自检。',
    )
  } else {
    // A healthy web profile can reach this point before the web app bundle has
    // registered its service, so probe quietly and mount as soon as it appears.
    let attempts = 0
    const probe = () => {
      attempts += 1
      const server = service(ctx, 'webServer')
      if (server !== undefined && typeof server.register === 'function') {
        mountRoutes(server)
        warn('webServer 延迟就绪，会话管理路由已挂载')
        return
      }
      if (attempts >= 240) return
      const next = setTimeout(probe, 250)
      next?.unref?.()
      routeTimers.push(next)
    }
    const first = setTimeout(probe, 250)
    first?.unref?.()
    routeTimers.push(first)
  }
  if (routeTimers.length > 0 && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        for (const timer of routeTimers) clearTimeout(timer)
      })
    } catch { /* best effort */ }
  }

  // Trash expiry: once shortly after boot, then hourly.
  const timers = []
  try {
    const boot = setTimeout(() => {
      purgeExpired().catch((error) => warn('trash expiry failed', textOf(error)))
    }, 3000)
    boot?.unref?.()
    timers.push(boot)
    const hourly = setInterval(() => {
      purgeExpired().catch((error) => warn('trash expiry failed', textOf(error)))
    }, 60 * 60 * 1000)
    hourly?.unref?.()
    timers.push(hourly)
    const pruneBoot = setTimeout(() => {
      pruneExpiredBackups().catch((error) => warn('backup expiry failed', textOf(error)))
    }, 3000)
    pruneBoot?.unref?.()
    timers.push(pruneBoot)
    const pruneEveryMinute = setInterval(() => {
      pruneExpiredBackups().catch((error) => warn('backup expiry failed', textOf(error)))
    }, 60 * 1000)
    pruneEveryMinute?.unref?.()
    timers.push(pruneEveryMinute)
  } catch {
    /* timers are best-effort */
  }
  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        for (const timer of timers) clearTimeout(timer)
      })
    } catch {
      /* ignore */
    }
  }
}

/** Adapt a node http request into the fetch Request the router speaks. */
function toRequest(req) {
  const method = req.method ?? 'GET'
  const streaming = method !== 'GET' && method !== 'HEAD'
  return new Request(`http://dsh.local${req.url ?? ROUTE_PREFIX}`, {
    method,
    headers: Object.fromEntries(
      Object.entries(req.headers).filter(([, value]) => typeof value === 'string'),
    ),
    body: streaming ? req : undefined,
    duplex: 'half',
  })
}

/* Test seam: pure helpers stay reachable without a running Host. */
export const __test__ = {
  encodeSegment,
  projectKey,
  splitZstdFrames,
  decodeLogBuffer,
  foldTurns,
  messagesOf,
  deleteMessages,
  restoreMessages,
  deleteSession,
  restoreTrash,
  listSessions,
  messageDigest,
  exportMessages,
  readSessionLog,
  listTrash,
  handleRoute,
  dshHome,
  trashRoot,
  apply,
  hostAllowed,
  inheritedCut,
}
