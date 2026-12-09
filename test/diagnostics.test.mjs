import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SearchNode} from '../src/core.ts'
import {Resolver} from '../src/resolver.ts'
import {describe,report,diagnostic,fromWire} from '../src/diagnostics.ts'
import {statusOf,statusLabel} from '../src/status.ts'

test('network cause classification preserves useful categories without echoing secrets',()=>{
  for(const [code,reason] of [['ENOTFOUND','DNS_FAILED'],['ECONNREFUSED','CONNECTION_REFUSED'],['ENETUNREACH','NETWORK_UNREACHABLE'],['ECONNRESET','CONNECTION_RESET'],['CERT_HAS_EXPIRED','TLS_EXPIRED'],['ERR_TLS_CERT_ALTNAME_INVALID','TLS_HOSTNAME'],['DEPTH_ZERO_SELF_SIGNED_CERT','TLS_UNTRUSTED'],['ETIMEDOUT','TIMEOUT']]){
    const cause=Object.assign(new Error('PAT=secret-canary'),{code})
    const e=new TypeError('fetch failed',{cause});const lines=[]
    const d=report(line=>lines.push(line),e,'/repos','node')
    assert.equal(d.reason,reason);assert.equal(lines.length,1);assert.equal(JSON.stringify(lines).includes('secret-canary'),false)
    assert.equal(JSON.parse(lines[0]).requestId,d.requestId)
  }
})
test('传输层失败与服务端故障落到不同的对外状态',()=>{
  // 状态是给模型看的唯一判别字段：传输层才算 unavailable，服务端 500 只算 error。
  assert.equal(statusOf('TIMEOUT'),'unavailable')
  assert.equal(statusOf('ZOEKT_UNAVAILABLE'),'unavailable')
  assert.equal(statusOf('SERVICE_FAULT'),'error')
  assert.equal(statusOf('HTTP_ERROR'),'error')
  assert.equal(statusOf('NOT_CONFIGURED'),'error')
  assert.equal(statusOf('RESOLUTION_EXPIRED'),'expired')
  assert.equal(statusOf('ABORTED'),'aborted')
  assert.equal(statusLabel('unavailable'),'节点不可用')
  assert.equal(statusLabel('没见过的状态'),'没见过的状态')
})

test('HTTP failures and malformed responses are logged and correlated',async()=>{
  const http=await import('node:http')
  let next=(_req,res)=>{res.end('{}')}
  const server=http.createServer((req,res)=>next(req,res))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=server.address().port
  const lines=[],node=new SearchNode(`http://127.0.0.1:${port}`)
  node.setLogger(line=>lines.push(line))
  try{
    for(const [respond,reason] of [[res=>{res.statusCode=502;res.end('<html>secret-canary</html>')},'HTTP_ERROR'],[res=>{res.end('not json')},'INVALID_RESPONSE'],[res=>{res.end(JSON.stringify({error:'ACCESS_DENIED'}))},'ACCESS_DENIED']]){
      lines.length=0
      next=(req,res)=>{assert.match(String(req.headers['x-request-id']),/^[a-f0-9-]{36}$/);assert.equal(req.headers.authorization,undefined);respond(res)}
      await assert.rejects(node.call('/repos',{}),e=>{const d=describe(e);assert.equal(d.reason,reason);assert.equal(JSON.parse(lines[0]).requestId,d.requestId);return true})
      assert.equal(lines.join('').includes('secret-canary'),false)
    }
  }finally{await new Promise(resolve=>server.close(resolve))}
})
test('unknown exceptions and failed log sink remain observable',()=>{
  const old=console.error,lines=[];console.error=line=>lines.push(line)
  try{const d=report(()=>{throw new Error('sink failed')},new Error('secret-canary'),'cleanup');assert.ok(d.requestId);assert.equal(JSON.parse(lines[0]).error,'LOG_UNAVAILABLE');assert.equal(lines.join('').includes('secret-canary'),false)}finally{console.error=old}
})
test('diagnostic catalog still names node failures',()=>{
  const d=diagnostic('INDEX_PENDING','INDEX_PENDING','index')
  assert.equal(d.stage,'index')
  assert.match(d.message,/索引/)
  const refused=diagnostic('DEPENDENCY_UNAVAILABLE','CONNECTION_REFUSED','node')
  assert.match(refused.suggestion,/code_server/)
  assert.match(refused.suggestion,/nodeUrl/)
  const dependency=diagnostic('DEPENDENCY_UNAVAILABLE','DEPENDENCY_UNAVAILABLE','node')
  assert.match(dependency.message,/服务端/)
  assert.equal(/Git|索引/.test(dependency.message),false,'泛指依赖失败时不应替服务端点名 Git 或索引')
  assert.match(dependency.suggestion,/不要用同一参数重试/)
  const index=diagnostic('ZOEKT_UNAVAILABLE','ZOEKT_UNAVAILABLE','index')
  assert.match(index.message,/索引/)
  const denied=diagnostic('ACCESS_DENIED','ACCESS_DENIED','node')
  assert.match(denied.message,/权限/)
  const repository=diagnostic('INVALID_REPOSITORY','INVALID_REPOSITORY','node')
  assert.match(repository.message,/仓库/)
  assert.match(repository.suggestion,/节点仓库配置/)
  const unreachable=diagnostic('DEPENDENCY_UNAVAILABLE','NETWORK_UNREACHABLE','node')
  assert.match(unreachable.suggestion,/VPN/)
})

