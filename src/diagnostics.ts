/** Public diagnostics default to catalog text; a node may supply its own sanitized message/suggestion. */
import { isTransportReason } from './status.ts'
import { INDEX_RETRY_MS } from './limits.ts'
export type Diagnostic = {error:string;reason:string;stage:string;message:string;suggestion:string;requestId:string;retryable:boolean;httpStatus?:number;detail?:{field:string;expected:string;received:string}}
const messages:Record<string,[string,string]> = {
  DNS_FAILED:['无法解析节点主机名','告知用户检查节点地址和 DNS；只有用户给出新地址时才用 code_server；不要用同一参数重试。'],
  CONNECTION_REFUSED:['节点的端口拒绝连接，服务可能没有启动','当前地址见 nodeUrl。告知用户该地址上的节点服务未启动或端口已变；只有用户给出新地址时才用 code_server；不要重复调用。'],
  NETWORK_UNREACHABLE:['本机到节点没有可用路由','告知用户检查 VPN 或网络；不要自行改地址，只有用户给出新地址时才用 code_server。'],
  CONNECTION_RESET:['连接被重置，节点或中间设备中断了请求','告知用户连接被重置；不要立刻重试，先确认节点服务。'],
  TIMEOUT:['请求在限定时间内没有完成，节点可能繁忙或网络较慢','告知用户节点超时；不要立刻用同一参数重试，先确认网络或节点状态。'],
  BUDGET_EXHAUSTED:['本次调用预算已用完，节点仍未返回','稍后用同一参数重试，或缩小范围（只传 repo、确认后只检索一次）；不要连续重试。'],
  ABORTED:['本次代码搜索已取消','停止本次搜索，不要自动重试；用户要求继续时再重新调用 code。'],
  TLS_FAILED:['TLS 握手或证书校验失败','告知用户证书或地址不匹配；不要重试。'],
  NOT_CONFIGURED:['还没有配置节点地址','让用户提供节点地址后再用 code_server 设置；不要猜地址。'],
  INVALID_NODE:['节点地址格式不合法','让用户确认地址；使用 http/https，去掉账号、密码和查询参数。'],
  INVALID_RESPONSE:['节点返回的不是预期数据，可能地址、代理或版本不匹配','告知用户核对节点地址；只有用户给出新地址时才用 code_server；不要重试。'],
  UNSUPPORTED_ENCODING:['文件不是 UTF-8 文本，无法展示','换一个文件或告知用户该文件编码不支持；不要重试。'],
  SERVICE_FAULT:['节点已响应，但服务端没有完成这次请求，具体原因需要看服务端日志','把 requestId 交给服务端排查，并告知用户本次请求失败；不要换仓库逐个试，也不要用同一参数重试。'],
  ZOEKT_UNAVAILABLE:['节点的搜索索引服务不可用','告知用户索引服务异常，把 requestId 交给服务端；不要重复同一搜索。'],
  ACCESS_DENIED:['节点没有权限读取该仓库','告知用户该仓库被拒绝访问，需要管理员配置 Git 凭据或权限；不要换仓库试探。'],
  INVALID_REPOSITORY:['节点不认这个仓库，仓库不在节点配置里或地址不合法','让用户确认仓库名后重新传 repo；不要自己拼 gitUrl；仍失败就请服务端检查节点仓库配置。'],
  BRANCH_UNAVAILABLE:['分支不存在、已删除或超过节点上限','让用户重新选择或输入更精确的分支名；不要自己猜分支。'],
  INVALID_QUERY:['搜索表达式不被支持','改写 query：去掉 branch: 条件，检查正则和符号过滤；不要原样重试。'],
  INVALID_REQUEST:['节点不接受这组参数','检查 repo、branch、query、行号的格式后重新定位；不要原样重试。'],
  INDEX_PENDING:['分支还没有完成索引',`稍等 ${INDEX_RETRY_MS / 1000} 秒后用同一参数重试一次；仍失败就告知用户索引还在构建并提供 requestId。`],
  SNAPSHOT_UNAVAILABLE:['搜索时的源码快照已不可用','重新传 repo 和 query 检索，用新的 ref 打开；不要用旧 ref 反复打开。'],
  OUTPUT_LIMIT:['文件或响应超过节点的限制','换一个文件、缩小搜索范围或减少读取行数；不要原样重试。'],
  LOCAL_CONFIG:['本机的配置或别名文件读不出来或写不进去','重试一次；仍失败就告知用户检查本机 code-search 目录权限。'],
  ALIAS_INVALID:['别名参数不完整或不合法','记录别名要传 name 和 code 返回的 repo.repoId、repo.gitUrl；删除只传 name 和 remove；不要自己猜。'],
  ALIAS_LIMIT:['别名数量已经达到上限','先删除不再使用的口语，再记新的。'],
  RESOLVE_INVALID:['定位参数不完整或不合法','新定位传 repo；继续确认时原样传 resolutionId 和 optionValue（或 branch）；不要自己猜仓库或分支。'],
  RESOLUTION_EXPIRED:['这次定位会话已过期','重新调用 code 定位，并重新让用户确认仓库和分支。'],
  UNKNOWN:['这次请求没有完成，也没有更多可用的原因信息','把 requestId 交给服务端排查，并告知用户本次请求失败；不要用同一参数重试。'],
}

