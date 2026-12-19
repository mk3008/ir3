import { useState } from 'react'
import type { Board, Parent } from './model.ts'
import type { Suggestion } from './threadTypes.ts'
import { parseRepo, paused } from './threads.ts'
import { candidates, planRows } from './plan.ts'
import { hasThreadDraft } from './ThreadView.tsx'

interface Props {
  board: Board
  now: number
  selection?: string
  onSelect?: (repo: string) => void
  onQuick?: (repo: string, suggestion: Suggestion) => void
  busy?: boolean
  onView?: (p: Parent) => void
  onChoose: (repo: string, suggestion?: Suggestion) => void
}
type Row = ReturnType<typeof planRows>[number]
type Step = Row['steps'][number]

const format = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function DateLabel({ at, now }: { at: number | null, now: number }) {
  if (at === null) return <>未設定</>
  const full = format.format(at)
  const sameYear = full.split('/')[0] === format.format(now).split('/')[0]
  return <time dateTime={new Date(at).toISOString()} title={full + '（日本時間）'}>
    {sameYear ? full.slice(full.indexOf('/') + 1) : full}
  </time>
}

function Issue({ repo, number, full }: { repo: string, number: number, full?: boolean }) {
  return <a href={`https://github.com/${repo}/issues/${number}`} target="_blank" rel="noopener noreferrer"
    aria-label={`GitHub で ${repo}#${number} を開く`}>
    <span>{full && repo}#{number}</span>
  </a>
}

interface Actions extends Pick<Props, 'busy' | 'onQuick' | 'onView' | 'onChoose' | 'now'> {
  repo: string
  picks: Suggestion[]
  syncedAt: number
}

function Create({ pick, actions }: { pick: Suggestion, actions: Actions }) {
  const { busy, onQuick, onChoose, repo, picks } = actions
  const edit = () => onChoose(repo, pick)
  const resume = picks.includes(pick) && hasThreadDraft(repo, pick)
  if (!onQuick || pick !== picks[0] || pick.title.trim().length > 120 || resume) {
    const label = resume ? '下書きを続ける' : '下書きへ'
    return <button type="button" disabled={busy} aria-label={`#${pick.number} の${label}`}
      onClick={edit}>{label}</button>
  }
  return <div className="plan-create">
    <div className="buttons">
      <button type="button" disabled={busy} onClick={edit}>タイトルを編集</button>
      <button type="button" className="primary" disabled={busy}
        onClick={() => onQuick(repo, pick)}>相談を作る</button>
    </div>
    <p>IR3 に保存するだけで、作業は開始しません。保存後は Issue を変更できません。</p>
  </div>
}

function Task({ step, when, actions, expanded }: {
  step: Step, when: string, actions: Actions, expanded: boolean
}) {
  const { repo, now, picks, onView, busy } = actions
  const { linked, label, number } = step
  const pick = step.ready ? picks.find(s => s.number === number) ?? {
    number, title: step.title, reason: step.note, dueAt: step.dueAt, updatedAt: actions.syncedAt,
  } : undefined
  const action = label === '要対応' ? linked?.request?.question :
    label === '進行中' || label === '外部待ち' ? linked?.next : undefined
  const title = pick?.title ?? step.title
  const note = action || pick?.reason || step.note
  const blocked = label === '前提待ち'

  return <li>
    <div className="plan-line">
      {when && <b>{when}</b>}
      <Issue repo={repo} number={number} full={!!pick && pick === picks[0]} />
      {!step.ready && <b data-plan={label}>{label}</b>}
      {linked && onView && <button type="button" disabled={busy} onClick={() => onView(linked)}
        aria-label={`#${number} の相談を開く${label === '要対応' ? '・判断する' : ''}`}>{label === '要対応' ? '判断する' : '相談を開く'}</button>}
    </div>
    <strong>{title}</strong>
    {note && note !== title && <p>{note}</p>}
    {expanded && step.title !== title && <p>工程　{step.title}</p>}
    {expanded && step.note && step.note !== note && step.note !== title && <p>{step.note}</p>}
    {(expanded || blocked) && step.dependsOn.length > 0 && <div className="plan-meta">
      前提 {step.dependsOn.map(n => <Issue key={n} repo={repo} number={n} />)}
    </div>}
    {(expanded || pick || step.risk === '期限超過' || step.risk === '要注意') && <div className="plan-meta">
      <span>期限 <DateLabel at={step.dueAt ?? pick?.dueAt ?? null} now={now} /></span>
      {step.forecastAt !== null && <span>見込み <DateLabel at={step.forecastAt} now={now} /></span>}
      {step.risk && <b data-plan={step.risk}>{step.risk}</b>}
      {expanded && pick && picks.includes(pick) && <span>更新 <DateLabel at={pick.updatedAt} now={now} /></span>}
    </div>}
    {pick && <Create pick={pick} actions={actions} />}
  </li>
}

