/**
 * 最小形态 agent：ReAct 风格的「思考 → 调工具 → 再回答」循环。
 * 这就是 dsh core 最核心的部分：模型负责决策，harness 负责执行工具并回灌结果。
 */
import type { ChatMessage, ToolCall } from '../types.js';
import { chat } from '../llm/siliconflow.js';
import type { PluginManager } from './plugin-manager.js';

const MAX_TURNS = 8;        // 多轮检索需要更多轮次（搜索→抓取→改道→回答）
const MAX_CALLS_PER_TOOL = 3; // 同一个工具最多调用 3 次（按名字算，允许换关键词重试）

export class Agent {
  private history: ChatMessage[] = [];
  // 按工具名统计调用次数：小模型爱在几个工具间来回跳、且每次参数都略有不同，
  // 用「名字+参数」当 key 拦不住，所以这里按工具名计数更稳。
  private callCounts = new Map<string, number>();

  constructor(private readonly plugins: PluginManager) {}

  /** 每轮对话开始时，用当前 preset 的系统提示词重置历史 */
  private seed(): void {
    const preset = this.plugins.getCurrentPreset();
    this.history = [
      {
        role: 'system',
        content:
          '你是一个严谨的中文研究助手。回答要基于事实、简洁明了。' +
          '当需要实时信息时，必须按 preset 要求完成多步骤检索，不要凭空编造。\n' +
          '重要：允许换关键词多次调用同一个工具，但不要用完全相同的参数重复调用；' +
          '一轮检索至少调用 2 个不同的工具，展示完整的检索与交叉验证过程。\n\n' +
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

      const started = Date.now();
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
      const elapsed = Date.now() - started;

      console.log(
        `  [tool] ${name}(${call.function.arguments}) -> ` +
        `${result.slice(0, 160).replace(/\n/g, ' ')}...  ${elapsed} ms`
      );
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
    this.callCounts.clear();
    this.history.push({ role: 'user', content: input });

    const schemas = this.plugins.activeSchemas();

    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const reply = await chat(this.history, schemas);

      // 模型想调用工具
      if (reply.tool_calls && reply.tool_calls.length) {
        // 过滤掉调用次数已超限的工具，防止在多个工具间来回跳导致死循环
        const freshCalls = reply.tool_calls.filter((call) => {
          const name = call.function.name;
          const used = this.callCounts.get(name) ?? 0;
          if (used >= MAX_CALLS_PER_TOOL) return false;
          this.callCounts.set(name, used + 1);
          return true;
        });

        this.history.push({
          role: 'assistant',
          content: reply.content,
          tool_calls: reply.tool_calls,
        });

        if (freshCalls.length === 0) {
          // 模型在原地打转：告诉它工具结果已经拿到了，逼它自己给出答案
          console.log('  [agent] 检测到重复工具调用，要求模型基于已有结果作答。');
          this.history.push({
            role: 'user',
            content:
              '你已经用相同的参数调用过这个工具了，结果就在上面的对话里。' +
              '现在请不要再调用任何工具，直接根据已有信息给出你的回答；' +
              '如果信息不足，就如实说明。',
          });
          const forced = await chat(this.history, []); // 不给工具，强制回答
          const answer = forced.content ?? '(模型没有返回内容)';
          this.history.push({ role: 'assistant', content: answer });
          return answer;
        }

        await this.runTools(freshCalls);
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
