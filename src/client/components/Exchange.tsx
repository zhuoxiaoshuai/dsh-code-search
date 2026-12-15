import { JsonBlock } from './JsonBlock.tsx'
import { label, panel } from '../styles.ts'

/**
 * 一次工具调用的两面：请求参数与原始返回值。
 * 页面不把回包拆成前端自造字段，排查时能直接对上工具契约。
 */
export function Exchange({request, response, maxHeight = 180}: {request: unknown; response: unknown; maxHeight?: number}) {
  return (
    <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 6}}>
      <div style={{...panel, padding: 8, minWidth: 0}}>
        <div style={{...label, marginBottom: 4}}>请求值</div>
        <JsonBlock value={request} maxHeight={maxHeight} />
      </div>
      <div style={{...panel, padding: 8, minWidth: 0}}>
        <div style={{...label, marginBottom: 4}}>返回值</div>
        <JsonBlock value={response} maxHeight={maxHeight} />
      </div>
    </div>
  )
}
