/**
 * 最小形态 agent：ReAct 风格的「思考 → 调工具 → 再回答」循环。
 * 这就是 dsh core 最核心的部分：模型负责决策，harness 负责执行工具并回灌结果。
 */
import type { ChatMessage, ToolCall } from '../types.js';
import { chat } from '../llm/siliconflow.js';
import type { PluginManager } from './plugin-manager.js';

const MAX_TURNS = 6; // 防止工具调用死循环

export class Agent {
  private history: ChatMessage[] = [];

  constructor(private readonly plugins: PluginManager) {}

  /** 每轮对话开始时，用当前 preset 的系统提示词重置历史 */
  private seed(): void {
    const preset = this.plugins.getCurrentPreset();
    this.history = [
      {
        role: 'system',
        content:
          '你是一个严谨的中文研究助手。回答要基于事实、简洁明了。' +
          '当需要实时信息或网页内容时，主动调用提供的工具，不要凭空编造。\n\n' +
          preset.systemPrompt,
      },
    ];
  }

  /** 执行模型给出的一组 tool calls，把结果作为 tool 消息回灌 */
  private async runTools(calls: ToolCall[]): Promise<void> {
    for (const call of calls) {
      const name = call.function.name;
      const handler = this.plugins.getHandler(name);
      let result: string;

      if (!handler) {
        result = `错误：工具 ${name} 在当前 preset 中不可用`;
      } else {
        try {
          const args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
          result = await handler(args);
        } catch (err) {
          result = `工具执行异常：${(err as Error).message}`;
        }
      }

      console.log(`  [tool] ${name} -> ${result.slice(0, 160).replace(/\n/g, ' ')}...`);
      this.history.push({
        role: 'tool',
        tool_call_id: call.id,
        name,
        content: result,
      });
    }
  }

  /** 处理一句话，返回最终答复 */
  async ask(input: string): Promise<string> {
    this.seed();
    this.history.push({ role: 'user', content: input });

    const schemas = this.plugins.activeSchemas();

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const reply = await chat(this.history, schemas);

      // 模型想调用工具
      if (reply.tool_calls && reply.tool_calls.length) {
        this.history.push({
          role: 'assistant',
          content: reply.content,
          tool_calls: reply.tool_calls,
        });
        await this.runTools(reply.tool_calls);
        continue; // 带着工具结果再问一次模型
      }

      // 模型给出最终答案
      const answer = reply.content ?? '(模型没有返回内容)';
      this.history.push({ role: 'assistant', content: answer });
      return answer;
    }

    return '达到最大工具轮次，仍未得到最终答案，请换个问法再试。';
  }
}
