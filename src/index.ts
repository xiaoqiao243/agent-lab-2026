/**
 * 入口文件：把各模块装配起来（这就是 harness 的组装层）。
 */
import 'dotenv/config';
import { PluginManager } from './core/plugin-manager.js';
import { Agent } from './core/agent.js';
import { webSearchTool } from './tools/web-search.js';
import { webFetchTool } from './tools/web-fetch.js';
import { weatherTool } from './tools/weather.js';
import { presets } from './presets/index.js';
import { startTui } from './tui/repl.js';

function main(): void {
  if (!process.env.SILICONFLOW_API_KEY) {
    console.error('缺少 SILICONFLOW_API_KEY：请复制 .env.example 为 .env 并填入硅基流动密钥。');
    process.exit(1);
  }
  // web_search / web_fetch 后端均免密钥，无需额外配置。
  // 可选：配置 SERPER_API_KEY 可提升搜索质量，不配也能用 Jina + DuckDuckGo。

  const plugins = new PluginManager();

  // 1) 注册所有工具插件
  plugins.registerTool(webSearchTool).registerTool(webFetchTool).registerTool(weatherTool);

  // 2) 注册所有 preset
  for (const preset of presets) plugins.registerPreset(preset);

  // 3) 选一个默认 preset（TUI 里可随时切换）
  plugins.usePreset('web');

  // 4) 组装 agent 并启动命令行
  const agent = new Agent(plugins);
  void startTui(agent, plugins);
}

main();
