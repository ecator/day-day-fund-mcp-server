# AGENTS.md

## 项目背景

`day-day-fund-mcp-server` 是一个运行在 **Cloudflare Workers** 上的 MCP（Model Context Protocol）服务端，用于通过无头浏览器模拟登录天天基金网（`1234567.com.cn`）并查询个人基金数据。

- **核心能力**：提供三个只读 MCP 工具，按需登录并分别返回对应的 Markdown 文本（避免单次全量抓取超时）：
  - `getHold`：获取**个人持仓汇总与明细**（「基金产品」）。
  - `getDelegates`：获取**基金交易记录**（支持可选参数 `timeType`：`0`=近一周、`1`=近一个月（默认）、`2`=近三个月、`3`=近一年（数据量大易超时，慎用），以及 `fundCode` 按基金代码过滤；每页固定 20 条，内部自动翻页）。
  - `getYingkui`：获取**基金每日盈亏**（支持可选参数 `fundCodes` 指定基金代码分批查询；不传时默认查询当前全部持仓基金）。
- **技术栈**：TypeScript、Cloudflare Workers（`cf` CLI）、Cloudflare Browser Rendering（`@cloudflare/playwright`）、`@modelcontextprotocol/server` + `agents`（默认挂载于 `/mcp` 路径）、`vite-plus`（`vp`，集成构建、格式化、Lint 与 Vitest 测试）。
- **访问鉴权**：由于 Worker 公网可访问，所有请求均需通过 `MCP_API_KEY` 鉴权（支持 `Authorization: Bearer <key>` 请求头或 URL 查询参数 `?key=<key>`）。

## 目录与关键文件

- `src/index.ts`：Worker 入口、`MCP_API_KEY` 鉴权逻辑及 MCP Server / 工具注册。
- `src/hold.ts`：基于 `@cloudflare/playwright` 的天天基金登录、数据抓取与 Markdown 格式化实现。
- `cloudflare.config.ts`：Worker 配置及 `BROWSER` / Secret 绑定声明（本地 `cf dev` 默认调用本机 Chrome）。
- `vite.config.ts` / `vitest.config.ts`：Vite+ 格式化（使用 Tab 缩进）、Oxlint 规则与测试配置。
- `test/index.test.ts`：Worker 测试用例。

## 环境变量

本地开发与部署依赖根目录下的 `.dev.vars` 文件（切勿提交至版本控制）：

```ini
MCP_API_KEY=自定义访问密钥
DAY_DAY_FUND_USERNAME=天天基金账号
DAY_DAY_FUND_PASSWORD=天天基金密码
```

## 常用命令

包管理器使用 `pnpm`（Node.js 版本要求：`^22.19.0 || ^24.11.0 || >=26.0.0`）：

```bash
# 安装依赖
pnpm install

# 启动本地开发服务（cf dev）
pnpm dev

# 构建项目（cf build）
pnpm build

# 生成 Worker 类型并执行全量检查（格式化 + Lint + 类型检查）
pnpm check

# 生成 Worker 类型并仅做类型检查
pnpm typecheck

# 代码格式化（vp fmt，默认 Tab 缩进）
pnpm format

# 运行单元测试（vp test）
pnpm test

# 部署到 Cloudflare Workers（自动读取 .dev.vars 同步密钥）
pnpm deploy
```
