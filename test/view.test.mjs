import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { examples } from '../src/examples.ts'
import { pendingParents } from '../src/queue.ts'
import { access } from '../src/store.ts'
import { memoryDatabase } from './db.mjs'

// Node strips types from .ts by default. Only JSX needs transformation.
const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText
    return { shortCircuit: true, format: 'module', source }
  },
})
const { QueueView } = await import('../src/QueueView.tsx')
hooks.deregister()

const now = Date.UTC(2026, 0, 1)
function render(board) {
  return renderToStaticMarkup(createElement(QueueView, {
    board, mode: 'demo', now, error: '', notice: '', busy: false,
  }))
}

test('only the next human request is rendered, including after interruption and re-entry', async t => {
  const db = memoryDatabase()
  t.after(db.close)
  const seed = examples(now)
  const [first, second, third] = pendingParents(seed)
  const run = update => access(db, 'demo', seed, update, now)
  async function decide(p, action, note = '') {
    return run({ action: 'decide', command: { id: p.id, revision: p.revision, action, note, key: action } })
  }
  function visible(board, expected) {
    const html = render(board)
    for (const parent of seed.parents) assert.equal(html.includes(parent.title), parent.id === expected?.id)
    return html
  }
  assert.match(visible(await run(null), first), /回答を保存/)
  await decide(first, 'hold')
  const restored = await run(null)
  assert.match(visible(restored, second), /受け入れて完了/)
  const resumed = await decide(restored.parents.find(p => p.id === first.id), 'resume')
  visible(resumed, first)
  visible(await decide(pendingParents(resumed)[0], 'answer', '入力順'), second)
  visible(await decide(second, 'return', '表示を見直す'), third)
  assert.match(visible(await run(null), third), /条件を承認/)
  await decide(third, 'accept')
  visible(await run(null), null)
})

test('parent and child copy are rendered as text', () => {
  const board = examples(now)
  const p = pendingParents(board)[0]
  p.title = '<em>表示名</em>'
  p.children[0].title = '<b>作業名</b>'
  const html = render(board)
  assert.ok(html.includes('&lt;em&gt;表示名&lt;/em&gt;'))
  assert.ok(html.includes('&lt;b&gt;作業名&lt;/b&gt;'))
})

test('the conditions precede approval, and bookkeeping is below the decision', () => {
  const seed = examples(now)
  const p = seed.parents.find(row => row.request?.kind === 'criteria')
  const html = render({parents:[p], decisions:[]})
  const positions = [p.request.question,...p.criteria,'条件を承認','親の品質確認','日程の詳細'].map(t=>html.indexOf(t))
  assert.ok(positions.every(pos=>pos>=0))
  assert.deepEqual(positions,[...positions].sort((a,b)=>a-b))
  for(const line of p.criteria) assert.equal(html.split(line).length,2)
})
test('no automatic answer when opening an optional reply choice', () => {
  const html = render(examples(now))
  assert.match(html,/回答の候補/)
  assert.match(html,/aria-pressed="false">追加した順/)
  assert.match(html,/disabled=""[^>]*>回答を保存/)
})
