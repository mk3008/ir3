import test from 'node:test'
import assert from 'node:assert/strict'
import { examples } from '../src/examples.ts'
import { applyCommand, validateBoard } from '../src/queue.ts'

test('questions accept legacy requests and one to six distinct suggestions of up to 80 UTF-16 units', () => {
  const board = examples(100)
  const { request } = board.parents[0]
  assert.deepEqual(request.choices, ['追加した順', '最後に読んだ順'])
  delete request.choices
  validateBoard(board)
  request.choices = ['A']
  validateBoard(board)
  request.choices = ['A', 'B', 'C', 'D', 'E', '📚'.repeat(40)]
  validateBoard(board)
})

test('rejects malformed suggestions and unknown request fields', () => {
  const board = examples(100)
  const { request } = board.parents[0]
  for (const choices of [
    null, 'A', {}, [], ['A', 'B', 'C', 'D', 'E', 'F', 'G'], ['A', 'A'], ['A', 1],
    [''], ['　'], [' A'], ['A\n'], ['📚'.repeat(40) + 'A'],
  ]) {
    request.choices = choices
    assert.throws(() => validateBoard(board), /回答候補/)
  }
  request.choices = ['A']
  request.autoAnswer = true
  assert.throws(() => validateBoard(board), /未定義/)
})

test('criteria and acceptance requests cannot supply choices', () => {
  for (const kind of ['criteria', 'acceptance']) {
    const board = examples(100)
    board.parents.find(p => p.request?.kind === kind).request.choices = ['A']
    assert.throws(() => validateBoard(board), /回答候補/)
  }
})

test('suggestions still require an explicit answer and allow free text', () => {
  const board = examples(100)
  const { id, revision, request } = board.parents[0]
  const command = { id, revision, key: 'answer', action: 'answer', note: '' }
  assert.throws(() => applyCommand(board, command, 101), /回答/)
  for (const note of [request.choices[0], '著者名の五十音順']) {
    const result = applyCommand(board, { ...command, note }, 101)
    validateBoard(result)
    assert.equal(result.decisions[0].note, note)
    assert.equal(result.decisions[0].prompt, request.question)
  }
})
