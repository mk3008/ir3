import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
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
const { ProjectPlan } = await import('../src/ProjectPlan.tsx')
hooks.deregister()

function setup() {
  const repo = 'sample/notes'
  const steps = [1, 2, 3].map(number => ({
    number, title: '見出し' + number, mode: 'ready', state: 'open',
    dependsOn: number === 2 ? [1] : [], note: '', forecastAt: null, dueAt: null,
  }))
  const project = {
    repo, syncedAt: 20, public: false, goals: [{ title: '公開', steps, dueAt: null }],
    suggestions: steps.map(({ number, title }) => ({ number, title, reason: '候補', dueAt: null, updatedAt: 10 })),
  }
  const parent = {
    id: 'thread-a', stage: 'work', actor: 'human', heldAt: null, request: { question: '原稿を確認' },
    thread: { repo, ticket: { number: 1, state: 'open' } },
  }
  const board = { projects: [{ ...project, repo: 'sample/docs', goals: [], suggestions: [] }, project], parents: [parent] }
  const unused = () => assert.fail('初期表示で操作を実行しない')
  const render = props => renderToStaticMarkup(createElement(ProjectPlan, {
    board, now: 100, onView: unused, onChoose: unused, onQuick: unused, ...props,
  }))
  return { render, project, steps }
}

test('a selected repo shows the linked decision and exactly one ready Issue once', () => {
  const { render, project } = setup()
  const html = render({ selection: project.repo })
  assert.match(html, /aria-pressed="false">sample\/docs/)
  assert.match(html, /aria-pressed="true">sample\/notes/)
  assert.match(html, /判断する.*原稿を確認/)
  assert.equal(html.match(/見出し3/g)?.length, 1)
  assert.match(html, /sample\/notes#3.*タイトルを編集.*相談を作る.*作業は開始しません/)
  assert.equal(html.match(/相談を作る/g)?.length, 1)
  assert.doesNotMatch(html, /下書きへ/)
  assert.doesNotMatch(render({ selection: 'sample/docs' }), /見出し|相談を作る/)
})

test('unknown or blocked Issues show prerequisites without a creation action', () => {
  const { render, project, steps } = setup()
  steps[2].state = 'unknown'
  const html = render({ selection: project.repo })
  assert.match(html, /前提待ち.*前提.*issues\/1/)
  assert.doesNotMatch(html, /相談を作る|下書きへ/)
})

test('busy, unsupported and overlong titles keep the creation guards', () => {
  const { render, project } = setup()
  const selection = project.repo
  assert.match(render({ selection, busy: true }), /disabled="">相談を作る/)
  const editable = html => {
    assert.match(html, /下書きへ/)
    assert.doesNotMatch(html, /相談を作る/)
  }
  editable(render({ selection, onQuick: undefined }))
  project.suggestions[2].title = 'あ'.repeat(121)
  editable(render({ selection }))
})

test('explicit selection survives reopening from a different repo deep link', t => {
  globalThis.window = { location: { search: '?repo=Sample%2FNotes' } }
  t.after(() => { delete globalThis.window })
  const { render } = setup()
  assert.match(render(), /見出し3/)
  assert.doesNotMatch(render({ selection: 'sample/docs' }), /見出し3/)
})

test('the earliest ready candidate stays actionable when its goal would have been folded', () => {
  const { render, project, steps } = setup()
  const extra = [4, 5, 6].map(number => ({
    title: '目標' + number, dueAt: null,
    steps: [{ ...steps[0], title: '工程' + number, mode: 'later', number }],
  }))
  project.goals.unshift(...extra)
  const html = render({ selection: project.repo })
  assert.match(html.split('<details')[0], /相談を作る/)
})

test('an unknown or malformed deep link never offers a different project for creation', t => {
  t.after(() => { delete globalThis.window })
  for (const query of ['?repo=sample/unlisted', '?repo=not-valid', '?repo=']) {
    globalThis.window = { location: { search: query } }
    const html = setup().render()
    assert.match(html, /role="alert"/)
    assert.doesNotMatch(html, /aria-pressed="true"|相談を作る/)
  }
})

test('an edited draft of the same Issue replaces quick create with resume', async t => {
  const { writeDraft } = await import('../src/useDraft.ts')
  const { render, project } = setup()
  const key = 'new:' + project.repo + ':3:title'
  writeDraft(key, '編集中の件名')
  t.after(() => writeDraft(key, null))
  const html = render({ selection: project.repo })
  assert.match(html, /下書きを続ける/)
  assert.doesNotMatch(html, /相談を作る/)
})
