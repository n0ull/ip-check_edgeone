# Agent Note: 公共 HTML 与状态化 WebRTC 测试门禁

Status: implemented

## Problem

测试评审发现多组假绿与结构耦合：DOM 沙箱自动补建任意 id 且把初始值改为空串，页面脚本绕过 HTML 直接执行导出值；服务器徽章断言会被内嵌脚本中的同文案满足；WebRTC 隐私断言只查 `request.eo` 字样；WebRTC mock 无 STUN/offer 前提也制造候选，所有场景绕过 4 秒 watchdog；HTTP 400 在 fetch mock 中变成 `ok: true`。另有入口源码字面量、生成脚本函数名/结尾和 Host 分发表自派生 oracle，拒绝等价重构或提供自我实现断言。

## Decision

- **权威边界**：本篇是当前页面、DOM、WebRTC 与打包测试策略的唯一权威；其他笔记保留各自历史决策，仅以指针衔接当前测试事实。变异冒烟的执行约束由[工作流](../../skills/ip-service-workflow/SKILL.md)承载。
- **公共 HTML seam**：`makeDom(html)` 以 linkedom 解析真实 `onRequest` 响应，保留初始占位符，未知 id 返回 null，并从唯一 `script` 元素取得浏览器脚本。UI、WebRTC 与打包门禁均从该入口执行，不再直接消费测试专用脚本导出。
- **真实响应语义**：UI fetch 路由以 `Response` 保留状态。同源回退分别覆盖 IPv4 双成功与 IPv6 下 `/4` 400、`/test` 返回 IPv6 的组合；测试请求路径使用公开字面量 `/4`、`/test`，不跟随被测 fact 自动移动。
- **状态化 WebRTC harness**：`runWebrtc` 共享给源码与打包测试。MockPC 要求 data channel、有效 offer/localDescription 与 STUN/TURN 配置后才产生对应候选；受控时钟分别驱动正常 ICE 结束和 4000 ms watchdog。断言覆盖点击后的 busy 状态、超时前未完成、关闭连接与最终恢复；完成等待有 1 秒失败上限，watchdog 回归会报错而非悬挂测试。
- **独立断言**：simulate 检查解析后的实际 verdict、响应中不存在夹带的具体客户端 IP、真正缺失的 `eo.clientIp`，以及固定 Host 正负例。删除入口源码拼写、生成脚本函数名/后缀和 HTML 格式钉住；序列化器以执行结果证明嵌套助手、共享依赖和胶水语句可用。
- **文档同步**：本决策部分更新[页面脚本作用域](../architecture/2026-08-29-page-script-scope-and-browserscript.md)、[renderUi interface](../architecture/2026-08-29-renderui-ui-module-interface.md)、[Host 分发表](../architecture/2026-08-29-hostinfo-table-driven-dispatch.md)、[端点路径 fact](../simplification/2026-08-29-endpoint-path-fact-single-sourcing.md) 与[打包门禁](2026-08-29-bundle-gate.md) 中的测试衔接事实；运行时装配和公开端点不变。

## Alternatives considered

### Why not 保留自动补建 DOM，再增加更多 id 文本守卫？

守卫仍受引号、属性顺序、注释和脚本字符串干扰，也无法恢复真实初始占位符或 HTML 解析。解析公共响应同时消除模板缺失、脚本未嵌入和 BASE 替换三类盲区，比逐条补丁更直接。

### Why not 每次 `npm test` 启动真实浏览器？

真实浏览器适合部署冒烟，但把浏览器安装、显示环境和外部 STUN 可用性引入每个提交门禁会牺牲速度与确定性。当前门禁验证交付 HTML、DOM 状态迁移和 WebRTC 生命周期前提；真实 STUN 流量与视觉布局仍不属于该层。

### Why not 继续从生产 fact 派生测试路径？

生产两侧共用 fact 已消除衔接漂移，但测试 oracle 必须独立表达公开 `/4`、`/test` 契约。字面量让 fact 被误改时测试有独立失败来源，而不是夹具与实现一起移动。

## Consequences

买到的：模板/脚本衔接、真实占位符、HTTP 失败、IPv6 回退、WebRTC watchdog 与 busy 状态进入门禁；源码与打包产物走同一公共 seam，等价源码重构不再被文本断言拦截。

付出的：新增 linkedom 开发依赖与一个小型受控时钟/PC harness。测试仍是确定性 DOM/网络模拟，不证明浏览器排版或真实 STUN 服务可达；这些边界需在部署冒烟层观察。
