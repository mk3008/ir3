import { useState } from 'react'
import type { Board, Parent } from './model.ts'
import type { Suggestion } from './threadTypes.ts'
import { parseRepo, paused } from './threads.ts'
import { candidates, planRows } from './plan.ts'

interface Props {
  board: Board
  now: number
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

function Issue({ repo, number, title }: { repo: string, number: number, title?: string }) {
  return <a href={`https://github.com/${repo}/issues/${number}`} target="_blank" rel="noopener noreferrer">
    <span>#{number}{title && ' ' + title}</span>
  </a>
}

function Focus({ when, step }: { when: string, step: Step }) {
  const action = nextAction(step)
  return <span className="plan-focus">
    <b>{when}</b>
    <span data-plan={step.label}>{step.label}</span>
    <span>#{step.number} {action || step.title}</span>
  </span>
}

function nextAction(step: Step) {
  if (step.label === '要対応') return step.linked?.request?.question
  if (step.label === '進行中' || step.label === '外部待ち') return step.linked?.next
}

function StepNotes({ step }: { step: Step }) {
  const action = nextAction(step)
  return <>
    {step.note && <p>{step.note}</p>}
    {action && action !== step.note && <p>{action}</p>}
  </>
}

function GoalRow({ row, repo, now, onDraft, onView }: {
  row: Row, repo: string, now: number, onDraft: (step: Step) => void, onView: Props['onView']
}) {
  const { steps, done } = row
  const first = (label: string) => steps.find(s => s.label === label)
  const current = first('要対応') ?? first('要確認') ?? first('進行中') ??
    first('終了を確認') ?? first('状態未確認') ?? first('外部待ち') ?? first('待機') ?? first('保留')
  const next = steps.find(s => s.ready) ??
    steps.find(s => s.label === '前提待ち' && current && s.dependsOn.includes(current.number)) ??
    first('予定') ?? first('前提待ち')

  return <details className="plan-goal">
    <summary>
      <span className="plan-line">
        <strong>{row.title}</strong>
        <span className="plan-health" data-plan={row.health}>{row.health}</span>
      </span>
      <span className="plan-meta">
        <span>目標日 <DateLabel at={row.dueAt} now={now} /></span>
        <progress aria-label="IR3 で完了した作業" value={done} max={steps.length} />
        <span>IR3 完了 {done}/{steps.length}</span>
      </span>
      {current && <Focus when="今" step={current} />}
      {next && <Focus when="次" step={next} />}
    </summary>
    <ol>
      {steps.map(step => <li key={step.number}>
        <div className="plan-line">
          <Issue repo={repo} number={step.number} title={step.title} />
          {step.ready
            ? <button type="button" aria-label={`#${step.number} の相談を下書き`}
                onClick={() => onDraft(step)}>下書きへ</button>
            : <b data-plan={step.label}>{step.label}</b>}
        </div>
        <div className="plan-meta">
          {step.linked && onView && <button type="button" onClick={() => onView(step.linked!)}>
            {step.label === '要対応' ? '要対応へ' : '親を開く'}
          </button>}
          {step.ready && <b data-plan={step.label}>{step.label}</b>}
          <span>期限 <DateLabel at={step.dueAt} now={now} /></span>
          {step.forecastAt !== null && <span>見込み <DateLabel at={step.forecastAt} now={now} /></span>}
          {step.risk && <b data-plan={step.risk}>{step.risk}</b>}
        </div>
        {step.dependsOn.length > 0 && <div className="plan-meta">前提
          {step.dependsOn.map(n => <Issue key={n} repo={repo} number={n} />)}
        </div>}
        <StepNotes step={step} />
      </li>)}
    </ol>
  </details>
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

function UnplannedThread({ p, repo, now, onView }: { p: Parent, repo: string, now: number, onView: Props['onView'] }) {
  const status = threadStatus(p)
  return <li>
    <div className="plan-line">
      {p.thread?.ticket ? <Issue repo={repo} number={p.thread.ticket.number} title={p.title} /> : <span>{p.title}</span>}
      <b data-plan={status}>{status}</b>
    </div>
    {onView && <button type="button" onClick={() => onView(p)}>{status === '要対応' ? '要対応へ' : '親を開く'}</button>}
    {p.dueAt !== null && <p>期限 <DateLabel at={p.dueAt} now={now} /></p>}
  </li>
}

function initialRepo() {
  if (typeof window === 'undefined') return
  const value = new URLSearchParams(window.location.search).get('repo')
  if (!value) return
  try {
    return parseRepo(value)
  } catch {
    return
  }
}

export function ProjectPlan({ board, now, onChoose, onView }: Props) {
  const [selection, setSelection] = useState(initialRepo)
  const [manual, setManual] = useState('')
  const [error, setError] = useState('')
  const repos = new Set(board.projects?.map(p => parseRepo(p.repo)))
  for (const p of board.parents) if (p.thread) repos.add(parseRepo(p.thread.repo))
  const repo = selection === '' || (selection && repos.has(selection)) ? selection : [...repos][0] ?? ''
  const project = board.projects?.find(p => parseRepo(p.repo) === repo)
  const goals = project ? planRows(board, project, now) : []
  const picks = project ? candidates(board, project, now).slice(0, 3) : []
  const planned = new Set(goals.flatMap(row => row.steps.map(s => s.number)))
  const other = board.parents.filter(p => p.thread && parseRepo(p.thread.repo) === repo &&
    (!p.thread.ticket || !planned.has(p.thread.ticket.number)))

  function draft(step: Step) {
    if (!project || !step.ready) return
    onChoose(repo, picks.find(s => s.number === step.number) ?? {
      number: step.number, title: step.title, reason: step.note, dueAt: step.dueAt, updatedAt: project.syncedAt,
    })
  }
  const rows = goals.map((row, i) =>
    <GoalRow key={`${repo}/${i}/${row.title}`} row={row} repo={repo} now={now} onDraft={draft} onView={onView} />
  )

  return <section className="panel project-plan">
    <div className="plan-line">
      <h2>プロジェクト計画</h2>
      {repo && <button type="button" aria-label={`${repo} でスレッドを作成`}
        onClick={() => onChoose(repo)}>＋ ここで作成</button>}
    </div>
    {repos.size > 0 && <select aria-label="リポジトリ" value={repo}
      onChange={e => { setSelection(e.currentTarget.value); setError('') }}>
      {[...repos].map(name => <option key={name} value={name}>{name}</option>)}
      <option value="">ほかのリポジトリを入力</option>
    </select>}
    {!repo ? <form data-draft={!!manual} onSubmit={e => {
      e.preventDefault()
      let name: string
      try {
        name = parseRepo(manual)
      } catch {
        setError('リポジトリ名（owner/name）か GitHub の URL を入力してください。')
        return
      }
      onChoose(name)
    }}>
      {!repos.size && <p className="plan-empty">同期済みの計画はありません。リポジトリを指定して相談を始められます。</p>}
      <label>{repos.size ? '所有者 / リポジトリ名' : 'リポジトリ'}
        <input type="text" autoCapitalize="none" spellCheck={false} placeholder="owner/name" value={manual}
          aria-invalid={!!error} onChange={e => { setManual(e.currentTarget.value); setError('') }} />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="buttons"><button className="primary" type="submit">新規スレッドへ</button></div>
    </form> : <>
      {project && <div className="plan-meta plan-stats">
        <a href={`https://github.com/${repo}/issues`} target="_blank" rel="noopener noreferrer">
          {project.openCount === undefined ? 'Issue 一覧' : `未解決の Issue ${project.openCount}件`} ↗
        </a>
        <span>計画対象 {planned.size}件</span>
        <span>最終同期 <DateLabel at={project.syncedAt} now={now} /></span>
      </div>}
      {rows.length ? rows.slice(0, 3) : <p className="plan-empty">
        {project ? '目標はまだ登録されていません。' : '計画はまだ同期されていません。'}
      </p>}
      {rows.length > 3 && <details key={'more-' + repo}>
        <summary>ほかの目標 {rows.length - 3}件</summary>
        {rows.slice(3)}
      </details>}
      {picks.length > 0 && <>
        <h3>次に相談する候補</h3>
        <ol>
          {picks.map(pick => <li key={pick.number} className="plan-line">
            <div>
              <Issue repo={repo} number={pick.number} title={pick.title} />
              <p>{pick.dueAt !== null ? '期限' : '更新'} <DateLabel at={pick.dueAt ?? pick.updatedAt} now={now} /></p>
              <p>{pick.reason}</p>
            </div>
            <button type="button" aria-label={`#${pick.number} を下書きへ`}
              onClick={() => onChoose(repo, pick)}>下書きへ</button>
          </li>)}
        </ol>
      </>}
      {other.length > 0 && <details key={repo}>
        <summary>計画外のスレッド {other.length}件</summary>
        <ol>{other.map(p => <UnplannedThread key={p.id} p={p} repo={repo} now={now} onView={onView} />)}</ol>
      </details>}
    </>}
  </section>
}
