import type { Board, Parent } from './model.ts'
import { validatePlan } from './plan.ts'
import type { Project, Thread, ThreadUpdate, Ticket } from './threadTypes.ts'

export class ThreadConflict extends Error {}

function check(value: unknown, message = 'スレッドの入力が不正です'): asserts value {
  if (!value) throw new Error(message)
}

function requireCurrent(value: unknown, message = '親が更新されました。再読み込みしてください'): asserts value {
  if (!value) throw new ThreadConflict(message)
}

function fields(value: object, required: string[], optional: string[] = []) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(required.every(k => Object.hasOwn(value, k)))
  check(Object.keys(value).every(k => required.includes(k) || optional.includes(k)))
}

function time(n: number) {
  return Number.isSafeInteger(n) && n >= 0 && n <= 8_640_000_000_000_000
}

function issueNumber(n: number) {
  return Number.isSafeInteger(n) && n > 0
}

function nonempty(s: string) {
  return typeof s === 'string' && s.trim().length > 0
}

function validKey(s: string) {
  return typeof s === 'string' && /^[a-z0-9_.:-]{1,100}$/i.test(s)
}

export function validUuid(s: string): boolean {
  return typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(s) &&
    s !== '00000000-0000-0000-0000-000000000000'
}

export function validThreadUrl(url: string): boolean {
  const prefix = 'https://chatgpt.com/c/'
  return typeof url === 'string' && url.startsWith(prefix) && validUuid(url.slice(prefix.length))
}

// Match the literal input. URL path normalization would hide traversal segments.
export function parseRepo(s: string): string {
  const match = typeof s === 'string' &&
    /^(?:https:\/\/github\.com\/)?([a-z0-9-]{1,39})\/([a-z0-9_.-]{1,100})$/i.exec(s.trim())
  check(match && !/^-|-$|--/.test(match[1]) && !/^\.{1,2}$|\.git$/i.test(match[2]),
    'GitHub の owner/repo またはリポジトリの URL を入力してください')
  return (match[1] + '/' + match[2]).toLowerCase()
}

export function parseIssue(s: string, repo: string): number {
  const canonical = parseRepo(repo)
  check(typeof s === 'string')
  const input = s.trim()
  const url = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9][0-9]*)$/i.exec(input)
  if (url) check(parseRepo(url[1]) === canonical && url[1].toLowerCase() === canonical,
    '選択したリポジトリの Issue を指定してください')
  const number = Number(url ? url[2] : /^#?([1-9][0-9]*)$/.exec(input)?.[1])
  check(issueNumber(number), 'Issue 番号または GitHub の Issue URL を入力してください')
  return number
}

export function paused(p: Parent): boolean {
  const ticket = p.thread?.ticket
  return !!ticket && ticket.state !== 'open'
}

export function pendingRequest(p: Parent): p is Parent & { thread: Thread } {
  return !!p.thread && p.stage === 'work' && p.actor === 'parent' && !paused(p) &&
    p.thread.handedAt === undefined && (p.criteria.length === 0 || p.thread.notes.length > 0)
}

function checkTicket(ticket: Ticket) {
  fields(ticket, ['number', 'title', 'state', 'updatedAt', 'checkedAt'])
  check(issueNumber(ticket.number) && typeof ticket.title === 'string')
  check(ticket.updatedAt === null || time(ticket.updatedAt))
  if (ticket.state === 'unknown') {
    check(ticket.checkedAt === null && ticket.updatedAt === null && ticket.title === '')
  } else {
    check(ticket.checkedAt !== null && time(ticket.checkedAt))
    if (ticket.state === 'unavailable') return
    check((ticket.state === 'open' || ticket.state === 'closed') &&
      ticket.updatedAt !== null && nonempty(ticket.title))
  }
}

