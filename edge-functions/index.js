/**
 * EdgeOne Makers Edge Function — IP 查询服务（根路径 "/"）
 *
 * 路由规则：本文件仅匹配 "/"（根路径），按请求 Host 分发：
 *   ip.<domain>      → 返回查询网页（UI）
 *   4.ip.<domain>    → 直接返回访问者 IPv4（纯文本；站点关闭 IPv6 后仅 IPv4 可达）
 *   test.ip.<domain> → 返回本次连接实际使用的 IP：IPv6 即 IPv6 访问优先，且该地址即访问者的 IPv6
 *
 * 共享工具函数（getClientIp / familyOf / methodGuard / handleV4 / handleTest 等）
 * 由 ./_shared.js 统一提供，本文件 import 所需符号，不再内联副本。
 *
 * 其余路径由 [[default]].js 处理（/4 /test 等路径式端点）。
 * 注：不提供 6.ip.<domain>（平台无法强制仅 IPv6，与 test. 语义重复，兼容面已移除）。
 */

// subdomainPath 服务端不直接调用，但 uiScriptScope 的 grab 以其为自由标识符，
// 靠 browserScript 从 shared 命名空间按名字注入：import 声明该依赖使 esbuild 在打包时
// 保留原符号名（缺失时 esbuild 为避免捕获自由标识符会把共享符号改名，页面脚本断裂，
// 2026-08-29 线上事故；打包门禁 test/bundle-gate.mjs 把守）
import {
  browserScript,
  familyOf,
  getClientIp,
  methodGuard,
  handleV4,
  handleTest,
  baseHeaders,
  verdictFor,
  subdomainPath,
} from './_shared.js';
import * as shared from './_shared.js';

/** 子域分发表：Host 分发的唯一子域命名点——hostInfo 的成员判断与 onRequest 的处理器分发共用同一实现，
    双份清单的双向漂移在构造上不可能。导出供测试从表键派生 round-trip（表加行即自动多一条断言）。 */
export const SUBDOMAIN_HANDLERS = {
  4: handleV4,
  test: handleTest,
};

/** Host 解析：request.url 的 hostname（URL 解析自动小写、自动剥端口）。
    解析失败 hostname 落空串 → sub/base 均空，落查询网页分支，页面卡片经 grab 同源回退兜底。
    首标签命中分发表才提取 sub；未命中时 base 为整 hostname（如 foo.4.ip.<域名>），由同源回退兜底。 */
export function hostInfo(request) {
  let hostname = '';
  try {
    hostname = new URL(request.url).hostname;
  } catch (_) {
    /* ignore */
  }
  const labels = hostname.split('.');
  // hasOwnProperty.call 而非 Object.hasOwn（ES2022）：不把全站分发押在边缘运行时未验证的内建上；
  // 防原型键（如 'constructor'）经 labels[0] 误命中
  const sub =
    labels.length >= 3 && Object.prototype.hasOwnProperty.call(SUBDOMAIN_HANDLERS, labels[0])
      ? labels[0]
      : '';
  return {
    hostname,
    sub,
    base: sub ? labels.slice(1).join('.') : hostname,
  };
}

/* ——— 主页内嵌浏览器脚本（服务端不执行）：以下为浏览器端代码，以真实函数书写，———
   ——— 全部嵌套在 uiScriptScope 作用域内：页面局部函数的闭包由词法作用域结构性保证（无手工清单），———
   ——— 跨模块共享助手由 browserScript 从 shared 命名空间按名字自动拣选；语法由 node --check 直接把关。——— */
