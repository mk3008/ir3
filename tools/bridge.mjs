import { execFile } from 'node:child_process'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseRepo, validUuid } from '../src/threads.ts'

const usage = [
  'node tools/bridge.mjs sync owner/name',
  'node tools/bridge.mjs start owner/name <parent-id> <checkout>',
  'node tools/bridge.mjs bind owner/name <parent-id> <codex-id>',
].join('\n')

// Only our own diagnostics are safe to print. Subprocess and HTTP errors may
// contain private issue text, headers, or arguments from the local machine.
class BridgeError extends Error {}

function queueClient(env, send) {
  const { IR3_SITE_URL: origin, IR3_SITE_TOKEN: token, IR3_WORK_KEY: key } = env
  if (!URL.canParse(origin) || new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) {
    throw new BridgeError('IR3_SITE_URL に本人限定の HTTPS オリジンを指定してください。末尾の / は不要です。')
  }
  if (![token, key].every(s => typeof s === 'string' && /^[!-~]+$/.test(s))) {
    throw new BridgeError('IR3_SITE_TOKEN と IR3_WORK_KEY を設定してください。')
  }
  return async op => {
    const headers = { 'OAI-Sites-Authorization': 'Bearer ' + token }
    if (op) {
      headers['Content-Type'] = 'application/json'
      headers['X-IR3-Client'] = 'work-v1'
      headers.Authorization = 'Bearer ' + key
    }
    const response = await send(origin + '/api/queue', {
      method: op ? 'POST' : 'GET', headers, body: JSON.stringify(op),
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    }).catch(() => { throw new BridgeError('IR3 への接続に失敗しました。') })
    if (!response.ok) throw new BridgeError('IR3 での処理に失敗しました。HTTP ' + response.status)
    const data = await response.json().catch(() => null)
    if (!Number.isSafeInteger(data?.now) ||
        !Array.isArray(op?.action === 'inbox' ? data.unread : data.board?.parents)) {
      throw new BridgeError('IR3 の応答を確認できませんでした。')
    }
    return data
  }
}

