/**
 * 主页端到端本地测试：真实 onRequest HTML → DOM → 内嵌脚本。
 * 子域与同源回退响应均来自真实 onRequest（保留 HTTP 状态与 CORS 头），
 * 需要验证客户端徽章更新时，从未知协议族的首屏开始。
 * 用法：node test/ui-dom.mjs
 */
import { onRequest } from '../edge-functions/index.js';
import { onRequest as catchAllOnRequest } from '../edge-functions/[[default]].js';
import { runUiPage, checker, requestWithIp } from './helpers/dom-sandbox.mjs';

const { check, report } = checker();
const BASE = 'ip.example.com';
const PAGE_URL = 'https://' + BASE + '/';
const V4_URL = 'https://4.' + BASE + '/';
const TEST_URL = 'https://test.' + BASE + '/';
const FALLBACK_URLS = ['/4', '/test'].map((path) => new URL(path, PAGE_URL).href);
const V4 = '203.0.113.7';
const V6 = '240e:390:abcd:1234::1';

async function pageHtml(clientIp) {
  const res = await onRequest({ request: requestWithIp(PAGE_URL, clientIp) });
  if (res.status !== 200) throw new Error('主页响应异常: ' + res.status);
  return res.text();
}

function subdomainRoutes(v4Ip, testIp) {
  return {
    [V4_URL]: (request) => onRequest({ request: requestWithIp(request, v4Ip) }),
    [TEST_URL]: (request) => onRequest({ request: requestWithIp(request, testIp) }),
  };
}

// 回退请求使用独立公开字面量路径；响应状态与头来自真实 [[default]].js onRequest。
function fallbackRoutes(clientIp) {
  const respond = (request) => catchAllOnRequest({ request: requestWithIp(request, clientIp) });
  return { '/4': respond, '/test': respond };
}

