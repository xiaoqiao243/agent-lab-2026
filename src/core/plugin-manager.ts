/**
 * 极简 PluginManager —— 对应 dsh 里 preset / 插件管理的原理：
 *   - 先「注册」一批能力（插件）
 *   - 再用 preset 决定「当前启用哪几个」
 *   - 切换 preset 时，重新组装工具集合和系统提示词
 *
 * dsh 用 Cordis 做依赖注入；这里用最朴素的对象注册表达同一个思想，
 * 方便在实验报告里对照说明「我理解了 preset 插件管理」。
 */
import type { Preset, Tool, ToolSchema } from '../types.js';

export class PluginManager {
  private readonly registry = new Map<string, Tool>();
  private readonly presetMap = new Map<string, Preset>();
  private currentPreset: Preset | null = null;

  /** 注册一个工具插件（相当于 dsh 里 mount 一个插件服务） */
  registerTool(tool: Tool): this {
    const name = tool.schema.function.name;
    if (this.registry.has(name)) {
      throw new Error(`工具 ${name} 已注册`);
    }
    this.registry.set(name, tool);
    return this;
  }

  /** 注册一个 preset（预设 = 一组工具 + 一段人格提示词） */
  registerPreset(preset: Preset): this {
    this.presetMap.set(preset.name, preset);
    return this;
  }

  /** 切换 preset，并校验它引用的工具都已注册 */
  usePreset(name: string): void {
    const preset = this.presetMap.get(name);
    if (!preset) {
      throw new Error(`未知 preset: ${name}，可选: ${this.listPresets().join(', ')}`);
    }
    const missing = preset.tools.filter((t) => !this.registry.has(t));
    if (missing.length) {
      throw new Error(`preset ${name} 引用了未注册工具: ${missing.join(', ')}`);
    }
    this.currentPreset = preset;
  }

  listPresets(): string[] {
    return [...this.presetMap.keys()];
  }

  getCurrentPreset(): Preset {
    if (!this.currentPreset) throw new Error('尚未选择 preset');
    return this.currentPreset;
  }

  /** 当前 preset 下实际启用的工具 */
  activeTools(): Tool[] {
    return this.getCurrentPreset().tools.map((name) => this.registry.get(name)!);
  }

  /** 传给 LLM 的 tools schema 数组 */
  activeSchemas(): ToolSchema[] {
    return this.activeTools().map((t) => t.schema);
  }

  /** 当前 preset 下某个工具的 handler，供 agent 执行 tool call */
  getHandler(name: string): Tool['handler'] | undefined {
    if (!this.getCurrentPreset().tools.includes(name)) return undefined;
    return this.registry.get(name)?.handler;
  }
}
