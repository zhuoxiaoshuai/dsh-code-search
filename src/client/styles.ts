import type { CSSProperties } from 'react'

export const label: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-secondary, #667085)',
}

export const title: CSSProperties = {
  fontSize: 14,
  fontWeight: 600,
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-primary, #101828)',
}

export const panel: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-secondary, #e4e7ec)',
  borderRadius: 8,
  background: 'var(--dsw-alias-bg-primary, #ffffff)',
}

export const softPanel: CSSProperties = {
  ...panel,
  background: 'var(--dsw-alias-bg-secondary, #f9fafb)',
}

export const button: CSSProperties = {
  height: 30,
  padding: '0 10px',
  border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-primary, #ffffff)',
  color: 'inherit',
  font: 'inherit',
  fontSize: 12,
  lineHeight: 1,
  cursor: 'pointer',
}

export const primaryButton: CSSProperties = {
  ...button,
  borderColor: 'var(--dsw-alias-brand-primary, #0f766e)',
  background: 'var(--dsw-alias-brand-primary, #0f766e)',
  color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
}

export const input: CSSProperties = {
  height: 30,
  padding: '0 9px',
  border: '1px solid var(--dsw-alias-border-secondary, #d0d5dd)',
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-primary, #ffffff)',
  color: 'inherit',
  font: 'inherit',
  fontSize: 12,
  lineHeight: 1,
  boxSizing: 'border-box',
  minWidth: 0,
}

export const mono: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
}

export const pre: CSSProperties = {
  ...mono,
  margin: 0,
  padding: 10,
  overflow: 'auto',
  border: '1px solid var(--dsw-alias-border-secondary, #e4e7ec)',
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-secondary, #f9fafb)',
  color: 'var(--dsw-alias-label-primary, #101828)',
  fontSize: 11,
  lineHeight: 1.55,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
}
