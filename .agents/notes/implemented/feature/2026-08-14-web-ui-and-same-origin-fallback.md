# Agent Note: 查询网页与同源回退

Status: implemented

## Problem

`ip.<域名>` 网页需要同时展示 IPv4、IPv6 与双栈判定，但浏览器页面本身只经一个协议族到达。默认域名（未绑定自定义域名）下 `4.`/`test.` 子域不存在，直接抓取必然失败——网页必须给出可用的降级路径，而不是满屏『请求失败』。

## Decision

网页（`edge-functions/index.js` 内联渲染）采用『**子域优先 + 同源回退**』抓取策略：

- JS 先请求 `https://4.<BASE>/` 与 `https://test.<BASE>/`（`BASE` 由页面 Host 推导，服务端注入）；
- 子域抓取失败（DNS 未配置、证书未签发等）时，回退到同源路径端点 `/4`、`/test`（同源携带令牌 Cookie，默认域名下可用）；回退路径事实由 `_shared.js` 的 `subdomainPath` 单源提供，与服务端路由 switch 共用同一实现（见[端点路径事实单源化笔记](../simplification/2026-08-29-endpoint-path-fact-single-sourcing.md)）；
- 回退发生时显示提示条（`.hint`），说明需绑定自定义域名后才能获取精确结果；
- IPv6 卡片由双栈测试结果**派生**：`test.` 返回 IPv6 即显示该地址，IPv4 则显示『当前连接为 IPv4，未获取到 IPv6』；
- 判定徽章服务端先行注入（本次连接的协议族），JS 加载完成后以 `test.` 结果校准；
- 布局为工具站极简样式：三个字段垂直堆叠（label 在上、大字 IP 在下，状态小字置于 label 行右侧），无卡片装饰、无『本页连接』行（其信息与双栈测试行重复）；
- 无障碍结构使用 `header`/`main`/`footer` 地标与 `dl`/`dt`/`dd` 字段关系；三个字段更新完成后由唯一 `role="status"` 的视觉隐藏区域一次性汇总播报，加载过程不逐项播报；状态与页脚次级文字使用 `#8fa0bd`，相对页面背景对比度为 6.95:1；
- 字号使用 `rem`，通过 `<meta name="text-scale" content="scale">` 接受系统文字缩放，不覆盖根字号；响应式断点使用 `em`，标题与状态行允许换行；页脚链接以 `min-block-size`/`min-inline-size` 保持至少 24×24px，`pointer:coarse` 下至少 44×44px；
- 自定义域名在 `<head>` 输出 `4.`/`test.` 的匿名 CORS `preconnect`，提前建立与页面抓取一致的连接；当前平台默认域名 `*.edgeone.site` 与本地主机不输出，避免已知同源回退场景的无效连接。自定义域名 DNS 是否已配置无法由请求得知，不作额外猜测。

所有响应带 `Cache-Control: no-store` 与 `Access-Control-Allow-Origin: *`（跨子域抓取需要），IP 回显不允许被缓存。

## Alternatives considered

- **仅子域抓取、失败即报错**——默认域名下网页不可用，与用户实际使用路径（先用默认域名验证）冲突；放弃。
- **仅同源路径抓取**（不请求子域）——自定义域名绑定后无法展示独立的 4./test. 结果（两协议族一次请求拿不全）；放弃。
- **所有域名一律预连接**——平台默认域名与本地主机没有可用的 4./test. 子域，只会增加无效 DNS/TLS 尝试；按可确定的主机类型跳过，放弃一刀切。
- **静态 `index.html` + 函数仅做 API**——静态资源优先于函数路由，子域根路径将返回网页而非纯文本 IP，破坏 curl 语义；放弃，UI 全部由函数渲染。

## Consequences

网页在默认域名、未配 DNS、已绑自定义域名三种状态下都可用：前两者展示同源回退结果并提示，后者展示精确的 IPv4/双栈判定。
代价是网页依赖 JS 抓取（无 JS 时仅显示静态结构、徽章与服务端注入的判定，IP 值需 JS 填充），以及 `BASE` 推导限定入口为 `ip.<域名>`（从其他前缀打开时子域拼接错误，由同源回退兜底；该行为已由 hostInfo 形状矩阵钉住，见[Host 分发表笔记](../architecture/2026-08-29-hostinfo-table-driven-dispatch.md)）。
