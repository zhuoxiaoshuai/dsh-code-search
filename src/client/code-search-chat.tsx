import React from 'react'
import { BookOpen, Braces, FileText, Search, Server } from 'lucide-react'
import { createPluginChatClient, type ChatTexts } from '../chat-kit/client/index.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** 代码检索右栏的嵌入会话正文，必须处于 SessionProvider 提供的 session 作用域内。 */
    'code-search.chat.conversation': {
      kind: 'single'
      scope: 'session'
    }
  }
}

const CODE_SEARCH_CHAT_TEXTS: Partial<ChatTexts> = {
  panelBadge: '仅代码检索工具',
  inputPlaceholder: '问仓库、分支、代码检索、插件用法或报错排查…',
  homeTitle: '找仓库、搜代码，直接问我',
  homeDescription: ['和主会话一样调用代码检索工具：', '看仓库候选、确认分支、搜关键词、打开并解释源码；也可直接问插件怎么用、报错怎么排查。'],
  suggestions: [
    { icon: BookOpen, text: '这个插件是什么？怎么操作？' },
    { icon: Search, text: '列出节点上的候选仓库' },
    { icon: Braces, text: '在当前仓库里检索某个关键词' },
    { icon: FileText, text: '打开命中文件并解释这段代码' },
    { icon: Server, text: '确认当前搜索节点的连通性' },
  ],
}

/** 代码检索插件的聊天框配置：端点、preset id 与 slotKey 均由插件标识 `code-search` 自动派生。 */
export const codeSearchChat = createPluginChatClient({
  id: 'code-search',
  title: '代码检索助手',
  texts: CODE_SEARCH_CHAT_TEXTS,
  memory: {},
})

/** 右栏助手面板的挂载点：DSH 运行时里渲染聊天面板，预览/旧宿主退回提示。 */
export function CodeSearchChatPanelHost(): React.ReactElement {
  return <codeSearchChat.PanelHost fallback={<div style={{ padding: 16, fontSize: 12 }}>AI 助手需要在 DSH 宿主中运行。</div>} />
}