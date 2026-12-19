import { useEffect, useRef, useState } from 'react'
import type { Action, Board, Command, Decision, Parent, Quality } from './model.ts'
import { pendingParents, risk } from './queue.ts'
import type { PhoneUpdate, Suggestion } from './threadTypes.ts'
import { firstDecision, group, status } from './focus.ts'
import { Handoff } from './Handoff.tsx'
import { needsWork, nextHandoff, parentTurn } from './handoff.ts'
import { useDraft, writeDraft } from './useDraft.ts'
import { parseRepo, canLinkIssue, paused } from './threads.ts'
import { NewThread, ThreadMeta, ThreadTools, submissionKey } from './ThreadView.tsx'
import { ProjectPlan } from './ProjectPlan.tsx'

interface QueueProps {
  board: Board
  now: number
  busy: boolean
  error: string
  notice: string
  onCommand: (cmd: Command) => Promise<boolean>
  onThread?: (op: PhoneUpdate) => Promise<boolean>
  onRefresh: () => void
  mode: 'live' | 'demo'
}

const tabs = { pending: '要対応', work: '進行中', scheduled: '予定', held: '保留', settled: '完了', archived: 'アーカイブ' }
type Tab = keyof typeof tabs
const emptyLabels: Record<Tab, string> = {
  pending: '今、確認が必要な依頼はありません',
  work: '進行中の作業はありません',
  scheduled: '着手予定の作業はありません',
  held: '保留中の依頼はありません',
  settled: '完了した作業はありません',
  archived: 'アーカイブは空です',
}
const actors = { human: 'あなた', parent: '親スレッド', child: '子', external: '外部', none: 'なし' }
const kinds = { criteria: '受入条件の確認', question: '質問への回答', acceptance: '成果の受け入れ' }
const quality = { passed: '合格', pending: '未確認', failed: '要修正' }
const progress = { queued: '待機中', running: '作業中', blocked: '中断中', done: '完了' }
const actions: Record<Action, string> = {
  answer: '回答', accept: '承認', return: '差し戻し', hold: '保留', resume: '保留解除',
  archive: 'アーカイブ', restore: '復元', start: '着手',
}

const paths = {
  plus: 'M12 4v16M4 12h16',
  refresh: 'M20 10a8 8 0 1 0-1.6 7M20 4v6h-6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  check: 'm4 12 5 5L20 6',
  external: 'M13 4h7v7m0-7L10 14m0-9H4v15h15v-6',
  chevron: 'm9 6 6 6-6 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-5v5l3 2',
  checklist: 'm3 6 1.5 1.5L7 5m3 1h11M3 12l1.5 1.5L7 11m3 1h11M3 18l1.5 1.5L7 17m3 1h11',
  shield: 'm12 3 8 3v6c0 4-3 7-8 9-5-2-8-5-8-9V6zm-4 9 3 3 5-6',
  bubble: 'M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-6 3v-4a3 3 0 0 1-1-2zM8 9h8m-8 4h5',
  pause: 'M8 5v14m8-14v14',
  back: 'M9 5 3 11l6 6M4 11h10a6 6 0 0 1 6 6v2',
  undo: 'M4 4v6h6M4 10a8 8 0 1 1 2 8',
  play: 'M6 4v16l14-8z',
  alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-9-4v5m0 3v.2',
}
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

function Brand() {
  return <div className="brand">
    <svg aria-hidden="true" width="30" height="30" viewBox="0 0 32 32" fill="none">
      <path d="M3 21 16 28 29 21" stroke="#05756b" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M3 15 16 22 29 15" stroke="#39ac98" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2 8 16 1l14 7-14 7z" fill="#006b61" />
      <path d="m11 8 3.5 2L21 6" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    IR3
  </div>
}

