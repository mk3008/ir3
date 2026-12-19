import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startThread, verifyThread } from '../tools/codex-thread.mjs'

const id = '12345678-1234-7123-abcd-0123456789ab'
const origin = 'git@github.com:Example/Project.git'

function fixture(t, mode = 'ok', url = origin) {
  const dir = mkdtempSync(join(tmpdir(), 'ir3-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'project ; $x')
  const executable = join(dir, 'fake.mjs')
  const git = (...args) => execFileSync('git', args, {
    env: { HOME: dir, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
  })
  git('init', '-q', cwd)
  git('-C', cwd, 'remote', 'add', 'origin', url)
  writeFileSync(executable, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const mode = ${JSON.stringify(mode)}
const thread = { id: '${id}', gitInfo: { originUrl: '${origin}' }, ephemeral: false, turns: [] }
for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync('log', JSON.stringify({ ...JSON.parse(line), pid: process.pid, env: Object.keys(process.env) }) + '\\n')
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialized') continue
  if (mode === 'malformed') { console.log('{'); continue }
  if (mode === 'eof') process.exit(0)
  if (mode === 'unexpected') { console.log(JSON.stringify({ id: 88, result: {} })); continue }
  console.log(JSON.stringify({ method: 'status/changed' }))
  let result = {}
  if (method === 'thread/start') {
    if (mode === 'error') { console.log(JSON.stringify({ id, error: { message: 'private' } })); continue }
    thread.cwd = params.cwd
    if (mode === 'badId') thread.id = 'wrong'
    result = { thread, sandbox: { type: 'readOnly', networkAccess: mode === 'network' } }
  } else if (method === 'thread/name/set') {
    writeFileSync('saved', JSON.stringify(thread))
  } else if (method === 'thread/read') {
    result.thread = JSON.parse(readFileSync('saved'))
    if (mode === 'lost') result.thread.id = 'other'
    if (mode === 'active') result.thread.turns = [{}]
  }
  console.log(JSON.stringify({ id, result }))
}
`, { mode: 0o700 })
  return { repo: 'example/project', cwd, executable, home: join(dir, 'sessions') }
}

test('uses the verified git root, names the empty thread, then reads it from a fresh server', async t => {
  const options = fixture(t)
  const sub = join(options.cwd, 'nested')
  mkdirSync(sub)
  assert.equal(await startThread({ ...options, cwd: sub }), id)
  const log = readFileSync(join(options.home, 'log'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(log.map(x => x.method), [
    'initialize', 'initialized', 'thread/start', 'thread/name/set', 'initialize', 'initialized', 'thread/read',
  ])
  assert.notEqual(log[2].pid, log[6].pid)
  assert.equal(log[2].params.cwd, options.cwd)
  assert.equal(log[2].params.sandbox, 'read-only')
  assert.equal(log[2].params.approvalPolicy, 'never')
  assert.equal(log[2].params.ephemeral, false)
  assert.deepEqual(log[3].params, { threadId: id, name: 'IR3 example/project' })
  assert.deepEqual(log[6].params, { threadId: id, includeTurns: true })
  assert.ok(log.every(x => x.env.every(k => /^(PATH$|HOME$|CODEX_HOME$|GIT_CONFIG_)/.test(k))))
  await assert.rejects(verifyThread({ ...options, repo: 'example/different', codexId: id }), /照合/)
})

test('rejects missing checkout, untrusted origin, repo mismatch and unsuitable storage before spawning', async t => {
  const options = fixture(t)
  for (const repo of ['example/..', 'example/other', 'example/project;pwd']) {
    await assert.rejects(startThread({ ...options, repo }))
  }
  await assert.rejects(startThread({ ...options, cwd: '' }), /checkout/)
  await assert.rejects(startThread({ ...options, home: options.cwd }), /checkout/)
  await assert.rejects(startThread({ ...options, home: 'relative' }), /IR3_CODEX_HOME/)
  await assert.rejects(verifyThread({ ...options, codexId: 'bad' }), /Codex ID/)
  assert.equal(existsSync(options.home), false)
  for (const url of ['https://github.com.fake/example/project', 'https://github.com@example.com/example/project']) {
    const unsafe = fixture(t, 'ok', url)
    await assert.rejects(startThread(unsafe), /origin/)
    assert.equal(existsSync(unsafe.home), false)
  }
})

test('fails closed on malformed RPC, server exits, invalid IDs, unsafe or unverified threads', async t => {
  for (const mode of ['malformed', 'error', 'unexpected', 'eof', 'badId', 'network', 'lost', 'active']) {
    await assert.rejects(startThread(fixture(t, mode)), error => {
      assert.doesNotMatch(error.message, /private/)
      assert.equal(error.codexId, ['lost', 'active'].includes(mode) ? id : undefined)
      return true
    })
  }
  const options = fixture(t)
  await assert.rejects(startThread({ ...options, executable: join(options.cwd, 'missing') }))
})
