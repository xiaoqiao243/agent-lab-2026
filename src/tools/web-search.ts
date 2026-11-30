/**
 * web_search 工具：联网搜索，免密钥方案。
 *
 * 采用多后端自动降级策略，依次尝试：
 *   1) Serper     —— 如果配了 SERPER_API_KEY 则优先用（质量最好）
 *   2) Bing       —— https://cn.bing.com/search?q=xxx  免密钥，国内可访问
 *   3) Jina AI    —— https://s.jina.ai/?q=xxx  免密钥，返回 Markdown
 *   4) DuckDuckGo —— https://html.duckduckgo.com/html/?q=xxx  免密钥
 *
 * 好处：不用注册任何账号，哪个后端网络能通用哪个；
 *      国内服务器优先走 Bing，海外服务器走 Jina/DDG，都失败会给清晰提示。
 */
import type { Tool } from '../types.js';

const SERPER_KEY = process.env.SERPER_API_KEY ?? '';
const JINA_KEY = process.env.JINA_API_KEY ?? '';
const MAX_CONTENT = 4000; // 控制塞进模型的长度：太大容易触发服务端 50507

type SearchFn = (query: string, count: number) => Promise<string | null>;

function clip(text: string): string {
  return text.length > MAX_CONTENT
    ? text.slice(0, MAX_CONTENT) + `\n\n...(已截断，共 ${text.length} 字符)`
    : text;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 后端一：Serper（Google 结果，需 key） */
const searchSerper: SearchFn = async (query, count) => {
  if (!SERPER_KEY) return null;
  const resp = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': SERPER_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: Math.min(10, Math.max(1, count)), hl: 'zh-cn' }),
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) throw new Error(`Serper ${resp.status}`);
  const data = (await resp.json()) as {
    organic?: { title: string; link: string; snippet?: string }[];
  };
  const results = data.organic ?? [];
  if (results.length === 0) return null;
  return results
    .slice(0, count)
    .map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.link}\n   摘要: ${r.snippet ?? ''}`)
    .join('\n\n');
};

/** 后端二：Bing 搜索（免密钥，国内服务器可访问） */
const searchBing: SearchFn = async (query, count) => {
  const resp = await fetch(`https://cn.bing.com/search?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(25000),
  });
  if (!resp.ok) throw new Error(`Bing ${resp.status}`);
  const html = await resp.text();

  const lines: string[] = [];
  const itemRe = /<li class="b_algo"[\s\S]*?<\/li>/g;
  let item: RegExpExecArray | null;
  while ((item = itemRe.exec(html)) !== null && lines.length < count) {
    const block = item[0];
    const hrefMatch = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"/);
    const titleMatch = block.match(/<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/);
    if (!hrefMatch || !titleMatch) continue;
    const url = hrefMatch[1];
    const title = stripTags(titleMatch[1]);
    const capMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = capMatch ? stripTags(capMatch[1]) : '';
    lines.push(`${lines.length + 1}. ${title}\n   URL: ${url}\n   摘要: ${snippet}`);
  }
  return lines.length > 0 ? `[来源: Bing]\n\n${lines.join('\n\n')}` : null;
};

/** 后端三：Jina AI Search（免密钥，返回干净的 Markdown） */
const searchJina: SearchFn = async (query) => {
  const headers: Record<string, string> = { Accept: 'text/plain' };
  if (JINA_KEY) headers.Authorization = `Bearer ${JINA_KEY}`;
  const resp = await fetch(`https://s.jina.ai/?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(25000),
  });
  if (!resp.ok) throw new Error(`Jina Search ${resp.status}`);
  const text = (await resp.text()).trim();
  if (!text) return null;
  return `[来源: Jina Search]\n\n${clip(text)}`;
};

/** 后端四：DuckDuckGo HTML（免密钥，解析结果页） */
const searchDuckDuckGo: SearchFn = async (query, count) => {
  const resp = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; agent-lab/1.0)' },
    signal: AbortSignal.timeout(25000),
  });
  if (!resp.ok) throw new Error(`DuckDuckGo ${resp.status}`);
  const html = await resp.text();

  const lines: string[] = [];
  const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null && lines.length < count) {
    let url = match[1];
    const uddg = url.match(/uddg=([^&]+)/);
    if (uddg) {
      try {
        url = decodeURIComponent(uddg[1]);
      } catch {
        /* 保留原链接 */
      }
    }
    const title = stripTags(match[2]);
    const tail = html.slice(match.index, match.index + 2500);
    const snippetMatch = tail.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';
    lines.push(`${lines.length + 1}. ${title}\n   URL: ${url}\n   摘要: ${snippet}`);
  }
  return lines.length > 0 ? `[来源: DuckDuckGo]\n\n${lines.join('\n\n')}` : null;
};

/** 依次尝试各后端，返回第一个成功的结果 */
async function search(query: string, count: number): Promise<string> {
  const backends: { name: string; fn: SearchFn }[] = [
    ...(SERPER_KEY ? [{ name: 'Serper', fn: searchSerper }] : []),
    { name: 'Bing', fn: searchBing },
    { name: 'Jina', fn: searchJina },
    { name: 'DuckDuckGo', fn: searchDuckDuckGo },
  ];

  const errors: string[] = [];
  for (const backend of backends) {
    try {
      const result = await backend.fn(query, count);
      if (result) return result;
      errors.push(`${backend.name}: 无结果`);
    } catch (err) {
      errors.push(`${backend.name}: ${(err as Error).message}`);
    }
  }
  throw new Error(`所有搜索后端均失败（${errors.join('; ')}）`);
}

export const webSearchTool: Tool = {
  schema: {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        '联网搜索网页。当用户询问实时信息、新闻、近期事件、你不确定的事实，' +
        '或明确要求"搜索/查一下"时使用。返回标题、链接和摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '搜索关键词，1-128 个字符',
          },
          count: {
            type: 'integer',
            description: '返回结果条数，1-10，默认 5',
          },
        },
        required: ['query'],
      },
    },
  },
  handler: async (args) => {
    const query = String(args.query ?? '').trim();
    if (!query) return '错误：query 不能为空';
    try {
      return await search(query, Number(args.count ?? 5));
    } catch (err) {
      return `搜索失败：${(err as Error).message}`;
    }
  },
};
