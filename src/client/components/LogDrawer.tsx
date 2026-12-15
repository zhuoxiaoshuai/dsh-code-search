import { useState } from 'react'
import { Exchange } from './Exchange.tsx'
import { StatusPill } from './StatusPill.tsx'
import { button, label, panel } from '../styles.ts'
import type { CallLogEntry } from '../state/call-log.ts'

export function LogDrawer({logs, onClear}: {logs: CallLogEntry[]; onClear: () => void}) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<number | null>(null)
  return (
    <div style={{...panel, overflow: 'hidden'}}>
      <div style={{display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px'}}>
        <button type="button" style={button} onClick={() => setOpen(value => !value)}>
          {open ? '收起日志' : `回包日志${logs.length ? ` · ${logs.length}` : ''}`}
        </button>
        {open && logs.length > 0 ? <button type="button" style={button} onClick={onClear}>清空</button> : null}
        <span style={{...label, marginLeft: 'auto'}}>最近 {logs.length}/80 次</span>
      </div>
      {open ? (
        <div style={{borderTop: '1px solid var(--dsw-alias-border-secondary, #e4e7ec)', maxHeight: 360, overflow: 'auto'}}>
          {logs.length === 0 ? <div style={{...label, padding: 10}}>还没有调用。</div> : logs.slice().reverse().map(entry => (
            <div key={entry.id} style={{padding: '7px 9px', borderBottom: '1px solid var(--dsw-alias-border-secondary, #f2f4f7)'}}>
              <div style={{display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap'}}>
                <span style={{fontSize: 11, fontFamily: 'ui-monospace, monospace'}}>{entry.at}</span>
                <StatusPill status={entry.status} prefix={entry.ok ? entry.tool : `${entry.tool} 失败`} />
                <span style={label}>{entry.ms} ms</span>
                <button type="button" style={{...button, height: 22, padding: '0 6px', marginLeft: 'auto'}} onClick={() => setExpanded(current => current === entry.id ? null : entry.id)}>
                  {expanded === entry.id ? '收起' : '请求/返回'}
                </button>
              </div>
              {entry.error ? <div style={{...label, color: 'var(--dsw-alias-label-error, #b42318)', marginTop: 4}}>{entry.error}</div> : null}
              {expanded === entry.id ? (
                <div style={{marginTop: 6}}>
                  <Exchange request={{tool: entry.tool, args: entry.args}} response={entry.response ?? {error: entry.error ?? '没有回包'}} maxHeight={180} />
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
