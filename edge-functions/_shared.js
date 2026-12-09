/**
 * 两个入口共享的工具与端点处理器。
 * 本文件不导出 onRequest，因此不会注册为函数路由。
 */

/** IPv4 严格判定：四段十进制，每段 0-255，无前导垃圾字符。拒绝 256.1.1.1 等越界输入 */
export function isIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (p.length === 0 || p.length > 3) return false;
    for (let i = 0; i < p.length; i++) {
      if (p[i] < '0' || p[i] > '9') return false;
    }
    const n = parseInt(p, 10);
    return n >= 0 && n <= 255;
  });
}

/** IPv6 合法性判定：全字符为十六进制/冒号/点（兼容 IPv4-mapped），含 :: 压缩或段数 ≥4，长度上限 64。 */
export function isIpv6(ip) {
  return (
    typeof ip === 'string' &&
    ip.length <= 64 &&
    ip.indexOf(':') !== -1 &&
    /^[0-9a-f:.]+$/i.test(ip) &&
    (ip.indexOf('::') !== -1 || ip.split(':').length >= 4)
  );
}

/** 合法 IPv4 或 IPv6 判定（服务端代理头、前端响应校验与 ICE 提取共用单一实现）。 */
export function isIp(ip) {
  return isIpv4(ip) || isIpv6(ip);
}

/** 协议族判定：'IPv6' | 'IPv4'；空/非法输入返回 null——第三态语义留调用点：/api/self 补 'unknown'；
    页面侧不补充（服务端徽章由 renderUi『检测中…』兜底、浏览器 init 走『无法判定』） */
export function familyOf(ip) {
  if (!ip) return null;
  return isIpv6(ip) ? 'IPv6' : 'IPv4';
}

/** 徽章判定表（family → 文案/样式 的唯一来源）：服务端 renderUi 首屏注入与浏览器 init 校准共用同一实现（经 browserScript 序列化注入页面）。
    未知态不归此管——服务端『检测中…』（尚未发生）与浏览器『无法判定』（已失败）语义不同，各留调用点。 */
export function verdictFor(family) {
  if (family === 'IPv6') return { text: 'IPv6 访问优先', cls: 'badge ipv6' };
  if (family === 'IPv4') return { text: 'IPv4 连接', cls: 'badge ipv4' };
  return null;
}

/**
 * 获取客户端真实 IP。
 * 生产环境（EdgeOne 边缘节点注入 request.eo）：只信 eo.clientIp，忽略可伪造的代理头；
 * 本地调试环境（edgeone makers dev，无 eo 对象）才回退到常见代理头。
 */
export function getClientIp(request) {
  try {
    const eo = request.eo;
    if (eo && typeof eo === 'object') {
      // 生产环境：即使 eo.clientIp 缺失也不再回退代理头（防伪造），宁可返回空
      return typeof eo.clientIp === 'string' ? eo.clientIp : '';
    }
  } catch (_) {
    /* ignore */
  }
  const h = request.headers;
  for (const name of [
    'x-forwarded-for',
    'x-real-ip',
    'true-client-ip',
    'eo-client-ip',
    'cf-connecting-ip',
  ]) {
    const v = h.get(name);
    if (!v) continue;
    const first = String(v).split(',')[0].trim();
    if (isIp(first)) return first;
  }
  return '';
}

export function baseHeaders(extra) {
  return Object.assign(
    {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate',
      'cdn-cache-control': 'no-store',
      'access-control-allow-origin': '*',
      'x-powered-by': 'EdgeOne Makers',
    },
    extra || {},
  );
}

function textResponse(body, status, extra) {
  return new Response(body, { status: status || 200, headers: baseHeaders(extra) });
}

export function jsonResponse(obj, status, extra) {
  return new Response(JSON.stringify(obj, null, 2) + '\n', {
    status: status || 200,
    headers: baseHeaders(
      Object.assign({ 'content-type': 'application/json; charset=utf-8' }, extra),
    ),
  });
}

function wantsJson(request) {
  let u = null;
  try {
    u = new URL(request.url);
  } catch (_) {
    /* ignore */
  }
  if (u && u.searchParams.get('format') === 'json') return true;
  const acc = request.headers.get('accept') || '';
  return acc.indexOf('application/json') !== -1;
}

/** 统一错误响应：客户端要求 JSON 时返回结构化 { error, code }，否则返回纯文本；保留 Allow 等附加头。 */
function errorResponse(request, message, status, code, extra) {
  if (wantsJson(request)) {
    return jsonResponse({ error: message.trim(), code }, status, extra);
  }
  return textResponse(message, status, extra);
}

