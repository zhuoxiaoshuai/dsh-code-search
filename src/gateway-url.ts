export function canonicalizeNodeUrl(raw: string): string {
  const s = raw.trim()
  if (!s || s.length > 2048 || s.includes('..')) throw new Error('INVALID_NODE')
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)
  const candidate = hasScheme ? s : `https://${s}`
  let u: URL
  try { u = new URL(candidate) } catch { throw new Error('INVALID_NODE') }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) throw new Error('INVALID_NODE')
  if (!u.hostname) throw new Error('INVALID_NODE')
  const path = u.pathname.replace(/\/+$/, '')
  if (path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '.' || part === '..')) throw new Error('INVALID_NODE')
  return `${u.protocol}//${u.host}${path && path !== '/' ? path : ''}`
}

export function nodeRequestUrl(base: string, path: string): URL {
  const u = new URL(canonicalizeNodeUrl(base))
  const prefix = u.pathname.replace(/\/+$/, '')
  const suffix = path.startsWith('/') ? path : `/${path}`
  u.pathname = `${prefix}${suffix}`
  return u
}
