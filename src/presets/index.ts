/**
 * preset 定义：每个 preset 是一组工具 + 一段系统提示词。
 * 类似 dsh 里「切换预设 = 换一套插件组合」。
 * 你可以自由增删 preset，这就是作业里「个性化」的空间。
 */
import type { Preset } from '../types.js';

export const presets: Preset[] = [
  {
    name: 'chat',
    description: '纯聊天：不挂载任何工具',
    tools: [],
    systemPrompt: '当前为纯聊天模式，你没有工具可用，请直接基于已有知识回答。',
  },
  {
    name: 'web',
    description: '联网研究：web_search + web_fetch',
    tools: ['web_search', 'web_fetch'],
    systemPrompt:
      '当前为联网研究模式。你有 web_search 和 web_fetch 两个工具：' +
      '先用 web_search 找链接，需要细节再用 web_fetch 读正文。回答时注明信息来源。',
  },
  {
    name: 'search-only',
    description: '仅搜索：只有 web_search，用于对比 preset 差异',
    tools: ['web_search'],
    systemPrompt: '当前为仅搜索模式，你只能用 web_search，无法读取网页正文。',
  },
];
