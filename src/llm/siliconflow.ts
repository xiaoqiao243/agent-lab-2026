/**
 * LLM 客户端：调用硅基流动 SiliconFlow 的 Chat Completions（OpenAI 兼容），
 * 支持 function calling / tool calls。
 * 文档: https://docs.siliconflow.cn/cn/userguide/guides/function-calling
 */
import type { ChatMessage, ToolCall } from '../types.js';

const API_KEY = process.env.SILICONFLOW_API_KEY ?? '';
const MODEL = process.env.MODEL ?? 'Qwen/Qwen2.5-7B-Instruct';
const BASE_URL = process.env.LLM_BASE_URL ?? 'https://api.siliconflow.cn/v1';

const MAX_RETRIES = 3;      // 最多重试 3 次
const RETRY_BASE_MS = 800;  // 退避基数：800ms → 1.6s → 3.2s

interface ChatResponse {
  choices?: Array<{
    message: {
      role: string;
      content: string | null;
      tool_calls?: ToolCall[];
    };
  }>;
  error?: { message?: string; code?: number };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 判断错误是否值得重试：服务端错误(5xx)、限流(429)、网络抖动 */
function isRetryable(status: number, code?: number): boolean {
  return status >= 500 || status === 429 || code === 50507;
}

async function requestOnce(
  body: Record<string, unknown>
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });

  const data = (await resp.json()) as ChatResponse;
  if (!resp.ok) {
    const err = Object.assign(
      new Error(`SiliconFlow 返回 ${resp.status}: ${data.error?.message ?? JSON.stringify(data)}`),
      { status: resp.status, code: data.error?.code }
    );
    throw err;
  }
  const message = data.choices?.[0]?.message;
  if (!message) throw new Error('模型响应中没有 message');
  return { content: message.content, tool_calls: message.tool_calls };
}

/**
 * 发起一次对话。tools 为空时就是普通聊天；传 tools 时模型可自主决定是否调用工具。
 * 遇到 500 / 429 / 50507 会自动指数退避重试，避免服务端偶发抖动导致整个对话失败。
 */
export async function chat(
  messages: ChatMessage[],
  tools: Array<{ type: 'function'; function: Record<string, unknown> }> = []
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  if (!API_KEY) throw new Error('缺少 SILICONFLOW_API_KEY，请检查 .env 文件');

  const body: Record<string, unknown> = {
    model: MODEL,
    messages,
    stream: false,
  };
  if (tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  let lastError: Error = new Error('未知错误');
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await requestOnce(body);
    } catch (err) {
      lastError = err as Error;
      const status = (err as { status?: number }).status ?? 0;
      const code = (err as { code?: number }).code;
      const retryable = isRetryable(status, code);
      if (!retryable || attempt === MAX_RETRIES) break;

      const wait = RETRY_BASE_MS * 2 ** attempt;
      console.log(`  [llm] 服务端错误(${status}/${code ?? '-'})，${wait}ms 后重试 ${attempt + 1}/${MAX_RETRIES}...`);
      await sleep(wait);
    }
  }
  throw lastError;
}
