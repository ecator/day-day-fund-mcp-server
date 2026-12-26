import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getHold } from "./hold";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { en } from "zod/locales";
import iconSvg from "./icon.svg?raw";

const iconDataUrl = `data:image/svg+xml;base64,${btoa(iconSvg)}`;

function createServer() {
	const server = new McpServer(
		{
			title: "天天基金账户查询",
			name: "day-day-fund-mcp-server",
			description: "查询天天基金（1234567.com.cn）个人账户数据，包括基金持仓汇总与明细、近 3 个月交易记录及各持仓基金每日盈亏。",
			icons: [
				{
					src: iconDataUrl,
					mimeType: "image/svg+xml",
					sizes: ["any"],
				},
			],
			version: "1.0.0",
		},
		{
			instructions: "当用户需要了解天天基金个人账户资产、持仓明细、持仓/累计收益、近 3 个月交易记录或各基金每日盈亏时，调用 `getHold` 工具。该工具为只读查询，返回包含「基金产品」「基金交易记录」「基金每日盈亏」三个章节的 Markdown 文本。每次调用均需登录并抓取多页数据，耗时较长，请在单次对话中尽量复用已返回的结果，避免重复调用。",
		},
	);

	server.registerTool(
		"getHold",
		{
			title: "获取天天基金持仓与收益数据",
			description: "登录天天基金（1234567.com.cn）并获取当前账户的完整基金数据，以 Markdown 文本返回三个章节：1.「基金产品」：资产总额、持仓收益、累计收益及持仓明细（代码、名称、类型、最新净值、净值日期、金额、持仓收益及收益率）；2.「基金交易记录」：近 3 个月交易次数及明细（交易发起时间、产品名称/代码、业务类型、申请数额、确认数额、状态）；3.「基金每日盈亏」：各持仓基金的每日净值、日涨跌幅、当日持仓份额与日盈亏。无需参数；为只读实时查询，执行耗时较长，请避免在同一对话中重复调用。",
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async () => {
			const md = await getHold(env.DAY_DAY_FUND_USERNAME, env.DAY_DAY_FUND_PASSWORD, env.BROWSER);
			return { content: [{ type: "text", text: md }] };
		},
	);

	return server;
}

// 默认挂载在 "/mcp" 路径
const handler = createMcpHandler(createServer);

function isAuthorized(request: Request, expectedKey?: string): boolean {
	// 未配置 MCP_API_KEY 时不允许访问
	if (!expectedKey) return false;

	const bearer = request.headers
		.get("Authorization")
		?.replace(/^Bearer\s+/i, "");
	const queryKey = new URL(request.url).searchParams.get("key");

	return bearer === expectedKey || queryKey === expectedKey;
}

export default {
	fetch(request, env, ctx) {
		if (!isAuthorized(request, env.MCP_API_KEY)) {
			return new Response("Unauthorized", {
				status: 401,
				headers: { "WWW-Authenticate": "Bearer" },
			});
		}

		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;