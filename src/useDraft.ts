import { useReducer } from 'react'

// Drafts belong to this tab only. Never send draft contents during a refresh.
const fallback = new Map<string, string>()
export function draftKey(key: string) {
  const mode = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mode') === 'demo'
  return 'ir3:draft:v1:' + (mode ? 'demo:' : 'live:') + key
}

export function readDraft(key: string, initial: string): string {
  const name = draftKey(key)
  if (fallback.has(name)) return fallback.get(name)!
  try { return window.sessionStorage.getItem(name) ?? initial } catch { return initial }
}

export function writeDraft(key: string, value: string | null) {
  const name = draftKey(key)
  if (value === null) fallback.delete(name)
  else fallback.set(name, value)
  try {
    if (value === null) window.sessionStorage.removeItem(name)
    else window.sessionStorage.setItem(name, value)
  } catch { /* Keep in-memory drafts when the browser blocks storage. */ }
}

export function useDraft(key: string, initial: string): [string, (next: string) => void, () => void] {
  const [, rerender] = useReducer(n => n + 1, 0)
  const change = (value: string | null) => {
    writeDraft(key, value)
    rerender()
  }
  return [readDraft(key, initial), change, () => change(null)]
}
