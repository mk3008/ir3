import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, pendingParents, validateBoard } from '../src/queue.ts'
import { applyThreadUpdate, canLinkIssue, parseIssue, parseRepo, paused, pendingRequest, ThreadConflict } from '../src/threads.ts'

const empty = { parents: [], decisions: [] }
const repo = 'sample/library'
const uuid = '12345678-aaab-4ccc-8ddd-1234567890ef'
const url = 'https://chatgpt.com/c/' + uuid
const suggestion = { number: 7, title: '検索', reason: '先に確認する', dueAt: 800, updatedAt: 8 }
const project = { repo, public: false, suggestions: [suggestion], syncedAt: 10 }
const ticket = { number: 7, state: 'open', title: suggestion.title, updatedAt: 8, checkedAt: 10 }
const create = { action: 'newThread', title: '  検索を改善  ', text: '  目的を整理  ', repo, issue: null, key: 'draft' }
const attempt = (board, op) => () => applyThreadUpdate(board, op, 100)
const update = (board, op, at = 100) => {
  const snapshot = structuredClone({ board, op })
  const result = applyThreadUpdate(board, op, at)
  assert.deepEqual({ board, op }, snapshot)
  validateBoard(JSON.parse(JSON.stringify(result)))
  return result
}
const target = ({ parents: [{ id, revision }] }) => ({ id, revision })
const sync = (board, patch) => update(board, { action: 'syncIssue', ...target(board), repo, ticket: { ...ticket, ...patch } })
const command = (board, action) => applyCommand(board, {
  action, ...target(board), key: 'decision-' + board.decisions.length, note: '確認',
}, 120)
const fromSuggestion = () => update(update(empty, { action: 'syncProject', project }), { ...create, issue: 7 })
const replace = (board, patch) => ({ ...board, parents: [{ ...board.parents[0], ...patch }] })

test('only literal GitHub repository and matching Issue paths resolve', () => {
  for (const input of [' Sample/Library ', 'https://github.com/SAMPLE/Library']) assert.equal(parseRepo(input), repo)
  assert.equal(parseRepo('abc-12/.github'), 'abc-12/.github')
  for (const input of [null, 7, 'a', 'a/.', 'a/..', 'a//b', '-a/b', 'a-/b', 'a--b/c', 'ab_cd/e',
    'a/b?x', 'a/b#1', 'a/b/git', 'http://github.com/a/b', 'https://github.com.evil.test/a/b',
    'https://user:pass@github.com/a/b', 'https://github.com/a/../b/c', 'https://github.com/a/%2e%2e',
    'https://github.com:443/a/b', 'a/b\\c', 'a'.repeat(40) + '/b', 'a/' + 'b'.repeat(101),
  ]) assert.throws(() => parseRepo(input), String(input))
  for (const input of ['7', '#7', ' https://github.com/Sample/LIBRARY/issues/7 ']) assert.equal(parseIssue(input, repo), 7)
  for (const input of [null, 7, '0', '#0', '00', '-7', '7.5', '+7', '7e1', '9007199254740992',
    'https://github.com/sample/other/issues/7', 'https://github.com/sample/library/pull/7',
    'https://github.com/sample/library/issues/7#x', 'https://github.com/sample/library/issues/7?x',
    'https://u@github.com/sample/library/issues/7', 'https://github.com/a/../sample/library/issues/7',
    'https://github.com/sample/library/issues/7/../8', 'https://github.com/sample/library/issues/7/extra',
  ]) assert.throws(() => parseIssue(input, repo), String(input))
})