/** 少见原因不再各写一段，统一落到可执行的动作类别上；原始码仍保留在 reason 字段和日志里。 */
const reasonGroups:Record<string,string> = {
  TLS_UNTRUSTED:'TLS_FAILED', TLS_EXPIRED:'TLS_FAILED', TLS_HOSTNAME:'TLS_FAILED', TLS_CA_UNAVAILABLE:'TLS_FAILED',
  DEPENDENCY_UNAVAILABLE:'SERVICE_FAULT', INDEX_FAILED:'SERVICE_FAULT',
  TEMP_DIRECTORY_FAILED:'SERVICE_FAULT', DIRECTORY_FAILED:'SERVICE_FAULT', PACK_LAYOUT_FAILED:'SERVICE_FAULT',
  RENAME_FAILED:'SERVICE_FAULT', CLEANUP_FAILED:'SERVICE_FAULT', GRPC_INITIALIZATION_FAILED:'SERVICE_FAULT',
  SERVER_STOPPED:'SERVICE_FAULT', RESPONSE_ENCODING_FAILED:'SERVICE_FAULT', RESPONSE_WRITE_FAILED:'SERVICE_FAULT',
  PANIC:'SERVICE_FAULT', INTERNAL_ERROR:'SERVICE_FAULT', HTTP_ERROR:'SERVICE_FAULT',
  INVALID_RANGE:'INVALID_REQUEST', BRANCH_LIMIT:'BRANCH_UNAVAILABLE', FILE_TOO_LARGE:'OUTPUT_LIMIT',
  CONFIG_READ_FAILED:'LOCAL_CONFIG', CONFIG_WRITE_FAILED:'LOCAL_CONFIG',
  // 节点进程与磁盘类原因：旧节点没有文案时收敛到服务端故障，新节点会直接下发具体 message。
  PERMISSION_DENIED:'SERVICE_FAULT', DISK_FULL:'SERVICE_FAULT', EXECUTABLE_MISSING:'SERVICE_FAULT',
  MEMORY_ALLOCATION_FAILED:'SERVICE_FAULT', RESOURCE_NOT_FOUND:'SERVICE_FAULT', PROCESS_FATAL:'SERVICE_FAULT',
  CONFIG_LINE_INVALID:'SERVICE_FAULT', GIT_CREDENTIALS_INVALID:'ACCESS_DENIED',
  // 服务端细分原因仍按原错误码归类，保证旧节点也能给出可执行动作。
  REPO_URL_INVALID:'INVALID_REPOSITORY', REPO_HOST_NOT_ALLOWED:'INVALID_REPOSITORY',
  REPO_PATH_INVALID:'INVALID_REPOSITORY', REPO_ID_MISMATCH:'INVALID_REPOSITORY',
  BRANCH_INVALID:'BRANCH_UNAVAILABLE', BRANCH_NOT_FOUND:'BRANCH_UNAVAILABLE', NO_BRANCHES:'BRANCH_UNAVAILABLE',
  QUERY_EMPTY:'INVALID_QUERY', QUERY_SYNTAX:'INVALID_QUERY', QUERY_UNSUPPORTED_FILTER:'INVALID_QUERY',
  BODY_INVALID_JSON:'INVALID_REQUEST', BODY_FIELD_TYPE_INVALID:'INVALID_REQUEST', BODY_UNKNOWN_FIELD:'INVALID_REQUEST',
  BODY_TRAILING_DATA:'INVALID_REQUEST', BODY_TOO_LARGE:'INVALID_REQUEST', BODY_EMPTY:'INVALID_REQUEST',
  METHOD_NOT_ALLOWED:'INVALID_REQUEST', ROUTE_NOT_FOUND:'INVALID_REQUEST', KEYWORD_TOO_LONG:'INVALID_REQUEST',
  OPEN_TARGET_INVALID:'INVALID_REQUEST',
}
/**
 * 传输层失败或节点进程不可达：这类原因才允许把用户导向备用网关。
 * 原因集合在 `status.ts` 单一维护，避免两处清单漂移。
 */
