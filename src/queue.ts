import type { Board, Child, Command, Decision, Parent } from './model.ts'
import { paused, ThreadConflict, validateThreads } from './threads.ts'

function check(condition: unknown, message = 'キューのデータが不正です'): asserts condition {
  if (!condition) throw new Error(message)
}

// Incoming JSON also needs a structural check. A child cannot own a subtree.
function shape(value: object, fields: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every(key => fields.includes(key)), '未定義の項目があります')
}

function text(value: string) {
  return typeof value === 'string' && value.trim().length > 0
}

function time(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000
}

function link(value?: string) {
  if (value === undefined) return
  check(text(value), 'リンクを確認してください')
  const url = new URL(value)
  check(url.protocol === 'https:' && !url.username && !url.password, 'リンクを確認してください')
}

function checkItem(item: Parent | Child, ids: Set<string>) {
  check(text(item.id) && item.id === item.id.trim() && !ids.has(item.id), 'IDが不正または重複しています')
  ids.add(item.id)
  check(text(item.title) && ['pending', 'passed', 'failed'].includes(item.quality))
  check(typeof item.evidence === 'string')
  if (item.quality === 'passed') check(text(item.evidence), '検証の根拠が必要です')
}

function checkParent(p: Parent, ids: Set<string>) {
  shape(p, [
    'id', 'title', 'stage', 'actor', 'summary', 'next', 'criteria', 'reviewed', 'children',
    'quality', 'evidence', 'request', 'dueAt', 'startAt', 'forecastAt', 'heldAt', 'revision',
    'updatedAt', 'threadUrl', 'demo', 'archivedFrom', 'thread',
  ])
  checkItem(p, ids)
  check(typeof p.summary === 'string' && typeof p.next === 'string')
  check(typeof p.reviewed === 'boolean' && (p.demo === undefined || typeof p.demo === 'boolean'))
  check(Number.isSafeInteger(p.revision) && p.revision >= 0 && time(p.updatedAt))
  for (const value of [p.startAt, p.dueAt, p.forecastAt, p.heldAt]) check(value === null || time(value))
  link(p.threadUrl)
  check(Array.isArray(p.children))
  const planning = p.thread && p.stage === 'work' && p.actor === 'parent' && !p.reviewed &&
    p.request === null && p.quality === 'pending' && p.evidence === '' && p.children.length === 0
  check(Array.isArray(p.criteria) && (p.criteria.length > 0 || planning), '受入条件が必要です')
  for (const criterion of p.criteria) check(text(criterion), '空の受入条件があります')
  for (const child of p.children) {
    shape(child, ['id', 'title', 'status', 'quality', 'evidence'])
    checkItem(child, ids)
    check(['queued', 'running', 'blocked', 'done'].includes(child.status))
    check(p.reviewed || child.status === 'queued', '子の着手には受入条件のレビューが必要です')
    if (p.stage === 'scheduled' || p.archivedFrom === 'scheduled') {
      check(child.status === 'queued', '着手前の親に作業中の子は登録できません')
    }
    check(child.quality !== 'passed' || child.status === 'done', '作業中の子を合格にはできません')
  }

  check(['scheduled', 'work', 'settled', 'archived'].includes(p.stage))
  if (p.stage === 'archived') check(p.archivedFrom === 'scheduled' || p.archivedFrom === 'settled')
  else check(p.archivedFrom === undefined)
  if (p.stage === 'work') check(['human', 'parent', 'child', 'external'].includes(p.actor))
  else check(p.actor === 'none')
  if (p.actor === 'child') check(p.reviewed && p.children.length > 0)
  if (p.actor === 'human') {
    const request = p.request
    check(request, '人間への確認事項が必要です')
    shape(request, ['kind', 'question', 'instructions', 'url', 'choices'])
    check(['criteria', 'question', 'acceptance'].includes(request.kind))
    check(text(request.question) && typeof request.instructions === 'string')
    if ('choices' in request) {
      check(request.kind === 'question', '回答候補は質問にのみ指定できます')
      const { choices } = request
      check(Array.isArray(choices) && choices.length >= 1 && choices.length <= 6, '回答候補は1〜6件です')
      for (const choice of choices) {
        check(text(choice) && choice === choice.trim() && choice.length <= 80, '回答候補は前後に空白のない1〜80文字で指定してください')
      }
      check(new Set(choices).size === choices.length, '回答候補が重複しています')
    }
    link(request.url)
    if (request.kind === 'criteria') check(!p.reviewed, 'レビュー済みの受入条件です')
  } else {
    check(p.request === null && p.heldAt === null)
  }

  if (p.quality === 'passed') {
    check(p.reviewed, '受入条件のレビューが必要です')
    check(p.children.every(c => c.status === 'done' && c.quality === 'passed'), '子の検証が残っています')
  }
  if (p.request?.kind === 'acceptance' || p.stage === 'settled' || p.archivedFrom === 'settled') {
    check(p.quality === 'passed', '親の品質確認が必要です')
  }
}

const commandFields = ['id', 'revision', 'action', 'note', 'key']
const actions = ['answer', 'accept', 'return', 'hold', 'resume', 'archive', 'restore', 'start']
const promptActions = ['answer', 'accept', 'return']

