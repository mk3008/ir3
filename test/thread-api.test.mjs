import assert from 'node:assert/strict'
import test from 'node:test'
import { queueApi } from '../src/api.ts'
import { memoryDatabase } from './db.mjs'

const endpoint = 'https://queue.example/api/queue'
const secret = 'test-only-work-key'
const phone = { 'X-IR3-Client': 'queue-v1' }
const work = { 'X-IR3-Client': 'work-v1', Authorization: 'Bearer ' + secret }
const repo = 'org/repo'
const project = {
  repo, public: true, syncedAt: 10,
  suggestions: [{ number: 7, title: '色の変更', reason: '要望が多い', dueAt: null, updatedAt: 5 }],
}
const create = { action: 'newThread', repo, title: '表示順', text: '並び順を選びたい', issue: null, key: 'sort' }
const id = 'thread-sort'
const link = { action: 'linkIssue', id, revision: 1, issue: 12 }
const note = { action: 'addNote', id, revision: 1, text: '初期表示は降順', key: 'note' }
const schedule = { action: 'schedule', id, revision: 1, dueAt: 1_900_000_000_000, forecastAt: 1_900_086_400_000 }
const chat = { action: 'bindThread', id, revision: 1, url: 'https://chatgpt.com/c/12345678-1234-4321-abcd-0123456789ab' }
const codex = { action: 'bindCodex', id, revision: 1, repo, codexId: '87654321-4321-1234-abcd-0123456789ab' }
const refresh = { action: 'syncProject', project }
const requests = { action: 'requests' }
const sync = (revision, state, at) => ({
  action: 'syncIssue', id, revision, repo,
  ticket: { number: 12, title: '表示順の選択', state, updatedAt: at, checkedAt: at },
})
const publish = parent => ({ action: 'publish', parent, expected: parent.revision })
const accept = (revision, key) => ({ action: 'decide', command: { action: 'accept', id, revision, key, note: '' } })

async function request(db, op, headers, status, query = '') {
  const req = new Request(endpoint + query, op ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(op),
  } : {})
  const res = await queueApi(req, db, secret)
  assert.equal(res.status, status, op?.action)
  const body = await res.json()
  if (status !== 200) assert.deepEqual(Object.keys(body), ['error'])
  if (status === 200 && op?.action === 'inbox') return body.unread
  if (status === 200 && op?.action === 'requests') {
    assert.deepEqual(Object.keys(body).sort(), ['now', 'requests'])
    assert.ok(Number.isSafeInteger(body.now))
    return body.requests
  }
  return body.board
}

function setup(t) {
  const db = memoryDatabase()
  t.after(db.close)
  return (op, headers = phone, status = 200) => request(db, op, headers, status)
}

test('every thread operation checks exact fields, client, Work secret and live scope before storage', async () => {
  for (const [client, ops] of [[phone, [create, link, note, chat, schedule]], [work, [refresh, sync(1, 'open', 10), codex, requests]]]) {
    for (const op of ops) {
      await request(undefined, op, client, 403, '?mode=demo')
      await request(undefined, op, client === phone ? work : { ...phone, Authorization: work.Authorization }, 403)
      await request(undefined, op, { ...work, Authorization: 'Bearer wrong' }, 403)
      await request(undefined, { ...op, extra: true }, client, 400)
      for (const key of Object.keys(op)) await request(undefined, { ...op, [key]: undefined }, client, 400)
    }
  }
})

test('phone schedule persists and clears both dates without consuming the request or accepting stale updates', async t => {
  const call = setup(t)
  const initial = (await call(create)).parents[0]
  for (const patch of [{ dueAt: -1 }, { forecastAt: 'tomorrow' }, { dueAt: 1.5 }, { startAt: 0 }]) {
    await call({ ...schedule, ...patch }, phone, 400)
  }
  const stored = await call(schedule)
  assert.deepEqual(stored.parents, [{
    ...initial, revision: 2, updatedAt: stored.parents[0].updatedAt, dueAt: schedule.dueAt, forecastAt: schedule.forecastAt,
  }])
  assert.deepEqual(stored.decisions, [])
  await call({ ...schedule, forecastAt: null }, phone, 409)
  await call(publish(initial), work, 409)
  assert.deepEqual(await call(), stored)
  assert.equal((await call(requests, work))[0].revision, 2)
  const cleared = await call({ ...schedule, revision: 2, dueAt: null, forecastAt: null })
  assert.deepEqual(cleared.parents, [{ ...initial, revision: 3, updatedAt: cleared.parents[0].updatedAt }])
  assert.deepEqual(await call(), cleared)
})

