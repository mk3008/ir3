import test from 'node:test'
import assert from 'node:assert/strict'
import {scan,target} from './ir3.mjs'

const waiting = {type:'active',activeFlags:['waitingOnApproval']}
test('only explicit states change placement',()=>{
  for (const [status,expected] of [
    [waiting,'a'],[{type:'active',activeFlags:['waitingOnUserInput']},'a'],
    [{type:'systemError'},'a'],[{type:'active',activeFlags:[]},'q'],
    [{type:'idle'},'q'],[{type:'notLoaded'},undefined],
    [{type:'active',activeFlags:['future']},undefined]
  ]) assert.equal(target(status,'a','q'),expected)
})
test('preview, scope, pagination, stale state and repeat scans',async()=>{
  const thread = {id:'1',section:{id:'q'},cwd:'/demo',status:waiting}
  let stale = false, writes = 0
  async function call(method,p) {
    if (method === 'threadSection/list') return {data:[{name:'IR3 Quiet',id:'q'},{name:'IR3 Attention',id:'a'}]}
    if (method === 'thread/list') {
      assert.equal(p.currentAccountOnly,true)
      if (p.sectionId !== thread.section.id) return {data:[]}
      if (!p.cursor) return {data:[{...thread,cwd:'/other'},{...thread,section:null}],nextCursor:'next'}
      return {data:[thread]}
    }
    if (method === 'thread/read') return {thread:stale ? {...thread,section:null} : thread}
    assert.equal(method,'thread/section/move')
    assert.deepEqual(p,{threadId:'1',sectionId:'a'})
    thread.section.id = p.sectionId
    writes++
  }
  assert.equal((await scan(call,'/demo')).planned,1)
  assert.equal(writes,0)
  stale = true
  assert.equal((await scan(call,'/demo',true)).moved,0)
  stale = false
  assert.equal((await scan(call,'/demo',true)).moved,1)
  assert.equal((await scan(call,'/demo',true)).moved,0)
  assert.equal(writes,1)
})
