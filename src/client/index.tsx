import { registerSidebarPage } from 'dsh-plugin-kit/client'
import { CodeSearchPage } from './CodeSearchPage.tsx'

export const name = 'dsh-code-search'
export const inject = ['slots', 'sessions', 'uiSession', 'sidebarRightTabs', 'sidebarRight']

function PageIcon({size = 16}: {size?: number}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6.8" cy="6.8" r="4.3" stroke="currentColor" strokeWidth="1.2" />
      <path d="M10.2 10.2 14 14" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

export function apply(ctx: unknown): void {
  registerSidebarPage(ctx, {
    pluginId: 'dsh-code-search',
    tabId: 'console',
    label: '代码检索',
    description: '在 DSH 内查看仓库候选、确认分支、检索代码并打开文件。',
    icon: PageIcon,
    page: CodeSearchPage,
    order: 40,
    // 只在右侧栏挂页签，不在聊天输入框左侧再放一个同名入口按钮。
    entry: false,
  })
}
