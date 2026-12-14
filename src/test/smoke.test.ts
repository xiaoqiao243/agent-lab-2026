/**
 * 测试脚本：不依赖网络，验证插件管理、preset 切换和工具参数校验。
 * 运行: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PluginManager } from '../core/plugin-manager.js';
import { webSearchTool } from '../tools/web-search.js';
import { webFetchTool } from '../tools/web-fetch.js';
import { weatherTool } from '../tools/weather.js';
import { presets } from '../presets/index.js';

function buildManager(): PluginManager {
  const pm = new PluginManager();
  pm.registerTool(webSearchTool).registerTool(webFetchTool).registerTool(weatherTool);
  for (const p of presets) pm.registerPreset(p);
  return pm;
}

test('preset 切换后工具集合正确变化', () => {
  const pm = buildManager();

  pm.usePreset('web');
  assert.deepEqual(
    pm.activeTools().map((t) => t.schema.function.name),
    ['web_search', 'web_fetch', 'get_weather']
  );

  pm.usePreset('search-only');
  assert.deepEqual(
    pm.activeTools().map((t) => t.schema.function.name),
    ['web_search']
  );

  pm.usePreset('chat');
  assert.equal(pm.activeTools().length, 0);
});

test('非本 preset 的工具无法被 agent 调用', () => {
  const pm = buildManager();
  pm.usePreset('chat');
  assert.equal(pm.getHandler('web_search'), undefined);

  pm.usePreset('web');
  assert.equal(typeof pm.getHandler('web_search'), 'function');
});

test('未注册工具会抛错', () => {
  const pm = buildManager();
  assert.throws(() => pm.usePreset('不存在'), /未知 preset/);
});

test('web_fetch 拒绝非法 URL（无需网络）', async () => {
  const result = await webFetchTool.handler({ url: 'not-a-url' });
  assert.match(result, /错误/);
});