function checkCommandValues(cmd: Command) {
  check(text(cmd.id) && text(cmd.key) && cmd.key === cmd.key.trim(), '操作の識別子が不正です')
  check(Number.isSafeInteger(cmd.revision) && cmd.revision >= 0 && actions.includes(cmd.action))
  check(typeof cmd.note === 'string' && cmd.note.trim().length <= 1000, '入力は1000文字以内です')
  if (cmd.action === 'answer' || cmd.action === 'return') check(text(cmd.note), '回答または差し戻し理由を入力してください')
}

export function checkCommand(cmd: Command): void {
  shape(cmd, commandFields)
  checkCommandValues(cmd)
}

export function validateBoard(board: Board): void {
  shape(board, ['parents', 'decisions', 'projects'])
  check(Array.isArray(board.parents) && Array.isArray(board.decisions))
  const ids = new Set<string>()
  const revisions = new Map<string, number>()
  for (const p of board.parents) {
    checkParent(p, ids)
    revisions.set(p.id, p.revision)
  }
  const keys = new Set<string>()
  const consumed = new Set<string>()
  for (const d of board.decisions) {
    shape(d, [...commandFields, 'at', 'receivedAt', 'prompt'])
    checkCommandValues(d)
    if (d.prompt !== undefined) check(promptActions.includes(d.action) && text(d.prompt))
    check(time(d.at) && (d.receivedAt === null || time(d.receivedAt)))
    const current = revisions.get(d.id)
    check(current !== undefined && d.revision < current, '判断履歴と親の版が一致しません')
    const version = d.id + '/' + d.revision
    check(!keys.has(d.key) && !consumed.has(version), '判断履歴が重複しています')
    keys.add(d.key)
    consumed.add(version)
  }
  validateThreads(board)
}

export function pendingParents(board: Board): Parent[] {
  return board.parents
    .filter(p => p.stage === 'work' && p.actor === 'human' && p.request && p.heldAt === null && !paused(p))
    .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.updatedAt - b.updatedAt)
}

export function risk(p: Parent, now: number): 'unknown' | 'safe' | 'attention' | 'overdue' {
  if (p.dueAt === null) return 'unknown'
  if (now > p.dueAt) return 'overdue'
  if (p.forecastAt === null) return 'unknown'
  return p.forecastAt >= p.dueAt || p.forecastAt < now ? 'attention' : 'safe'
}

function transition(p: Parent, action: Command['action'], now: number): void {
  if (action === 'archive') {
    check(p.stage === 'scheduled' || p.stage === 'settled', 'この親はアーカイブできません')
    p.archivedFrom = p.stage
    p.stage = 'archived'
    return
  }
  if (action === 'restore') {
    check(p.stage === 'archived' && p.archivedFrom, '復帰できる親ではありません')
    p.stage = p.archivedFrom
    delete p.archivedFrom
    return
  }
  if (paused(p)) throw new ThreadConflict('Issue の状態を確認するまで判断できません')
  if (action === 'start') {
    check(p.stage === 'scheduled' && p.reviewed, '着手には受入条件のレビューが必要です')
    check(p.startAt === null || p.startAt <= now, '着手予定時刻の前です')
    p.stage = 'work'
    p.actor = 'parent'
    p.next = '親が作業を割り振る'
    return
  }

  check(p.stage === 'work' && p.actor === 'human' && p.request, '人間の判断待ちではありません')
  if (action === 'resume') {
    check(p.heldAt !== null, '保留中ではありません')
    p.heldAt = null
    return
  }
  check(p.heldAt === null, '保留を解除してから判断してください')
  if (action === 'hold') {
    p.heldAt = now
    return
  }

  const kind = p.request.kind
  p.request = null
  p.actor = 'parent'
  if (action === 'answer') {
    check(kind === 'question', '質問への回答のみ送信できます')
    p.next = '親が回答を確認する'
  } else if (action === 'return') {
    p.quality = 'pending'
    p.evidence = ''
    p.next = '親が指摘を確認して修正を依頼する'
  } else if (kind === 'criteria') {
    p.reviewed = true
    p.next = '親が承認済みの条件に沿って作業を割り振る'
  } else {
    check(kind === 'acceptance', '承認できる依頼ではありません')
    p.stage = 'settled'
    p.actor = 'none'
    p.next = '受け入れ済み'
  }
}

export function applyCommand(board: Board, cmd: Command, now: number): Board {
  validateBoard(board)
  checkCommand(cmd)
  check(time(now))
  check(!board.decisions.some(d => d.key === cmd.key), 'この操作は処理済みです')
  const current = board.parents.find(p => p.id === cmd.id)
  check(current, '対象の親がありません')
  check(current.revision === cmd.revision, '親が更新されました。再読み込みしてください')
  const next = { ...current, updatedAt: now, revision: current.revision + 1 }
  check(Number.isSafeInteger(next.revision))
  transition(next, cmd.action, now)
  const decision: Decision = { ...cmd, note: cmd.note.trim(), at: now, receivedAt: null }
  if (current.request && promptActions.includes(cmd.action)) decision.prompt = current.request.question
  const result = {
    ...board,
    parents: board.parents.map(p => p === current ? next : p),
    decisions: [...board.decisions, decision],
  }
  validateThreads(result)
  return result
}
