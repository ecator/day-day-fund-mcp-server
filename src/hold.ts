import { launch } from "@cloudflare/playwright";
import type { BrowserContext, BrowserWorker, Page } from "@cloudflare/playwright";

type ApiFieldValue = string | number | boolean | null | undefined;
type ApiRecord = Record<string, ApiFieldValue>;

interface AssetTotalItem {
    strValue?: string;
}

interface HoldData {
    assetTotal: Array<AssetTotalItem>;
    assetList?: Array<ApiRecord>;
}

interface DelegateData {
    totalCount: number;
    list: Array<ApiRecord>;
}

function escapeMarkdown(text: string): string {
    return text
        .replaceAll("\\", String.raw`\\`)
        .replaceAll("\r\n", "<br>")
        .replaceAll("\n", "<br>")
        .replaceAll("|", String.raw`\|`);
}

function dictGet(d: ApiRecord, key: string, defaultValue = ""): string {
    const val = d[key];
    return val === null || val === undefined ? defaultValue : String(val);
}

function safeParseHostname(rawUrl: string): string {
    try {
        return new URL(rawUrl).hostname.toLowerCase();
    } catch {
        return "";
    }
}

function isSameTargetUrl(currentUrl: string, targetUrl: string): boolean {
    try {
        const cur = new URL(currentUrl);
        const target = new URL(targetUrl);
        return (
            cur.origin.toLowerCase() === target.origin.toLowerCase() &&
            cur.pathname.toLowerCase() === target.pathname.toLowerCase() &&
            cur.search === target.search
        );
    } catch {
        return false;
    }
}

async function safeGoto(
    page: Page,
    url: string,
    waitUntil: "load" | "domcontentloaded" = "load",
): Promise<void> {
    try {
        await page.goto(url, { waitUntil, timeout: 30_000 });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes("ERR_ABORTED")) {
            throw error;
        }

        // 若因前序重定向未稳定或页面前端跳转触发 ERR_ABORTED，先等待当前导航落地
        await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => { });

        if (
            safeParseHostname(page.url()) === "login.1234567.com.cn" &&
            safeParseHostname(url) !== "login.1234567.com.cn"
        ) {
            throw new Error(
                `访问 ${url} 时被重定向回登录页（${page.url()}），说明登录未成功或会话已失效`,
                { cause: error },
            );
        }

        if (!isSameTargetUrl(page.url(), url)) {
            await page.goto(url, { waitUntil, timeout: 30_000 });
        }
    }

    if (
        safeParseHostname(page.url()) === "login.1234567.com.cn" &&
        safeParseHostname(url) !== "login.1234567.com.cn"
    ) {
        throw new Error(`访问 ${url} 后跳转到了登录页（${page.url()}），说明登录未成功或会话已失效`);
    }
}

async function extractLoginPageTip(page: Page): Promise<string> {
    const tipSelectors =
        "#errmsg, .error-tip, .err-msg, .msg-error, .layui-layer-content, .verify-wrap, .geetest_panel, .nc-container";
    const tips = await page
        .locator(tipSelectors)
        .allInnerTexts()
        .catch((): Array<string> => []);

    const matched: Array<string> = [];
    for (const raw of tips) {
        const trimmed = raw.trim();
        if (trimmed) {
            matched.push(trimmed);
        }
    }
    if (matched.length > 0) {
        return matched.join(" | ");
    }

    const bodyText = await page
        .locator("body")
        .innerText()
        .catch(() => "");
    return bodyText.replaceAll(/\s+/g, " ").trim().slice(0, 300);
}

async function login(page: Page, username: string, pass: string): Promise<void> {
    if (!username.trim() || !pass) {
        throw new Error(
            "未读取到 DAY_DAY_FUND_USERNAME 或 DAY_DAY_FUND_PASSWORD，请检查 .dev.vars 或云端环境变量",
        );
    }

    // 登录页必须等待完整 load + 异步脚本空闲，避免过早填入后被页面 onload 初始化脚本清空
    await safeGoto(page, "https://login.1234567.com.cn/login", "load");
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => { });

    const nameInput = page.locator("#tbname");
    const pwdInput = page.locator("#tbpwd");

    await nameInput.click();
    await nameInput.fill(username);
    await pwdInput.click();
    await pwdInput.fill(pass);
    await page.locator("#protocolCheckbox").check();

    // 二次校验：若页面延迟初始化脚本清空了输入框，补填一次
    if ((await nameInput.inputValue()) !== username) {
        await nameInput.click();
        await nameInput.fill(username);
        await pwdInput.click();
    }
    if ((await pwdInput.inputValue()) !== pass) {
        await pwdInput.click();
        await pwdInput.fill(pass);
    }

    const nameLen = (await nameInput.inputValue()).length;
    const pwdLen = (await pwdInput.inputValue()).length;

    try {
        await Promise.all([
            page.waitForURL((url) => url.hostname !== "login.1234567.com.cn", {
                timeout: 20_000,
                waitUntil: "domcontentloaded",
            }),
            page.locator("#btn_login").click(),
        ]);
    } catch (error) {
        const currentUrl = page.url();
        let pageTip = await extractLoginPageTip(page);

        if (username) {
            pageTip = pageTip.replaceAll(username, "***");
        }
        if (pass) {
            pageTip = pageTip.replaceAll(pass, "***");
        }

        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(
            `天天基金登录未完成跳转（当前 URL: ${currentUrl}，输入状态: 账号长度=${nameLen}/密码长度=${pwdLen}，页面提示: ${pageTip || "无"}）：${detail}`,
            { cause: error },
        );
    }

    // 给落地页一点时间完成可能的二次跳转或脚本初始化，慢静态资源超时不阻塞后续流程
    await page.waitForLoadState("load", { timeout: 5000 }).catch(() => { });
}

