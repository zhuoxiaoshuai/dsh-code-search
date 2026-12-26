import { createElement as h, useSyncExternalStore, type ReactNode } from 'react'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { cleanupStack, getUiSession, resolveSeatConversationId } from 'dsh-plugin-kit/client'
import { CodeSearchPage } from './CodeSearchPage.tsx'
import { PluginChatDock, type ChatHostRuntime, type ChatRenderSlot } from '../chat-kit/client/index.tsx'
import { codeSearchChat, CodeSearchChatPanelHost } from './code-search-chat.tsx'

export const name = 'dsh-code-search'
export const inject = ['slots', 'sessions', 'uiSession', 'sidebarRightTabs', 'sidebarRight']

type CodeSearchTabProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderSlots<'code-search.chat.conversation'>

interface CodeSearchClientContext {
  effect(callback: () => (() => void) | void, label?: string): unknown
  sessions: ChatHostRuntime['sessions']
  slots: {
    inject(name: string, effect: () => (() => void)): () => void
    register(options: Record<string, unknown>, component: (props: CodeSearchTabProps) => ReactNode): () => void
  }
  sidebarRightTabs: {
    register(definition: SidebarRightTabDefinition): (() => void) | { dispose(): void }
  }
}

const EMPTY_UI_SNAPSHOT = Object.freeze({})
const noop = () => {}

function PageIcon({size = 16}: {size?: number}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6.8" cy="6.8" r="4.3" stroke="currentColor" strokeWidth="1.2" />
      <path d="M10.2 10.2 14 14" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

export function apply(rawContext: unknown): void {
  const ctx = rawContext as CodeSearchClientContext
  ctx.effect(() => {
    const resources = cleanupStack()
    try {
      const uiCurrent = getUiSession(ctx)?.adapter.current
      const sessionsList = ctx.sessions.list
      function NativeSidebarBody(props: CodeSearchTabProps) {
        const { tab, sidebar } = props.useTabInfo()
        const sessions = useSyncExternalStore(
          fn => sessionsList.subscribe(fn),
          () => sessionsList.getSnapshot(),
          () => sessionsList.getSnapshot(),
        )
        const uiSnapshot = useSyncExternalStore(
          fn => uiCurrent?.subscribe(fn) ?? noop,
          () => uiCurrent?.getSnapshot() ?? EMPTY_UI_SNAPSHOT,
          () => uiCurrent?.getSnapshot() ?? EMPTY_UI_SNAPSHOT,
        )
        const conversationId = resolveSeatConversationId({ sessionList: sessions, uiCurrent: uiSnapshot, propSessionId: props.sessionId })
        if (!conversationId) {
          return h('div', { role: 'status', style: { padding: 16, color: 'var(--dsw-alias-label-secondary, inherit)' } }, '请先选择或开始一个 DSH 对话')
        }
        const runtime: ChatHostRuntime = {
          sessions: ctx.sessions,
          SessionProvider: props.SessionProvider,
          renderSlot: props.renderSlot as unknown as ChatRenderSlot,
        }
        const page = h(CodeSearchPage, {
          conversationId, tabId: tab.id, signal: tab.signal,
          visible: typeof tab.visible === 'boolean' ? tab.visible : undefined,
          navigation: tab.navigation, actions: tab.actions, sidebar,
        })
        const body = h(PluginChatDock, {
          label: '代码检索助手',
          panel: h(CodeSearchChatPanelHost),
        }, page)
        return h(codeSearchChat.HostProvider, { runtime, children: body })
      }
      const definition: SidebarRightTabDefinition = {
        id: 'console',
        kind: 'console',
        title: () => '代码检索',
        guide: [{
          id: 'code-search:guide', order: 40, title: () => '代码检索',
          description: () => '在 DSH 内查看仓库候选、确认分支、检索代码并打开文件。',
          icon: PageIcon,
        }],
      }
      const tabRegistration = ctx.sidebarRightTabs.register(definition)
      resources.add(typeof tabRegistration === 'function' ? tabRegistration : () => tabRegistration.dispose())
      resources.add(codeSearchChat.registerSlots(ctx))
      resources.add(ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
        name: 'sidebar.right.pane.tab', key: 'console',
        children: { 'code-search.chat.conversation': codeSearchChat.conversationChild },
      }, NativeSidebarBody)))
      return resources.dispose
    } catch (error) {
      resources.dispose()
      throw error
    }
  }, 'dsh-code-search: sidebar page')
}