// —— 双栈成功（子域直达，以无 IP 首屏起步确保客户端真正完成 IPv6 徽章校准，并验证 CORS 与 no-store）——
{
  const html = await pageHtml(null);
  const { els, requests } = await runUiPage(html, subdomainRoutes(V4, V6), {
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
  check(
    '双栈直达未请求同源回退端点',
    !requests.some((request) => FALLBACK_URLS.includes(request.url)),
  );
  check(
    '双栈：请求均携带 cache: no-store 且不请求 6. 子域',
    requests.length > 0 &&
      requests.every((request) => request.cache === 'no-store') &&
      !requests.some((request) => new URL(request.url).hostname.startsWith('6.')),
  );
}

// —— IPv4 子域失败 → 同源回退；两个字段都必须消费真实响应 ——
{
  const html = await pageHtml(V4);
  const { els, requests } = await runUiPage(html, fallbackRoutes(V4), { pageUrl: PAGE_URL });
  check('IPv4 回退：v4 字段填充', els.v4.textContent === V4);
  check('IPv4 回退：状态标注同源回退来源', els['v4-status'].textContent.includes('同源回退'));
  check('IPv4 回退：test 字段填充', els.test.textContent === V4);
  check(
    'IPv4 回退：两个探测均请求了同源端点',
    FALLBACK_URLS.every((url) => requests.some((request) => request.url === url)),
  );
  check('回退提示文案说明结果来源', els.hint.textContent.includes('同源回退'));
}

// —— IPv4 连接判定：以无 IP 首屏（检测中…）起步，确保客户端真正完成 IPv4 徽章校准 ——
{
  const html = await pageHtml(null);
  const { els } = await runUiPage(html, subdomainRoutes(V4, V4), { pageUrl: PAGE_URL });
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
  const { els } = await runUiPage(html, fallbackRoutes(V6), { pageUrl: PAGE_URL });
  check(
    'IPv6 回退：v4 显示真实错误原因且不覆盖占位符',
    els['v4-status'].textContent.includes('IPv6') && els.v4.textContent === '—',
  );
  check('IPv6 回退：test 与 v6 字段填充', els.test.textContent === V6 && els.v6.textContent === V6);
}

// —— 一键复制（IP 字段 + curl 命令）与未获取到 IP 时禁用复制 ——
{
  const copied = [];
  const testIp = '198.51.100.23';
  const html = await pageHtml(null);
  const { window, document } = await runUiPage(html, subdomainRoutes(V4, testIp), {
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
  const buttons = Array.from(document.querySelectorAll('button'));
  const labelText = (el) => el.getAttribute('aria-label')?.trim() || el.innerText;
  function findCopyButton(name) {
    return buttons.find((button) => {
      const labelIds = (button.getAttribute('aria-labelledby') || '').match(/\S+/g) || [];
      const labels = labelIds.map((id) => document.getElementById(id)).filter(Boolean);
      const referencedName = labels.map(labelText).join(' ').trim();
      const buttonName = referencedName || labelText(button);
      return buttonName.trim().replace(/\s+/g, ' ') === name;
    });
  }

  const v6Copy = findCopyButton('复制 IPv6 地址');
  check('未获取到 IPv6 时禁用复制按钮', v6Copy?.disabled === true);
  const expectedCopies = [
    ['复制 IPv4 地址', V4],
    ['复制双栈测试地址', testIp],
    ['复制 IPv4 curl 命令', 'curl ' + V4_URL],
    ['复制双栈 curl 命令', 'curl ' + TEST_URL],
  ];
  for (const [label, expected] of expectedCopies) {
    const button = findCopyButton(label);
    if (!button || button.disabled) {
      check(label + '写入对应内容', false, '按钮不可用');
      continue;
    }
    const previousWrites = copied.length;
    button.dispatchEvent(new window.Event('click', { bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    const writes = copied.slice(previousWrites);
    check(
      label + '写入对应内容',
      writes.length === 1 && writes[0] === expected && button.textContent === '已复制',
      'got: ' + JSON.stringify(writes),
    );
  }
  check(
    '复制成功后播报反馈',
    document.querySelector('[role="status"]')?.textContent.includes('已复制'),
  );
}

// —— 主页「重新检测」按钮：切换网络后点击重新拉取并刷新展示与耗时 ——
{
  const V4_NEW = '198.51.100.42';
  let now = 0;
  const pending = new Map();

  function holdProbe(request) {
    return new Promise((resolve) => {
      pending.set(request.url, { request, resolve });
    });
  }

  async function deliverProbe(url, ip, completedAt) {
    const probe = pending.get(url);
    if (!probe) throw new Error('未发起探测请求 ' + url);
    pending.delete(url);
    now = completedAt;
    probe.resolve(await onRequest({ request: requestWithIp(probe.request, ip) }));
    // 让浏览器脚本读完本次响应，再推进另一次探测的完成时间。
    await new Promise((resolve) => setImmediate(resolve));
  }

  const html = await pageHtml(null);
  const page = runUiPage(
    html,
    { [V4_URL]: holdProbe, [TEST_URL]: holdProbe },
    {
      pageUrl: PAGE_URL,
      globals: {
        performance: { now: () => now },
      },
    },
  );
  await deliverProbe(V4_URL, V4, 15);
  await deliverProbe(TEST_URL, V4, 40);
  const { window, els, waitUntilIdle } = await page;
  const displayedMs = (id) => Number(els[id].textContent.match(/\b(\d+)\s*ms\b/)?.[1]);
  check(
    '首轮 IPv4 与双栈结果各自显示请求耗时',
    displayedMs('v4-status') === 15 && displayedMs('test-status') === 40,
  );
  els.refresh.dispatchEvent(new window.Event('click', { bubbles: true }));
  check('重测开始后禁用按钮', els.refresh.disabled && els.refresh.textContent === '检测中…');
  await deliverProbe(V4_URL, V4_NEW, 75);
  await deliverProbe(TEST_URL, V6, 100);
  await waitUntilIdle();
  check(
    '重测完成后更新 IP、徽章和按钮状态',
    els.v4.textContent === V4_NEW &&
      els.v6.textContent === V6 &&
      els.verdict.textContent === 'IPv6 访问优先' &&
      els.refresh.disabled === false &&
      els.refresh.textContent === '重新检测',
  );
  check(
    '重测显示本轮耗时，IPv6 沿用双栈请求耗时',
    displayedMs('v4-status') === 35 &&
      displayedMs('test-status') === 60 &&
      displayedMs('v6-status') === 60,
  );
}

report();