function checkProject(project: Project): string {
  fields(project, ['repo', 'public', 'suggestions', 'syncedAt'], ['goals', 'openCount'])
  const repo = parseRepo(project.repo)
  check(typeof project.public === 'boolean' && time(project.syncedAt))
  validatePlan(project)
  check(Array.isArray(project.suggestions) && project.suggestions.length <= 3)
  const numbers = new Set<number>()
  for (const s of project.suggestions) {
    fields(s, ['number', 'title', 'reason', 'dueAt', 'updatedAt'])
    check(issueNumber(s.number) && !numbers.has(s.number) && nonempty(s.title) && nonempty(s.reason))
    check(time(s.updatedAt) && (s.dueAt === null || time(s.dueAt)))
    numbers.add(s.number)
  }
  return repo
}

function active(p: Parent) {
  return p.stage === 'work' || p.stage === 'scheduled'
}

export function canLinkIssue(p: Parent, board: Board): boolean {
  return p.thread?.ticket === null && active(p) && !p.reviewed && p.actor !== 'external' &&
    p.quality === 'pending' && (!p.evidence || p.request?.kind === 'criteria') &&
    p.children.every(c => c.status === 'queued' && c.quality === 'pending' && !c.evidence) &&
    !board.decisions.some(d => d.id === p.id && (d.action === 'accept' || d.action === 'start'))
}

export function validateThreads(board: Board): void {
  const repos = new Set<string>()
  if (board.projects !== undefined) {
    check(Array.isArray(board.projects))
    for (const project of board.projects) {
      const repo = checkProject(project)
      check(project.repo === repo)
      check(!repos.has(repo), 'リポジトリが重複しています')
      repos.add(repo)
    }
  }

  const keys = new Set(board.decisions.map(d => d.key))
  const issues = new Set<string>()
  const codexIds = new Set<string>()
  for (const p of board.parents) {
    const t = p.thread
    if (t === undefined) continue
    fields(t, ['repo', 'ticket', 'createdAt', 'key', 'notes'], ['codexId', 'handedAt'])
    const repo = parseRepo(t.repo)
    check(t.repo === repo)
    check(validKey(t.key) && p.id === 'thread-' + t.key && time(t.createdAt))
    requireCurrent(!keys.has(t.key), reused)
    keys.add(t.key)
    check(t.handedAt === undefined || time(t.handedAt))
    if (t.codexId !== undefined) {
      check(validUuid(t.codexId) && p.threadUrl === undefined)
      requireCurrent(!codexIds.has(t.codexId.toLowerCase()), 'Codex の連携先が重複しています')
      codexIds.add(t.codexId.toLowerCase())
    }
    check(p.threadUrl === undefined || validThreadUrl(p.threadUrl))
    check(Array.isArray(t.notes))
    for (const note of t.notes) {
      fields(note, ['key', 'text', 'at'])
      check(validKey(note.key) && time(note.at))
      requireCurrent(!keys.has(note.key), reused)
      check(nonempty(note.text) && note.text.length <= 2000)
      keys.add(note.key)
    }
    if (t.ticket !== null) {
      checkTicket(t.ticket)
      if (active(p)) {
        const ref = repo + '#' + t.ticket.number
        requireCurrent(!issues.has(ref), 'この Issue には進行中の親があります')
        issues.add(ref)
      }
    }
  }
}

function matches(p: Parent, repo: string, number: number) {
  return p.thread?.ticket?.number === number && p.thread.repo === repo
}

function planStep(project: Project | undefined, number: number) {
  for (const goal of project?.goals ?? []) {
    const step = goal.steps.find(s => s.number === number)
    if (step) return { state: step.state, dueAt: step.dueAt ?? goal.dueAt }
  }
}

function canOffer(board: Board, repo: string, project: Project, number: number) {
  const step = planStep(project, number)
  if (step && step.state !== 'open') return false
  return !board.parents.some(p => matches(p, repo, number) && (active(p) || paused(p)))
}

function syncProject(board: Board, input: Project): Board {
  const repo = checkProject(input)
  const projects = board.projects ?? []
  const prior = projects.find(p => p.repo === repo)
  requireCurrent(!prior || input.syncedAt >= prior.syncedAt, '古い候補一覧です')
  const next = { ...prior, ...input, repo }
  // A delayed project refresh must not re-offer an active or already closed Issue.
  next.suggestions = next.suggestions.filter(s => canOffer(board, repo, next, s.number))
  return { ...board, projects: prior ? projects.map(p => p === prior ? next : p) : [...projects, next] }
}

