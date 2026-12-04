/** Keep the first hit of each path, then fill remaining slots in the original order. */
export function orderMatches<T extends {path?: string}>(matches: T[]): T[] {
  const seen = new Set<string>()
  const first: T[] = []
  const rest: T[] = []
  for (const match of matches) {
    const path = String(match?.path ?? '')
    if (seen.has(path)) rest.push(match)
    else {
      seen.add(path)
      first.push(match)
    }
  }
  return first.concat(rest)
}

export function limitMatches<T extends {path?: string}>(matches: T[], limit: number): {matches: T[]; truncated: boolean} {
  if (matches.length <= limit) return {matches, truncated: false}
  return {matches: orderMatches(matches).slice(0, limit), truncated: true}
}