/** 方法门禁：本服务只有 IP 回显与页面，非 GET/HEAD 一律 405；放行返回 null */
export function methodGuard(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return errorResponse(request, '仅支持 GET/HEAD 请求。\n', 405, 'METHOD_NOT_ALLOWED', {
      allow: 'GET, HEAD',
    });
  }
  return null;
}

/** 页面回退、路由与 404 提示共用的子域路径映射；未知子域返回 null。 */
export function subdomainPath(sub) {
  if (sub === '4') return '/4';
  if (sub === 'test') return '/test';
  return null;
}

/** Host 解析（根入口与路径入口共用）：基于 subdomainPath 识别公开子域，防原型键误命中。 */
export function hostInfo(request) {
  let hostname = '';
  try {
    hostname = new URL(request.url).hostname;
  } catch (_) {
    /* ignore */
  }
  const labels = hostname.split('.');
  const sub = labels.length >= 3 && subdomainPath(labels[0]) !== null ? labels[0] : '';
  return {
    hostname,
    sub,
    base: sub ? labels.slice(1).join('.') : hostname,
  };
}

export function handleV4(request) {
  const ip = getClientIp(request);
  if (!ip) return errorResponse(request, '无法获取客户端 IP 地址。\n', 400, 'NO_CLIENT_IP');
  if (isIpv6(ip)) {
    return errorResponse(
      request,
      '当前通过 IPv6 连接，无法获取您的 IPv4 地址。\n' +
        '请在 4.<domain> 的站点设置中关闭 IPv6 访问（强制仅 IPv4 可达），或改用 test 端点。\n',
      400,
      'IPV6_ON_V4_ENDPOINT',
    );
  }
  if (wantsJson(request)) return jsonResponse({ ip, family: 'IPv4', service: 'edgeone-ip' });
  return textResponse(ip + '\n', 200, { 'x-ip-family': 'IPv4' });
}

export function handleTest(request) {
  const ip = getClientIp(request);
  if (!ip) return errorResponse(request, '无法获取客户端 IP 地址。\n', 400, 'NO_CLIENT_IP');
  const family = familyOf(ip);
  if (wantsJson(request)) {
    // 仅当本次连接确为 IPv6 时输出 ipv6Preferred；
    // IPv4 连接无法判定"IPv6 是否存在/是否优先"，故不输出该字段
    const payload = { ip, family, service: 'edgeone-ip' };
    if (family === 'IPv6') payload.ipv6Preferred = true;
    return jsonResponse(payload);
  }
  // x-ip-preferred 与 ipv6Preferred 对齐：仅 IPv6 连接时输出；IPv4 连接无法判定『优先』，不输出该头
  const extra = { 'x-ip-family': family };
  if (family === 'IPv6') extra['x-ip-preferred'] = 'IPv6';
  return textResponse(ip + '\n', 200, extra);
}

/**
 * 序列化页面作用域及其递归引用的共享函数。
 * scope 不得使用解构参数：函数体由首个左花括号与末个右花括号界定。
 * 非函数导出会被忽略。
 */
export function browserScript(scope, shared) {
  const src = scope.toString();
  const body = src.slice(src.indexOf('{') + 1, src.lastIndexOf('}'));
  const emitted = [];
  const seen = {};
  let frontier = body;
  for (;;) {
    let grew = false;
    for (const name of Object.keys(shared)) {
      if (seen[name] || !new RegExp('\\b' + name + '\\b').test(frontier)) continue;
      seen[name] = true;
      const fn = shared[name];
      if (typeof fn !== 'function') continue;
      const fnSrc = fn.toString();
      emitted.push(fnSrc);
      frontier += '\n' + fnSrc;
      grew = true;
    }
    if (!grew) break;
  }
  return emitted.join('\n') + '\n' + body.trim() + '\n';
}

/** 两页共用的基础页面壳与暗色主题样式（单一来源，消除两入口模板重复）。 */
export function renderHtmlPage({ title, headExtra, maxWidth, pageCss, body, script }) {
  const rows = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="text-scale" content="scale">',
  ];
  if (headExtra) rows.push(headExtra);
  rows.push(
    '<title>' + title + '</title>',
    '<style>',
    '*{margin:0;padding:0;box-sizing:border-box}',
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#0f1420;color:#e8edf7;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}',
    '.wrap{width:100%;max-width:' + maxWidth + '}',
    'header{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px;margin-bottom:6px}',
    'h1{font-size:1.25rem;font-weight:600}',
    '.lbl{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:2px 8px;font-size:.8125rem;color:#8fa0bd;margin-bottom:6px}',
    '.ip{font-family:"SFMono-Regular",Consolas,"Liberation Mono",monospace}',
    ...pageCss,
    '</style>',
    '</head>',
    '<body>',
    '<div class="wrap">',
    ...body,
    '</div>',
    '<script>',
    script,
    '</script>',
    '</body></html>',
  );
  return rows.join('\n');
}
