# Day Day Fund MCP Server

一个通过Playwright模拟登录天天基金获取相关数据的MCP服务。

目前支持的方法如下：

- getHold: 获取个人持仓数据


## 发布

本服务需要发布到Cloudflare的Worker上，需要新建一个`.dev.vars`文件，然后填入下面的值：

```
# MCP验证key，因为是公开访问的，通过这个来提供基本的验证
MCP_API_KEY=xxxx
# 天天基金账号
DAY_DAY_FUND_USERNAME=登录用户名
DAY_DAY_FUND_PASSWORD=登陆密码
```

然后运行`pnpm deploy`就发布了，通过MCP客户端设置的URL如下：

```
https://day-day-fund-mcp-server.xxx.workers.dev/mcp?key=<在.dev.vars中设置的MCP_API_KEY>
```


# 本地调试

运行下面的命令启动调试客户端：

```sh
npx @modelcontextprotocol/inspector
```

运行`pnpm dev`启动后在inspector客户端添加服务器即可，URL类似下面：

```
http://localhost:5173/mcp?key=<在.dev.vars中设置的MCP_API_KEY>
```

