import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Board, Parent } from './model.ts'
import type { PhoneUpdate, Suggestion, Thread } from './threadTypes.ts'
import { parseIssue, parseRepo, validThreadUrl, validUuid } from './threads.ts'
import { readDraft, useDraft, writeDraft } from './useDraft.ts'

interface EditorProps {
  busy: boolean
  onThread: (op: PhoneUpdate) => Promise<boolean>
}
interface ToolsProps extends EditorProps {
  p: Parent
  thread: Thread
  projects?: Board['projects']
  linkAllowed?: boolean
}

const dateFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short',
})
function DateLabel({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{dateFormat.format(at)}</time>
}

// Reopening a draft after a lost response must reuse the exact submission.
export function submissionKey(scope: string, fields: object) {
  const name = scope + ':submission'
  const previous = readDraft(name, '')
  const payload = JSON.stringify(fields)
  const key = previous.slice(0, 36)
  if (validUuid(key) && previous.slice(36) === payload) return key
  const next = crypto.randomUUID()
  writeDraft(name, next + payload)
  return next
}

interface NewProps extends EditorProps {
  board: Board
  repo: string
  suggestion?: Suggestion
  onCancel: () => void
}

// Extract only a hint. The same strict, literal parsers as the API decide validity.
function issueRepo(issue: string) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\//i.exec(issue.trim())
  if (!match) return ''
  try {
    const repo = parseRepo(match[1])
    parseIssue(issue, repo)
    return repo
  } catch { return '' }
}

export function threadPreview(selected: string, issue: string, title: string, text: string) {
  const inferred = issueRepo(issue)
  let repo = '', error = ''
  let number: number | null = null
  try {
    if (selected.trim()) repo = parseRepo(selected)
    else repo = inferred
    if (issue.trim()) {
      if (repo) number = parseIssue(issue, repo)
      else error = 'リポジトリを指定するか、GitHub の Issue URL を入力してください。'
    }
  } catch (err) {
    error = (err as Error).message
  }
  const firstLine = text.trim().split(/[\r\n]/, 1)[0].trimEnd()
  // Match the API's UTF-16 length limit without splitting a surrogate pair.
  const autoTitle = firstLine.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
    || (number ? 'Issue #' + number + ' の相談' : '')
  const resolved = title.trim() || autoTitle
  const valid = !!repo && !!resolved && !error && title.length <= 120 && text.length <= 2000
  return { repo, number, title: resolved, autoTitle, inferred, error, valid }
}

function newScope(repo: string, suggestion?: Suggestion) {
  return 'new:' + repo + ':' + (suggestion?.number ?? '')
}

export function hasThreadDraft(repo: string, suggestion: Suggestion) {
  const scope = newScope(repo, suggestion)
  return readDraft(scope + ':repo', repo) !== repo ||
    readDraft(scope + ':issue', '#' + suggestion.number) !== '#' + suggestion.number ||
    readDraft(scope + ':title', suggestion.title) !== suggestion.title ||
    !!(readDraft(scope + ':text', '') || readDraft(scope + ':submission', ''))
}