function ghEnv(env) {
  // Use gh's existing local login. No inherited tokens or debug/host overrides.
  const allowed = ['HOME', 'PATH', 'USERPROFILE', 'APPDATA', 'SystemRoot', 'GH_CONFIG_DIR',
    'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
  const result = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
  for (const key of allowed) if (env[key]) result[key] = env[key]
  return result
}

async function readIssue(exec, env, repo, number, checkedAt) {
  if (!Number.isSafeInteger(number) || number <= 0) throw new BridgeError('Issue 番号が不正です。')
  const unavailable = { number, title: '', state: 'unavailable', updatedAt: null, checkedAt }
  try {
    const { stdout } = await exec('gh', [
      'api', '--hostname', 'github.com', '--method', 'GET', `repos/${repo}/issues/${number}`,
      '--jq', '{number,title,state,updated_at,repository_url,is_pr:has("pull_request")}',
    ], { env: ghEnv(env), timeout: 30_000, windowsHide: true })
    const issue = JSON.parse(stdout)
    const updatedAt = Date.parse(issue.updated_at)
    if (issue.is_pr !== false || issue.number !== number ||
        issue.repository_url?.toLowerCase() !== 'https://api.github.com/repos/' + repo ||
        typeof issue.title !== 'string' || !issue.title.trim() ||
        !['open', 'closed'].includes(issue.state) || typeof issue.updated_at !== 'string' ||
        !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
      return unavailable
    }
    return { number, title: issue.title.trim(), state: issue.state, updatedAt, checkedAt }
  } catch (error) {
    if (error?.code === 'ENOENT') throw new BridgeError('GitHub CLI (gh) が見つかりません。')
    return unavailable
  }
}

function target(board, repo, id) {
  const p = board.parents.find(p => p.id === id)
  if (!p || p.demo || p.thread?.repo !== repo || !Number.isSafeInteger(p.revision) || p.revision < 0) {
    throw new BridgeError('指定のリポジトリに対象の親がありません。')
  }
  return p
}

function checkReady(p) {
  if (p.stage !== 'work' || p.actor !== 'parent' || p.reviewed !== false || p.request !== null ||
      p.heldAt !== null || p.threadUrl !== undefined || p.thread.codexId !== undefined) {
    throw new BridgeError('親の手番で、会話が未連携かつ受入条件が未レビューの親を選んでください。')
  }
}

function recover(repo, id, codexId) {
  return new BridgeError(`連携結果が不明です。start を繰り返さず、状態を確認して次を実行してください。\nnode tools/bridge.mjs bind ${repo} ${id} ${codexId}`)
}

export async function runBridge(args, {
  env = process.env, send = fetch, exec = promisify(execFile), native, log = console.log,
} = {}) {
  const [action, name, id, value] = args
  if (action === 'sync') {
    if (args.length !== 2) throw new BridgeError(usage)
  } else {
    if (!['start', 'bind'].includes(action) || args.length !== 4 || !/^thread-[\w.:-]{1,100}$/.test(id) ||
        !value.trim() || /[\x00-\x1f\x7f]/.test(value) || (action === 'bind' && !validUuid(value))) {
      throw new BridgeError(usage)
    }
    if (!isAbsolute(env.IR3_CODEX_HOME || '')) {
      throw new BridgeError('IR3_CODEX_HOME にチェックアウト外の専用ディレクトリの絶対パスを指定してください。')
    }
  }
  let repo
  try { repo = parseRepo(name) } catch { throw new BridgeError(usage) }
  const queue = queueClient(env, send)
  const { board, now } = await queue()

  async function sync(p, checkedAt) {
    const ticket = await readIssue(exec, env, repo, p.thread.ticket?.number, checkedAt)
    const saved = await queue({ action: 'syncIssue', repo, id: p.id, revision: p.revision, ticket })
    const updated = target(saved.board, repo, p.id)
    if (updated.revision !== p.revision + 1 || updated.thread.ticket?.number !== ticket.number ||
        updated.thread.ticket.state !== ticket.state) throw new BridgeError('Issue の同期を確認できませんでした。')
    log(`#${ticket.number} ${ticket.state}`)
    return { parent: updated, now: saved.now }
  }

  if (action === 'sync') {
    const linked = board.parents.filter(p => !p.demo && p.thread?.repo === repo && p.thread.ticket &&
      ['work', 'scheduled'].includes(p.stage))
    if (!linked.length) log('同期対象の Issue はありません。')
    let checkedAt = now
    let unavailable = 0
    for (const p of linked) {
      const saved = await sync(p, checkedAt)
      checkedAt = saved.now
      if (saved.parent.thread.ticket.state === 'unavailable') unavailable++
    }
    if (unavailable) throw new BridgeError(`${unavailable} 件の Issue を確認できませんでした。権限や PR 番号の指定を確認してください。`)
    return
  }

  let parent = target(board, repo, id)
  if (action === 'bind' && parent.thread.codexId === value.toLowerCase()) {
    log('指定の Codex ID は連携済みです。')
    return
  }
  checkReady(parent)
  if (parent.thread.ticket !== null) {
    parent = (await sync(parent, now)).parent
    checkReady(parent)
    if (parent.thread.ticket.state !== 'open') throw new BridgeError('Issue が open のときだけ連携できます。')
  } else if (action === 'start') {
    // Confirm the Work key before creating a native thread. Never acknowledge
    // or pass inbox contents, parent notes or GitHub text to the local CLI.
    await queue({ action: 'inbox' })
  }

  const { startThread, verifyThread } = native ?? await import('./codex-thread.mjs')
  let codexId = value.toLowerCase()
  if (action === 'start') {
    try {
      codexId = await startThread({ repo, cwd: resolve(value) })
      if (!validUuid(codexId)) throw new Error()
      codexId = codexId.toLowerCase()
    } catch (error) {
      if (validUuid(error?.codexId)) throw recover(repo, id, error.codexId)
      throw new BridgeError('Codex の作成結果を確認できません。再実行前に作成済みか確認し、ID があれば bind を使ってください。未作成なら Git の origin、IR3_CODEX_HOME、Codex CLI を確認してください。')
    }
    log('Codex ID ' + codexId)
  } else {
    try {
      await verifyThread({ repo, codexId })
    } catch {
      throw new BridgeError('指定のリポジトリで作成済みの空の Codex スレッドを確認できません。')
    }
  }
  try {
    const result = await queue({ action: 'bindCodex', repo, id, revision: parent.revision, codexId })
    if (target(result.board, repo, id).thread.codexId !== codexId) throw new Error()
  } catch {
    throw recover(repo, id, codexId)
  }
  log('Codex ID を連携しました。')
}

if (import.meta.main) {
  runBridge(process.argv.slice(2)).catch(error => {
    console.error(error instanceof BridgeError ? error.message : '連携処理に失敗しました。')
    process.exitCode = 1
  })
}
