/**
 * web_fetch 工具：用 Jina Reader 抓取单个网页正文（Markdown）。
 * 用法: GET https://r.jina.ai/<完整URL>  返回 Markdown 正文
 * 文档: https://jina.ai/reader/  —— 免密钥即可用，账号级限速
 */
import type { Tool } from '../types.js';

const JINA_KEY = process.env.JINA_API_KEY ?? '';
const MAX_CONTENT = 6000; // 控制塞进上下文的长度，避免爆 token

async function fetchPage(url: string): Promise<string> {
  const headers: Record<string, string> = { Accept: 'text/plain' };
  if (JINA_KEY) headers.Authorization = `Bearer ${JINA_KEY}`;

  const resp = await fetch(`https://r.jina.ai/${url}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(30000),
  });

  if (!resp.ok) {
    throw new Error(`Jina Reader 返回 ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  }

  const content = await resp.text();
  if (!content || !content.trim()) return '页面没有可提取的正文内容。';

  const clipped =
    content.length > MAX_CONTENT
      ? content.slice(0, MAX_CONTENT) + `\n\n...(已截断，共 ${content.length} 字符)`
      : content;
  return `来源: ${url}\n\n${clipped}`;
}

export const webFetchTool: Tool = {
  schema: {
    type: 'function',
    function: {
      name: 'web_fetch',
      description:
        '抓取指定 URL 的网页正文（Markdown）。当用户给出链接、或搜索结果里' +
        '某条需要展开细读时使用。参数是完整的 http/https URL。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要抓取的完整网页地址，必须以 http:// 或 https:// 开头',
          },
        },
        required: ['url'],
      },
    },
  },
  handler: async (args) => {
    const url = String(args.url ?? '').trim();
    if (!/^https?:\/\//.test(url)) return '错误：url 必须是 http/https 开头的完整地址';
    try {
      return await fetchPage(url);
    } catch (err) {
      return `抓取失败：${(err as Error).message}`;
    }
  },
};
