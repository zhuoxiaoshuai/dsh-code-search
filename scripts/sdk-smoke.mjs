// Isolated host integration with the SDK shipped in the local DSH installation.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import http from 'node:http'

const sdk = process.env.DSH_SDK_NODE_MODULES
if (!sdk) throw new Error('Set DSH_SDK_NODE_MODULES to the DSH desktop node_modules directory')
const temp=await mkdtemp(resolve('.sdk-smoke-'))
process.env.DSH_HOME=join(temp,'home')
const requests=[]
const repoId='a'.repeat(64)
// 45 条命中：验证分页（首页 20 + 续页）与批量打开；/open 回显请求窗口。
const server=http.createServer((req,res)=>{
  const chunks=[]
  req.on('data',c=>chunks.push(c))
  req.on('end',()=>{
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')
    requests.push({path:req.url,body,authorization:req.headers.authorization})
    const data=req.url==='/repos'?{repositories:[{repoId,gitUrl:'https://git.example/test.git',name:'test'}]}:
      req.url==='/branches'?{branches:[{name:'refs/heads/master'},{name:'refs/heads/main'}]}:
      req.url==='/search'?{matches:Array.from({length:45},(_,index)=>({commit:'b'.repeat(40),path:`src/f${index}.md`,line:index+1,preview:'const hello = 1'}))}:
      req.url==='/open'?{content:'const hello = 1',startLine:body.startLine,endLine:body.endLine}:
      {status:'READY'}
    res.end(JSON.stringify(data))
  })
})
const logs=[]
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
try {
  const entry=join(temp,'plugin.mjs')
  await build({entryPoints:['src/index.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',
    external:['schemastery'],plugins:[{name:'installed-sdk',setup(b){
      b.onResolve({filter:/^@deepseek-ai\/dsh-tools$/},()=>({path:pathToFileURL(join(sdk,'@deepseek-ai/dsh-tools/lib/index.js')).href,external:true}))
    }}]})
  const tools=new Map()
  let approvals=0
  const ctx={
    logger:{info:line=>logs.push(line),warn:line=>logs.push(line),error:line=>logs.push(line)},
    tools:{register:tool=>tools.set(tool.name,tool)},
    approval:{request:async()=>{approvals++; return 'allowed-once'}},
  }
  const plugin=await import(pathToFileURL(entry).href)
  plugin.apply(ctx,{nodeUrl:`http://127.0.0.1:${(server.address()).port}`})
  assert.deepEqual([...tools.keys()].sort(),['code','code_alias','code_server'])
  const code=tools.get('code')
  const serverTool=tools.get('code_server')

  const empty=JSON.parse(await code.execute({},{}))
  assert.equal(empty.status,'need_repo')
  assert.equal(empty.ask.options[0].label,'test')

  const fuzzy=JSON.parse(await code.execute({repo:'test'},{}))
  assert.equal(fuzzy.status,'need_repo')
  const repo=JSON.parse(await code.execute({resolutionId:fuzzy.resolutionId,optionValue:fuzzy.ask.options[0].value},{}))
  assert.equal(repo.status,'need_branch')
  const ready=JSON.parse(await code.execute({resolutionId:repo.resolutionId,optionValue:repo.ask.options[0].value},{}))
  assert.equal(ready.status,'ready')
  assert.match(ready.announce,/test/)
  assert.equal('ticket' in ready,false)

  const searched=JSON.parse(await code.execute({query:'hello'},{}))
  assert.equal(searched.status,'ready')
  assert.equal(searched.matches.length,20)
  assert.equal(searched.total,45)
  assert.equal(searched.more.remaining,25)
  assert.equal(requests.at(-1).path,'/search')
  assert.equal(requests.at(-1).body.query,'hello')
  assert.equal(requests.at(-1).authorization,undefined)

  const searchedCount=requests.filter(item=>item.path==='/search').length
  const page=JSON.parse(await code.execute({cursor:searched.more.cursor},{}))
  assert.equal(page.status,'ready')
  assert.equal(page.matches[0].path,'src/f20.md')
  assert.equal(requests.filter(item=>item.path==='/search').length,searchedCount,'续页不应再次请求节点')

  const opened=JSON.parse(await code.execute({ref:searched.matches[0].ref},{}))
  assert.equal(opened.status,'ok')
  assert.equal(requests.at(-1).path,'/open')
  assert.equal(requests.at(-1).body.commit,'b'.repeat(40))
  assert.equal(requests.at(-1).body.path,'src/f0.md')
  assert.equal(requests.at(-1).body.startLine,1)
  assert.equal(requests.at(-1).body.endLine,100)

  const windowed=JSON.parse(await code.execute({ref:searched.matches[0].ref,before:5,after:5},{}))
  assert.equal(windowed.status,'ok')
  assert.equal(requests.at(-1).body.endLine,11)

  const batch=JSON.parse(await code.execute({refs:searched.matches.slice(0,2).map(item=>item.ref)},{}))
  assert.equal(batch.status,'ok')
  assert.equal(batch.opened,2)
  assert.equal(requests.filter(item=>item.path==='/open').length,4)

  const status=JSON.parse(await serverTool.execute({},{}))
  assert.match(status.nodeUrl,/127\.0\.0\.1/)
  assert.equal(status.source,'config')
  assert.equal(status.tlsVerify,'insecure')
  const withStats=JSON.parse(await serverTool.execute({stats:true},{}))
  assert.equal(withStats.stats.calls>0,true)
  assert.equal(JSON.stringify(withStats).includes('hello'),false)

  // 页面桥的调用没有 agent：不确认就拒，确认后写盘；模型调用（带 agent）仍必须过审批。
  const denied=JSON.parse(await serverTool.execute({nodeUrl:'http://127.0.0.1:1'},{}))
  assert.equal(denied.status,'denied')
  assert.equal(denied.source,'config')
  assert.equal(approvals,0,'页面调用不该去碰宿主审批')

  const byPage=JSON.parse(await serverTool.execute({nodeUrl:'http://127.0.0.1:1',confirmed:true},{}))
  assert.equal(byPage.source,'saved')
  assert.equal(byPage.nodeUrl,'http://127.0.0.1:1')
  assert.equal(approvals,0)
  const pageLog=logs.map(line=>JSON.parse(line)).find(item=>item.event==='node-changed-in-page')
  assert.equal(pageLog.nodeUrl,'http://127.0.0.1:1')

  const byModel=JSON.parse(await serverTool.execute({nodeUrl:'http://127.0.0.1:2'},{agent:{session:{id:'smoke'}}}))
  assert.equal(byModel.source,'saved')
  assert.equal(byModel.nodeUrl,'http://127.0.0.1:2')
  assert.equal(approvals,1,'模型调用必须过审批')

  // 清除同样分两条路径：页面确认可直接清，模型路径继续走审批。
  const reset=JSON.parse(await serverTool.execute({reset:true,confirmed:true},{}))
  assert.equal(reset.source,'config')
  assert.match(reset.nodeUrl,/127\.0\.0\.1/)

  console.log('PASS installed DSH SDK: locates, searches, pages, opens a window, batches opens, and gates node changes by caller')
} finally {
  await new Promise(resolve=>server.close(()=>resolve()))
  await rm(temp,{recursive:true,force:true})
  delete process.env.DSH_HOME
}
