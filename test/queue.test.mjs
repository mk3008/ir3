import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, pendingParents, risk, validateBoard } from '../src/queue.ts'

const request = kind => ({ kind, question: '内容を確認してください', instructions: '結果を記入' })
const child = { id: 'child', title: '画面を確認する', status: 'done', quality: 'passed', evidence: '表示と保存を確認' }
const parent = (patch = {}) => ({
  id: 'parent', title: 'メモを保存する', stage: 'work', actor: 'human',
  summary: '保存後の表示を確認', next: '表示の順序を選ぶ', criteria: ['再読込後もメモが残る'],
  reviewed: true, children: [], quality: 'pending', evidence: '', request: request('question'),
  dueAt: 100, startAt: null, forecastAt: 80, heldAt: null, revision: 2, updatedAt: 10,
  ...patch,
})
const acceptance = (patch = {}) => parent({
  request: request('acceptance'), children: [child], quality: 'passed', evidence: '統合検査に合格',
  ...patch,
})
const scheduled = (patch = {}) => parent({ stage: 'scheduled', actor: 'none', request: null, ...patch })
const board = (...parents) => ({ parents, decisions: [] })
const command = (action, patch = {}) => ({ id: 'parent', revision: 2, key: 'one', action, note: '', ...patch })

test('rejects grandchildren, reused IDs, missing criteria, malformed values and unsafe links', () => {
  for (const patch of [
    { children: [{ ...child, children: [] }] }, { children: [{ ...child, id: 'parent' }] },
    { children: [child, child] }, { children: [{ ...child, status: 'idle' }] },
    { parentId: 'other' }, { criteria: [] }, { criteria: [' '] }, { criteria: 'text' },
    { reviewed: 'false' }, { quality: 'ok' }, { revision: -1 }, { updatedAt: NaN },
    { dueAt: 'tomorrow' }, { startAt: Infinity }, { heldAt: false }, { forecastAt: undefined },
    { threadUrl: 'javascript:alert(1)' }, { threadUrl: ['https://example.org'] },
    { request: { ...request('question'), url: 'data:text/plain,x' } },
  ]) assert.throws(() => validateBoard(board(parent(patch))))
  assert.throws(() => validateBoard(board(parent(), parent())))
  assert.throws(() => validateBoard(board(acceptance(), parent({ id: child.id }))))
  assert.throws(() => validateBoard({ parents: [], decisions: null }))
  validateBoard(board(parent({ threadUrl: 'https://example.org/thread', demo: true })))
})

test('only an active human can have a request or a hold', () => {
  for (const patch of [
    { request: null }, { request: request('unknown') }, { request: request('criteria') },
    { actor: 'parent' }, { actor: 'child' }, { actor: 'external' }, { actor: 'none', request: null },
    { actor: 'parent', request: null, heldAt: 10 }, { stage: 'scheduled' }, { stage: 'settled' },
    { stage: 'archived', request: null, actor: 'none' }, { archivedFrom: 'scheduled' },
  ]) assert.throws(() => validateBoard(board(parent(patch))))
})

test('orders only actionable parents by deadline, then oldest update, undated last', () => {
  const input = board(
    parent({ id: 'no-date', dueAt: null, updatedAt: 1 }),
    parent({ id: 'newer', updatedAt: 11 }),
    scheduled({ id: 'waiting', dueAt: 1 }),
    parent({ id: 'older', updatedAt: 10 }),
    parent({ id: 'first', dueAt: 20 }),
    parent({ id: 'held', heldAt: 0 }),
    parent({ id: 'assign', actor: 'parent', request: null }),
    parent({ id: 'running', actor: 'child', request: null, children: [{ ...child, status: 'running', quality: 'pending' }] }),
    parent({ id: 'external', actor: 'external', request: null }),
    acceptance({ id: 'complete', stage: 'settled', actor: 'none', request: null, children: [] }),
    scheduled({ id: 'hidden', stage: 'archived', archivedFrom: 'scheduled' }),
  )
  validateBoard(input)
  const before = structuredClone(input)
  assert.deepEqual(pendingParents(input).map(p => p.id), ['first', 'older', 'newer', 'no-date'])
  assert.deepEqual(input, before)
})

