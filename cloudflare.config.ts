import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "day-day-fund-mcp-server",
		compatibilityDate: "2026-12-17",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
		env: {
			MCP_API_KEY: bindings.secret(),
			DAY_DAY_FUND_USERNAME: bindings.secret(),
			DAY_DAY_FUND_PASSWORD: bindings.secret(),
			// 默认在 cf dev 时调用本机 Chrome；如需在本地直接连云端 Browser Run，可改为：
			// BROWSER: bindings.browser({ dev: { remote: true } }),
			BROWSER: bindings.browser(),
		},
	},
});
