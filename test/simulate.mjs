/**
 * 本地逻辑验证脚本（无需 EdgeOne 环境，Node 18+ 直接运行：npm test）
 * 模拟 EdgeOne 边缘运行时：构造 Request（可携带 request.eo），调用 onRequest(context) 并断言结果。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  bodyText,
  createFetchMock,
  createPendingTracker,
  makeDom,
  requestWithIp,
  runScript,
} from './helpers/dom-sandbox.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

const indexMod = await import(pathToFileURL(path.join(root, 'edge-functions', 'index.js')).href);
const catchAllMod = await import(
  pathToFileURL(path.join(root, 'edge-functions', '[[default]].js')).href
);
const sharedMod = await import(pathToFileURL(path.join(root, 'edge-functions', '_shared.js')).href);

let passed = 0;
let failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('  ✔ ' + name);
  } else {
    failed++;
    console.log('  ✘ ' + name + (detail ? ' — ' + detail : ''));
  }
}

function makeRequest(host, pathname, opts) {
  const req = new Request('https://' + host + (pathname || '/'), {
    method: (opts && opts.method) || 'GET',
    headers: opts && opts.headers ? opts.headers : {},
  });
  if (opts && opts.eo) {
    Object.defineProperty(req, 'eo', { value: opts.eo, enumerable: true });
  }
  return req;
}

async function call(mod, host, pathname, opts) {
  const request = makeRequest(host, pathname, opts);
  const res = await mod.onRequest({ request, params: {}, env: {}, waitUntil: () => {} });
  const body = await res.text();
  return { res, body };
}

function isSuccessfulJson(response) {
  const contentType = response.headers.get('content-type') || '';
  const mimeType = contentType.split(';', 1)[0].trim().toLowerCase();
  return response.status === 200 && mimeType === 'application/json';
}

async function section(title, fn) {
  console.log('\n== ' + title + ' ==');
  await fn();
}

// ---------- index.js：Host 子域名分发 ----------
await section('index.js · Host 分发', async () => {
  const eo4 = { clientIp: '1.2.3.4', geo: {} };
  const eo6 = { clientIp: '240e:390:abcd:1234::1', geo: {} };

  // 4.ip.<domain> → IPv4 纯文本
  let r = await call(indexMod, '4.ip.example.com', '/', { eo: eo4 });
  check(
    '4. 返回 IPv4 纯文本',
    r.res.status === 200 && r.body.trim() === '1.2.3.4',
    'body=' + JSON.stringify(r.body),
  );
  check('4. 响应头 x-ip-family=IPv4', r.res.headers.get('x-ip-family') === 'IPv4');
  check('4. 响应头 CORS', r.res.headers.get('access-control-allow-origin') === '*');
  check('4. 响应头 no-store', (r.res.headers.get('cache-control') || '').includes('no-store'));

  // 4.ip.<domain> + IPv6 连接 → 400 提示（纯文本与 JSON 内容协商）
  r = await call(indexMod, '4.ip.example.com', '/', { eo: eo6 });
  check(
    '4. IPv6 连接时返回 400 与提示',
    r.res.status === 400 && r.body.includes('IPv4'),
    'body=' + JSON.stringify(r.body.slice(0, 60)),
  );
  r = await call(indexMod, '4.ip.example.com', '/?format=json', { eo: eo6 });
  let errJson = null;
  try {
    errJson = JSON.parse(r.body);
  } catch (_) {}
  check(
    '4. IPv6 连接 ?format=json → 400 结构化 JSON（IPV6_ON_V4_ENDPOINT）',
    r.res.status === 400 &&
      (r.res.headers.get('content-type') || '').includes('application/json') &&
      !!errJson &&
      errJson.code === 'IPV6_ON_V4_ENDPOINT' &&
      typeof errJson.error === 'string',
  );

  // test.ip.<domain> → 连接 IP（IPv6 ⇒ IPv6 优先）
  r = await call(indexMod, 'test.ip.example.com', '/', { eo: eo6 });
  check('test. IPv6 连接返回 IPv6 地址', r.res.status === 200 && r.body.trim() === eo6.clientIp);
  check('test. 响应头 CORS', r.res.headers.get('access-control-allow-origin') === '*');
  check('test. x-ip-preferred=IPv6', r.res.headers.get('x-ip-preferred') === 'IPv6');
  r = await call(indexMod, 'test.ip.example.com', '/', { eo: eo4 });
  check('test. IPv4 连接返回 IPv4 地址', r.res.status === 200 && r.body.trim() === '1.2.3.4');
  check(
    'test. IPv4 连接不输出 x-ip-preferred（无法判定优先）',
    r.res.headers.get('x-ip-preferred') === null,
  );

  // test. 支持 ?format=json
  r = await call(indexMod, 'test.ip.example.com', '/?format=json', { eo: eo6 });
  let j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    'test. ?format=json 输出 JSON',
    isSuccessfulJson(r.res) && j?.ip === eo6.clientIp && j.ipv6Preferred === true,
    'body=' + JSON.stringify(r.body.slice(0, 80)),
  );
  r = await call(indexMod, 'test.ip.example.com', '/?format=json', { eo: eo4 });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    'test. IPv4 连接 JSON 不含 ipv6Preferred（无法判定）',
    isSuccessfulJson(r.res) && j?.family === 'IPv4' && !('ipv6Preferred' in j),
    'body=' + JSON.stringify(r.body.slice(0, 120)),
  );

  // ip.<domain> → UI（覆盖 IPv4 / IPv6 / 无 IP 三种首屏 SSR 状态）
  r = await call(indexMod, 'ip.example.com', '/', { eo: eo4 });
  const ui = makeDom(r.body);
  const uiText = bodyText(ui.document);
  check(
    'ip. 返回 HTML UI',
    r.res.status === 200 &&
      (r.res.headers.get('content-type') || '').includes('text/html') &&
      ui.document.querySelector('h1')?.textContent.includes('IP 查询'),
    'ct=' + r.res.headers.get('content-type'),
  );
  check(
    'UI 正文包含三项查询字段',
    ['IPv4 地址', 'IPv6 地址', '双栈测试'].every((label) => uiText.includes(label)),
  );
  check(
    'UI 正文包含查询子域',
    uiText.includes('4.ip.example.com') && uiText.includes('test.ip.example.com'),
  );
  check('UI 整页无残留模板占位符', !/__[A-Z_]+__/.test(r.body));
  check('UI 首屏服务端判定：IPv4 → IPv4 连接', ui.els.verdict?.textContent.trim() === 'IPv4 连接');
  const uiV6Res = await call(indexMod, 'ip.example.com', '/', { eo: eo6 });
  const uiV6 = makeDom(uiV6Res.body);
  check(
    'UI 首屏服务端判定：IPv6 → IPv6 访问优先',
    uiV6.els.verdict?.textContent.trim() === 'IPv6 访问优先',
  );
  const uiUnknownRes = await call(indexMod, 'ip.example.com', '/', { eo: { geo: {} } });
  const uiUnknown = makeDom(uiUnknownRes.body);
  check(
    'UI 首屏服务端判定：无 IP → 检测中…',
    uiUnknown.els.verdict?.textContent.trim() === '检测中…',
  );
  const statusRegion = ui.document.querySelector('[role="status"][aria-atomic="true"]');
  check('UI 含无障碍结果播报区', !!statusRegion);
  const textScale = ui.document.querySelector('meta[name="text-scale"]');
  check('UI 接受系统文字缩放', !!textScale && textScale.getAttribute('content') === 'scale');
  check(
    '主页含 WebRTC 检查入口',
    Array.from(ui.document.querySelectorAll('a')).some((a) => a.getAttribute('href') === '/webrtc'),
  );
  const preconnects = Array.from(ui.document.querySelectorAll('link[rel="preconnect"]'));
  check(
    '自定义域名预连接 4./test. 子域',
    preconnects.length === 2 &&
      ['https://4.ip.example.com', 'https://test.ip.example.com'].every((href) =>
        preconnects.some(
          (link) =>
            link.getAttribute('href') === href && link.getAttribute('crossorigin') === 'anonymous',
        ),
      ),
  );
  r = await call(indexMod, 'project.edgeone.site', '/', { eo: eo4 });
  const defaultUi = makeDom(r.body);
  check(
    '默认域名不注入无效预连接',
    defaultUi.document.querySelectorAll('link[rel="preconnect"]').length === 0,
  );
  r = await call(indexMod, 'project.edgeone.site.', '/', { eo: eo4 });
  const dottedDefaultUi = makeDom(r.body);
  check(
    '默认域名根点形式不注入预连接',
    dottedDefaultUi.document.querySelectorAll('link[rel="preconnect"]').length === 0,
  );

  // 无 eo 时回退 X-Forwarded-For
  r = await call(indexMod, '4.ip.example.com', '/', {
    headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' },
  });
  check(
    '无 eo 时回退 X-Forwarded-For',
    r.body.trim() === '203.0.113.7',
    'body=' + JSON.stringify(r.body),
  );

  // 无任何 IP 信息（纯文本与 JSON）
  r = await call(indexMod, '4.ip.example.com', '/', {});
  check('无 IP 信息时返回 400', r.res.status === 400);
  r = await call(indexMod, 'test.ip.example.com', '/', {
    headers: { accept: 'application/json' },
  });
  let noIpJson = null;
  try {
    noIpJson = JSON.parse(r.body);
  } catch (_) {}
  check(
    '无 IP 信息 Accept: application/json → 400 结构化 JSON（NO_CLIENT_IP）',
    r.res.status === 400 && !!noIpJson && noIpJson.code === 'NO_CLIENT_IP',
  );

  // 生产环境（存在 eo 对象）：clientIp 真正缺失时也忽略可伪造的 X-Forwarded-For
  r = await call(indexMod, '4.ip.example.com', '/', {
    eo: { geo: {} },
    headers: { 'x-forwarded-for': '203.0.113.9' },
  });
  check(
    '生产环境忽略伪造代理头',
    r.res.status === 400 && !r.body.includes('203.0.113.9'),
    'status=' + r.res.status,
  );

  // 方法门禁：允许 GET/HEAD，非 GET/HEAD 一律 405 并带 Allow: GET, HEAD
  r = await call(indexMod, '4.ip.example.com', '/', { eo: eo4, method: 'HEAD' });
  check('HEAD 4. 根路径 → 200 放行', r.res.status === 200);
  r = await call(indexMod, '4.ip.example.com', '/', { eo: eo4, method: 'POST' });
  const allow = r.res.headers.get('allow') || '';
  check(
    'POST 4. 根路径 → 405 + Allow: GET, HEAD',
    r.res.status === 405 && allow.includes('GET') && allow.includes('HEAD'),
  );
  r = await call(indexMod, '4.ip.example.com', '/?format=json', { eo: eo4, method: 'POST' });
  let methodJson = null;
  try {
    methodJson = JSON.parse(r.body);
  } catch (_) {}
  const allowJson = r.res.headers.get('allow') || '';
  check(
    'POST ?format=json → 405 结构化 JSON（METHOD_NOT_ALLOWED）+ Allow',
    r.res.status === 405 &&
      allowJson.includes('GET') &&
      allowJson.includes('HEAD') &&
      !!methodJson &&
      methodJson.code === 'METHOD_NOT_ALLOWED',
  );
});

// ---------- hostInfo：Host 解析 ----------
await section('hostInfo Host 解析', async () => {
  const h = (url) => indexMod.hostInfo(new Request(url));
  let r = h('https://4.ip.example.com/');
  check('hostInfo 提取 4. 子域和 base', r.sub === '4' && r.base === 'ip.example.com');
  r = h('https://test.ip.example.com/');
  check('hostInfo test. 提取', r.sub === 'test' && r.base === 'ip.example.com');
  r = h('https://ip.example.com/');
  check('hostInfo 根域：无 sub', r.sub === '' && r.base === 'ip.example.com');
  r = h('https://4.example.com/');
  check('hostInfo 支持三标签域', r.sub === '4' && r.base === 'example.com');
  r = h('https://foo.4.ip.example.com/');
  check(
    'hostInfo 非子域前缀不剥（base=整串，由同源回退兜底）',
    r.sub === '' && r.base === 'foo.4.ip.example.com',
  );
  r = h('https://4.ip.example.com:8443/');
  check('hostInfo URL 路径端口剥离', r.sub === '4' && r.base === 'ip.example.com');
  r = h('https://4.IP.Example.com/');
  check('hostInfo URL 路径自动小写', r.sub === '4' && r.base === 'ip.example.com');

  // 负例独立列出，不从生产分发表派生；未公开或继承属性名必须保留完整 base。
  const negativeHosts = [
    { hostname: '6.example.com', sub: '', base: '6.example.com' },
    { hostname: 'constructor.example.com', sub: '', base: 'constructor.example.com' },
  ];
  for (const expected of negativeHosts) {
    r = h('https://' + expected.hostname + '/');
    check(
      '非公开 Host：' + expected.hostname + ' → (' + expected.sub + ', ' + expected.base + ')',
      r.sub === expected.sub && r.base === expected.base,
    );
  }
});

// ---------- [[default]].js：路径端点 ----------
await section('[[default]].js · 路径端点', async () => {
  const eo4 = { clientIp: '8.8.8.8', geo: {} };
  const eo6 = { clientIp: '2001:db8::1', geo: {} };
  let r = await call(catchAllMod, 'ip.example.com', '/4', { eo: eo4 });
  check('/4 返回 IPv4', r.res.status === 200 && r.body.trim() === '8.8.8.8');
  r = await call(catchAllMod, 'ip.example.com', '/4?format=json', { eo: eo4 });
  let j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    '/4?format=json 输出 JSON',
    isSuccessfulJson(r.res) && j?.ip === eo4.clientIp && j.family === 'IPv4',
  );

  r = await call(catchAllMod, 'ip.example.com', '/4', {
    eo: eo4,
    headers: { accept: 'application/json' },
  });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    '/4 Accept: application/json 输出 JSON',
    isSuccessfulJson(r.res) && j?.ip === eo4.clientIp && j.family === 'IPv4',
  );

  // 已移除的别名必须继续返回 404。
  const aliasStatuses = [];
  for (const a of ['/api/4', '/api/v4', '/api/test']) {
    r = await call(catchAllMod, 'ip.example.com', a, { eo: eo4 });
    aliasStatuses.push(a + '=' + r.res.status);
  }
  check(
    '/api/* 别名已移除 → 404',
    aliasStatuses.every((s) => s.endsWith('=404')),
    aliasStatuses.join(' '),
  );

  r = await call(catchAllMod, 'ip.example.com', '/4', { eo: eo4, method: 'POST' });
  const allow = r.res.headers.get('allow') || '';
  check(
    'POST /4 → 405 + Allow: GET, HEAD',
    r.res.status === 405 && allow.includes('GET') && allow.includes('HEAD'),
  );

  r = await call(catchAllMod, 'ip.example.com', '/test', { eo: eo6 });
  check('/test 返回连接 IP', r.res.status === 200 && r.body.trim() === '2001:db8::1');

  r = await call(catchAllMod, 'ip.example.com', '/api/self', { eo: eo4 });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    '/api/self 输出 JSON',
    isSuccessfulJson(r.res) && j?.ip === eo4.clientIp && j.family === 'IPv4',
  );

  r = await call(catchAllMod, 'ip.example.com', '/favicon.ico', { eo: eo4 });
  check('/favicon.ico → 204', r.res.status === 204);

  r = await call(catchAllMod, 'ip.example.com', '/webrtc', { eo: eo4 });
  const webrtc = makeDom(r.body);
  const webrtcText = bodyText(webrtc.document);
  check(
    '/webrtc 返回检查页 HTML',
    r.res.status === 200 &&
      (r.res.headers.get('content-type') || '').includes('text/html') &&
      webrtc.document.querySelector('h1')?.textContent.includes('WebRTC'),
  );
  check('/webrtc 页面不注入本次请求的客户端 IP（纯浏览器检测）', !r.body.includes(eo4.clientIp));
  check(
    '/webrtc 含无障碍判定播报区与触发按钮',
    !!webrtc.document.querySelector('[role="status"][aria-atomic="true"]') &&
      !!webrtc.document.querySelector('button'),
  );
  const webrtcTextScale = webrtc.document.querySelector('meta[name="text-scale"]');
  check(
    '/webrtc 接受系统文字缩放',
    !!webrtcTextScale && webrtcTextScale.getAttribute('content') === 'scale',
  );
  check('/webrtc 整页无残留模板占位符', !/__[A-Z_]+__/.test(r.body));
  check(
    '/webrtc 正文说明本地计算和第三方 STUN 的公网 IP 可见性',
    webrtcText.includes('不会发送至本站') && webrtcText.includes('第三方服务可看到你的公网 IP'),
  );
  check(
    '/webrtc 底部说明省略 .local 主机名并使用「WebRTC 泄漏」',
    webrtcText.includes('省略 .local 主机名') &&
      !webrtcText.includes('显示为 .local') &&
      !webrtcText.includes('WebRTC 泄露'),
  );

  // 子域路径隔离：4. / test. 仅开放根路径与 /favicon.ico，非根路径一律 404
  const subLeaks = [
    ['4.ip.example.com', '/webrtc'],
    ['4.ip.example.com', '/test'],
    ['test.ip.example.com', '/4'],
    ['test.ip.example.com', '/api/self'],
  ];
  const subResults = [];
  for (const [host, p] of subLeaks) {
    const sr = await call(catchAllMod, host, p, { eo: eo4 });
    let sj = null;
    try {
      sj = JSON.parse(sr.body);
    } catch (_) {}
    subResults.push(sr.res.status === 404 && !!sj && sj.code === 'NOT_FOUND');
  }
  check('子域路径隔离：4./test. 访问非根路径 → 404 NOT_FOUND', subResults.every(Boolean));
  r = await call(catchAllMod, '4.ip.example.com', '/favicon.ico', { eo: eo4 });
  check('子域 /favicon.ico 仍返回 204', r.res.status === 204);

  r = await call(catchAllMod, 'ip.example.com', '/nope', { eo: eo4 });
  let notFound = null;
  try {
    notFound = JSON.parse(r.body);
  } catch (_) {}
  check(
    '未知路径 → 404 JSON（含 NOT_FOUND 错误码）',
    r.res.status === 404 &&
      !!notFound &&
      typeof notFound.error === 'string' &&
      notFound.code === 'NOT_FOUND',
  );
  check(
    '404 hint 列出公开端点 /4、/test、/api/self、/webrtc',
    !!notFound &&
      typeof notFound.hint === 'string' &&
      ['/4', '/test', '/api/self', '/webrtc'].every((ep) => notFound.hint.includes(ep)),
  );
});

// ---------- familyOf / verdictFor：纯函数 ----------
await section('familyOf / verdictFor 纯函数', async () => {
  check('familyOf IPv4', sharedMod.familyOf('1.2.3.4') === 'IPv4');
  check('familyOf IPv6', sharedMod.familyOf('240e:390:abcd:1234::1') === 'IPv6');
  check(
    'familyOf 空输入 → null',
    sharedMod.familyOf('') === null && sharedMod.familyOf(null) === null,
  );
  const v6 = sharedMod.verdictFor('IPv6');
  const v4 = sharedMod.verdictFor('IPv4');
  check(
    'verdictFor IPv6/IPv4 返回对应文案且区分样式标识',
    !!v6 &&
      v6.text === 'IPv6 访问优先' &&
      !!v4 &&
      v4.text === 'IPv4 连接' &&
      typeof v6.cls === 'string' &&
      typeof v4.cls === 'string' &&
      v6.cls !== v4.cls,
  );
  check(
    'verdictFor 未知 → null（第三态留调用点）',
    sharedMod.verdictFor('未知') === null && sharedMod.verdictFor('unknown') === null,
  );
});

// ---------- subdomainPath：路径映射 ----------
await section('subdomainPath 路径映射', async () => {
  check('subdomainPath 4 → /4', sharedMod.subdomainPath('4') === '/4');
  check('subdomainPath test → /test', sharedMod.subdomainPath('test') === '/test');
  check(
    'subdomainPath 未知子域 → null（服务端 case 永不匹配落 404，方向保守）',
    sharedMod.subdomainPath('6') === null && sharedMod.subdomainPath('') === null,
  );
});

// ---------- isIpv4 / isIpv6 / isIp：IP 判定 ----------
await section('isIpv4 / isIpv6 / isIp 判定', async () => {
  check('isIpv4 合法 IPv4', sharedMod.isIpv4('1.2.3.4') === true);
  check('isIpv4 全 255', sharedMod.isIpv4('255.255.255.255') === true);
  check('isIpv4 全 0', sharedMod.isIpv4('0.0.0.0') === true);
  check('isIpv4 首段 256 → false（越界）', sharedMod.isIpv4('256.1.1.1') === false);
  check('isIpv4 全 999 → false（越界）', sharedMod.isIpv4('999.999.999.999') === false);
  check('isIpv4 三段 → false（段数不足）', sharedMod.isIpv4('1.2.3') === false);
  check('isIpv4 五段 → false（段数过多）', sharedMod.isIpv4('1.2.3.4.5') === false);
  check('isIpv4 非 IP 文本 → false', sharedMod.isIpv4('foo.bar') === false);
  check('isIpv4 空串 → false', sharedMod.isIpv4('') === false);
  check('isIpv4 null → false', sharedMod.isIpv4(null) === false);
  check('isIpv4 IPv6 → false', sharedMod.isIpv4('240e:390:abcd:1234::1') === false);
  check(
    'isIpv6 接受合法 IPv6（压缩/完整/IPv4-mapped）',
    sharedMod.isIpv6('240e:390:abcd:1234::1') === true &&
      sharedMod.isIpv6('2001:0db8:85a3:0000:0000:8a2e:0370:7334') === true &&
      sharedMod.isIpv6('::ffff:192.0.2.1') === true,
  );
  check(
    'isIpv6 拒绝非 IPv6 含冒号串（candidate/短 token/HTML/超长）',
    sharedMod.isIpv6('candidate:1') === false &&
      sharedMod.isIpv6('fe:80') === false &&
      sharedMod.isIpv6('<html>:err</html>') === false &&
      sharedMod.isIpv6('a'.repeat(65) + '::1') === false,
  );
  check(
    'isIp 统一覆盖 IPv4 与 IPv6 并拒绝非法文本',
    sharedMod.isIp('1.2.3.4') === true &&
      sharedMod.isIp('2001:db8::1') === true &&
      sharedMod.isIp('256.1.1.1') === false &&
      sharedMod.isIp('a1b2c3.local') === false,
  );
});

await section('浏览器请求夹具', async () => {
  const ip = '203.0.113.7';
  const v4Url = 'https://4.ip.example.com/';
  const pageOrigin = 'https://ip.example.com';
  const originOnlyUrl = 'https://origin-only.example.com/';
  const credentialedUrl = 'https://credentials.example.com/';
  const { fetch } = createFetchMock(pageOrigin, {
    [v4Url]: (request) => indexMod.onRequest({ request: requestWithIp(request, ip) }),
    '/test': (request) => catchAllMod.onRequest({ request: requestWithIp(request, ip) }),
    [originOnlyUrl]: () =>
      new Response(ip, { headers: { 'access-control-allow-origin': pageOrigin } }),
    [credentialedUrl]: () =>
      new Response(ip, {
        headers: {
          'access-control-allow-origin': pageOrigin,
          'access-control-allow-credentials': 'true',
        },
      }),
  });
  const relative = await fetch('/test');
  const absolute = await fetch(pageOrigin + '/test#result');
  check(
    '同源相对 URL 和带片段的绝对 URL 均从 /test 获取 IP',
    (await relative.text()).trim() === ip && (await absolute.text()).trim() === ip,
  );
  const posted = await fetch(v4Url, { method: 'POST' });
  check('夹具将 POST 交给真实端点并得到 405', posted.status === 405);
  const withCredentials = { credentials: 'include' };
  const [wildcard, missingPermission] = await Promise.allSettled([
    fetch(v4Url, withCredentials),
    fetch(originOnlyUrl, withCredentials),
  ]);
  check('带凭据的跨源请求拒绝通配来源', wildcard.reason instanceof TypeError);
  check('带凭据的跨源请求要求响应许可凭据', missingPermission.reason instanceof TypeError);
  const accepted = await fetch(credentialedUrl, withCredentials);
  check('精确来源与凭据许可齐备时允许读取响应', (await accepted.text()) === ip);

  const tracker = createPendingTracker();
  let release;
  tracker.track(
    new Promise((resolve) => {
      release = resolve;
    }),
  );
  const releaseTimer = setTimeout(release, 100);
  const timeoutMessage = '等待浏览器请求超时';
  let failure;
  try {
    await tracker.waitUntilIdle(() => true, 10, timeoutMessage);
  } catch (error) {
    failure = error;
  } finally {
    clearTimeout(releaseTimer);
    release();
  }
  check('挂起的请求达到期限时立即报告等待超时', failure?.message === timeoutMessage);
});

// ---------- browserScript：页面脚本作用域序列化器 ----------
await section('browserScript 序列化器', async () => {
  function demoScope() {
    function helper(x) {
      return '}\n{' + x;
    }
    outer(helper('ok') + ':' + typeof NON_FN);
  }
  const out = sharedMod.browserScript(demoScope, {
    NON_FN: 42,
    inner: function inner(v) {
      return '[' + v + ']';
    },
    outer: function outer(value) {
      capture(inner(value));
    },
  });
  let captured = null;
  runScript(out, {
    capture(value) {
      captured = value;
    },
  });
  check(
    '递归拣选传递依赖（outer → inner）、命中非函数导出时仍跳过并可执行',
    captured === '[}\n{ok:undefined]' && !out.includes('42'),
    'captured=' + JSON.stringify(captured),
  );
});

console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
process.exit(failed === 0 ? 0 : 1);
