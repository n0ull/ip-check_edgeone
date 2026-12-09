/**
 * 主页端到端本地测试：真实 onRequest HTML → DOM → 内嵌脚本。
 * 子域与同源回退响应均来自真实 onRequest（保留 HTTP 状态与 CORS 头），
 * 各场景使用与客户端一致的 SSR 首屏，避免首屏静态值掩盖客户端更新逻辑。
 * 用法：node test/ui-dom.mjs
 */
import { onRequest } from '../edge-functions/index.js';
import { onRequest as catchAllOnRequest } from '../edge-functions/[[default]].js';
import { runUiPage, checker, requestWithIp, isElementVisible } from './helpers/dom-sandbox.mjs';

const { check, report } = checker();
const BASE = 'ip.example.com';
const PAGE_URL = 'https://' + BASE + '/';
const V4 = '203.0.113.7';
const V6 = '240e:390:abcd:1234::1';

async function pageHtml(clientIp) {
  const res = await onRequest({ request: requestWithIp(PAGE_URL, clientIp) });
  if (res.status !== 200) throw new Error('主页响应异常: ' + res.status);
  return res.text();
}

async function subdomainRoutes(v4Ip, testIp) {
  const routes = {};
  routes['https://4.' + BASE + '/'] = await onRequest({
    request: requestWithIp('https://4.' + BASE + '/', v4Ip),
  });
  routes['https://test.' + BASE + '/'] = await onRequest({
    request: requestWithIp('https://test.' + BASE + '/', testIp),
  });
  return routes;
}

// 回退请求使用独立公开字面量路径；响应状态与头来自真实 [[default]].js onRequest。
async function fallbackRoutes(clientIp) {
  const routes = {};
  for (const path of ['/4', '/test']) {
    routes[path] = await catchAllOnRequest({
      request: requestWithIp('https://' + BASE + path, clientIp),
    });
  }
  return routes;
}

// —— 双栈成功（子域直达，以无 IP 首屏起步确保客户端真正完成 IPv6 徽章校准，并验证 CORS 与 no-store）——
{
  const html = await pageHtml(null);
  const { document, els, calls, requests } = await runUiPage(html, await subdomainRoutes(V4, V6), {
    pageUrl: PAGE_URL,
  });
  check('双栈：v4 字段填充', els.v4.textContent === V4);
  check('双栈：test 字段填充', els.test.textContent === V6);
  check('双栈：徽章判定 IPv6 访问优先', els.verdict.textContent === 'IPv6 访问优先');
  check(
    '双栈：IPv6 卡片由 test 派生并显示耗时',
    els.v6.textContent === V6 &&
      els['v6-status'].textContent.startsWith('OK') &&
      /\d+\s*ms/.test(els['v4-status'].textContent) &&
      /\d+\s*ms/.test(els['test-status'].textContent) &&
      /\d+\s*ms/.test(els['v6-status'].textContent),
  );
  const announced = els.announcer.textContent;
  check(
    '双栈：无障碍播报包含 IPv4、IPv6 与判定结果',
    announced.includes(V4) && announced.includes(V6) && announced.includes('IPv6 访问优先'),
  );
  check('双栈：未触发同源回退提示（含样式隐藏校验）', !isElementVisible(document, els.hint));
  check(
    '双栈：请求均携带 cache: no-store 且不请求 6. 子域',
    requests.length > 0 &&
      requests.every((r) => r.init && r.init.cache === 'no-store') &&
      !calls.some((u) => u.includes('://6.')),
  );
}

// —— IPv4 子域失败 → 同源回退；两个字段都必须消费真实响应 ——
{
  const html = await pageHtml(V4);
  const { document, els } = await runUiPage(html, await fallbackRoutes(V4), { pageUrl: PAGE_URL });
  check('IPv4 回退：v4 字段填充', els.v4.textContent === V4);
  check('IPv4 回退：状态标注同源回退来源', els['v4-status'].textContent.includes('同源回退'));
  check('IPv4 回退：test 字段填充', els.test.textContent === V4);
  check('IPv4 回退：提示条可见', isElementVisible(document, els.hint));
}

