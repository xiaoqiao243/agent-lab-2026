# agent-lab · 最小形态 dsh agent

一个基于 TypeScript 的最小 agent：模型（硅基流动 SiliconFlow）负责决策，harness 负责执行工具并回灌结果。
内置 `web_search`、`web_fetch` 两个联网工具，以及一个可切换的 **preset 插件管理器**。

这是课程中期检查大作业的参考实现：包含 web-search / web-fetch 工具、dsh 最小形态 agent、
命令行（TUI）聊天三部分，可直接 `npm run dev` 跑起来。

---

## 一、功能对照（老师要求 → 本实现）

| 老师要求 | 本项目的对应模块 |
| --- | --- |
| web-search 工具 | `src/tools/web-search.ts`（Jina + DuckDuckGo 免密钥搜索，多后端降级） |
| web-fetch 工具 | `src/tools/web-fetch.ts`（调用 Jina Reader 抓网页正文） |
| dsh 最小形态 agent | `src/core/agent.ts`（思考→调工具→再回答的循环） |
| preset 插件管理原理 | `src/core/plugin-manager.ts` + `src/presets/index.ts` |
| 命令行聊天（TUI） | `src/tui/repl.ts`（node:readline 交互） |
| 模型 + function calling | `src/llm/siliconflow.ts`（硅基流动，OpenAI 兼容） |
| 测试脚本 | `src/test/smoke.test.ts` |

## 二、快速开始

```bash
# 1. 安装依赖
npm install

# 2. 配置密钥（把示例复制为 .env）
cp .env.example .env
# 编辑 .env，只需填一处（唯一必填项）：
#   SILICONFLOW_API_KEY=你的硅基流动密钥   (cloud.siliconflow.cn)
# 下面两项可留空，搜索/抓取工具会走免密钥后端：
#   SERPER_API_KEY=                        (可选，serper.dev，提升搜索质量)
#   JINA_API_KEY=                          (可选，留空即可)

# 3. 运行测试（无需网络）
npm test

# 4. 启动命令行 agent
npm run dev
```

启动后示例对话：

```
you> 帮我查一下今天有什么科技新闻
  [tool] web_search -> 1. ... ...
agent> 根据搜索结果，今天的科技新闻主要有：...
```

TUI 内置命令：`/help`、`/presets`、`/preset web`、`/tools`、`/exit`。

## 三、preset 插件管理原理（重点，答辩/报告要讲）

借鉴 dsh「一切皆插件」的思想，本项目把能力拆成三层：

```
工具(web_search / web_fetch)  →  注册表 PluginManager  →  preset(web / chat / search-only)
```

- **注册**：`registerTool()` 把工具塞进 registry，相当于 dsh 里 mount 一个插件服务。
- **预设**：`registerPreset()` 定义「某预设启用哪几个工具 + 一段系统提示词」。
- **切换**：`usePreset()` 校验工具是否齐全，切换后 agent 只能用该预设内的工具。
  例如 `chat` 预设下 `getHandler('web_search')` 返回 `undefined`，从源头禁用联网。
- **隔离**：`Agent.getHandler()` 只暴露当前 preset 的工具，避免越权调用——对应 dsh 里
  Cordis 通过 context 做服务可见性隔离的简化版。

## 四、项目结构

```
agent-lab/
├── src/
│   ├── index.ts              # 入口：装配各模块（harness 组装层）
│   ├── types.ts              # 类型定义
│   ├── core/
│   │   ├── agent.ts          # agent 主循环（ReAct）
│   │   └── plugin-manager.ts # preset 插件管理
│   ├── tools/
│   │   ├── web-search.ts     # 联网搜索工具（Jina + DuckDuckGo 免密钥）
│   │   └── web-fetch.ts      # 网页抓取工具（Jina Reader）
│   ├── llm/siliconflow.ts    # LLM + function calling 客户端
│   ├── presets/index.ts      # 预设定义
│   ├── tui/repl.ts           # 命令行界面
│   └── test/smoke.test.ts    # 测试脚本
├── .env.example
├── package.json
├── tsconfig.json
└── README.md
```

## 五、API 说明

- **模型**：硅基流动 `https://api.siliconflow.cn/v1/chat/completions`，默认模型
  `deepseek-ai/DeepSeek-V4.1-Flash`（永久免费且支持 Tool Calls）；OpenAI 兼容格式。
- **web_search**：多后端自动降级——① Serper（可选，配了 key 优先）
  ② Jina Search `GET https://s.jina.ai/?q=xxx`（免密钥，Markdown 输出）
  ③ DuckDuckGo `GET https://html.duckduckgo.com/html/?q=xxx`（免密钥）。
  全部不需要注册，哪个网络能通用哪个。
- **web_fetch**：Jina Reader `GET https://r.jina.ai/<url>`，免密钥（有账号级限速）。

> 为什么不用 DeepSeek 官方 Search/Fetch？因为本作业用的是硅基流动的模型密钥，
> 它无法调用 DeepSeek 官方的搜索接口。改用 Jina + DuckDuckGo 同样满足老师
> 「web-search / web-fetch 工具」的要求，而且完全免密钥、零成本，适合作业。

## 六、注意事项

- `.env` 含密钥，已在 `.gitignore` 中，**不要提交到 GitHub**。
- 提交前确认仓库里没有 `.env`、`node_modules`、`dist`。
