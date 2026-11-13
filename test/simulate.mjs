/**
 * 本地逻辑验证脚本（无需 EdgeOne 环境，Node 18+ 直接运行：npm test）
 * 模拟 EdgeOne 边缘运行时：构造 Request（可携带 request.eo），调用 onRequest(context) 并断言结果。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeDom, runScript } from './helpers/dom-sandbox.mjs';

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

  // 4.ip.<domain> + IPv6 连接 → 400 提示
  r = await call(indexMod, '4.ip.example.com', '/', { eo: eo6 });
  check(
    '4. IPv6 连接时返回 400 与提示',
    r.res.status === 400 && r.body.includes('IPv4'),
    'body=' + JSON.stringify(r.body.slice(0, 60)),
  );

  // test.ip.<domain> → 连接 IP（IPv6 ⇒ IPv6 优先）
  r = await call(indexMod, 'test.ip.example.com', '/', { eo: eo6 });
  check('test. IPv6 连接返回 IPv6 地址', r.res.status === 200 && r.body.trim() === eo6.clientIp);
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
    !!j && j.ip === eo6.clientIp && j.ipv6Preferred === true,
    'body=' + JSON.stringify(r.body.slice(0, 80)),
  );
  r = await call(indexMod, 'test.ip.example.com', '/?format=json', { eo: eo4 });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check(
    'test. IPv4 连接 JSON 不含 ipv6Preferred（无法判定）',
    !!j && j.family === 'IPv4' && !('ipv6Preferred' in j),
    'body=' + JSON.stringify(r.body.slice(0, 120)),
  );

  // ip.<domain> → UI
  r = await call(indexMod, 'ip.example.com', '/', { eo: eo4 });
  const ui = makeDom(r.body);
  const uiVerdict = ui.els.verdict;
  const uiFields = Array.from(ui.document.querySelectorAll('main dl dt')).map((el) =>
    el.textContent.trim(),
  );
  check(
    'ip. 返回 HTML UI',
    r.res.status === 200 &&
      (r.res.headers.get('content-type') || '').includes('text/html') &&
      ui.document.querySelector('h1')?.textContent.includes('IP 查询'),
    'ct=' + r.res.headers.get('content-type'),
  );
  check(
    'UI 极简结构（三字段，无本页连接行）',
    uiFields.length === 3 &&
      ['IPv4 地址', 'IPv6 地址', '双栈测试'].every((label) =>
        uiFields.some((text) => text.includes(label)),
      ) &&
      !uiFields.some((text) => text.includes('本页连接')),
  );
  const visibleText = ui.document.body.textContent;
  check(
    'UI 注入 BASE 域名',
    visibleText.includes('4.ip.example.com') && visibleText.includes('test.ip.example.com'),
  );
  const uiVerdictClasses = uiVerdict ? uiVerdict.className.split(/\s+/) : [];
  check(
    'UI 服务端即时判定（IPv4 连接徽章）',
    !!uiVerdict &&
      uiVerdict.textContent.trim() === 'IPv4 连接' &&
      uiVerdictClasses.includes('badge') &&
      uiVerdictClasses.includes('ipv4'),
  );
  check(
    'UI 判定占位符均已替换',
    !!uiVerdict &&
      !uiVerdict.textContent.includes('__VERDICT__') &&
      !uiVerdict.className.includes('__VERDICT_CLS__'),
  );
  check('UI 含提示条元素', !!ui.els.hint);
  const announcer = ui.els.announcer;
  check(
    'UI 语义结构与结果播报区',
    !!ui.document.querySelector('main dl') &&
      !!ui.document.querySelector('footer') &&
      !!announcer &&
      announcer.getAttribute('role') === 'status' &&
      announcer.getAttribute('aria-atomic') === 'true',
  );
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

  // 无任何 IP 信息
  r = await call(indexMod, '4.ip.example.com', '/', {});
  check('无 IP 信息时返回 400', r.res.status === 400);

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

  // 方法门禁：非 GET/HEAD 一律 405 并带 Allow 头
  r = await call(indexMod, '4.ip.example.com', '/', { eo: eo4, method: 'POST' });
  check(
    'POST 4. 根路径 → 405 + Allow',
    r.res.status === 405 && (r.res.headers.get('allow') || '').includes('GET'),
  );
});

// ---------- hostInfo：Host 解析直接表征（形状矩阵 + 公开子域互逆 round-trip）----------
await section('hostInfo 形状矩阵', async () => {
  const h = (url) => indexMod.hostInfo(new Request(url));
  let r = h('https://4.ip.example.com/');
  check('hostInfo 四标签现役形状：sub/base 提取', r.sub === '4' && r.base === 'ip.example.com');
  r = h('https://test.ip.example.com/');
  check('hostInfo test. 提取', r.sub === 'test' && r.base === 'ip.example.com');
  r = h('https://ip.example.com/');
  check('hostInfo 根域：无 sub', r.sub === '' && r.base === 'ip.example.com');
  r = h('https://4.example.com/');
  check('hostInfo 三标签域（替代部署形状）：sub 提取', r.sub === '4' && r.base === 'example.com');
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
  check('/4?format=json 输出 JSON', !!j && j.ip === '8.8.8.8' && j.family === 'IPv4');

  r = await call(catchAllMod, 'ip.example.com', '/4', {
    eo: eo4,
    headers: { accept: 'application/json' },
  });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check('/4 Accept: application/json 输出 JSON', !!j && j.ip === '8.8.8.8' && j.family === 'IPv4');

  // 钉死三个已删别名的字面量（钉来源不钉副本的例外：别名已删除，fact 不再覆盖它们）；
  // 单断言内循环保持断言计数稳定，失败时 detail 列出各别名实测状态码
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
  check(
    'POST /4 → 405 + Allow',
    r.res.status === 405 && (r.res.headers.get('allow') || '').includes('GET'),
  );

  r = await call(catchAllMod, 'ip.example.com', '/test', { eo: eo6 });
  check('/test 返回连接 IP', r.res.status === 200 && r.body.trim() === '2001:db8::1');

  r = await call(catchAllMod, 'ip.example.com', '/api/self', { eo: eo4 });
  j = null;
  try {
    j = JSON.parse(r.body);
  } catch (_) {}
  check('/api/self 输出 JSON', !!j && j.ip === '8.8.8.8' && j.family === 'IPv4');

  r = await call(catchAllMod, 'ip.example.com', '/favicon.ico', { eo: eo4 });
  check('/favicon.ico → 204', r.res.status === 204);

  r = await call(catchAllMod, 'ip.example.com', '/webrtc', { eo: eo4 });
  const webrtc = makeDom(r.body);
  check(
    '/webrtc 返回检查页 HTML',
    r.res.status === 200 &&
      (r.res.headers.get('content-type') || '').includes('text/html') &&
      webrtc.document.querySelector('h1')?.textContent.includes('WebRTC'),
  );
  check('/webrtc 页面不注入本次请求的客户端 IP（纯浏览器检测）', !r.body.includes(eo4.clientIp));
  check(
    '/webrtc 含五个承重元素 id（pub/loc/ext/run/verdict）',
    ['pub', 'loc', 'ext', 'run', 'verdict'].every((id) => !!webrtc.els[id]),
  );
  const webrtcVerdict = webrtc.els.verdict;
  check(
    '/webrtc 语义结构与判定播报',
    !!webrtc.document.querySelector('main dl') &&
      !!webrtcVerdict &&
      webrtcVerdict.getAttribute('role') === 'status' &&
      webrtcVerdict.getAttribute('aria-atomic') === 'true',
  );
  const webrtcTextScale = webrtc.document.querySelector('meta[name="text-scale"]');
  check(
    '/webrtc 接受系统文字缩放',
    !!webrtcTextScale && webrtcTextScale.getAttribute('content') === 'scale',
  );
  const intro = webrtc.document.querySelector('main p');
  const introText = intro ? intro.textContent : '';
  check(
    '/webrtc 检测前披露第三方 STUN 与公网 IP 可见性',
    introText.includes('不会发送至本站') &&
      introText.includes('stun.miwifi.com') &&
      introText.includes('该服务可看到你的公网 IP') &&
      !introText.includes('不会发送到服务器'),
  );

  r = await call(catchAllMod, 'ip.example.com', '/nope', { eo: eo4 });
  check('未知路径 → 404 JSON', r.res.status === 404);
  check(
    '404 hint 列出子域路径与 /api/self（用户可见公开契约）',
    r.body.includes('可用端点: /4 /test /api/self'),
  );
});

// ---------- familyOf / verdictFor：措辞契约单点的纯函数断言 ----------
await section('familyOf / verdictFor 纯函数', async () => {
  check('familyOf IPv4', sharedMod.familyOf('1.2.3.4') === 'IPv4');
  check('familyOf IPv6', sharedMod.familyOf('240e:390:abcd:1234::1') === 'IPv6');
  check(
    'familyOf 空输入 → null',
    sharedMod.familyOf('') === null && sharedMod.familyOf(null) === null,
  );
  const v6 = sharedMod.verdictFor('IPv6');
  const v4 = sharedMod.verdictFor('IPv4');
  const sameClasses = (actual, expected) => {
    const tokens = (value) =>
      String(value || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .sort();
    const a = tokens(actual);
    const e = tokens(expected);
    return a.length === e.length && a.every((token, i) => token === e[i]);
  };
  check(
    'verdictFor IPv6（文案+语义 class tokens）',
    !!v6 && v6.text === 'IPv6 访问优先' && sameClasses(v6.cls, 'badge ipv6'),
  );
  check(
    'verdictFor IPv4（文案+语义 class tokens）',
    !!v4 && v4.text === 'IPv4 连接' && sameClasses(v4.cls, 'badge ipv4'),
  );
  check(
    'verdictFor 未知 → null（第三态留调用点）',
    sharedMod.verdictFor('未知') === null && sharedMod.verdictFor('unknown') === null,
  );
});

// ---------- subdomainPath：端点路径 fact（页面同源回退与路由 switch 的单一来源）----------
await section('subdomainPath 端点路径 fact', async () => {
  check('subdomainPath 4 → /4', sharedMod.subdomainPath('4') === '/4');
  check('subdomainPath test → /test', sharedMod.subdomainPath('test') === '/test');
  check(
    'subdomainPath 未知子域 → null（服务端 case 永不匹配落 404，方向保守）',
    sharedMod.subdomainPath('6') === null && sharedMod.subdomainPath('') === null,
  );
});

// ---------- isIpv4：严格四段 0-255 判定（破坏性变更：256.x.x.x 等越界输入现返回 false）----------
await section('isIpv4 严格判定', async () => {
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
});

// ---------- browserScript：页面脚本作用域序列化器（可执行行为 + 语法有效性）----------
await section('browserScript 序列化器', async () => {
  function demoScope() {
    function helper(x) {
      return '}\n{' + x;
    }
    go(helper('ok'));
  }
  const out = sharedMod.browserScript(demoScope, {
    go: function go(value) {
      capture(value);
    },
  });
  let captured = null;
  runScript(out, {
    capture(value) {
      captured = value;
    },
  });
  check(
    '嵌套助手、共享 go 与胶水语句可执行（含花括号字符串）',
    captured === '}\n{ok',
    'captured=' + JSON.stringify(captured),
  );
  check(
    '剥壳产物语法有效（new Function 编译通过）',
    (() => {
      try {
        new Function(out);
        return true;
      } catch (_) {
        return false;
      }
    })(),
  );
});

console.log('\n结果: ' + passed + ' 通过, ' + failed + ' 失败');
process.exit(failed === 0 ? 0 : 1);