test('new parents require a repo and are created through newThread only, with safe retries', async t => {
  const call = setup(t)
  for (const bad of [undefined, null, '', 'repo', 'org/repo/issues/1', 'https://other.example/org/repo']) {
    await call({ ...create, repo: bad }, phone, 400)
  }
  assert.deepEqual(await call(), { parents: [], decisions: [] })
  const [a, b] = await Promise.all([call(create), call(create)])
  assert.deepEqual(a, b)
  assert.equal(a.parents.length, 1)
  const parent = a.parents[0]
  assert.equal(parent.thread.repo, repo)
  assert.equal(parent.reviewed, false)
  assert.deepEqual(parent.children, [])
  assert.deepEqual(a.decisions, [])
  await call({ ...create, repo: 'org/other' }, phone, 409)
  const forged = { ...parent, id: 'second', thread: { ...parent.thread, key: 'second' } }
  for (const thread of [undefined, forged.thread]) {
    const candidate = { ...forged, thread, criteria: ['条件'] }
    await call({ action: 'publish', expected: null, parent: candidate }, work, 400)
    await call(publish(candidate), work, 409)
  }
  assert.deepEqual(await call(), a)
})

test('Work cannot inject, change or erase thread metadata, notes or ChatGPT links via publish', async t => {
  const call = setup(t)
  await call(refresh, work)
  const initial = (await call(create)).parents[0]
  await call(publish({ ...initial, threadUrl: chat.url }), work, 409)
  await call({ ...chat, url: 'https://other.example/c/123' }, phone, 400)
  await call(chat)
  assert.equal((await call(requests, work))[0].threadUrl, chat.url)
  await call({ ...codex, revision: 2, repo: 'org/other' }, work, 409)
  await call({ ...codex, revision: 2 }, work, 409)
  const append = { ...note, revision: 2 }
  const saved = await call(append)
  assert.deepEqual(await call(append), saved)
  await call({ ...append, text: '別の内容' }, phone, 409)
  const { thread, threadUrl, ...parent } = saved.parents[0]
  assert.equal(threadUrl, chat.url)
  assert.deepEqual(thread.notes.map(n => n.text), [note.text])
  for (const patch of [
    { threadUrl: chat.url.replace('12345678', '87654321') },
    ...[{ repo: 'org/other' }, { notes: [] }, { codexId: codex.codexId }, { createdAt: 0 }, { handedAt: 0 },
      { key: 'other' }, { ticket: sync(1, 'open', 20).ticket }].map(fields => ({ thread: { ...thread, ...fields } })),
  ]) await call(publish({ ...parent, ...patch }), work, 409)
  assert.deepEqual(await call(), saved)
  const updated = (await call(publish({ ...parent, summary: '変更' }), work)).parents[0]
  assert.deepEqual(updated.thread, { ...thread, handedAt: updated.updatedAt })
  assert.equal(updated.threadUrl, threadUrl)
  const reordered = Object.fromEntries(Object.entries(updated.thread).reverse())
  await call(publish({ ...updated, thread: reordered }), work)
  assert.deepEqual((await call()).projects, [project])
})

