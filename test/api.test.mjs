import assert from 'node:assert/strict'
import test from 'node:test'
import { queueApi } from '../src/api.ts'
import { memoryDatabase } from './db.mjs'

const origin = 'https://queue.example'
const endpoint = origin + '/api/queue'
const token = 'test-key-for-memory-only'
const ui = { 'X-IR3-Client': 'queue-v1' }
const work = { 'X-IR3-Client': 'work-v1', Authorization: 'Bearer ' + token }
const inbox = { action: 'inbox' }
const create = { action: 'newThread', repo: 'org/repo', title: '表示順の変更', text: '初期表示の順序を確認', issue: null, key: 'p' }
const parent = {
  id: 'thread-p', title: create.title, summary: create.text, next: '並び順を決める',
  stage: 'work', actor: 'human', reviewed: false, criteria: ['並び順を記憶する'],
  request: { kind: 'question', question: '並び順は？', instructions: '昇順または降順' },
  quality: 'pending', evidence: '', children: [], dueAt: null, forecastAt: null,
  heldAt: null, startAt: null, revision: 0, updatedAt: 0,
}
const publish = { action: 'publish', parent, expected: 1 }
const target = { id: parent.id, revision: 2, key: 'decision-one' }
const command = { ...target, action: 'answer', note: '降順' }
const decide = { action: 'decide', command }
const ack = { action: 'ack', ...target }

function post(data, headers = ui, query = '') {
  return new Request(endpoint + query, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data),
  })
}

async function check(response, status = 200) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.match(response.headers.get('content-type'), /^application\/json/)
  assert.equal(response.headers.has('access-control-allow-origin'), false)
  const text = await response.text()
  assert.ok(!text.includes(token))
  const payload = JSON.parse(text)
  if (status !== 200) {
    assert.deepEqual(Object.keys(payload), ['error'])
    assert.equal(typeof payload.error, 'string')
    assert.ok(!text.includes('internal-detail'))
    assert.ok(!text.includes(command.note))
  } else {
    assert.ok(Number.isSafeInteger(payload.now))
  }
  return payload
}

function setup(t) {
  const db = memoryDatabase()
  t.after(() => db.close())
  return async (req, status) => check(await queueApi(req, db, token), status)
}

test('live starts empty, demo decisions persist only in demo and never reach Work', async t => {
  const call = setup(t)
  const empty = { parents: [], decisions: [] }
  assert.deepEqual((await call(new Request(endpoint))).board, empty)
  const demo = '?mode=demo'
  const { board } = await call(new Request(endpoint + demo))
  assert.ok(board.parents.length > 0 && board.parents.every(p => p.demo))
  const { id, revision } = board.parents.find(p => p.request?.kind === 'question')
  const answer = { action: 'decide', command: { ...command, id, revision } }
  const saved = await call(post(answer, ui, demo))
  assert.equal(saved.board.decisions.length, 1)
  assert.deepEqual((await call(new Request(endpoint + demo))).board, saved.board)
  assert.deepEqual((await call(new Request(endpoint + '?mode=live'))).board, empty)
  assert.deepEqual((await call(post(inbox, work))).unread, [])
})

test('publish, answer, retry, conflict, inbox and ack round-trip through SQL', async t => {
  const call = setup(t)
  await call(post(create))
  const { board } = await call(post(publish, work))
  assert.equal(board.parents[0].revision, target.revision)
  await call(post({ action: 'decide', command: { ...command, prompt: '偽の質問' } }), 400)
  const saved = await call(post(decide, { ...ui, Origin: origin, 'Sec-Fetch-Site': 'same-origin' }))
  assert.equal(saved.board.parents[0].actor, 'parent')
  assert.deepEqual((await call(post(decide))).board, saved.board)
  await call(post({ action: 'decide', command: { ...command, key: 'outdated' } }), 409)
  const result = await call(post(inbox, work))
  assert.deepEqual(result, {
    now: result.now,
    unread: [{ ...command, at: saved.now, receivedAt: null, prompt: parent.request.question }],
  })
  const received = await call(post(ack, work))
  assert.equal(received.board.decisions[0].receivedAt, received.now)
  assert.deepEqual((await call(post(inbox, work))).unread, [])
  assert.deepEqual((await call(new Request(endpoint))).board, received.board)
})

test('rejects missing or wrong credentials, role mixing and Work requests to demo before accessing storage', async () => {
  const deny = async (req, key) => check(await queueApi(req, undefined, key), 403)
  await deny(post(decide, {}), token)
  await deny(post(decide, work), token)
  await deny(new Request(endpoint, { headers: work }), token)
  for (const payload of [publish, ack, inbox]) {
    await deny(post(payload, ui), token)
    await deny(post(payload, { ...ui, Authorization: work.Authorization }), token)
    await deny(post(payload, { 'X-IR3-Client': 'work-v1' }), token)
    await deny(post(payload, work), 'wrong')
    await deny(post(payload, work, '?mode=demo'), token)
    for (const key of [undefined, '', '  ']) await deny(post(payload, work), key)
  }
})

test('rejects cross-origin and opaque requests even with the correct client headers', async () => {
  for (const metadata of [
    { Origin: origin + '.invalid' }, { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site', Origin: origin }, { 'Sec-Fetch-Site': 'same-site' },
  ]) {
    for (const [payload, credentials] of [[decide, ui], [inbox, work]]) {
      await check(await queueApi(post(payload, { ...credentials, ...metadata }), undefined, token), 403)
    }
  }
})

test('validates JSON encoding and size, route, mode, envelope and nested data', async t => {
  const call = setup(t)
  const full = JSON.stringify(inbox).padEnd(128 * 1024)
  const multibyte = JSON.stringify(decide).padEnd(128 * 1024)
  const malformed = Buffer.from(JSON.stringify(decide))
  malformed[malformed.indexOf(command.note)] = 255
  await call(post(full, work))
  for (const req of [
    new Request(endpoint + '?mode=test'), new Request(endpoint + '?mode=demo&mode=live'),
    new Request(endpoint + '/other'), new Request(endpoint, { method: 'DELETE' }),
    post(decide, { ...ui, 'Content-Type': 'text/plain' }), post('{'), post('null'), post([]),
    post(full + ' ', work), post(multibyte), post(malformed),
    post(inbox, { ...work, 'Content-Length': '131073' }),
    post({ action: 'reset' }), post({ action: 'decide' }), post({ ...decide, at: 42 }),
    post({ ...inbox, scope: 'demo' }, work), post({ action: 'publish', parent }, work),
    post({ ...publish, expected: null }, work), post({ action: '__proto__' }), post({ action: 'constructor' }),
    post({ ...ack, revision: -1 }, work), post({ action: 'decide', command: null }),
  ]) await call(req, 400)
  assert.deepEqual((await call(new Request(endpoint))).board, { parents: [], decisions: [] })
  const created = await call(post(create))
  for (const criteria of [[], ['']]) await call(post({ ...publish, parent: { ...parent, criteria } }, work), 400)
  assert.deepEqual((await call(new Request(endpoint))).board, created.board)
})

test('storage failures return a generic 503 without database details or credentials', async () => {
  const broken = { prepare() { throw new Error('internal-detail ' + token) } }
  for (const db of [undefined, broken]) {
    await check(await queueApi(new Request(endpoint), db, token), 503)
    await check(await queueApi(post(inbox, work), db, token), 503)
  }
})
