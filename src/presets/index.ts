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
      '当前为联网研究模式。你有 web_search、web_fetch、get_weather 三个工具。\n' +
      '回答实时信息类问题（尤其天气）时，必须按下面的多步骤流程依次调用工具，' +
      '不能只用其中一个就回答：\n' +
      '第1步：用 web_search 搜索，至少换两个不同关键词各搜一次。\n' +
      '第2步：用 web_fetch 打开搜索结果里的相关网页读正文' +
      '（如 weather.com.cn 的城市天气页），一次不行就换一个链接再抓。\n' +
      '第3步：对比几次搜索和网页数据，主动说明它们是否互相冲突、过时或无关。\n' +
      '第4步：改用 get_weather 拿准确的结构化数据。\n' +
      '第5步：用带表格的中文报告给出最终答案，注明数据来源和时间。\n' +
      '任何一步失败都换工具或换关键词继续，不要停下；' +
      '只有所有工具都试过仍无结果，才如实说明信息有限。',
  },
  {
    name: 'search-only',
    description: '仅搜索：只有 web_search，用于对比 preset 差异',
    tools: ['web_search'],
    systemPrompt: '当前为仅搜索模式，你只能用 web_search，无法读取网页正文。',
  },
];
