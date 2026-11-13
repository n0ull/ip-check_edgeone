# IP 查询服务

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/makers/new?repository-url=https%3A%2F%2Fgithub.com%2Fn0ull%2Fip-check_edgeone&project-name=ip-check)

用 EdgeOne Edge Functions 返回访问者的公网 IP。下文以 `example.com` 为例，请替换为你的域名。

## 部署

1. 准备已完成实名认证的腾讯云账号和一个域名。使用全球可用区（不含中国大陆）时无需 ICP 备案，改回含中国大陆区域则需要备案。
2. 点击上方按钮创建 Makers 项目。需要通过推送持续部署时，请使用自己的 fork，并将部署链接中的 `repository-url` 改为 fork 地址；之后推送 `main` 即可发布。
3. 在 Makers「域名管理」中添加三个域名，并按平台提示完成验证：

   ```text
   ip.example.com
   4.ip.example.com
   test.ip.example.com
   ```

4. 平台会为每个域名分配 CNAME 目标，将 `ip`、`4.ip`、`test.ip` 分别指向各自目标，不要混用。三条记录都只能使用 CNAME，不能用 A/AAAA 替代。使用 Cloudflare 时必须选择 **DNS only（灰云）**，否则返回的会是 Cloudflare 节点地址。
5. 关闭 `4.ip.example.com` 的 IPv6 访问，保持另外两个域名开启。三个域名均开启 HTTPS 强制跳转（301）、HTTP/2、HSTS（`max-age=31536000` + `includeSubDomains`，preload 关）和 OCSP 装订。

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

- `https://ip.example.com/`：查看 IPv4、IPv6 和双栈判定。
- `https://ip.example.com/webrtc`：检查 WebRTC 暴露的公网与局域网地址。检测结果在本机计算，但公共 STUN 服务可以看到你的公网 IP，页面会在检测前提示。

IPv4 连接无法证明 IPv6 是否存在，因此不会显示“IPv6 优先”。

## 可选：CLI 直传与默认域名

<details>
<summary>展开</summary>

GitHub Provider 项目不能使用 CLI 直传。以下命令仅适用于临时创建的 Upload Provider 项目：

```bash
# 将 ip-check-preview 替换为你的项目名
edgeone makers deploy -n ip-check-preview -a overseas
edgeone makers deploy -n ip-check-preview -e preview -a overseas
```

每次部署都要带 `-a overseas`，漏带会回退到 `global`（含中国大陆）。区域在首次部署时确定，换区域会另建同名项目，不能通过再次部署修改。

默认域名默认开启访问保护，直接访问返回 401。浏览器先打开部署输出中带有 `eo_token`、`eo_time` 参数的完整令牌 URL，写入 Cookie 后即可访问。使用 curl 时，改为保存并携带 Cookie：

```bash
DEFAULT_URL='https://project-id.edgeone.site'
TOKEN_URL='粘贴部署输出中的完整令牌 URL'
curl -L -c cookies.txt "$TOKEN_URL"
curl -b cookies.txt "$DEFAULT_URL/test"
```

`cookies.txt` 含访问凭证，已加入 `.gitignore`，验证后可删除。绑定自定义域名后不需要令牌。

</details>

## 本地开发

<details>
<summary>展开</summary>

需要 Node.js 18.12+ 和 EdgeOne CLI：

```bash
npm install -g edgeone
edgeone login
npm install
edgeone makers dev
```

本地服务位于 `http://localhost:8088`。`/4` 和 `/test` 可用于本地验证；没有 `request.eo` 时，本地函数从代理头读取测试 IP。

提交前运行：

```bash
npm run verify
```

页面、DOM、WebRTC 与打包测试的当前策略见[公共 HTML 与状态化 WebRTC 测试门禁](.agents/notes/implemented/testing/2026-11-13-public-html-and-stateful-webrtc-tests.md)。

需要自动修正格式时运行 `npm run format`。

`npm install` 会启用仓库内的 pre-commit：先格式化暂存文件，再执行 `npm run verify`。

主要目录：

```text
edge-functions/  页面、IP 端点和共享实现
test/            逻辑、DOM 沙箱与打包测试
scripts/         钩子安装和 Agent Note 校验
.agents/         开发约定与决策记录
```

</details>

## 端点与配置参考 <a id="endpoints"></a>

<details>
<summary>展开</summary>

| 端点                         | 返回                                  |
| ---------------------------- | ------------------------------------- |
| `https://ip.<域名>/`         | 查询网页                              |
| `https://4.ip.<域名>/`       | 纯文本 IPv4                           |
| `https://test.ip.<域名>/`    | 本次连接使用的 IP                     |
| `https://ip.<域名>/4`        | 与 `4.` 相同，供本地或同源回退使用    |
| `https://ip.<域名>/test`     | 与 `test.` 相同，供本地或同源回退使用 |
| `https://ip.<域名>/api/self` | 包含 `ip` 和 `family` 的 JSON         |
| `https://ip.<域名>/webrtc`   | WebRTC 检查页                         |

`4.`、`test.`、`/4` 和 `/test` 支持 `?format=json` 或 `Accept: application/json`。`/api/self` 始终返回 JSON。

IPv6 连接访问 `test.` 时的 JSON 示例：

```json
{
  "ip": "...",
  "family": "IPv6",
  "service": "edgeone-ip",
  "ipv6Preferred": true
}
```

`/api/self` 返回形如 `{"ip":"...","family":"IPv4","service":"edgeone-ip"}` 的 JSON。

端点仅接受 GET 和 HEAD，其他方法返回 405 并带 `Allow: GET, HEAD`。IP 响应包含 `Access-Control-Allow-Origin: *` 和 `Cache-Control: no-store`。`x-ip-family` 表示协议族；只有 IPv6 连接才会返回 `x-ip-preferred: IPv6` 和 JSON 字段 `ipv6Preferred`。

生产环境的 IP 回显只读取 `request.eo.clientIp`，不使用可伪造的代理头。网页优先请求 `4.`、`test.` 子域，未配置自定义域名时回退到 `/4`、`/test`。自定义域名页面会预连接两个子域，平台默认域名和本地主机不预连接。

更换域名时只需更新 DNS，无需修改函数。若控制台只能统一设置 IPv6，需保持 `4.` 的仅 IPv4 语义，可将它拆到独立项目。

不使用 CLI 时，也可在控制台创建边缘函数，将 3 条触发规则分别绑定到三个子域，并读取 `request.eo.clientIp`。

</details>

开发约定见 [AGENTS.md](AGENTS.md)。平台参考：[EdgeOne CLI](https://cloud.tencent.com/document/product/1552/127423) · [Edge Functions](https://cloud.tencent.com/document/product/1552/127416) · [自定义域名](https://cloud.tencent.com/document/product/1552/127404)。
