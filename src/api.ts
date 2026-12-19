import { examples } from './examples.ts'
import { access, Conflict, Invalid, unread } from './store.ts'
import type { Database, Update } from './store.ts'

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

type Operation = Update | { action: 'inbox' }

// The store validates the fields of each update against the current board.
function operation(input: unknown): Operation | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const fields = Object.keys(input)
  const exact = (...names: string[]) => fields.length === names.length && names.every(name => fields.includes(name))
  switch ((input as { action?: unknown }).action) {
    case 'decide': return exact('action', 'command') ? input as Operation : null
    case 'publish': return exact('action', 'parent', 'expected') ? input as Operation : null
    case 'ack': return exact('action', 'id', 'key', 'revision') ? input as Operation : null
    case 'inbox': return exact('action') ? { action: 'inbox' } : null
    default: return null
  }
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
    const expectedClient = op.action === 'decide' ? 'queue-v1' : 'work-v1'
    if (client !== expectedClient) return forbidden()
  }

  if (!db) return unavailable()
  const now = Date.now()
  try {
    const seed = scope === 'demo' ? examples(now) : { parents: [], decisions: [] }
    const board = await access(db, scope, seed, op?.action === 'inbox' ? null : op, now)
    return op?.action === 'inbox' ? json({ unread: unread(board), now }) : json({ board, now })
  } catch (error) {
    if (error instanceof Conflict) return json({ error: 'キューを再読み込みして状態を確認してください。' }, 409)
    if (error instanceof Invalid) return invalid()
    return unavailable()
  }
}