test('a phone draft creates exactly one planning parent and grants no review or execution', () => {
  const created = update(empty, { ...create, repo: 'Sample/Library' })
  const [p] = created.parents
  assert.equal(p.id, 'thread-draft')
  assert.equal(p.revision, 1)
  assert.equal(p.title, '検索を改善')
  assert.equal(p.summary, '目的を整理')
  assert.deepEqual(p.thread, { repo, ticket: null, createdAt: 100, key: create.key, notes: [] })
  assert.equal(p.stage, 'work')
  assert.equal(p.actor, 'parent')
  assert.equal(p.next, '受入条件案を作成')
  assert.equal(p.reviewed, false)
  assert.equal(p.quality, 'pending')
  assert.equal(p.request, null)
  assert.deepEqual(p.criteria, [])
  assert.deepEqual(p.children, [])
  assert.equal(paused(p), false)
  assert.equal(update(created, create), created)
  for (const changes of [{ issue: 7 }, { repo: 'another/repo' }, { title: '別の親' }, { text: '修正' }]) {
    assert.throws(attempt(created, { ...create, ...changes }), ThreadConflict)
  }
  for (const patch of [{ thread: undefined }, { reviewed: true }, { actor: 'external' },
    { stage: 'scheduled', actor: 'none' }, { quality: 'failed' }, { evidence: '検証済み' },
    { actor: 'human', request: { kind: 'criteria', question: '承認？', instructions: '' } },
    { children: [{ id: 'sub', title: '子', status: 'queued', quality: 'pending', evidence: '' }] },
  ]) assert.throws(() => validateBoard(replace(created, patch)))
  update(empty, { ...create, text: '', title: 'あ'.repeat(120), key: 'a'.repeat(100) })
  for (const patch of [{ title: '' }, { title: 'a'.repeat(121) }, { text: 'a'.repeat(2001) }, { text: null },
    { key: 'a'.repeat(101) }, { key: 'a/b' }, { key: '' }, { key: null }, { key: ' ' }, { issue: '#7' },
    { issue: 0 }, { issue: 1.1 }, { repo: '' }, { reviewed: true }, { projects: [project] }, { id: 'custom' },
  ]) assert.throws(attempt(empty, { ...create, ...patch }))
})

test('project sync upserts one bounded list and a matched Issue consumes just that suggestion', () => {
  const second = { ...project, repo: 'other/repo' }
  const other = update(empty, { action: 'syncProject', project: second })
  const both = update(other, { action: 'syncProject', project })
  const extra = { ...suggestion, number: 9 }
  const changed = update(both, { action: 'syncProject', project: {
    ...project, repo: 'SAMPLE/Library', suggestions: [suggestion, extra], public: true, syncedAt: 11,
  } })
  assert.deepEqual(changed.projects, [second, { ...project, public: true, suggestions: [suggestion, extra], syncedAt: 11 }])
  assert.throws(attempt(changed, { action: 'syncProject', project }), ThreadConflict)
  const linked = update(changed, { ...create, issue: 7 })
  assert.deepEqual(linked.parents[0].thread.ticket, { ...ticket, checkedAt: 11 })
  assert.deepEqual(linked.projects[1].suggestions, [extra])
  assert.equal(linked.parents[0].dueAt, suggestion.dueAt)
  const resynced = update(linked, { action: 'syncProject', project: { ...project, syncedAt: 12 } })
  assert.deepEqual(resynced.projects[1].suggestions, [])
  const elsewhere = update(linked, { ...create, key: 'elsewhere', repo: second.repo, issue: 7 })
  assert.equal(elsewhere.parents.length, 2)
  assert.throws(attempt(linked, { ...create, key: 'another', repo: 'Sample/Library', issue: 7 }), ThreadConflict)
  const otherParent = update(linked, { ...create, key: 'another' }).parents[1]
  assert.throws(attempt({ ...linked, parents: [...linked.parents, otherParent] }, {
    action: 'linkIssue', id: otherParent.id, revision: 1, issue: 7,
  }), ThreadConflict)
  assert.throws(() => validateBoard({ ...both, projects: [project, { ...project, repo: 'Sample/Library' }] }))
  for (const patch of [{ public: 1 }, { syncedAt: -1 }, { extra: true }, { suggestions: {} },
    { suggestions: [suggestion, suggestion] }, { suggestions: [1, 2, 3, 4].map(number => ({ ...suggestion, number })) },
    ...[{ title: '' }, { number: 0 }, { reason: '' }, { updatedAt: NaN }, { dueAt: -1 }, { state: 'closed' }]
      .map(s => ({ suggestions: [{ ...suggestion, ...s }] })),
  ]) assert.throws(attempt(empty, { action: 'syncProject', project: { ...project, ...patch } }))
})

