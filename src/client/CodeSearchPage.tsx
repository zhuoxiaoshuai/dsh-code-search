import { useEffect, useRef, useState } from 'react'
import type { PluginPageContext } from 'dsh-plugin-kit/client'
import {
  aliasesOf,
  asCodeResult,
  joinTarget,
  optionsOf,
  shortHash,
  tlsText,
  type BridgeResponse,
  type CandidateOption,
  type CodeResult,
} from './contracts.ts'
import { StatusPill } from './components/StatusPill.tsx'
import { Exchange } from './components/Exchange.tsx'
import { LogDrawer } from './components/LogDrawer.tsx'
import { useToolRunner } from './state/use-tool-runner.ts'
import { firstOption, mergeSearchMatches, targetFromResult, type CandidateState, type TargetState } from './state/target-session.ts'
import { button, input, label, panel, pre, primaryButton, softPanel, title } from './styles.ts'

type Tab = 'target' | 'search' | 'file' | 'tools' | 'verify'

const TABS: {id: Tab; label: string}[] = [
  {id: 'target', label: '目标'},
  {id: 'search', label: '检索'},
  {id: 'file', label: '文件'},
  {id: 'tools', label: '工具'},
  {id: 'verify', label: '验收'},
]

interface VerifyStep {
  name: string
  ok: boolean | null
  detail: string
  request?: unknown
  response?: unknown
}

function errorText(response: BridgeResponse): string {
  return response.error?.code ? `${response.error.code}: ${response.error.message ?? ''}` : (response.error?.message ?? '工具执行失败')
}

function resultNotice(result: CodeResult | null): string {
  if (!result) return ''
  if (result.status === 'ready' || result.status === 'ok' || result.status === 'need_repo' || result.status === 'need_branch') return ''
  return [result.why, result.next].filter(Boolean).join(' ')
}

function asNumber(value: string, fallback: number): number {
  const number = Number.parseInt(value, 10)
  return Number.isFinite(number) ? number : fallback
}

/** 与宿主一致：非环回的明文 http 要单独提示，本机节点不吓人。 */
function plaintextRemote(url: string): boolean {
  let parsed: URL
  try { parsed = new URL(url) } catch { return false }
  if (parsed.protocol !== 'http:') return false
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return false
  return !host.startsWith('127.')
}

function targetArgs(target: TargetState): Record<string, unknown> {
  return target.taskId ? {taskId: target.taskId} : {}
}

function candidateTaskArgs(candidate: CandidateState | null): Record<string, unknown> {
  return candidate?.taskId ? {taskId: candidate.taskId} : {}
}

function OptionList({options, onPick}: {options: CandidateOption[]; onPick: (option: CandidateOption) => void}) {
  if (options.length === 0) return <div style={{...label, padding: 10}}>节点没有返回候选项。</div>
  return (
    <div style={{display: 'grid', gap: 6}}>
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          onClick={() => onPick(option)}
          style={{...softPanel, padding: '8px 10px', textAlign: 'left', font: 'inherit', cursor: 'pointer'}}
        >
          <div style={{display: 'flex', alignItems: 'center', gap: 6}}>
            <span style={{...title, fontSize: 13}}>{option.label}</span>
            {option.recommended ? <span style={{fontSize: 10, color: '#0f766e'}}>推荐</span> : null}
          </div>
          {option.description ? <div style={{...label, marginTop: 2}}>{option.description}</div> : null}
        </button>
      ))}
    </div>
  )
}