export function transportDown(reason: string): boolean {
  return isTransportReason(reason)
}

/** 节点有响应但没完成请求（500、PANIC、索引服务故障等）。 */
export function serviceFault(reason: string): boolean {
  return reason === 'SERVICE_FAULT' || reasonGroups[reason] === 'SERVICE_FAULT'
}
/** 有些宿主会把异常压成纯文本，丢失 code 字段；从消息里反解常见的网络原因。 */
const networkCodes:Record<string,string> = {
  ENOTFOUND:'DNS_FAILED', EAI_AGAIN:'DNS_FAILED', ECONNREFUSED:'CONNECTION_REFUSED', ETIMEDOUT:'TIMEOUT',
  ENETUNREACH:'NETWORK_UNREACHABLE', EHOSTUNREACH:'NETWORK_UNREACHABLE', ECONNRESET:'CONNECTION_RESET',
}
const stages = new Set(['dsh','config','node','git','index','snapshot','cleanup'])
export function code(value:unknown,fallback='UNKNOWN'):string {return typeof value==='string' && /^[A-Z_]{3,40}$/.test(value)?value:fallback}
export function requestId(value?:unknown):string {return typeof value==='string' && /^[a-f0-9-]{32,36}$/.test(value)?value:globalThis.crypto.randomUUID()}
/**
 * 先按原始原因找，再找它所属的动作类别。
 * 服务端返回的码即使没登记，也属于服务端失败，统一落到 SERVICE_FAULT，而不是“未识别”。
 */