test('risk depends on dates, never on the number of finished children', () => {
  assert.equal(risk(parent({ dueAt: null }), 50), 'unknown')
  assert.equal(risk(acceptance({ forecastAt: null }), 50), 'unknown')
  assert.equal(risk(parent(), 50), 'safe')
  assert.equal(risk(acceptance({ forecastAt: 100 }), 50), 'attention')
  assert.equal(risk(acceptance({ forecastAt: 101 }), 50), 'attention')
  assert.equal(risk(parent(), 90), 'attention')
  assert.equal(risk(parent({ forecastAt: null }), 101), 'overdue')
})

test('answer works before quality checks, updates exactly one parent and appends one decision', () => {
  const p = parent({ reviewed: false })
  const other = parent({ id: 'other' })
  const input = board(p, other)
  const before = structuredClone(input)
  const cmd = command('answer', { note: '  新しい順  ' })
  const output = applyCommand(input, cmd, 20)
  validateBoard(output)
  assert.deepEqual(input, before)
  assert.equal(cmd.note, '  新しい順  ')
  assert.deepEqual(output.parents[1], other)
  assert.deepEqual(output.parents[0], {
    ...p, actor: 'parent', request: null, next: '親が回答を確認する', updatedAt: 20, revision: 3,
  })
  assert.deepEqual(output.decisions, [{ ...cmd, note: '新しい順', at: 20, receivedAt: null, prompt: p.request.question }])
  assert.deepEqual(pendingParents(JSON.parse(JSON.stringify(output))), [other])
  assert.throws(() => applyCommand(output, { ...cmd, id: 'other' }, 21), /処理済み/)
  assert.throws(() => applyCommand(output, { ...cmd, key: 'two' }, 21), /更新/)
})

test('a decision keeps the original question, never a client-supplied prompt', () => {
  for (const [action, p] of [
    ['answer', parent()], ['return', parent()], ['accept', acceptance()],
    ['accept', parent({ reviewed: false, request: request('criteria') })],
  ]) {
    const prompt = '元の確認事項 ' + p.request.kind
    p.request.question = prompt
    const input = board(p)
    const cmd = command(action, { note: '確認結果' })
    assert.throws(() => applyCommand(input, { ...cmd, prompt: '偽の質問' }, 20))
    const saved = JSON.parse(JSON.stringify(applyCommand(input, cmd, 20)))
    assert.equal(saved.parents[0].request, null)
    assert.equal(saved.decisions[0].prompt, prompt)
    validateBoard(saved)
    for (const invalid of [' ', null, 42, ['質問']]) {
      assert.throws(() => validateBoard({ ...saved, decisions: [{ ...saved.decisions[0], prompt: invalid }] }))
    }
    delete saved.decisions[0].prompt
    validateBoard(saved) // Decisions stored before prompt capture remain readable.
  }
  const held = applyCommand(board(parent()), command('hold'), 20)
  assert.ok(!('prompt' in held.decisions[0]))
  assert.throws(() => validateBoard({ ...held, decisions: [{ ...held.decisions[0], prompt: '質問' }] }))
})

test('a hold survives interruption and requires an explicit resume, even after a deadline', () => {
  const initial = board(parent({ dueAt: 30 }), parent({ id: 'next' }))
  const held = applyCommand(initial, command('hold'), 20)
  const restored = JSON.parse(JSON.stringify(held))
  assert.deepEqual(restored.parents[0], { ...initial.parents[0], revision: 3, heldAt: 20, updatedAt: 20 })
  assert.equal(pendingParents(restored)[0].id, 'next')
  const latest = { revision: 3, key: 'two' }
  for (const action of ['answer', 'hold', 'return']) {
    assert.throws(() => applyCommand(restored, command(action, { ...latest, note: '回答' }), 40), /保留/)
  }
  const resumed = applyCommand(restored, command('resume', latest), 40)
  validateBoard(resumed)
  assert.equal(resumed.decisions.length, 2)
  assert.equal(pendingParents(resumed)[0].id, 'parent')
  assert.equal(resumed.parents[0].heldAt, null)
  assert.equal(resumed.parents[0].revision, 4)
})

test('criteria approval returns to the parent and does not signify completion', () => {
  const queued = { ...child, status: 'queued', quality: 'pending', evidence: '' }
  const criteria = parent({ request: request('criteria'), reviewed: false, children: [queued] })
  for (const status of ['running', 'blocked', 'done']) {
    assert.throws(() => validateBoard(board({ ...criteria, children: [{ ...queued, status }] })))
  }
  const initial = board(criteria)
  const output = applyCommand(initial, command('accept'), 20)
  validateBoard(output)
  const [p] = output.parents
  assert.equal(p.reviewed, true)
  assert.equal(p.stage, 'work')
  assert.equal(p.actor, 'parent')
  assert.equal(p.request, null)
  assert.equal(p.quality, 'pending')
  assert.throws(() => applyCommand(initial, command('answer', { note: 'OK' }), 20))
})

