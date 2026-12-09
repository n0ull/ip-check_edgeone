# Agent Note: WebRTC 多 STUN 备选与 mDNS 保护状态区分

Status: implemented

## Problem

[WebRTC 泄漏检查](2026-08-14-webrtc-leak-check.md) 仅配置了单一公共 STUN 节点 `stun.miwifi.com:3478`，在海外或部分网络下可能 UDP 不可达导致无法获取公网映射；同时页面把「浏览器启用 mDNS 隐藏了 `.local` 候选」与「未发现局域网候选」混为同一占位文案，且底部说明误写为「显示为 `.local`」（与代码丢弃 `.local` 的行为矛盾）。

## Decision

在保留原有本地计算边界的前提下升级两处实现（`edge-functions/[[default]].js`）：

- **主备多 STUN 单一配置**：以 `STUN_SERVERS` 集中配置 `stun.miwifi.com:3478` 与 `stun.cloudflare.com:3478`，同时注入 `RTCPeerConnection.iceServers` 与按钮前的第三方隐私披露文案，兼顾国内与海外网络可达性且确保披露与实际请求永不漂移。
- **区分 mDNS 保护状态并修正说明**：在 `onicecandidate` 显式识别 `host` 候选中的 `.local` 主机名并记录 `mdns` 标记（仍不输出 `.local` 主机名），界面明确区分「已启用 mDNS 保护」「部分已被 mDNS 隐藏」「已暴露本机地址」「未发现」；同步修正底部 `.note` 文案并统一用词为「WebRTC 泄漏」。

## Alternatives considered

- **仅使用 Cloudflare STUN 替换 `stun.miwifi.com`**——国内部分运营商对海外 STUN 丢包严重，单节点反而降低国内可用性；保留双节点主备，放弃替换。
- **在页面增加 STUN 下拉选择器**——增加交互与状态复杂度，而浏览器 ICE 引擎天然支持 `iceServers[].urls` 数组并行/回退探测；放弃手动切换控件。

## Consequences

浏览器在同一次检测中配置两个 STUN 节点，能否获得公网映射取决于当前网络的可达性。隐私提示在检测前列出全部已配置的节点及端口。局域网地址栏单独标注 mDNS 隐藏、未发现局域网 IP 或无法检测。