function EmptyState({ tab }: { tab: Tab }) {
  return <section className="panel empty">
    <svg aria-hidden="true" width="136" height="106" viewBox="0 0 136 106" fill="none">
      <circle cx="68" cy="53" r="50" fill="#edf7f4" />
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 23h10m-5-5v10m80 3h8m-4-4v8M13 61h5m-2.5-2.5v5" stroke="#6bb7a7" strokeWidth="2.5" />
        <rect x="36" y="24" width="51" height="64" rx="7" transform="rotate(-11 36 24)" fill="#b8e5d8" stroke="#78bbab" strokeWidth="2" />
        <rect x="46" y="18" width="49" height="65" rx="7" fill="white" stroke="#236f67" strokeWidth="2.5" />
        <path d="M56 32h17" stroke="#236f67" strokeWidth="4" />
        <path d="M56 43h28m-28 9h23m-23 9h16" stroke="#b4d5ce" strokeWidth="3.5" />
        <circle cx="94" cy="72" r="19" fill="#007567" stroke="white" strokeWidth="3" />
        <path d="m85 72 6 6 11-12" stroke="white" strokeWidth="3.5" />
      </g>
    </svg>
    <h2>{emptyLabels[tab]}</h2>
    {tab === 'pending' && <p>親スレッドからの依頼が届くと、ここに表示されます。</p>}
  </section>
}

const dateFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function Stamp({ at, now, clock = false }: { at: number, now: number, clock?: boolean }) {
  const full = dateFormat.format(at)
  const value = full.split('/')[0] === dateFormat.format(now).split('/')[0] ? full.slice(full.indexOf('/') + 1) : full
  return <time dateTime={new Date(at).toISOString()} title={full + '（日本時間）'}>{clock ? full.slice(-5) : value}</time>
}

