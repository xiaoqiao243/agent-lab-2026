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
    description: '联网研究：web_search + web_fetch + get_weather',
    tools: ['web_search', 'web_fetch', 'get_weather'],
    systemPrompt:
      '当前为联网研究模式。你有 web_search、web_fetch、get_weather 三个工具：' +
      '先用 web_search 找链接，需要细节再用 web_fetch 读正文。回答时注明信息来源。\n' +
      '复杂检索策略：如果用户问天气/气温/未来几天天气，直接用 get_weather 拿结构化数据，' +
      '不要依赖网页搜索（网页天气数据常常互相冲突或过时）。' +
      '如果你发现先后几次 web_search 的结果互相冲突、来自不同时间、或都是无关页面，' +
      '要主动说明「搜索结果冲突，改用结构化接口」，然后换用更可靠的工具，' +
      '并用表格把数据整理清楚。',
  },
  {
    name: 'search-only',
    description: '仅搜索：只有 web_search，用于对比 preset 差异',
    tools: ['web_search'],
    systemPrompt: '当前为仅搜索模式，你只能用 web_search，无法读取网页正文。',
  },
];
