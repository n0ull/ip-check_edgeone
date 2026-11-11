# Agent Note: 使用者视角的仓库整理与 Node 18 开发契约

Status: implemented

## Problem

首次接触仓库的使用者需要在部署、curl 验证和本地开发之间快速分流，但 README 的示例存在省略 HTTPS、Shell 占位符不便复制、默认域名只讲浏览器授权、JSON 支持范围过宽及手工验证漏列语法检查等实际阻力。开发依赖还引入了隐性版本矛盾：文档允许 Node 18，`typescript-language-server@6.0.2` 却要求 Node 22.22.2，导致使用者在安装阶段才遇到引擎警告或失败。

## Decision

- 保持现有文件与三域名契约不变，按使用者任务整理 README：以部署与使用为主路径，高级内容使用 `<details>` 折叠，将本地调试标为可选，区分按钮部署与 CLI 前置条件；示例统一使用 `example.com` 或具体项目名，curl 明确 HTTPS；持续部署补充 fork 推送权限前提。
- 修正文档契约：只有 `4.`、`test.` 及路径式 `/4`、`/test` 参与 JSON 内容协商；IP 回显不依赖第三方 IP 查询服务与 WebRTC 公共 STUN 分开表述；手工验证显式列出三个 `node --check` 后再运行 `npm test`。
- 默认域名授权同时给出浏览器与 curl 路径：curl 用 `curl -L -c cookies.txt` 获取令牌 Cookie，再用 `curl -b cookies.txt` 请求端点；`/cookies.txt` 加入 `.gitignore`，避免访问凭证误提交。
- 保留 Node 18 开发契约，在 `package.json` 声明 `engines.node >=18.12.0`（lint-staged 的最低版本要求），并将 `typescript-language-server` 固定为 `^4.4.1`，避免 5.x/6.x 对 Node 20/22 的额外要求。
- README 继续只写操作与事实，不承载决策理由；维护者文档入口集中于 AGENTS.md，继承[README 内容边界](2026-08-27-readme-content-boundary.md)。
- `.gitattributes` 以 `* text=auto eol=lf` 统一文本换行，避免 Windows 的 CRLF 转换与 Prettier LF 规则反复冲突。

## Alternatives considered

- **把最低 Node 版本提高到 22.22.2**——可继续使用最新 LSP，但会无必要地收缩现有使用者的开发环境；当前只使用基础 JavaScript/TypeScript 语言服务，选择兼容版本代价更小。
- **移动或删除 Agent/测试目录以“简化”仓库**——这些文件仍承担部署决策、验证与维护职责，且不影响平台部署；采用入口分流而非破坏性整理。
- **只保留浏览器令牌说明**——curl 不共享浏览器 Cookie，默认域名会返回 401；补充独立 Cookie jar 示例。
- **让 `npm test` 继续被称为全部本地门禁**——它不包含三个 `node --check`，会误导手工验证；将语法检查显式列入命令块。

## Consequences

使用者可以按部署、验证或本地开发任务直接找到对应步骤，示例可直接复制且默认域名 curl 授权路径闭合。Node 18.12+ 与全部直接开发依赖的引擎声明一致，安装期不再被 LSP 6.x 隐性提高要求。
代价是 LSP 主版本降为 4.4.1；当前不消费 5.x/6.x 新特性，未来若需要这些特性，必须同时重评 Node 最低版本，而不能只升级依赖。README 的维护入口更短，贡献规则仍由 AGENTS 与 Agent Notes 单一承载。
