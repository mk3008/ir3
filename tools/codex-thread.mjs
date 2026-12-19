// Native local Codex sessions only. No model turn, login or Work conversation.
// Keep IR3_CODEX_HOME to resume with CODEX_HOME="$IR3_CODEX_HOME" codex resume <id>.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { parseRepo, validUuid } from '../src/threads.ts'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function matchesOrigin(origin, repo) {
  const match = typeof origin === 'string' &&
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(origin)
  return match && match[1].toLowerCase() === repo
}

// Never pass bridge credentials, Git overrides or user-level hooks to child processes.
function environment(home) {
  return {
    PATH: process.env.PATH, HOME: home, CODEX_HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: '/dev/null',
  }
}

function checkout(repo, cwd) {
  check(typeof cwd === 'string' && cwd.trim(), 'Git checkout が必要です')
  function git(...args) {
    try {
      return execFileSync('git', ['-C', resolve(cwd), ...args], {
        env: environment('/dev/null'), encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
      }).replace(/\n$/, '')
    } catch {
      throw new Error('Git checkout と origin を確認してください')
    }
  }
  const root = realpathSync(git('rev-parse', '--show-toplevel'))
  const url = git('config', '--local', '--no-includes', '--get-all', 'remote.origin.url')
  check(matchesOrigin(url, repo) && matchesOrigin(git('remote', 'get-url', '--all', 'origin'), repo),
    'origin が指定の GitHub リポジトリと一致しません')
  return root
}

function sessionHome(path, root) {
  check(typeof path === 'string' && isAbsolute(path), 'IR3_CODEX_HOME に専用ディレクトリの絶対パスが必要です')
  const home = existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path))
  check(home !== root && !home.startsWith(root + sep), 'IR3_CODEX_HOME は checkout の外に置いてください')
  if (!existsSync(home)) mkdirSync(home, { mode: 0o700 })
  return home
}

async function appServer(home, executable, run) {
  const child = spawn(executable, [
    'app-server', '--listen', 'stdio://', '-c', 'analytics.enabled=false',
    '-c', 'cli_auth_credentials_store="ephemeral"', '-c', 'sandbox_mode="read-only"',
    '--disable', 'hooks', '--disable', 'shell_snapshot', '--disable', 'plugins',
  ], { cwd: home, env: environment(home), stdio: ['pipe', 'pipe', 'ignore'], timeout: 30000, killSignal: 'SIGKILL' })
  const closed = new Promise(resolve => child.on('close', resolve))
  const stop = () => child.kill('SIGKILL')
  child.on('error', stop)
  child.stdin.on('error', stop)
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let sequence = 0
  const send = message => child.stdin.write(JSON.stringify(message) + '\n')
  async function request(method, params) {
    const id = ++sequence
    send({ id, method, params })
    while (true) {
      const { value, done } = await lines.next()
      check(!done, 'Codex app-server から応答がありません')
      let reply
      try { reply = JSON.parse(value) } catch { throw new Error('Codex app-server の応答が不正です') }
      if (reply?.method && reply.id === undefined) continue
      check(reply?.id === id && !reply.method && !reply.error && reply.result, `Codex ${method} に失敗しました`)
      return reply.result
    }
  }
  try {
    await request('initialize', { clientInfo: { name: 'ir3', title: 'IR3', version: '1' } })
    send({ method: 'initialized' })
    const result = await run(request)
    child.stdin.end()
    check(await closed === 0, 'Codex app-server が正常に終了しませんでした')
    return result
  } finally {
    stop()
    await closed
  }
}

function empty(thread) {
  return thread?.ephemeral === false && Array.isArray(thread.turns) && thread.turns.length === 0
}

// Reopen the store in another process. thread/start alone can return an ID
// and even a rollout path before Codex has persisted anything.
export async function verifyThread({ repo, codexId, home = process.env.IR3_CODEX_HOME, executable = 'codex', root }) {
  const expected = parseRepo(repo)
  check(validUuid(codexId), 'Codex ID が不正です')
  await appServer(sessionHome(home, root), executable, async request => {
    const { thread } = await request('thread/read', { threadId: codexId, includeTurns: true })
    check(empty(thread) && thread.id === codexId && matchesOrigin(thread.gitInfo?.originUrl, expected) &&
      (!root || thread.cwd === root), '保存済みの空の Codex スレッドを照合できません')
  })
}

export async function startThread({ repo, cwd, name, home = process.env.IR3_CODEX_HOME, executable = 'codex' }) {
  const expected = parseRepo(repo)
  const root = checkout(expected, cwd)
  const directory = sessionHome(home, root)
  let codexId
  try {
    await appServer(directory, executable, async request => {
      const { thread, sandbox } = await request('thread/start', {
        cwd: root, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false,
        config: { project_doc_max_bytes: 0, projects: { [root]: { trust_level: 'untrusted' } } },
      })
      check(empty(thread) && validUuid(thread.id) && thread.cwd === root &&
        sandbox?.type === 'readOnly' && sandbox.networkAccess === false, 'Codex スレッドの作成条件が一致しません')
      codexId = thread.id
      await request('thread/name/set', { threadId: codexId, name: name || `IR3 ${expected}` })
    })
    await verifyThread({ repo: expected, codexId, home: directory, executable, root })
    return codexId
  } catch (error) {
    if (codexId) error.codexId = codexId
    throw error
  }
}

if (import.meta.main) {
  const [, , repo, cwd] = process.argv
  try {
    console.log(await startThread({ repo, cwd }))
  } catch (error) {
    console.error(error.message, error.codexId || '')
    process.exitCode = 1
  }
}
