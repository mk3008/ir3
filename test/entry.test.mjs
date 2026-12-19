import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { writeDraft } from '../src/useDraft.ts'
import { applyThreadUpdate } from '../src/threads.ts'

const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context)
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText
    return { shortCircuit: true, format: 'module', source }
  },
})
const { NewThread, ThreadTools, hasThreadDraft, submissionKey, threadPreview } = await import('../src/ThreadView.tsx')
hooks.deregister()

const repo = 'sample/notes'
const url = 'https://github.com/Sample/Notes/issues/42'
const unused = () => assert.fail('入力の復元だけでは送信しない')
const render = props => renderToStaticMarkup(createElement(NewThread, {
  repo: '', board: { projects: [], parents: [] }, busy: false, onThread: unused, onCancel: unused, ...props,
}))

test('one request, a custom title, or a validated Issue can each supply the title', () => {
  const body = ' \n\t\r\n  月次の集計を直す  \r\n詳細'
  assert.equal(threadPreview(repo, '', '', body).title, '月次の集計を直す')
  assert.equal(threadPreview(repo, '', '手入力', body).title, '手入力')
  assert.equal(threadPreview(repo, '', '手入力', '').valid, true)
  const fromURL = threadPreview('', url, '', '')
  assert.equal(fromURL.valid, true)
  assert.equal(fromURL.repo, repo)
  assert.equal(fromURL.number, 42)
  assert.equal(fromURL.title, 'Issue #42 の相談')
  assert.equal(threadPreview(repo, '#42', '', '').valid, true)
  assert.equal(threadPreview(repo, '42', '', '').valid, true)
  assert.equal(threadPreview(repo, '', '', ' \r\n ').valid, false)
  assert.equal(threadPreview('', '', '', body).valid, false)
  assert.equal(threadPreview('', '#42', '', body).valid, false)
})

test('invalid, ambiguous and mismatched destinations remain blocked', () => {
  for (const issue of [url + '?test', url + '#comment', url.replace('/issues/', '/pull/'),
    url.replace('Sample/', 'Sample/../'), url.replace('github.com', 'github.com.example')]) {
    assert.equal(threadPreview('', issue, '相談', '').valid, false, issue)
  }
  const mismatch = threadPreview('sample/other', url, '相談', '')
  assert.equal(mismatch.valid, false)
  assert.equal(mismatch.repo, 'sample/other')
  assert.match(mismatch.error, /選択したリポジトリ/)
  assert.equal(threadPreview('invalid', url, '相談', '').valid, false)
})

test('title truncation leaves the body untouched and keeps whole Unicode code points', () => {
  const prefix = 'あ'.repeat(119)
  const preview = threadPreview(repo, '', '', prefix + '🍵')
  assert.equal(preview.title, prefix)
  assert.equal(preview.valid, true)
  assert.equal(threadPreview(repo, '', prefix + '🍵', '').valid, false)
  assert.equal(threadPreview(repo, '', '', 'a'.repeat(2001)).valid, false)
})

test('a restored URL shows its repo, number and irreversible link before submission', t => {
  writeDraft('new:::issue', url)
  t.after(() => writeDraft('new:::issue', null))
  const html = render()
  assert.match(html, /sample\/notes#42.*保存後は変更できません.*未確認/)
  assert.match(html, /value="Issue #42 の相談"/)
  assert.doesNotMatch(html, /class="primary" disabled/)
  assert.match(render({ busy: true }), /class="primary" disabled/)
  assert.doesNotMatch(render({ repo }), /Issue #42/)
})

test('suggestion drafts are scoped by both repository and Issue', t => {
  const suggestion = { number: 42, title: '月次の集計' }
  writeDraft('new:sample/notes:42:text', '途中の依頼')
  t.after(() => writeDraft('new:sample/notes:42:text', null))
  assert.ok(hasThreadDraft(repo, suggestion))
  assert.match(render({ repo, suggestion }), /途中の依頼/)
  for (const props of [{ repo, suggestion: { ...suggestion, number: 43 } }, { repo: 'sample/docs', suggestion }]) {
    assert.equal(hasThreadDraft(props.repo, props.suggestion), false)
    assert.doesNotMatch(render(props), /途中の依頼/)
  }
})

test('secondary tools restore drafts only for the intended parent and keep a single handoff', t => {
  const thread = { repo, notes: [], ticket: null }
  const tools = (id, extra = {}, chat = '') => renderToStaticMarkup(createElement(ThreadTools, {
    p: { id, title: '相談', dueAt: null, forecastAt: null, stage: 'work', threadUrl: chat },
    thread: { ...thread, ...extra }, busy: false, onThread: unused, linkAllowed: true,
  }))
  const drafts = { 'note:p1:text': '追記の途中', 'issue:p1:body': '本文の途中', 'schedule:p1:null:null:due': '2026-09-08T09:00' }
  for (const [key, value] of Object.entries(drafts)) {
    writeDraft(key, value)
    t.after(() => writeDraft(key, null))
  }
  const first = tools('p1')
  const other = tools('p2')
  for (const value of Object.values(drafts)) {
    assert.ok(first.includes(value))
    assert.ok(!other.includes(value))
  }
  assert.match(first, /Work の会話を登録/)
  assert.doesNotMatch(first, /依頼文をコピー/)
  assert.doesNotMatch(tools('p1', {}, 'https://chatgpt.com/c/example'), /Work の会話を登録/)
  assert.match(tools('p1', { codexId: 'local-id' }), /Codex ID　local-id/)
  assert.doesNotMatch(tools('p1', { codexId: 'local-id' }), /Work の会話を登録/)
})

test('auto-select a single repo and preserve an explicit mismatch instead of silently changing it', t => {
  const board = { projects: [{ repo }], parents: [] }
  writeDraft('new:::text', '集計の相談')
  writeDraft('new:::issue', 'https://github.com/sample/other/issues/1')
  t.after(() => {
    writeDraft('new:::text', null)
    writeDraft('new:::issue', null)
  })
  assert.match(render({ board }), /sample\/other に変更.*class="primary" disabled/)
  writeDraft('new:::issue', null)
  assert.doesNotMatch(render({ board }), /class="primary" disabled/)
  board.projects.push({ repo: 'sample/other' })
  assert.match(render({ board }), /class="primary" disabled/)
})

test('a reopened unchanged draft uses the original key after an unconfirmed submission', t => {
  const scope = 'new:sample/notes:'
  t.after(() => writeDraft(scope + ':submission', null))
  const fields = { repo, title: '集計の相談', text: '集計の相談', issue: null }
  const send = board => applyThreadUpdate(board, {
    action: 'newThread', ...fields, key: submissionKey(scope, fields),
  }, 1)
  const saved = send({ parents: [], decisions: [] })
  assert.equal(send(saved).parents.length, 1)
  assert.notEqual(submissionKey(scope, { ...fields, title: '変更後' }), saved.parents[0].thread.key)
})