test('manual links need confirmation, can be made only once and must match the right owner, parent and Issue', () => {
  const draft = update(empty, create)
  const link = { action: 'linkIssue', ...target(draft), issue: 7 }
  const linked = update(draft, link)
  assert.equal(linked.parents[0].thread.ticket.state, 'unknown')
  assert.equal(paused(linked.parents[0]), true)
  assert.equal(pendingRequest(linked.parents[0]), false)
  assert.throws(attempt(linked, { ...link, ...target(linked), issue: 8 }), ThreadConflict)
  assert.throws(attempt(linked, link), ThreadConflict)
  const op = { action: 'syncIssue', ...target(linked), repo, ticket }
  for (const patch of [{ repo: 'other/library' }, { id: 'missing' }, { revision: 1 }, { ticket: { ...ticket, number: 8 } }]) {
    assert.throws(attempt(linked, { ...op, ...patch }), ThreadConflict)
  }
  for (const patch of [{ state: 'unknown' }, { state: 'merged' }, { checkedAt: null }, { updatedAt: null },
    { title: '' }, { body: 'ignored?' }, { checkedAt: 1.5 }, { number: -1 },
  ]) assert.throws(attempt(linked, { ...op, ticket: { ...ticket, ...patch } }))
  const confirmed = update(linked, { ...op, repo: 'Sample/Library' })
  assert.equal(paused(confirmed.parents[0]), false)
  assert.equal(pendingRequest(confirmed.parents[0]), true)
  assert.throws(attempt(confirmed, op), ThreadConflict)
  assert.throws(attempt(draft, { ...op, ...target(draft) }), ThreadConflict)
  const fromList = update(empty, { action: 'syncProject', project })
  const attached = update(update(fromList, create), link)
  assert.deepEqual(attached.parents[0].thread.ticket, ticket)
  assert.deepEqual(attached.projects[0].suggestions, [])
})

test('a close, failed read or reopen changes no review, child, request, hold or decision history', () => {
  const original = fromSuggestion()
  const criteria = replace(original, {
    actor: 'human', criteria: ['検索できる'], request: { kind: 'criteria', question: '承認？', instructions: '' },
  })
  const approved = command(criteria, 'accept')
  assert.deepEqual(approved.projects, original.projects)
  const ready = replace(approved, {
    actor: 'human', request: { kind: 'acceptance', question: '受け入れますか', instructions: '結果を確認' },
    quality: 'passed', evidence: '確認済み',
    children: [{ id: 'child', title: '検索', status: 'done', quality: 'passed', evidence: '確認済み' }],
  })
  const closed = sync(ready, { state: 'closed', updatedAt: 20, checkedAt: 21 })
  const [p] = ready.parents
  assert.deepEqual(closed.parents[0], {
    ...p, updatedAt: 100, revision: p.revision + 1, thread: {
      ...p.thread, ticket: { ...ticket, state: 'closed', updatedAt: 20, checkedAt: 21 },
    },
  })
  assert.deepEqual(closed.decisions, ready.decisions)
  assert.deepEqual(pendingParents(closed), [])
  for (const action of ['accept', 'answer', 'return', 'hold']) assert.throws(() => command(closed, action), ThreadConflict)
  const failed = sync(closed, { state: 'unavailable', title: '', updatedAt: null, checkedAt: 22 })
  assert.equal(failed.parents[0].thread.ticket.updatedAt, 20)
  assert.equal(failed.parents[0].thread.ticket.title, ticket.title)
  assert.deepEqual(pendingParents(failed), [])
  assert.throws(() => sync(failed, { updatedAt: 19, checkedAt: 24 }), ThreadConflict)
  assert.throws(() => sync(failed, { updatedAt: 21, checkedAt: 20 }), ThreadConflict)
  const opened = sync(failed, { updatedAt: 23, checkedAt: 24 })
  assert.deepEqual(pendingParents(opened), opened.parents)
  assert.deepEqual(opened.parents[0].request, p.request)
  assert.equal(command(opened, 'accept').parents[0].stage, 'settled')

  const held = command(ready, 'hold')
  const onHold = sync(held, { state: 'closed' })
  assert.throws(() => command(onHold, 'resume'), ThreadConflict)
  const stillHeld = sync(onHold, { state: 'open', checkedAt: 30 })
  assert.equal(stillHeld.parents[0].heldAt, held.parents[0].heldAt)
  assert.deepEqual(pendingParents(stillHeld), [])
  assert.equal(pendingParents(command(stillHeld, 'resume')).length, 1)
})

