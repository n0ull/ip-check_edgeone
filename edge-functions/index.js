/**
 * 根路径入口：按 Host 返回查询页、IPv4 或双栈结果。
 * 其他路径由 [[default]].js 处理；共享实现位于 _shared.js。
 */

// 页面脚本引用 isIp、familyOf、verdictFor、subdomainPath；命名 import 防止 esbuild 改名后序列化缺少依赖。
// test/bundle-gate.mjs 覆盖此约束。
import {
  browserScript,
  familyOf,
  getClientIp,
  isIp,
  methodGuard,
  handleV4,
  handleTest,
  baseHeaders,
  renderHtmlPage,
  verdictFor,
  subdomainPath,
} from './_shared.js';
import * as shared from './_shared.js';

/** hostInfo 与 onRequest 共用的 Host 分发表。 */
const SUBDOMAIN_HANDLERS = {
  4: handleV4,
  test: handleTest,
};

/** Host 解析：request.url 的 hostname（URL 解析自动小写、自动剥端口）。
    解析失败 hostname 落空串 → sub/base 均空，落查询网页分支，页面卡片经 probe 同源回退兜底。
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

/* 此作用域经 browserScript 序列化后在浏览器运行，不在服务端执行。 */
function uiScriptScope() {
  function setStatus(id, text, cls) {
    var el = document.getElementById(id);
    el.textContent = text;
    el.className = 'status ' + (cls || '');
  }

  // 端点出错时返回中文错误体（如 v4 端点的『当前通过 IPv6 连接…』）：据此区分『服务可达但拒绝』与『请求失败』
  function isServerErrorText(t) {
    return !!t && /[一-龥]/.test(t);
  }

  async function probe(base, sub) {
    try {
      var res = await fetch('https://' + sub + '.' + base + '/', { cache: 'no-store' });
      var t = (await res.text()).trim();
      if (res.ok && isIp(t)) return { ip: t, viaFallback: false, error: null };
    } catch (e) {
      /* 子域不可达（未绑定自定义域名 / DNS 未配置），走同源回退 */
    }
    try {
      var res2 = await fetch(subdomainPath(sub), { cache: 'no-store' });
      var t2 = (await res2.text()).trim();
      if (res2.ok && isIp(t2)) return { ip: t2, viaFallback: true, error: null };
      if (isServerErrorText(t2)) {
        return { ip: null, viaFallback: false, error: t2.split('，')[0] || '不可用' };
      }
    } catch (e2) {
      /* ignore */
    }
    return { ip: null, viaFallback: false, error: '请求失败' };
  }

  function setProbeStatus(id, result) {
    if (result.ip) {
      setStatus(
        id,
        result.viaFallback ? 'OK（同源回退）' : 'OK',
        result.viaFallback ? 'warn' : 'ok',
      );
    } else {
      setStatus(id, result.error || '请求失败', 'err');
    }
  }

  /** 集中视图渲染：由 { v4, test } 一次派生全部卡片、徽章、提示条与屏幕阅读器播报，消除多处覆写。 */
  function render(state) {
    var v4 = state.v4;
    var test = state.test;
    var f = test.ip ? familyOf(test.ip) : null;
    var v = f ? verdictFor(f) : null;

    if (v4.ip) document.getElementById('v4').textContent = v4.ip;
    setProbeStatus('v4-status', v4);

    if (test.ip) document.getElementById('test').textContent = test.ip;
    if (f === 'IPv4') {
      setStatus('test-status', '本次连接为 IPv4，无法判定 IPv6 是否存在', 'warn');
    } else {
      setProbeStatus('test-status', test);
    }

    // IPv6 卡片：由双栈测试结果派生（IPv6 连接时 test 返回的地址即你的 IPv6）
    if (f === 'IPv6') {
      document.getElementById('v6').textContent = test.ip;
      setStatus('v6-status', 'OK', 'ok');
    } else if (f) {
      setStatus('v6-status', '当前连接为 IPv4，未获取到 IPv6', 'err');
    } else {
      setStatus('v6-status', '不可用', 'err');
    }

    var verdict = document.getElementById('verdict');
    if (v) {
      verdict.textContent = v.text;
      verdict.className = v.cls;
    } else {
      verdict.textContent = '无法判定';
      verdict.className = 'badge unknown';
    }

    var hint = document.getElementById('hint');
    if (hint && (v4.viaFallback || test.viaFallback)) hint.style.display = 'block';

    // 三个字段更新完成后一次播报；加载过程不逐项打断屏幕阅读器
    document.getElementById('announcer').textContent =
      '查询完成。IPv4：' +
      (v4.ip || '未获取到') +
      '；IPv6：' +
      (f === 'IPv6' ? test.ip : '未获取到') +
      '；判定：' +
      (v ? v.text : '无法判定') +
      '。';
  }

  async function init(base) {
    var results = await Promise.all([probe(base, '4'), probe(base, 'test')]);
    render({ v4: results[0], test: results[1] });
  }

  init('__BASE__');
}