function catalogKey(value:string):string {
  if (messages[value]) return value
  if (reasonGroups[value]) return reasonGroups[value]
  return /^[A-Z_]{3,40}$/.test(value) ? 'SERVICE_FAULT' : ''
}
export function diagnostic(error:string,reason:string,stage:string,id?:string,httpStatus?:number):Diagnostic {
  const pair=messages[catalogKey(reason)]||messages[catalogKey(error)]||messages.UNKNOWN
  return {error:code(error,'INTERNAL_ERROR'),reason:code(reason),stage:stages.has(stage)?stage:'dsh',message:pair[0],suggestion:pair[1],requestId:requestId(id),retryable:['DNS_FAILED','CONNECTION_REFUSED','TIMEOUT','INDEX_PENDING','BUDGET_EXHAUSTED'].includes(reason),...(httpStatus?{httpStatus}: {})}
}
export class DiagnosticError extends Error {
  readonly diagnostic:Diagnostic
  constructor(value:Diagnostic,cause?:unknown){super(value.error,{cause});this.diagnostic=value;this.name='DiagnosticError'}
}
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw new DiagnosticError(diagnostic('DEPENDENCY_UNAVAILABLE', 'ABORTED', 'dsh'), signal.reason)
}
/** 旧节点只会回“操作失败：CODE”，这种文本没有信息量，继续使用本地文案。 */
const genericMessage = /^操作失败[:：]\s*[A-Z_]+$/
function wireText(value:unknown,limit:number):string {
  if(typeof value!=='string')return ''
  const text=value.replace(/[\u0000-\u001f\u007f]+/g,' ').trim()
  return [...text].slice(0,limit).join('')
}
export function fromWire(value:any,stage:string,id:string,status?:number):Diagnostic {
  const d=diagnostic(code(value?.error,'INTERNAL_ERROR'),code(value?.reason,code(value?.error)),typeof value?.stage==='string'?value.stage:stage,requestId(value?.requestId||id),status)
  const message=wireText(value?.message,200)
  if(message&&!genericMessage.test(message)&&message!==d.reason&&message!==d.error)d.message=message
  const suggestion=wireText(value?.suggestion,240)
  if(suggestion)d.suggestion=suggestion
  if(typeof value?.retryable==='boolean')d.retryable=value.retryable
  return d
}
export function describe(e:unknown,stage='dsh',id?:string):Diagnostic {
  if(e instanceof DiagnosticError)return e.diagnostic
  const chain:unknown[]=[];let cursor:any=e
  for(let i=0;cursor && i<8;i++){chain.push(cursor);cursor=cursor.cause}
  const codes=chain.flatMap((v:any)=>[String(v.code||''),String(v.name||'')])
  let reason='UNKNOWN'
  if(codes.some(v=>['ENOTFOUND','EAI_AGAIN'].includes(v)))reason='DNS_FAILED'
  else if(codes.some(v=>['AbortError','ABORTED'].includes(v)))reason='ABORTED'
  else if(codes.includes('ECONNREFUSED'))reason='CONNECTION_REFUSED'
  else if(codes.some(v=>['ENETUNREACH','EHOSTUNREACH','ENETDOWN'].includes(v)))reason='NETWORK_UNREACHABLE'
  else if(codes.some(v=>['ECONNRESET','EPIPE','ECONNABORTED'].includes(v)))reason='CONNECTION_RESET'
  else if(codes.some(v=>['TimeoutError','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(v)))reason='TIMEOUT'
  else if(codes.includes('CERT_HAS_EXPIRED'))reason='TLS_EXPIRED'
  else if(codes.includes('ERR_TLS_CERT_ALTNAME_INVALID'))reason='TLS_HOSTNAME'
  else if(codes.some(v=>['DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(v)))reason='TLS_UNTRUSTED'
  else if(codes.some(v=>v.startsWith('ERR_SSL')||v.startsWith('ERR_TLS')))reason='TLS_FAILED'
  const raw=e instanceof Error?String(e.message??''):''
  const exact=/^[A-Z_]{3,40}$/.test(raw)?raw:''
  // 异常跨层后可能只剩“操作失败：INVALID_REPOSITORY”这类文本，扫描其中的大写码再匹配一次。
  const tokens=[exact,...(raw.match(/[A-Z][A-Z_]{2,39}/g)??[])].filter(Boolean)
  const network=tokens.map(token=>networkCodes[token]).find(Boolean)
  const known=reason==='UNKNOWN'
    ? (network||tokens.find(token=>messages[token]||reasonGroups[token])||reason)
    : reason
  const error=known==='UNKNOWN'?'INTERNAL_ERROR':(exact||'DEPENDENCY_UNAVAILABLE')
  return diagnostic(error,known,stage,id)
}
/** Only exception types/codes are logged. Messages can contain credentials, SQL or source text. */
export function causes(e:unknown):unknown[] {
  const result:unknown[]=[];let value:any=e
  for(let i=0;value&&i<8;i++){result.push({type:/^[\w.$]{1,100}$/.test(value.name)?value.name:'Error',code:code(value.code),frames:typeof value.stack==='string'?value.stack.split('\n').filter((s:string)=>/^\s+at /.test(s)).slice(0,8).map((s:string)=>s.replace(/\([^)]*\)/g,'(<location>)').slice(0,180)):[]});value=value.cause}
  return result
}
export function report(log:(line:string)=>void,e:unknown,operation:string,stage='dsh',id?:string):Diagnostic {
  const d=describe(e,stage,id)
  const event={time:new Date().toISOString(),level:d.error==='INTERNAL_ERROR'?'ERROR':'WARN',component:'dsh-code-search',operation,...d,causes:causes(e)}
  try{log(JSON.stringify(event))}catch{try{console.error(JSON.stringify({error:'LOG_UNAVAILABLE',requestId:d.requestId,operation}))}catch{/* No functioning output sink remains. */}}
  return d
}
