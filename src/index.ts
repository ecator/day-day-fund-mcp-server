import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { getHold } from "./hold";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { en } from "zod/locales";
import iconDataUrl from "./icon.svg?inline";

function createServer() {
	const server = new McpServer({
		title: "天天基金数据查询",
		name: "day-day-fund-mcp-server",
		description: "获取天天基金相关数据",
		icons: [{
			src: iconDataUrl,
			mimeType: "image/svg+xml"
		}],
		version: "1.0.0"
	}, {
		instructions: ""
	}
	);

	server.registerTool(
		"getHold",
		{
			description: "获取持仓数据"
		},
		async () => {
			const md = await getHold(env.DAY_DAY_FUND_USERNAME, env.DAY_DAY_FUND_PASSWORD, env.BROWSER)
			return { content: [{ type: "text", text: md }] }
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