export function NewThread({ board, repo, suggestion, onCancel, busy, onThread }: NewProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  const request = useRef<HTMLTextAreaElement>(null)
  const repos = [...new Set([
    ...(board.projects ?? []).map(project => parseRepo(project.repo)),
    ...board.parents.filter(p => p.thread).sort((a, b) => b.updatedAt - a.updatedAt)
      .map(p => parseRepo(p.thread!.repo)),
  ])]
  const scope = newScope(repo, suggestion)
  const initialRepo = repo || (repos.length === 1 ? repos[0] : repos.length ? '' : 'manual')
  const initialIssue = suggestion ? '#' + suggestion.number : ''
  const [choice, setChoice, resetChoice] = useDraft(scope + ':repo', initialRepo)
  const [manual, setManual, resetManual] = useDraft(scope + ':manual', '')
  const [title, setTitle, resetTitle] = useDraft(scope + ':title', suggestion?.title ?? '')
  const [text, setText, resetText] = useDraft(scope + ':text', '')
  const [issue, setIssue, resetIssue] = useDraft(scope + ':issue', initialIssue)
  const [editingTitle, setEditingTitle] = useState(false)
  const [editingRepo, setEditingRepo] = useState(false)
  const replacingRepo = useRef(false)
  const entering = choice === 'manual' || (!repos.length && !choice)
  const selected = entering ? manual : choice
  const preview = threadPreview(selected, issue, title, text)
  const inferred = !selected.trim() && !!preview.inferred
  const dirty = !!(manual || text || choice !== initialRepo || issue !== initialIssue ||
    title !== (suggestion?.title ?? '') || readDraft(scope + ':submission', ''))
  const options = [...repos]
  const target = choice || preview.repo
  if (!entering && target && !options.includes(target)) options.push(target)
  useEffect(() => {
    const focus = suggestion || !preview.repo ? heading : request
    focus.current?.focus({ preventScroll: true })
  }, [])

  function clear() {
    resetChoice()
    resetManual()
    resetTitle()
    resetText()
    resetIssue()
    writeDraft(scope + ':submission', null)
  }

  function changeRepo(next: string) {
    // A bare number has no identity outside the previously chosen repository.
    if (selected.trim() && !preview.inferred && issue.trim()) {
      setIssue('')
      if (suggestion && title === suggestion.title) setTitle('')
    }
    setChoice(next)
    resetManual()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !preview.valid) return
    const fields = { repo: preview.repo, title: preview.title, text: text.trim(), issue: preview.number }
    if (await onThread({ action: 'newThread', ...fields, key: submissionKey(scope, fields) })) clear()
  }

  return <section className="panel compose">
    <div className="compose-heading">
      <h2 tabIndex={-1} ref={heading}>新規スレッド</h2>
      <button type="button" disabled={busy} onClick={onCancel}>閉じる</button>
    </div>
    <form className="thread-form" autoComplete="off" onSubmit={submit} data-draft={dirty}
      onChangeCapture={() => {
        // Keep the original destination if the available repos change on refresh.
        if (readDraft(scope + ':repo', '-') === '-') writeDraft(scope + ':repo', choice)
      }}>
      {options.length > 0 && <label>リポジトリ
        <select required disabled={busy} value={entering ? 'manual' : target}
          onChange={e => changeRepo(e.currentTarget.value)}>
          <option value="" disabled>選択または Issue URL を入力</option>
          {options.map(name => <option key={name} value={name}>{name}</option>)}
          <option value="manual">ほかのリポジトリを入力</option>
        </select>
      </label>}
      {entering && <label>{repos.length ? '所有者 / リポジトリ名' : 'リポジトリ'}
        <input required={!inferred} disabled={busy} placeholder={inferred ? preview.repo : 'owner/name または GitHub URL'}
          value={manual} autoCapitalize="none" spellCheck={false}
          onFocus={() => { setEditingRepo(true); replacingRepo.current = !!manual.trim() }}
          onBlur={() => setEditingRepo(false)} onChange={e => {
            const value = e.currentTarget.value
            if (!issue.trim() && issueRepo(value)) {
              setIssue(value)
              setManual('')
            } else {
              if (replacingRepo.current && !preview.inferred && issue.trim()) setIssue('')
              setManual(value)
            }
          }} />
      </label>}
      <label>依頼内容 <small>{text.length} / 2000</small>
        <textarea rows={3} ref={request} disabled={busy} maxLength={2000} value={text}
          placeholder="何をしたいですか？" onChange={e => setText(e.currentTarget.value)} />
      </label>
      <label>タイトル <small>{title.trim() ? title.length + ' / 120' : preview.autoTitle ? '自動・編集可' : '空欄なら依頼の1行目を使用'}</small>
        <input disabled={busy} maxLength={120} value={editingTitle ? title : title.trim() || preview.autoTitle}
          onFocus={e => { if (!title.trim()) e.currentTarget.select() }}
          placeholder="タイトルだけでも作成できます" onBlur={() => setEditingTitle(false)}
          onChange={e => { setEditingTitle(true); setTitle(e.currentTarget.value) }} />
      </label>
      {title.length > 120 && <p role="alert">タイトルを120文字以内に短くしてください。</p>}
      <label>GitHub Issue <small>任意</small>
        <input disabled={busy} placeholder="Issue URL または #番号" value={issue}
          autoCapitalize="none" spellCheck={false} onChange={e => {
            setIssue(e.currentTarget.value)
            if (suggestion && title === suggestion.title) setTitle('')
          }} />
      </label>
      {preview.error && !editingRepo && <div className="field-error" aria-live="polite">
        {preview.error}
        {preview.inferred && <button type="button" disabled={busy}
          onClick={() => changeRepo(preview.inferred)}>{preview.inferred} に変更</button>}
      </div>}
      {preview.number && <p className="link-notice" aria-live="polite">
        <strong>{preview.repo}#{preview.number}</strong> を関連付けます。保存後は変更できません。
        {(!suggestion || preview.repo !== repo || preview.number !== suggestion.number) && 'Issue の状態は未確認です。'}
      </p>}
      <div className="compose-actions">
        <p>IR3 に保存します。Work や Codex は自動で開始しません。</p>
        <div className="buttons"><button className="primary" disabled={busy || !preview.valid}>相談を作る</button></div>
      </div>
      {dirty && <div className="draft-actions">
        <small>閉じてもこのタブに下書きが残ります。</small>
        <button type="button" disabled={busy} onClick={() => { clear(); onCancel() }}>下書きを破棄</button>
      </div>}
    </form>
  </section>
}