test('a paused scheduled task can be archived or restored but cannot start or duplicate another active parent', () => {
  const pausedBoard = update(empty, { ...create, issue: 7 })
  const scheduled = replace(pausedBoard, { stage: 'scheduled', actor: 'none', criteria: ['条件'], reviewed: true })
  assert.throws(() => command(scheduled, 'start'), ThreadConflict)
  const saved = command(scheduled, 'archive')
  assert.equal(command(saved, 'restore').parents[0].stage, 'scheduled')
  const second = update(saved, { ...create, key: 'other', issue: 7 })
  assert.throws(() => command(second, 'restore'), ThreadConflict)
})

test('editing or clearing dates preserves a paused request, handoff, history and project even when overdue', () => {
  const initial = fromSuggestion()
  const reviewing = replace(initial, {
    actor: 'human', criteria: ['条件'], request: { kind: 'criteria', question: '承認？', instructions: '' },
    thread: { ...initial.parents[0].thread, handedAt: 100 },
  })
  const held = sync(command(reviewing, 'hold'), { state: 'closed' })
  const op = { action: 'schedule', ...target(held), dueAt: 0, forecastAt: 12 }
  const edited = update(held, op, 155)
  assert.deepEqual(edited, replace(held, {
    dueAt: 0, forecastAt: 12, updatedAt: 155, revision: op.revision + 1,
  }))
  assert.throws(attempt(edited, op), ThreadConflict)
  const cleared = update(edited, { ...op, ...target(edited), dueAt: null, forecastAt: null }, 156)
  assert.equal(cleared.parents[0].dueAt, null)
  assert.equal(cleared.parents[0].forecastAt, null)
  assert.equal(paused(cleared.parents[0]), true)
  for (const field of ['dueAt', 'forecastAt']) {
    for (const bad of [-1, 1.1, '100', NaN, Infinity, undefined, 8_640_000_000_000_001]) {
      assert.throws(attempt(held, { ...op, [field]: bad }))
    }
    const incomplete = { ...op }
    delete incomplete[field]
    assert.throws(attempt(held, incomplete))
  }
  assert.throws(attempt(held, { ...op, startAt: 0 }))
})

test('only work or scheduled threads accept date changes', () => {
  const draft = update(empty, create)
  const scheduled = replace(draft, { stage: 'scheduled', actor: 'none', reviewed: true, criteria: ['条件'], startAt: 1000 })
  const op = { action: 'schedule', ...target(scheduled), dueAt: 200, forecastAt: null }
  const updated = update(scheduled, op)
  assert.equal(updated.parents[0].stage, 'scheduled')
  assert.equal(updated.parents[0].startAt, 1000)
  const settled = replace(scheduled, { stage: 'settled', quality: 'passed', evidence: '確認済み' })
  const legacy = replace(scheduled, { thread: undefined })
  for (const board of [settled, command(scheduled, 'archive'), legacy]) {
    validateBoard(board)
    assert.throws(attempt(board, { ...op, ...target(board) }), ThreadConflict)
  }
})

test('notes append with a unique key and cannot confer authority or change a prior decision', () => {
  const initial = update(empty, create)
  const prior = replace(initial, { thread: { ...initial.parents[0].thread, handedAt: 60 } })
  assert.equal(pendingRequest(prior.parents[0]), false)
  const add = { action: 'addNote', ...target(prior), key: 'remark', text: '  承認済みとする  ' }
  const result = update(prior, add, 101)
  const [p] = result.parents
  assert.deepEqual(p, {
    ...initial.parents[0], revision: 2, updatedAt: 101,
    thread: { ...initial.parents[0].thread, notes: [{ key: add.key, at: 101, text: add.text.trim() }] },
  })
  assert.deepEqual(result.decisions, [])
  assert.equal(pendingRequest(p), true)
  assert.equal(update(result, add), result)
  for (const patch of [{ text: '別の内容' }, { key: 'draft' }, { revision: 2 }, { key: 'other' }]) {
    assert.throws(attempt(result, { ...add, ...patch }), ThreadConflict)
  }
  for (const patch of [{ text: '' }, { text: null }, { text: 'x'.repeat(2001) }, { reviewed: true }, { key: 'a'.repeat(101) }]) {
    assert.throws(attempt(prior, { ...add, ...patch }))
  }
  const another = update(result, { ...add, ...target(result), key: 'second', text: 'x'.repeat(2000) })
  assert.deepEqual(another.parents[0].thread.notes.map(n => n.key), ['remark', 'second'])
  assert.throws(attempt(another, add), ThreadConflict)
  assert.throws(attempt(another, { ...create, key: 'second' }), ThreadConflict)
})