/** 主页脚本值：uiScriptScope 经 browserScript 序列化；__BASE__ 占位符由 renderUi 在请求时替换。 */
const UI_SCRIPT = browserScript(uiScriptScope, shared);

/** BASE 白名单净化：仅保留域名字符集。 */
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

/** 查询网页模板：仅 __VERDICT_CLS__/__VERDICT__/__PRECONNECT__/__BASE__ 四处占位符，模块加载时构建一次。 */
const UI_TEMPLATE = renderHtmlPage({
  title: 'IP 查询 - EdgeOne Makers',
  headExtra: '__PRECONNECT__',
  maxWidth: '520px',
  pageCss: [
    '.sub{color:#8fa0bd;font-size:.8125rem;margin-bottom:26px}',
    '.field{margin-bottom:22px}',
    '.field:last-of-type{margin-bottom:30px}',
    '.ip{font-size:1.375rem;word-break:break-all;line-height:1.45}',
    '.status{font-size:.75rem;color:#8fa0bd}',
    '.ok{color:#4ade80}.err{color:#f87171}.warn{color:#fbbf24}',
    '.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.78125rem;font-weight:600}',
    '.badge.ipv6{background:rgba(74,222,128,.15);color:#4ade80}',
    '.badge.ipv4{background:rgba(96,165,250,.15);color:#60a5fa}',
    '.badge.unknown{background:rgba(251,191,36,.12);color:#fbbf24}',
    '.curl{background:#0d1220;border:1px solid #26324a;border-radius:8px;padding:12px 14px;font-family:Consolas,Menlo,monospace;font-size:.78125rem;line-height:1.9;color:#9fb2d1;overflow-x:auto}',
    '.curl b{color:#c9d6f0;font-weight:600}',
    '.hint{display:none;margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(251,191,36,.08);border:1px solid rgba(251,191,36,.25);color:#fbbf24;font-size:.78125rem;line-height:1.7}',
    '.visually-hidden{position:absolute;clip-path:inset(50%);overflow:hidden;width:1px;height:1px;margin:-1px;padding:0;border:0;white-space:nowrap}',
    '.foot{margin-top:18px;font-size:.75rem;color:#8fa0bd;text-align:center}',
    '.foot a{display:inline-flex;align-items:center;min-block-size:24px;min-inline-size:24px;color:#7aa5ff;text-decoration:none}',
    '@media (pointer:coarse){.foot a{min-block-size:44px;min-inline-size:44px}}',
    '@media (max-width:32.5em){.ip{font-size:1.0625rem}}',
  ],
  body: [
    '<header><h1>IP 查询</h1><span id="verdict" class="__VERDICT_CLS__">__VERDICT__</span></header>',
    '<main>',
    '<p class="sub">返回你的公网 IP 地址，不含属地、ASN 信息</p>',
    '<dl>',
    '<div class="field"><dt class="lbl"><span>IPv4 地址</span><span class="status" id="v4-status">加载中…</span></dt><dd class="ip" id="v4">—</dd></div>',
    '<div class="field"><dt class="lbl"><span>IPv6 地址</span><span class="status" id="v6-status">加载中…</span></dt><dd class="ip" id="v6">—</dd></div>',
    '<div class="field"><dt class="lbl"><span>双栈测试</span><span class="status" id="test-status">加载中…</span></dt><dd class="ip" id="test">—</dd></div>',
    '</dl>',
    '<div class="curl">',
    '  # 命令行用法<br>',
    '  curl <b>4.__BASE__</b> → 返回你的 IPv4<br>',
    '  curl <b>test.__BASE__</b> → 返回本次连接 IP（IPv6 即 IPv6 访问优先）',
    '  </div>',
    '<div class="hint" id="hint">提示：当前为同源回退结果（未绑定自定义域名）。绑定自定义域名（全 CNAME，4. 站点关闭 IPv6 访问）后，4. 必返 IPv4，test. 返回本次连接 IP。</div>',
    '<p class="visually-hidden" id="announcer" role="status" aria-atomic="true"></p>',
    '</main>',
    '<footer class="foot"><a href="/webrtc">WebRTC 检查</a> · Powered by EdgeOne</footer>',
  ],
  script: UI_SCRIPT,
});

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