// —— IPv4 连接判定：以无 IP 首屏（检测中…）起步，确保客户端真正完成 IPv4 徽章校准 ——
{
  const html = await pageHtml(null);
  const { els } = await runUiPage(html, await subdomainRoutes(V4, V4), { pageUrl: PAGE_URL });
  check(
    'IPv4：客户端将首屏“检测中…”更新为“IPv4 连接”（非“优先”）',
    els.verdict.textContent === 'IPv4 连接' && !els.verdict.textContent.includes('优先'),
  );
  check(
    'IPv4：test 状态说明无法判定 IPv6 是否存在',
    els['test-status'].textContent.includes('IPv4') &&
      els['test-status'].textContent.includes('无法判定'),
  );
  check(
    'IPv4：v6 卡片保留占位符并说明未获取到 IPv6',
    els.v6.textContent === '—' && els['v6-status'].textContent.includes('未获取到 IPv6'),
  );
}

// —— IPv6 同源回退：主页与回退端点均以 IPv6 访问；/4 真实 400 显示原因，/test 派生 v6 ——
{
  const html = await pageHtml(V6);
  const { document, els } = await runUiPage(html, await fallbackRoutes(V6), { pageUrl: PAGE_URL });
  check(
    'IPv6 回退：v4 显示真实错误原因且不覆盖占位符',
    els['v4-status'].textContent.includes('IPv6') && els.v4.textContent === '—',
  );
  check('IPv6 回退：test 与 v6 字段填充', els.test.textContent === V6 && els.v6.textContent === V6);
  check('IPv6 回退：徽章判定 IPv6 访问优先', els.verdict.textContent === 'IPv6 访问优先');
  check('IPv6 回退：提示条可见', isElementVisible(document, els.hint));
}

// —— 一键复制（IP 字段 + curl 命令）与未获取到 IP 时禁用复制 ——
{
  const copied = [];
  const html = await pageHtml(null);
  const { window, document } = await runUiPage(html, await subdomainRoutes(V4, V4), {
    pageUrl: PAGE_URL,
    globals: {
      navigator: {
        clipboard: {
          writeText: async (text) => {
            copied.push(text);
          },
        },
      },
    },
  });
  const v4Copy = document.querySelector('button[data-copy="v4"]');
  const v6Copy = document.querySelector('button[data-copy="v6"]');
  const curlButtons = document.querySelectorAll('button[data-copy-text]');
  v4Copy.dispatchEvent(new window.Event('click', { bubbles: true }));
  for (const b of curlButtons) b.dispatchEvent(new window.Event('click', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  check(
    '一键复制：可用 IP 可复制并播报反馈，不可用 IPv6 按钮保持禁用',
    v4Copy.disabled === false &&
      v6Copy.disabled === true &&
      copied.includes(V4) &&
      v4Copy.textContent === '已复制' &&
      document.getElementById('announcer').textContent.includes('已复制'),
  );
  check(
    '一键复制：4. 与 test. curl 命令均可一键复制',
    copied.includes('curl https://4.' + BASE + '/') &&
      copied.includes('curl https://test.' + BASE + '/') &&
      Array.from(curlButtons).every((b) => b.textContent === '已复制'),
  );
}

// —— 主页「重新检测」按钮：切换网络后点击重新拉取并刷新展示与耗时 ——
{
  const V4_NEW = '198.51.100.42';
  let round = 1;
  let tick = 100;
  const html = await pageHtml(null);
  const { window, els, calls, waitUntilIdle } = await runUiPage(
    html,
    async (url) => {
      tick += 25;
      if (url === 'https://4.' + BASE + '/') {
        return onRequest({ request: requestWithIp(url, round === 1 ? V4 : V4_NEW) });
      }
      if (url === 'https://test.' + BASE + '/') {
        return onRequest({ request: requestWithIp(url, round === 1 ? V4 : V6) });
      }
      return null;
    },
    {
      pageUrl: PAGE_URL,
      globals: {
        performance: { now: () => tick },
      },
    },
  );
  check(
    '重新检测前：首轮显示旧 IPv4 且展示毫秒耗时',
    els.v4.textContent === V4 &&
      els.v6.textContent === '—' &&
      /\d+\s*ms/.test(els['v4-status'].textContent),
  );
  round = 2;
  const callsBefore = calls.length;
  els.refresh.dispatchEvent(new window.Event('click', { bubbles: true }));
  const busyState = { disabled: els.refresh.disabled, text: els.refresh.textContent };
  await waitUntilIdle();
  check(
    '点击重新检测：请求中禁用并显示检测中，完成后刷新新 IP、徽章与按钮状态',
    busyState.disabled === true &&
      busyState.text === '检测中…' &&
      calls.length > callsBefore &&
      els.v4.textContent === V4_NEW &&
      els.v6.textContent === V6 &&
      els.verdict.textContent === 'IPv6 访问优先' &&
      els.refresh.disabled === false &&
      els.refresh.textContent === '重新检测',
  );
}

report();