test('Work requests repeat until a successful publish consumes the current draft or new notes', async t => {
  const call = setup(t)
  const pending = () => call(requests, work)
  assert.deepEqual(await pending(), [])
  const { thread } = (await call(create)).parents[0]
  const draft = {
    id, revision: 1, repo, ticket: null, title: create.title, summary: create.text, notes: [], createdAt: thread.createdAt,
  }
  assert.deepEqual(await pending(), [draft])
  assert.deepEqual(await pending(), [draft])
  const bound = (await call(codex, work)).parents[0]
  assert.deepEqual(await pending(), [{ ...draft, revision: 2, codexId: codex.codexId }])
  await call(publish({ ...bound, thread: { ...bound.thread, codexId: undefined } }), work, 409)
  await call(publish({ ...bound, reviewed: true, criteria: ['条件'] }), work, 409)
  assert.equal((await pending()).length, 1)
  const consumed = (await call(publish({ ...bound, criteria: ['表示順を記憶する'] }), work)).parents[0]
  assert.equal(consumed.thread.handedAt, consumed.updatedAt)
  assert.deepEqual(await pending(), [])
  await call(publish({ ...consumed, thread: { ...consumed.thread, handedAt: undefined } }), work, 409)
  const annotated = (await call({ ...note, revision: consumed.revision })).parents[0]
  assert.equal(annotated.thread.handedAt, undefined)
  await call(publish(consumed), work, 409)
  assert.deepEqual(await pending(), [{
    ...draft, revision: annotated.revision, codexId: codex.codexId, notes: annotated.thread.notes,
  }])
  const external = (await call(publish({ ...annotated, actor: 'external' }), work)).parents[0]
  assert.equal(external.thread.handedAt, external.updatedAt)
  assert.deepEqual(await pending(), [])
  const waiting = (await call({ ...note, key: 'next', revision: external.revision })).parents[0]
  assert.deepEqual(await pending(), [])
  const active = (await call(publish({ ...waiting, actor: 'parent' }), work)).parents[0]
  assert.equal((await pending())[0].revision, active.revision)
})

test('closure with a pending note withholds the request without losing it or allowing a stale publish', async t => {
  const call = setup(t)
  await call({ ...create, issue: link.issue })
  const open = (await call(sync(1, 'open', 20), work)).parents[0]
  const reported = (await call(publish({ ...open, criteria: ['表示順を記憶する'] }), work)).parents[0]
  const annotated = (await call({ ...note, revision: reported.revision })).parents[0]
  assert.equal((await call(requests, work)).length, 1)
  const closed = (await call(sync(annotated.revision, 'closed', 30), work)).parents[0]
  await call(publish(annotated), work, 409)
  await call(publish(closed), work, 409)
  assert.deepEqual(await call(requests, work), [])
  const reopened = (await call(sync(closed.revision, 'open', 40), work)).parents[0]
  const [request] = await call(requests, work)
  assert.equal(request.revision, reopened.revision)
  assert.deepEqual(request.notes, annotated.thread.notes)
  await call(publish({ ...reopened, summary: '追記を反映' }), work)
  assert.deepEqual(await call(requests, work), [])
})

test('paused work cannot deliver or acknowledge an earlier approval, reopening restores it and receipts can replay', async t => {
  const call = setup(t)
  const inbox = () => call({ action: 'inbox' }, work)
  await call({ ...create, issue: link.issue })
  const draft = (await call(sync(1, 'open', 20), work)).parents[0]
  const review = (await call(publish({
    ...draft, actor: 'human', criteria: ['表示順を記憶する'],
    request: { kind: 'criteria', question: '条件を承認しますか？', instructions: '' },
  }), work)).parents[0]
  const decision = accept(review.revision, 'approved')
  const receipt = { action: 'ack', id, revision: review.revision, key: 'approved' }
  const approved = await call(decision)
  assert.deepEqual(await inbox(), approved.decisions)
  const closed = await call(sync(approved.parents[0].revision, 'closed', 30), work)
  assert.deepEqual(await inbox(), [])
  await call(receipt, work, 409)
  assert.deepEqual(await call(decision), closed)
  assert.deepEqual((await call()).decisions, approved.decisions)
  const unavailable = await call(sync(closed.parents[0].revision, 'unavailable', 40), work)
  assert.deepEqual(await inbox(), [])
  await call(receipt, work, 409)
  const reopened = await call(sync(unavailable.parents[0].revision, 'open', 50), work)
  assert.deepEqual(await inbox(), approved.decisions)
  await call(publish(reopened.parents[0]), work, 409)
  const received = await call(receipt, work)
  assert.ok(Number.isSafeInteger(received.decisions[0].receivedAt))
  const pausedAgain = await call(sync(reopened.parents[0].revision, 'closed', 60), work)
  assert.deepEqual(await call(receipt, work), pausedAgain)
  assert.deepEqual(pausedAgain.decisions, received.decisions)
  assert.deepEqual(await inbox(), [])
})

