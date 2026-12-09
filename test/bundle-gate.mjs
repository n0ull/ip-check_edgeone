/**
 * 打包门禁：以 esbuild 复刻平台构建，从打包 onRequest 的真实 HTML 执行页面脚本。
 * 聚焦验证打包产物的符号序列化与模块衔接（防 esbuild 改名导致运行期 ReferenceError），
 * 具体文案/边缘分支由 ui-dom.mjs 与 webrtc-dom.mjs 覆盖。
 * 用法：node test/bundle-gate.mjs
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { runUiPage, checker, requestWithIp, isElementVisible } from './helpers/dom-sandbox.mjs';
import { runWebrtc } from './helpers/webrtc-sandbox.mjs';

const { check, report } = checker();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(join(tmpdir(), 'ipcheck-bundle-'));

try {
  await build({
    entryPoints: [
      join(root, 'edge-functions/index.js'),
      join(root, 'edge-functions/[[default]].js'),
    ],
    bundle: true,
    format: 'esm',
    outdir: dir,
    outExtension: { '.js': '.mjs' },
    logLevel: 'silent',
  });
  const catchAllBundle = await import(pathToFileURL(join(dir, '[[default]].mjs')).href);
  const indexBundle = await import(pathToFileURL(join(dir, 'index.mjs')).href);

  const BASE = 'ip.example.com';
  const PAGE_URL = 'https://' + BASE + '/';
  const V4 = '203.0.113.7';
  const V6 = '240e:390:abcd:1234::1';

  async function pageHtml(mod, path, ip) {
    const res = await mod.onRequest({
      request: requestWithIp('https://' + BASE + path, ip),
    });
    if (res.status !== 200) throw new Error('页面响应异常: ' + path + ' → ' + res.status);
    return res.text();
  }

  // 打包 WebRTC 页：验证 isIpv4 / subdomainPath / familyOf 等共享符号经 esbuild 打包后可执行。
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
          candidate:
            'candidate:2 1 udp 1694498815 203.0.113.7 56789 typ srflx raddr 0.0.0.0 rport 0',
          type: 'srflx',
        },
      },
    ];
    const html = await pageHtml(catchAllBundle, '/webrtc', V4);
    const testRes = await catchAllBundle.onRequest({
      request: requestWithIp('https://' + BASE + '/test', V4),
    });
    const { els, btn, pcs } = await runWebrtc(html, {
      candidates,
      fetchResponse: testRes,
    });
    const iceServers = pcs[0].config.iceServers;
    const bundledStuns = iceServers.flatMap((server) => server.urls);
    check(
      '打包 WebRTC：注入两个 STUN 节点',
      bundledStuns.length === 2 &&
        bundledStuns.includes('stun:stun.miwifi.com:3478') &&
        bundledStuns.includes('stun:stun.cloudflare.com:3478'),
    );
    check(
      '打包 WebRTC：提取 srflx/host 并完成出口比对',
      els.pub.textContent === V4 &&
        els.loc.textContent === '192.168.1.5' &&
        els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
    );
    check('打包 WebRTC：检测完成后关闭连接并恢复按钮', pcs[0].closed && btn.disabled === false);
  }

  // 打包主页（双栈子域直达）：使用打包后 index.mjs 的真实子域响应（含 CORS 头）。
  {
    const html = await pageHtml(indexBundle, '/', V6);
    const routes = {
      ['https://4.' + BASE + '/']: await indexBundle.onRequest({
        request: requestWithIp('https://4.' + BASE + '/', V4),
      }),
      ['https://test.' + BASE + '/']: await indexBundle.onRequest({
        request: requestWithIp('https://test.' + BASE + '/', V6),
      }),
    };
    const { els, calls } = await runUiPage(html, routes, { pageUrl: PAGE_URL });
    check(
      '打包主页：双栈字段填充且 IPv6 卡片由 test 派生',
      els.v4.textContent === V4 &&
        els.test.textContent === V6 &&
        els.v6.textContent === V6 &&
        els.verdict.textContent === 'IPv6 访问优先',
    );
    check('打包主页：不请求 6. 子域', !calls.some((u) => u.includes('://6.')));
  }

  // 打包同源回退：IPv6 下主页与 /4、/test 均使用 V6；验证 subdomainPath 打包不改名断裂。
  {
    const html = await pageHtml(indexBundle, '/', V6);
    const routes = {};
    for (const path of ['/4', '/test']) {
      routes[path] = await catchAllBundle.onRequest({
        request: requestWithIp('https://' + BASE + path, V6),
      });
    }
    const { document, els } = await runUiPage(html, routes, { pageUrl: PAGE_URL });
    check(
      '打包回退：IPv6 下 /4 保留错误且 test/v6 正常派生',
      els.v4.textContent === '—' &&
        els['v4-status'].textContent.includes('IPv6') &&
        els.test.textContent === V6 &&
        els.v6.textContent === V6 &&
        isElementVisible(document, els.hint),
    );
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}

report();
