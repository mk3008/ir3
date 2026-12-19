import { examples } from './examples.ts'
import { access, Conflict, Invalid, requests, unread } from './store.ts'
import type { Database, Update } from './store.ts'
import { threadPayloads } from './threads.ts'
import type { PhoneUpdate } from './threadTypes.ts'

const maxBytes = 128 * 1024
const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
}

function json(data: object, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers })
}

const invalid = () => json({ error: 'リクエストの内容を確認してください。' }, 400)
const forbidden = () => json({ error: 'この操作は許可されていません。' }, 403)
const unavailable = () => json({ error: 'キューを利用できません。時間をおいて再試行してください。' }, 503)

// Enforce the limit on the bytes read even when Content-Length is absent.
async function readJson(req: Request): Promise<unknown> {
  const mime = req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (mime !== 'application/json' || !req.body || Number(req.headers.get('Content-Length')) > maxBytes) {
    return null
  }
  const reader = req.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let body = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(body + decoder.decode())
      size += value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => {})
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

type Operation = Update | { action: 'inbox' } | { action: 'requests' }

const payloads = {
  ...threadPayloads,
  decide: ['command'],
  publish: ['parent', 'expected'],
  ack: ['id', 'key', 'revision'],
  inbox: [],
  requests: [],
} satisfies Record<Operation['action'], string[]>

const phoneActions = {
  decide: true, newThread: true, linkIssue: true, addNote: true, bindThread: true, schedule: true,
} satisfies Record<'decide' | PhoneUpdate['action'], true>

// The store validates the fields of each update against the current board.
function operation(input: unknown): Operation | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const action = (input as { action?: unknown }).action
  if (typeof action !== 'string' || !Object.hasOwn(payloads, action)) return null
  const fields = payloads[action as Operation['action']]
  if (Object.keys(input).length !== fields.length + 1 || !fields.every(name => Object.hasOwn(input, name))) return null
  return input as Operation
}

// The host must authenticate the site owner before forwarding any request.
export async function queueApi(req: Request, db: Database | undefined, workKey: string | undefined): Promise<Response> {
  const url = new URL(req.url)
  const origin = req.headers.get('Origin')
  const site = req.headers.get('Sec-Fetch-Site')
  if (origin !== null && origin !== url.origin) return forbidden()
  if (site !== null && site !== 'same-origin' && site !== 'none') return forbidden()
  if (url.pathname !== '/api/queue' || (req.method !== 'GET' && req.method !== 'POST')) return invalid()

  const modes = url.searchParams.getAll('mode')
  const scope = modes[0] ?? 'live'
  if (modes.length > 1 || (scope !== 'live' && scope !== 'demo')) return invalid()
  const client = req.headers.get('X-IR3-Client')
  const work = client === 'work-v1'
  if (work) {
    if (req.method !== 'POST' || scope !== 'live' || typeof workKey !== 'string' || !workKey.trim() ||
        req.headers.get('Authorization') !== 'Bearer ' + workKey) return forbidden()
  }

  let op: Operation | null = null
  if (req.method === 'POST') {
    if (!work && client !== 'queue-v1') return forbidden()
    try {
      op = operation(await readJson(req))
    } catch {
      return invalid()
    }
    if (!op) return invalid()
    const expectedClient = Object.hasOwn(phoneActions, op.action) ? 'queue-v1' : 'work-v1'
    if (client !== expectedClient || (scope === 'demo' && op.action !== 'decide')) return forbidden()
  }

  if (!db) return unavailable()
  const now = Date.now()
  try {
    const seed = scope === 'demo' ? examples(now) : { parents: [], decisions: [] }
    const update = op?.action === 'inbox' || op?.action === 'requests' ? null : op
    const board = await access(db, scope, seed, update, now)
    if (op?.action === 'inbox') return json({ unread: unread(board), now })
    if (op?.action === 'requests') return json({ requests: requests(board), now })
    return json({ board, now })
  } catch (error) {
    if (error instanceof Conflict) return json({ error: 'キューを再読み込みして状態を確認してください。' }, 409)
    if (error instanceof Invalid) return invalid()
    return unavailable()
  }
}
