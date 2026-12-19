import type { Board, Parent } from './model.ts'
import type { PlanStep, Project, Suggestion } from './threadTypes.ts'

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('計画の形式または依存関係が正しくありません')
}
const natural = (v: number) => Number.isSafeInteger(v) && v > 0
const date = (v: number | null) => v === null || Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000
const title = (s: string) => typeof s === 'string' && s.trim().length > 0 && s.length <= 200

export function validatePlan(p: Project) {
  if (p.openCount !== undefined) requireValid(Number.isSafeInteger(p.openCount) && p.openCount >= 0)
  if (p.goals === undefined) return
  requireValid(Array.isArray(p.goals) && p.goals.length <= 20)
  const ids = new Map<number, PlanStep>()
  for (const goal of p.goals) {
    requireValid(goal && Object.keys(goal).every(k => ['title','dueAt','steps'].includes(k)))
    requireValid(title(goal.title) && date(goal.dueAt) && Array.isArray(goal.steps) && goal.steps.length > 0)
    for (const step of goal.steps) {
      requireValid(step && Object.keys(step).every(k => ['number','title','dueAt','forecastAt','state','mode','note','dependsOn'].includes(k)))
      requireValid(natural(step.number) && !ids.has(step.number) && ids.size < 150)
      requireValid(title(step.title) && typeof step.note === 'string' && step.note.length <= 500)
      requireValid(['open','closed','unknown'].includes(step.state) && ['ready','active','waiting','later','review'].includes(step.mode))
      requireValid(date(step.dueAt) && date(step.forecastAt))
      requireValid(Array.isArray(step.dependsOn) && step.dependsOn.every(natural) && new Set(step.dependsOn).size === step.dependsOn.length)
      ids.set(step.number, step)
    }
  }
  const visiting = new Set<number>(), visited = new Set<number>()
  function visit(n: number) {
    if (visited.has(n)) return
    const item = ids.get(n)
    requireValid(item && !visiting.has(n))
    visiting.add(n)
    item.dependsOn.forEach(visit)
    visiting.delete(n)
    visited.add(n)
  }
  ids.forEach(s => visit(s.number))
}

export type PlanRow = PlanStep & { linked?: Parent, label: string, risk: string, ready: boolean }
function completed(p?: Parent) {
  return p?.stage === 'settled' || p?.archivedFrom === 'settled'
}
function linkedParents(board: Board, repo: string) {
  const links = new Map<number, Parent>()
  const priority = { work: 2, scheduled: 2, settled: 1, archived: 0 }
  for (const p of board.parents) {
    if (p.thread?.repo.toLowerCase() !== repo.toLowerCase() || !p.thread.ticket) continue
    const prev = links.get(p.thread.ticket.number)
    if (!prev || priority[p.stage] > priority[prev.stage] ||
        (priority[p.stage] === priority[prev.stage] && p.updatedAt > prev.updatedAt)) {
      links.set(p.thread.ticket.number, p)
    }
  }
  return links
}
export function planRows(board: Board, project: Project, now: number) {
  const links = linkedParents(board, project.repo)
  return (project.goals ?? []).map(goal => {
    const steps: PlanRow[] = goal.steps.map(step => {
      const linked = links.get(step.number)
      const state = linked?.thread?.ticket?.state ?? step.state
      const blocked = step.dependsOn.some(dep => !completed(links.get(dep)))
      const dueAt = linked?.dueAt ?? step.dueAt ?? goal.dueAt
      const forecastAt = linked?.forecastAt ?? step.forecastAt
      const done = completed(linked)
      const label = done ? '完了' : state === 'closed' ? '終了を確認' : state !== 'open' ? '状態未確認'
        : linked?.stage === 'archived' ? '保留' : linked && linked.heldAt !== null ? '保留'
        : linked?.actor === 'human' ? '要対応' : linked?.actor === 'external' ? '外部待ち' : linked?.stage === 'work' ? '進行中'
        : blocked ? '前提待ち' : linked?.stage === 'scheduled' ? '予定'
        : { ready: '着手候補', active: '進行中', waiting: '待機', later: '予定', review: '要確認' }[step.mode]
      const risk = done ? '' : dueAt !== null && now > dueAt ? '期限超過'
        : dueAt === null || forecastAt === null ? '見通し不明'
        : forecastAt < now || forecastAt >= dueAt ? '要注意' : '余裕あり'
      return { ...step, dueAt, forecastAt, linked, state: state === 'unavailable' ? 'unknown' : state,
        label, risk, ready: !linked && !blocked && state === 'open' && step.mode === 'ready' }
    })
    const done = steps.filter(s => s.label === '完了').length
    const remaining = steps.filter(s => s.label !== '完了')
    const health = !remaining.length ? '完了'
      : (goal.dueAt !== null && goal.dueAt < now) || remaining.some(s => s.risk === '期限超過') ? '期限超過'
      : remaining.some(s => s.risk === '要注意' || s.label === '終了を確認' ||
          (goal.dueAt !== null && s.forecastAt !== null && s.forecastAt >= goal.dueAt)) ? '要注意'
      : goal.dueAt === null || remaining.some(s => s.risk === '見通し不明' || s.state !== 'open' || s.label === '保留' || s.label === '外部待ち' || s.label === '待機') ? '見通し不明'
      : '余裕あり'
    return { title: goal.title, dueAt: goal.dueAt, steps, done, health }
  })
}

// Only pull ready issues into view. The plan does not instantiate threads.
export function candidates(board: Board, project: Project, now: number): Suggestion[] {
  const rows = planRows(board, project, now)
  const items = new Map<number, PlanRow>()
  for (const row of rows) for (const step of row.steps) items.set(step.number, step)
  const links = linkedParents(board, project.repo)
  return project.suggestions.filter(s => !links.has(s.number) && (items.get(s.number)?.ready ?? true))
    .map(s => ({ ...s, dueAt: items.get(s.number)?.dueAt ?? s.dueAt }))
    .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)).slice(0, 3)
}