test('neither an acceptance request nor settlement can bypass quality checks', () => {
  for (const patch of [
    { reviewed: false }, { quality: 'pending' }, { quality: 'failed' }, { evidence: '' },
    { children: [{ ...child, status: 'blocked' }] }, { children: [{ ...child, quality: 'pending' }] },
    { children: [{ ...child, quality: 'failed' }] }, { children: [{ ...child, evidence: ' ' }] },
  ]) {
    assert.throws(() => applyCommand(board(acceptance(patch)), command('accept'), 20))
    assert.throws(() => validateBoard(board(acceptance({ ...patch, stage: 'settled', actor: 'none', request: null }))))
  }
  const output = applyCommand(board(acceptance()), command('accept'), 20)
  validateBoard(output)
  assert.equal(output.parents[0].stage, 'settled')
  assert.equal(output.parents[0].actor, 'none')
  assert.equal(output.parents[0].request, null)
  assert.deepEqual(pendingParents(output), [])
})

test('return invalidates the parent check and preserves child records for reassessment', () => {
  for (const p of [acceptance(), parent(), parent({ reviewed: false, request: request('criteria') })]) {
    const output = applyCommand(board(p), command('return', { note: '  もう一度確認  ' }), 20)
    validateBoard(output)
    const [next] = output.parents
    assert.equal(next.stage, 'work')
    assert.equal(next.actor, 'parent')
    assert.equal(next.request, null)
    assert.equal(next.quality, 'pending')
    assert.equal(next.evidence, '')
    assert.deepEqual(next.children, p.children)
    assert.equal(output.decisions[0].note, 'もう一度確認')
  }
})

test('rejects invalid and mismatched commands without mutation and bounds note length', () => {
  const initial = board(parent())
  const before = structuredClone(initial)
  for (const action of ['answer', 'return']) {
    for (const note of ['', '\n  ', null, 'あ'.repeat(1001)]) {
      assert.throws(() => applyCommand(initial, command(action, { note }), 20))
    }
    validateBoard(applyCommand(initial, command(action, { note: 'あ'.repeat(1000) }), 20))
  }
  for (const patch of [
    { key: ' ' }, { revision: '2' }, { id: 'missing' }, { action: 'erase' }, { at: 11 },
    { action: 'archive' }, { action: 'restore' }, { action: 'resume' }, { action: 'accept' },
  ]) assert.throws(() => applyCommand(initial, command('hold', patch), 20))
  assert.deepEqual(initial, before)
})

test('scheduled work requires reviewed criteria and a reached or absent start time', () => {
  const start = p => applyCommand(board(p), command('start'), 20)
  assert.throws(() => start(scheduled({ reviewed: false })))
  assert.throws(() => start(scheduled({ children: [child] })))
  assert.throws(() => start(scheduled({ startAt: 21 })))
  assert.throws(() => start(parent()))
  for (const startAt of [null, 19, 20]) {
    const output = start(scheduled({ startAt }))
    validateBoard(output)
    assert.equal(output.parents[0].stage, 'work')
    assert.equal(output.parents[0].actor, 'parent')
  }
})

test('archive and restore preserve the previous stage, next action and quality', () => {
  for (const p of [scheduled(), acceptance({ stage: 'settled', actor: 'none', request: null })]) {
    const archived = applyCommand(board(p), command('archive'), 20)
    validateBoard(archived)
    assert.equal(archived.parents[0].stage, 'archived')
    assert.equal(archived.parents[0].archivedFrom, p.stage)
    const restored = applyCommand(archived, command('restore', { revision: 3, key: 'two' }), 30)
    validateBoard(restored)
    assert.deepEqual(restored.parents[0], { ...p, revision: 4, updatedAt: 30 })
  }
})

test('history cannot contain two decisions for one revision or target an unknown parent', () => {
  const original = applyCommand(board(parent()), command('hold'), 20)
  const [entry] = original.decisions
  for (const patch of [{ key: 'two' }, { id: 'other' }, { revision: 3 }, { receivedAt: false }]) {
    const decisions = patch.key ? [entry, { ...entry, ...patch }] : [{ ...entry, ...patch }]
    assert.throws(() => validateBoard({ ...original, decisions }))
  }
})