function attach(board: Board, repo: string, number: number) {
  check(issueNumber(number))
  requireCurrent(!board.parents.some(p => active(p) && matches(p, repo, number)),
    'この Issue には進行中の親があります')
  const project = board.projects?.find(p => p.repo === repo)
  const candidate = project?.suggestions.find(s => s.number === number)
  const step = planStep(project, number)
  let ticket: Ticket = { number, title: '', state: 'unknown', updatedAt: null, checkedAt: null }
  if (project && candidate && canOffer(board, repo, project, number)) {
    ticket = { number, state: 'open', title: candidate.title, updatedAt: candidate.updatedAt, checkedAt: project.syncedAt }
  }
  if (project && candidate) board = removeSuggestion(board, project, number)
  return { board, ticket, dueAt: step?.dueAt ?? candidate?.dueAt ?? null }
}

function removeSuggestion(board: Board, project: Project, number: number) {
  const projects = board.projects?.map(p => p === project
    ? { ...p, suggestions: p.suggestions.filter(s => s.number !== number) } : p)
  return { ...board, projects }
}

function reflectIssue(board: Board, repo: string, ticket: Ticket): Board {
  if (!board.projects) return board
  const state = ticket.state === 'unavailable' ? 'unknown' : ticket.state
  const projects = board.projects.map(project => {
    if (project.repo !== repo) return project
    const next = { ...project, suggestions: project.suggestions.filter(s => s.number !== ticket.number) }
    if (project.goals) next.goals = project.goals.map(goal => ({
      ...goal, steps: goal.steps.map(step => step.number === ticket.number ? { ...step, state } : step),
    }))
    return next
  })
  return { ...board, projects }
}

function keyInUse(board: Board, key: string) {
  return board.decisions.some(d => d.key === key) ||
    board.parents.some(p => p.thread?.key === key || p.thread?.notes.some(n => n.key === key))
}

const reused = '同じ操作キーが別の入力に使われています'

function create(board: Board, op: Extract<ThreadUpdate, { action: 'newThread' }>, now: number): Board {
  const repo = parseRepo(op.repo)
  check(validKey(op.key) && nonempty(op.title) && op.title.trim().length <= 120)
  check(typeof op.text === 'string' && op.text.trim().length <= 2000)
  check(op.issue === null || issueNumber(op.issue))
  const title = op.title.trim()
  const summary = op.text.trim()
  const id = 'thread-' + op.key
  if (keyInUse(board, op.key)) {
    const prior = board.parents.find(p => p.thread?.key === op.key)
    requireCurrent(prior?.id === id && prior.title === title && prior.summary === summary &&
      prior.thread?.repo === repo && (prior.thread.ticket?.number ?? null) === op.issue, reused)
    return board
  }
  requireCurrent(!board.parents.some(p => p.id === id || p.children.some(c => c.id === id)), 'ID が重複しています')
  const linked = op.issue === null ? { board, ticket: null, dueAt: null } : attach(board, repo, op.issue)
  const parent: Parent = {
    id, title, summary, stage: 'work', actor: 'parent', next: '受入条件案を作成',
    criteria: [], reviewed: false, children: [], quality: 'pending', evidence: '', request: null,
    dueAt: linked.dueAt, startAt: null, forecastAt: null, heldAt: null, revision: 1, updatedAt: now,
    thread: { repo, ticket: linked.ticket, key: op.key, createdAt: now, notes: [] },
  }
  return { ...linked.board, parents: [...board.parents, parent] }
}

function syncIssue(t: Thread, ticket: Ticket): Ticket {
  checkTicket(ticket)
  check(ticket.state !== 'unknown' && ticket.checkedAt !== null)
  const prior = t.ticket
  requireCurrent(prior && ticket.number === prior.number, '対象の Issue が一致しません')
  requireCurrent(prior.checkedAt === null || ticket.checkedAt >= prior.checkedAt, '古い Issue の確認時刻です')
  requireCurrent(prior.updatedAt === null || ticket.updatedAt === null || ticket.updatedAt >= prior.updatedAt,
    '古い Issue の状態です')
  // A failed read cannot erase the provider timestamp used to detect stale updates.
  if (ticket.state === 'unavailable') {
    return { ...prior, state: 'unavailable', updatedAt: ticket.updatedAt ?? prior.updatedAt, checkedAt: ticket.checkedAt }
  }
  return { ...ticket }
}

