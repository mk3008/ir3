import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePlan, planRows, candidates } from '../src/plan.ts'

const step = (number, dependsOn = []) => ({
  number, title: '原稿 ' + number, dependsOn, mode: 'ready', state: 'open',
  dueAt: null, forecastAt: null, note: '',
})
function setup() {
  const steps = [step(1),step(2, [1]),step(3)]
  const goal = { title: '入稿', dueAt: 500, steps }
  const project = {
    repo: 'reader/book', public: false, syncedAt: 100, goals: [goal], openCount: 40,
    suggestions: steps.map(s => ({ number:s.number, title:s.title, dueAt:null, reason:'入稿の準備', updatedAt:50 })),
  }
  return { project, steps, board: { parents: [], decisions: [], projects: [project] } }
}
function parent(repo='reader/book') {
  return { stage:'work', actor:'child', heldAt:null, updatedAt:100, dueAt:300, forecastAt:230,
    thread:{ repo, ticket:{ number:1, state:'open' } } }
}

test('only ready, unlinked candidates are offered in effective deadline order', () => {
  const {project,steps,board} = setup()
  steps[2].dueAt = 200
  board.parents.push(parent('another/book'))
  assert.deepEqual(candidates(board,project,100).map(s => [s.number,s.dueAt]), [[3,200],[1,500]])
  steps[2].mode = 'active'
  steps[0].state = 'unknown'
  assert.deepEqual(candidates(board,project,100), [])
  assert.equal(project.suggestions[0].dueAt,null)
})
test('external closure and archived plans do not certify completion or unblock dependents', () => {
  const {project,board} = setup()
  const p = parent()
  board.parents.push(p)
  p.thread.ticket.state = 'closed'
  const read = () => planRows(board,project,100)[0]
  assert.deepEqual(read().steps.map(s => s.label), ['終了を確認','前提待ち','着手候補'])
  assert.equal(read().health,'要注意')
  assert.equal(read().done,0)
  p.stage = 'archived'
  p.archivedFrom = 'scheduled'
  assert.equal(read().steps[1].ready,false)
  p.archivedFrom = 'settled'
  assert.equal(read().done,1)
  assert.equal(read().steps[1].ready,true)
  assert.deepEqual(candidates(board,project,100).map(s => s.number), [2,3])
})
test('unknown forecasts do not imply slack, near or missed estimates and goals surface risk', () => {
  const {project,board,steps} = setup()
  const p = parent()
  board.parents.push(p)
  const read = (t=100) => planRows(board,project,t)[0]
  assert.equal(read().health,'見通し不明')
  assert.equal(read().steps[0].dueAt,300)
  assert.equal(read().steps[0].forecastAt,230)
  steps[1].forecastAt = 410
  steps[2].forecastAt = 430
  assert.equal(read().health,'余裕あり')
  p.actor = 'external'
  assert.equal(read().health,'見通し不明')
  assert.equal(read().steps[0].label,'外部待ち')
  p.actor = 'child'
  assert.equal(read(231).health,'要注意')
  p.forecastAt = 300
  assert.equal(read().health,'要注意')
  assert.equal(read(301).health,'期限超過')
  p.dueAt = 600
  p.forecastAt = 510
  assert.equal(read().health,'要注意')
  assert.equal(read(501).health,'期限超過')
})
test('reject ambiguous issue ids, missing prerequisites and cycles across goals', () => {
  const {project,steps} = setup()
  validatePlan(project)
  project.goals.push({title:'増刷', dueAt:null, steps:[step(1)]})
  assert.throws(() => validatePlan(project))
  project.goals[1].steps = [step(5,[2])]
  steps[0].dependsOn = [4]
  assert.throws(() => validatePlan(project))
  steps[0].dependsOn = [5]
  assert.throws(() => validatePlan(project))
})
test('notes on completed history cannot displace an active thread or unlock a dependent', () => {
  const {project,board} = setup()
  const done = {...parent(),stage:'settled', updatedAt:120}
  const active = parent()
  active.thread.ticket.state = 'unknown'
  for (const parents of [[active,done],[done,active]]) {
    board.parents = parents
    const {steps} = planRows(board,project,130)[0]
    assert.equal(steps[0].label, '状態未確認')
    assert.equal(steps[1].ready,false)
  }
})
