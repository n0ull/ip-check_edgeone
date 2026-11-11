# AGENTS.md — IP 查询服务开发约定

本项目是 EdgeOne Makers 边缘函数 IP 查询服务：`4.ip.<域名>` 强制 IPv4，`test.ip.<域名>` 双栈判定，`ip.<域名>` 提供网页。

## 核心契约

- 不提供 `6.` 子域；IPv6 地址由 `test.` 的双栈结果派生。[架构约定](.agents/notes/implemented/architecture/2026-08-14-platform-constraints-and-three-domain-design.md)
- 生产 IP 只读取 `request.eo.clientIp`，不回退可伪造的代理头。共享实现集中在 `edge-functions/_shared.js`，两个入口通过 import 复用。[IP 契约](.agents/notes/implemented/architecture/2026-08-14-client-ip-acquisition-contract.md)
- IPv4 连接只称“连接”，不称“优先”；`ipv6Preferred` 仅在 IPv6 时输出。[语义约定](.agents/notes/implemented/feature/2026-08-14-protocol-family-semantics.md)

## 部署与 DNS

- 当前 GitHub Provider 项目通过推送 `main` 发布，不使用 CLI 直传。
- CLI 直传仅限 Upload Provider 一次性项目，每次必须带 `-a overseas`；漏带回退 `global`，换区域须删项目重建。
- DNS 全部使用 CNAME，Cloudflare 使用灰云；`4.` 站点关闭 IPv6。[部署管理](.agents/notes/implemented/process/2026-08-14-deployment-area-and-domain-management.md)

## 修改与验证

- 环境要求 Node.js 18.12+，首次运行 `npm install`。
- 非平凡变更必须更新相关测试、[README.md](README.md) 和 Agent Note；Agent Note 格式见 [.agents/notes/README.md](.agents/notes/README.md)，通过 `npm run verify:notes` 校验。
- 验证依次执行 `npm run format:check`、三个函数文件的 `node --check` 和 `npm test`。测试构成以 `package.json` 为准。
- pre-commit 先用 Prettier 格式化暂存文件，再执行语法检查与测试；钩子由 `npm install` 启用。
- 提交前进行 Standards + Spec 双轴审查，纯文档编辑豁免。[工作流](.agents/skills/ip-service-workflow/SKILL.md)

## 维护文档

- 决策与 ADR 写入 `.agents/notes/`，不使用 `docs/adr/`。
- 领域术语以 [CONTEXT.md](CONTEXT.md) 为准；新增或调整术语时同步更新。详见 [docs/agents/domain.md](docs/agents/domain.md)。