function CodeContent({result, hitLine}: {result: CodeResult; hitLine?: number}) {
  const start = result.startLine ?? 1
  const lines = (result.content ?? '').split('\n')
  return (
    <div style={{...panel, overflow: 'auto', maxHeight: 500}}>
      {lines.map((line, index) => {
        const lineNo = start + index
        const active = hitLine === lineNo
        return (
          <div key={`${lineNo}-${index}`} style={{display: 'grid', gridTemplateColumns: '48px minmax(0,1fr)', background: active ? 'var(--dsw-alias-bg-tertiary, #f0fdfa)' : undefined, borderLeft: active ? '3px solid #0f766e' : '3px solid transparent'}}>
            <div style={{...pre, padding: '2px 8px', border: 0, borderRadius: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary, #98a2b3)', textAlign: 'right', userSelect: 'none'}}>{lineNo}</div>
            <div style={{...pre, padding: '2px 8px', border: 0, borderRadius: 0, background: 'transparent', whiteSpace: 'pre'}}>{line || ' '}</div>
          </div>
        )
      })}
      {result.contentTruncated ? <div style={{...label, padding: 8, borderTop: '1px solid var(--dsw-alias-border-secondary, #e4e7ec)'}}>内容已截断（{result.contentChars ?? 0} 字符）。</div> : null}
    </div>
  )
}

export function CodeSearchPage({conversationId, tabId}: PluginPageContext) {
  const runner = useToolRunner(conversationId, tabId)
  const [tab, setTab] = useState<Tab>('target')
  const [target, setTarget] = useState<TargetState>({})
  const [candidate, setCandidate] = useState<CandidateState | null>(null)
  const [notice, setNotice] = useState('')
  const [phase, setPhase] = useState<'idle' | 'loading'>('idle')
  const [lastCall, setLastCall] = useState<{tool: string; request: unknown; response: unknown; error?: string} | null>(null)
  const [branchInput, setBranchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResult, setSearchResult] = useState<CodeResult | null>(null)
  const [fileRef, setFileRef] = useState('')
  const [fileBefore, setFileBefore] = useState('5')
  const [fileAfter, setFileAfter] = useState('5')
  const [fileResult, setFileResult] = useState<CodeResult | null>(null)
  const [fileHitLine, setFileHitLine] = useState<number | undefined>()
  const [batchRefs, setBatchRefs] = useState('')
  const [batchResult, setBatchResult] = useState<CodeResult | null>(null)
  const [serverResult, setServerResult] = useState<CodeResult | null>(null)
  const [aliasResult, setAliasResult] = useState<CodeResult | null>(null)
  const [toolsError, setToolsError] = useState('')
  const [nodeUrlInput, setNodeUrlInput] = useState('')
  const [nodeNotice, setNodeNotice] = useState('')
  const [pendingNode, setPendingNode] = useState<{kind: 'save'; url: string} | {kind: 'reset'} | null>(null)
  const [verifySteps, setVerifySteps] = useState<VerifyStep[]>([])
  const [verifyRunning, setVerifyRunning] = useState(false)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === '/' && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) {
        event.preventDefault()
        setTab('search')
        searchInputRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  const matches = searchResult?.matches ?? []
  const searchStatus = searchResult?.status
  const targetLabel = joinTarget(target.repo, target.branch)
  const busy = phase === 'loading' || verifyRunning

  function absorb(result: CodeResult) {
    const next = targetFromResult(result, target)
    setTarget(next)
    if (result.status === 'ready') setCandidate(null)
    else {
      const nextCandidate = result.status === 'need_repo' || result.status === 'need_branch'
        ? {status: result.status, resolutionId: result.resolutionId ?? next.resolutionId ?? '', ask: result.ask ?? {}, taskId: result.taskId ?? next.taskId}
        : null
      if (nextCandidate) setCandidate(nextCandidate as CandidateState)
    }
  }

  async function performCode(args: Record<string, unknown>): Promise<CodeResult | null> {
    setPhase('loading')
    setNotice('')
    try {
      const response = await runner.call('code', args)
      setLastCall({tool: 'code', request: args, response})
      if (!response.ok) {
        setNotice(errorText(response))
        return null
      }
      const result = asCodeResult(response.result)
      if (!result) {
        setNotice('工具回包不是对象。')
        return null
      }
      absorb(result)
      setNotice(resultNotice(result))
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLastCall({tool: 'code', request: args, response: null, error: message})
      setNotice(message)
      return null
    } finally {
      setPhase('idle')
    }
  }

  async function performTool(name: 'code_server' | 'code_alias', args: Record<string, unknown>): Promise<CodeResult | null> {
    try {
      const response = await runner.call(name, args)
      setLastCall({tool: name, request: args, response})
      if (!response.ok) {
        setToolsError(errorText(response))
        return null
      }
      return asCodeResult(response.result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setLastCall({tool: name, request: args, response: null, error: message})
      setToolsError(message)
      return null
    }
  }

  async function loadRepos() {
    await performCode({})
  }

  async function pickRepo(option: CandidateOption) {
    if (!candidate) return
    await performCode({
      resolutionId: candidate.resolutionId,
      optionValue: option.value,
      ...candidateTaskArgs(candidate),
    })
  }

  async function pickBranch(option: CandidateOption) {
    if (!candidate) return
    await performCode({
      resolutionId: candidate.resolutionId,
      optionValue: option.value,
      ...candidateTaskArgs(candidate),
    })
  }

  async function submitBranch() {
    if (!candidate) return
    const branch = branchInput.trim()
    if (!branch) {
      setNotice('先输入分支名。')
      return
    }
    await performCode({
      resolutionId: candidate.resolutionId,
      branch,
      ...candidateTaskArgs(candidate),
    })
    setBranchInput('')
  }

  async function runSearch() {
    const query = searchQuery.trim()
    if (!query) {
      setNotice('先输入检索词。')
      return
    }
    if (!target.taskId) {
      setNotice('先完成目标确认，再检索。')
      setTab('target')
      return
    }
    const result = await performCode({query, ...targetArgs(target)})
    if (result) {
      setSearchResult(result)
      if (result.status === 'need_repo' || result.status === 'need_branch') setTab('target')
    }
  }

  async function loadMore() {
    if (!target.taskId || !searchResult?.more?.cursor) return
    const result = await performCode({cursor: searchResult.more.cursor, ...targetArgs(target)})
    if (!result) return
    if (result.status === 'ready') {
      setSearchResult({...result, matches: mergeSearchMatches(searchResult.matches, result.matches)})
    } else setSearchResult(result)
  }

  async function openFile(ref = fileRef, hitLine?: number) {
    const clean = ref.trim()
    if (!clean) {
      setNotice('先输入 f_ 引用。')
      return
    }
    setFileRef(clean)
    setFileHitLine(hitLine)
    if (!target.taskId) {
      setNotice('先完成目标确认，再按 ref 打开。')
      setTab('target')
      return
    }
    const result = await performCode({
      ref: clean,
      before: asNumber(fileBefore, 5),
      after: asNumber(fileAfter, 5),
      ...targetArgs(target),
    })
    if (result) setFileResult(result)
  }

  async function openBatch() {
    if (!target.taskId) {
      setNotice('先完成目标确认，再批量打开。')
      return
    }
    const refs = batchRefs.split(/[\s,]+/).map(item => item.trim()).filter(Boolean).slice(0, 3)
    if (refs.length === 0) {
      setNotice('至少输入一个 f_ 引用。')
      return
    }
    const result = await performCode({refs, ...targetArgs(target)})
    if (result) setBatchResult(result)
  }

  async function loadTools() {
    setToolsError('')
    setNodeNotice('')
    const server = await performTool('code_server', {stats: true})
    if (server) {
      setServerResult(server)
      setNodeUrlInput(server.nodeUrl ?? '')
    }
    const alias = await performTool('code_alias', {})
    if (alias) setAliasResult(alias)
  }

  async function saveNode() {
    const url = nodeUrlInput.trim()
    if (!url) {
      setNodeNotice('先输入节点地址，例如 http://127.0.0.1:4319。')
      return
    }
    setNodeNotice('')
    setPendingNode({kind: 'save', url})
  }

  async function resetNode() {
    setNodeNotice('')
    setPendingNode({kind: 'reset'})
  }

  /**
   * 页面桥的调用没有对话回合，宿主审批无处路由（approval.request 在回合外直接抛错）。
   * 改地址因此由页面自己二次确认：这里带 confirmed:true 才落盘，工具侧也只认这个标记。
   */
  async function applyNodeChange() {
    if (!pendingNode) return
    const args: Record<string, unknown> = pendingNode.kind === 'save'
      ? {nodeUrl: pendingNode.url, confirmed: true}
      : {reset: true, confirmed: true}
    setPendingNode(null)
    setNodeNotice('正在写入…')
    const result = await performTool('code_server', args)
    if (!result) {
      setNodeNotice(toolsError || '设置失败。')
      return
    }
    setServerResult(result)
    if (result.status === 'denied') setNodeNotice(result.reason ?? result.why ?? '地址未更改。')
    else {
      setNodeUrlInput(result.nodeUrl ?? '')
      const base = result.nodeUrl ? `当前节点：${result.nodeUrl}` : '已清除已保存地址，当前未配置节点。'
      setNodeNotice(result.reachable === false ? `${base}；但校验没通过：${result.why ?? '节点没有响应'}` : base)
    }
  }

  async function runVerify() {
    setVerifyRunning(true)
    setVerifySteps([])
    const steps: VerifyStep[] = []
    const add = (step: VerifyStep) => {
      steps.push(step)
      setVerifySteps([...steps])
    }
    const call = async (name: 'code' | 'code_server', args: Record<string, unknown>, labelText: string, check?: (result: CodeResult) => boolean) => {
      try {
        const response = await runner.call(name, args)
        if (!response.ok) {
          add({name: labelText, ok: false, detail: errorText(response), request: args, response})
          return null
        }
        const result = asCodeResult(response.result)
        if (!result) {
          add({name: labelText, ok: false, detail: '工具回包不是对象。', request: args, response})
          return null
        }
        const ok = check ? check(result) : true
        add({name: labelText, ok, detail: result.status ? `${result.status}${result.why ? ` · ${result.why}` : ''}` : '已返回', request: args, response})
        return result
      } catch (error) {
        add({name: labelText, ok: false, detail: error instanceof Error ? error.message : String(error), request: args})
        return null
      }
    }

    try {
      let result = await call('code', {}, '读取仓库候选', value => value.status === 'need_repo' || value.status === 'need_branch' || value.status === 'ready')
      let taskId = result?.taskId
      if (result?.status === 'need_repo') {
        const repo = firstOption(optionsOf(result))
        if (!repo) {
          add({name: '选择仓库', ok: null, detail: '没有仓库候选，跳过', request: result})
          return
        }
        result = await call('code', {resolutionId: result.resolutionId, optionValue: repo.value, ...(taskId ? {taskId} : {})}, '选择仓库', value => value.status === 'need_branch' || value.status === 'ready')
        taskId = result?.taskId ?? taskId
      }
      if (result?.status === 'need_branch') {
        const branch = firstOption(optionsOf(result))
        if (!branch) {
          add({name: '确认分支', ok: null, detail: '没有分支候选，跳过', request: result})
          return
        }
        result = await call('code', {resolutionId: result.resolutionId, optionValue: branch.value, ...(taskId ? {taskId} : {})}, '确认分支', value => value.status === 'ready')
        taskId = result?.taskId ?? taskId
      }
      if (result?.status !== 'ready') {
        add({name: '目标确认', ok: false, detail: `目标未就绪：${result?.status ?? '无回包'}`})
        return
      }
      if (result) setTarget(previous => targetFromResult(result, previous))
      const search = await call('code', {query: 'order', taskId}, '检索 order', value => value.status === 'ready')
      const refs = search?.matches?.map(match => match.ref) ?? []
      if (refs.length === 0) {
        add({name: '打开命中', ok: null, detail: '没有命中，跳过后续打开检查', request: search})
        return
      }
      await call('code', {ref: refs[0], taskId}, '按 ref 打开', value => value.status === 'ok' && typeof value.content === 'string' && value.content.length > 0)
      await call('code', {ref: refs[0], after: 999, taskId}, '非法窗口', value => value.status === 'invalid')
      await call('code', {ref: 'f_00000000', taskId}, '过期 ref', value => value.status === 'expired')
      await call('code', {refs: refs.slice(0, 3), taskId}, '批量打开', value => value.status === 'ok' || value.status === 'unknown')
    } finally {
      setVerifyRunning(false)
    }
  }

  return (
    <div style={{height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10, boxSizing: 'border-box', padding: 14, overflow: 'auto'}}>
      <div style={{display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap'}}>
        <div style={{minWidth: 0, flex: 1}}>
          <div style={{...title, fontSize: 18}}>代码检索</div>
          <div style={{...label, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{targetLabel}</div>
        </div>
        <div style={{display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap'}}>
          <StatusPill status={target.branch ? 'ready' : candidate?.status} />
          <button type="button" style={button} disabled={busy} onClick={() => void loadRepos()}>刷新候选</button>
        </div>
      </div>

      <div style={{display: 'flex', gap: 4, flexWrap: 'wrap'}}>
        {TABS.map(item => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            style={{
              height: 30,
              padding: '0 11px',
              border: tab === item.id ? '1px solid #0f766e' : '1px solid var(--dsw-alias-border-secondary, #e4e7ec)',
              borderRadius: 6,
              background: tab === item.id ? '#0f766e' : 'var(--dsw-alias-bg-primary, #fff)',
              color: tab === item.id ? '#fff' : 'inherit',
              font: 'inherit',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            {item.label}
          </button>
        ))}
        <span style={{...label, marginLeft: 'auto', alignSelf: 'center'}}>{busy ? '执行中…' : `会话 ${conversationId.slice(-8)}`}</span>
      </div>

      {notice ? <div style={{...softPanel, padding: '7px 9px', color: 'var(--dsw-alias-label-warning, #b54708)', fontSize: 12, lineHeight: 1.5}}>{notice}</div> : null}

      {lastCall ? (
        <div style={{display: 'grid', gap: 5}}>
          <div style={{...label, display: 'flex', alignItems: 'center', gap: 6}}>
            <span>最近一次调用</span>
            <StatusPill status={lastCall.error ? 'error' : 'ok'} prefix={lastCall.tool} />
          </div>
          <Exchange
            request={{tool: lastCall.tool, args: lastCall.request}}
            response={lastCall.response ?? {error: lastCall.error ?? '没有回包'}}
            maxHeight={180}
          />
        </div>
      ) : null}

      {tab === 'target' ? (
        <div style={{display: 'grid', gap: 8}}>
          {candidate ? (
            <div style={{...panel, padding: 10, display: 'grid', gap: 8}}>
              <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                <div style={title}>{candidate.status === 'need_repo' ? '选择仓库' : '确认分支'}</div>
                <span style={label}>{candidate.ask.total !== undefined ? `共 ${candidate.ask.total}` : ''}</span>
              </div>
              <OptionList options={candidate.ask.options ?? []} onPick={option => candidate.status === 'need_repo' ? void pickRepo(option) : void pickBranch(option)} />
              {candidate.status === 'need_branch' ? (
                <div style={{display: 'flex', gap: 6, alignItems: 'center'}}>
                  <input style={{...input, flex: 1}} value={branchInput} onChange={event => setBranchInput(event.target.value)} placeholder="候选外分支，例如 main" onKeyDown={event => { if (event.key === 'Enter') void submitBranch() }} />
                  <button type="button" style={button} disabled={busy} onClick={() => void submitBranch()}>按分支名确认</button>
                </div>
              ) : null}
              {candidate.ask.hasMore ? <div style={label}>候选还有下一页；当前建议窗口只展示已有候选。</div> : null}
            </div>
          ) : target.branch ? (
            <div style={{...panel, padding: 10, display: 'grid', gap: 6}}>
              <div style={{display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center'}}>
                <StatusPill status="ready" />
                <span style={title}>{target.repo?.name ?? '已确认仓库'} / {target.branch}</span>
              </div>
              {target.repo?.gitUrl ? <div style={{...label, ...pre, padding: 0, border: 0, background: 'transparent'}}>{target.repo.gitUrl}</div> : null}
              {target.announce ? <div style={{...label}}>{target.announce}</div> : null}
              <div style={{display: 'flex', gap: 12, flexWrap: 'wrap'}}>
                {target.taskId ? <span style={label}>taskId · <code>{target.taskId}</code></span> : null}
                {target.ticket ? <span style={label}>ticket · {target.ticket.slice(0, 24)}…</span> : null}
              </div>
              <div style={{display: 'flex', gap: 6, marginTop: 2}}>
                <button type="button" style={primaryButton} onClick={() => setTab('search')}>去检索</button>
                <button type="button" style={button} disabled={busy} onClick={() => void loadRepos()}>重新选目标</button>
              </div>
            </div>
          ) : (
            <div style={{...panel, padding: 12, display: 'grid', gap: 8}}>
              <div style={title}>先确认一个仓库和分支</div>
              <div style={label}>页面会调用 code({}) 取候选；选中仓库后再走分支确认。不会用前端假数据。</div>
              <button type="button" style={primaryButton} disabled={busy} onClick={() => void loadRepos()}>读取仓库候选</button>
            </div>
          )}
        </div>
      ) : null}

      {tab === 'search' ? (
        <div style={{display: 'grid', gap: 8}}>
          <div style={{display: 'flex', gap: 6}}>
            <input ref={searchInputRef} style={{...input, flex: 1}} value={searchQuery} onChange={event => setSearchQuery(event.target.value)} placeholder="检索词；按 / 聚焦" onKeyDown={event => { if (event.key === 'Enter') void runSearch() }} />
            <button type="button" style={primaryButton} disabled={busy} onClick={() => void runSearch()}>检索</button>
          </div>
          {!target.taskId ? <div style={{...label}}>还没有 taskId；先到「目标」页完成确认。</div> : null}
          {searchStatus ? <div style={{display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap'}}><StatusPill status={searchStatus} /><span style={label}>{searchResult?.total !== undefined ? `总命中 ${searchResult.total}` : ''}{searchResult?.more?.remaining !== undefined ? `，剩余 ${searchResult.more.remaining}` : ''}</span></div> : null}
          {searchStatus && searchStatus !== 'ready' && searchResult?.why ? <div style={{...softPanel, padding: 8, fontSize: 12, lineHeight: 1.5}}>{searchResult.why} {searchResult.next ?? ''}</div> : null}
          <div style={{display: 'grid', gap: 5}}>
            {matches.map(match => (
              <div key={match.ref} style={{...panel, padding: 8, display: 'grid', gap: 3}}>
                <div style={{display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap'}}>
                  <button type="button" style={{...button, height: 24, padding: '0 7px'}} onClick={() => {
                    setFileRef(match.ref)
                    setFileHitLine(match.line)
                    setTab('file')
                    void openFile(match.ref, match.line)
                  }}>打开</button>
                  <span style={{...pre, padding: 0, border: 0, background: 'transparent', fontSize: 11}}>{match.path}:{match.line}</span>
                  <span style={{...label, marginLeft: 'auto'}}>{shortHash(match.commit)}</span>
                  <button type="button" style={{...button, height: 22, padding: '0 6px'}} onClick={() => void navigator.clipboard?.writeText(match.ref)}>{match.ref}</button>
                </div>
                {match.preview ? <div style={{...pre, padding: 0, border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary, #667085)', maxHeight: 44, overflow: 'hidden'}}>{match.preview}</div> : null}
              </div>
            ))}
          </div>
          {searchResult?.more?.cursor ? <button type="button" style={button} disabled={busy} onClick={() => void loadMore()}>续页 · {searchResult.more.remaining ?? ''}</button> : null}
        </div>
      ) : null}

      {tab === 'file' ? (
        <div style={{display: 'grid', gap: 8}}>
          <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
            <input style={{...input, flex: '1 1 220px'}} value={fileRef} onChange={event => setFileRef(event.target.value)} placeholder="f_ 引用" onKeyDown={event => { if (event.key === 'Enter') void openFile() }} />
            <input style={{...input, width: 62}} value={fileBefore} onChange={event => setFileBefore(event.target.value)} placeholder="前" title="前文行数" />
            <input style={{...input, width: 62}} value={fileAfter} onChange={event => setFileAfter(event.target.value)} placeholder="后" title="后文行数" />
            <button type="button" style={primaryButton} disabled={busy} onClick={() => void openFile()}>打开</button>
            <button type="button" style={button} onClick={() => void navigator.clipboard?.writeText(fileRef)}>复制 ref</button>
          </div>
          {fileResult?.status === 'ok' ? (
            <div style={{display: 'grid', gap: 6}}>
              <div style={{display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap'}}>
                <StatusPill status="ok" />
                <span style={{...title, fontSize: 13}}>{fileResult.path}</span>
                <span style={label}>{fileResult.startLine}–{fileResult.endLine} · {shortHash(fileResult.commit)} · {fileResult.contentChars ?? 0} 字符</span>
              </div>
              <CodeContent result={fileResult} hitLine={fileHitLine} />
              {fileResult.sourceTaskId ? <div style={label}>来源任务 {fileResult.sourceTaskId}</div> : null}
            </div>
          ) : fileResult ? (
            <div style={{...softPanel, padding: 8, display: 'grid', gap: 6}}>
              <StatusPill status={fileResult.status} />
              <div style={{fontSize: 12, lineHeight: 1.5}}>{fileResult.why ?? fileResult.message ?? '没有可用内容'}</div>
              {fileResult.next ? <div style={label}>{fileResult.next}</div> : null}
            </div>
          ) : <div style={label}>输入检索返回的 ref；页面会按 ref、before、after、taskId 调 code。</div>}

          <div style={{...panel, padding: 9, display: 'grid', gap: 6}}>
            <div style={title}>批量打开（最多 3 个）</div>
            <textarea style={{...input, height: 54, padding: '6px 8px', resize: 'vertical'}} value={batchRefs} onChange={event => setBatchRefs(event.target.value)} placeholder="f_xxx, f_yyy, f_zzz" />
            <button type="button" style={button} disabled={busy} onClick={() => void openBatch()}>批量打开</button>
            {batchResult ? (
              <div style={{display: 'grid', gap: 4}}>
                <StatusPill status={batchResult.status} prefix={`${batchResult.opened ?? 0}/${batchResult.count ?? 0}`} />
                {(batchResult.results ?? []).map((item, index) => (
                  <div key={`${item.ref ?? index}`} style={{...softPanel, padding: 6, display: 'grid', gap: 3}}>
                    <div style={{display: 'flex', gap: 6, alignItems: 'center'}}><StatusPill status={item.status} /><span style={{...pre, padding: 0, border: 0, background: 'transparent', fontSize: 11}}>{item.path ?? item.ref}</span></div>
                    {item.why ? <div style={label}>{item.why}</div> : null}
                    {item.content ? <div style={{...pre, maxHeight: 100, overflow: 'auto'}}>{item.content}</div> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === 'tools' ? (
        <div style={{display: 'grid', gap: 8}}>
          <div style={{display: 'flex', gap: 6, flexWrap: 'wrap'}}>
            <button type="button" style={primaryButton} onClick={() => void loadTools()}>校验节点并读别名</button>
            <span style={{...label, alignSelf: 'center'}}>读地址会真的向节点发一次 /repos；改地址、清地址要点「确认修改」（页面内二次确认）</span>
          </div>
          {toolsError ? <div style={{...softPanel, padding: 8, fontSize: 12}}>{toolsError}</div> : null}
          <div style={{...panel, padding: 9, display: 'grid', gap: 6}}>
            <div style={title}>服务端地址</div>
            {serverResult ? (
              <div style={{display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap'}}>
                <StatusPill status={serverResult.status ?? serverResult.probe?.status ?? (serverResult.reachable === false ? 'unavailable' : 'ok')} />
                <span style={{...pre, padding: 0, border: 0, background: 'transparent', fontSize: 12}}>{serverResult.nodeUrl || '（未配置）'}</span>
                {serverResult.source ? <span style={label}>来源：{serverResult.source}</span> : null}
                {tlsText(serverResult.tlsVerify) ? <span style={label}>TLS：{tlsText(serverResult.tlsVerify)}</span> : null}
              </div>
            ) : <div style={label}>还没读取。点「校验节点并读别名」会调用 code_server 并真的请求一次节点，不改任何配置。</div>}
            {serverResult ? (
              <div style={label}>
                {serverResult.reachable === true
                  ? `连通性：可达 · /repos ${serverResult.probe?.ms ?? '?'} ms · 返回 ${serverResult.probe?.repos ?? 0} 个仓库`
                  : !serverResult.nodeUrl
                    ? '连通性：未测试，还没有配置节点地址。'
                    : serverResult.probe?.status === 'error'
                      ? `连通性：节点有响应，但请求失败 · ${serverResult.why ?? '节点没有给出原因'}`
                      : `连通性：不可达 · ${serverResult.why ?? serverResult.reason ?? '节点没有给出原因'}`}
              </div>
            ) : null}
            <div style={{display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2}}>
              <input style={{...input, flex: '1 1 260px'}} value={nodeUrlInput} onChange={event => setNodeUrlInput(event.target.value)} placeholder="http://host:port" onKeyDown={event => { if (event.key === 'Enter') void saveNode() }} />
              <button type="button" style={primaryButton} disabled={busy} onClick={() => void saveNode()}>保存地址</button>
              <button type="button" style={button} disabled={busy} onClick={() => void resetNode()}>清除已保存</button>
            </div>
            {pendingNode ? (
              <div style={{...softPanel, padding: 8, fontSize: 12, lineHeight: 1.6, display: 'grid', gap: 6}}>
                <div style={{fontWeight: 600}}>确认修改节点地址</div>
                <div>
                  {pendingNode.kind === 'save'
                    ? <>改为 <span style={{fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace'}}>{pendingNode.url}</span>：此后检索的仓库名与读出的源码都会发往该地址。</>
                    : <>清除已保存地址，回退到配置里的地址（当前 {serverResult?.nodeUrl || '未配置'}）。</>}
                </div>
                <div style={label}>宿主审批只在对话回合内存在，页面桥拿不到，所以改地址由页面自己确认：点「确认修改」即视为你本人批准这次修改。</div>
                <div style={label}>
                  {serverResult?.tlsVerify === 'verify' ? '传输：校验证书。' : '传输：不校验证书（自签名节点仍可用，但无法识别中间人）。'}
                  {pendingNode.kind === 'save' && plaintextRemote(pendingNode.url) ? ' 明文 http：仓库名与源码在网络上不加密。' : ''}
                </div>
                <div style={{display: 'flex', gap: 6}}>
                  <button type="button" style={primaryButton} disabled={busy} onClick={() => void applyNodeChange()}>确认修改</button>
                  <button type="button" style={button} onClick={() => setPendingNode(null)}>取消</button>
                </div>
              </div>
            ) : null}
            {nodeNotice ? <div style={{...softPanel, padding: 7, fontSize: 12, lineHeight: 1.5}}>{nodeNotice}</div> : null}
            <div style={label}>地址会先规范化；页面里改地址走「确认修改」二次确认，被拒绝时保持原值。改完地址后，目标与检索需要重新确认。</div>
          </div>
          <div style={{...panel, padding: 9, display: 'grid', gap: 6}}>
            <div style={title}>别名</div>
            {aliasResult ? (
              <div style={{display: 'grid', gap: 4}}>
                <div style={{display: 'flex', alignItems: 'center', gap: 8}}>
                  <StatusPill status={aliasResult.status ?? 'ok'} />
                  <span style={label}>共 {aliasesOf(aliasResult).length} 条</span>
                  {typeof aliasResult.skippedAliases === 'number' && aliasResult.skippedAliases > 0 ? <span style={label}>跳过 {aliasResult.skippedAliases} 条</span> : null}
                </div>
                {aliasesOf(aliasResult).length === 0 ? <div style={label}>还没有别名。</div> : null}
                {aliasesOf(aliasResult).map(row => (
                  <div key={row.name} style={{...softPanel, padding: '5px 7px', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center'}}>
                    <span style={{...pre, padding: 0, border: 0, background: 'transparent', fontSize: 12}}>{row.name}</span>
                    {row.branch ? <span style={label}>{row.branch}</span> : null}
                    {row.gitUrl ? <span style={{...label, marginLeft: 'auto'}}>{row.gitUrl}</span> : null}
                  </div>
                ))}
              </div>
            ) : <div style={label}>还没读取。写别名会改真实 DSH 配置，页面默认不写。</div>}
          </div>
          <div style={{...panel, padding: 9, display: 'grid', gap: 6}}>
            <div style={title}>参数与状态</div>
            <div style={label}>code 参数：text / repo / branch / query / ref / refs / before / after / taskId / resolutionId / optionValue / cursor / page / pageSize</div>
            <div style={label}>状态：ready · ok · indexing · need_repo · need_branch · unknown · invalid · expired · not_found · denied · unavailable · error · aborted</div>
          </div>
        </div>
      ) : null}

      {tab === 'verify' ? (
        <div style={{display: 'grid', gap: 8}}>
          <div style={{...panel, padding: 9, display: 'grid', gap: 6}}>
            <div style={title}>当前节点核心验收</div>
            <div style={label}>顺序调用 code：取仓库 → 选分支 → 检索 order → 按 ref 打开 → 非法窗口 → expired → 批量打开。没有仓库/命中时标记跳过，不算通过。</div>
            <button type="button" style={primaryButton} disabled={verifyRunning} onClick={() => void runVerify()}>{verifyRunning ? '验收中…' : '开始验收'}</button>
            <div style={label}>这是页面级契约验证，不替代 npm test 和真实模型 headless 会话。</div>
          </div>
          {verifySteps.length > 0 ? (
            <div style={{display: 'grid', gap: 5}}>
              {verifySteps.map((step, index) => (
                <div key={`${step.name}-${index}`} style={{...panel, padding: 8, display: 'grid', gap: 4}}>
                  <div style={{display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap'}}>
                    <span style={{...title, fontSize: 13}}>{index + 1}. {step.name}</span>
                    <StatusPill status={step.ok === null ? 'unknown' : step.ok ? 'ok' : 'error'} />
                    <span style={{...label, marginLeft: 'auto'}}>{step.detail}</span>
                  </div>
                  {step.request || step.response ? <Exchange request={step.request} response={step.response} maxHeight={120} /> : null}
                </div>
              ))}
            </div>
          ) : <div style={label}>还没有验收记录。</div>}
        </div>
      ) : null}

      <LogDrawer logs={runner.logs} onClear={runner.clearLogs} />
    </div>
  )
}