/** 按北京时间（UTC+8）格式化 YYYY-MM-DD 00:00:00，避免 Workers 默认 UTC 导致跨日偏差 */
function formatShanghaiDateStart(date: Date): string {
    const datePart = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(date);
    return `${datePart} 00:00:00`;
}

function hold2md(data: HoldData): string {
    const assetTotal = data.assetTotal ?? [];
    const assetList = data.assetList ?? [];

    let md = "# 基金产品";
    md += `\n- 总额（元）：${assetTotal[0]?.strValue ?? ""}`;
    md += `\n- 持仓收益（元）：${assetTotal[1]?.strValue ?? ""}`;
    md += `\n- 累计收益（元）：${assetTotal[2]?.strValue ?? ""}`;
    md += "\n\n## 持仓明细";

    if (assetList.length > 0) {
        md += "\n产品代码|产品名称|产品类型|最新净值|净值日期|金额（元）|持仓收益（元）|持仓收益（%）";
        md += "\n---|---|---|---|---|---|---|---";
        for (const asset of assetList) {
            md +=
                `\n${dictGet(asset, "fundCode")}` +
                `|${escapeMarkdown(dictGet(asset, "fundName"))}` +
                `|${dictGet(asset, "fundTypeName")}` +
                `|${dictGet(asset, "nav")}` +
                `|${dictGet(asset, "navdate")}` +
                `|${dictGet(asset, "assetValue")}` +
                `|${dictGet(asset, "profitValue")}` +
                `|${dictGet(asset, "profitPercent")}`;
        }
    } else {
        md += "\n还没有购买任何基金";
    }

    return md;
}

async function getHoldData(page: Page): Promise<HoldData> {
    if (safeParseHostname(page.url()) !== "trade.1234567.com.cn") {
        await safeGoto(page, "https://trade.1234567.com.cn/myAssets/hold");
    }

    return await page.evaluate(async () => {
        const response = await fetch("https://trade.1234567.com.cn/request/hold", {
            method: "POST",
            headers: {
                sort: "5",
                type: "0",
            },
        });
        if (!response.ok) {
            throw new Error(`请求持仓接口失败: HTTP ${response.status}`);
        }
        const json = await response.json<{ result?: HoldData }>();
        if (!json?.result) {
            throw new Error("持仓接口返回结果为空，可能登录态无效");
        }
        return json.result;
    });
}

function delegate2md(data: DelegateData): string {
    const totalCount = data.totalCount ?? 0;
    const delegateList = data.list ?? [];

    let md = "# 基金交易记录";
    md += "\n- 查询周期：近3个月";
    md += `\n- 交易次数：${totalCount}`;
    md += "\n\n## 交易明细";

    if (delegateList.length > 0) {
        md += "\n交易发起时间|产品名称|业务类型|申请数额|确认数额|状态";
        md += "\n---|---|---|---|---|---";
        for (const delegate of delegateList) {
            md +=
                `\n${dictGet(delegate, "strikeStartDate")}` +
                `|${escapeMarkdown(dictGet(delegate, "productName"))}(${dictGet(delegate, "productCode")})` +
                `|${dictGet(delegate, "businessTypeText1")}` +
                `|${dictGet(delegate, "applyCount")}${dictGet(delegate, "applyCountUnit")}` +
                `|${dictGet(delegate, "confirmCount")}${dictGet(delegate, "confirmCountUnit")}` +
                `|${dictGet(delegate, "appStateText")}`;
        }
    } else {
        md += "\n没有查询到任何交易记录";
    }

    return md;
}

