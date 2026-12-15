import type { CandidateOption, CodeRepo, CodeResult, Ask } from '../contracts.ts'

export interface TargetState {
  taskId?: string
  ticket?: string
  repo?: CodeRepo
  branch?: string
  announce?: string
  resolutionId?: string
}

export interface CandidateState {
  status: 'need_repo' | 'need_branch'
  resolutionId: string
  ask: Ask
  taskId?: string
}

export function targetFromResult(result: CodeResult, previous: TargetState): TargetState {
  const taskId = result.taskId ?? previous.taskId
  if (result.status === 'ready') {
    return {
      taskId,
      ticket: result.ticket ?? previous.ticket,
      repo: result.repo ?? previous.repo,
      branch: result.branch ?? previous.branch,
      announce: result.announce,
      resolutionId: previous.resolutionId,
    }
  }
  return {
    ...previous,
    taskId,
    resolutionId: result.resolutionId ?? previous.resolutionId,
  }
}

export function candidateFromResult(result: CodeResult, fallback: TargetState): CandidateState | null {
  if (result.status !== 'need_repo' && result.status !== 'need_branch') return null
  return {
    status: result.status,
    resolutionId: result.resolutionId ?? fallback.resolutionId ?? '',
    ask: result.ask ?? {},
    taskId: result.taskId ?? fallback.taskId,
  }
}

export function firstOption(options: CandidateOption[]): CandidateOption | undefined {
  return options.find(option => option.recommended) ?? options[0]
}

export function mergeSearchMatches(
  current: CodeResult['matches'],
  incoming: CodeResult['matches'],
): CodeResult['matches'] {
  const seen = new Set((current ?? []).map(match => match.ref))
  const appended = (incoming ?? []).filter(match => {
    if (seen.has(match.ref)) return false
    seen.add(match.ref)
    return true
  })
  return [...(current ?? []), ...appended]
}
