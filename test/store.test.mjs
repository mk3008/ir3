import assert from 'node:assert/strict'
import test from 'node:test'
import { access, Conflict, Invalid, unread } from '../src/store.ts'
import { memoryDatabase } from './db.mjs'

const empty = { parents: [], decisions: [] }
const parent = {
  id: 'one', title: '表示順', stage: 'work', actor: 'parent', summary: '', next: '',
  reviewed: true, criteria: ['新しい順'], children: [], quality: 'pending', evidence: '',
  request: null, heldAt: null, dueAt: null, startAt: null, forecastAt: null,
  revision: 1, updatedAt: 1,
}
const question = {
  ...parent, actor: 'human', request: { kind: 'question', question: '表示順は？', instructions: '' },
}
const scheduled = { ...parent, stage: 'scheduled', actor: 'none', startAt: 20 }
const settled = { ...parent, stage: 'settled', actor: 'none', quality: 'passed', evidence: '目視確認' }
const publish = (parent, expected = null) => ({ action: 'publish', parent, expected })
const decide = (action, patch = {}) => ({
  action: 'decide', command: { id: 'one', revision: 1, key: action, action, note: '', ...patch },
})
const answer = decide('answer', { note: '  新しい順  ' })
const ack = { action: 'ack', id: 'one', key: 'answer', revision: 1 }

function fixture(t, ...parents) {
  const db = memoryDatabase()
  t.after(db.close)
  const run = (update = null, now = 10, scope = 'live') =>
    access(db, scope, { parents, decisions: [] }, update, now)
  const row = () => db.sqlite.prepare("SELECT * FROM ir3_boards WHERE id = 'live'").get()
  return { db, run, row }
}

test('first load seeds only once and scopes never share decisions, keys, or revisions', async t => {
  const { db, run } = fixture(t, question)
  const live = await run()
  const demo = await run(answer, 11, 'demo')
  assert.deepEqual(await access(db, 'live', empty, null, 12), live)
  assert.deepEqual(await access(db, 'demo', empty, null, 12), demo)
  await assert.rejects(run(publish(parent), 13, 'demo'), Invalid)
  await assert.rejects(run(ack, 13, 'demo'), Invalid)
  const updated = await run(answer, 14)
  assert.equal(updated.decisions[0].at, 14)
  assert.equal((await run(null, 15, 'demo')).decisions[0].at, 11)
})

test('publish stamps server times and revisions, and enforces the expected version', async t => {
  const { run, row } = fixture(t)
  const incoming = { ...parent, revision: 99, updatedAt: 99 }
  await assert.rejects(run(publish(incoming, 1)), Conflict)
  await assert.rejects(run(publish(incoming, '1')), Invalid)
  assert.deepEqual((await run(publish(incoming))).parents, [{ ...parent, updatedAt: 10 }])
  await assert.rejects(run(publish(incoming)), Conflict)
  await assert.rejects(run(publish(incoming, 0)), Conflict)
  const next = await run(publish(question, 1), 11)
  assert.deepEqual(next.parents, [{ ...question, revision: 2, updatedAt: 11 }])
  assert.equal(row().updated_at, 11)
  assert.equal(incoming.revision, 99)
  assert.equal((await run()).parents[0].revision, 2)
})

test('a human request, a hold, and an unread decision each block replacement', async t => {
  const { run } = fixture(t, question)
  await assert.rejects(run(publish(settled, 1)), Conflict)
  await run(decide('hold'))
  await assert.rejects(run(publish(parent, 2)), Conflict)
  await assert.rejects(run({ ...ack, key: 'hold' }), Conflict)
  await run(decide('resume', { revision: 2 }))
  await run(decide('return', { revision: 3, note: '表示を修正' }))
  await assert.rejects(run(publish(parent, 4)), Conflict)
  assert.deepEqual(unread(await run()).map(d => d.action), ['return'])
  await run({ ...ack, key: 'return', revision: 3 })
  const next = await run(publish(parent, 4))
  assert.equal(next.parents[0].revision, 5)
  assert.deepEqual(unread(next), [])
})

test('replay compares the original payload and receipt targets the exact decision', async t => {
  const { run, row } = fixture(t, question)
  const result = await run(answer)
  assert.deepEqual(result.decisions, [{
    ...answer.command, note: '新しい順', at: 10, receivedAt: null, prompt: question.request.question,
  }])
  const before = row()
  assert.deepEqual(await run(answer, 11), result)
  for (const patch of [
    { note: '古い順' }, { id: 'two' }, { revision: 2 }, { action: 'return' }, { key: 'other' },
  ]) {
    await assert.rejects(run({ ...answer, command: { ...answer.command, ...patch } }), Conflict)
  }
  await assert.rejects(run({ ...answer, command: { ...answer.command, receivedAt: 5 } }), Invalid)
  await assert.rejects(run({ ...answer, command: { ...answer.command, prompt: '偽の質問' } }), Invalid)
  for (const patch of [{ id: 'two' }, { revision: 2 }, { key: 'other' }]) {
    await assert.rejects(run({ ...ack, ...patch }), Conflict)
  }
  assert.deepEqual(row(), before)
  const received = await run(ack, 12)
  assert.deepEqual(received.parents, result.parents)
  assert.deepEqual(received.decisions, [{ ...result.decisions[0], receivedAt: 12 }])
  const after = row()
  assert.deepEqual(await run(ack, 13), received)
  assert.deepEqual(await run(answer, 14), received)
  assert.deepEqual(row(), after)
})

