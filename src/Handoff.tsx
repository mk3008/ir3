import { useState } from 'react'
import type { Parent } from './model.ts'
import { copyAndOpen, workPrompt } from './handoff.ts'
import { paused, validThreadUrl } from './threads.ts'

export function Handoff({ p, busy }: { p: Parent, busy: boolean }) {
  const [manual, setManual] = useState(false)
  const [copying, setCopying] = useState(false)
  const existing = !!p.threadUrl && validThreadUrl(p.threadUrl)
  const destination = existing ? p.threadUrl! : 'https://chatgpt.com/'
  const target = existing ? 'Work' : 'ChatGPT'
  const prompt = workPrompt(p, typeof window === 'undefined' ? '' : window.location.origin)
  async function open() {
    if (busy || copying) return
    setCopying(true)
    try {
      // The clipboard must succeed first. Do not include any prompt in the URL.
      await copyAndOpen(prompt, destination, text => navigator.clipboard.writeText(text),
        url => window.location.assign(url))
    } catch {
      setManual(true)
    } finally {
      setCopying(false)
    }
  }
  return <div className="handoff">
    <button className="handoff-action" disabled={busy || copying} onClick={open}>
      <svg aria-hidden="true" className="icon" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" fill="none">
        <rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>
      </svg>
      {copying ? 'コピー中…' : '依頼文をコピーして' + target + 'を開く'}
    </button>
    <p>{existing ? '開いた会話' : 'Work のチャット'}に貼り付けて送信してください。{paused(p) && '今回は状態の確認だけです。'}</p>
    {manual && <p role="alert">コピーできませんでした。下の文を選択してコピーしてください。</p>}
    <details open={manual}>
      <summary>コピーする文を見る</summary>
      <textarea readOnly aria-label="Workへの依頼文" value={prompt} rows={5} onFocus={e => e.currentTarget.select()} />
      <a href={destination} rel="noreferrer">{target}を開く</a>
    </details>
  </div>
}
