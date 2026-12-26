import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as workerEnv } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { getDelegates, getHold, getYingkui } from "../src/hold.ts";
import iconSvg from "../src/icon.svg?raw";
import worker from "../src/index.ts";

vi.mock("../src/hold.ts", () => ({
	getHold: vi.fn(),
	getDelegates: vi.fn(),
	getYingkui: vi.fn(),
}));

const TEST_API_KEY = "test-mcp-api-key";
const MCP_URL = "https://example.com/mcp";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const createTestEnv = (overrides: Partial<Env> = {}): Env => ({
	...workerEnv,
	MCP_API_KEY: TEST_API_KEY,
	DAY_DAY_FUND_USERNAME: "test-user",
	DAY_DAY_FUND_PASSWORD: "test-password",
	...overrides,
});

const jsonRpcErrorSchema = z.object({
	code: z.number(),
	message: z.string(),
});

const initializeResponseSchema = z.object({
	jsonrpc: z.string(),
	id: z.number(),
	result: z.object({
		serverInfo: z.object({
			name: z.string(),
			title: z.string(),
			version: z.string(),
			icons: z
				.array(
					z.object({
						src: z.string(),
						mimeType: z.string().optional(),
						sizes: z.array(z.string()).optional(),
					}),
				)
				.optional(),
		}),
		instructions: z.string(),
	}),
});

const toolsListResponseSchema = z.object({
	jsonrpc: z.string(),
	id: z.number(),
	result: z.object({
		tools: z.array(
			z.object({
				name: z.string(),
				title: z.string().optional(),
				annotations: z
					.object({
						readOnlyHint: z.boolean().optional(),
						destructiveHint: z.boolean().optional(),
						idempotentHint: z.boolean().optional(),
						openWorldHint: z.boolean().optional(),
					})
					.optional(),
				inputSchema: z
					.object({
						type: z.string().optional(),
						properties: z
							.object({
								timeType: z
									.object({
										enum: z.array(z.string()).optional(),
									})
									.optional(),
								fundCode: z
									.object({
										type: z.string().optional(),
									})
									.optional(),
								fundCodes: z
									.object({
										type: z.string().optional(),
									})
									.optional(),
							})
							.optional(),
					})
					.optional(),
			}),
		),
	}),
});

const toolCallResponseSchema = z.object({
	jsonrpc: z.string(),
	id: z.number(),
	result: z
		.object({
			content: z.array(
				z.object({
					type: z.string(),
					text: z.string(),
				}),
			),
			isError: z.boolean().optional(),
		})
		.optional(),
	error: jsonRpcErrorSchema.optional(),
});

type McpRequestBody =
	| {
			jsonrpc: "2.0";
			id: number;
			method: "initialize";
			params: {
				protocolVersion: string;
				capabilities: Record<string, never>;
				clientInfo: { name: string; version: string };
			};
	  }
	| {
			jsonrpc: "2.0";
			id: number;
			method: "tools/list";
	  }
	| {
			jsonrpc: "2.0";
			id: number;
			method: "tools/call";
			params: {
				name: string;
				arguments: {
					timeType?: string;
					fundCode?: string;
					fundCodes?: Array<string>;
				};
			};
	  };

