# 端点与术语参考

本文档为 IP 查询服务的公开接口契约与领域术语单一来源。部署与使用步骤见 [README.md](../README.md)。

## 端点

| 端点                         | 返回                                  | JSON 内容协商 |
| ---------------------------- | ------------------------------------- | ------------- |
| `https://ip.<域名>/`         | 查询网页                              | 否            |
| `https://4.ip.<域名>/`       | 纯文本 IPv4                           | 是            |
| `https://test.ip.<域名>/`    | 本次连接使用的 IP                     | 是            |
| `https://ip.<域名>/4`        | 与 `4.` 相同，供本地或同源回退使用    | 是            |
| `https://ip.<域名>/test`     | 与 `test.` 相同，供本地或同源回退使用 | 是            |
| `https://ip.<域名>/api/self` | 包含 `ip` 与 `family` 的 JSON         | 始终 JSON     |
| `https://ip.<域名>/webrtc`   | WebRTC 泄漏检查页                     | 否            |

支持 JSON 内容协商的端点可通过 `?format=json` 或请求头 `Accept: application/json` 切换为 JSON 响应。

## 响应格式与契约

IPv6 连接访问 `test.` 时的 JSON 示例：

```json
{
  "ip": "2001:db8::1",
  "family": "IPv6",
  "service": "edgeone-ip",
  "ipv6Preferred": true
}
```

`/api/self` 响应示例：

```json
{
  "ip": "203.0.113.10",
  "family": "IPv4",
  "service": "edgeone-ip"
}
```

关键 HTTP 契约：

- **方法限制**：仅接受 `GET` 和 `HEAD`，其他方法返回 `405` 并带 `Allow: GET, HEAD`。
- **错误响应格式**：纯文本请求出错返回 `text/plain` 说明；携带 `?format=json` 或 `Accept: application/json` 时，`400` / `405` 返回结构化 JSON `{ "error": "...", "code": "..." }`（错误码：`NO_CLIENT_IP`、`IPV6_ON_V4_ENDPOINT`、`METHOD_NOT_ALLOWED`），`405` 仍保留 `Allow: GET, HEAD`。未知路径 `404` 返回 `{ "error": "not found", "code": "NOT_FOUND", "hint": "..." }`。
- **子域路径隔离**：`4.ip.<域名>` 与 `test.ip.<域名>` 仅提供根路径 `/`（及 `/favicon.ico`）；非根路径（如 `/webrtc`、`/test`、`/4`）一律返回 `404`，避免在子域暴露网页或错位端点。
- **通用响应头**：IP 响应包含 `Access-Control-Allow-Origin: *`、`Cache-Control: no-store` 与 `x-ip-family`（`IPv4` 或 `IPv6`）。
- **IPv6 优先信号**：只有本次连接为 IPv6 时才返回响应头 `x-ip-preferred: IPv6` 与 JSON 字段 `ipv6Preferred: true`；IPv4 连接不输出这两项（字段缺失表示无法判定）。
- **`4.` 站点保护**：当 `4.` 收到 IPv6 连接（通常是平台未关闭 IPv6 开关）时返回 `400`，不返回错误协议族地址。
- **IP 来源与回退**：生产环境只读取 `request.eo.clientIp`，不使用代理头。网页优先请求 `4.`、`test.` 子域，不可达时回退到 `/4`、`/test`；自定义域名页面会预连接两个子域，平台默认域名和本地主机不预连接。

## 领域术语

- **强制 IPv4**：`4.` 子域的站点语义。平台侧关闭该域名的 IPv6 接入，连接必以 IPv4 到达，函数必返回访问者 IPv4。不使用「IPv4 优先」（「优先」用于描述双栈竞争，`4.` 不存在竞争）。
- **双栈判定**：`test.` 子域的站点语义。返回本次连接实际使用的 IP；结果为 IPv6 即「IPv6 访问优先」，该地址即访问者的 IPv6。
- **派生**：IPv6 地址不独立获取，一律从双栈判定结果推出（平台无「仅 IPv6」站点状态）。
- **同源回退**：未绑定自定义域名或 DNS 未生效导致子域不可达时，网页改向同源路径端点 `/4`、`/test` 发起请求的回退通路。
- **页面脚本作用域**：单个页面的浏览器端函数与其胶水语句嵌套其中的函数单元，作为词法闭包边界与序列化单位。