function marginLabel(p: Parent, now: number) {
  const status = risk(p, now)
  if (status === 'overdue') return '期限超過'
  if (p.dueAt === null || p.forecastAt === null) return '不明'
  if (p.forecastAt < now) return '見込み超過'
  const ms = p.dueAt - p.forecastAt
  if (!ms) return '余裕なし'
  const minutes = Math.floor(Math.abs(ms) / 60000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const duration = days ? days + '日' + (hours % 24 ? hours % 24 + '時間' : '')
    : hours ? hours + '時間' + (minutes % 60 ? minutes % 60 + '分' : '') : minutes ? minutes + '分' : '1分未満'
  return ms < 0 ? duration + '不足' : duration
}

function Schedule({ p, now }: { p: Parent, now: number }) {
  const finished = p.stage === 'settled' || p.archivedFrom === 'settled'
  const archived = p.stage === 'archived'
  return <div className="schedule">
    {p.stage === 'scheduled' || p.archivedFrom === 'scheduled'
      ? <p><b>着手予定</b>{p.startAt === null ? '未設定' : <Stamp at={p.startAt} now={now} />}</p>
      : !finished && <p><b>次の担当</b><strong>{actors[p.actor]}</strong>{p.next && <span>{p.next}</span>}</p>}
    {p.stage === 'scheduled' && !p.reviewed && <p>着手には受入条件の承認が必要です。</p>}
    {!finished && (p.actor === 'none' || archived) && p.next && <p>{p.next}</p>}
    <dl>
      <div><dt>期限</dt><dd>{p.dueAt === null ? '未設定' : <Stamp at={p.dueAt} now={now} />}</dd></div>
      <div><dt>完了見込み</dt><dd>{p.forecastAt === null ? '不明' : <Stamp at={p.forecastAt} now={now} />}</dd></div>
      {finished || archived
        ? <div><dt>最終更新</dt><dd><Stamp at={p.updatedAt} now={now} /></dd></div>
        : <div><dt>余裕</dt><dd className={risk(p, now)}>{marginLabel(p, now)}</dd></div>}
    </dl>
  </div>
}

function QualityLabel({ value }: { value: Quality }) {
  return <span className={'tag ' + value}>{quality[value]}</span>
}

function Evidence({ p }: { p: Parent }) {
  const childrenDone = p.children.filter(c => c.status === 'done').length
  return <>
    {p.request?.kind !== 'criteria' && <details>
      <summary><Icon name="checklist" />受入条件 {p.criteria.length}件
        <span className="detail-status">{p.reviewed ? '承認済み' : '未承認'}</span><Icon name="chevron" />
      </summary>
      <ol className="criteria">{p.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
    </details>}
    <details>
      <summary><Icon name="shield" />親の品質確認
        <span className="detail-status">{p.children.length ? '子の完了 ' + childrenDone + '/' + p.children.length : '子なし'}</span>
        <QualityLabel value={p.quality} /><Icon name="chevron" />
      </summary>
      <div className="evidence">
        <div><strong>親の検証結果</strong><QualityLabel value={p.quality} /></div>
        <p>{p.evidence || '検証の記録はありません。'}</p>
        {p.children.map(child => <div className="child" key={child.id}>
          <div><strong>{child.title}</strong><span>{progress[child.status]}</span><QualityLabel value={child.quality} /></div>
          {child.evidence && <p>{child.evidence}</p>}
        </div>)}
      </div>
    </details>
  </>
}

function needsReceipt(d: Decision) {
  return ['answer', 'return', 'accept', 'start'].includes(d.action)
}

function History({ decisions, now }: { decisions: Decision[], now: number }) {
  if (!decisions.length) return null
  const waiting = decisions.filter(d => needsReceipt(d) && d.receivedAt === null).length
  return <details>
    <summary><Icon name="clock" />操作履歴 {decisions.length}件
      <span className="detail-status">{waiting ? <span className="tag waiting">保存済み・Work 未取得 {waiting}件</span> : '保存済み'}</span>
      <Icon name="chevron" />
    </summary>
    <ol className="history">{decisions.map(d => <li key={d.key}>
      <div><strong>{actions[d.action]}</strong><Stamp at={d.at} now={now} /></div>
      {d.prompt && <p className="history-prompt"><strong>元の質問</strong>{d.prompt}</p>}
      {d.note && <p>{d.note}</p>}
      {needsReceipt(d) && <small>{d.receivedAt === null
        ? '保存済み・Work 未取得'
        : <>親が取得済み　<Stamp at={d.receivedAt} now={now} /></>}
      </small>}
    </li>)}</ol>
  </details>
}

interface CardProps {
  p: Parent
  board: Board
  now: number
  busy: boolean
  decisions: Decision[]
  submit: (action: Action, note?: string) => Promise<boolean>
  onThread?: QueueProps['onThread']
}

function Controls({ p, now, busy, submit }: Pick<CardProps, 'p' | 'now' | 'busy' | 'submit'>) {
  // Preserve a draft on hold, tab changes or a refresh of the same question.
  const scope = JSON.stringify([p.id, p.request, p.criteria])
  const [answer, setAnswer, clearAnswer] = useDraft(scope + ':answer', '')
  const [reason, setReason, clearReason] = useDraft(scope + ':reason', '')
  const [returning, setReturning] = useState(false)
  const [previous, setPrevious] = useState('')
  async function save(action: Action, note = '') {
    if (await submit(action, note)) {
      if (action !== 'hold' && action !== 'resume') {
        clearAnswer()
        clearReason()
      }
    }
  }
  if (p.heldAt !== null) return <div className="buttons">
    <button className="primary" disabled={busy} onClick={() => save('resume')}>要対応に戻す</button>
  </div>
  if (p.stage === 'archived') return <div className="buttons">
    <button disabled={busy} onClick={() => save('restore')}>{p.archivedFrom === 'scheduled' ? '予定' : '完了'}に戻す</button>
  </div>
  if (p.stage === 'scheduled' || p.stage === 'settled') {
    const canStart = p.reviewed && (p.startAt === null || p.startAt <= now)
    return <div className="buttons">
      <button disabled={busy} onClick={() => save('archive')}><Icon name="archive" />アーカイブ</button>
      {p.stage === 'scheduled' && <button className="primary" disabled={busy || !canStart} onClick={() => save('start')}>着手する</button>}
    </div>
  }
  if (!p.request) return null
  const question = p.request.kind === 'question'
  const primary = question ? '回答を保存' : p.request.kind === 'criteria' ? '条件を承認' : '受け入れて完了'
  const text = returning ? reason : answer
  const required = returning || question
  const options = returning ? [] : p.request.choices ?? []
  return <div className="decision" data-draft={!!(answer || reason)}>
    {!!options.length && <div className="reply-choices" role="group" aria-label="回答の候補">
      {options.map(choice => <button key={choice} disabled={busy}
        aria-pressed={answer === choice} onClick={() => {
          if (answer && !options.includes(answer)) setPrevious(answer)
          setAnswer(choice)
        }}>{choice}</button>)}
      {previous && <button disabled={busy} onClick={() => { setAnswer(previous); setPrevious('') }}>元の回答に戻す</button>}
    </div>}
    {required && <label>
      <span><strong>{returning ? 'どう直しますか？' : '回答'}</strong>必須<small>{text.length} / 1000</small></span>
      <textarea key={returning ? 'reason' : 'answer'} autoFocus={returning} required maxLength={1000} rows={2}
        placeholder={returning ? '修正してほしい点' : options.length ? '候補を選ぶか、回答を入力' : 'ここに回答を入力'}
        value={text} disabled={busy} onChange={e => (returning ? setReason : setAnswer)(e.currentTarget.value)} />
    </label>}
    {returning ? <div className="buttons">
      <button disabled={busy} onClick={() => setReturning(false)}>戻る</button>
      <button className="primary return" disabled={busy || !reason.trim()} onClick={() => save('return', reason.trim())}>差し戻しを確定</button>
    </div> : <div className="buttons action-row">
      <button disabled={busy} onClick={() => save('hold')}>保留</button>
      <button disabled={busy} onClick={() => setReturning(true)}>差し戻し</button>
      <button className="primary" disabled={busy || (question && !answer.trim())}
        onClick={() => save(question ? 'answer' : 'accept', question ? answer.trim() : '')}>{primary}</button>
    </div>}
  </div>
}

function ContextLine({ p }: {p: Parent}) {
  const thread = p.thread
  if (!thread) return null
  const ticket = thread.ticket
  return ticket ? <a className="subject" href={'https://github.com/' + thread.repo + '/issues/' + ticket.number}
    rel="noreferrer" target="_blank">{thread.repo} #{ticket.number}<Icon name="external" /></a>
    : <span className="subject">{thread.repo}</span>
}

function TaskCard(props: CardProps) {
  const { p, now, decisions, onThread, board, busy } = props
  const request = p.request
  const stopped = paused(p) && (p.stage === 'work' || p.stage === 'scheduled')
  const review = request?.kind === 'criteria'
  const accepting = request?.kind === 'acceptance'
  const delivery = !!onThread && needsWork(p, decisions)
  const active = p.stage === 'work' || p.stage === 'scheduled'
  const label = request && !stopped && p.heldAt === null ? kinds[request.kind] : status(board, p)
  const pr = request?.url?.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)\/?$/)
  const materials = request?.url && <a className="material" href={request.url} target="_blank" rel="noopener noreferrer">
    {pr ? 'PR #' + pr[1] + ' を見る' : accepting ? '実物を確認' : '関連資料'}<Icon name="external" />
  </a>
  return <article className="panel task">
    <div className="context-line"><ContextLine p={p} /><span className={stopped ? 'overdue' : ''}>{label}</span></div>
    <h2 className={request ? 'subject-title' : ''}>{p.title}</h2>
    {p.dueAt !== null && active && <p className={'deadline ' + risk(p, now)}>
      期限 <Stamp at={p.dueAt} now={now} />　{p.dueAt < now || p.forecastAt !== null ? '余裕 ' + marginLabel(p, now) : '見込み未定'}
    </p>}
    {stopped && <div className="stop-explainer">
      {p.thread?.ticket?.state === 'closed' ? 'GitHub で閉じたため作業を止めています。' : 'Issue の状態を確認できるまで作業を止めています。'}
      Open を確認すると再開できます。
    </div>}
    {request && <section className="prompt">
      <h3>{request.question}</h3>
      {!review && request.instructions && <p>{request.instructions}</p>}
      {!review && materials}
      {review && <>
        <ol className="review-items">{p.criteria.map((criterion, i) => <li key={i}>{criterion}</li>)}</ol>
        {(materials || request.instructions) && <div className="review-more">
          {request.instructions && <details><summary>補足を読む<Icon name="chevron" /></summary><p>{request.instructions}</p></details>}
          {materials}
        </div>}
      </>}
      {accepting && <p className="verified"><Icon name="shield" />{p.evidence || '親の品質確認に合格'}</p>}
    </section>}
    {!request && p.summary && p.summary !== p.title && <p className="summary">{p.summary}</p>}
    {!request && !stopped && !delivery && active && <p className="current-step">
      {p.stage === 'scheduled' ? <>着手予定　{p.startAt === null ? '未設定' : <Stamp at={p.startAt} now={now} />}</>
        : <>{actors[p.actor]}　{p.next}</>}
    </p>}
    {p.stage === 'scheduled' && !p.reviewed && <p>着手するには受入条件の承認が必要です。</p>}
    {(delivery || (stopped && onThread && !p.thread?.codexId)) && <Handoff p={p} busy={busy} />}
    {!stopped && <Controls key={p.id} {...props} />}
    <div className="reference">
      {request && p.summary && <details><summary><Icon name="bubble" />最初の依頼<Icon name="chevron" /></summary><p className="original">{p.summary}</p></details>}
      {p.criteria.length > 0 && <Evidence p={p} />}
      {p.thread && onThread && <ThreadTools p={p} thread={p.thread} projects={board.projects}
        linkAllowed={canLinkIssue(p, board)} busy={busy} onThread={onThread} />}
      <History decisions={decisions} now={now} />
      <details>
        <summary><Icon name="clock" />{p.thread ? '日程・同期の詳細' : '日程の詳細'}<Icon name="chevron" /></summary>
        <Schedule p={p} now={now} />
        {p.thread && <ThreadMeta thread={p.thread} stopped={stopped} title={p.title} />}
      </details>
      {parentTurn(p) && !delivery && !stopped && onThread && <details>
        <summary>Work に引き継ぐ<Icon name="chevron" /></summary><Handoff p={p} busy={busy} />
      </details>}
      {p.threadUrl && <a className="thread" href={p.threadUrl} target="_blank" rel="noopener noreferrer">
        {p.thread ? '連携した会話を開く' : '親スレッドを開く'}<Icon name="external" />
      </a>}
    </div>
  </article>
}

