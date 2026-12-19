import type { Board, Command, Decision, Parent } from './model.ts'
import { applyCommand, checkCommand, validateBoard } from './queue.ts'

export interface Database {
  prepare(sql: string): {
    bind(...values: (number | string)[]): {
      first<T>(): Promise<T | null>
      run(): Promise<{ meta: { changes: number } }>
    }
  }
}

export type Update =
  | { action: 'decide', command: Command }
  | { action: 'publish', parent: Parent, expected: number | null }
  | { action: 'ack', id: string, key: string, revision: number }

export class Conflict extends Error {}
export class Invalid extends Error {}

function forParent(d: Decision) {
  return ['answer', 'accept', 'start', 'return'].includes(d.action)
}

export function unread(board: Board): Decision[] {
  return board.decisions.filter(d => forParent(d) && d.receivedAt === null)
}

function decide(board: Board, cmd: Command, now: number): Board {
  checkCommand(cmd)
  // Replay takes precedence over the parent revision, which has already advanced.
  const prior = board.decisions.find(d => d.key === cmd.key)
  if (prior) {
    if (prior.id === cmd.id && prior.revision === cmd.revision &&
        prior.action === cmd.action && prior.note === cmd.note.trim()) return board
    throw new Conflict('同じ操作キーが別の判断に使われています')
  }
  if (board.parents.find(p => p.id === cmd.id)?.revision !== cmd.revision) {
    throw new Conflict('親が更新されました。再読み込みしてください')
  }
  return applyCommand(board, cmd, now)
}

function publish(board: Board, incoming: Parent, expected: number | null, now: number): Board {
  if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0)) {
    throw new Invalid('更新対象の版が不正です')
  }
  const old = board.parents.find(p => p.id === incoming.id)
  if ((old?.revision ?? null) !== expected) throw new Conflict('親の版が一致しません')
  const next = { ...incoming, revision: (expected ?? 0) + 1, updatedAt: now }
  validateBoard({ parents: [next], decisions: [] })
  if (next.demo || next.stage === 'archived' || next.heldAt !== null) {
    throw new Invalid('デモ・保留中・アーカイブ済みの親は登録できません')
  }
  if (old) {
    if (old.actor === 'human' || old.stage === 'settled' || old.stage === 'archived') {
      throw new Conflict('人間の判断待ち・完了済み・アーカイブ済みの親は更新できません')
    }
    if (unread(board).some(d => d.id === old.id)) throw new Conflict('未受領の判断があります')
    if (next.reviewed && (!old.reviewed || JSON.stringify(old.criteria) !== JSON.stringify(next.criteria))) {
      throw new Conflict('受入条件を再レビューしてください')
    }
    if (old.stage === 'scheduled' && old.startAt !== null && old.startAt > now && next.stage !== 'scheduled') {
      throw new Conflict('着手予定時刻の前です')
    }
  }
  const parents = old ? board.parents.map(p => p === old ? next : p) : [...board.parents, next]
  return { parents, decisions: board.decisions }
}

function change(board: Board, scope: 'live' | 'demo', update: Update, now: number): Board {
  if (update.action === 'decide') return decide(board, update.command, now)
  if (scope !== 'live') throw new Invalid('デモには親の更新・受領を記録できません')
  if (update.action === 'publish') return publish(board, update.parent, update.expected, now)
  if (update.action !== 'ack' || typeof update.id !== 'string' || !update.id.trim() ||
      typeof update.key !== 'string' || !update.key.trim() ||
      !Number.isSafeInteger(update.revision) || update.revision < 0) {
    throw new Invalid('受領対象の指定が不正です')
  }
  const target = board.decisions.find(d =>
    d.id === update.id && d.key === update.key && d.revision === update.revision)
  if (!target || !forParent(target)) throw new Conflict('受領対象の判断がありません')
  if (target.receivedAt !== null) return board
  const decisions = board.decisions.map(d => d === target ? { ...d, receivedAt: now } : d)
  return { parents: board.parents, decisions }
}

function checkSize(body: string) {
  if (new TextEncoder().encode(body).byteLength > 1024 * 1024) {
    throw new Error('キューが保存容量の上限を超えています')
  }
}

function encode(board: Board): string {
  validateBoard(board)
  const body = JSON.stringify(board)
  checkSize(body)
  return body
}

type Row = { revision: number, body: string }

export async function access(
  db: Database, scope: 'live' | 'demo', seed: Board, update: Update | null, now: number,
): Promise<Board> {
  if (scope !== 'live' && scope !== 'demo') throw new Invalid('キューの指定が不正です')
  const read = () => db.prepare('SELECT revision, body FROM ir3_boards WHERE id = ?').bind(scope).first<Row>()
  let row = await read()
  if (!row) {
    await db.prepare('INSERT INTO ir3_boards (id, revision, body, updated_at) VALUES (?, 1, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(scope, encode(seed), now).run()
    row = await read()
  }

  // Keep history and parents in one atomic write. On a race, recheck against the
  // latest board, allowing independent parents and exact replays to succeed.
  for (let attempt = 0; attempt < 8; attempt++) {
    if (!row || !Number.isSafeInteger(row.revision) || row.revision < 1 || typeof row.body !== 'string') {
      throw new Error('保存済みのキューが不正です')
    }
    checkSize(row.body)
    const board: Board = JSON.parse(row.body)
    validateBoard(board)
    if (update === null) return board
    let next: Board
    let body: string
    try {
      next = change(board, scope, update, now)
      if (next === board) return board
      body = encode(next)
    } catch (error) {
      if (error instanceof Conflict) throw error
      throw new Invalid(error instanceof Error && !(error instanceof TypeError)
        ? error.message : '入力が不正です')
    }
    if (!Number.isSafeInteger(row.revision + 1)) throw new Error('キューの版が上限に達しました')
    const result = await db.prepare('UPDATE ir3_boards SET revision = revision + 1, body = ?, updated_at = ? WHERE id = ? AND revision = ?')
      .bind(body, now, scope, row.revision).run()
    if (result.meta.changes === 1) return next
    row = await read()
  }
  throw new Conflict('更新が競合しました。再読み込みしてください')
}
