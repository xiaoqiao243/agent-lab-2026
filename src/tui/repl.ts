/**
 * TUI：基于 node:readline 的命令行交互界面。
 * 支持 /preset 切换预设、/help 帮助、/exit 退出，其余输入交给 agent。
 */
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { Agent } from '../core/agent.js';
import type { PluginManager } from '../core/plugin-manager.js';

export async function startTui(agent: Agent, plugins: PluginManager): Promise<void> {
  const rl = readline.createInterface({ input, output });

  console.log('=== agent-lab · 最小形态 dsh agent ===');
  console.log(`当前 preset: ${plugins.getCurrentPreset().name}`);
  console.log('输入问题开始对话；/help 查看命令；/exit 退出。\n');

  // 默认用 web preset（老师要求 websearch 能启动）
  plugins.usePreset('web');
  console.log(`> 已启用预设: web（工具: ${plugins.activeTools().map((t) => t.schema.function.name).join(', ')}）\n`);

  while (true) {
    let line: string;
    try {
      // 显示 you> 提示符，让交互状态一目了然（不会看起来像卡死）
      line = (await rl.question('you> ')).trim();
    } catch {
      break; // stdin 关闭（管道输入结束）时优雅退出
    }
    if (!line) continue;

    if (!input.isTTY) {
      // 管道/非交互环境下 readline 不会回显输入，手动补一行保证日志完整
      console.log(`you> ${line}`);
    }

    if (line === '/exit' || line === '/quit') {
      console.log('再见！');
      break;
    }

    if (line === '/help') {
      console.log(
        [
          '/preset <名称>  切换预设，如 /preset web',
          '/presets        列出所有预设',
          '/tools          列出当前预设启用的工具',
          '/help           显示帮助',
          '/exit           退出',
        ].join('\n')
      );
      continue;
    }

    if (line === '/presets') {
      console.log(plugins.listPresets().join(', '));
      continue;
    }

    if (line === '/tools') {
      console.log(plugins.activeTools().map((t) => t.schema.function.name).join(', ') || '(无)');
      continue;
    }

    if (line.startsWith('/preset ')) {
      const name = line.slice(8).trim();
      try {
        plugins.usePreset(name);
        const tools = plugins.activeTools().map((t) => t.schema.function.name).join(', ') || '(无)';
        console.log(`已切换到 ${name}，工具: ${tools}`);
      } catch (err) {
        console.log(`切换失败: ${(err as Error).message}`);
      }
      continue;
    }

    try {
      const answer = await agent.ask(line);
      console.log(`\nagent> ${answer}\n`);
    } catch (err) {
      console.log(`\n[出错] ${(err as Error).message}\n`);
    }
  }

  rl.close();
}
