/**
 * 打包门禁：以 esbuild 复刻平台构建，从打包 onRequest 的真实 HTML 执行页面脚本。
 * 覆盖 WebRTC 候选择取、UI 双栈与 IPv6 同源回退，防止符号改名和模板衔接在生产产物中断裂。
 * 用法：node test/bundle-gate.mjs
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { runUiPage, checker, requestWithIp, hasClasses } from './helpers/dom-sandbox.mjs';
import { runWebrtc } from './helpers/webrtc-sandbox.mjs';

const { check, report } = checker();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(join(tmpdir(), 'ipcheck-bundle-'));
await build({
  entryPoints: [join(root, 'edge-functions/index.js'), join(root, 'edge-functions/[[default]].js')],
  bundle: true,
  format: 'esm',
  outdir: dir,
  outExtension: { '.js': '.mjs' },
  logLevel: 'silent',
});
const webrtcBundle = await import(pathToFileURL(join(dir, '[[default]].mjs')).href);
const uiBundle = await import(pathToFileURL(join(dir, 'index.mjs')).href);

const V4 = '203.0.113.7';
const V6 = '240e:390:abcd:1234::1';
async function pageHtml(mod, path, ip) {
  const res = await mod.onRequest({ request: requestWithIp('https://ip.example.com' + path, ip) });
  if (res.status !== 200) throw new Error('页面响应异常: ' + path + ' → ' + res.status);
  return res.text();
}

// 打包 WebRTC 页：候选择取、共享过滤函数、出口比较与按钮状态均走真实 HTML 脚本。
{
  const candidates = [
    {
      candidate: {
        candidate: 'candidate:1 1 udp 2130706431 192.168.1.5 54321 typ host generation 0',
        type: 'host',
      },
    },
    {
      candidate: {
        candidate: 'candidate:2 1 udp 1694498815 203.0.113.7 56789 typ srflx raddr 0.0.0.0 rport 0',
        type: 'srflx',
      },
    },
  ];
  const html = await pageHtml(webrtcBundle, '/webrtc', V4);
  const { els, busy, pcs } = await runWebrtc(html, {
    candidates,
    fetchBody: V4 + '\n',
  });
  check('打包产物：点击后进入检测中状态', busy.disabled && busy.textContent === '检测中…');
  check('打包产物：公网 IP（srflx）已提取', els.pub.textContent === V4);
  check('打包产物：局域网 IP（host）已提取', els.loc.textContent === '192.168.1.5');
  check(
    '打包产物：出口一致判定未发现泄漏',
    hasClasses(els.verdict, 'verdict', 'ok') &&
      els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
  );
  check('打包产物：检测关闭连接并恢复按钮', pcs[0].closed && !els.run.disabled);
}

// 打包主页：真实 HTML 的 BASE 替换与嵌入脚本共同完成双栈展示。
{
  const html = await pageHtml(uiBundle, '/', V4);
  const { els, calls } = await runUiPage(html, {
    'https://4.ip.example.com/': { body: V4 + '\n' },
    'https://test.ip.example.com/': { body: V6 + '\n' },
  });
  check(
    '打包产物：双栈 v4/test 字段填充',
    els.v4.textContent === V4 && els.test.textContent === V6,
  );
  check(
    '打包产物：徽章判定 IPv6 访问优先',
    els.verdict.textContent === 'IPv6 访问优先' && hasClasses(els.verdict, 'badge', 'ipv6'),
  );
  check(
    '打包产物：IPv6 卡片由 test 派生',
    els.v6.textContent === V6 && els['v6-status'].textContent === 'OK',
  );
  check('打包产物：不请求 6. 子域', !calls.some((u) => u.includes('://6.')));
}

// 打包同源回退：IPv6 下 /4 必须保留 400，/test 必须提供 IPv6 并派生 v6。
{
  const html = await pageHtml(uiBundle, '/', V4);
  const routes = {};
  for (const path of ['/4', '/test']) {
    const res = await webrtcBundle.onRequest({
      request: requestWithIp('https://ip.example.com' + path, V6),
    });
    routes[path] = { body: await res.text(), status: res.status };
  }
  const { els } = await runUiPage(html, routes);
  check(
    '打包产物：IPv6 回退显示 /4 错误且不改占位符',
    els['v4-status'].textContent === '当前通过 IPv6 连接' &&
      hasClasses(els['v4-status'], 'status', 'err') &&
      els.v4.textContent === '—',
  );
  check(
    '打包产物：IPv6 回退填充 test/v6',
    els.test.textContent === V6 && els.v6.textContent === V6,
  );
  check(
    '打包产物：IPv6 回退判定与提示',
    els.verdict.textContent === 'IPv6 访问优先' &&
      hasClasses(els.verdict, 'badge', 'ipv6') &&
      els.hint.style.display === 'block',
  );
}

await rm(dir, { recursive: true, force: true });
report();