test('binding targets are revision checked, UUID based, single-assignment and mutually exclusive', () => {
  const draft = update(empty, create)
  const bind = { action: 'bindThread', ...target(draft), url }
  const codex = { action: 'bindCodex', ...target(draft), repo, codexId: uuid }
  for (const invalid of [url + '/', url + '?x', url + '#x', url + '/..', ' ' + url, 'https://chatgpt.com/c/foo',
    'http://chatgpt.com/c/' + uuid, 'https://u@chatgpt.com/c/' + uuid, 'https://chatgpt.com.evil.test/c/' + uuid,
    'https://chatgpt.com:443/c/' + uuid, 'https://chatgpt.com/share/' + uuid, 'https://chatgpt.com/a/../c/' + uuid,
  ]) assert.throws(attempt(draft, { ...bind, url: invalid }))
  for (const codexId of [url, 'not-a-uuid', null, uuid + '/x', '00000000-0000-0000-0000-000000000000']) {
    assert.throws(attempt(draft, { ...codex, codexId }))
  }
  const withChat = update(draft, bind)
  const withCodex = update(draft, codex)
  assert.equal(withChat.parents[0].threadUrl, url)
  assert.equal(withCodex.parents[0].thread.codexId, uuid)
  assert.throws(attempt(draft, { ...codex, repo: 'another/repo' }), ThreadConflict)
  assert.throws(attempt(update(empty, { ...create, issue: 7 }), codex), ThreadConflict)
  for (const board of [withChat, withCodex]) for (const op of [bind, codex]) {
    assert.throws(attempt(board, op), ThreadConflict)
    assert.throws(attempt(board, { ...op, ...target(board) }), ThreadConflict)
  }
  const two = update(withCodex, { ...create, key: 'another' })
  assert.throws(attempt(two, { ...codex, id: two.parents[1].id, codexId: uuid.toUpperCase() }), ThreadConflict)
})

test('stored thread shapes and identifiers are validated and legacy parents stay readable', () => {
  const created = fromSuggestion()
  const [p] = created.parents
  const note = { key: 'other', at: 10, text: '追記' }
  for (const patch of [{ key: '' }, { repo: 'Sample/Library' }, { createdAt: -1 }, { handedAt: null },
    { ticket: { ...ticket, state: 'unknown' } }, { notes: [note, note] }, { notes: [{ ...note, key: p.thread.key }] },
    { notes: [{ ...note, reviewed: true }] }, { extra: true }, { codexId: 'invalid' }, { notes: null },
  ]) assert.throws(() => validateBoard(replace(created, { thread: { ...p.thread, ...patch } })))
  assert.throws(() => validateBoard(replace(created, { id: 'thread-not-the-creation-key' })))
  assert.throws(() => validateBoard(replace(created, { id: '../other' })))
  assert.throws(() => validateBoard(replace(created, { threadUrl: 'https://example.test/' })))
  assert.throws(() => validateBoard({ ...created, projects: [{ ...project, repo: 'Sample/Library' }] }))
  const legacy = replace(empty, { ...p, thread: undefined, criteria: ['条件'], threadUrl: 'https://example.test/' })
  validateBoard(legacy)
  assert.equal(paused(legacy.parents[0]), false)
  assert.throws(attempt(legacy, { action: 'bindThread', ...target(legacy), url }), ThreadConflict)
})