function uiScriptScope() {
  function setStatus(id, text, cls) {
    var el = document.getElementById(id);
    el.textContent = text;
    el.className = 'status ' + (cls || '');
  }

  function showHint() {
    var h = document.getElementById('hint');
    if (h) h.style.display = 'block';
  }

  function looksLikeIp(t) {
    return (
      t && t.length <= 64 && !/[一-龥]/.test(t) && (t.indexOf('.') !== -1 || t.indexOf(':') !== -1)
    );
  }

  // 端点出错时返回中文错误体（如 v4 端点的『当前通过 IPv6 连接…』）：据此区分『服务可达但拒绝』与『请求失败』
  function isServerErrorText(t) {
    return !!t && /[一-龥]/.test(t);
  }

  async function grab(base, sub, label) {
    var text = null;
    var viaFallback = false;
    try {
      var res = await fetch('https://' + sub + '.' + base + '/', { cache: 'no-store' });
      var t = (await res.text()).trim();
      if (res.ok && looksLikeIp(t)) text = t;
    } catch (e) {
      /* 子域不可达（未绑定自定义域名 / DNS 未配置），走同源回退 */
    }
    if (!text) {
      try {
        var res2 = await fetch(subdomainPath(sub), { cache: 'no-store' });
        var t2 = (await res2.text()).trim();
        if (res2.ok && looksLikeIp(t2)) {
          text = t2;
          viaFallback = true;
        } else if (isServerErrorText(t2)) {
          var reason = t2.split('，')[0] || '不可用';
          setStatus(label + '-status', reason, 'err');
          return null;
        }
      } catch (e2) {
        /* ignore */
      }
    }
    if (!text) {
      setStatus(label + '-status', '请求失败', 'err');
      return null;
    }
    document.getElementById(label).textContent = text;
    setStatus(
      label + '-status',
      viaFallback ? 'OK（同源回退）' : 'OK',
      viaFallback ? 'warn' : 'ok',
    );
    if (viaFallback) showHint();
    return text;
  }

  async function init(base) {
    var results = await Promise.all([grab(base, '4', 'v4'), grab(base, 'test', 'test')]);
    var verdict = document.getElementById('verdict');
    var testIp = results[1];
    var f = testIp ? familyOf(testIp) : null;
    var v = f ? verdictFor(f) : null;
    if (v) {
      verdict.textContent = v.text;
      verdict.className = v.cls;
    } else {
      verdict.textContent = '无法判定';
      verdict.className = 'badge unknown';
    }
    if (f === 'IPv4') {
      setStatus('test-status', '本次连接为 IPv4，无法判定 IPv6 是否存在', 'warn');
    }
    // IPv6 卡片：由双栈测试结果派生（IPv6 连接时 test 返回的地址即你的 IPv6）
    if (f === 'IPv6') {
      document.getElementById('v6').textContent = testIp;
      setStatus('v6-status', 'OK', 'ok');
    } else if (f) {
      setStatus('v6-status', '当前连接为 IPv4，未获取到 IPv6', 'err');
    } else {
      setStatus('v6-status', '不可用', 'err');
    }
    // 三个字段更新完成后一次播报；加载过程不逐项打断屏幕阅读器
    document.getElementById('announcer').textContent =
      '查询完成。IPv4：' +
      (results[0] || '未获取到') +
      '；IPv6：' +
      (f === 'IPv6' ? testIp : '未获取到') +
      '；判定：' +
      (v ? v.text : '无法判定') +
      '。';
  }

  init('__BASE__');
}

/** 主页脚本值：uiScriptScope 作用域经 browserScript 序列化（局部闭包由词法作用域保证，共享助手自动拣选）；__BASE__ 占位符由 uiScriptFor/renderUi 在实例化时替换 */
export const UI_SCRIPT = browserScript(uiScriptScope, shared);

/** BASE 白名单净化：仅保留域名字符集——base 实例化的唯一实现，renderUi 与 uiScriptFor 共用 */
function sanitizeBase(base) {
  return String(base).replace(/[^a-zA-Z0-9.-]/g, '');
}

/** 仅对可能有 4./test. 子域的自定义域名预连接；平台默认域名与本地主机必然走同源回退。
    自定义域名的 DNS 是否已配置无法由请求得知，不作额外猜测。 */
function canPreconnectSubdomains(base) {
  const hostname = String(base).toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]')
    return false;
  return hostname !== 'edgeone.site' && !hostname.endsWith('.edgeone.site');
}

