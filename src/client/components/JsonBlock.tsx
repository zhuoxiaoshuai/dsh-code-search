import { pre } from '../styles.ts'

export function JsonBlock({value, maxHeight}: {value: unknown; maxHeight?: number}) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return <pre style={{...pre, maxHeight: maxHeight ?? 420}}>{text}</pre>
}
