/**
 * LLM 客户端：调用硅基流动 SiliconFlow 的 Chat Completions（OpenAI 兼容），
 * 支持 function calling / tool calls。
 * 文档: https://docs.siliconflow.cn/cn/userguide/guides/function-calling
 */
import type { ChatMessage, ToolCall } from '../types.js';

const API_KEY = process.env.SILICONFLOW_API_KEY ?? '';
const MODEL = process.env.MODEL ?? 'Qwen/Qwen2.5-7B-Instruct';
const BASE_URL = process.env.LLM_BASE_URL ?? 'https://api.siliconflow.cn/v1';

interface ChatResponse {
  choices?: Array<{
    message: {
      role: string;
      content: string | null;
      tool_calls?: ToolCall[];
    };
  }>;
  error?: { message?: string };
}

/**
 * 发起一次对话。tools 为空时就是普通聊天；传 tools 时模型可自主决定是否调用工具。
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

  const resp = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = (await resp.json()) as ChatResponse;
  if (!resp.ok) {
    throw new Error(`SiliconFlow 返回 ${resp.status}: ${data.error?.message ?? JSON.stringify(data)}`);
  }
  const message = data.choices?.[0]?.message;
  if (!message) throw new Error('模型响应中没有 message');

  return { content: message.content, tool_calls: message.tool_calls };
}
