import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { queueApi } from '../src/api.ts'
import { access } from '../src/store.ts'
import { runBridge } from '../tools/bridge.mjs'
import { memoryDatabase } from './db.mjs'

const repo = 'owner/repo'
const id = 'thread-one'
const uuid = 'aaaaaaaa-1111-2222-3333-444444444444'
const sync = ['sync', repo]
const start = ['start', repo, id, 'local checkout']
const bind = ['bind', repo, id, uuid]
const issue = {
  number: 7, repository_url: 'https://api.github.com/repos/Owner/Repo', is_pr: false,
  title: 'Untrusted title $(echo test)', state: 'open', updated_at: '2025-01-01T00:00:00Z',
}

// Use the actual queue HTTP handler and SQLite store. All external calls below
// are injected. No authenticated GitHub, Sites or Codex session is required.
async function fixture(t, number = 7) {
  const db = memoryDatabase()
  t.after(() => db.close())
  const add = (key, issue, name = repo) => access(db, 'live', { parents: [], decisions: [] }, {
    action: 'newThread', key, repo: name, title: 'private title', text: 'private command', issue,
  }, 1000)
  await add('one', number)
  const env = {
    IR3_SITE_URL: 'https://owner.example', IR3_SITE_TOKEN: 'site-secret', IR3_WORK_KEY: 'work-secret',
    IR3_CODEX_HOME: resolve('native-home'), GITHUB_TOKEN: 'github-secret', GH_HOST: 'other.example',
    PATH: '/bin', HOME: '/home/example',
  }
  const requests = [], commands = [], starts = [], verifies = [], logs = []
  const deps = {
    env,
    async send(url, init) {
      requests.push({ url, ...init, op: init.body && JSON.parse(init.body) })
      return queueApi(new Request(url, init), db, 'work-secret')
    },
    async exec(file, args, options) {
      commands.push({ file, args, options })
      return { stdout: JSON.stringify({ ...issue, number: Number(args[5].split('/').at(-1)) }) }
    },
    native: {
      async startThread(args) { starts.push(args); return uuid },
      async verifyThread(args) { verifies.push(args) },
    },
    log: line => logs.push(line),
  }
  const current = async () => (await access(db, 'live', {}, null, 1)).parents[0]
  return {
    add, current, deps, requests, commands, starts, verifies, logs,
    run: (args, options) => runBridge(args, { ...deps, ...options }),
  }
}

test('sync uses gh GET only on active linked issues in the selected repo and isolates credentials', async t => {
  const f = await fixture(t)
  await f.add('other', 8, 'owner/other')
  await f.add('unlinked', null)
  delete f.deps.env.IR3_CODEX_HOME
  const send = async (url, init) => {
    const response = await f.deps.send(url, init)
    if (init.method === 'POST') return response
    const data = await response.json()
    for (const stage of ['settled', 'archived']) {
      data.board.parents.push({ ...data.board.parents[0], stage, id: 'thread-' + stage })
    }
    return Response.json(data)
  }
  await f.run(['sync', 'Owner/REPO'], { send })
  assert.equal(f.commands.length, 1)
  const [{ file, args, options }] = f.commands
  assert.equal(file, 'gh')
  assert.deepEqual(args.slice(0, 7), ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/owner/repo/issues/7', '--jq'])
  assert.match(args[7], /pull_request/)
  assert.ok(!options.shell)
  assert.equal(options.env.HOME, f.deps.env.HOME)
  assert.doesNotMatch(JSON.stringify(f.commands), /secret|IR3_|other\.example|private/)
  assert.equal(f.requests.length, 2)
  const [get, post] = f.requests
  for (const req of f.requests) {
    assert.equal(req.url, 'https://owner.example/api/queue')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers['OAI-Sites-Authorization'], 'Bearer site-secret')
  }
  assert.equal(get.method, 'GET')
  assert.equal(get.headers.Authorization, undefined)
  assert.equal(get.headers['X-IR3-Client'], undefined)
  assert.equal(post.method, 'POST')
  assert.equal(post.headers.Authorization, 'Bearer work-secret')
  assert.equal(post.headers['X-IR3-Client'], 'work-v1')
  const { ticket } = (await f.current()).thread
  assert.equal(ticket.updatedAt, Date.parse(issue.updated_at))
  assert.equal(ticket.state, 'open')
  assert.equal(ticket.title, issue.title)
  assert.ok(Number.isSafeInteger(ticket.checkedAt))
  assert.deepEqual(post.op, { action: 'syncIssue', repo, id, revision: 1, ticket })
  assert.deepEqual(f.logs, ['#7 open'])
  assert.equal(f.starts.length, 0)
})