function GoalRow({ row, actions }: { row: Row, actions: Actions }) {
  const [expanded, setExpanded] = useState(false)
  const { steps, done } = row
  const first = (label: string) => steps.find(s => s.label === label)
  const current = first('要対応') ?? first('要確認') ?? first('進行中') ??
    first('終了を確認') ?? first('状態未確認') ?? first('外部待ち') ?? first('待機') ?? first('保留')
  const recommended = actions.picks.map(p => steps.find(s => s.number === p.number && s.ready)).find(Boolean)
  const next = recommended ?? steps.find(s => s.ready) ??
    steps.find(s => s.label === '前提待ち' && current && s.dependsOn.includes(current.number)) ??
    first('予定') ?? first('前提待ち')
  const visible = expanded ? steps : [current, next].filter((s): s is Step => !!s)
  const more = actions.picks.filter(p => p.number !== next?.number && steps.some(s => s.number === p.number))

  return <section className="plan-goal">
    <div className="plan-line">
      <h2>{row.title}</h2>
      <b data-plan={row.health}>{row.health}</b>
    </div>
    <div className="plan-meta">
      <span>目標日 <DateLabel at={row.dueAt} now={actions.now} /></span>
      <progress aria-label="IR3 で完了した作業" value={done} max={steps.length} />
      <span>IR3 完了 {done}/{steps.length}</span>
    </div>
    <ol>{visible.map(step => <Task key={step.number} step={step} actions={actions} expanded={expanded}
      when={step === current ? '今' : step === next ? '次' : ''} />)}</ol>
    <button className="plan-expand" type="button" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? '工程を閉じる' : `全${steps.length}工程と前提`}
      {!expanded && more.length > 0 && <small>ほかの候補 {more.length}件</small>}
    </button>
  </section>
}

function threadStatus(p: Parent) {
  if (p.stage === 'archived') return 'アーカイブ'
  if (p.stage === 'settled') return '完了'
  if (paused(p)) return p.thread?.ticket?.state === 'closed' ? '終了を確認' : '状態未確認'
  if (p.heldAt !== null) return '保留'
  if (p.actor === 'human') return '要対応'
  if (p.actor === 'external') return '外部待ち'
  return p.stage === 'scheduled' ? '予定' : '進行中'
}

function UnplannedThread({ p, actions }: { p: Parent, actions: Actions }) {
  const { onView, repo, busy, now } = actions
  const status = threadStatus(p)
  return <li>
    <div className="plan-line">
      {p.thread?.ticket && <Issue repo={repo} number={p.thread.ticket.number} />}
      <b data-plan={status}>{status}</b>
      {onView && <button type="button" disabled={busy} onClick={() => onView(p)}>
        {status === '要対応' ? '判断する' : '相談を開く'}
      </button>}
    </div>
    <strong>{p.title}</strong>
    {p.dueAt !== null && <p>期限 <DateLabel at={p.dueAt} now={now} /></p>}
  </li>
}

function initialRepo() {
  if (typeof window === 'undefined') return
  const value = new URLSearchParams(window.location.search).get('repo')
  if (value === null) return
  try {
    return { name: parseRepo(value), invalid: false }
  } catch {
    return { name: '', invalid: true }
  }
}

