---
name: ip-service-workflow
description: 'IP 查询服务（EdgeOne Makers Edge Functions）的开发、验证、部署与线上排查工作流——修改 edge-functions/ 代码、运行本地测试、部署到 overseas 区域、绑定自定义域名与站点设置、排查 curl/网页访问异常时使用，或请求如 "部署" "更新函数" "提交" "curl 无返回" "域名配置" 时。'
---

# IP 查询服务工作流

核心契约、构建陷阱与 ADR 规则见 [AGENTS.md](../../../AGENTS.md)；端点契约与术语见 [docs/reference.md](../../../docs/reference.md)；部署与域名配置细节见 [部署与域名管理 ADR](../../notes/implemented/process/2026-08-14-deployment-area-and-domain-management.md)。

## 变更主流程

1. **实现**：修改代码 + 对应测试断言；仅在涉及架构/契约/平台取舍时新增或同步 ADR，行为变更同步更新 [README.md](../../../README.md) 或 [docs/reference.md](../../../docs/reference.md)。
2. **门禁**：运行 `npm run verify` 确认全绿（迭代中可仅格式化变更文件）。变异冒烟使用临时脚本或 heredoc，执行前先断言 `mutated !== original`。
3. **审查（提交前）**：执行 Standards + Spec 双轴审查（纯文档/注释编辑豁免），有发现先修复再提交。
4. **提交**：pre-commit 自动格式化暂存文件并执行 `npm run verify`。
5. **部署与线上验证**：推送 `main` 发布生产，按下方「线上排查」验证。

## 部署

- **生产**：`git push origin main`（控制台 Git 集成自动构建；GitHub Provider 禁止 CLI 直传）。
- **临时冒烟**（仅限 Upload Provider 项目）：`npx edgeone makers deploy -n <项目名> -a overseas`（必须带 `-a overseas`）。默认域名带访问保护，先访问部署输出中的令牌 URL 种 Cookie，再带 Cookie 请求。

## 线上排查

1. **区分状态与协议**：`curl https://4.ip.<域名>/` 应返回 IPv4；`curl http://…` 会收到 301 空 body（正常行为，使用 `https://` 或 `-L`）；默认域名未带令牌 Cookie 返回 401。
2. **校验端点契约**：对照 [docs/reference.md](../../../docs/reference.md) 检查 `/4`、`/test`、`/api/self` 返回体与响应头。
3. **检查 DNS**：`Resolve-DnsName` 确认 `4.` 仅 A 记录、`test.` 与 `ip.` 双栈，且 CNAME 指向 EdgeOne 地址（`*.pages.dnsoe*.com`）。
