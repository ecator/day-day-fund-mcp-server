import {
    launch,
    type BrowserContext,
    type BrowserWorker,
    type Page,
} from "@cloudflare/playwright";

interface AssetTotalItem {
    strValue?: string;
}

interface HoldData {
    assetTotal: AssetTotalItem[];
    assetList?: Record<string, unknown>[];
}

interface DelegateData {
    totalCount: number;
    list: Record<string, unknown>[];
}

function escapeMarkdown(text: string): string {
    return text
        .replace(/\\/g, "\\\\")
        .replace(/\r\n/g, "<br>")
        .replace(/\n/g, "<br>")
        .replace(/\|/g, "\\|");
}

function dictGet(
    d: Record<string, unknown>,
    key: string,
    defaultValue = "",
): string {
    const val = d[key];
    return val === null || val === undefined ? defaultValue : String(val);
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
        md +=
            "\n产品代码|产品名称|产品类型|最新净值|净值日期|金额（元）|持仓收益（元）|持仓收益（%）";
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
    await page.goto("https://trade.1234567.com.cn/myAssets/hold");
    return await page.evaluate(async () => {
        const response = await fetch("https://trade.1234567.com.cn/request/hold", {
            method: "POST",
            headers: {
                sort: "5",
                type: "0",
            },
        });
        const json = (await response.json()) as { result: HoldData };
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

async function getDelegateData(
    page: Page,
    context: BrowserContext,
): Promise<DelegateData> {
    await page.goto("https://query.1234567.com.cn");

    const cookies = await context.cookies();
    const fundTradeToken =
        cookies.find((c) => c.name === "fund_trade_token")?.value ?? "";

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
                const json = (await response.json()) as { data: DelegateData };
                return json.data;
            },
            [fundTradeToken, startDateStr, endDateStr, pageNum, pageSize] as const,
        );
    };

    const dataList: Record<string, unknown>[] = [];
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
    await page.goto(url);
    await page.waitForLoadState("networkidle");
    await page.locator("li[data-prop=yingkui]").click();
    await page.waitForLoadState("networkidle");

    const tableHtml = await page.locator("table.yingkui").innerHTML();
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

async function getYingkuiTablesMd(
    page: Page,
    holdData: HoldData,
): Promise<string> {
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
        context = await browserInstance.newContext();
        const page = await context.newPage();

        // 1. 登录
        await page.goto("https://login.1234567.com.cn/login");
        await page.locator("#tbname").click();
        await page.locator("#tbname").fill(username);
        await page.locator("#tbpwd").click();
        await page.locator("#tbpwd").fill(pass);
        await page.locator("#protocolCheckbox").check();
        await page.locator("#btn_login").click();
        await page.waitForLoadState("networkidle");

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
            await page.goto("https://trade.1234567.com.cn/MyAssets/Default");
            await page.locator(".logout").first().click();
            await page.waitForLoadState("networkidle");
        } catch {
            // 忽略登出阶段的非致命异常
        }

        return [holdMd, delegateMd, yingkuiMd].join("\n\n");
    } finally {
        await context?.close();
        await browserInstance.close();
    }
}