export function ProjectPlan({ board, now, onChoose, onView, onQuick, busy, selection, onSelect }: Props) {
  const [local, setLocal] = useState(initialRepo)
  const selected = selection ?? local?.name
  const [error, setError] = useState('')
  const repos = new Set(board.projects?.map(p => parseRepo(p.repo)))
  for (const p of board.parents) if (p.thread) repos.add(parseRepo(p.thread.repo))
  const missing = selected && !repos.has(selected)
  const invalid = selection === undefined && local?.invalid
  const repo = missing ? '' : selected ?? [...repos][0] ?? ''
  const [manual, setManual] = useState(missing ? selected : '')
  const project = board.projects?.find(p => parseRepo(p.repo) === repo)
  const goals = project ? planRows(board, project, now) : []
  const picks = project ? candidates(board, project, now) : []
  const planned = new Set(goals.flatMap(row => row.steps.map(s => s.number)))
  const other = board.parents.filter(p => p.thread && parseRepo(p.thread.repo) === repo &&
    (!p.thread.ticket || !planned.has(p.thread.ticket.number)))

  const actions = { repo, now, picks, onChoose, onQuick, onView, busy, syncedAt: project?.syncedAt ?? now }
  const outside = picks.filter(p => !planned.has(p.number))
  // Keep the first ready suggestion actionable even when its goal would be collapsed.
  const lead = goals.findIndex(row => row.steps.some(s => s.number === picks[0]?.number))
  if (lead >= 3) goals.unshift(...goals.splice(lead, 1))
  const rows = goals.map((row, i) =>
    <GoalRow key={`${repo}/${i}/${row.title}`} row={row} actions={actions} />
  )

  function select(name: string) {
    setLocal({ name, invalid: false })
    onSelect?.(name)
    setError('')
  }

  return <section className="project-plan" aria-label="プロジェクト計画">
    {repos.size > 0 && (repos.size <= 3
      ? <div className="plan-repos" role="group" aria-label="リポジトリ">
          {[...repos].map(name => <button key={name} type="button" disabled={busy}
            aria-pressed={repo === name} onClick={() => select(name)}>{name}</button>)}
        </div>
      : <select aria-label="リポジトリ" value={repo} disabled={busy} onChange={e => select(e.currentTarget.value)}>
          {[...repos].map(name => <option key={name} value={name}>{name}</option>)}
          <option value="">ほかのリポジトリを入力</option>
        </select>)}
    {!repo ? <form data-draft={!!manual} onSubmit={e => {
      e.preventDefault()
      if (busy) return
      let name: string
      try {
        name = parseRepo(manual)
      } catch {
        setError('リポジトリ名（owner/name）か GitHub の URL を入力してください。')
        return
      }
      onChoose(name)
    }}>
      {invalid ? <p role="alert">リンクのリポジトリ名が正しくありません。リポジトリを指定してください。</p>
        : missing ? <p role="alert">{selected} の計画が見つかりません。別のリポジトリを選ぶか、名前を確認して新規相談を作成してください。</p>
        : !repos.size && <p className="plan-empty">同期済みの計画はありません。リポジトリを指定して相談を始められます。</p>}
      <label>{repos.size ? '所有者 / リポジトリ名' : 'リポジトリ'}
        <input type="text" disabled={busy} autoCapitalize="none" spellCheck={false} placeholder="owner/name" value={manual}
          aria-invalid={!!error} onChange={e => { setManual(e.currentTarget.value); setError('') }} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="buttons"><button className="primary" type="submit" disabled={busy || !manual.trim()}>新規スレッドへ</button></div>
    </form> : <>
      {rows.length ? rows.slice(0, 3) : <p className="plan-empty">
        {project ? '目標はまだ登録されていません。' : '計画はまだ同期されていません。'}
      </p>}
      {rows.length > 3 && <details key={'more-' + repo}>
        <summary>ほかの目標 {rows.length - 3}件</summary>
        {rows.slice(3)}
      </details>}
      {outside.length > 0 && <section className="plan-goal">
        <h2>計画外の相談候補</h2>
        <ol>{outside.map(pick => <li key={pick.number}>
          <Issue repo={repo} number={pick.number} full />
          <strong>{pick.title}</strong>
          <p>{pick.reason}</p>
          <p>{pick.dueAt !== null ? '期限' : '更新'} <DateLabel at={pick.dueAt ?? pick.updatedAt} now={now} /></p>
          <Create pick={pick} actions={actions} />
        </li>)}</ol>
      </section>}
      {other.length > 0 && <details key={repo}>
        <summary>計画外のスレッド {other.length}件</summary>
        <ol>{other.map(p => <UnplannedThread key={p.id} p={p} actions={actions} />)}</ol>
      </details>}
      {project && <div className="plan-meta plan-stats">
        <a href={`https://github.com/${repo}/issues`} target="_blank" rel="noopener noreferrer">
          {project.openCount === undefined ? 'Issue 一覧' : `未解決の Issue ${project.openCount}件`}
        </a>
        <span>計画対象 {planned.size}件</span>
        <span>最終同期 <DateLabel at={project.syncedAt} now={now} /></span>
      </div>}
      <div className="plan-other">
        <button type="button" disabled={busy} onClick={() => onChoose(repo)}>このリポジトリで新規相談</button>
        {repos.size <= 3 && <button type="button" disabled={busy} onClick={() => select('')}>ほかのリポジトリ</button>}
      </div>
    </>}
  </section>
}