const states = { open: 'Open', closed: 'Closed', unknown: '未確認', unavailable: '取得不可' }

export function ThreadMeta({ thread, stopped, title }: { thread: Thread, stopped: boolean, title: string }) {
  const { ticket } = thread
  const repo = parseRepo(thread.repo)
  return <div className="thread-meta">
    {!ticket ? <span>{repo}</span> : <>
      <a href={'https://github.com/' + repo + '/issues/' + ticket.number} target="_blank" rel="noopener noreferrer">
        {repo}#{ticket.number}
      </a>
      <span className={'tag ' + (ticket.state === 'open' ? 'passed' : 'waiting')}>{states[ticket.state]}</span>
      {ticket.title && ticket.title !== title && <p>{ticket.title}</p>}
      <small className="issue-dates">
        <span>{ticket.checkedAt === null ? 'Work 未同期' : <>Work 同期時点　<DateLabel at={ticket.checkedAt} /></>}</span>
        {ticket.updatedAt !== null && <span>GitHub 更新　<DateLabel at={ticket.updatedAt} /></span>}
      </small>
      {stopped && <p className="ticket-paused">
        判断や着手の再開には、Work で Issue の Open 状態を同期してください。IR3 は自動で完了しません。
      </p>}
    </>}
    {thread.handedAt !== undefined && <small>Work 反映　<DateLabel at={thread.handedAt} /></small>}
  </div>
}

function Notes({ p, thread, onThread, busy }: ToolsProps) {
  const scope = 'note:' + p.id
  const [text, setText, clear] = useDraft(scope + ':text', '')

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !text.trim() || text.length > 2000) return
    const fields = { id: p.id, revision: p.revision, text: text.trim() }
    if (await onThread({ action: 'addNote', ...fields, key: submissionKey(scope, fields) })) {
      clear()
      writeDraft(scope + ':submission', null)
    }
  }

  return <details>
    <summary>相談メモ<span className="detail-status">{text ? '下書きあり' : thread.notes.length + '件'}</span></summary>
    <form className="thread-form" data-draft={!!text} onSubmit={submit}>
      <label>メモを追加 <small>{text.length} / 2000</small>
        <textarea disabled={busy} required maxLength={2000} rows={2} value={text}
          placeholder="追加したい情報や決めたこと" onChange={e => setText(e.currentTarget.value)} />
      </label>
      <div className="compose-actions">
        <p>IR3 に保存します。GitHub への投稿や作業の開始はありません。</p>
        <div className="buttons"><button disabled={busy || !text.trim() || text.length > 2000}>メモを保存</button></div>
      </div>
    </form>
    {thread.notes.length > 0 && <ol className="history">
      {thread.notes.slice().reverse().map(note => <li key={note.key}>
        <DateLabel at={note.at} /><p>{note.text}</p>
      </li>)}
    </ol>}
  </details>
}