test('every known failure explains why and what to do without echoing the code',()=>{
  const reasons=['DNS_FAILED','CONNECTION_REFUSED','NETWORK_UNREACHABLE','CONNECTION_RESET','TIMEOUT',
    'TLS_FAILED','TLS_UNTRUSTED','TLS_EXPIRED','TLS_HOSTNAME','TLS_CA_UNAVAILABLE','NOT_CONFIGURED','INVALID_NODE','INVALID_RESPONSE','HTTP_ERROR',
    'ACCESS_DENIED','BRANCH_LIMIT','BRANCH_UNAVAILABLE','CLEANUP_FAILED','CONFIG_READ_FAILED','CONFIG_WRITE_FAILED','DEPENDENCY_UNAVAILABLE',
    'DIRECTORY_FAILED','FILE_TOO_LARGE','GRPC_INITIALIZATION_FAILED','INDEX_FAILED','INDEX_PENDING','INTERNAL_ERROR','INVALID_QUERY','INVALID_RANGE',
    'INVALID_REPOSITORY','INVALID_REQUEST','PACK_LAYOUT_FAILED','PANIC','RENAME_FAILED','RESPONSE_ENCODING_FAILED','RESPONSE_WRITE_FAILED',
    'SERVER_STOPPED','SNAPSHOT_UNAVAILABLE','TEMP_DIRECTORY_FAILED','UNSUPPORTED_ENCODING','ZOEKT_UNAVAILABLE','OUTPUT_LIMIT',
    'ALIAS_INVALID','ALIAS_LIMIT','RESOLVE_INVALID','RESOLUTION_EXPIRED']
  const unknown=diagnostic('X','UNKNOWN','node').message
  const texts=new Set()
  for(const reason of reasons){
    const d=diagnostic(reason,reason,'node')
    texts.add(d.message)
    assert.notEqual(d.message,unknown,`${reason} 应有一点具体的失败原因`)
    assert.equal(d.message.includes(reason),false,`${reason} 的说明不应直接是错误码`)
    assert.ok(d.suggestion.length>=12,`${reason} 应给出可执行的下一步`)
    assert.match(d.suggestion,/告知|重新|改写|换|等|把 requestId|继续|让|缩小|删除|传/,`${reason} 的下一步缺少动作`)
  }
  assert.ok(texts.size<=28,`少见原因应收敛到不超过 28 段说明，实际 ${texts.size}`)
})

test('an unknown server code is treated as a service fault, not unrecognized',()=>{
  const d=diagnostic('REPO_NOT_BOUND','REPO_NOT_BOUND','node')
  assert.match(d.message,/服务端没有完成/)
  assert.equal(/未识别|未登记|未知/.test(d.message),false)
  assert.match(d.suggestion,/requestId/)
})

test('节点下发的具体原因和处置建议优先于本地文案',()=>{
  const d=fromWire({
    error:'INVALID_REPOSITORY',
    reason:'REPO_HOST_NOT_ALLOWED',
    stage:'request',
    message:'仓库主机不在节点允许列表内。',
    suggestion:'改用 /repos 返回的 gitUrl；仍失败就请管理员检查节点 git.env 配置。',
    retryable:false,
    requestId:'a'.repeat(32),
  },'node','b'.repeat(32),422)
  assert.equal(d.reason,'REPO_HOST_NOT_ALLOWED')
  assert.equal(d.message,'仓库主机不在节点允许列表内。')
  assert.equal(d.suggestion,'改用 /repos 返回的 gitUrl；仍失败就请管理员检查节点 git.env 配置。')
  assert.equal(d.retryable,false)
})

