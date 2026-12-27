import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getDelegates, getHold, getYingkui } from "./hold";
import { env } from "cloudflare:workers";
import { z } from "zod";
import iconSvgBytes from "./icon.svg?raw";

const iconSvgDataUrl = `data:image/svg+xml;base64,${btoa(iconSvgBytes)}`;

const indexHtml = `<!doctype html>
<html lang="zh-CN">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>天天基金账户查询 MCP Server</title>
		<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
	</head>
	<body>
		<h1>天天基金账户查询 MCP Server</h1>
		<p>MCP 端点：<code>/mcp</code></p>
	</body>
</html>
`;

function createServer() {
	const server = new McpServer(
		{
			title: "天天基金账户查询",
			name: "day-day-fund-mcp-server",
			description:
				"查询天天基金（1234567.com.cn）个人账户数据，包括基金持仓汇总与明细、近 3 个月交易记录及各持仓基金每日盈亏。",
			icons: [
				{
					src: iconSvgDataUrl,
					mimeType: "image/svg+xml",
					sizes: ["any"],
				},
			],
			version: "1.0.0",
		},
		{
			instructions:
				'当用户需要了解天天基金个人账户数据时，请按需调用对应的只读工具，避免一次抓取过多数据导致超时：1. `getHold`：获取账户资产汇总与持仓明细；2. `getDelegates`：获取基金交易记录（默认近一个月 `timeType: "1"`，支持 `timeType`/`fundCode`，近一年 `"3"` 耗时较长请慎用）；3. `getYingkui`：获取各基金每日盈亏（支持通过 `fundCodes` 参数指定基金代码列表分批查询，持仓较多时建议先调用 `getHold` 再分批调用 `getYingkui`）。每次调用均需登录，请在单次对话中尽量复用已返回的结果，避免重复调用。',
		},
	);

	server.registerTool(
		"getHold",
		{
			title: "获取天天基金持仓汇总与明细",
			description:
				"登录天天基金（1234567.com.cn）并获取当前账户的「基金产品」数据，以 Markdown 文本返回资产总额、持仓收益、累计收益及持仓明细（代码、名称、类型、最新净值、净值日期、金额、持仓收益及收益率）。无需参数；为只读实时查询。",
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

	server.registerTool(
		"getDelegates",
		{
			title: "获取天天基金交易记录",
			description:
				'登录天天基金（1234567.com.cn）并获取当前账户的「基金交易记录」，以 Markdown 文本返回交易次数及明细（交易发起时间、产品名称/代码、业务类型、申请数额、确认数额、状态）。接口按固定档位过滤时间（默认近一个月），内部自动翻页拉取全部结果；支持按 `timeType` 和 `fundCode` 过滤。`timeType="3"`（近一年）数据量可能较大、易超时，请慎用。',
			inputSchema: z.object({
				timeType: z
					.enum(["0", "1", "2", "3"])
					.optional()
					.describe(
						"可选，时间范围档位：0=近一周，1=近一个月（默认），2=近三个月，3=近一年（翻页多、耗时较长、易超时，请慎用，必要时配合 fundCode）。",
					),
				fundCode: z.string().trim().min(1).optional().describe("可选，按基金代码过滤交易记录。"),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async ({ timeType, fundCode }) => {
			const md = await getDelegates(
				env.DAY_DAY_FUND_USERNAME,
				env.DAY_DAY_FUND_PASSWORD,
				env.BROWSER,
				{ timeType, fundCode },
			);
			return { content: [{ type: "text", text: md }] };
		},
	);

	server.registerTool(
		"getYingkui",
		{
			title: "获取天天基金每日盈亏",
			description:
				"登录天天基金（1234567.com.cn）并获取基金的「基金每日盈亏」，以 Markdown 文本返回各基金的每日净值、日涨跌幅、当日持仓份额与日盈亏。可选传入 `fundCodes` 指定基金代码（推荐持仓较多时分批查询以避免超时）；不传时默认查询当前全部持仓基金。",
			inputSchema: z.object({
				fundCodes: z
					.array(z.string().trim().min(1))
					.optional()
					.describe(
						"可选，要查询每日盈亏的基金代码列表（可从 getHold 返回结果中获取）。不传时默认查询全部持仓基金。",
					),
			}),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
		},
		async ({ fundCodes }) => {
			const md = await getYingkui(
				env.DAY_DAY_FUND_USERNAME,
				env.DAY_DAY_FUND_PASSWORD,
				env.BROWSER,
				fundCodes,
			);
			return { content: [{ type: "text", text: md }] };
		},
	);

	return server;
}

// 默认挂载在 "/mcp" 路径
const handler = createMcpHandler(createServer);

function isAuthorized(request: Request, expectedKey?: string): boolean {
	// 未配置 MCP_API_KEY 时不允许访问
	if (!expectedKey) {
		return false;
	}

	const bearer = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
	const queryKey = new URL(request.url).searchParams.get("key");

	return bearer === expectedKey || queryKey === expectedKey;
}

export default {
	fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (request.method === "GET" || request.method === "HEAD") {
			if (url.pathname === "/" || url.pathname === "/index.html") {
				return new Response(request.method === "HEAD" ? null : indexHtml, {
					headers: { "Content-Type": "text/html; charset=utf-8" },
				});
			}
			if (url.pathname === "/favicon.svg") {
				return new Response(request.method === "HEAD" ? null : iconSvgBytes, {
					headers: {
						"Content-Type": "image/svg+xml; charset=utf-8",
						"Cache-Control": "public, max-age=86400",
					},
				});
			}
		}

		if (!isAuthorized(request, env.MCP_API_KEY)) {
			return new Response("Unauthorized", {
				status: 401,
				headers: { "WWW-Authenticate": "Bearer" },
			});
		}

		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
