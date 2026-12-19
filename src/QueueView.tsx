import { useRef, useState } from 'react'
import type { Action, Board, Command, Decision, Parent, Quality } from './model.ts'
import { pendingParents, risk } from './queue.ts'
import type { PhoneUpdate, Suggestion } from './threadTypes.ts'
import { canLinkIssue, paused, pendingRequest } from './threads.ts'
import { NewThread, ThreadMeta, ThreadTools } from './ThreadView.tsx'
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
    <details open={p.request?.kind === 'criteria'}>
      <summary><Icon name="checklist" />受入条件 {p.criteria.length}件
        <span className="detail-status">{p.reviewed ? '承認済み' : '未承認'}</span><Icon name="chevron" />
      </summary>
      <ol className="criteria">{p.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
    </details>
    <details open={p.request?.kind === 'acceptance' && p.children.length <= 1}>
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
      <span className="detail-status">{waiting ? <span className="tag waiting">保存済み・親未取得 {waiting}件</span> : '保存済み'}</span>
      <Icon name="chevron" />
    </summary>
    <ol className="history">{decisions.map(d => <li key={d.key}>
      <div><strong>{actions[d.action]}</strong><Stamp at={d.at} now={now} /></div>
      {d.prompt && <p className="history-prompt"><strong>元の質問</strong>{d.prompt}</p>}
      {d.note && <p>{d.note}</p>}
      {needsReceipt(d) && <small>{d.receivedAt === null
        ? '保存済み・親未取得'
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
  otherCount: number
  decisions: Decision[]
  submit: (action: Action, note?: string) => void
  onThread?: QueueProps['onThread']
}

function Controls({ p, now, busy, submit }: Pick<CardProps, 'p' | 'now' | 'busy' | 'submit'>) {
  const [answer, setAnswer] = useState('')
  const [reason, setReason] = useState('')
  const [returning, setReturning] = useState(false)

  if (p.heldAt !== null) return <div className="buttons">
    <button className="primary" disabled={busy} onClick={() => submit('resume')}><Icon name="undo" />保留を解除して要対応に戻す</button>
  </div>
  if (p.stage === 'archived') return <div className="buttons">
    <button disabled={busy} onClick={() => submit('restore')}><Icon name="undo" />{p.archivedFrom === 'scheduled' ? '予定' : '完了'}に戻す</button>
  </div>
  if (p.stage === 'scheduled' || p.stage === 'settled') {
    const canStart = p.reviewed && (p.startAt === null || p.startAt <= now)
    return <div className="buttons">
      <button disabled={busy} onClick={() => submit('archive')}><Icon name="archive" />アーカイブ</button>
      {p.stage === 'scheduled' && <button className="primary" disabled={busy || !canStart} onClick={() => submit('start')}>
        <Icon name="play" />着手する
      </button>}
    </div>
  }

  if (!p.request) return null
  const question = p.request.kind === 'question'
  const primary = question ? '回答を保存' : p.request.kind === 'criteria' ? '条件を承認' : '受け入れて完了'
  const text = returning ? reason : answer
  const required = returning || question
  return <div className="decision">
    {required && <label>
      <span><strong>{returning ? '差し戻し理由' : '回答'}</strong>必須<small>{text.length} / 1000</small></span>
      <textarea key={returning ? 'reason' : 'answer'} autoFocus={returning} required maxLength={1000} rows={2}
        placeholder={returning ? '修正してほしい点を入力' : '親スレッドへの回答を入力'}
        value={text} disabled={busy} onChange={e => (returning ? setReason : setAnswer)(e.currentTarget.value)} />
    </label>}
    {returning ? <div className="buttons">
      <button disabled={busy} onClick={() => setReturning(false)}>キャンセル</button>
      <button className="primary return" disabled={busy || !reason.trim()} onClick={() => submit('return', reason.trim())}>差し戻しを確定</button>
    </div> : <div className="buttons">
      <button disabled={busy} onClick={() => submit('hold')}><Icon name="pause" />保留</button>
      <button disabled={busy} onClick={() => setReturning(true)}><Icon name="back" />差し戻し</button>
      <button className="primary" disabled={busy || (question && !answer.trim())}
        onClick={() => submit(question ? 'answer' : 'accept', question ? answer.trim() : '')}>
        <Icon name="check" />{primary}
      </button>
    </div>}
  </div>
}

function TaskCard(props: CardProps) {
  const { p, now, otherCount, decisions, onThread } = props
  const request = p.request
  const planning = p.thread && p.stage === 'work' && !p.criteria.length
  const stopped = paused(p) && (p.stage === 'work' || p.stage === 'scheduled')
  const label = p.heldAt !== null ? '保留中' : stopped ? '判断・着手を停止中'
    : planning ? '相談中・未着手' : request ? kinds[request.kind]
    : p.stage === 'work' ? '進行中' : p.stage === 'archived' ? 'アーカイブ' : tabs[p.stage]
  return <article className="panel task">
    <div className="task-kind">
      <span><Icon name={p.heldAt !== null ? 'pause' : request ? 'bubble' : p.stage === 'settled' ? 'check' : 'clock'} />{label}</span>
      {pendingRequest(p) && <small className="tag waiting">Work 未処理</small>}
      {otherCount > 0 && <small>ほか {otherCount} 件</small>}
      {p.heldAt !== null && <small><Stamp at={p.heldAt} now={now} /> から保留</small>}
    </div>
    <h2>{p.title}</h2>
    {p.thread && <ThreadMeta thread={p.thread} stopped={stopped} title={p.title} />}
    {p.summary && <p className="summary">{p.summary}</p>}
    {request && <div className="question">
      <strong>{request.question}</strong>
      {request.instructions && <p>{request.instructions}</p>}
      {request.url && <a href={request.url} target="_blank" rel="noopener noreferrer">関連資料を開く<Icon name="external" /></a>}
    </div>}
    {planning && p.dueAt === null && p.forecastAt === null
      ? <p className="planning-step">次の相談　{p.next}</p>
      : <Schedule p={p} now={now} />}
    {!planning && <Evidence p={p} />}
    {p.thread && onThread && <ThreadTools p={p} thread={p.thread} projects={props.board.projects} linkAllowed={canLinkIssue(p, props.board)} busy={props.busy} onThread={onThread} />}
    <History decisions={decisions} now={now} />
    {p.threadUrl && <a className="thread" href={p.threadUrl} target="_blank" rel="noopener noreferrer">
      {p.thread ? 'Work チャットを開く' : '親スレッドを開く'}<Icon name="external" />
    </a>}
    {!stopped && <Controls key={p.revision} {...props} />}
  </article>
}

export function QueueView({ board, now, busy, error, notice, onCommand, onThread, onRefresh, mode }: QueueProps) {
  const [tab, setTab] = useState<Tab | 'plan'>(() =>
    mode === 'live' && onThread && typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('repo')
      ? 'plan' : 'pending')
  const [draft, setDraft] = useState<{ repo: string, suggestion?: Suggestion } | null>(null)
  const [handoff, setHandoff] = useState<Parent | null>(null)
  const [createdKey, setCreatedKey] = useState('')
  const locked = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const groups: Record<Tab, Parent[]> = {
    pending: pendingParents(board), work: [], held: [], scheduled: [], settled: [], archived: [],
  }
  for (const p of board.parents) {
    if (p.heldAt !== null) {
      if (p.thread?.key === createdKey) groups.held.unshift(p)
      else groups.held.push(p)
    }
    else if (p.actor !== 'human' || paused(p)) {
      if (p.thread?.key === createdKey) groups[p.stage].unshift(p)
      else groups[p.stage].push(p)
    }
  }
  const current = tab === 'plan' ? [] : groups[tab]
  const visible = tab === 'pending' ? current.slice(0, 1) : current
  const demo = mode === 'demo'
  const live = !demo && !!onThread
  const showPlan = live && (tab === 'plan' || (tab === 'pending' && !current.length))

  function view(p: Parent) {
    if (busy) return
    setCreatedKey(p.thread?.key || '')
    setTab(p.heldAt !== null ? 'held' : p.actor === 'human' && !paused(p) ? 'pending' : p.stage)
    window.scrollTo({ top: 0 })
  }

  function choose(repo = '', suggestion?: Suggestion) {
    if (busy) return
    setDraft({ repo, suggestion })
    window.scrollTo({ top: 0 })
  }

  async function updateThread(op: PhoneUpdate) {
    if (busy || locked.current || !onThread || demo) return false
    locked.current = true
    try {
      const saved = await onThread(op)
      if (saved && op.action === 'newThread') {
        setCreatedKey(op.key)
        setTab('work')
        setDraft(null)
        heading.current?.focus({ preventScroll: true })
      }
      if (!saved || op.action === 'newThread') window.scrollTo({ top: 0 })
      return saved
    } finally {
      locked.current = false
    }
  }

  async function submit(p: Parent, action: Action, note = '') {
    if (busy || locked.current) return
    locked.current = true
    try {
      const saved = await onCommand({ id: p.id, revision: p.revision, action, note, key: crypto.randomUUID() })
      if (saved) {
        setHandoff(p.thread && ['answer','return','accept','start'].includes(action) &&
          !(action === 'accept' && p.request?.kind === 'acceptance') && !p.thread.codexId ? p : null)
        if (action === 'resume') setTab('pending')
        heading.current?.focus({ preventScroll: true })
      }
      window.scrollTo({ top: 0 })
    } finally {
      locked.current = false
    }
  }

  const tabButton = (key: Tab) => <button key={key} type="button" aria-pressed={tab === key}
    aria-label={live && key === 'archived' ? 'アーカイブ ' + groups[key].length + '件' : undefined}
    disabled={busy || !!draft} onClick={() => setTab(key)}>
    {key === 'archived' && <Icon name="archive" />}
    {live && key === 'archived' ? <b>{tabs[key]}</b> : tabs[key]}<span>{groups[key].length}</span>
  </button>

  return <div className={live ? 'queue with-threads' : 'queue'}>
    <header>
      <div className="wrap">
        <Brand />
        <button className="refresh" disabled={busy} onClick={onRefresh} aria-label="キューを更新">
          <Icon name="refresh" /><span><Stamp at={now} now={now} clock /> 更新</span>
        </button>
        <a className="switch" href={demo ? '/' : '?mode=demo'}>{demo ? '実際のキューへ' : '操作を試す'}<Icon name="arrow" /></a>
      </div>
    </header>
    <main className={draft ? 'wrap editing-thread' : 'wrap'} aria-busy={busy}>
      {demo && <div className="demo"><strong>デモ</strong>ここでの操作は実際のキューに影響しません。</div>}
      <div className="title">
        <h1 ref={heading} tabIndex={-1}>確認キュー</h1>
        {live ? <>
          <button type="button" aria-pressed={tab === 'plan'} disabled={busy || !!draft}
            onClick={() => setTab('plan')}>計画</button>
          <button type="button" className="new-thread" disabled={busy || !!draft} onClick={() => choose()}>
            <Icon name="plus" />新規スレッド
          </button>
        </> : tabButton('archived')}
      </div>
      <nav aria-label="状態で絞り込み">
        {tabButton('pending')}{tabButton('work')}{tabButton('scheduled')}{tabButton('held')}{tabButton('settled')}
        {live && tabButton('archived')}
      </nav>
      {error ? <div role="alert"><Icon name="alert" />{error}</div>
        : notice && <div role="status"><Icon name="check" />{notice}</div>}
      {live && !draft && notice.includes('親未取得') && handoff && <div className="planning-step">
        <b>{handoff.title}</b> の判断を保存しました。停止中の Work を再開するには
        {handoff.threadUrl ? <a className="thread" href={handoff.threadUrl} target="_blank" rel="noopener noreferrer">連携先の Work</a> : '「進行中」の親にある「Work への引き継ぎ」'}
        から「IR3 の判断を取得して続けて」と送ってください。
      </div>}
      {live && draft && <NewThread board={board} {...draft} busy={busy} onThread={updateThread}
        onCancel={() => setDraft(null)} />}
      <div hidden={!!draft}>
        {showPlan && tab === 'pending' && <p className="all-clear"><Icon name="check" />{emptyLabels.pending}</p>}
        {showPlan && <ProjectPlan board={board} now={now} onChoose={choose} onView={view} />}
        {!showPlan && !visible.length && tab !== 'plan' && <EmptyState tab={tab} />}
        {visible.map(p => <TaskCard key={JSON.stringify([mode, p.id, p.thread ? null : p.revision])}
          p={p} board={board} now={now} busy={busy} otherCount={tab === 'pending' ? current.length - 1 : 0}
          decisions={board.decisions.filter(d => d.id === p.id).sort((a, b) => b.revision - a.revision)}
          onThread={live ? updateThread : undefined} submit={(action, note) => void submit(p, action, note)} />)}
      </div>
      <footer><span>最終更新 <Stamp at={now} now={now} /> ・ </span>時刻は日本時間で表示</footer>
    </main>
  </div>
}