test('unknown or inaccessible Issue blocks Work, external closure pauses acceptance until verified reopening', async t => {
  const call = setup(t)
  await call(refresh, work)
  await call(create)
  const linked = (await call(link)).parents[0]
  assert.equal(linked.thread.ticket.state, 'unknown')
  assert.deepEqual(await call(requests, work), [])
  await call(publish(linked), work, 409)
  await call({ ...create, key: 'duplicate', issue: link.issue }, phone, 409)
  const open = sync(linked.revision, 'open', 20)
  await call({ ...open, repo: 'org/other' }, work, 409)
  await call({ ...open, ticket: { ...open.ticket, number: 99 } }, work, 409)
  await call({ ...open, ticket: { ...open.ticket, extra: 1 } }, work, 400)
  const unavailable = (await call(sync(linked.revision, 'unavailable', 15), work)).parents[0]
  assert.deepEqual(await call(requests, work), [])
  await call(publish(unavailable), work, 409)
  await call(open, work, 409)
  const ready = (await call(sync(unavailable.revision, 'open', 20), work)).parents[0]
  assert.deepEqual((await call(requests, work))[0].ticket, ready.thread.ticket)
  const criteria = ['表示順を記憶する']
  await call(publish({ ...ready, reviewed: true, criteria }), work, 409)
  const review = (await call(publish({
    ...ready, actor: 'human', criteria, request: { kind: 'criteria', question: '条件を承認しますか？', instructions: '' },
  }), work)).parents[0]
  const approved = (await call(accept(review.revision, 'criteria'))).parents[0]
  assert.equal(approved.reviewed, true)
  await call(publish(approved), work, 409)
  const receipt = await call({ action: 'ack', id, revision: review.revision, key: 'criteria' }, work)
  assert.deepEqual(receipt.projects, [project])
  const result = (await call(publish({
    ...approved, actor: 'human', quality: 'passed', evidence: '再表示で順序を確認',
    request: { kind: 'acceptance', question: '受け入れますか？', instructions: '' },
  }), work)).parents[0]
  const closed = (await call(sync(result.revision, 'closed', 30), work)).parents[0]
  assert.deepEqual(closed.request, result.request)
  assert.equal(closed.stage, 'work')
  assert.equal(closed.thread.ticket.state, 'closed')
  await call(accept(result.revision, 'stale'), phone, 409)
  await call(accept(closed.revision, 'closed'), phone, 409)
  await call(sync(closed.revision, 'open', 25), work, 409)
  const annotated = await call({ ...note, revision: closed.revision })
  assert.deepEqual(await call(requests, work), [])
  assert.equal(annotated.decisions.length, 1)
  assert.equal(annotated.parents[0].thread.ticket.state, 'closed')
  const reopened = (await call(sync(annotated.parents[0].revision, 'open', 40), work)).parents[0]
  assert.deepEqual(await call(requests, work), [])
  await call(accept(closed.revision, 'older'), phone, 409)
  const done = await call(accept(reopened.revision, 'done'))
  assert.equal(done.parents[0].stage, 'settled')
  assert.equal(done.parents[0].thread.notes[0].text, note.text)
  assert.deepEqual(done.projects, [project])
  assert.deepEqual(done.decisions.map(d => d.key), ['criteria', 'done'])
  assert.deepEqual(await call(requests, work), [])
  assert.deepEqual(await call(), done)
  await call(sync(done.parents[0].revision, 'closed', 50), work)
  assert.deepEqual(await call({ action: 'inbox' }, work), [done.decisions[1]])
  await call({ action: 'ack', id, revision: reopened.revision, key: 'done' }, work)
  assert.deepEqual(await call({ action: 'inbox' }, work), [])
})
