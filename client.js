/**
 * dsh-session-manager — browser half (no build step, plain JS + React from the
 * client module loader).
 *
 * One Settings section ("会话管理") with two tabs:
 *   · 所有对话 — search, filter, multi-select (click / Shift-range / 全选),
 *     batch delete into a 30-day recycle bin, batch archive / unarchive /
 *     pin, and a per-row entry into that conversation's turns.
 *   · 回收站 — restore or permanently purge deleted conversations.
 *
 * The turn view lets you select messages and batch-copy, export Markdown or
 * delete them. Deleting a message deletes its whole turn on disk (the host
 * rewrites and renumbers the log, keeping a backup), because a turn is the
 * smallest unit the event log can drop without breaking its turn boundaries.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-manager',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    let createPortal = null
    try {
      createPortal = require('react-dom').createPortal
    } catch {
      createPortal = null
    }
    const { useState, useEffect, useMemo, useCallback, useRef } = React

    const NAMESPACE = 'session-manager'
    const ROUTE = '__dsh-session-manager'
    const BASE = 'session-manager'

    /** Chinese is the source language; English is a full override table. */
    const EN = {
      '会话管理': 'Session manager',
      '统一管理这台机器上的对话：批量删除、归档、置顶，以及逐条清理对话里的消息。':
        'Manage every conversation on this machine: batch delete, archive, pin, and clean up messages inside a conversation.',
      '所有对话': 'All conversations',
      '所有对话（{n}）': 'All conversations ({n})',
      '回收站': 'Recycle bin',
      '回收站（{n}）': 'Recycle bin ({n})',
      '搜索标题、ID 或路径': 'Search title, ID or path',
      '全部': 'All',
      '进行中': 'Live',
      '已归档': 'Archived',
      '已置顶': 'Pinned',
      '当前会话': 'Current',
      '运行中': 'Live',
      '刷新': 'Refresh',
      '全选': 'Select all',
      '反选': 'Invert',
      '已选 {n} 个': '{n} selected',
      '删除': 'Delete',
      '归档': 'Archive',
      '取消归档': 'Unarchive',
      '置顶': 'Pin',
      '取消置顶': 'Unpin',
      '消息': 'Messages',
      '导出清单': 'Export list',
      '取消': 'Cancel',
      '确认': 'Confirm',
      '加载中…': 'Loading…',
      '没有匹配的对话': 'No conversation matches',
      '还没有对话': 'No conversations yet',
      '共 {n} 个对话': '{n} conversations',
      '回收站共 {n} 项': '{n} items in the recycle bin',
      '共 {n} 个事件': '{n} events',
      '未分组': 'Ungrouped',
      '操作失败：{msg}': 'Action failed: {msg}',
      '删除选中的会话？': 'Delete the selected conversations?',
      '将把 {n} 个会话移入回收站，30 天内可以恢复。': '{n} conversations will be moved to the recycle bin and can be restored for 30 days.',
      '移入回收站': 'Move to recycle bin',
      '批量归档这些会话？': 'Archive these conversations?',
      '批量取消归档这些会话？': 'Unarchive these conversations?',
      '批量置顶这些会话？': 'Pin these conversations?',
      '批量取消置顶这些会话？': 'Unpin these conversations?',
      '操作完成': 'Done',
      '有 {n} 个操作失败：{msg}': '{n} operation(s) failed: {msg}',
      '回收站是空的': 'The recycle bin is empty',
      '删除于 {time}': 'Deleted {time}',
      '剩余 {n} 天': '{n} days left',
      '恢复': 'Restore',
      '彻底删除': 'Delete permanently',
      '清空回收站': 'Empty recycle bin',
      '彻底删除这些条目？': 'Permanently delete these entries?',
      '删除后无法恢复。': 'This cannot be undone.',
      '清空回收站？': 'Empty the recycle bin?',
      '回收站里的会话会被永久删除，无法恢复。': 'Every conversation in the bin is erased permanently.',
      '对话消息': 'Conversation messages',
      '返回': 'Back',
      '这个对话还没有消息': 'This conversation has no messages yet',
      '第 {n} 轮': 'Turn {n}',
      '{n} 轮': '{n} turn(s)',
      '用户': 'User',
      '助手': 'Assistant',
      '工具调用 {n} 次': '{n} tool call(s)',
      '已选 {n} 轮': '{n} turn(s) selected',
      '已选 {n} 条': '{n} message(s) selected',
      '已复制 {n} 条消息': 'Copied {n} message(s)',
      '已删除 {n} 轮': 'Deleted {n} turn(s)',
      '已撤销删除': 'Deletion undone',
      '将删除所选消息所在的 {n} 轮（提问与回复一起删除），会话日志会被重写并保留备份。':
        'The {n} turn(s) holding the selected messages will be removed (question and answer together); the log is rewritten and a backup is kept.',
      '复制': 'Copy',
      '导出': 'Export',
      '导出 Markdown': 'Export Markdown',
      '导出完成': 'Export ready',
      '导出失败：{msg}': 'Export failed: {msg}',
      '删除消息': 'Delete messages',
      '复制到剪贴板成功': 'Copied to the clipboard',
      '删除后 5 分钟内可撤销': 'Undo is available for 5 minutes after deleting',
      '关闭': 'Close',
      '退出选择': 'Exit selection',
      '选择这条': 'Select this message',
      '已删除 {n} 条消息': 'Deleted {n} message(s)',
      '将删除 {n} 条消息，同一轮的提问与回复可分别保留；会话 ID 和标题保持不变。':
        '{n} message(s) will be removed; the prompt and reply of the same turn can be kept separately. The session ID and title stay the same.',
      '将删除 {n} 条消息，同一轮的提问与回复可分别保留；会话日志会被重写并保留备份。':
        '{n} message(s) will be removed; the prompt and reply of the same turn can be kept separately. The log is rewritten and a backup is kept.',
      '至少保留一条消息；要清空请直接删除整个会话':
        'Keep at least one message; delete the whole conversation to clear it',
      '多选消息': 'Select messages',
      '选择消息': 'Select messages',
      '更多': 'More',
      '复制会话 ID': 'Copy session ID',
      '已移入回收站：{title}': 'Moved to the recycle bin: {title}',
      '撤销': 'Undo',
      '已恢复会话': 'Conversation restored',
      '恢复失败': 'Could not restore the conversation',
      '删除选中的消息？': 'Delete the selected messages?',
      '删除这条消息': 'Delete this message',
      '删除这条消息？': 'Delete this message?',
      '删除这一轮对话？': 'Delete this turn?',
      '只删除这条回复，同一轮的提问会保留；会话日志会被重写并保留备份。':
        'Only this reply is removed; the prompt of the same turn stays. The log is rewritten and a backup is kept.',
      '会删除这一轮的提问和回复（不能只删提问保留回复），会话日志会被重写并保留备份。':
        'This removes the prompt and reply of the turn together (a prompt cannot be removed while keeping its reply). The log is rewritten and a backup is kept.',
      '已删除这条消息': 'Message deleted',
      '已删除这一轮对话': 'Turn deleted',
      '找不到这条消息对应的轮次，会话可能已更新，请刷新页面后重试':
        'This message is not in the current session digest. Refresh the page and try again.',
      '将删除 {n} 轮消息（提问与回复一起），会话日志会被重写并保留备份。':
        '{n} turn(s) will be removed (question and answer together); the log is rewritten and a backup is kept.',
      '将删除 {n} 条消息（删除提问会连同该轮回复一起删除）；会话 ID 和标题保持不变。':
        '{n} message(s) will be removed (deleting a prompt also removes its reply). The session ID and title stay the same.',
      '将删除 {n} 条消息（删除提问会连同该轮回复一起删除）；会话日志会被重写并保留备份。':
        '{n} message(s) will be removed (deleting a prompt also removes its reply). The log is rewritten and a backup is kept.',
      '会话数据仍被占用，请先切到别的对话再试。': 'The session is still in use. Switch to another conversation and try again.',
      '删除失败：{msg}': 'Delete failed: {msg}',
      '打开': 'Open',
      '（这一轮没有可导出的文本）': '(no text to export in this turn)',
    }

    /* DSH's locale fallback chain is zh -> en, so an empty zh dictionary made
     * every translated label fall through to the English text even when the UI
     * language was Chinese. Registered zh entries map each key to its Chinese
     * source text so it stops there. */
    const ZH = Object.fromEntries(Object.keys(EN).map((key) => [key, key]))

    const translateCache = new Map()

    function formatBytes(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—'
      const units = ['B', 'KB', 'MB', 'GB']
      let size = value
      let unit = 0
      while (size >= 1024 && unit < units.length - 1) {
        size /= 1024
        unit += 1
      }
      return `${size >= 10 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
    }

    function formatTime(value) {
      if (typeof value !== 'number' || value <= 0) return '—'
      const date = new Date(value)
      const pad = (part) => String(part).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    async function api(operation, payload) {
      const url = new URL(`${ROUTE}/${operation}`, document.baseURI)
      const init = payload === undefined
        ? { method: 'GET', credentials: 'same-origin' }
        : {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'x-dsh-session-manager': '1',
            },
            body: JSON.stringify(payload),
          }
      const response = await fetch(url, init)
      let data
      try {
        data = await response.json()
      } catch {
        data = undefined
      }
      if (!response.ok || data === undefined || data.ok !== true) {
        throw new Error((data && (data.message || data.error)) || `HTTP ${response.status}`)
      }
      return data
    }

    // Session currently on screen; the message components of the open
    // conversation record it on render. The settings panel must not yank the
    // user to another conversation when it edits a session that is not open.
    let activeSessionId

    /**
     * Reload one session after the Host rewrote its log in place. The content
     * stream is rebuilt from disk and projections (title, stats, outline) are
     * refreshed, so the same session id keeps showing the surviving turns.
     */
    async function reloadSessionInPlace(ctx, sessionId) {
      const sessions = ctx.get('sessions')
      if (sessions === undefined) return
      const binding = typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined
      const live = binding?.session
      if (live !== undefined && typeof live.resync === 'function') {
        // resync() resolves only when the rebuilt window settles; waiting on it
        // would keep the selection bar busy after the transcript is already
        // correct. Start it, give the Host rewrite a beat, and move on.
        void live.resync().catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, 900))
      }
      // refreshProjections short-circuits while a projection load is marked ready,
      // and the cached rows carry a higher seq than the rewritten log (deleting a
      // turn lowers every seq), so a plain re-read would be dropped as stale.
      // Drop both the ready mark and the resident rows before re-reading.
      const manager = sessions.manager
      if (manager !== undefined) {
        const store = manager.projectionStores !== undefined && typeof manager.projectionStores.get === 'function'
          ? manager.projectionStores.get(sessionId)
          : undefined
        if (store !== undefined && store.rows !== undefined && typeof store.rows.clear === 'function') {
          store.rows.clear()
          store.valuesCache = undefined
        }
        if (manager.projectionLoads !== undefined && typeof manager.projectionLoads.delete === 'function') {
          manager.projectionLoads.delete(sessionId)
        }
      }
      if (typeof sessions.refreshProjections === 'function') {
        void sessions.refreshProjections(sessionId).catch(() => {})
      }
      if (typeof sessions.refresh === 'function') void sessions.refresh().catch(() => {})
      // Only the conversation on screen is re-opened (that is what repaints it).
      // Switching to a session edited from the settings panel would move the user
      // out of the conversation they were reading.
      const workspace = ctx.get('uiWorkspace')
      if (
        workspace !== undefined
        && typeof workspace.openSession === 'function'
        && (activeSessionId === undefined || activeSessionId === sessionId)
      ) {
        workspace.openSession(sessionId)
      }
    }

    function downloadText(filename, text) {
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.rel = 'noopener'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }

    async function copyText(text) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text)
        return
      }
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      area.remove()
    }

    /* ------------------------------------------------------------------ *
     * Confirm dialog + toast.
     * ------------------------------------------------------------------ */

    function ConfirmDialog({ request, translate, onClose }) {
      useEffect(() => {
        if (request === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [request, onClose])
      if (request === null) return null
      return h(
        'div',
        { className: 'smx-mask', onClick: onClose },
        h(
          'div',
          {
            className: 'smx-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            onClick: (event) => event.stopPropagation(),
          },
          h('div', { className: 'smx-dialog-title' }, translate(request.title)),
          h('div', { className: 'smx-dialog-body' }, translate(request.body)),
          h(
            'div',
            { className: 'smx-dialog-actions' },
            h('button', { type: 'button', className: 'smx-btn', onClick: onClose }, translate('取消')),
            h(
              'button',
              {
                type: 'button',
                className: request.danger ? 'smx-btn smx-btn-danger' : 'smx-btn smx-btn-primary',
                onClick: () => {
                  onClose()
                  request.run()
                },
              },
              translate(request.confirm || '确认'),
            ),
          ),
        ),
      )
    }

    function Toast({ text, action, translate, onClose }) {
      if (!text) return null
      return h(
        'div',
        {
          className: undoToastVisible() ? 'smx-toast smx-toast-stacked' : 'smx-toast',
          role: 'status',
          title: action ? translate('删除后 5 分钟内可撤销') : undefined,
        },
        h('span', { className: 'smx-toast-text' }, text),
        action
          ? h(
              'button',
              {
                type: 'button',
                className: 'smx-toast-action',
                onClick: async (event) => {
                  const button = event?.currentTarget
                  if (button?.disabled === true) return
                  if (button) button.disabled = true
                  try {
                    await action.run()
                  } catch {
                    if (button) button.disabled = false
                  }
                },
              },
              translate(action.label),
            )
          : null,
        action
          ? h(
              'button',
              {
                type: 'button',
                className: 'smx-toast-close',
                'aria-label': translate('关闭'),
                onClick: () => {
                  if (typeof onClose === 'function') onClose()
                },
              },
              '×',
            )
          : null,
      )
    }

    /* ------------------------------------------------------------------ *
     * Inline selection mode (experimental).
     *
     * Instead of a modal drawer, checkboxes grow next to every durable
     * message: assistant action rows, the user-message decoration chain and
     * each turn's tail. A slim bar above the composer owns the batch actions.
     * ------------------------------------------------------------------ */

    const inlineStore = {
      active: false,
      sessionId: null,
      detail: null,
      loading: false,
      error: '',
      selection: new Set(),
      byUserRpc: new Map(),
      byAssistant: new Map(),
      pendingPreselects: [],
      listeners: new Set(),
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
      notify() {
        for (const listener of [...this.listeners]) listener()
      },
      patch(next) {
        Object.assign(this, next)
        this.notify()
      },
      index() {
        const byUserRpc = new Map()
        const byAssistant = new Map()
        for (const turn of this.detail?.turns || []) {
          for (const rpcId of turn.userRpcIds || []) byUserRpc.set(rpcId, turn.index)
          for (const messageId of turn.assistantMessageIds || []) byAssistant.set(messageId, turn.index)
        }
        this.patch({ byUserRpc, byAssistant })
      },
      async enter(sessionId, preselect) {
        // Already loading this conversation: queue the extra message instead of
        // starting a second fetch whose completion would wipe the first pick.
        if (this.active && this.sessionId === sessionId && this.loading) {
          if (preselect !== undefined) this.pendingPreselects.push(preselect)
          return
        }
        const pending = preselect !== undefined ? [preselect] : []
        this.patch({
          active: true,
          sessionId,
          loading: true,
          error: '',
          detail: null,
          selection: new Set(),
          byUserRpc: new Map(),
          byAssistant: new Map(),
          pendingPreselects: pending,
        })
        await this.reload()
        // Clicking the trash button under one message opens multi-select with
        // that message already ticked (Doubao web behaviour), instead of
        // deleting straight away. Every pick queued while the digest loaded
        // is applied once it arrives.
        const queued = this.pendingPreselects
        this.pendingPreselects = []
        for (const pick of queued) this.selectFor(pick.messageId, pick.role)
      },
      /** Tick the checkbox that belongs to one concrete message id. */
      selectFor(messageId, role) {
        if (typeof messageId !== 'string' || messageId.length === 0) return false
        const turns = this.detail?.turns || []
        const turn = turns.find((row) =>
          role === 'user'
            ? (row.userMessageIds || []).includes(messageId) || (row.userRpcIds || []).includes(messageId)
            : (row.assistantMessageIds || []).includes(messageId))
        if (turn === undefined) return false
        const next = new Set(this.selection)
        next.add(`${turn.index}:${role === 'user' ? 'user' : 'assistant'}`)
        this.patch({ selection: next })
        return true
      },
      exit() {
        this.patch({ active: false, sessionId: null, detail: null, selection: new Set(), pendingPreselects: [], error: '' })
      },
      async reload() {
        if (!this.sessionId) return
        const sessionId = this.sessionId
        try {
          const data = await api(`messages?sessionId=${encodeURIComponent(sessionId)}`)
          this.patch({
            detail: { ...data, selection: undefined },
            loading: false,
            selection: new Set(),
          })
          this.index()
        } catch (exception) {
          this.patch({ loading: false, error: exception.message })
        }
      },
      toggle(key) {
        const next = new Set(this.selection)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        this.patch({ selection: next })
      },
    }

    function useInline() {
      const [, force] = useState(0)
      useEffect(() => inlineStore.subscribe(() => force((value) => value + 1)), [])
      return inlineStore
    }

    /** Doubao-style circular checkbox drawn in the message's left rail. */
    function RailCheck({ checked, label, onChange, top, left, box }) {
      return h(
        'div',
        { className: 'smx-rail-item' },
        h('div', {
          className: checked ? 'smx-rail-halo smx-rail-halo-on' : 'smx-rail-halo',
          style: box,
          'aria-hidden': 'true',
        }),
        h(
          'label',
          {
            className: 'smx-rail-mark',
            style: { top: `${top}px`, left: `${left}px` },
            title: label,
          },
          h('input', {
            type: 'checkbox',
            className: 'smx-rail-input',
            checked,
            onChange,
            'aria-label': label,
          }),
          h('span', { className: 'smx-rail-tick', 'aria-hidden': 'true' }),
        ),
      )
    }

    /**
     * Measure every rendered user/assistant seat and paint its checkbox in a
     * fixed left rail. Painting outside the React-owned message subtree keeps
     * the box alive when the message re-renders; a portal inserted there would
     * be wiped by the next reconciliation.
     */
    function useRailBoxes(store) {
      const [boxes, setBoxes] = useState([])
      const signature = useRef('')
      useEffect(() => {
        if (!store.active || store.detail === null || typeof document === 'undefined') {
          signature.current = ''
          setBoxes((previous) => (previous.length === 0 ? previous : []))
          return undefined
        }
        let frame = 0
        const measure = () => {
          frame = 0
          const seen = []
          for (const turn of store.detail.turns || []) {
            const turnId = String(turn.index)
            const user = document.querySelector(
              `[data-chat-turn="${turnId}"][data-chat-flow-kind="user"]`,
            )
            if (user) {
              const rect = user.getBoundingClientRect()
              if (rect.bottom > -40 && rect.top < window.innerHeight + 40) {
                seen.push({
                  key: `${turn.index}:user`,
                  top: rect.top + 9,
                  left: rect.left + 9,
                  box: {
                    top: `${rect.top - 4}px`,
                    left: `${rect.left - 8}px`,
                    width: `${rect.width + 16}px`,
                    height: `${rect.height + 8}px`,
                  },
                })
              }
            }
            const assistants = document.querySelectorAll(
              `[data-chat-turn="${turnId}"][data-chat-flow-kind="assistant-step"]`,
            )
            const assistant = assistants[assistants.length - 1]
            if (assistant) {
              const rect = assistant.getBoundingClientRect()
              if (rect.bottom > -40 && rect.top < window.innerHeight + 40) {
                seen.push({
                  key: `${turn.index}:assistant`,
                  top: rect.top - 7,
                  left: rect.left + 9,
                  box: {
                    top: `${rect.top - 10}px`,
                    left: `${rect.left - 10}px`,
                    width: `${rect.width + 20}px`,
                    height: `${rect.height + 14}px`,
                  },
                })
              }
            }
          }
          const nextSignature = JSON.stringify(seen)
          if (nextSignature === signature.current) return
          signature.current = nextSignature
          setBoxes(seen)
        }
        const schedule = () => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(measure)
        }
        measure()
        document.addEventListener('scroll', schedule, true)
        window.addEventListener('resize', schedule)
        const observer = new MutationObserver(schedule)
        observer.observe(document.body, { childList: true, subtree: true })
        // Switching conversations replaces the flow element; a 500ms tick
        // re-measures after that swap even when no mutation fires on the old
        // observed node. `measure` only commits when the signature changes.
        const ticker = window.setInterval(schedule, 500)
        return () => {
          document.removeEventListener('scroll', schedule, true)
          window.removeEventListener('resize', schedule)
          observer.disconnect()
          window.clearInterval(ticker)
          if (frame !== 0) window.cancelAnimationFrame(frame)
        }
      }, [store.active, store.detail])
      return boxes
    }

    function MessageRail({ store, translate }) {
      return useRailBoxes(store).map((box) => h(RailCheck, {
        key: box.key,
        top: box.top,
        left: box.left,
        checked: store.selection.has(box.key),
        label: translate('选择这条'),
        onChange: () => store.toggle(box.key),
        box: box.box,
      }))
    }

    function inlineMarkdown(store, translate = (key) => key) {
      const title = store.detail?.title || store.sessionId || ''
      const lines = [`# ${title}`, '']
      let ordinal = 0
      for (const turn of store.detail?.turns || []) {
        const user = store.selection.has(`${turn.index}:user`) ? visibleText(turn.user || '') : ''
        const bot = store.selection.has(`${turn.index}:assistant`) ? visibleText(turn.assistant || '') : ''
        if (!user && !bot) continue
        ordinal += 1
        lines.push(`## ${translate('第 {n} 轮').replace('{n}', String(ordinal))}`, '')
        if (user) lines.push(`**${translate('用户')}**`, '', user, '')
        if (bot) lines.push(`**${translate('助手')}**`, '', bot, '')
      }
      return lines.join('\n')
    }

    const UNDO_WINDOW_MS = 5 * 60 * 1000
    const UNDO_STORAGE_KEY = 'dsh-session-manager:undo'
    let inlineUndoNode = null

    /** True while the 5-minute undo toast is on screen (it owns the bottom slot). */
    function undoToastVisible() {
      return inlineUndoNode !== null && inlineUndoNode.isConnected !== false
    }

    function clearPersistedUndo() {
      try { localStorage.removeItem(UNDO_STORAGE_KEY) } catch {}
    }

    function showUndoToast(text, label, run, done) {
      if (typeof document === 'undefined') return
      if (inlineUndoNode !== null) inlineUndoNode.remove()
      const node = document.createElement('div')
      node.className = 'smx-toast smx-inline-toast'
      node.setAttribute('role', 'status')
      const body = document.createElement('span')
      body.className = 'smx-toast-text'
      body.textContent = text
      const action = document.createElement('button')
      action.type = 'button'
      action.className = 'smx-toast-action'
      action.textContent = label
      const closeButton = document.createElement('button')
      closeButton.type = 'button'
      closeButton.className = 'smx-toast-close'
      closeButton.setAttribute('aria-label', '关闭')
      closeButton.textContent = '×'
      let expired = false
      const close = () => {
        expired = true
        node.remove()
        if (inlineUndoNode === node) inlineUndoNode = null
      }
      action.addEventListener('click', async () => {
        action.disabled = true
        try {
          await run()
          body.textContent = done
          setTimeout(close, 2000)
        } catch (exception) {
          body.textContent = String(exception.message || exception)
          action.disabled = false
        }
      })
      closeButton.addEventListener('click', close)
      node.appendChild(body)
      node.appendChild(action)
      node.appendChild(closeButton)
      document.body.appendChild(node)
      inlineUndoNode = node
      node.title = '删除后 5 分钟内可撤销'
      setTimeout(() => {
        if (!expired) close()
      }, UNDO_WINDOW_MS)
    }

    let plainToastNode = null
    /** Short-lived body-level toast (errors and non-undoable confirmations). */
    function showPlainToast(text) {
      if (typeof document === 'undefined') return
      if (plainToastNode !== null) plainToastNode.remove()
      const node = document.createElement('div')
      // Never sit on top of the undo toast: a guard/error message arriving in
      // the 5-minute undo window used to cover it completely.
      node.className = undoToastVisible() ? 'smx-toast smx-inline-toast smx-toast-stacked' : 'smx-toast smx-inline-toast'
      node.setAttribute('role', 'status')
      node.textContent = text
      document.body.appendChild(node)
      plainToastNode = node
      setTimeout(() => {
        if (plainToastNode === node) plainToastNode = null
        node.remove()
      }, 3200)
    }

    function TrashIcon() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M4 7h16' }),
        h('path', { d: 'M10 11v6M14 11v6' }),
        h('path', { d: 'M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12' }),
        h('path', { d: 'M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3' }),
      )
    }

    /**
     * What a selection actually deletes. Deleting the user side of a turn takes
     * the whole turn with it (DSH cannot keep an assistant reply without its
     * prompt), so counts, the confirmation copy and the "keep at least one
     * message" guard must account for the reply that disappears too.
     */
    function deletionSummary(turns, selection) {
      const list = Array.isArray(turns) ? turns : []
      const totalMessages = list.reduce((sum, turn) => sum + (turn.user ? 1 : 0) + (turn.assistant ? 1 : 0), 0)
      const byIndex = new Map(list.map((turn) => [turn.index, turn]))
      const effective = new Set()
      let wholeTurn = false
      for (const key of selection || []) {
        const [rawIndex, role] = String(key).split(':')
        const turn = byIndex.get(Number(rawIndex))
        if (turn === undefined) continue
        if (role === 'user') {
          if (turn.user) effective.add(`${turn.index}:user`)
          // Only warn about taking the reply along when this turn actually has
          // one; a prompt whose reply is already gone is a plain 1-message delete.
          if (turn.assistant) {
            effective.add(`${turn.index}:assistant`)
            wholeTurn = true
          }
        } else if (role === 'assistant' && turn.assistant) {
          effective.add(`${turn.index}:assistant`)
        }
      }
      return { totalMessages, effectiveCount: effective.size, wholeTurn, remaining: totalMessages - effective.size }
    }

    function InlineBar({ translate, sessionId, deleteMessages, restoreMessages }) {
      const store = useInline()
      if (typeof sessionId === 'string' && sessionId.length > 0) activeSessionId = sessionId
      const [toast, setToast] = useState(null)
      const timer = useRef(null)
      const [busy, setBusy] = useState(false)
      const [confirm, setConfirm] = useState(null)
      useEffect(() => () => {
        if (timer.current !== null) clearTimeout(timer.current)
      }, [])
      // Opening another conversation ends the inline selection: the bar is
      // mounted by the composer of the conversation on screen, and a leftover
      // selection from the previous conversation would otherwise stay active
      // with its 删除 button acting on messages no longer visible.
      useEffect(() => {
        if (!store.active) return
        if (typeof sessionId !== 'string' || sessionId.length === 0) return
        if (store.sessionId !== sessionId) store.exit()
      }, [sessionId, store.active, store.sessionId])
      // A body-level flag reserves a left gutter while selection mode is open,
      // so the rail never overlaps assistant prose (Doubao's layout).
      useEffect(() => {
        if (store.active) setToast(null)
        if (!store.active) {
          setBusy(false)
          setConfirm(null)
        }
        if (typeof document === 'undefined') return undefined
        document.body.classList.toggle('smx-inline-on', store.active)
        return () => document.body.classList.remove('smx-inline-on')
      }, [store.active])
      if (!store.active) return null
      const count = store.selection.size
      const parts = [...store.selection].map((key) => {
        const turn = Number(String(key).split(':')[0])
        const role = String(key).split(':')[1]
        const row = (store.detail?.turns || []).find((item) => item && item.index === turn)
        const messageId = role === 'user' ? row?.userMessageId : row?.assistantMessageId
        return {
          turn,
          role,
          ...(typeof messageId === 'string' && messageId.length > 0 ? { messageId } : {}),
        }
      }).filter((part) => Number.isFinite(part.turn) && (part.role === 'user' || part.role === 'assistant'))
      const summary = deletionSummary(store.detail?.turns, store.selection)
      const deletedCount = summary.effectiveCount
      const say = (text, action) => {
        setToast({ text, action: action || null })
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => setToast(null), action ? 8000 : 2600)
      }
      const rail = store.active ? h(MessageRail, { store, translate }) : null
      const toastNode = toast
        ? h(
            'div',
            {
              className: undoToastVisible()
                ? 'smx-toast smx-inline-toast smx-toast-stacked'
                : 'smx-toast smx-inline-toast',
              role: 'status',
            },
            h('span', { className: 'smx-toast-text' }, toast.text),
            toast.action
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'smx-toast-action',
                    onClick: async () => {
                      try {
                        await toast.action.run()
                        setToast(null)
                      } catch (exception) {
                        say(String(exception.message || exception))
                      }
                    },
                  },
                  translate(toast.action.label),
                )
              : null,
          )
        : null
      const body = !store.active ? null : h(
        'div',
        { className: 'smx-inline-bar', role: 'toolbar' },
        h('span', { className: 'smx-inline-count' }, store.loading
          ? translate('加载中…')
          : translate('已选 {n} 条').replace('{n}', String(count))),
        h(
          'button',
          {
            type: 'button',
            className: 'smx-btn',
            disabled: count === 0,
            onClick: async () => {
              try {
                await copyText(inlineMarkdown(store, translate))
                say(translate('已复制 {n} 条消息').replace('{n}', String(count)))
              } catch (exception) {
                say(String(exception.message || exception))
              }
            },
          },
          translate('复制'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'smx-btn',
            disabled: count === 0,
            onClick: () => {
              const stem = (store.detail?.title || store.sessionId || 'session').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40)
              downloadText(`${stem}.md`, inlineMarkdown(store, translate))
              say(translate('导出完成'))
            },
          },
          translate('导出'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'smx-btn smx-btn-danger',
            disabled: count === 0 || busy,
            onClick: () => {
              if (parts.length === 0) return
              if (summary.remaining <= 0) {
                say(translate('至少保留一条消息；要清空请直接删除整个会话'))
                return
              }
              setConfirm({
                title: '删除选中的消息？',
                body: (summary.wholeTurn
                  ? translate('将删除 {n} 条消息（删除提问会连同该轮回复一起删除）；会话 ID 和标题保持不变。')
                  : translate('将删除 {n} 条消息，同一轮的提问与回复可分别保留；会话 ID 和标题保持不变。')).replace(
                  '{n}',
                  String(deletedCount),
                ),
                danger: true,
                confirm: '删除',
                run: async () => {
                  setBusy(true)
                  const sessionId = store.sessionId
                  try {
                    const data = await deleteMessages(sessionId, parts)
                    const message = translate('已删除 {n} 条消息').replace('{n}', String(deletedCount))
                    if (data && data.backup) {
                      // Refresh happens in place (reloadSessionInPlace): the
                      // host rebinds the live Session to the rewritten log and
                      // resync() repaints the transcript without a page reload.
                      showUndoToast(message, translate('撤销'), async () => {
                        await restoreMessages(sessionId, data.backup)
                      }, translate('已撤销删除'))
                    } else {
                      say(message)
                    }
                    setBusy(false)
                    await store.exit()
                  } catch (exception) {
                    say(translate('删除失败：{msg}').replace('{msg}', String(exception.message || exception)))
                    setBusy(false)
                  }
                },
              })
            },
          },
          translate('删除'),
        ),
        h('button', { type: 'button', className: 'smx-btn smx-btn-ghost', onClick: () => store.exit() }, translate('退出选择')),
        store.error ? h('span', { className: 'smx-error' }, store.error) : null,
      )
      const dialog = store.active
        ? h(ConfirmDialog, { request: confirm, translate, onClose: () => setConfirm(null) })
        : null
      if (!store.active && toastNode === null) return null
      if (createPortal !== null && typeof document !== 'undefined') {
        return createPortal(h(React.Fragment, null, rail, body, dialog, toastNode), document.body)
      }
      return h(React.Fragment, null, rail, body, dialog, toastNode)
    }

    function HeaderSelectButton({ sessionId, translate }) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      activeSessionId = sessionId
      return h(
        'button',
        {
          type: 'button',
          className: 'smx-header-select',
          onClick: () => {
            if (inlineStore.active && inlineStore.sessionId === sessionId) inlineStore.exit()
            else inlineStore.enter(sessionId)
          },
        },
        translate('多选消息'),
      )
    }

    /**
     * Trash button in the action row under every message (same row as 复制 /
     * 点赞 / 分支 / 用量). Like Doubao web, clicking it does NOT delete at
     * once: it switches the conversation into inline multi-select mode with
     * this message already ticked, so the batch bar's 删除 / 复制 / 导出 act on
     * it (and the user can tick more messages before confirming).
     */
    function MessageDeleteAction({ sessionId, messageId, role, translate }) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return null
      if (typeof messageId !== 'string' || messageId.length === 0) return null
      activeSessionId = sessionId
      const label = translate('删除这条消息')
      return h(
        'button',
        {
          type: 'button',
          className: 'smx-msgdel',
          title: label,
          'aria-label': label,
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            const preselect = { messageId, role: role === 'user' ? 'user' : 'assistant' }
            if (inlineStore.active && inlineStore.sessionId === sessionId) {
              if (!inlineStore.selectFor(messageId, preselect.role)) void inlineStore.enter(sessionId, preselect)
            } else {
              void inlineStore.enter(sessionId, preselect)
            }
          },
        },
        h(TrashIcon),
      )
    }

    /* ------------------------------------------------------------------ *
     * Turn (message) drawer.
     * ------------------------------------------------------------------ */

    const visibleText = (text) =>
      typeof text === 'string'
        ? text
            .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
            .replace(/Time sampled while preparing[^\n]*\n?/g, '')
            .replace(/Browser time zone[^\n]*\n?/g, '')
            .replace(/Elapsed since[^\n]*\n?/g, '')
            .trim()
        : text

    function TurnCard({ turn, ordinal, selection, translate, onToggleTurn, onToggleMessage }) {
      const messages = []
      if (turn.user) messages.push({ role: 'user', label: '用户', text: visibleText(turn.user) })
      if (turn.assistant) messages.push({ role: 'assistant', label: '助手', text: visibleText(turn.assistant) })
      const keys = messages.map((message) => `${turn.index}:${message.role}`)
      const checked = keys.length > 0 && keys.every((key) => selection.has(key))

      return h(
        'li',
        { className: checked ? 'smx-turn smx-turn-on' : 'smx-turn' },
        h(
          'label',
          { className: 'smx-turn-head' },
          h('input', {
            type: 'checkbox',
            checked,
            onChange: () => onToggleTurn(turn.index, keys),
            'aria-label': `${translate('第 {n} 轮').replace('{n}', String(ordinal))}`,
          }),
          h('span', { className: 'smx-turn-index' }, translate('第 {n} 轮').replace('{n}', String(ordinal))),
          h('span', { className: 'smx-turn-meta' }, formatTime(turn.startedAt)),
          turn.toolCalls > 0
            ? h('span', { className: 'smx-chip' }, translate('工具调用 {n} 次').replace('{n}', String(turn.toolCalls)))
            : null,
        ),
        h(
          'div',
          { className: 'smx-turn-body' },
          messages.map((message) => {
            const key = `${turn.index}:${message.role}`
            const picked = selection.has(key)
            return h(
              'div',
              {
                key: message.role,
                className: [
                  'smx-bubble',
                  message.role === 'user' ? 'smx-bubble-user' : 'smx-bubble-bot',
                  picked ? 'smx-bubble-on' : '',
                ].filter(Boolean).join(' '),
              },
              h(
                'div',
                { className: 'smx-bubble-head' },
                h('input', {
                  type: 'checkbox',
                  checked: picked,
                  onChange: () => onToggleMessage(key),
                  'aria-label': `${translate('第 {n} 轮').replace('{n}', String(ordinal))} · ${translate(message.label)}`,
                }),
                h('span', { className: 'smx-bubble-role' }, translate(message.label)),
              ),
              h('div', { className: 'smx-bubble-text' }, message.text),
            )
          }),
          messages.length === 0
            ? h('div', { className: 'smx-muted' }, translate('（这一轮没有可导出的文本）'))
            : null,
        ),
      )
    }

    function MessagesDrawer({ detail, translate, onClose, onRefresh, onSessionChanged, onToast }) {
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [confirm, setConfirm] = useState(null)

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape' && confirm === null) onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [confirm, onClose])

      if (detail === null) return null
      // Selection holds message keys ("<turn>:user" / "<turn>:assistant").
      // Copy / export and delete all operate on exactly those messages.
      const selection = detail.selection || new Set()
      const turnOf = (key) => Number(String(key).split(':')[0])
      const selectedTurns = [...new Set([...selection].map(turnOf).filter(Number.isFinite))]
      const selectedParts = [...selection].map((key) => {
        const turn = turnOf(key)
        const role = String(key).split(':')[1]
        const row = (detail.turns || []).find((item) => item && item.index === turn)
        const messageId = role === 'user' ? row?.userMessageId : row?.assistantMessageId
        return {
          turn,
          role,
          ...(typeof messageId === 'string' && messageId.length > 0 ? { messageId } : {}),
        }
      }).filter((part) => Number.isFinite(part.turn) && (part.role === 'user' || part.role === 'assistant'))
      const summary = deletionSummary(detail.turns, selection)

      const toggleMessage = (key) => {
        const next = new Set(selection)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        detail.setSelection(next)
      }

      const toggleTurn = (index, keys) => {
        const next = new Set(selection)
        const on = keys.length > 0 && keys.every((key) => next.has(key))
        for (const key of keys) {
          if (on) next.delete(key)
          else next.add(key)
        }
        detail.setSelection(next)
      }

      const allKeys = detail.turns.flatMap((turn) =>
        [turn.user ? `${turn.index}:user` : null, turn.assistant ? `${turn.index}:assistant` : null].filter(Boolean),
      )
      const allSelected = allKeys.length > 0 && allKeys.every((key) => selection.has(key))

      const requirement = async (operation, payload) => {
        setBusy(operation)
        setError('')
        try {
          return await api(operation, payload)
        } catch (exception) {
          setError(exception.message)
          throw exception
        } finally {
          setBusy('')
        }
      }

      const buildMarkdown = () => {
        const lines = [`# ${detail.title || detail.sessionId}`, '']
        let ordinal = 0
        for (const turn of detail.turns) {
          ordinal += 1
          const picked = []
          if (turn.user && selection.has(`${turn.index}:user`)) picked.push([translate('用户'), turn.user])
          if (turn.assistant && selection.has(`${turn.index}:assistant`)) picked.push([translate('助手'), turn.assistant])
          if (picked.length === 0) continue
          lines.push(`## ${translate('第 {n} 轮').replace('{n}', String(ordinal))}`, '')
          for (const [role, text] of picked) lines.push(`**${role}**`, '', text, '')
        }
        return lines.join('\n')
      }

      const exportTurns = async (mode) => {
        try {
          const data = await requirement('messages/export', {
            sessionId: detail.sessionId,
            ...(selectedTurns.length > 0 ? { turns: selectedTurns } : {}),
          })
          if (mode === 'copy') {
            await copyText(data.markdown)
            onToast(translate('复制到剪贴板成功'))
          } else {
            downloadText(data.filename, data.markdown)
            onToast(translate('导出完成'))
          }
        } catch {
          /* the error banner already shows the reason */
        }
      }

      const exportSelected = async (mode) => {
        if (selection.size === 0) return exportTurns(mode)
        const markdown = buildMarkdown()
        if (mode === 'copy') {
          await copyText(markdown)
          onToast(translate('已复制 {n} 条消息').replace('{n}', String(selection.size)))
          return
        }
        const stem = (detail.title || detail.sessionId).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 40)
        downloadText(`${stem}.md`, markdown)
        onToast(translate('导出完成'))
      }

      const removeTurns = () => {
        if (selectedParts.length === 0) return
        if (summary.remaining <= 0) {
          setError(translate('至少保留一条消息；要清空请直接删除整个会话'))
          return
        }
        setConfirm({
          title: '删除选中的消息？',
          body: (summary.wholeTurn
            ? translate('将删除 {n} 条消息（删除提问会连同该轮回复一起删除）；会话日志会被重写并保留备份。')
            : translate('将删除 {n} 条消息，同一轮的提问与回复可分别保留；会话日志会被重写并保留备份。')).replace(
            '{n}',
            String(summary.effectiveCount),
          ),
          danger: true,
          confirm: '删除',
          run: async () => {
            try {
              const data = await requirement('messages/delete', { sessionId: detail.sessionId, messages: selectedParts })
              onToast(
                translate('已删除 {n} 条消息').replace('{n}', String(summary.effectiveCount)),
                data && data.backup
                  ? {
                      label: translate('撤销'),
                      run: async () => {
                        await requirement('messages/restore', { sessionId: detail.sessionId, backup: data.backup })
                        onToast(translate('已撤销删除'))
                        onRefresh()
                        if (typeof onSessionChanged === 'function') onSessionChanged(detail.sessionId)
                      },
                    }
                  : null,
              )
              onRefresh()
              if (typeof onSessionChanged === 'function') onSessionChanged(detail.sessionId)
            } catch {
              /* shown below */
            }
          },
        })
      }

      return h(
        'div',
        { className: 'smx-mask', onClick: onClose },
        h(
          'aside',
          {
            className: 'smx-drawer',
            role: 'dialog',
            'aria-modal': 'true',
            onClick: (event) => event.stopPropagation(),
          },
          h(
            'header',
            { className: 'smx-drawer-head' },
            h(
              'div',
              { className: 'smx-drawer-titles' },
              h('div', { className: 'smx-drawer-title' }, detail.title || detail.sessionId),
              h(
                'div',
                { className: 'smx-drawer-sub' },
                `${translate('{n} 轮').replace('{n}', String(detail.turns.length))} · ${translate('共 {n} 个事件').replace('{n}', String(detail.totalEvents ?? 0))}`,
              ),
            ),
            h('button', { type: 'button', className: 'smx-btn smx-btn-ghost', onClick: onClose }, translate('返回')),
          ),
          h(
            'div',
            { className: 'smx-drawer-bar' },
            h(
              'label',
              { className: 'smx-checkline' },
              h('input', {
                type: 'checkbox',
                checked: allSelected,
                onChange: () => {
                  detail.setSelection(allSelected ? new Set() : new Set(allKeys))
                },
              }),
              selection.size > 0
                ? translate('已选 {n} 条').replace('{n}', String(selection.size))
                : translate('全选'),
            ),
            h('span', { className: 'smx-grow' }),
            h(
              'button',
              {
                type: 'button',
                className: 'smx-btn',
                disabled: busy !== '',
                onClick: () => exportSelected('copy'),
              },
              translate('复制'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'smx-btn',
                disabled: busy !== '',
                onClick: () => exportSelected('download'),
              },
              translate('导出 Markdown'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'smx-btn smx-btn-danger',
                disabled: busy !== '' || selectedTurns.length === 0,
                onClick: removeTurns,
              },
              translate('删除消息'),
            ),
          ),
          error ? h('div', { className: 'smx-error' }, translate('操作失败：{msg}').replace('{msg}', error)) : null,
          h(
            'div',
            { className: 'smx-drawer-body' },
            detail.loading
              ? h('div', { className: 'smx-muted' }, translate('加载中…'))
              : detail.turns.length === 0
                ? h('div', { className: 'smx-muted' }, translate('这个对话还没有消息'))
                : h(
                    'ul',
                    { className: 'smx-turns' },
                    detail.turns.map((turn, position) =>
                      h(TurnCard, {
                        key: turn.index,
                        turn,
                        ordinal: position + 1,
                        selection,
                        translate,
                        onToggleTurn: toggleTurn,
                        onToggleMessage: toggleMessage,
                      }),
                    ),
                  ),
          ),
          h(ConfirmDialog, { request: confirm, translate, onClose: () => setConfirm(null) }),
        ),
      )
    }

    /* ------------------------------------------------------------------ *
     * The Settings section.
     * ------------------------------------------------------------------ */

    function Section({ translate, onSessionChanged }) {
      const [rows, setRows] = useState([])
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [tab, setTab] = useState('sessions')
      const [query, setQuery] = useState('')
      const [scope, setScope] = useState('all')
      const [selection, setSelection] = useState(() => new Set())
      const [anchor, setAnchor] = useState(-1)
      const [busy, setBusy] = useState('')
      const [trash, setTrash] = useState([])
      const [trashSelection, setTrashSelection] = useState(() => new Set())
      const [detail, setDetail] = useState(null)
      const [confirm, setConfirm] = useState(null)
      const [toast, setToast] = useState(null)

      const toastTimer = useRef(null)
      useEffect(() => () => {
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
      }, [])
      const say = useCallback((text, action) => {
        setToast({ text, action: action || null })
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        // An undo toast lives for the whole undo window, same as the inline
        // selection toast; plain confirmations disappear quickly.
        toastTimer.current = setTimeout(() => setToast(null), action ? UNDO_WINDOW_MS : 2600)
      }, [])

      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          const data = await api('list')
          setRows(data.rows || [])
          setSelection((previous) => {
            const alive = new Set()
            for (const row of data.rows || []) if (previous.has(row.id)) alive.add(row.id)
            return alive
          })
        } catch (exception) {
          setError(exception.message)
        } finally {
          setLoading(false)
        }
      }, [])

      const loadTrash = useCallback(async () => {
        try {
          const data = await api('trash')
          setTrash(data.items || [])
        } catch (exception) {
          setError(exception.message)
        }
      }, [])

      useEffect(() => {
        load()
        loadTrash()
      }, [load, loadTrash])

      useEffect(() => {
        if (tab === 'trash') loadTrash()
      }, [tab, loadTrash])

      const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return rows.filter((row) => {
          if (scope === 'live' && !row.live) return false
          if (scope === 'archived' && !row.archived) return false
          if (!needle) return true
          return [row.title, row.id, row.cwd, row.workspaceTitle]
            .filter((field) => typeof field === 'string')
            .some((field) => field.toLowerCase().includes(needle))
        })
      }, [rows, query, scope])

      const selectedIds = [...selection]

      const toggleRow = (row, position, additive) => {
        setSelection((previous) => {
          const next = new Set(previous)
          if (additive && anchor >= 0) {
            const from = Math.min(anchor, position)
            const to = Math.max(anchor, position)
            for (let index = from; index <= to; index += 1) {
              const target = filtered[index]
              if (target !== undefined) next.add(target.id)
            }
          } else if (next.has(row.id)) {
            next.delete(row.id)
          } else {
            next.add(row.id)
          }
          return next
        })
        setAnchor(position)
      }

      const allVisibleSelected = filtered.length > 0 && filtered.every((row) => selection.has(row.id))

      const act = async (operation, payload) => {
        setBusy(operation)
        setError('')
        try {
          const data = await api(operation, payload)
          const failed = typeof data.failed === 'number' ? data.failed : 0
          const firstError = (data.results || []).find((row) => row.error)
          if (failed > 0) {
            say(
              translate('有 {n} 个操作失败：{msg}')
                .replace('{n}', String(failed))
                .replace('{msg}', firstError ? firstError.error : ''),
            )
          } else {
            say(translate('操作完成'))
          }
          return data
        } catch (exception) {
          setError(exception.message)
          return undefined
        } finally {
          setBusy('')
        }
      }

      const confirmBatch = (kind) => {
        if (selectedIds.length === 0) return
        if (kind === 'delete') {
          setConfirm({
            title: '删除选中的会话？',
            body: translate('将把 {n} 个会话移入回收站，30 天内可以恢复。').replace('{n}', String(selectedIds.length)),
            danger: true,
            confirm: '移入回收站',
            run: async () => {
              await act('delete', { ids: selectedIds })
              setSelection(new Set())
              load()
            },
          })
          return
        }
        const copy = {
          archive: ['批量归档这些会话？', '归档', '归档'],
          unarchive: ['批量取消归档这些会话？', '取消归档', '取消归档'],
          pin: ['批量置顶这些会话？', '置顶', '置顶'],
          unpin: ['批量取消置顶这些会话？', '取消置顶', '取消置顶'],
        }[kind]
        setConfirm({
          title: copy[0],
          body: translate('已选 {n} 个').replace('{n}', String(selectedIds.length)),
          confirm: copy[1],
          run: async () => {
            await act(kind, { ids: selectedIds })
            setSelection(new Set())
            load()
          },
        })
      }

      const exportList = () => {
        const header = ['title', 'id', 'workspace', 'cwd', 'updatedAt', 'sizeBytes', 'archived'].join('\t')
        const lines = filtered.map((row) =>
          [
            row.title,
            row.id,
            row.workspaceTitle || '',
            row.cwd || '',
            typeof row.updatedAt === 'number' ? new Date(row.updatedAt).toISOString() : '',
            row.sizeBytes ?? '',
            row.archived ? '1' : '0',
          ].join('\t'),
        )
        downloadText('dsh-sessions.tsv', `${header}\n${lines.join('\n')}\n`)
        say(translate('导出完成'))
      }

      const openMessages = async (row) => {
        setDetail({ loading: true, sessionId: row.id, title: row.title, turns: [], selection: new Set(), totalEvents: 0 })
        try {
          const data = await api(`messages?sessionId=${encodeURIComponent(row.id)}`)
          setDetail({ ...data, loading: false, selection: new Set() })
        } catch (exception) {
          setDetail(null)
          setError(exception.message)
        }
      }

      const refreshDetail = async () => {
        if (detail === null) return
        try {
          const data = await api(`messages?sessionId=${encodeURIComponent(detail.sessionId)}`)
          setDetail({ ...data, loading: false, selection: new Set() })
        } catch (exception) {
          setError(exception.message)
        }
      }

      const toggleTrash = (trashId) => {
        setTrashSelection((previous) => {
          const next = new Set(previous)
          if (next.has(trashId)) next.delete(trashId)
          else next.add(trashId)
          return next
        })
      }

      const trashIds = [...trashSelection]

      const restoreSelected = async () => {
        if (trashIds.length === 0) return
        await act('restore', { trashIds })
        setTrashSelection(new Set())
        loadTrash()
        load()
      }

      const purgeSelected = () => {
        if (trashIds.length === 0) return
        setConfirm({
          title: '彻底删除这些条目？',
          body: translate('删除后无法恢复。'),
          danger: true,
          confirm: '彻底删除',
          run: async () => {
            await act('purge', { trashIds })
            setTrashSelection(new Set())
            loadTrash()
          },
        })
      }

      const rowActions = (row) => [
        h(
          'button',
          {
            type: 'button',
            key: 'messages',
            className: 'smx-btn smx-btn-ghost',
            onClick: () => openMessages(row),
          },
          translate('消息'),
        ),
        h(
          'button',
          {
            type: 'button',
            key: 'delete',
            className: 'smx-btn smx-btn-ghost smx-btn-danger-text',
            onClick: () =>
              setConfirm({
                title: '删除选中的会话？',
                body: translate('将把 {n} 个会话移入回收站，30 天内可以恢复。').replace('{n}', '1'),
                danger: true,
                confirm: '移入回收站',
                run: async () => {
                  await act('delete', { ids: [row.id] })
                  load()
                },
              }),
          },
          translate('删除'),
        ),
      ]

      return h(
        'section',
        { className: 'smx-root' },
        h('h2', { className: 'smx-title' }, translate('会话管理')),
        h('p', { className: 'smx-intro' }, translate('统一管理这台机器上的对话：批量删除、归档、置顶，以及逐条清理对话里的消息。')),

        h(
          'div',
          { className: 'smx-tabs', role: 'tablist' },
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'sessions',
              className: tab === 'sessions' ? 'smx-tab smx-tab-on' : 'smx-tab',
              onClick: () => setTab('sessions'),
            },
            `${translate('所有对话（{n}）').replace('{n}', String(rows.length))}`,
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': tab === 'trash',
              className: tab === 'trash' ? 'smx-tab smx-tab-on' : 'smx-tab',
              onClick: () => setTab('trash'),
            },
            `${translate('回收站（{n}）').replace('{n}', String(trash.length))}`,
          ),
        ),

        error ? h('div', { className: 'smx-error' }, error) : null,

        tab === 'sessions'
          ? h(
              'div',
              { className: 'smx-panel' },
              h(
                'div',
                { className: 'smx-toolbar' },
                h('input', {
                  className: 'smx-search',
                  type: 'search',
                  value: query,
                  placeholder: translate('搜索标题、ID 或路径'),
                  onChange: (event) => setQuery(event.target.value),
                }),
                h(
                  'select',
                  { className: 'smx-select', value: scope, onChange: (event) => setScope(event.target.value) },
                  h('option', { value: 'all' }, translate('全部')),
                  h('option', { value: 'live' }, translate('进行中')),
                  h('option', { value: 'archived' }, translate('已归档')),
                ),
                h('button', { type: 'button', className: 'smx-btn', onClick: load, disabled: loading }, translate('刷新')),
                h('button', { type: 'button', className: 'smx-btn', onClick: exportList }, translate('导出清单')),
              ),

              h(
                'div',
                { className: 'smx-batch' },
                h(
                  'label',
                  { className: 'smx-checkline' },
                  h('input', {
                    type: 'checkbox',
                    checked: allVisibleSelected,
                    onChange: () =>
                      setSelection(allVisibleSelected ? new Set() : new Set(filtered.map((row) => row.id))),
                  }),
                  selectedIds.length > 0
                    ? translate('已选 {n} 个').replace('{n}', String(selectedIds.length))
                    : translate('全选'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'smx-btn',
                    disabled: selectedIds.length === 0,
                    onClick: () =>
                      setSelection(
                        new Set(filtered.filter((row) => !selection.has(row.id)).map((row) => row.id)),
                      ),
                  },
                  translate('反选'),
                ),
                h('span', { className: 'smx-grow' }),
                h('button', { type: 'button', className: 'smx-btn', disabled: selectedIds.length === 0 || busy !== '', onClick: () => confirmBatch('archive') }, translate('归档')),
                h('button', { type: 'button', className: 'smx-btn', disabled: selectedIds.length === 0 || busy !== '', onClick: () => confirmBatch('unarchive') }, translate('取消归档')),
                h('button', { type: 'button', className: 'smx-btn', disabled: selectedIds.length === 0 || busy !== '', onClick: () => confirmBatch('pin') }, translate('置顶')),
                h('button', { type: 'button', className: 'smx-btn', disabled: selectedIds.length === 0 || busy !== '', onClick: () => confirmBatch('unpin') }, translate('取消置顶')),
                h(
                  'button',
                  { type: 'button', className: 'smx-btn smx-btn-danger', disabled: selectedIds.length === 0 || busy !== '', onClick: () => confirmBatch('delete') },
                  translate('删除'),
                ),
              ),

              loading && rows.length === 0
                ? h('div', { className: 'smx-muted' }, translate('加载中…'))
                : filtered.length === 0
                  ? h('div', { className: 'smx-muted' }, rows.length === 0 ? translate('还没有对话') : translate('没有匹配的对话'))
                  : h(
                      'ul',
                      { className: 'smx-rows' },
                      filtered.map((row, position) =>
                        h(
                          'li',
                          { key: row.id, className: selection.has(row.id) ? 'smx-row smx-row-on' : 'smx-row' },
                          h('input', {
                            type: 'checkbox',
                            className: 'smx-row-check',
                            checked: selection.has(row.id),
                            onChange: (event) => toggleRow(row, position, event.nativeEvent.shiftKey),
                            'aria-label': row.title,
                          }),
                          h(
                            'div',
                            { className: 'smx-row-main' },
                            h(
                              'div',
                              { className: 'smx-row-title' },
                              h('span', { className: 'smx-row-name' }, row.title),
                              row.live ? h('span', { className: 'smx-chip smx-chip-live' }, translate('运行中')) : null,
                              row.pinned ? h('span', { className: 'smx-chip' }, translate('已置顶')) : null,
                              row.archived ? h('span', { className: 'smx-chip' }, translate('已归档')) : null,
                            ),
                            h(
                              'div',
                              { className: 'smx-row-meta' },
                              h('span', null, row.workspaceTitle || translate('未分组')),
                              h('span', { className: 'smx-dot' }, '·'),
                              h('span', null, formatTime(row.updatedAt)),
                              h('span', { className: 'smx-dot' }, '·'),
                              h('span', null, formatBytes(row.sizeBytes)),
                              h('span', { className: 'smx-dot' }, '·'),
                              h('span', { className: 'smx-id', title: row.id }, row.id),
                            ),
                          ),
                          h('div', { className: 'smx-row-actions' }, ...rowActions(row)),
                        ),
                      ),
                    ),
            )
          : h(
              'div',
              { className: 'smx-panel' },
              h(
                'div',
                { className: 'smx-batch' },
                h(
                  'label',
                  { className: 'smx-checkline' },
                  h('input', {
                    type: 'checkbox',
                    checked: trash.length > 0 && trashIds.length === trash.length,
                    onChange: () => setTrashSelection(trashIds.length === trash.length ? new Set() : new Set(trash.map((item) => item.trashId))),
                  }),
                  translate('已选 {n} 个').replace('{n}', String(trashIds.length)),
                ),
                h('span', { className: 'smx-grow' }),
                h('button', { type: 'button', className: 'smx-btn', disabled: trashIds.length === 0, onClick: restoreSelected }, translate('恢复')),
                h('button', { type: 'button', className: 'smx-btn smx-btn-danger', disabled: trashIds.length === 0, onClick: purgeSelected }, translate('彻底删除')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'smx-btn smx-btn-danger',
                    disabled: trash.length === 0,
                    onClick: () =>
                      setConfirm({
                        title: '清空回收站？',
                        body: translate('回收站里的会话会被永久删除，无法恢复。'),
                        danger: true,
                        confirm: '清空回收站',
                        run: async () => {
                          await act('purge', { trashIds: trash.map((item) => item.trashId) })
                          setTrashSelection(new Set())
                          loadTrash()
                        },
                      }),
                  },
                  translate('清空回收站'),
                ),
              ),
              trash.length === 0
                ? h('div', { className: 'smx-muted' }, translate('回收站是空的'))
                : h(
                    'ul',
                    { className: 'smx-rows' },
                    trash.map((item) =>
                      h(
                        'li',
                        { key: item.trashId, className: trashSelection.has(item.trashId) ? 'smx-row smx-row-on' : 'smx-row' },
                        h('input', {
                          type: 'checkbox',
                          className: 'smx-row-check',
                          checked: trashSelection.has(item.trashId),
                          onChange: () => toggleTrash(item.trashId),
                          'aria-label': item.title,
                        }),
                        h(
                          'div',
                          { className: 'smx-row-main' },
                          h('div', { className: 'smx-row-title' }, h('span', { className: 'smx-row-name' }, item.title)),
                          h(
                            'div',
                            { className: 'smx-row-meta' },
                            h('span', null, translate('删除于 {time}').replace('{time}', formatTime(item.deletedAt))),
                            h('span', { className: 'smx-dot' }, '·'),
                            h('span', null, translate('剩余 {n} 天').replace('{n}', String(Math.max(0, Math.ceil((item.expiresAt - Date.now()) / 86400000))))),
                            h('span', { className: 'smx-dot' }, '·'),
                            h('span', null, formatBytes(item.sizeBytes)),
                          ),
                        ),
                        h('div', { className: 'smx-row-actions' },
                          h('button', { type: 'button', className: 'smx-btn smx-btn-ghost', onClick: async () => { await act('restore', { trashIds: [item.trashId] }); loadTrash(); load() } }, translate('恢复')),
                          h('button', { type: 'button', className: 'smx-btn smx-btn-ghost smx-btn-danger-text', onClick: () => setConfirm({ title: '彻底删除这些条目？', body: translate('删除后无法恢复。'), danger: true, confirm: '彻底删除', run: async () => { await act('purge', { trashIds: [item.trashId] }); loadTrash() } }) }, translate('彻底删除')),
                        ),
                      ),
                    ),
                  ),
            ),

        h(
          'div',
          { className: 'smx-foot' },
          tab === 'trash'
            ? translate('回收站共 {n} 项').replace('{n}', String(trash.length))
            : translate('共 {n} 个对话').replace('{n}', String(rows.length)),
        ),

        detail
          ? h(MessagesDrawer, {
              detail: { ...detail, setSelection: (next) => setDetail((current) => (current === null ? null : { ...current, selection: next })) },
              translate,
              onClose: () => setDetail(null),
              onRefresh: () => {
                refreshDetail()
                load()
              },
              onToast: say,
              onSessionChanged,
            })
          : null,

        h(ConfirmDialog, { request: confirm, translate, onClose: () => setConfirm(null) }),
        h(Toast, {
          text: toast ? toast.text : '',
          action: toast ? toast.action : null,
          translate,
          onClose: () => setToast(null),
        }),
      )
    }

    const CSS = `
.smx-root {
  --smx-fg: var(--dsw-alias-label-primary, #1f2329);
  --smx-fg2: var(--dsw-alias-label-secondary, #646a73);
  --smx-fg3: var(--dsw-alias-label-tertiary, #8f959e);
  --smx-line: var(--dsw-alias-border-l2, rgba(31,35,41,.14));
  --smx-hover: var(--dsw-alias-interactive-bg-hover, rgba(31,35,41,.06));
  --smx-hover-danger: var(--dsw-alias-interactive-bg-hover-danger, rgba(245,63,63,.08));
  --smx-surface: var(--dsw-alias-bg-layer-3, #fff);
  --smx-error: var(--dsw-alias-state-error-primary, #d83931);
  --smx-accent: var(--dsw-alias-brand-primary, #3370ff);
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 860px;
  color: var(--smx-fg);
  font-size: 13px;
  line-height: 1.5;
}
.smx-title { margin: 0; font-size: 18px; font-weight: 600; }
.smx-intro { margin: 0; color: var(--smx-fg3); }
.smx-tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--smx-line); padding-bottom: 6px; }
.smx-tab {
  font: inherit; padding: 4px 12px; border-radius: 999px; border: 1px solid transparent;
  background: transparent; color: var(--smx-fg2); cursor: pointer;
}
.smx-tab:hover { background: var(--smx-hover); }
.smx-tab-on { color: var(--smx-fg); border-color: var(--smx-line); background: var(--smx-hover); font-weight: 600; }
.smx-panel { display: flex; flex-direction: column; gap: 10px; }
.smx-toolbar { display: flex; gap: 8px; align-items: center; }
.smx-search, .smx-select {
  font: inherit; color: var(--smx-fg); background: var(--smx-surface);
  border: 1px solid var(--smx-line); border-radius: 8px; padding: 5px 10px; outline: none; min-width: 0;
}
.smx-search { flex: 1; }
.smx-search:focus, .smx-select:focus { border-color: var(--smx-fg3); }
.smx-batch { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.smx-grow { flex: 1; }
.smx-checkline { display: inline-flex; gap: 6px; align-items: center; color: var(--smx-fg2); }
.smx-btn {
  font: inherit; padding: 3px 11px; border-radius: 8px; border: 1px solid var(--smx-line);
  background: transparent; color: var(--smx-fg); cursor: pointer; line-height: 22px;
}
.smx-btn:hover:not(:disabled) { background: var(--smx-hover); }
.smx-btn:disabled { opacity: .45; cursor: not-allowed; }
.smx-btn-primary { background: var(--smx-accent); color: #fff; border-color: transparent; }
.smx-btn-primary:hover:not(:disabled) { opacity: .9; background: var(--smx-accent); }
.smx-btn-danger { color: var(--smx-error); border-color: var(--smx-error); }
.smx-btn-danger:hover:not(:disabled) { background: var(--smx-hover-danger); }
.smx-btn-ghost { border-color: transparent; }
.smx-btn-danger-text { color: var(--smx-error); }
.smx-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.smx-row {
  display: flex; gap: 10px; align-items: center; padding: 8px 6px;
  border-bottom: 1px solid var(--smx-line); border-radius: 8px;
}
.smx-row:hover { background: var(--smx-hover); }
.smx-row-on { background: var(--smx-hover); }
.smx-row-check { flex: none; }
.smx-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.smx-row-title { display: flex; gap: 6px; align-items: center; min-width: 0; flex-wrap: wrap; }
.smx-row-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.smx-row-meta { display: flex; gap: 6px; align-items: center; color: var(--smx-fg3); font-size: 12px; min-width: 0; overflow: hidden; }
.smx-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; opacity: .75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.smx-dot { opacity: .5; }
.smx-chip {
  font-size: 11px; line-height: 18px; padding: 0 7px; border-radius: 999px;
  border: 1px solid var(--smx-line); color: var(--smx-fg2); background: transparent; white-space: nowrap;
}
.smx-chip-live { color: var(--smx-fg); border-color: var(--smx-fg3); }
.smx-row-actions { display: flex; gap: 2px; flex: none; }
.smx-muted { color: var(--smx-fg3); padding: 16px 4px; }
.smx-error { color: var(--smx-error); font-size: 12px; overflow-wrap: anywhere; }
.smx-foot { color: var(--smx-fg3); font-size: 12px; }

.smx-mask {
  --smx-fg: var(--dsw-alias-label-primary, #1f2329);
  --smx-fg3: var(--dsw-alias-label-tertiary, #8f959e);
  --smx-surface: var(--dsw-alias-bg-layer-3, #fff);
  --smx-error: var(--dsw-alias-state-error-primary, #d83931);
  --smx-hover-danger: var(--dsw-alias-interactive-bg-hover-danger, rgba(245,63,63,.08));
  position: fixed; inset: 0; background: rgba(0,0,0,.32); z-index: 1000;
  display: flex; align-items: center; justify-content: center; padding: 24px;
}
.smx-dialog {
  background: var(--smx-surface, #fff); color: var(--smx-fg, #1f2329);
  border-radius: 14px; padding: 18px 20px; width: min(420px, 100%);
  box-shadow: 0 16px 48px rgba(0,0,0,.22); display: flex; flex-direction: column; gap: 10px;
}
.smx-dialog-title { font-size: 15px; font-weight: 600; }
.smx-dialog-body { color: var(--smx-fg3, #8f959e); font-size: 13px; }
.smx-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }

.smx-drawer {
  position: fixed; top: 0; right: 0; bottom: 0; width: min(680px, 100%);
  background: var(--smx-surface, #fff); color: var(--smx-fg, #1f2329);
  box-shadow: -12px 0 40px rgba(0,0,0,.18); display: flex; flex-direction: column;
}
.smx-drawer-head { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--smx-line, rgba(31,35,41,.14)); }
.smx-drawer-titles { flex: 1; min-width: 0; }
.smx-drawer-title { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.smx-drawer-sub { color: var(--smx-fg3, #8f959e); font-size: 12px; }
.smx-drawer-bar { display: flex; gap: 6px; align-items: center; padding: 10px 18px; border-bottom: 1px solid var(--smx-line, rgba(31,35,41,.14)); flex-wrap: wrap; }
.smx-drawer-body { flex: 1; overflow: auto; padding: 12px 18px 24px; }
.smx-turns { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.smx-turn { border: 1px solid var(--smx-line, rgba(31,35,41,.14)); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.smx-turn-on { border-color: var(--smx-fg3, #8f959e); background: var(--smx-hover, rgba(31,35,41,.06)); }
.smx-turn-head { display: flex; gap: 8px; align-items: center; color: var(--smx-fg2, #646a73); font-size: 12px; }
.smx-turn-index { font-weight: 600; color: var(--smx-fg, #1f2329); }
.smx-turn-meta { margin-left: auto; color: var(--smx-fg3, #8f959e); }
.smx-turn-body { display: flex; flex-direction: column; gap: 8px; }
.smx-bubble { border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; }
.smx-bubble-user { background: var(--smx-hover, rgba(31,35,41,.06)); align-self: flex-end; max-width: 88%; }
.smx-bubble-bot { background: transparent; border: 1px dashed var(--smx-line, rgba(31,35,41,.14)); }
.smx-bubble-role { font-size: 11px; color: var(--smx-fg3, #8f959e); }
.smx-bubble-head { display: flex; align-items: center; gap: 6px; }
.smx-header-select {
  border: 1px solid var(--smx-line, rgba(31,35,41,.14)); background: transparent;
  color: var(--smx-fg2, #646a73); border-radius: 6px; padding: 3px 10px;
  font: inherit; font-size: 12px; cursor: pointer; height: 26px;
}
.smx-header-select:hover { background: var(--smx-hover, rgba(31,41,55,.08)); }
/* Trash button appended to DSH's per-message action row (copy / like / branch). */
.smx-msgdel {
  width: 28px; height: 28px; padding: 6px; border: 0; border-radius: 8px;
  background: transparent; color: var(--dsw-alias-label-tertiary, #81858c);
  display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; flex: none; box-sizing: border-box;
}
.smx-msgdel:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(31,35,41,.06));
  color: var(--dsw-alias-state-error-primary, #d83931);
}
.smx-msgdel:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #4e6bff); outline-offset: 1px; }
.smx-msgdel svg { width: 16px; height: 16px; display: block; }
.smx-floating-error {
  position: fixed; left: 50%; top: 18px; transform: translateX(-50%);
  z-index: 1300; max-width: 640px; box-shadow: 0 8px 24px rgba(0,0,0,.18);
}
.smx-bubble-on {
  background: rgba(77,107,254,.06);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary, #4e6bff), 0 4px 14px rgba(31,35,41,.08);
}
.smx-toast-text { flex: 1 1 auto; }
.smx-toast-action {
  border: 0; background: transparent; padding: 0 2px; cursor: pointer;
  color: #9db4ff; font: inherit; font-weight: 600;
}
.smx-toast-close {
  border: 0; background: transparent; padding: 0 2px 0 6px; cursor: pointer;
  color: rgba(255,255,255,.55); font: inherit; line-height: 1;
}
.smx-bubble-text { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }

.smx-toast {
  position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
  background: rgba(23,23,23,.92); color: #fff; font-size: 13px; padding: 8px 16px;
  border-radius: 999px; z-index: 1300; pointer-events: auto;
}
@media (prefers-color-scheme: dark) {
  .smx-mask {
    --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
    --smx-fg3: var(--dsw-alias-label-tertiary, #8b8b8b);
    --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
  }
  .smx-root {
    --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
    --smx-fg2: var(--dsw-alias-label-secondary, #b4b4b4);
    --smx-fg3: var(--dsw-alias-label-tertiary, #8b8b8b);
    --smx-line: var(--dsw-alias-border-l2, rgba(255,255,255,.16));
    --smx-hover: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08));
    --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
  }
  .smx-inline-bar {
    --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
    --smx-fg2: var(--dsw-alias-label-secondary, #b4b4b4);
    --smx-line: var(--dsw-alias-border-l2, rgba(255,255,255,.16));
    --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
  }
  .smx-rail-halo-on {
    background: rgba(110,140,255,.10); border-color: rgba(132,158,255,.55);
    box-shadow: 0 6px 18px rgba(0,0,0,.42), inset 0 0 0 1px rgba(255,255,255,.04);
  }
  .smx-btn-primary { color: #fff; }
}
body[data-ds-dark-theme] .smx-mask,
html[data-ds-theme-source="dark"] .smx-mask {
  --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
  --smx-fg3: var(--dsw-alias-label-tertiary, #8b8b8b);
  --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
}
body[data-ds-dark-theme] .smx-root,
html[data-ds-theme-source="dark"] .smx-root {
  --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
  --smx-fg2: var(--dsw-alias-label-secondary, #b4b4b4);
  --smx-fg3: var(--dsw-alias-label-tertiary, #8b8b8b);
  --smx-line: var(--dsw-alias-border-l2, rgba(255,255,255,.16));
  --smx-hover: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,.08));
  --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
}
body[data-ds-dark-theme] .smx-inline-bar,
html[data-ds-theme-source="dark"] .smx-inline-bar {
  --smx-fg: var(--dsw-alias-label-primary, #e8e8e8);
  --smx-fg2: var(--dsw-alias-label-secondary, #b4b4b4);
  --smx-line: var(--dsw-alias-border-l2, rgba(255,255,255,.16));
  --smx-surface: var(--dsw-alias-bg-layer-3, #232323);
}
body[data-ds-dark-theme] .smx-rail-halo-on,
html[data-ds-theme-source="dark"] .smx-rail-halo-on {
  background: rgba(110,140,255,.10); border-color: rgba(132,158,255,.55);
  box-shadow: 0 6px 18px rgba(0,0,0,.42), inset 0 0 0 1px rgba(255,255,255,.04);
}
body[data-ds-dark-theme] .smx-btn-primary,
html[data-ds-theme-source="dark"] .smx-btn-primary { color: #fff; }
.smx-rail-item { display: contents; }
.smx-rail-halo {
  position: fixed; z-index: 950; pointer-events: none;
  border: 1px solid transparent; border-radius: 12px; opacity: 0;
  transition: opacity .12s ease, box-shadow .12s ease;
}
.smx-rail-halo-on {
  opacity: 1; background: rgba(77,107,254,.055); border-color: rgba(77,107,254,.38);
  box-shadow: 0 4px 16px rgba(31,35,41,.10), inset 0 0 0 1px rgba(255,255,255,.35);
}
.smx-rail-mark {
  position: fixed; z-index: 1100;
  width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; user-select: none;
}
.smx-rail-input {
  appearance: none; -webkit-appearance: none; margin: 0;
  width: 18px; height: 18px; border-radius: 50%;
  border: 1.5px solid var(--dsw-alias-label-tertiary, #b9bfc8);
  background: transparent; cursor: pointer;
  transition: border-color .12s ease, background .12s ease;
}
.smx-rail-input:hover { border-color: #4d6bfe; }
.smx-rail-input:checked { border-color: #4d6bfe; background: #4d6bfe; }
.smx-rail-input:checked + .smx-rail-tick { opacity: 1; transform: translate(-50%, -50%) rotate(45deg) scale(1); }
.smx-rail-tick {
  position: absolute; left: 50%; top: 47%; pointer-events: none; opacity: 0;
  width: 6px; height: 3px; border-left: 1.5px solid #fff; border-bottom: 1.5px solid #fff;
  transform: translate(-50%, -50%) rotate(45deg) scale(.8);
  transition: opacity .12s ease, transform .12s ease;
}
body.smx-inline-on [data-chat-turn][data-chat-flow-kind] {
  position: relative; padding-left: 38px;
}
.smx-inline-bar {
  position: fixed; left: 50%; bottom: 152px; transform: translateX(-50%);
  z-index: 1200; display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
  background: var(--smx-surface, #fff); color: var(--smx-fg, #1f2329);
  border: 1px solid var(--smx-line, rgba(31,35,41,.14)); border-radius: 12px;
  padding: 8px 12px; box-shadow: 0 10px 30px rgba(0,0,0,.16);
}
.smx-inline-count { font-size: 12px; color: var(--smx-fg2, #646a73); white-space: nowrap; }
.smx-inline-mark input { margin: 0; }
.smx-inline-toast { position: fixed; left: 50%; bottom: 46px; transform: translateX(-50%); }
.smx-toast.smx-toast-stacked { bottom: 96px; }

`

    if (typeof document !== 'undefined') {
      // 0.1.40 removed the full page reload after deleting, so the old
      // localStorage undo pointer can only be a stale leftover from <=0.1.39;
      // drop it instead of resurrecting a ghost undo toast on boot.
      clearPersistedUndo()
    }
    return {
      // The slot registry is the only hard dependency. `contextMenus` and
      // `sessions` are read through optional access below, so a profile that
      // ships neither still gets the Settings panel instead of leaving the
      // whole client half `pending` — the same install-looks-dead failure the
      // host half had when it declared `webServer` as a hard injection.
      inject: ['slots'],
      apply(ctx) {
        const track = (register) => {
          if (typeof ctx.effect === 'function') {
            try {
              ctx.effect(register)
              return
            } catch {
              /* fall through */
            }
          }
          register()
        }

        /* Optional services must be read through ctx.get(): on cordis 4 (DSH
         * 0.3) touching a service that was not declared in `inject` throws
         * "cannot get property without inject". `ctx.get` returns the
         * implementation when it is already active and undefined otherwise. */
        const optionalService = (name, source = ctx) => {
          try {
            const found = typeof source.get === 'function' ? source.get(name) : undefined
            if (found !== undefined) return found
          } catch {
            /* not provided yet */
          }
          try {
            return source[name]
          } catch {
            return undefined
          }
        }

        /* Open the conversation and switch on inline selection — Doubao web
         * selects messages right on the chat page, so the sidebar / header
         * "多选消息" entry must never open a separate picker surface. */
        const enterInlineSelection = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId.length === 0) return
          try {
            const workspace = optionalService('uiWorkspace')
            if (workspace !== undefined && typeof workspace.openSession === 'function') {
              workspace.openSession(sessionId)
            }
          } catch {
            /* navigation is best-effort; the current page is used */
          }
          inlineStore.enter(sessionId)
        }

        let translate = (key) => key
        let locale = optionalService('locale')
        if (locale && typeof locale.register === 'function') {
          track(() => locale.register(NAMESPACE, 'en', EN))
          track(() => locale.register(NAMESPACE, 'zh', ZH))
        }
        let bound
        if (locale && typeof locale.bind === 'function') {
          try {
            bound = locale.bind(NAMESPACE)
          } catch {
            bound = undefined
          }
        }
        translate = (key) => {
          if (typeof bound === 'function') {
            try {
              const value = bound(key)
              if (typeof value === 'string' && value.length > 0 && value !== key) return value
            } catch {
              /* dictionary below */
            }
          }
          return translateCache.get(key) || key
        }

        track(() => {
          if (typeof document === 'undefined') return () => {}
          const style = document.createElement('style')
          style.setAttribute('data-dsh-session-manager', 'styles')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => style.remove()
        })

        const Panel = () => h(Section, {
          translate,
          onSessionChanged: (sessionId) => {
            if (typeof sessionId === 'string' && sessionId.length > 0) void reloadSessionInPlace(ctx, sessionId).catch(() => {})
          },
        })

        /* Per-session context menu — the Doubao-style row menu, not just the
         * Settings panel. DSH 0.2.x ships pin / rename / fork / copy-id /
         * archive there but no delete, so 删除 and 更多 come from us. */
        let contextMenus = optionalService('contextMenus')
        let menuInstalled = false
        const installMenu = (menus) => {
          if (menuInstalled || !menus || typeof menus.register !== 'function') return
          menuInstalled = true
          const say = (text, success, action) => {
            try {
              menus.notify(text, success === true, action)
            } catch {
              /* toast is best-effort: an older core may not expose it */
            }
          }
          const reason = (error) => (error && error.message ? error.message : String(error))

          const menuDelete = async (sessionId, title) => {
            try {
              const data = await api('delete', { ids: [sessionId] })
              const row = (data.results || []).find((entry) => entry && entry.id === sessionId)
              if (row && row.error) throw new Error(row.error)
              const trashId = row && row.trashId
              say(
                translate('已移入回收站：{title}').replace('{title}', title || sessionId),
                false,
                trashId
                  ? {
                      label: translate('撤销'),
                      run: async () => {
                        await api('restore', { trashIds: [trashId] })
                        say(translate('已恢复会话'), true)
                      },
                      failureLabel: translate('恢复失败'),
                    }
                  : undefined,
              )
            } catch (error) {
              say(translate('删除失败：{msg}').replace('{msg}', reason(error)))
            }
          }

          const menuExport = async (sessionId) => {
            try {
              const data = await api('messages/export', { sessionId })
              downloadText(data.filename, data.markdown)
              say(translate('导出完成'), true)
            } catch (error) {
              say(translate('导出失败：{msg}').replace('{msg}', reason(error)))
            }
          }

          const menuCopyId = async (sessionId) => {
            try {
              await copyText(sessionId)
              say(translate('复制到剪贴板成功'), true)
            } catch {
              /* clipboard blocked */
            }
          }

          track(() =>
            menus.register({
              id: 'session.remove',
              target: 'session',
              order: 700,
              resolve(target) {
                const sessionId = target && target.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                const title = target.displayTitle
                return [
                  {
                    id: 'smx.pick',
                    label: translate('多选消息'),
                    icon: { key: 'workspace.copy' },
                    run: () => enterInlineSelection(sessionId),
                  },
                  {
                    id: 'smx.delete',
                    label: translate('删除'),
                    icon: { key: 'workspace.delete' },
                    danger: true,
                    separatorBefore: true,
                    run: () => menuDelete(sessionId, title),
                  },
                  {
                    id: 'smx.more',
                    label: translate('更多'),
                    children: [
                      {
                        id: 'smx.export',
                        label: translate('导出 Markdown'),
                        icon: { key: 'workspace.archive' },
                        run: () => menuExport(sessionId),
                      },
                      {
                        id: 'smx.copy-id',
                        label: translate('复制会话 ID'),
                        icon: { key: 'workspace.copy' },
                        run: () => menuCopyId(sessionId),
                      },
                    ],
                  },
                ]
              },
            }),
          )

          track(() =>
            menus.register({
              id: 'session.remove.header',
              target: 'sessionHeader',
              order: 500,
              resolve(target) {
                const sessionId = target && target.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                return [
                  {
                    id: 'smx.pick.header',
                    label: translate('多选消息'),
                    icon: { key: 'workspace.copy' },
                    run: () => enterInlineSelection(sessionId),
                  },
                ]
              },
            }),
          )
        }

        if (contextMenus !== undefined) {
          installMenu(contextMenus)
        } else if (typeof ctx.inject === 'function') {
          // The menu service can also be provided *after* this plugin applies
          // (plugin order is not guaranteed). A child fiber declares the
          // dependency without blocking the Settings panel on profiles that
          // never ship a context menu service.
          try {
            ctx.inject(['contextMenus'], (child) => {
              installMenu(optionalService('contextMenus', child))
            })
          } catch {
            /* no inject in this client: menu contributions stay off */
          }
        }

        track(() =>
          ctx.slots.inject('conversation.session.header.actions', () =>
            ctx.slots.register(
              {
                name: 'conversation.session.header.actions',
                id: 'dsh-session-manager.select',
                order: 10,
              },
              (props) => h(HeaderSelectButton, { sessionId: props.sessionId, translate }),
            ),
          ),
        )

        track(() =>
          ctx.slots.inject('conversation.chat.assistant-actions', () =>
            ctx.slots.register(
              {
                name: 'conversation.chat.assistant-actions',
                id: 'dsh-session-manager.delete-assistant',
                order: 30,
              },
              (props) =>
                h(MessageDeleteAction, {
                  sessionId: props.sessionId,
                  messageId: props.messageId,
                  role: 'assistant',
                  translate,
                }),
            ),
          ),
        )

        track(() =>
          ctx.slots.inject('conversation.chat.user-actions', () =>
            ctx.slots.register(
              {
                name: 'conversation.chat.user-actions',
                id: 'dsh-session-manager.delete-user',
                order: 30,
              },
              (props) =>
                h(MessageDeleteAction, {
                  sessionId: props.sessionId,
                  messageId: props.messageId,
                  role: 'user',
                  translate,
                }),
            ),
          ),
        )

        track(() =>
          ctx.slots.inject('conversation.input.overlay', () => [
            ctx.slots.register(
              {
                name: 'conversation.input.overlay',
                id: 'dsh-session-manager.inline-bar',
                order: 20,
              },
              (props) =>
                h(InlineBar, {
                  translate,
                  sessionId: props.sessionId,
                  deleteMessages: async (sessionId, messages) => {
                    // Delete in place: the Host flushes the live session, rewrites
                    // its log with the same id/title, and leaves no branch behind.
                    const data = await api('messages/delete', { sessionId, messages })
                    // Repaint immediately: the Host already rebound the live
                    // Session to the rewritten log, so resync pulls the new
                    // transcript straight into the current page.
                    void reloadSessionInPlace(ctx, sessionId).catch(() => {})
                    return data
                  },
                  restoreMessages: async (sessionId, backup) => {
                    const data = await api('messages/restore', { sessionId, backup })
                    void reloadSessionInPlace(ctx, sessionId).catch(() => {})
                    return data
                  },
                }),
            ),
          ]),
        )

        track(() =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: 'dsh-session-manager.panel',
                order: 40,
                label: () => translate('会话管理'),
              },
              Panel,
            ),
          ),
        )
      },
    }
  },
})