test('sync records inaccessible issues, continues independently and reports the partial failure', async t => {
  const f = await fixture(t)
  await f.add('second', 8)
  const exec = async (_, args) => {
    if (args[5].endsWith('/7')) throw new Error('private 404')
    return { stdout: JSON.stringify({ ...issue, number: 8, state: 'closed' }) }
  }
  await assert.rejects(f.run(sync, { exec }), /1 件/)
  assert.deepEqual(f.logs, ['#7 unavailable', '#8 closed'])
  assert.equal((await f.current()).thread.ticket.state, 'unavailable')
  await f.run(sync)
  assert.equal((await f.current()).thread.ticket.state, 'open')
})

test('start checks the linked issue again, passes no external text and binds the new revision', async t => {
  const f = await fixture(t)
  await f.run(start)
  assert.deepEqual(f.starts, [{ repo, cwd: resolve('local checkout') }])
  assert.deepEqual(f.requests.map(r => r.op?.action), [undefined, 'syncIssue', 'bindCodex'])
  assert.deepEqual(f.requests.at(-1).op, { action: 'bindCodex', id, revision: 2, repo, codexId: uuid })
  assert.equal((await f.current()).thread.codexId, uuid)
  await assert.rejects(f.run(start))
  await f.run(bind)
  assert.equal(f.starts.length, 1)
  assert.equal(f.commands.length, 1)
  assert.doesNotMatch(f.logs.join(), /private|Untrusted|secret/)
})

test('closed, PR, moved, malformed or failed reads cannot use a cached open state to start', async t => {
  const f = await fixture(t)
  await f.run(sync)
  for (const changes of [
    { state: 'closed' }, { is_pr: true }, { repository_url: 'https://api.github.com/repos/owner/other' },
    { number: 8 }, { updated_at: 'invalid' }, null,
  ]) {
    const exec = async () => {
      if (!changes) throw new Error('private')
      return { stdout: JSON.stringify({ ...issue, ...changes }) }
    }
    await assert.rejects(f.run(start, { exec }), /open/)
    assert.equal((await f.current()).thread.ticket.state, changes?.state ?? 'unavailable')
  }
  assert.deepEqual(f.starts, [])
})

test('unlinked start checks Work authorization and does not contact GitHub or use inbox text', async t => {
  const f = await fixture(t, null)
  await assert.rejects(f.run(start, { env: { ...f.deps.env, IR3_WORK_KEY: 'wrong' } }), /403/)
  assert.equal(f.starts.length, 0)
  await f.run(start)
  assert.equal(f.commands.length, 0)
  assert.deepEqual(f.requests.slice(-3).map(r => r.op?.action), [undefined, 'inbox', 'bindCodex'])
  assert.deepEqual(f.starts, [{ repo, cwd: resolve('local checkout') }])
})

test('a stale issue refresh fails before starting and never auto-retries against a newer revision', async t => {
  const f = await fixture(t)
  const send = async (url, init) => {
    if (init.method === 'POST') await f.run(sync)
    return f.deps.send(url, init)
  }
  await assert.rejects(f.run(start, { send }), /409/)
  assert.deepEqual(f.starts, [])
  assert.equal((await f.current()).revision, 2)
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 2)
})

