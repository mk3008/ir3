import test from 'node:test'
import assert from 'node:assert/strict'
import { applyCommand, validateBoard } from '../src/queue.ts'
import { applyThreadUpdate } from '../src/threads.ts'
import { firstDecision, group, status } from '../src/focus.ts'
import { nextHandoff, needsWork, workPrompt, copyAndOpen } from '../src/handoff.ts'

function board() {
  let state = { parents: [], decisions: [] }
  for (const [key, repo] of [['a','sample/book'], ['b','sample/web']]) {
    state = applyThreadUpdate(state, {
      action:'newThread', key, repo, title:'非公開の書名', text:'未公開の本文', issue:8,
    }, 1)
    const parent = state.parents.at(-1)
    state = applyThreadUpdate(state, {action:'syncIssue', repo, id:parent.id,
      revision:parent.revision, ticket:{number:8, title:'非公開の Issue', state:'open', updatedAt:1, checkedAt:2}},2)
    Object.assign(state.parents.at(-1), {
      actor:'human', dueAt:100, criteria:['非公開の条件'],
      request:{kind:'criteria',question:'この条件で進めますか？',instructions:''},
    })
  }
  validateBoard(state)
  return state
}

function decide(b, p, action, at) {
  return applyCommand(b, {id:p.id,revision:p.revision,action,key:'decision-' + at,note:''},at)
}

test('same Issue number in two repositories never redirects an explicit choice to the head of the queue', () => {
  const b = board(), [first,second] = b.parents
  assert.equal(firstDecision(b,'').id,first.id)
  assert.equal(firstDecision(b,second.id).thread.repo,'sample/web')
  const changed = decide(b,second,'hold',3)
  assert.equal(firstDecision(changed,second.id),undefined)
  assert.equal(firstDecision(changed,'').id,first.id)
  assert.equal(group(changed.parents[1]),'held')
})
test('the same parent stays selected when an edit changes queue order', () => {
  const b = board(), [first,second] = b.parents
  const changed = applyThreadUpdate(b, {
    action:'addNote', id:first.id, revision:first.revision, key:'edited',text:'非公開の補足',
  },3)
  assert.equal(firstDecision(changed,'').id,second.id)
  assert.equal(firstDecision(changed,first.id).id,first.id)
})
test('a saved approval remains available across reloads until acknowledged and a closed Issue blocks delivery', () => {
  const b = board(), [first] = b.parents
  assert.equal(nextHandoff(b),undefined)
  const decided = decide(b,first,'accept',4)
  const p = nextHandoff(structuredClone(decided))
  assert.equal(p.id,first.id)
  assert.match(status(decided,p),/受け取り待ち/)
  const closed = applyThreadUpdate(decided,{
    action:'syncIssue',id:p.id,repo:p.thread.repo,revision:p.revision,
    ticket:{...p.thread.ticket, state:'closed', checkedAt:5, updatedAt:5},
  },5)
  assert.equal(nextHandoff(closed),undefined)
  assert.match(workPrompt(closed.parents[0],'https://owner.example'),/着手しない/)
  decided.decisions[0].receivedAt = 6
  assert.equal(nextHandoff(decided),undefined)
})
test('handoff uses only identifiers and respects a hold, another actor and the scheduled state', () => {
  const b = board()
  const p = b.parents[0]
  for (const patch of [{},{heldAt:2},{actor:'external'},{actor:'child'},{stage:'scheduled'}]) {
    const modified = {...p,...patch}
    assert.equal(needsWork(modified,[]),false)
    assert.match(workPrompt(modified,'https://owner.example'),/着手しない/)
  }
  const prompt = workPrompt(decide(b,p,'accept',3).parents[0],'https://owner.example')
  assert.match(prompt,/sample\/book/)
  assert.match(prompt,/thread-a/)
  assert.doesNotMatch(prompt,/非公開|未公開|この条件で/)
})
test('copy before opening Work, never navigate on clipboard failure and never put contents in the URL', async () => {
  const events = []
  const destination = 'https://chatgpt.com/'
  await assert.rejects(copyAndOpen('message',destination, async()=>{throw new Error('permission denied')},url=>events.push(url)))
  assert.deepEqual(events,[])
  await copyAndOpen('message',destination,async message=>{events.push(message)},url=>events.push(url))
  assert.deepEqual(events,['message',destination])
})