function IssueLink({ p, thread, onThread, busy }: ToolsProps) {
  const repo = parseRepo(thread.repo)
  const scope = 'issue:' + p.id
  const [issue, setIssue, clearIssue] = useDraft(scope + ':link', '')
  const [title, setTitle, clearTitle] = useDraft(scope + ':title', p.title)
  const [body, setBody, clearBody] = useDraft(scope + ':body', '')
  const dirty = title !== p.title || !!body
  let number: number | null = null
  let error = ''
  try {
    if (issue.trim()) number = parseIssue(issue, repo)
  } catch (err) { error = (err as Error).message }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !number) return
    if (await onThread({ action: 'linkIssue', id: p.id, revision: p.revision, issue: number })) {
      clearIssue()
      clearTitle()
      clearBody()
    }
  }

  function review() {
    const url = new URL('https://github.com/' + repo + '/issues/new')
    url.searchParams.set('title', title.trim())
    url.searchParams.set('body', body)
    window.open(url.href, '_blank', 'noopener,noreferrer')
  }

  return <details>
    <summary>GitHub Issue を関連付ける{(issue || dirty) && <span className="detail-status">下書きあり</span>}</summary>
    <form className="thread-form" data-draft={!!issue} onSubmit={submit}>
      <label>{repo} の Issue
        <input disabled={busy} required value={issue} placeholder="Issue URL または #番号"
          autoCapitalize="none" spellCheck={false} onChange={e => setIssue(e.currentTarget.value)} />
      </label>
      {error && <p className="field-error" aria-live="polite">{error}</p>}
      <p>{number && <strong>{repo}#{number}　</strong>}関連付けは一度だけです。Work が Open を確認するまで判断と着手は停止します。</p>
      <div className="buttons"><button disabled={busy || !number}>Issue を関連付ける</button></div>
    </form>
    <details>
      <summary>新しい Issue を作る{dirty && <span className="detail-status">下書きあり</span>}</summary>
      <div className="thread-form" data-draft={dirty}>
        <label>Issue タイトル
          <input disabled={busy} value={title} onChange={e => setTitle(e.currentTarget.value)} />
        </label>
        <label>Issue 本文 <small>任意</small>
          <textarea disabled={busy} rows={3} value={body} onChange={e => setBody(e.currentTarget.value)} />
        </label>
        <p>タイトルと本文は URL で GitHub に送られ、履歴にも残ります。機密情報を含めず、公開範囲を確認してください。</p>
        <div className="buttons">
          <button type="button" disabled={busy || !title.trim()} onClick={review}>GitHub の作成画面を開く</button>
        </div>
        <p>GitHub で投稿後、発行された Issue URL を上の欄に貼り付けてください。</p>
        {dirty && <div className="draft-actions">
          <button type="button" disabled={busy} onClick={() => { clearTitle(); clearBody() }}>Issue の下書きを破棄</button>
        </div>}
      </div>
    </details>
  </details>
}

