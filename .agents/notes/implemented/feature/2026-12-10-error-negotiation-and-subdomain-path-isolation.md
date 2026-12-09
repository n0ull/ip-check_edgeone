# Agent Note: 错误态 JSON 内容协商与子域路径隔离

Status: implemented

## Problem

[响应头与方法门禁](2026-08-15-preferred-header-and-method-guard.md) 将 405 固定为纯文本，而 400（无 IP / IPv6 访问 `4.`）也始终返回纯文本中文长句，404 却始终返回 JSON：携带 `?format=json` 或 `Accept: application/json` 的客户端在出错时拿到非 JSON 响应，无法用统一解析器处理失败分支。

另外，EdgeOne 文件路由将根路径交给 `index.js`（按 Host 分发）、非根路径交给 `[[default]].js`（原按 Path 分发且不检查 Host），导致 `4.ip.<域名>/webrtc`、`4.ip.<域名>/test` 等错位路径都能正常 200，破坏三域名边界。

## Decision

对原有两条行为作如下收紧与取代：

- **错误态 JSON 内容协商**（取代 [响应头与方法门禁](2026-08-15-preferred-header-and-method-guard.md) 中「405 仅返回纯文本」条款）：`_shared.js` 通过内部 `errorResponse()` 在 `wantsJson(request)` 为真时将 400 / 405 返回为 `{ error, code }` JSON（错误码 `NO_CLIENT_IP`、`IPV6_ON_V4_ENDPOINT`、`METHOD_NOT_ALLOWED`），405 仍保留 `Allow: GET, HEAD` 头；纯文本客户端（默认 `curl`）保持原有纯文本错误提示。未知路径 404 保持 JSON 并补充 `code: 'NOT_FOUND'`，主域 `hint` 补全 `/webrtc`。
- **子域路径隔离**：`hostInfo(request)` 上移至 `_shared.js` 供两入口共用（基于 `subdomainPath` 判定公开子域）。`[[default]].js` 仅在任意 Host 放行 `/favicon.ico`（204）；若 `hostInfo(request).sub` 非空（即 `4.` / `test.`），非根路径一律返回 404 `NOT_FOUND`，提示访问主域名。

## Alternatives considered

- **继续保持 400/405 纯文本不变**——JSON 集成方在正常与异常分支需混用两种解析方式，且错误文案难以程序化区分；放弃。
- **子域非根路径 301 重定向到主域名**——`4.` 站点专门关闭了 IPv6，自动跳转或误导自动化脚本以为子域支持该路径；直接 404 语义更明确，放弃重定向。

## Consequences

JSON 客户端对 200 / 400 / 404 / 405 均可一致解析 JSON 与稳定 `code`，纯文本 `curl` 行为向后兼容；`4.` 与 `test.` 子域不再暴露主域网页与错位端点，三域名契约收口。公开文档 [docs/reference.md](../../../../docs/reference.md) 与 `test/simulate.mjs` 已同步。
