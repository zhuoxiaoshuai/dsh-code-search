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
const requests=[]
const repoId='a'.repeat(64)
const server=http.createServer((req,res)=>{
  const chunks=[]
  req.on('data',c=>chunks.push(c))
  req.on('end',()=>{
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')
    requests.push({path:req.url,body,authorization:req.headers.authorization})
    const data=req.url==='/repos'?{repositories:[{repoId,gitUrl:'https://git.example/test.git',name:'test'}]}:
      req.url==='/branches'?{branches:[{name:'refs/heads/master'},{name:'refs/heads/main'}]}:
      req.url==='/search'?{matches:[{commit:'b'.repeat(40),path:'README.md',line:3,preview:'const hello = 1'}]}:
      req.url==='/open'?{content:'const hello = 1',startLine:1,endLine:100}:
      {status:'READY'}
    res.end(JSON.stringify(data))
  })
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
try {
  const entry=join(temp,'plugin.mjs')
  await build({entryPoints:['src/index.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',
    external:['schemastery'],plugins:[{name:'installed-sdk',setup(b){
      b.onResolve({filter:/^@deepseek-ai\/dsh-tools$/},()=>({path:pathToFileURL(join(sdk,'@deepseek-ai/dsh-tools/lib/index.js')).href,external:true}))
    }}]})
  const tools=new Map()
  const ctx={tools:{register:tool=>tools.set(tool.name,tool)}}
  const plugin=await import(pathToFileURL(entry).href)
  plugin.apply(ctx,{nodeUrl:`http://127.0.0.1:${(server.address()).port}`})
  assert.deepEqual([...tools.keys()].sort(),['code','code_alias','code_server'])
  const code=tools.get('code')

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
  assert.equal(searched.matches.length,1)
  assert.equal(requests.at(-1).path,'/search')
  assert.equal(requests.at(-1).body.query,'hello')
  assert.equal(requests.at(-1).authorization,undefined)

  const opened=JSON.parse(await code.execute({ref:searched.matches[0].ref},{}))
  assert.equal(opened.status,'ok')
  assert.equal(requests.at(-1).path,'/open')
  assert.equal(requests.at(-1).body.commit,'b'.repeat(40))
  assert.equal(requests.at(-1).body.path,'README.md')
  console.log('PASS installed DSH SDK: single entry locates, searches, and opens without a service token')
} finally {
  await new Promise(resolve=>server.close(()=>resolve()))
  await rm(temp,{recursive:true,force:true})
}