function WorkLink({ p, busy, onThread }: ToolsProps) {
  const [url, setUrl, clear] = useDraft('chat:' + p.id, '')
  const valid = validThreadUrl(url.trim())

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !valid) return
    if (await onThread({ action: 'bindThread', id: p.id, revision: p.revision, url: url.trim() })) clear()
  }

  return <details>
    <summary>Work の会話を登録{url && <span className="detail-status">下書きあり</span>}</summary>
    <form className="thread-form" data-draft={!!url} onSubmit={submit}>
      <label>会話の URL <small>登録は一度だけです</small>
        <input required type="url" value={url} disabled={busy} placeholder="https://chatgpt.com/c/…"
          autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={e => setUrl(e.currentTarget.value)} />
      </label>
      {url.trim() && !valid && <p className="field-error" aria-live="polite">https://chatgpt.com/c/ で始まる会話 URL を確認してください。</p>}
      <div className="buttons"><button disabled={busy || !valid}>会話を登録</button></div>
    </form>
  </details>
}

// datetime-local has no time zone. The editor always uses Japan time.
function jstInput(at: number | null) {
  if (at === null) return ''
  const date = new Date(at + 9 * 3600000)
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 16) : ''
}

function ScheduleEditor({ p, thread, projects, busy, onThread }: ToolsProps) {
  const scope = 'schedule:' + p.id + ':' + p.dueAt + ':' + p.forecastAt
  const [due, setDue, clearDue] = useDraft(scope + ':due', jstInput(p.dueAt))
  const [forecast, setForecast, clearForecast] = useDraft(scope + ':forecast', jstInput(p.forecastAt))
  const dueChanged = due !== jstInput(p.dueAt)
  const forecastChanged = forecast !== jstInput(p.forecastAt)
  const changed = dueChanged || forecastChanged
  const project = projects?.find(q => parseRepo(q.repo) === parseRepo(thread.repo))
  const goal = project?.goals?.find(g => g.steps.some(s => s.number === thread.ticket?.number))
  const step = goal?.steps.find(s => s.number === thread.ticket?.number)
  const fallback = step?.dueAt ?? goal?.dueAt ?? null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!changed || busy) return
    const parse = (value: string) => value ? Date.parse(value + '+09:00') : null
    if (await onThread({
      action: 'schedule', id: p.id, revision: p.revision,
      dueAt: dueChanged ? parse(due) : p.dueAt,
      forecastAt: forecastChanged ? parse(forecast) : p.forecastAt,
    })) {
      clearDue()
      clearForecast()
    }
  }

  return <details>
    <summary>期限・完了見込みを編集{changed && <span className="detail-status">下書きあり</span>}</summary>
    <form className="thread-form" data-draft={changed} onSubmit={submit}>
      <p>日本時間で指定してください。空欄にすると上書きを解除します。</p>
      <label>期限 {fallback !== null && <small>計画　<DateLabel at={fallback} /></small>}
        <input type="datetime-local" min="1970-01-01T09:00" max="9999-12-31T23:59"
          value={due} disabled={busy} onChange={e => setDue(e.currentTarget.value)} />
      </label>
      <label>完了見込み {step?.forecastAt != null && <small>計画　<DateLabel at={step.forecastAt} /></small>}
        <input type="datetime-local" min="1970-01-01T09:00" max="9999-12-31T23:59"
          value={forecast} disabled={busy} onChange={e => setForecast(e.currentTarget.value)} />
      </label>
      <div className="buttons">
        {changed && <button type="button" disabled={busy} onClick={() => { clearDue(); clearForecast() }}>変更を戻す</button>}
        <button disabled={!changed || busy}>日程を保存</button>
      </div>
    </form>
  </details>
}

export function ThreadTools(props: ToolsProps) {
  return <div className="thread-tools">
    <Notes {...props} />
    {(props.p.stage === 'work' || props.p.stage === 'scheduled') &&
      <ScheduleEditor key={JSON.stringify([props.p.dueAt, props.p.forecastAt])} {...props} />}
    {props.thread.codexId ? <details>
      <summary>ローカル Codex<span className="detail-status">連携済み</span></summary>
      <p>親 ID　{props.p.id}</p>
      <p>Codex ID　{props.thread.codexId}</p>
    </details> : !props.p.threadUrl && <WorkLink {...props} />}
    {props.linkAllowed && <IssueLink {...props} />}
  </div>
}
