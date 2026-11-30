/**
 * web_fetch 工具：抓取单个网页的正文。
 *
 * 双后端自动降级（都不需要密钥）：
 *   1) 直连抓取 —— 直接用 fetch 请求目标网页，把 HTML 转成纯文本。
 *      国内高校/政府网站都能直连，不受 Jina 被墙影响。
 *   2) Jina Reader —— https://r.jina.ai/<url>，返回干净的 Markdown。
 *      作为备用：直连失败（反爬/跨域）时尝试，国外站点通常更稳。
 */
import type { Tool } from '../types.js';

const JINA_KEY = process.env.JINA_API_KEY ?? '';
const MAX_CONTENT = 6000; // 控制塞进上下文的长度，避免爆 token

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** 把 HTML 粗略转成可读文本：去脚本/样式/标签，压缩空白，保留换行结构 */
function htmlToText(html: string): string {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br|section|article|table)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    // 常见 HTML 实体
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n');

  // 丢弃"导航菜单"式的单行短行，提高正文密度
  text = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 1)
    .join('\n')
    .trim();

  return text;
}

/** 后端一：直接请求目标 URL，按页面声明的编码解码 */
async function fetchDirect(url: string): Promise<string> {
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) throw new Error(`目标站点返回 ${resp.status}`);

  const buf = await resp.arrayBuffer();
  const ctype = resp.headers.get('content-type') ?? '';
  // 从 Content-Type 或 HTML <meta> 里探测编码，国内老站点常见 gb2312/gbk
  let charset = /charset=([\w-]+)/i.exec(ctype)?.[1]?.toLowerCase() ?? '';
  if (!charset) {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, 2048));
    charset = /charset=["']?([\w-]+)/i.exec(head)?.[1]?.toLowerCase() ?? 'utf-8';
  }
  const decoder = new TextDecoder(/gb2312|gbk/i.test(charset) ? 'gb18030' : charset);
  const html = decoder.decode(buf);

  const text = htmlToText(html);
  if (!text || text.length < 20) throw new Error('页面正文为空或无法提取');
  return text;
}

/** 后端二：Jina Reader（返回 Markdown，国外站点更稳） */
async function fetchJina(url: string): Promise<string> {
  const headers: Record<string, string> = { Accept: 'text/plain', 'User-Agent': UA };
  if (JINA_KEY) headers.Authorization = `Bearer ${JINA_KEY}`;
  const resp = await fetch(`https://r.jina.ai/${url}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(25000),
  });
  if (!resp.ok) throw new Error(`Jina Reader 返回 ${resp.status}`);
  const content = await resp.text();
  if (!content?.trim()) throw new Error('Jina 返回空内容');
  return content;
}

/** 依次尝试：直连 → Jina */
async function fetchPage(url: string): Promise<string> {
  const errors: string[] = [];
  for (const backend of [
    { name: '直连', fn: fetchDirect },
    { name: 'Jina', fn: fetchJina },
  ]) {
    try {
      const content = await backend.fn(url);
      const clipped =
        content.length > MAX_CONTENT
          ? content.slice(0, MAX_CONTENT) + `\n\n...(已截断，共 ${content.length} 字符)`
          : content;
      return `来源: ${url}\n\n${clipped}`;
    } catch (err) {
      errors.push(`${backend.name}: ${(err as Error).message}`);
    }
  }
  throw new Error(errors.join('; '));
}

export const webFetchTool: Tool = {
  schema: {
    type: 'function',
    function: {
      name: 'web_fetch',
      description:
        '抓取指定 URL 的网页正文，返回纯文本。当用户给出链接、或搜索结果里' +
        '某条需要展开细读（例如查看学院师资页面的具体人数）时使用。' +
        '参数是完整的 http/https URL。',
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
