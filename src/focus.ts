import type { Board, Parent } from './model.ts'
import { pendingParents } from './queue.ts'
import { pendingDecision, needsWork } from './handoff.ts'
import { paused } from './threads.ts'

export function group(p: Parent) {
  if (p.heldAt !== null) return 'held'
  if (p.stage === 'work' && p.actor === 'human' && !paused(p)) return 'pending'
  return p.stage
}

export function firstDecision(board: Board, selected: string) {
  const pending = pendingParents(board)
  // A plan selection must not silently turn into an approval for another parent.
  return selected ? pending.find(p => p.id === selected) : pending[0]
}

export function status(board: Board, p: Parent) {
  if (p.stage === 'archived') return 'アーカイブ'
  if (p.stage === 'settled') return '完了'
  if (paused(p)) return p.thread?.ticket?.state === 'closed' ? 'Issue 終了・停止中' : 'Issue の確認待ち'
  if (p.heldAt !== null) return '保留中'
  if (p.stage === 'scheduled') return '着手待ち'
  if (p.actor === 'human') return '要対応'
  if (board.decisions.some(d => d.id === p.id && pendingDecision(d))) return '回答の受け取り待ち'
  if (needsWork(p, board.decisions)) return 'Work に依頼'
  if (p.actor === 'external') return '外部待ち'
  return p.actor === 'child' ? '子が作業中' : '親が担当'
}