/** 主页脚本的 BASE 实例化（UI 模块 interface 成员）：测试与消费方经此取得与线上一致的可执行脚本，不复刻占位符替换机制。
 * 净化后字符集内 esc 为恒等，故本函数产物与 renderUi 输出中的脚本子串逐字一致。 */
export function uiScriptFor(base) {
  return UI_SCRIPT.split('__BASE__').join(sanitizeBase(base));
}

/** 查询网页模板：仅 __VERDICT_CLS__/__VERDICT__/__PRECONNECT__/__BASE__ 四处占位符，模块加载时构建一次，请求时只做替换 */
const UI_TEMPLATE = (() => {
  const rows = [];
  rows.push('<!doctype html>');
  rows.push('<html lang="zh-CN">');
  rows.push('<head>');
  rows.push('<meta charset="utf-8">');
  rows.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  rows.push('<meta name="text-scale" content="scale">');
  rows.push('__PRECONNECT__');
  rows.push('<title>IP 查询 - EdgeOne Makers</title>');
  rows.push('<style>');
  rows.push('*{margin:0;padding:0;box-sizing:border-box}');
  rows.push(
    'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#0f1420;color:#e8edf7;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}',
  );
  rows.push('.wrap{width:100%;max-width:520px}');
  rows.push(
    'header{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px;margin-bottom:6px}',
  );
  rows.push('h1{font-size:1.25rem;font-weight:600}');
  rows.push('.sub{color:#8fa0bd;font-size:.8125rem;margin-bottom:26px}');
  rows.push('.field{margin-bottom:22px}');
  rows.push('.field:last-of-type{margin-bottom:30px}');
  rows.push(
    '.lbl{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:2px 8px;font-size:.8125rem;color:#8fa0bd;margin-bottom:6px}',
  );
  rows.push(
    '.ip{font-family:"SFMono-Regular",Consolas,"Liberation Mono",monospace;font-size:1.375rem;word-break:break-all;line-height:1.45}',
  );
  rows.push('.status{font-size:.75rem;color:#8fa0bd}');
  rows.push('.ok{color:#4ade80}.err{color:#f87171}.warn{color:#fbbf24}');
  rows.push(
    '.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.78125rem;font-weight:600}',
  );
  rows.push('.badge.ipv6{background:rgba(74,222,128,.15);color:#4ade80}');
  rows.push('.badge.ipv4{background:rgba(96,165,250,.15);color:#60a5fa}');
  rows.push('.badge.unknown{background:rgba(251,191,36,.12);color:#fbbf24}');
  rows.push(
    '.curl{background:#0d1220;border:1px solid #26324a;border-radius:8px;padding:12px 14px;font-family:Consolas,Menlo,monospace;font-size:.78125rem;line-height:1.9;color:#9fb2d1;overflow-x:auto}',
  );
  rows.push('.curl b{color:#c9d6f0;font-weight:600}');
  rows.push(
    '.hint{display:none;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.25);color:#fbbf24;font-size:.78125rem;line-height:1.7}',
  );
  rows.push(
    '.visually-hidden{position:absolute;clip-path:inset(50%);overflow:hidden;width:1px;height:1px;margin:-1px;padding:0;border:0;white-space:nowrap}',
  );
  rows.push('.foot{margin-top:18px;font-size:.75rem;color:#8fa0bd;text-align:center}');
  rows.push(
    '.foot a{display:inline-flex;align-items:center;min-block-size:24px;min-inline-size:24px;color:#7aa5ff;text-decoration:none}',
  );
  rows.push('@media (pointer:coarse){.foot a{min-block-size:44px;min-inline-size:44px}}');
  rows.push('@media (max-width:32.5em){.ip{font-size:1.0625rem}}');
  rows.push('</style>');
  rows.push('</head>');
  rows.push('<body>');
  rows.push('<div class="wrap">');
  rows.push(
    '<header><h1>IP 查询</h1><span id="verdict" class="__VERDICT_CLS__">__VERDICT__</span></header>',
  );
  rows.push('<main>');
  rows.push('<p class="sub">返回你的公网 IP 地址，不含属地、ASN 信息</p>');
  rows.push('<dl>');
  rows.push(
    '<div class="field"><dt class="lbl"><span>IPv4 地址</span><span class="status" id="v4-status">加载中…</span></dt><dd class="ip" id="v4">—</dd></div>',
  );
  rows.push(
    '<div class="field"><dt class="lbl"><span>IPv6 地址</span><span class="status" id="v6-status">加载中…</span></dt><dd class="ip" id="v6">—</dd></div>',
  );
  rows.push(
    '<div class="field"><dt class="lbl"><span>双栈测试</span><span class="status" id="test-status">加载中…</span></dt><dd class="ip" id="test">—</dd></div>',
  );
  rows.push('</dl>');
  rows.push('<div class="curl">');
  rows.push('  # 命令行用法<br>');
  rows.push('  curl <b>4.__BASE__</b> → 返回你的 IPv4<br>');
  rows.push('  curl <b>test.__BASE__</b> → 返回本次连接 IP（IPv6 即 IPv6 访问优先）');
  rows.push('  </div>');
  rows.push(
    '<div class="hint" id="hint">提示：当前为同源回退结果（未绑定自定义域名）。绑定自定义域名（全 CNAME，4. 站点关闭 IPv6 访问）后，4. 必返 IPv4，test. 返回本次连接 IP。</div>',
  );
  rows.push('<p class="visually-hidden" id="announcer" role="status" aria-atomic="true"></p>');
  rows.push('</main>');
  rows.push('<footer class="foot"><a href="/webrtc">WebRTC 检查</a> · Powered by EdgeOne</footer>');
  rows.push('</div>');
  rows.push('<script>');
  rows.push(UI_SCRIPT);
  rows.push('</script>');
  rows.push('</body></html>');
  return rows.join('\n');
})();

