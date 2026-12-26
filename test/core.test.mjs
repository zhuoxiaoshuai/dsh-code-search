import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SearchNode} from '../src/core.ts'
import {DiagnosticError} from '../src/diagnostics.ts'
import {canonicalizeNodeUrl,nodeRequestUrl} from '../src/gateway-url.ts'
import {apply} from '../src/index.ts'

test('HTTPS node connects without a CA file',()=>{
  assert.doesNotThrow(()=>new SearchNode('https://node.example:7443'))
})
test('node URL forbids credentials but allows HTTP or HTTPS',()=>{
  assert.doesNotThrow(()=>new SearchNode('http://localhost'))
  assert.throws(()=>new SearchNode('https://user:secret@example.com'))
  assert.doesNotThrow(()=>new SearchNode(''))
})
test('canonical node URL keeps explicit schemes, ports, and paths without inventing a port',()=>{
  assert.equal(canonicalizeNodeUrl('node.example'),'https://node.example')
  assert.equal(canonicalizeNodeUrl('node.example:9443'),'https://node.example:9443')
  assert.equal(canonicalizeNodeUrl('http://node.example:8080/code-search'),'http://node.example:8080/code-search')
  assert.equal(canonicalizeNodeUrl('https://node.example'),'https://node.example')
  assert.equal(canonicalizeNodeUrl('https://node.example:8443/api/v2/'),'https://node.example:8443/api/v2')
  assert.equal(nodeRequestUrl('node.example:9443/api','/repos').href,'https://node.example:9443/api/repos')
  assert.throws(()=>canonicalizeNodeUrl(''),{message:'INVALID_NODE'})
  assert.throws(()=>canonicalizeNodeUrl('   '),{message:'INVALID_NODE'})
  assert.throws(()=>canonicalizeNodeUrl('ftp://node.example'))
  assert.throws(()=>canonicalizeNodeUrl('https://node.example/../secret'))
})
test('unconfigured SearchNode stays empty and returns a readable NOT_CONFIGURED error',async()=>{
  const node=new SearchNode('')
  node.setLogger(()=>{})
  assert.equal(node.endpoint(),'')
  await assert.rejects(node.call('/repos'),error=>{
    assert.ok(error instanceof DiagnosticError)
    assert.equal(error.diagnostic.reason,'NOT_CONFIGURED')
    assert.match(error.diagnostic.message,/还没有配置节点地址/)
    assert.match(error.diagnostic.suggestion,/code_server/)
    return true
  })
})
test('host apply without a saved or configured URL exposes an empty node and readable tool errors',async()=>{
  const home=mkdtempSync(join(tmpdir(),'code-search-unconfigured-'))
  const previousHome=process.env.DSH_HOME
  process.env.DSH_HOME=home
  const tools=new Map()
  try{
    apply({
      logger:{info(){},warn(){},error(){}},
      tools:{register(definition){tools.set(definition.name,definition)}},
      webServer:{register(){return ()=>{}}},
      effect(callback){return callback()},
    },{})
    const status=JSON.parse(await tools.get('code_server').execute({}))
    assert.equal(status.nodeUrl,'')
    const result=JSON.parse(await tools.get('code').execute({text:'needle'},{}))
    assert.equal(result.status,'error')
    assert.equal('nodeUrl' in result,false)
    assert.match(result.why,/还没有配置节点地址/)
    assert.match(result.next,/code_server/)
    assert.match(result.next,/dsh_hub_code_search/, '未配置节点时也应给出代码网关退路')
    const invalid=JSON.parse(await tools.get('code').execute({taskId:'bad id',text:'needle'},{}))
    assert.equal(invalid.status,'invalid')
    assert.equal(invalid.field,'taskId')
  }finally{
    if(previousHome===undefined)delete process.env.DSH_HOME
    else process.env.DSH_HOME=previousHome
    rmSync(home,{recursive:true,force:true})
  }
})
