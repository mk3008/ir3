import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve } from 'node:path'

export function target(status, attention, quiet) {
  if (status?.type === 'systemError') return attention
  if (status?.type === 'idle') return quiet
  if (status?.type !== 'active' || !Array.isArray(status.activeFlags)) return
  if (!status.activeFlags.length) return quiet
  if (status.activeFlags.some(f => ['waitingOnApproval','waitingOnUserInput'].includes(f))) return attention
}

async function pages(call, method, params = {}) {
  const rows = [], seen = new Set()
  let cursor = null
  do {
    if (seen.has(cursor)) throw Error('Repeated cursor')
    seen.add(cursor)
    const page = await call(method, {...params, cursor})
    rows.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return rows
}

export async function scan(call, cwd, apply = false) {
  const sections = await pages(call, 'threadSection/list')
  const ids = ['IR3 Attention','IR3 Quiet'].map(name => {
    const matches = sections.filter(s => s.name === name)
    if (matches.length !== 1 || !matches[0].id) throw Error('Check section names')
    return matches[0].id
  })
  const counts = {matched:0, unavailable:0, planned:0, moved:0}
  const rows = []
  for (const sectionId of ids) {
    rows.push(...await pages(call,'thread/list',{cwd, sectionId, currentAccountOnly:true, archived:false}))
  }
  for (const t of rows) {
    if (!t.id || t.cwd !== cwd || t.parentThreadId || !ids.includes(t.section?.id)) continue
    counts.matched++
    const sectionId = target(t.status,...ids)
    if (!sectionId) counts.unavailable++
    if (!sectionId || sectionId === t.section.id) continue
    counts.planned++
    if (!apply) continue
    const {thread} = await call('thread/read',{threadId:t.id,includeTurns:false})
    if (thread.id !== t.id || thread.cwd !== cwd || thread.section?.id !== t.section.id ||
        target(thread.status,...ids) !== sectionId) continue
    await call('thread/section/move',{threadId:t.id,sectionId})
    counts.moved++
  }
  return counts
}

async function main() {
  const args = process.argv.slice(2)
  if (!args[0] || args[0].startsWith('-') || args.slice(1).some(a => !['--apply','--watch'].includes(a)))
    throw Error('Usage: node ir3.mjs DIRECTORY [--apply] [--watch]')
  const child = spawn('codex',['app-server','proxy'],{stdio:['pipe','pipe','ignore']})
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
  let id = 0
  child.on('error',()=>child.stdout.destroy())
  child.stdin.on('error',()=>child.stdout.destroy())
  const send = msg => child.stdin.write(JSON.stringify(msg)+'\n')
  async function call(method,params) {
    send({id:++id,method,params})
    const timer = setTimeout(()=>child.kill(),15000)
    try {
      for (;;) {
        const line = await lines.next()
        if (line.done) throw Error('Proxy disconnected')
        const msg = JSON.parse(line.value)
        if (msg.method || msg.id !== id) continue
        if (msg.error) throw Error(method)
        return msg.result
      }
    } finally { clearTimeout(timer) }
  }
  try {
    await call('initialize',{clientInfo:{name:'ir3',version:'0.1.0'}})
    send({method:'initialized'})
    do {
      console.log(await scan(call,resolve(args[0]),args.includes('--apply')))
      if (!args.includes('--watch')) break
      await sleep(10000)
    } while (child.exitCode === null && !child.signalCode)
  } finally { child.stdin.end(); child.kill() }
}
if (import.meta.main) main().catch(()=>{
  console.error('IR3 stopped. Check arguments, section names and Codex proxy availability.')
  process.exitCode = 1
})