async function getDelegateData(page: Page, context: BrowserContext): Promise<DelegateData> {
    await safeGoto(page, "https://query.1234567.com.cn");

    const cookies = await context.cookies();
    const fundTradeToken = cookies.find((c) => c.name === "fund_trade_token")?.value ?? "";

    if (!fundTradeToken) {
        throw new Error("fund_trade_token is not set");
    }

    const now = new Date();
    const startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const endDateStr = formatShanghaiDateStart(now);
    const startDateStr = formatShanghaiDateStart(startDate);

    const fetchPage = async (pageNum: number, pageSize: number) => {
        return await page.evaluate(
            async ([token, start, end, num, size]) => {
                const response = await fetch(
                    "https://query.1234567.com.cn/queryapi/trading/Query/DelegateList",
                    {
                        method: "POST",
                        headers: {
                            type: "0",
                            sort: "5",
                            "ACCESS-TOKEN": token,
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            dataType: 1,
                            startDate: start,
                            endDate: end,
                            timeType: "1",
                            busType: "0",
                            status: "0",
                            account: "",
                            fundType: "0",
                            pageSize: size,
                            pageNum: num,
                            container: "tb_delegate",
                            fundCode: "",
                            isHistory: false,
                        }),
                    },
                );
                if (!response.ok) {
                    throw new Error(`请求交易记录接口失败: HTTP ${response.status}`);
                }
                const json = await response.json<{ data?: DelegateData }>();
                return json.data ?? { totalCount: 0, list: [] };
            },
            [fundTradeToken, startDateStr, endDateStr, pageNum, pageSize] as const,
        );
    };

    const dataList: Array<ApiRecord> = [];
    let data: DelegateData = { totalCount: 0, list: [] };
    let pageNum = 1;
    const pageSize = 20;

    while (true) {
        data = await fetchPage(pageNum, pageSize);
        const batch = data.list ?? [];
        dataList.push(...batch);
        pageNum += 1;

        if (batch.length === 0 || dataList.length >= data.totalCount) {
            break;
        }
    }

    return {
        ...data,
        list: dataList,
    };
}

async function getYingkuiTableMd(page: Page, fundCode: string): Promise<string> {
    const url = `https://trade.1234567.com.cn/myassets/single?iv=false&fc=${fundCode}`;
    await safeGoto(page, url);

    const yingkuiTab = page.locator("li[data-prop=yingkui]");
    await yingkuiTab.click();

    const yingkuiTable = page.locator("table.yingkui");
    await yingkuiTable.waitFor({ state: "attached", timeout: 15_000 });

    const populatedTable = page
        .locator("table.yingkui")
        .filter({ hasText: /\d{4}-\d{2}-\d{2}|暂无|没有|无数据/ });

    try {
        await populatedTable.waitFor({ state: "attached", timeout: 5000 });
    } catch {
        // 若首次点击时页面事件尚未绑定完成，补点一次再等
        await yingkuiTab.click().catch(() => { });
        await populatedTable.waitFor({ state: "attached", timeout: 5000 }).catch(() => { });
    }

    const tableHtml = await yingkuiTable.innerHTML();
    const trRegex =
        /<tr><td>(\d{4}-\d{2}-\d{2})<\/td><td>(\S+)<\/td><td.*?>(.*?)<\/td><td.*?>(.*?)<\/td><td.*?>(.*?)<\/td><\/tr>/g;
    const matches = Array.from(tableHtml.matchAll(trRegex));

    if (matches.length === 0) {
        return "没有查询到任何盈亏数据";
    }

    let md = "日期|单位净值|日涨跌幅|当日持仓份额(份)|日盈亏";
    md += "\n---|---|---|---|---";
    for (const match of matches) {
        md += `\n${match[1]} | ${match[2]} | ${match[3]} | ${match[4]} | ${match[5]}`;
    }
    return md;
}

async function getYingkuiTablesMd(page: Page, holdData: HoldData): Promise<string> {
    let md = "# 基金每日盈亏";
    const assetList = holdData.assetList ?? [];

    if (assetList.length > 0) {
        for (const asset of assetList) {
            const fundCode = dictGet(asset, "fundCode");
            const fundName = escapeMarkdown(dictGet(asset, "fundName"));
            md += `\n\n## ${fundName}(${fundCode})`;
            md += `\n${await getYingkuiTableMd(page, fundCode)}`;
        }
    } else {
        md += "\n还没有购买任何基金";
    }

    return md;
}

export async function getHold(
    username: string,
    pass: string,
    browser: BrowserWorker,
): Promise<string> {
    const browserInstance = await launch(browser);
    let context: BrowserContext | undefined;

    try {
        context = await browserInstance.newContext({
            locale: "zh-CN",
            timezoneId: "Asia/Shanghai",
            viewport: { width: 1440, height: 900 },
        });
        const page = await context.newPage();

        // 1. 登录
        await login(page, username, pass);

        // 2. 获取持仓数据
        const holdData = await getHoldData(page);
        const holdMd = hold2md(holdData);

        // 3. 获取近 3 个月交易数据
        const delegateData = await getDelegateData(page, context);
        const delegateMd = delegate2md(delegateData);

        // 4. 获取每只基金的每日盈亏
        const yingkuiMd = await getYingkuiTablesMd(page, holdData);

        // 5. 登出（容错，避免登出失败影响已抓到的数据返回）
        try {
            await safeGoto(page, "https://trade.1234567.com.cn/MyAssets/Default");
            await Promise.all([
                page
                    .waitForURL((url) => url.hostname === "login.1234567.com.cn", {
                        timeout: 8000,
                        waitUntil: "domcontentloaded",
                    })
                    .catch(() => { }),
                page.locator(".logout").first().click({ timeout: 5000 }),
            ]);
        } catch {
            // 忽略登出阶段的非致命异常
        }

        return [holdMd, delegateMd, yingkuiMd].join("\n\n");
    } finally {
        await context?.close();
        await browserInstance.close();
    }
}
