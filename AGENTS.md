# AGENTS.md — IP 查询服务开发约定

本项目是 EdgeOne Makers 边缘函数 IP 查询服务：`4.ip.<域名>` 强制 IPv4，`test.ip.<域名>` 双栈判定，`ip.<域名>` 提供网页。面向人的操作指南见 [README.md](README.md)，端点契约与领域术语以 [docs/reference.md](docs/reference.md) 为单一来源。

## 核心契约

- 不提供 `6.` 子域；IPv6 地址一律由 `test.` 双栈结果派生（[三域名架构](.agents/notes/implemented/architecture/2026-08-14-platform-constraints-and-three-domain-design.md)）。
- 生产 IP 只读取 `request.eo.clientIp`，不回退代理头；本地无 `request.eo` 时回退代理头。共享实现集中在 `edge-functions/_shared.js`，两个入口通过相对路径 import 复用（[IP 获取契约](.agents/notes/implemented/architecture/2026-08-14-client-ip-acquisition-contract.md)）。
- IPv4 连接只称「连接」不称「优先」；`ipv6Preferred` 与 `x-ip-preferred` 仅在 IPv6 时输出；端点仅接受 GET/HEAD（[协议族语义](.agents/notes/implemented/feature/2026-08-14-protocol-family-semantics.md)、[响应头与方法门禁](.agents/notes/implemented/feature/2026-08-15-preferred-header-and-method-guard.md)）。

## 部署与 DNS

- 生产（GitHub Provider）通过推送 `main` 发布，禁止 CLI 直传（[部署路径](.agents/notes/implemented/process/2026-08-27-actions-removed-console-git-integration.md)）。
- CLI 直传仅限临时 Upload Provider 项目，每次必须带 `-a overseas`（不持久化，漏带回退 `global`；换区域须删项目重建）。
- DNS 全部使用 CNAME，Cloudflare 使用灰云；`4.` 站点关闭 IPv6（[部署与域名管理](.agents/notes/implemented/process/2026-08-14-deployment-area-and-domain-management.md)）。

## 本地开发、构建与陷阱

- **环境与钩子**：Node.js 18.12+；首次 `npm install` 通过 `prepare` 启用 `.githooks/pre-commit`（无 git 环境静默跳过）。本地联调用 `edgeone makers dev`（`http://localhost:8088`，用 `/4`、`/test` 验证）。
- **依赖与换行约束**：`typescript-language-server` 锁定 `^4.4.1`（5.x/6.x 要求 Node 20/22），不升级主版本；`.gitattributes` 强制 `* text=auto eol=lf` 防止 Windows CRLF 与 Prettier 冲突。
- **esbuild 打包陷阱**：EdgeOne 构建器对 `edge-functions/index.js` 与 `edge-functions/[[default]].js` 分别执行 `esbuild --bundle --format=esm`（无 `external`）。页面脚本作用域内引用的 `_shared.js` 符号**必须在入口文件显式命名 import**，否则 esbuild 会把自由标识符改名（如 `isIpv4` → `isIpv42`）导致浏览器运行期 `ReferenceError`。`test/bundle-gate.mjs` 在 `npm test` 守卫此盲区。
- **测试 harness 约束**：UI、WebRTC 与打包测试统一通过 `makeDom(html)` 解析真实 `onRequest` HTML 响应（不自动补建缺失 id），WebRTC 使用状态化 `runWebrtc`（验证 data channel、offer、STUN 前提与 4s watchdog）；测试请求路径使用公开字面量 `/4`、`/test`，不从生产 `subdomainPath` 反推。
- **验证与审查**：`npm test` 跑产品测试；`npm run verify` 依次执行格式检查、三文件 `node --check`、`npm test` 和 `npm run verify:notes`（以 `package.json` 为准）；`npm run format` 自动格式化。pre-commit 先用 lint-staged 格式化暂存文件再跑 `npm run verify`。非纯文档变更提交前执行 Standards + Spec 双轴审查，步骤见 [工作流](.agents/skills/ip-service-workflow/SKILL.md)。

