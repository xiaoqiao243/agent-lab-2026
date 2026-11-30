/**
 * LLM 客户端：调用硅基流动 SiliconFlow 的 Chat Completions（OpenAI 兼容），
 * 支持 function calling / tool calls。
 * 文档: https://docs.siliconflow.cn/cn/userguide/guides/function-calling
 */
import type { ChatMessage, ToolCall } from '../types.js';

const API_KEY = process.env.SILICONFLOW_API_KEY ?? '';
const MODEL = process.env.MODEL ?? 'deepseek-ai/DeepSeek-V4.1-Flash';
const BASE_URL = process.env.LLM_BASE_URL ?? 'https://api.siliconflow.cn/v1';

const MAX_RETRIES = 3;       // 最多重试 3 次
const RETRY_BASE_MS = 800;   // 退避基数：800ms → 1.6s → 3.2s
const TIMEOUT_MS = 25000;    // 单次请求超时（正常 0.7~5s，超过 25s 基本是服务端卡住）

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

type RequestError = Error & { status?: number; code?: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 是否为「请求超时 / 连接中断」类错误 */
function isTimeout(err: Error): boolean {
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /aborted|timeout|terminated|network/i.test(err.message)
  );
}

/** 判断错误是否值得重试：服务端错误(5xx)、限流(429)、超时、已知故障码(50507) */
function isRetryable(err: RequestError): boolean {
  const status = err.status ?? 0;
  return status >= 500 || status === 429 || err.code === 50507 || isTimeout(err);
}

/** 把底层英文报错转成对使用者友好的描述 */
function friendlyError(err: RequestError): string {
  if (isTimeout(err)) {
    return '模型服务响应超时（硅基流动偶发卡顿）。已自动重试仍失败，请稍后再试或换个问题。';
  }
  return `SiliconFlow 返回 ${err.status ?? '?'}${err.code ? `/${err.code}` : ''}: ${err.message}`;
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
    signal: AbortSignal.timeout(TIMEOUT_MS),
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
 * 遇到 500 / 429 / 50507 / 请求超时 会自动指数退避重试，避免服务端偶发抖动导致整个对话失败。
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

  let lastError: RequestError = new Error('未知错误');
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await requestOnce(body);
    } catch (err) {
      lastError = err as RequestError;
      if (!isRetryable(lastError) || attempt === MAX_RETRIES) break;

      const wait = RETRY_BASE_MS * 2 ** attempt;
      const reason = isTimeout(lastError) ? '请求超时' : `服务端错误(${lastError.status}/${lastError.code ?? '-'})`;
      console.log(`  [llm] ${reason}，${wait}ms 后重试 ${attempt + 1}/${MAX_RETRIES}...`);
      await sleep(wait);
    }
  }
  throw new Error(friendlyError(lastError));
}
