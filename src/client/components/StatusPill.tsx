import { statusText, statusTone } from '../contracts.ts'

const tones = {
  neutral: {background: 'var(--dsw-alias-bg-secondary, #f2f4f7)', color: 'var(--dsw-alias-label-secondary, #667085)'},
  good: {background: '#ecfdf3', color: '#067647'},
  warn: {background: '#fffaeb', color: '#b54708'},
  bad: {background: '#fef3f2', color: '#b42318'},
}

export function StatusPill({status, prefix}: {status: string | undefined; prefix?: string}) {
  const tone = tones[statusTone(status)]
  return (
    <span style={{display: 'inline-flex', alignItems: 'center', height: 22, padding: '0 8px', borderRadius: 999, fontSize: 11, lineHeight: 1, whiteSpace: 'nowrap', ...tone}}>
      {prefix ? `${prefix} · ` : ''}{statusText(status)}
    </span>
  )
}
