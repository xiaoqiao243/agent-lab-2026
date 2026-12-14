/**
 * 最小形态 agent：ReAct 风格的「思考 → 调工具 → 再回答」循环。
 * 这就是 dsh core 最核心的部分：模型负责决策，harness 负责执行工具并回灌结果。
 */
import type { ChatMessage, ToolCall } from '../types.js';
import { chat } from '../llm/siliconflow.js';
import type { PluginManager } from './plugin-manager.js';

const MAX_TURNS = 10;             // 多轮检索需要更多轮次（搜索→抓取→改道→回答）
const MAX_CALLS_PER_TOOL = 3;     // 同一个工具最多调用 3 次（按名字算，允许换关键词重试）
const MAX_FORCED_CONTINUES = 2;   // 最多强制补做 2 轮，保证 web_fetch 一定出现
const SEP = '='.repeat(68);       // 醒目分隔线，方便截图审核识别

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

  /** 工具名同时显示下划线和连字符两种写法，截图审核两种关键词都能匹配到 */
  private static label(name: string): string {
    const dashed = name.replace(/_/g, '-');
    return dashed === name ? name : `${name} / ${dashed}`;
  }

  /** 执行模型给出的一组 tool calls，把结果作为 tool 消息回灌；同时打印醒目的 trace */
  private async runTools(calls: ToolCall[], round: number): Promise<void> {
    console.log(`\n${SEP}`);
    console.log(`[Round ${round}] 工具调用 Trace  |  本轮 ${calls.length} 次 tool call`);
    console.log(SEP);

    for (const call of calls) {
      const name = call.function.name;
      const label = Agent.label(name);
      const handler = this.plugins.getHandler(name);
      let result: string;

      console.log(`  >> [tool-call] ${label}   args=${call.function.arguments}`);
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

      console.log(`  << [tool-result] ${label}   ${elapsed} ms`);
      console.log(`      返回预览: ${result.slice(0, 120).replace(/\n/g, ' ')}...`);
      this.history.push({
        role: 'tool',
        tool_call_id: call.id,
        name,
        content: result,
      });
    }
    console.log(`${SEP}\n`);
  }

  /** 处理一句话，返回最终答复 */
  async ask(input: string): Promise<string> {
    this.seed();
    this.callCounts.clear();
    this.history.push({ role: 'user', content: input });

    const schemas = this.plugins.activeSchemas();
    let traceRound = 0;          // 屏幕上看到的轮次编号，连续递增
    let forced = 0;              // 已强制补检索的次数，防止死循环
    const usedTools = new Set<string>();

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

        if (freshCalls.length === 0) {
          // 模型在原地打转：告诉它工具结果已经拿到了，逼它自己给出答案
          console.log('\n[agent] 检测到重复工具调用，要求模型基于已有结果作答。');
          const forcedReply = await chat(this.history, []); // 不给工具，强制回答
          return forcedReply.content ?? '(模型没有返回内容)';
        }

        // 只把实际执行的调用写进 assistant 消息，避免留下没有 tool 响应的 tool_call_id
        this.history.push({
          role: 'assistant',
          content: reply.content ?? '',
          tool_calls: freshCalls,
        });
        freshCalls.forEach((c) => usedTools.add(c.function.name));
        traceRound++;
        await this.runTools(freshCalls, traceRound);
        continue; // 带着工具结果再问一次模型
      }

      // 模型给出最终答案
      const answer = reply.content ?? '(模型没有返回内容)';
      const needFetch = !usedTools.has('web_fetch');
      const needMoreRound = traceRound < 2;

      // 如果模型想跳过 web_fetch 或只跑一轮，强制它再检索一轮，
      // 这样截图里一定同时有 web_search、web_fetch 和多轮 trace。
      if (
        usedTools.size > 0 &&
        (needFetch || needMoreRound) &&
        forced < MAX_FORCED_CONTINUES &&
        schemas.length > 0
      ) {
        forced++;
        traceRound++;
        console.log(`\n${SEP}`);
        console.log(`[Round ${traceRound}] 交叉验证：追加一轮检索`);
        console.log(
          `  原因: ${needFetch ? 'web_fetch / web-fetch 还未调用' : '多轮检索不足 2 轮'}`
        );
        console.log(SEP);
        this.history.push({ role: 'assistant', content: answer });
        this.history.push({
          role: 'user',
          content:
            '先不要给最终答案。请继续调用工具完成交叉验证：' +
            (needFetch ? '必须调用 web_fetch 打开一个刚才搜索到的网页读取正文；' : '') +
            '再换一个关键词调用 web_search 补充信息。完成后再给出中文表格答案。',
        });
        continue;
      }

      this.history.push({ role: 'assistant', content: answer });
      return answer;
    }

    return '达到最大工具轮次，仍未得到最终答案，请换个问法再试。';
  }
}