type Page = 'pending' | 'plan' | 'threads'
type Filter = 'active' | 'held' | 'scheduled' | 'settled' | 'archived'
const filters = { active: '進行中', held: '保留', scheduled: '予定', settled: '完了', archived: 'アーカイブ' }

function groupsFor(board: Board) {
  const entries: Record<Filter,Parent[]> = { active: [], held: [], scheduled: [], settled: [], archived: [] }
  for (const p of board.parents) {
    const key = group(p)
    entries[key === 'work' || key === 'pending' ? 'active' : key].push(p)
  }
  for (const list of Object.values(entries)) list.sort((a,b) => b.updatedAt - a.updatedAt)
  return entries
}

function Index({ board, now, view, busy, filter, setFilter }: {
  board: Board, now: number, view: (p:Parent)=>void, busy:boolean, filter: Filter, setFilter:(f:Filter)=>void
}) {
  const lists = groupsFor(board)
  return <section className="panel directory">
    <div className="filters" role="group" aria-label="状態で絞り込み">
      {(Object.keys(filters) as Filter[]).map(k => <button key={k} disabled={busy} aria-pressed={filter===k}
        onClick={() => setFilter(k)}>{filters[k]} {lists[k].length}</button>)}
    </div>
    {!lists[filter].length && <p>{filters[filter]}のスレッドはありません。</p>}
    {lists[filter].map(p => <button className="record" key={p.id} disabled={busy} onClick={() => view(p)}>
      <span>
        <span className="row-meta">
          <b>{status(board,p)}</b>
          {p.thread && <span>{p.thread.repo}{p.thread.ticket && ' #' + p.thread.ticket.number}</span>}
        </span>
        <strong>{p.title}</strong>
        {p.dueAt !== null && p.stage !== 'settled' && p.stage !== 'archived' &&
          <span className={risk(p, now)}>期限 <Stamp at={p.dueAt} now={now} /></span>}
      </span><Icon name="chevron" />
    </button>)}
  </section>
}