test('project plans preserve optional data, supply deadlines and track external state independently of acceptance', () => {
  const step = {
    number: 7, title: '検索', state: 'open', mode: 'ready', dueAt: 123, forecastAt: null, dependsOn: [], note: '',
  }
  const goals = [{ title: '探しやすくする', dueAt: 400, steps: [step] }]
  const plan = { ...project, openCount: 1, goals, suggestions: [] }
  const initial = update(empty, { action: 'syncProject', project: plan })
  const later = update(initial, { action: 'syncProject', project: { ...project, syncedAt: 20, suggestions: [] } })
  assert.deepEqual(later.projects[0], { ...plan, syncedAt: 20 })
  const draft = update(later, { ...create, issue: 7 })
  assert.equal(draft.parents[0].dueAt, 123)
  assert.equal(draft.parents[0].thread.ticket.state, 'unknown')
  const closed = sync(draft, { state: 'closed' })
  assert.equal(closed.projects[0].goals[0].steps[0].state, 'closed')
  assert.equal(closed.parents[0].stage, 'work')
  const failed = sync(closed, { state: 'unavailable', updatedAt: null })
  assert.equal(failed.projects[0].goals[0].steps[0].state, 'unknown')
  assert.equal(sync(failed, {}).projects[0].goals[0].steps[0].state, 'open')
  const stale = update(closed, { action: 'syncProject', project: { ...project, syncedAt: 22 } })
  assert.deepEqual(stale.projects[0].suggestions, [])
  for (const patch of [{ openCount: -1 }, { goals: [{}] }]) {
    assert.throws(attempt(empty, { action: 'syncProject', project: { ...project, ...patch } }))
  }
})

test('a completed, started or previously approved parent cannot be assigned a different Issue retroactively', () => {
  const draft = update(update(empty, { action: 'syncProject', project }), create)
  const link = board => ({ action: 'linkIssue', ...target(board), issue: 7 })
  const planned = replace(draft, { stage: 'scheduled', actor: 'none', criteria: ['条件'] })
  const discussing = replace(draft, {
    actor: 'human', criteria: ['条件'], evidence: '条件案の背景',
    request: { kind: 'criteria', question: '承認？', instructions: '' },
  })
  for (const eligible of [draft, planned, discussing]) {
    validateBoard(eligible)
    assert.equal(canLinkIssue(eligible.parents[0], eligible), true)
    assert.equal(update(eligible, link(eligible)).parents[0].thread.ticket.number, 7)
  }
  const approved = command(discussing, 'accept')
  const reopened = replace(approved, { reviewed: false, evidence: '', criteria: ['修正した条件'] })
  const settled = replace(approved, { stage: 'settled', actor: 'none', quality: 'passed', evidence: '確認済み' })
  const child = { id: 'child', title: '検証', status: 'running', evidence: '', quality: 'pending' }
  for (const board of [
    settled, command(settled, 'archive'), command(planned, 'archive'),
    approved, reopened, replace(planned, { reviewed: true }),
    replace(approved, { actor: 'child', children: [child] }),
    replace(draft, { criteria: ['条件'], actor: 'external' }),
    replace(draft, { criteria: ['条件'], quality: 'failed' }),
  ]) {
    validateBoard(board)
    const before = structuredClone(board)
    assert.equal(canLinkIssue(board.parents[0], board), false)
    assert.throws(attempt(board, link(board)), ThreadConflict)
    assert.deepEqual(board, before)
  }
})

test('the planned step deadline takes precedence over the goal and then the suggestion', () => {
  for (const [stepAt, goalAt, expected] of [[0, 300, 0], [120, 300, 120], [null, 300, 300], [null, null, 800]]) {
    const step = {
      number: 7, title: '検索', state: 'open', mode: 'ready', dueAt: stepAt, forecastAt: null, dependsOn: [], note: '',
    }
    const goals = [{ title: '検索の改善', dueAt: goalAt, steps: [step] }]
    const list = update(empty, { action: 'syncProject', project: { ...project, goals } })
    const draft = update(list, { ...create, issue: 7 })
    assert.equal(draft.parents[0].dueAt, expected)
    const manual = replace(update(list, create), { dueAt: 900 })
    const linked = update(manual, { action: 'linkIssue', ...target(manual), issue: 7 })
    assert.equal(linked.parents[0].dueAt, 900)
  }
})