export const threadPayloads: Record<ThreadUpdate['action'], string[]> = {
  syncProject: ['project'],
  syncIssue: ['id', 'revision', 'repo', 'ticket'],
  bindCodex: ['id', 'revision', 'repo', 'codexId'],
  newThread: ['repo', 'title', 'text', 'issue', 'key'],
  addNote: ['id', 'revision', 'key', 'text'],
  linkIssue: ['id', 'revision', 'issue'],
  schedule: ['id', 'revision', 'dueAt', 'forecastAt'],
  bindThread: ['id', 'revision', 'url'],
}

export function applyThreadUpdate(board: Board, op: ThreadUpdate, now: number): Board {
  check(time(now) && op && typeof op.action === 'string' && Object.hasOwn(threadPayloads, op.action))
  fields(op, ['action', ...threadPayloads[op.action]])
  if (op.action === 'syncProject') return syncProject(board, op.project)
  if (op.action === 'newThread') return create(board, op, now)

  check(nonempty(op.id) && op.id === op.id.trim() && Number.isSafeInteger(op.revision) && op.revision >= 0)
  const p = board.parents.find(row => row.id === op.id)
  requireCurrent(p?.thread, '対象の親スレッドがありません')
  const repo = p.thread.repo
  if (op.action === 'syncIssue' || op.action === 'bindCodex') {
    requireCurrent(parseRepo(op.repo) === repo, 'リポジトリが一致しません')
  }
  if (op.action === 'addNote') {
    check(validKey(op.key) && nonempty(op.text) && op.text.trim().length <= 2000)
    if (keyInUse(board, op.key)) {
      const last = p.thread.notes.at(-1)
      requireCurrent(last?.key === op.key && last.text === op.text.trim() &&
        last.at === p.updatedAt && op.revision + 1 === p.revision, reused)
      return board
    }
  }
  requireCurrent(op.revision === p.revision)
  check(Number.isSafeInteger(p.revision + 1))
  const thread = { ...p.thread, repo }
  const next = { ...p, thread, revision: p.revision + 1, updatedAt: now }
  switch (op.action) {
    case 'schedule':
      requireCurrent(active(p), '完了済み・アーカイブ済みの予定は変更できません')
      check(op.dueAt === null || time(op.dueAt))
      check(op.forecastAt === null || time(op.forecastAt))
      next.dueAt = op.dueAt
      next.forecastAt = op.forecastAt
      break
    case 'syncIssue':
      thread.ticket = syncIssue(thread, op.ticket)
      board = reflectIssue(board, repo, thread.ticket)
      break
    case 'bindCodex':
      check(validUuid(op.codexId))
      requireCurrent(p.stage === 'work' && p.actor === 'parent' && !p.reviewed && !paused(p),
        '作業開始前の親を選択してください')
      requireCurrent(!p.threadUrl, '会話は連携済みです')
      requireCurrent(!thread.codexId && !board.parents.some(row =>
        row.thread?.codexId?.toLowerCase() === op.codexId.toLowerCase()), 'Codex は連携済みです')
      thread.codexId = op.codexId.toLowerCase()
      break
    case 'bindThread':
      check(validThreadUrl(op.url), 'ChatGPT の会話 URL を確認してください')
      requireCurrent(!p.threadUrl && !thread.codexId, '会話は連携済みです')
      next.threadUrl = op.url
      break
    case 'linkIssue': {
      requireCurrent(canLinkIssue(p, board), 'Issue は作業開始前の未連携の親だけに関連付けられます')
      const linked = attach(board, repo, op.issue)
      thread.ticket = linked.ticket
      next.dueAt ??= linked.dueAt
      board = linked.board
      break
    }
    case 'addNote':
      thread.notes = [...thread.notes, { key: op.key, text: op.text.trim(), at: now }]
      delete thread.handedAt
      break
  }
  return { ...board, parents: board.parents.map(row => row === p ? next : row) }
}
