/**
 * 全局类型定义。
 * 一个 tool 同时具备「给 LLM 看的 schema」和「真正执行的 handler」。
 */
export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<string>;

export interface Tool {
  schema: ToolSchema;
  handler: ToolHandler;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

/** preset：一组启用的工具名 + 系统提示词片段 */
export interface Preset {
  name: string;
  description: string;
  tools: string[];
  systemPrompt: string;
}