## 文档地图

| 文档                                                                                                                 | 类别            | 读者            | 回答的问题                                         |
| -------------------------------------------------------------------------------------------------------------------- | --------------- | --------------- | -------------------------------------------------- |
| [README.md](README.md)                                                                                               | 操作指南        | 部署者 / 使用者 | 如何部署、配置 DNS 与站点开关、使用 curl 与网页    |
| [docs/reference.md](docs/reference.md)                                                                               | 参考            | 使用者 / 集成方 | 端点列表、响应头、JSON 契约与领域术语              |
| [三域名架构](.agents/notes/implemented/architecture/2026-08-14-platform-constraints-and-three-domain-design.md)      | 原理说明（ADR） | 维护者          | 为何采用三域名、为何不提供 `6.` 子域               |
| [IP 获取契约](.agents/notes/implemented/architecture/2026-08-14-client-ip-acquisition-contract.md)                   | 原理说明（ADR） | 维护者          | 为何生产只信 `request.eo.clientIp`、本地如何回退   |
| [协议族语义](.agents/notes/implemented/feature/2026-08-14-protocol-family-semantics.md)                              | 原理说明（ADR） | 维护者          | 为何 IPv4 不称优先、`ipv6Preferred` 为何缺省       |
| [查询网页与同源回退](.agents/notes/implemented/feature/2026-08-14-web-ui-and-same-origin-fallback.md)                | 原理说明（ADR） | 维护者          | 网页子域优先 + 同源回退与预连接取舍                |
| [WebRTC 泄漏检查](.agents/notes/implemented/feature/2026-08-14-webrtc-leak-check.md)                                 | 原理说明（ADR） | 维护者          | 浏览器本地检测边界、公共 STUN 选用与局限           |
| [WebRTC 多 STUN 与 mDNS 状态](.agents/notes/implemented/feature/2026-12-10-webrtc-multi-stun-and-mdns-status.md)     | 原理说明（ADR） | 维护者          | 主备 STUN 单一配置与显式 mDNS 保护状态区分         |
| [响应头与方法门禁](.agents/notes/implemented/feature/2026-08-15-preferred-header-and-method-guard.md)                | 原理说明（ADR） | 维护者          | `x-ip-preferred` 对齐与仅允许 GET/HEAD 的原因      |
| [错误协商与子域隔离](.agents/notes/implemented/feature/2026-12-10-error-negotiation-and-subdomain-path-isolation.md) | 原理说明（ADR） | 维护者          | 错误态 JSON 协商、`code` 契约与子域非根路径隔离    |
| [部署与域名管理](.agents/notes/implemented/process/2026-08-14-deployment-area-and-domain-management.md)              | 原理说明（ADR） | 维护者          | 区域锁定、Cloudflare 灰云、HSTS 与项目级 IPv6 兜底 |
| [控制台 Git 集成部署](.agents/notes/implemented/process/2026-08-27-actions-removed-console-git-integration.md)       | 原理说明（ADR） | 维护者          | 为何移除 GitHub Actions、改由控制台 Git 集成发布   |

## 文档、ADR 与 Issue 约定

- **文档边界**：只在上方文档地图范围内写面向人的文档；任务总结、实现笔记和重构记录写在交付报告或 PR 中，不入库。行为变化时同步更新 [docs/reference.md](docs/reference.md) 或 [README.md](README.md)。
- **ADR（原理说明）**：仅记录代码表达不了的架构、契约、平台约束与取舍，写入 `.agents/notes/implemented/{architecture,feature,process}/yyyy-mm-dd-topic.md`（单语中文）。头部固定 `# Agent Note: <标题>` 与 `Status: implemented`，正文必含 `## Problem`、`## Decision`、`## Alternatives considered`、`## Consequences`，禁止提案期章节；已接受的 ADR 不改写决策，推翻时新增 ADR 取代。格式与文档相对链接由 `npm run verify:notes` 校验。
- **Issue 追踪**：使用 GitHub Issues（`gh` CLI），triage 标签沿用默认 5 角色：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。
