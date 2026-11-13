# Agent Note: Git 提交前预检钩子

Status: implemented

## Problem

本地验证（语法检查、逻辑断言、DOM 沙箱、Agent Note 格式）此前全靠提交者自觉执行 `npm test`，漏跑则缺陷直达 push 甚至生产部署；仓库无 CI 测试环节（生产部署由控制台 Git 集成承担，只构建不测试——见[部署路径修正笔记](2026-08-27-actions-removed-console-git-integration.md)），本地钩子是唯一拦截环节。

## Decision

仓库内置 `.githooks/pre-commit`（POSIX sh）：先执行 `npx --no-install lint-staged`，仅对暂存文件运行 Prettier 并重新暂存格式化结果，再运行 `npm run verify`；验证命令的组成以 `package.json` 的 `verify` script 为唯一权威，任一失败即阻断提交。`npm test` 只运行产品测试，Agent Note 校验由 `verify` 在其后追加，提交门禁范围不变。`npm run format` 格式化全部维护文件，`npm run format:check` 只读检查；冻结的归档笔记、生成目录与第三方指南由 `.prettierignore` 排除。
启用方式为 `git config core.hooksPath .githooks`，由 `scripts/install-hooks.mjs`（挂在 npm `prepare` 钩子）在 `npm install` 时自动执行；无 git 或非仓库环境（如 Makers 一键部署的构建环境）静默跳过、不阻断安装。手工启用命令记录在 README 的本地调试一节。

## Alternatives considered

- **husky 等钩子管理器**——`core.hooksPath` 已是 git 原生能力且现有脚本够用，再引入钩子管理器不划算；Prettier/lint-staged 只负责文件处理，不替代钩子机制；放弃。
- **提交前对全仓执行 `prettier --write`**——会改动未暂存文件，且格式化结果还需安全地重新暂存；lint-staged 只处理本次提交内容，避免混入无关修改；放弃。
- **依赖 CI 做测试门替代本地钩子**——Actions 工作流当前不含测试步骤，且本地拦截反馈更快、成本更低；两者互补，本笔记解决本地侧。

## Consequences

提交即先格式化暂存文件，再触发完整本地验证：格式不统一、漏跑测试、双文件漂移、漏写或写错 Agent Note 在 commit 时被拦截；钩子脚本随仓库版本管理，克隆后 `npm install` 自动生效。
代价：`prepare` 钩子在无 git 环境打印一行跳过提示（无害）；提交时会产生一次暂存文件格式化与回写，较大的格式化差异需由提交者审查；`--no-verify` 仍可绕过——预检定位为防疏忽，不防故意。