function renderUi(family, base) {
  let html = UI_TEMPLATE;
  // 占位符替换（徽章判定、资源提示与 BASE），并做基础转义避免注入
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const safeBase = esc(sanitizeBase(base));
  // 徽章判定收敛于 verdictFor（与浏览器 init 共用同一实现）；未知态为服务端专属『检测中…』（JS 加载后校准）
  const v = verdictFor(family) || { text: '检测中…', cls: 'badge unknown' };
  html = html.split('__VERDICT_CLS__').join(v.cls);
  html = html.split('__VERDICT__').join(v.text);
  // 跨子域 fetch 不携带凭据；anonymous 让预连接使用相同的 CORS 模式
  const preconnect = canPreconnectSubdomains(base)
    ? '<link rel="preconnect" href="https://4.' +
      safeBase +
      '" crossorigin="anonymous">\n' +
      '<link rel="preconnect" href="https://test.' +
      safeBase +
      '" crossorigin="anonymous">'
    : '';
  html = html.split('__PRECONNECT__').join(preconnect);
  html = html.split('__BASE__').join(safeBase);
  return html;
}

export async function onRequest(context) {
  const { request } = context;
  const blocked = methodGuard(request);
  if (blocked) return blocked;
  const info = hostInfo(request);

  // hostInfo 保证 sub 只会是 '' 或已验证表键——查表即全函数，无需二次守卫
  const handler = SUBDOMAIN_HANDLERS[info.sub];
  if (handler) return handler(request);

  // 根域名 / ip. 前缀 / Makers 默认域名 / 未知前缀 → 返回查询网页（首屏徽章：消费点自取 IP）
  const ip = getClientIp(request);
  // family 可为 null：verdictFor 只认 IPv4/IPv6，其余一律由 renderUi 的『检测中…』兜底，此处无需补第三态标签
  const family = familyOf(ip);
  return new Response(renderUi(family, info.base), {
    status: 200,
    headers: baseHeaders({ 'content-type': 'text/html; charset=utf-8' }),
  });
}
