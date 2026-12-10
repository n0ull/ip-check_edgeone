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
import { runUiPage, checker, requestWithIp } from './helpers/dom-sandbox.mjs';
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
        stunUrl: 'stun:stun.miwifi.com:3478',
        candidate: {
          candidate:
            'candidate:2 1 udp 1694498815 203.0.113.7 56789 typ srflx raddr 0.0.0.0 rport 0',
          type: 'srflx',
        },
      },
    ];
    const html = await pageHtml(catchAllBundle, '/webrtc', V4);
    const { els, btn, pcs } = await runWebrtc(html, {
      candidates,
      respondToTest: (request) => catchAllBundle.onRequest({ request: requestWithIp(request, V4) }),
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

  // 首屏为 IPv4，双栈探测为 IPv6，避免首屏徽章掩盖打包后脚本的问题。
  {
    const html = await pageHtml(indexBundle, '/', V4);
    const routes = {
      ['https://4.' + BASE + '/']: (request) =>
        indexBundle.onRequest({ request: requestWithIp(request, V4) }),
      ['https://test.' + BASE + '/']: (request) =>
        indexBundle.onRequest({ request: requestWithIp(request, V6) }),
    };
    const { els, requests } = await runUiPage(html, routes, { pageUrl: PAGE_URL });
    check(
      '打包主页：填充双栈字段并用探测结果更新首屏徽章',
      els.v4.textContent === V4 &&
        els.test.textContent === V6 &&
        els.v6.textContent === V6 &&
        els.verdict.textContent === 'IPv6 访问优先',
    );
    check(
      '打包主页：不请求 6. 子域',
      !requests.some((request) => new URL(request.url).hostname.startsWith('6.')),
    );
  }

  // 打包同源回退：IPv6 下主页与 /4、/test 均使用 V6；验证 subdomainPath 打包不改名断裂。
  {
    const html = await pageHtml(indexBundle, '/', V6);
    const respond = (request) => catchAllBundle.onRequest({ request: requestWithIp(request, V6) });
    const routes = { '/4': respond, '/test': respond };
    const { els } = await runUiPage(html, routes, { pageUrl: PAGE_URL });
    check(
      '打包回退：IPv6 下 /4 保留错误且 test/v6 正常派生',
      els.v4.textContent === '—' &&
        els['v4-status'].textContent.includes('IPv6') &&
        els.test.textContent === V6 &&
        els.v6.textContent === V6,
    );
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}

report();
