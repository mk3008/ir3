'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Action, Board, Command } from './model.ts'
import type { PhoneUpdate } from './threadTypes.ts'
import { parseRepo } from './threads.ts'
import { validateBoard } from './queue.ts'
import { QueueView } from './QueueView.tsx'

type Mode = 'live' | 'demo'
type Snapshot = { board: Board, now: number, mode: Mode }
type SyncRequest = 'initial' | 'refresh' | 'foreground' | Command | PhoneUpdate

const saved: Record<Action, string> = {
  answer: '回答を保存しました。',
  accept: '承認を記録しました。',
  return: '差し戻しを記録しました。',
  hold: '保留にしました。',
  resume: '保留を解除しました。',
  archive: 'アーカイブしました。',
  restore: 'アーカイブから戻しました。',
  start: '着手を記録しました。',
}

function currentMode(): Mode {
  return new URLSearchParams(window.location.search).get('mode') === 'demo' ? 'demo' : 'live'
}

async function readSnapshot(response: Response, mode: Mode): Promise<Snapshot> {
  if (!response.ok) throw new Error()
  const { board, now } = await response.json() as { board: Board, now: number }
  validateBoard(board)
  if (!Number.isSafeInteger(now) || now < 0 || Number.isNaN(new Date(now).getTime())) throw new Error()
  if (board.parents.some(p => (p.demo === true) !== (mode === 'demo'))) throw new Error()
  return { board, now, mode }
}

// A successful HTTP response alone does not prove the decision was recorded.
function confirmation(board: Board, command: Command): string {
  const entry = board.decisions.find(d =>
    d.key === command.key && d.id === command.id && d.revision === command.revision &&
    d.action === command.action && d.note === command.note.trim()
  )
  if (!entry) throw new Error()
  const waiting = entry.receivedAt === null && ['answer', 'accept', 'return', 'start'].includes(entry.action)
  return saved[entry.action] + (waiting ? ' 親未取得' : '')
}

function verifyThread(board: Board, op: PhoneUpdate) {
  if (op.action === 'newThread') {
    const p = board.parents.find(q => q.thread?.key === op.key)
    if (p?.thread?.repo === parseRepo(op.repo) && p.title === op.title.trim() &&
        p.summary === op.text.trim() && (p.thread.ticket?.number ?? null) === op.issue) {
      return '親スレッドを作成しました。'
    }
  } else {
    const p = board.parents.find(q => q.id === op.id)
    if (p?.thread && p.revision > op.revision) {
      if (op.action === 'schedule' && p.dueAt === op.dueAt && p.forecastAt === op.forecastAt) return '期限と完了見込みを保存しました。'
      if (op.action === 'addNote' && p.thread.notes.some(n => n.key === op.key && n.text === op.text.trim())) return '追記を保存しました。'
      if (op.action === 'linkIssue' && p.thread.ticket?.number === op.issue) return 'Issue を関連付けました。'
      if (op.action === 'bindThread' && p.threadUrl === op.url) return '会話を関連付けました。'
    }
  }
  throw new Error()
}

export default function QueueApp() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const active = useRef<AbortController | null>(null)

  const sync = useCallback(async (mode: Mode, request: SyncRequest): Promise<boolean> => {
    // Lock synchronously so even two taps in the same render cannot send twice.
    if (active.current) return false
    const command = typeof request === 'string' ? undefined : request
    const payload = command && ('revision' in command && 'note' in command
      ? { action: 'decide', command } : command)
    const controller = new AbortController()
    active.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 20_000)
    setBusy(true)
    setError('')
    setNotice('')
    const url = mode === 'demo' ? '/api/queue?mode=demo' : '/api/queue'
    const options: RequestInit = { signal: controller.signal, cache: 'no-store', redirect: 'error' }
    let conflict = false
    try {
      let response = await fetch(url, command ? {
        ...options, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-IR3-Client': 'queue-v1' },
        body: JSON.stringify(payload),
      } : options)

      if (command && response.status === 409) {
        // Re-read the board, never replay the decision against a newer revision.
        conflict = true
        response = await fetch(url, options)
      } else if (command && response.status >= 400 && response.status < 500) {
        const body = await response.json() as { error?: unknown } | null
        if (active.current !== controller) return false
        setError(typeof body?.error === 'string' && body.error.trim() ? body.error : '操作が拒否されました。')
        return false
      }

      const latest = await readSnapshot(response, mode)
      if (active.current !== controller) return false
      // A different first task would unmount the editor and discard its draft.
      if (request === 'foreground' && (document.querySelector<HTMLTextAreaElement>('.queue .decision textarea')?.value.trim()
          || document.querySelector('.queue [data-draft="true"]'))) {
        setNotice('入力中のため前回の内容を表示しています。手動で更新すると入力内容が消える場合があります。')
        return false
      }
      if (conflict) {
        setSnapshot(latest)
        setError('更新が競合したため、再読み込みしました。最新の内容を確認してください。')
        return false
      }
      const message = !command ? '保存済みの状態を読み込みました。'
        : 'note' in command ? confirmation(latest.board, command) : verifyThread(latest.board, command)
      setSnapshot(latest)
      if (command || request === 'refresh') setNotice(message)
      return true
    } catch {
      if (active.current !== controller) return false
      if (conflict) setError('更新が競合し、最新の状態を取得できませんでした。再読み込みしてください。')
      else if (command) setError('保存結果を確認できませんでした。再読み込みして履歴を確認してください。')
      else setError('再読み込みに失敗しました。前回の内容を表示しています。')
      return false
    } finally {
      window.clearTimeout(timeout)
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }, [])

  useEffect(() => {
    const mode = currentMode()
    let mounted = true
    let wasHidden = document.visibilityState === 'hidden'
    // Skip a discarded mount when React immediately runs the setup twice.
    queueMicrotask(() => {
      if (mounted) void sync(mode, 'initial')
    })
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      wasHidden = false
      void sync(mode, 'foreground')
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') wasHidden = true
      else if (wasHidden && document.visibilityState === 'visible') {
        wasHidden = false
        void sync(mode, 'foreground')
      }
    }
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      mounted = false
      window.removeEventListener('pageshow', onPageShow)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      active.current?.abort()
      active.current = null
    }
  }, [sync])

  if (!snapshot) {
    return (
      <main lang="ja" style={{ maxWidth: 480, margin: '12vh auto', padding: 24, color: 'var(--ink)' }}>
        <strong style={{ color: 'var(--teal)', letterSpacing: '0.08em' }}>IR3</strong>
        <h1 style={{ fontSize: 24, margin: '8px 0 20px' }}>確認キュー</h1>
        {error ? (
          <>
            <p role="alert" style={{ color: 'var(--danger)' }}>確認キューを読み込めませんでした。</p>
            <button type="button" onClick={() => void sync(currentMode(), 'initial')}
              style={{ background: 'var(--teal)', color: 'white', border: 0, borderRadius: 10, minHeight: 48, padding: '0 20px', font: 'inherit' }}>
              再読み込み
            </button>
          </>
        ) : <p role="status" style={{ color: 'var(--muted)' }}>読み込んでいます…</p>}
      </main>
    )
  }

  return (
    <QueueView {...snapshot} busy={busy} error={error} notice={notice}
      onThread={snapshot.mode === 'live' ? op => sync('live', op) : undefined}
      onCommand={command => sync(snapshot.mode, command)}
      onRefresh={() => void sync(snapshot.mode, 'refresh')} />
  )
}