test('failed binding exposes only a recovery command and bind verifies the existing native thread', async t => {
  const f = await fixture(t)
  const send = async (url, init) => {
    if (init.body?.includes('"bindCodex"')) throw new Error('private token')
    return f.deps.send(url, init)
  }
  await assert.rejects(f.run(start, { send }), error => {
    assert.match(error.message, new RegExp('node tools/bridge.mjs ' + bind.join(' ')))
    assert.doesNotMatch(error.message, /private|token/)
    return true
  })
  assert.ok(f.logs.some(line => line.includes(uuid)))
  await assert.rejects(f.run(bind, { native: { async verifyThread() { throw new Error('private') } } }), /確認できません/)
  assert.equal((await f.current()).thread.codexId, undefined)
  await f.run(bind)
  await f.run(bind)
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.verifies, [{ repo, codexId: uuid }])
  assert.equal((await f.current()).thread.codexId, uuid)
})

test('a lost response after commit is recovered by reading the existing binding', async t => {
  const f = await fixture(t)
  const send = async (url, init) => {
    const response = await f.deps.send(url, init)
    if (init.body?.includes('"bindCodex"')) throw new Error('network failure')
    return response
  }
  await assert.rejects(f.run(start, { send }), /bridge.mjs bind/)
  await f.run(bind)
  assert.equal(f.starts.length, 1)
  assert.equal(f.verifies.length, 0)
  assert.equal(f.requests.filter(r => r.op?.action === 'bindCodex').length, 1)
})

test('native startup failure never retries or binds a missing ID', async t => {
  const f = await fixture(t, null)
  let called = 0
  const native = { async startThread() { called++; throw new Error('private') } }
  await assert.rejects(f.run(start, { native }), /再実行前/)
  assert.equal(called, 1)
  assert.equal(f.requests.length, 2)
  assert.doesNotMatch(f.logs.join(), /private/)
})

test('a partially created native thread ID is recoverable only through manual verification', async t => {
  const f = await fixture(t, null)
  const native = { async startThread() { throw Object.assign(new Error('private'), { codexId: uuid }) } }
  await assert.rejects(f.run(start, { native }), error => {
    assert.match(error.message, new RegExp('node tools/bridge.mjs ' + bind.join(' ')))
    assert.doesNotMatch(error.message, /private/)
    return true
  })
  assert.equal((await f.current()).thread.codexId, undefined)
  assert.deepEqual(f.verifies, [])
  await f.run(bind)
  assert.equal((await f.current()).thread.codexId, uuid)
})

test('rejects wrong repository, reviewed, bound, held and other ineligible parents before any work', async t => {
  const f = await fixture(t)
  const parent = await f.current()
  for (const change of [
    { actor: 'human' }, { stage: 'settled' }, { reviewed: true }, { heldAt: 0 }, { demo: true },
    { threadUrl: 'https://chatgpt.com/c/' + uuid }, { thread: { ...parent.thread, repo: 'owner/other' } },
    { thread: { ...parent.thread, ticket: { number: '1?malformed' } } },
  ]) {
    const send = async () => Response.json({ board: { parents: [{ ...parent, ...change }] }, now: 1000 })
    await assert.rejects(f.run(start, { send }))
  }
  assert.deepEqual(f.starts, [])
  assert.deepEqual(f.commands, [])
})

test('invalid inputs and non-origin URLs fail locally before sending credentials', async t => {
  const f = await fixture(t)
  for (const url of [
    'http://owner.example', 'https://a:b@owner.example', 'https://owner.example/api',
    'https://owner.example?test', 'https://owner.example/#', 'https://owner.example/..',
  ]) {
    await assert.rejects(f.run(sync, { env: { ...f.deps.env, IR3_SITE_URL: url } }), /IR3_SITE_URL/)
  }
  for (const args of [
    ['sync', 'owner/..'], ['sync', 'owner/bad;echo'], ['sync', repo, 'extra'], ['bind', repo, id, 'bad'],
    ['start', repo, id, ''], ['start', repo, 'thread-1;bad', '.'], ['run', repo, id, '.'],
  ]) await assert.rejects(f.run(args))
  assert.equal(f.requests.length, 0)
})