test('changed criteria require a fresh review before any child starts', async t => {
  const { run } = fixture(t, parent)
  const changed = { ...parent, criteria: ['古い順'] }
  await assert.rejects(run(publish(changed, 1)), Conflict)
  const pending = { ...changed, reviewed: false }
  const child = { id: 'child', title: '試作', status: 'running', quality: 'pending', evidence: '' }
  await assert.rejects(run(publish({ ...pending, children: [child] }, 1)), Invalid)
  await run(publish(pending, 1))
  await assert.rejects(run(publish(changed, 2)), Conflict)
  await run(publish({ ...pending, actor: 'human',
    request: { kind: 'criteria', question: '条件を承認しますか？', instructions: '' } }, 2))
  const accepted = await run(decide('accept', { revision: 3 }))
  assert.equal(accepted.parents[0].reviewed, true)
  assert.equal(unread(accepted)[0].action, 'accept')
  await run({ ...ack, key: 'accept', revision: 3 })
  const started = await run(publish({ ...changed, actor: 'child', children: [child] }, 4))
  assert.equal(started.parents[0].actor, 'child')
})

test('scheduled work cannot start early, and archived or completed work cannot be overwritten', async t => {
  const { run } = fixture(t, scheduled)
  await assert.rejects(run(publish(parent, 1), 19), Conflict)
  await assert.rejects(run(publish(settled, 1), 19), Conflict)
  await run(decide('archive'))
  await assert.rejects(run(publish(parent, 2), 20), Conflict)
  await run(decide('restore', { revision: 2 }))
  const started = await run(decide('start', { revision: 3 }), 20)
  assert.deepEqual(unread(started).map(d => d.action), ['start'])
  await run({ ...ack, key: 'start', revision: 3 }, 21)
  await assert.rejects(run(publish({ ...settled, evidence: '' }, 4), 22), Invalid)
  await run(publish(settled, 4), 22)
  await assert.rejects(run(publish(parent, 5), 23), Conflict)
})

test('bad submissions never replace a valid board or bypass validation across parents', async t => {
  const { run, row } = fixture(t, parent)
  await run()
  const before = row()
  for (const candidate of [
    null, { ...parent, demo: true }, { ...question, heldAt: 9 }, { ...scheduled, stage: 'archived', archivedFrom: 'scheduled' },
    { ...parent, id: 'two', children: [{ id: 'one', title: '子', status: 'queued', quality: 'pending', evidence: '' }] },
  ]) {
    await assert.rejects(run(publish(candidate, candidate?.id === 'one' ? 1 : null)), Invalid)
  }
  assert.deepEqual(row(), before)
})

test('concurrent independent updates and exact replays converge, conflicting answers do not', async t => {
  const { run } = fixture(t, question, { ...question, id: 'two' })
  const other = decide('answer', { key: 'other', id: 'two', note: '別の回答' })
  await Promise.all([run(answer), run(other), run(answer)])
  const board = await run()
  assert.deepEqual(board.parents.map(p => p.revision), [2, 2])
  assert.deepEqual(board.decisions.map(d => d.id).sort(), ['one', 'two'])
  await Promise.all([run(ack), run(ack)])
  await run(publish(question, 2))
  const race = await Promise.allSettled(['a', 'b'].map(key => run(decide('answer', { key, revision: 3, note: key }))))
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.ok(race.find(r => r.status === 'rejected').reason instanceof Conflict)
  assert.equal((await run()).decisions.length, 3)
})

test('UTF-8 byte limit is inclusive and rejected writes leave the existing data intact', async t => {
  const { run, row } = fixture(t)
  const candidate = { ...parent, updatedAt: 10 }
  const remaining = 1024 * 1024 - Buffer.byteLength(JSON.stringify({ parents: [candidate], decisions: [] }))
  const summary = 'あ'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3)
  await run(publish({ ...candidate, summary }))
  const before = row()
  assert.equal(Buffer.byteLength(before.body), 1024 * 1024)
  await assert.rejects(run(publish({ ...candidate, summary: summary + 'a' }, 1)), Invalid)
  assert.deepEqual(row(), before)
})

test('corrupt storage is never treated as bad input or replaced with the seed', async t => {
  const { db, run, row } = fixture(t, question)
  const board = await run()
  for (const [body, revision] of [
    ['{', 1], ['{}', 1], [JSON.stringify({ ...board, decisions: [{}] }), 1],
    [JSON.stringify(board), 0], [JSON.stringify(board) + ' '.repeat(1024 * 1024), 1],
  ]) {
    db.sqlite.prepare('UPDATE ir3_boards SET body = ?, revision = ?').run(body, revision)
    const before = row()
    await assert.rejects(run(answer), e => !(e instanceof Invalid) && !(e instanceof Conflict))
    assert.deepEqual(row(), before)
  }
})

test('persistent contention stops after eight failed writes without reporting success', async t => {
  const { db, run, row } = fixture(t, question)
  await run()
  const before = row()
  let attempts = 0
  db.sqlite.function('count_attempt', () => {
    assert.ok(++attempts <= 8)
    return attempts
  })
  db.sqlite.exec(`CREATE TRIGGER concurrent_writer BEFORE UPDATE ON ir3_boards
    BEGIN SELECT count_attempt(); SELECT RAISE(IGNORE); END`)
  await assert.rejects(run(answer), Conflict)
  assert.equal(attempts, 8)
  assert.deepEqual(row(), before)
})

test('at the revision limit existing data is still readable and acknowledgements can replay', async t => {
  const { db, run, row } = fixture(t, question)
  await run(answer)
  db.sqlite.prepare('UPDATE ir3_boards SET revision = ?').run(Number.MAX_SAFE_INTEGER - 1)
  const received = await run(ack)
  const before = row()
  assert.equal(before.revision, Number.MAX_SAFE_INTEGER)
  assert.deepEqual(await run(), received)
  assert.deepEqual(await run(ack), received)
  await assert.rejects(run(publish(parent, 2)), /上限/)
  assert.deepEqual(row(), before)
})