async function fetchWorker(
	request: Request<unknown, IncomingRequestCfProperties>,
	env: Env = createTestEnv(),
): Promise<Response> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(request, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

function createMcpRequest(
	body: McpRequestBody,
	{
		url = MCP_URL,
		headers = {},
	}: {
		url?: string;
		headers?: Record<string, string>;
	} = {},
): Request<unknown, IncomingRequestCfProperties> {
	return new IncomingRequest(url, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${TEST_API_KEY}`,
			...headers,
		},
		body: JSON.stringify(body),
	});
}

async function parseMcpJson<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
	const contentType = response.headers.get("content-type") ?? "";
	const text = await response.text();

	let rawJson: string;
	if (contentType.includes("text/event-stream")) {
		const dataLine = text.split(/\r?\n/).find((line) => line.startsWith("data: "));
		if (!dataLine) {
			throw new Error(`No SSE data line found in response: ${text}`);
		}
		rawJson = dataLine.slice("data: ".length);
	} else {
		rawJson = text;
	}

	return schema.parse(JSON.parse(rawJson));
}

describe("day-day-fund-mcp-server Worker", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe("favicon fallback", () => {
		it("returns icon.svg for GET /favicon.svg without authentication", async () => {
			const response = await fetchWorker(new IncomingRequest("https://example.com/favicon.svg"));

			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
			expect(await response.text()).toBe(iconSvg);
		});

		it("returns headers with empty body for HEAD /favicon.svg without authentication", async () => {
			const response = await fetchWorker(
				new IncomingRequest("https://example.com/favicon.svg", { method: "HEAD" }),
			);

			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
			expect(await response.text()).toBe("");
		});
	});

	describe("authentication", () => {
		it("returns 401 when no credentials are provided", async () => {
			const response = await fetchWorker(new IncomingRequest(MCP_URL));

			expect(response.status).toBe(401);
			expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
			expect(await response.text()).toBe("Unauthorized");
		});

		it("returns 401 when Authorization Bearer token is invalid", async () => {
			const response = await fetchWorker(
				new IncomingRequest(MCP_URL, {
					headers: { Authorization: "Bearer wrong-key" },
				}),
			);

			expect(response.status).toBe(401);
			expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
		});

		it("returns 401 when query key parameter is invalid", async () => {
			const response = await fetchWorker(new IncomingRequest(`${MCP_URL}?key=wrong-key`));

			expect(response.status).toBe(401);
		});

		it("returns 401 when MCP_API_KEY is empty or missing", async () => {
			const emptyKeyEnv = createTestEnv({ MCP_API_KEY: "" });
			const response = await fetchWorker(
				new IncomingRequest(MCP_URL, {
					headers: { Authorization: "Bearer any-key" },
				}),
				emptyKeyEnv,
			);

			expect(response.status).toBe(401);
		});

		it("accepts a valid Authorization Bearer token (case-insensitive scheme)", async () => {
			const response = await fetchWorker(
				createMcpRequest(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/list",
					},
					{
						headers: { Authorization: `bearer ${TEST_API_KEY}` },
					},
				),
			);

			expect(response.status).toBe(200);
		});

		it("accepts a valid key query parameter without Authorization header", async () => {
			const request = new IncomingRequest(`${MCP_URL}?key=${encodeURIComponent(TEST_API_KEY)}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/list",
				}),
			});

			const response = await fetchWorker(request);
			expect(response.status).toBe(200);
		});
	});

	describe("MCP routing and discovery", () => {
		it("returns 404 for authorized requests to non-MCP paths", async () => {
			const response = await fetchWorker(
				new IncomingRequest("https://example.com/", {
					headers: { Authorization: `Bearer ${TEST_API_KEY}` },
				}),
			);

			expect(response.status).toBe(404);
		});

		it("responds to initialize with server metadata and instructions", async () => {
			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2025-03-26",
						capabilities: {},
						clientInfo: { name: "vitest-client", version: "1.0.0" },
					},
				}),
			);

			expect(response.status).toBe(200);
			const payload = await parseMcpJson(response, initializeResponseSchema);
			expect(payload.result.serverInfo.name).toBe("day-day-fund-mcp-server");
			expect(payload.result.serverInfo.title).toBe("天天基金账户查询");
			expect(payload.result.serverInfo.version).toBe("1.0.0");
			expect(payload.result.serverInfo.icons).toHaveLength(1);
			expect(payload.result.serverInfo.icons?.[0]).toMatchObject({
				mimeType: "image/svg+xml",
				sizes: ["any"],
			});
			expect(payload.result.serverInfo.icons?.[0]?.src).toMatch(/^data:image\/svg\+xml;base64,/);
			expect(payload.result.instructions).toContain("getHold");
			expect(payload.result.instructions).toContain("getDelegates");
			expect(payload.result.instructions).toContain("getYingkui");
		});

		it("lists getHold, getDelegates, and getYingkui tools with expected schemas and annotations", async () => {
			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 2,
					method: "tools/list",
				}),
			);

			expect(response.status).toBe(200);
			const payload = await parseMcpJson(response, toolsListResponseSchema);
			const { tools } = payload.result;
			const toolMap = new Map(tools.map((tool) => [tool.name, tool]));

			expect(toolMap.has("getHold")).toBe(true);
			expect(toolMap.has("getDelegates")).toBe(true);
			expect(toolMap.has("getYingkui")).toBe(true);

			for (const tool of tools) {
				expect(tool.annotations).toMatchObject({
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				});
			}

			const delegatesProps = toolMap.get("getDelegates")?.inputSchema?.properties;
			expect(delegatesProps?.timeType?.enum).toEqual(["0", "1", "2", "3"]);
			expect(delegatesProps?.fundCode?.type).toBe("string");

			const yingkuiProps = toolMap.get("getYingkui")?.inputSchema?.properties;
			expect(yingkuiProps?.fundCodes?.type).toBe("array");
		});
	});

	describe("MCP tool calls", () => {
		it("calls getHold and returns markdown content", async () => {
			const mockMd = "# 基金产品\n- 总额（元）：10000.00";
			vi.mocked(getHold).mockResolvedValueOnce(mockMd);

			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 10,
					method: "tools/call",
					params: { name: "getHold", arguments: {} },
				}),
			);

			expect(response.status).toBe(200);
			expect(getHold).toHaveBeenCalledTimes(1);
			const payload = await parseMcpJson(response, toolCallResponseSchema);
			expect(payload.result?.content).toEqual([{ type: "text", text: mockMd }]);
		});

		it("calls getDelegates with optional timeType and fundCode", async () => {
			const mockMd = "# 基金交易记录\n- 交易次数：1";
			vi.mocked(getDelegates).mockResolvedValueOnce(mockMd);

			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 11,
					method: "tools/call",
					params: {
						name: "getDelegates",
						arguments: { timeType: "2", fundCode: " 000001 " },
					},
				}),
			);

			expect(response.status).toBe(200);
			expect(getDelegates).toHaveBeenCalledTimes(1);
			expect(getDelegates).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.anything(),
				{ timeType: "2", fundCode: "000001" },
			);
			const payload = await parseMcpJson(response, toolCallResponseSchema);
			expect(payload.result?.content).toEqual([{ type: "text", text: mockMd }]);
		});

		it("rejects invalid timeType for getDelegates", async () => {
			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 12,
					method: "tools/call",
					params: {
						name: "getDelegates",
						arguments: { timeType: "9" },
					},
				}),
			);

			expect(response.status).toBe(200);
			expect(getDelegates).not.toHaveBeenCalled();
			const payload = await parseMcpJson(response, toolCallResponseSchema);
			expect(Boolean(payload.error) || payload.result?.isError === true).toBe(true);
		});

		it("calls getYingkui with trimmed fundCodes list", async () => {
			const mockMd = "# 基金每日盈亏\n\n## 000001";
			vi.mocked(getYingkui).mockResolvedValueOnce(mockMd);

			const response = await fetchWorker(
				createMcpRequest({
					jsonrpc: "2.0",
					id: 13,
					method: "tools/call",
					params: {
						name: "getYingkui",
						arguments: { fundCodes: [" 000001 ", "110011"] },
					},
				}),
			);

			expect(response.status).toBe(200);
			expect(getYingkui).toHaveBeenCalledTimes(1);
			expect(getYingkui).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.anything(),
				["000001", "110011"],
			);
			const payload = await parseMcpJson(response, toolCallResponseSchema);
			expect(payload.result?.content).toEqual([{ type: "text", text: mockMd }]);
		});
	});
});
