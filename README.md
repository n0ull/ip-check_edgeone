# IP 查询服务

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/makers/new?repository-url=https%3A%2F%2Fgithub.com%2Fn0ull%2Fip-check_edgeone&project-name=ip-check)

用 EdgeOne Edge Functions 返回访问者的公网 IP。下文以 `example.com` 为例，请替换为你的域名。

## 部署

1. 准备已完成实名认证的腾讯云账号和一个域名。选择全球可用区（不含中国大陆）时无需 ICP 备案；切回含中国大陆区域需要备案。
2. 点击上方按钮创建 Makers 项目。如需通过推送持续部署，先 fork 本仓库，将按钮链接中的 `repository-url` 改为你的 fork 地址；之后推送 `main` 即自动发布。
3. 在 Makers「域名管理」中添加三个域名并完成验证：

   ```text
   ip.example.com
   4.ip.example.com
   test.ip.example.com
   ```

4. 在 DNS 服务商处将三条记录分别以 **CNAME** 指向平台分配的各自目标，不要混用，不要用 A/AAAA 替代。使用 Cloudflare 时必须选择 **DNS only（灰云）**，否则返回的是 Cloudflare 节点地址。
5. 站点设置：关闭 `4.ip.example.com` 的 IPv6 访问，保持另外两个域名开启；三个域名均开启 HTTPS 强制跳转（301）、HTTP/2、HSTS（`max-age=31536000` + `includeSubDomains`，preload 关）和 OCSP 装订。若控制台只有项目级 IPv6 开关，可将 `4.` 拆到独立项目。更换域名时只需更新 DNS，无需改代码。

## 使用

```bash
# 只返回 IPv4
curl https://4.ip.example.com/

# 返回本次连接使用的 IP；返回 IPv6 即代表 IPv6 访问优先
curl https://test.ip.example.com/

# JSON 输出
curl "https://test.ip.example.com/?format=json"
```

网页入口：

- `https://ip.example.com/`：查看 IPv4、IPv6 和双栈判定，点击 IP 地址或 `curl` 命令即可复制。
- `https://ip.example.com/webrtc`：检查 WebRTC 暴露的公网与局域网地址，并查看 mDNS 保护状态。结果在浏览器本地计算。页面在检测前列出可能访问的第三方 STUN 节点，这些服务可看到你的公网 IP。
  同族公网映射中若有地址与当前出口 IP 不同，页面会列出不同的地址并提示可能泄漏。同一 IPv6 地址的压缩式和展开式视为一致。浏览器无法启动检测时，局域网地址状态显示「无法检测局域网 IP」。

IPv4 连接无法证明 IPv6 是否存在，因此不会显示「IPv6 优先」。完整端点、响应头与 JSON 字段见 [端点与术语参考](docs/reference.md)。

## 可选：CLI 直传与默认域名

<details>
<summary>展开（仅适用于临时创建的 Upload Provider 项目）</summary>

GitHub Provider 项目不支持 CLI 直传，以下命令仅适用于手动创建的 Upload Provider 项目：

```bash
# 将 ip-check-preview 替换为你的项目名
edgeone makers deploy -n ip-check-preview -a overseas
edgeone makers deploy -n ip-check-preview -e preview -a overseas
```

每次部署必须带 `-a overseas`，漏带会回退到 `global`（含中国大陆）。区域在首次部署时锁定，换区域需另建项目。

默认域名开启访问保护，直接访问返回 401。浏览器先打开部署输出中带 `eo_token`、`eo_time` 的令牌 URL 写入 Cookie；curl 改为保存并携带 Cookie：

```bash
DEFAULT_URL='https://project-id.edgeone.site'
TOKEN_URL='粘贴部署输出中的完整令牌 URL'
curl -L -c cookies.txt "$TOKEN_URL"
curl -b cookies.txt "$DEFAULT_URL/test"
```

`cookies.txt` 含访问凭证，已加入 `.gitignore`，验证后可删除。绑定自定义域名后无需令牌。

</details>

端点与术语参考见 [docs/reference.md](docs/reference.md)；开发约定、文档地图与决策记录见 [AGENTS.md](AGENTS.md)。平台文档：[EdgeOne CLI](https://cloud.tencent.com/document/product/1552/127423) · [Edge Functions](https://cloud.tencent.com/document/product/1552/127416) · [自定义域名](https://cloud.tencent.com/document/product/1552/127404)。
