/**
 * 非根路径入口：/4、/test、/api/self 和 /webrtc。
 * 根路径由 index.js 处理；共享实现位于 _shared.js。
 */

// 页面脚本引用 isIp、isIpv4、familyOf、subdomainPath；命名 import 防止 esbuild 改名后序列化缺少依赖。
// test/bundle-gate.mjs 覆盖此约束。
import {
  browserScript,
  getClientIp,
  hostInfo,
  methodGuard,
  handleV4,
  handleTest,
  familyOf,
  jsonResponse,
  baseHeaders,
  isIp,
  isIpv4,
  renderHtmlPage,
  subdomainPath,
} from './_shared.js';
import * as shared from './_shared.js';

// 浏览器配置和隐私提示共用节点列表，避免新增节点时遗漏披露。
const STUN_SERVERS = ['stun.miwifi.com:3478', 'stun.cloudflare.com:3478'];

/* 此作用域经 browserScript 序列化后在浏览器运行，不在服务端执行。 */
function webrtcScriptScope() {
  function $(id) {
    return document.getElementById(id);
  }

  function addIp(arr, ip) {
    if (ip && arr.indexOf(ip) < 0) arr.push(ip);
  }

  // 非公网判定：IPv4 拒私网/CGNAT（100.64.0.0/10，RFC 6598，移动网常见——srflx 经 CGNAT 反射内层地址，误判为公网必误报泄漏）/回环/链路本地；
  // IPv6 拒 ULA（fc00::/7，即 fc…/fd… 前缀）与链路本地（fe80::/10）
  function isPublicIp(ip) {
    return isIpv4(ip)
      ? !/^(10\.|127\.|169\.254\.|192.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(
          ip,
        )
      : !/^f[cd][0-9a-f]{2}:|^fe80:/.test(ip);
  }

  function detect(timeout) {
    return new Promise(function (resolve) {
      var out = { pub: [], loc: [], hasMdnsHost: false, err: null };
      var done = false;
      var pc = null;
      var timer = null;
      function finish() {
        if (done) return;
        done = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          pc.close();
        } catch (_) {
          /* ignore */
        }
        resolve(out);
      }
      try {
        pc = new RTCPeerConnection({ iceServers: [{ urls: '__STUN_URLS__' }] });
      } catch (e) {
        out.err = '浏览器不支持 WebRTC';
        finish();
        return;
      }
      try {
        pc.createDataChannel('probe');
      } catch (_) {
        /* ignore */
      }
      pc.onicecandidate = function (e) {
        var candidate = e.candidate;
        if (!candidate) {
          finish();
          return;
        }
        var line = candidate.candidate || '';
        // RFC 8839 将候选地址放在第 5 个字段，后面的 raddr 是关联地址。
        var address = line.trim().split(/\s+/)[4];
        var isHost = candidate.type === 'host';
        if (isHost && /\.local\.?$/i.test(address)) {
          out.hasMdnsHost = true;
          return;
        }
        var isPlaceholder = address === '0.0.0.0' || address === '::';
        if (isPlaceholder || !isIp(address)) return;
        if (candidate.type === 'srflx') addIp(out.pub, address);
        else if (isHost) addIp(out.loc, address);
      };
      pc.createOffer()
        .then(function (o) {
          return pc.setLocalDescription(o);
        })
        .catch(function (e) {
          out.err = e && e.message ? e.message : String(e);
          finish();
        });
      timer = setTimeout(finish, timeout);
    });
  }

  async function fetchIp(path) {
    try {
      var r = await fetch(path, { cache: 'no-store' });
      var t = (await r.text()).trim();
      if (r.ok && isIp(t)) return t;
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  function addressForComparison(ip, family) {
    if (family !== 'IPv6') return ip;
    try {
      // URL 的 IPv6 主机序列化把压缩式和展开式归一为相同的地址文本。
      return new URL('http://[' + ip + ']/').hostname;
    } catch (_) {
      return ip;
    }
  }

  function evaluateVerdict(pub, ext) {
    if (!ext) return { cls: 'err', text: '无法获取当前出口 IP，请返回主页重试。' };
    // family 对齐：ext 来自 HTTP 出口（IPv6 优先时 /test 返回 IPv6），srflx 的协议族取决于 STUN 路径，二者无同族契约——
    // 跨族字符串比较恒不相等，会对无泄漏的 IPv6 优先用户误报泄漏；无同族公网映射属「无法对比」而非「泄漏」
    var extFamily = familyOf(ext);
    var sameFamilyPub = pub.filter(isPublicIp).filter(function (p) {
      return familyOf(p) === extFamily;
    });
    if (!sameFamilyPub.length) {
      return {
        cls: 'warn',
        text: '未获取到与出口同协议族的 WebRTC 公网映射（STUN 不可达、网络限制、协议族不匹配或映射为 CGNAT 私网），无法对比；已显示的局域网 IP 属于本机网卡。',
      };
    }
    var exitAddress = addressForComparison(ext, extFamily);
    var differentPublicIps = sameFamilyPub.filter(function (ip) {
      return addressForComparison(ip, extFamily) !== exitAddress;
    });
    if (!differentPublicIps.length) {
      return { cls: 'ok', text: 'WebRTC 公网 IP 与当前出口 IP 一致，未发现 WebRTC 泄漏。' };
    }
    return {
      cls: 'warn',
      text:
        'WebRTC 暴露了不同的公网 IP（' +
        differentPublicIps.join(', ') +
        '），与当前出口（' +
        ext +
        '）不一致，可能存在 WebRTC 泄漏（如 VPN/代理未覆盖）。',
    };
  }

  function describeLocalStatus(state) {
    if (state.loc.length) {
      return {
        text: state.hasMdnsHost ? '部分局域网 IP 已被 mDNS 隐藏' : '已暴露本机地址',
        cls: 'status warn',
      };
    }
    if (state.hasMdnsHost) {
      return {
        text: '浏览器已启用 mDNS 隐藏局域网 IP',
        cls: 'status ok',
      };
    }
    if (state.err) return { text: '无法检测局域网 IP', cls: 'status warn' };
    return { text: '未发现局域网 IP', cls: 'status' };
  }

  /** 集中视图渲染：由检测状态一次更新按钮、公网/局域网/mDNS 状态/出口卡片与判定区。 */
  function render(state) {
    var btn = $('run');
    btn.disabled = state.busy;
    btn.textContent = state.busy ? '检测中…' : '重新检测';
    if (state.busy) return;
    $('pub').textContent = state.pub.length
      ? state.pub.join('\n')
      : state.err
        ? '—（' + state.err + '）'
        : '—（未获取到公网映射）';
    $('loc').textContent = state.loc.length ? state.loc.join('\n') : '—';
    var locView = describeLocalStatus(state);
    var locStatus = $('loc-status');
    locStatus.textContent = locView.text;
    locStatus.className = locView.cls;
    $('ext').textContent = state.ext || '—';
    var verdict = $('verdict');
    verdict.className = 'verdict ' + state.verdict.cls;
    verdict.textContent = state.verdict.text;
  }

  async function run() {
    render({ busy: true });
    var r = await detect(4000);
    var ext = await fetchIp(subdomainPath('test'));
    render({
      busy: false,
      pub: r.pub,
      loc: r.loc,
      hasMdnsHost: r.hasMdnsHost,
      err: r.err,
      ext: ext,
      verdict: evaluateVerdict(r.pub, ext),
    });
  }

  $('run').addEventListener('click', run);
}

// esbuild 可能改写引号，所以替换时匹配两种字符串定界符。
const WEBRTC_SCRIPT = browserScript(webrtcScriptScope, shared).replace(
  /['"]__STUN_URLS__['"]/,
  () => JSON.stringify(STUN_SERVERS.map((server) => 'stun:' + server)),
);

/** WebRTC 检查页：纯浏览器端检测（RTCPeerConnection + ICE candidates），结果不发送到服务器；模块加载时构建一次。 */
const WEBRTC_HTML = renderHtmlPage({
  title: 'WebRTC 检查 - IP 查询',
  maxWidth: '560px',
  pageCss: [
    'a{display:inline-flex;align-items:center;min-block-size:24px;min-inline-size:24px;color:#7aa5ff;text-decoration:none}',
    '.sub{color:#8fa0bd;font-size:.8125rem;margin-bottom:22px;line-height:1.7}',
    'button{display:inline-flex;align-items:center;justify-content:center;min-block-size:24px;min-inline-size:24px;background:#2a3a5c;color:#e8edf7;border:1px solid #7aa5ff;border-radius:8px;padding:10px 22px;font-size:.875rem;cursor:pointer}',
    'button:disabled{opacity:.5;cursor:default}',
    '.field{margin-top:20px}',
    '.status{font-size:.75rem;color:#8fa0bd}',
    '.status.ok{color:#4ade80}.status.warn{color:#fbbf24}',
    '.ip{font-size:1rem;overflow-wrap:anywhere;white-space:pre-line;line-height:1.6}',
    '.verdict{margin-top:20px;padding:12px 14px;border-radius:8px;font-size:.84375rem;line-height:1.8}',
    '.verdict:empty{margin-top:0;padding:0}',
    '.verdict.ok{background:rgba(74,222,128,.12);color:#4ade80}',
    '.verdict.warn{background:rgba(251,191,36,.1);color:#fbbf24}',
    '.verdict.err{background:rgba(248,113,113,.12);color:#f87171}',
    '.note{margin-top:16px;font-size:.75rem;color:#8fa0bd;line-height:1.7}',
    '@media (pointer:coarse){a,button{min-block-size:44px;min-inline-size:44px}}',
    '@media (max-width:32.5em){.ip{font-size:.875rem}}',
  ],
  body: [
    '<header><h1>WebRTC 检查</h1><a href="/">← 返回</a></header>',
    '<main>',
    '<p class="sub" id="stun-privacy">检测浏览器 WebRTC 暴露的公网与局域网 IP。结果由浏览器本地计算，不会发送至本站。点击检测后，浏览器可能向 ' +
      STUN_SERVERS.join('、') +
      ' 发起 STUN 请求。这些第三方服务可看到你的公网 IP。</p>',
    '<button id="run" aria-describedby="stun-privacy">开始检测</button>',
    '<dl>',
    '<div class="field"><dt class="lbl">公网 IP（WebRTC）</dt><dd class="ip" id="pub">—</dd></div>',
    '<div class="field"><dt class="lbl"><span>局域网 IP</span><span class="status" id="loc-status"></span></dt><dd class="ip" id="loc">—</dd></div>',
    '<div class="field"><dt class="lbl">当前出口 IP</dt><dd class="ip" id="ext">—</dd></div>',
    '</dl>',
    '<div class="verdict" id="verdict" role="status" aria-atomic="true"></div>',
    '<p class="note">STUN 不可达时，可能无法获取 WebRTC 公网 IP。浏览器用 mDNS 隐藏局域网地址时，本页会显示保护状态并省略 .local 主机名。WebRTC 泄漏指浏览器绕过 VPN/代理暴露真实公网 IP，本页可帮助判断当前浏览器是否如此。</p>',
    '</main>',
  ],
  script: WEBRTC_SCRIPT,
});

export async function onRequest(context) {
  const { request } = context;
  const blocked = methodGuard(request);
  if (blocked) return blocked;
  let path = '/';
  try {
    const u = new URL(request.url);
    path = u.pathname.replace(/\/+$/, '') || '/';
  } catch (_) {
    /* ignore */
  }

  if (path === '/favicon.ico') {
    return new Response(null, { status: 204, headers: baseHeaders() });
  }

  // 子域路径收口：4. 与 test. 仅提供根路径 /（由 index.js 处理），避免在强制 IPv4/双栈子域暴露网页或错位端点。
  const { sub } = hostInfo(request);
  if (sub) {
    return jsonResponse(
      {
        error: 'not found',
        code: 'NOT_FOUND',
        hint: '子域名 ' + sub + '. 仅提供根路径 /，网页与路径端点请访问主域名。',
      },
      404,
    );
  }

  // 页面回退与服务端路由共用 subdomainPath。
  switch (path) {
    case subdomainPath('4'):
      return handleV4(request);
    case subdomainPath('test'):
      return handleTest(request);
    case '/webrtc':
      return new Response(WEBRTC_HTML, {
        status: 200,
        headers: baseHeaders({ 'content-type': 'text/html; charset=utf-8' }),
      });
    case '/api/self': {
      // /api/self 自取 IP（消费点取用）：其余分支经 handler 自取或无需 IP
      const ip = getClientIp(request);
      return jsonResponse({
        ip: ip || null,
        family: familyOf(ip) || 'unknown',
        service: 'edgeone-ip',
      });
    }
    default:
      return jsonResponse(
        {
          error: 'not found',
          code: 'NOT_FOUND',
          hint:
            '可用端点: ' + subdomainPath('4') + ' ' + subdomainPath('test') + ' /api/self /webrtc',
        },
        404,
      );
  }
}