function entryRepo() {
  if (typeof window === 'undefined') return
  const value = new URLSearchParams(window.location.search).get('repo')
  if (value !== null) try { return parseRepo(value) } catch { return '' }
}

export function QueueView({ board, now, busy, error, notice, onCommand, onThread, onRefresh, mode }: QueueProps) {
  const demo = mode === 'demo'
  const live = !demo && !!onThread
  const [page, setPage] = useState<Page>(() => live && typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has('repo') ? 'plan' : 'pending')
  const [selection, setSelection] = useState<string>()
  const [focus, setFocus] = useState('')
  const [filter, setFilter] = useState<Filter>('active')
  const [draft, setDraft] = useState<{ repo: string, suggestion?: Suggestion } | null>(null)
  const [sent, setSent] = useState('')
  const [dismissed, setDismissed] = useState('')
  const locked = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const count = pendingParents(board).length
  const decision = firstDecision(board, focus)
  const selected = board.parents.find(p => p.id === focus)
  const current = page === 'pending' ? decision : page === 'threads' ? selected : undefined
  const waiting = live && page === 'pending' && !draft
    ? board.parents.find(p => p.id === sent && needsWork(p, board.decisions)) ??
      (!count && !focus ? nextHandoff(board) : undefined)
    : undefined
  const showPlan = live && (page === 'plan' || (page === 'pending' && !current && !focus && !waiting))
  const repo = selection ?? entryRepo() ?? board.projects?.[0]?.repo ?? board.parents.find(p => p.thread)?.thread?.repo
  const invalidRepo = showPlan && !repo && (selection !== undefined || entryRepo() === '')
  // Keep the currently visible question stable as same-deadline items reorder.
  useEffect(() => {
    if (!focus && decision && page === 'pending' && !draft) setFocus(decision.id)
  }, [page, focus, decision, draft])
  function top() {
    heading.current?.focus({preventScroll:true})
    window.scrollTo({top:0})
  }
  function switchPage(next: Page, id = '') {
    setFocus(id)
    setPage(next)
    setDraft(null)
    setDismissed(notice)
    setSent('')
    top()
  }
  function view(p:Parent) {
    if (busy) return
    const tab = group(p)
    setFilter(tab === 'pending' || tab === 'work' ? 'active' : tab)
    switchPage(tab === 'pending' ? 'pending' : 'threads', p.id)
  }
  function choose(repo = '', suggestion?: Suggestion) {
    if (busy) return
    setDismissed(notice)
    setDraft({repo, suggestion})
    top()
  }
  async function updateThread(op:PhoneUpdate) {
    if (busy || locked.current || !onThread || demo) return false
    locked.current = true
    setDismissed('')
    try {
      const saved = await onThread(op)
      if (saved && op.action === 'newThread') {
        setFocus('thread-' + op.key)
        setPage('threads')
        setFilter('active')
        setDraft(null)
        setSelection(parseRepo(op.repo))
      }
      if (!saved || op.action === 'newThread') top()
      return saved
    } finally { locked.current = false }
  }
  async function quick(repo:string, suggestion:Suggestion) {
    const scope = 'new:' + repo + ':' + suggestion.number
    const fields = { repo, title:suggestion.title.trim(), text:'', issue:suggestion.number }
    const key = submissionKey(scope,fields)
    if (await updateThread({action:'newThread', key, ...fields})) {
      writeDraft(scope + ':submission',null)
    }
  }
  async function submit(p:Parent, action:Action, note = '') {
    if (busy || locked.current) return false
    locked.current = true
    setDismissed('')
    try {
      const saved = await onCommand({id:p.id, revision:p.revision, action, note, key:crypto.randomUUID()})
      if (saved) {
        if (action==='resume') {
          setPage('pending')
          setFocus(p.id)
        } else if (['archive','restore','start'].includes(action)) {
          setFilter(action === 'archive' ? 'archived' : action === 'start' ? 'active' :
            p.archivedFrom === 'scheduled' ? 'scheduled' : 'settled')
        } else {
          setSent(p.id)
          setFocus('')
        }
      }
      top()
      return saved
    } finally { locked.current = false }
  }
  const home = page === 'pending'
  const headingText = page === 'plan' ? '計画' : home ? '要対応' : 'スレッド'
  return <div className="queue focus-queue">
    <header>
      <div className="wrap">
        <Brand />
        <button className="refresh" disabled={busy} aria-label="IR3 を再読み込み" onClick={() => {setDismissed('');onRefresh()}}>
          <Icon name="refresh" /><Stamp at={now} now={now} clock />
        </button>
        {live ? <button className="new-thread" disabled={busy || !!draft || invalidRepo} onClick={() => choose(
          showPlan ? repo ?? '' : current?.thread?.repo ?? selection ?? ''
        )}><Icon name="plus" />新規スレッド</button> :
          <a href="/" className="switch">実際のキューへ</a>}
      </div>
    </header>
    <main className="wrap" aria-busy={busy}>
      <h1 ref={heading} tabIndex={-1} className="sr">{headingText}</h1>
      {demo && <div className="demo"><strong>練習</strong>実際の作業には影響しません。</div>}
      {!draft && <nav aria-label="作業の切り替え">
        <button disabled={busy} aria-pressed={home} onClick={() => switchPage('pending')}>要対応 <span>{count}</span></button>
        {live && <button disabled={busy} aria-pressed={page==='plan'} onClick={() => switchPage('plan')}>計画</button>}
        <button disabled={busy} aria-pressed={page==='threads'} onClick={() => switchPage('threads')}>スレッド</button>
      </nav>}
      {error ? <div role="alert"><Icon name="alert" />{error}</div> :
        notice && dismissed !== notice && (!waiting || waiting.id !== sent) && <div role="status"><Icon name="check" />{notice}</div>}
      {draft ? <NewThread board={board} {...draft} busy={busy} onThread={updateThread} onCancel={() => {setDraft(null);top()}} />
        : <>
          {waiting && <section className="panel relay" key={waiting.id}>
            <div className="context-line"><ContextLine p={waiting} /><span>Work 未取得</span></div>
            <h2>{waiting.title}</h2>
            {waiting.id === sent && <p aria-live="polite">{notice.replace(' Work 未取得','') || '判断を保存しました。'}</p>}
            <Handoff p={waiting} busy={busy} />
            <button className="open-thread" disabled={busy} onClick={()=>view(waiting)}>このスレッドを開く</button>
          </section>}
          {page === 'threads' && focus && <button className="back-list" disabled={busy} onClick={()=>switchPage('threads')}>
            <Icon name="back" />スレッド一覧</button>}
          {focus && !current && <section className="panel">
            <p>このスレッドは更新されました。</p>
            <button className="back-list" disabled={busy} onClick={()=>switchPage('pending')}>要対応を見直す</button>
          </section>}
          {home && !focus && !current && !waiting && (live
            ? <p className="all-clear"><Icon name="check" />今、判断が必要な作業はありません。</p>
            : <EmptyState tab="pending" />)}
          {showPlan && <ProjectPlan board={board} now={now} busy={busy} onChoose={choose} onView={view}
            selection={selection} onSelect={setSelection} onQuick={quick} />}
          {page === 'threads' && !focus && <Index {...{board,now,busy,filter,setFilter,view}} />}
          {current && <TaskCard key={current.id} p={current} board={board} now={now} busy={busy}
            decisions={board.decisions.filter(d => d.id === current.id).sort((a,b) => b.revision - a.revision)}
            onThread={live ? updateThread : undefined} submit={(action,note)=>submit(current,action,note)} />}
        </>}
      <footer>日本時間　{live && <a href="?mode=demo">練習用の画面を開く</a>}</footer>
    </main>
  </div>
}