test('旧节点只回操作失败码时继续使用本地可执行文案',()=>{
  const d=fromWire({error:'INVALID_REPOSITORY',reason:'INVALID_REPOSITORY',message:'操作失败：INVALID_REPOSITORY'},'node','b'.repeat(32))
  assert.match(d.message,/仓库/)
  assert.equal(d.message.includes('操作失败'),false)
})

test('节点新增的进程类原因也有可执行动作',()=>{
  const d=fromWire({error:'DEPENDENCY_UNAVAILABLE',reason:'PERMISSION_DENIED',message:'节点进程没有访问目标路径的权限。'},'node','b'.repeat(32))
  assert.equal(d.reason,'PERMISSION_DENIED')
  assert.match(d.message,/权限/)
  assert.ok(d.suggestion.length>=12)
})

test('a code embedded in a flattened message is still recognized',()=>{
  const d=describe(new Error('操作失败：INVALID_REPOSITORY'))
  assert.notEqual(d.reason,'UNKNOWN')
  assert.match(d.message,/仓库/)
  const refused=describe(new Error('connect ECONNREFUSED 10.0.0.1:7443'))
  assert.equal(refused.reason,'CONNECTION_REFUSED')
})

test('a plugin deadline is reported as a timeout instead of a cancellation',async()=>{
  const http=await import('node:http')
  const server=http.createServer(()=>{})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const node=new SearchNode(`http://127.0.0.1:${server.address().port}`)
  node.setLogger(()=>{})
  try{
    await assert.rejects(node.call('/repos',{},40),error=>describe(error).reason==='TIMEOUT')
  }finally{
    server.closeAllConnections?.()
    await new Promise(resolve=>server.close(resolve))
  }
})

test('an unrecognized exception stays unknown instead of blaming the node dependency',()=>{
  const d=describe(new TypeError('x is not a function'))
  assert.equal(d.reason,'UNKNOWN')
  assert.equal(d.error,'INTERNAL_ERROR')
  assert.match(d.message,/没有更多可用的原因信息/)
})

test('a node failure is logged once as telemetry, and only the exposing layer warns',async()=>{
  const http=await import('node:http')
  const server=http.createServer((req,res)=>{res.end('not json')})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const lines=[],node=new SearchNode(`http://127.0.0.1:${server.address().port}`)
  node.setLogger(line=>lines.push(line))
  try{
    await assert.rejects(node.call('/repos',{}),error=>describe(error).reason==='INVALID_RESPONSE')
    const entries=lines.map(JSON.parse)
    assert.equal(entries.length,1,'节点层只记一条 request-finished，不再额外 report')
    assert.equal(entries[0].event,'request-finished')
    assert.equal(entries[0].level,'INFO','是否 WARN 由决定外露的上层判断')
    assert.equal(entries[0].failed,true)
    assert.equal(entries[0].reason,'INVALID_RESPONSE')
    assert.equal(lines.join('').includes('causes'),false,'栈信息由最终外露的一层负责')
  }finally{
    await new Promise(resolve=>server.close(resolve))
  }
})

test('a recovered fallback stays at INFO instead of warning',async()=>{
  const http=await import('node:http')
  const server=http.createServer((req,res)=>{
    let body=''
    req.on('data',chunk=>{body+=chunk})
    req.on('end',()=>{
      const input=JSON.parse(body||'{}')
      // 老节点不认 keyword：这是正常兼容回退，不是故障。
      if(input.keyword){res.end(JSON.stringify({error:'INVALID_REQUEST'}));return}
      res.end(JSON.stringify({repositories:[{repoId:'a'.repeat(64),gitUrl:'https://git.example/team/pay-center',name:'pay-center'}]}))
    })
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const lines=[],node=new SearchNode(`http://127.0.0.1:${server.address().port}`)
  node.setLogger(line=>lines.push(line))
  const resolver=new Resolver((path,input,signal)=>node.call(path,input,undefined,undefined,signal),()=>[])
  try{
    const card=await resolver.resolve({intent:'pay-center'})
    assert.equal(card.status,'need_repo')
    const entries=lines.map(JSON.parse).filter(item=>item.event==='request-finished')
    assert.equal(entries.length,2)
    assert.equal(entries[0].reason,'INVALID_REQUEST')
    assert.equal(entries[0].level,'INFO','被折叠成回退的失败不应报 WARN')
    assert.equal(entries[1].level,'INFO')
  }finally{
    await new Promise(resolve=>server.close(resolve))
  }
})
