/**
 * 主页端到端本地测试：真实 onRequest HTML → DOM → 内嵌脚本。
 * mock fetch 覆盖双栈成功、IPv4/IPv6 同源回退与 IPv4 连接判定；响应保留真实 HTTP 状态。
 * 用法：node test/ui-dom.mjs
 */
import { onRequest } from '../edge-functions/index.js';
import { onRequest as catchAllOnRequest } from '../edge-functions/[[default]].js';
import { runUiPage, checker, requestWithIp, hasClasses } from './helpers/dom-sandbox.mjs';

const { check, report } = checker();
const BASE = 'ip.example.com';
const V4 = '203.0.113.7';
const V6 = '240e:390:abcd:1234::1';

const uiRes = await onRequest({ request: requestWithIp('https://' + BASE + '/', V4) });
if (uiRes.status !== 200) throw new Error('主页响应异常: ' + uiRes.status);
const HTML = await uiRes.text();
const runPage = (routes) => runUiPage(HTML, routes);

// 回退请求与断言使用独立字面量路径；响应状态来自真实 [[default]].js onRequest。
async function fallbackRoutes(clientIp) {
  const routes = {};
  for (const path of ['/4', '/test']) {
    const res = await catchAllOnRequest({
      request: requestWithIp('https://' + BASE + path, clientIp),
    });
    routes[path] = { body: await res.text(), status: res.status };
  }
  return routes;
}

// —— 双栈成功（子域直达）——
{
  const { els, calls } = await runPage({
    ['https://4.' + BASE + '/']: { body: V4 + '\n' },
    ['https://test.' + BASE + '/']: { body: V6 + '\n' },
  });
  check('双栈：v4 字段填充', els.v4.textContent === V4);
  check('双栈：test 字段填充', els.test.textContent === V6);
  check(
    '双栈：徽章判定 IPv6 访问优先',
    els.verdict.textContent === 'IPv6 访问优先' && hasClasses(els.verdict, 'badge', 'ipv6'),
  );
  check(
    '双栈：IPv6 卡片由 test 派生',
    els.v6.textContent === V6 && els['v6-status'].textContent === 'OK',
  );
  check(
    '双栈：汇总播报查询结果',
    els.announcer.textContent ===
      '查询完成。IPv4：' + V4 + '；IPv6：' + V6 + '；判定：IPv6 访问优先。',
  );
  check('双栈：未触发同源回退提示', els.hint.style.display !== 'block');
  check('不请求 6. 子域', !calls.some((u) => u.includes('://6.')));
}

// —— IPv4 子域失败 → 同源回退；两个字段都必须消费真实响应 ——
{
  const { els } = await runPage(await fallbackRoutes(V4));
  check('IPv4 回退：v4 字段填充', els.v4.textContent === V4);
  check(
    'IPv4 回退：状态标注来源',
    els['v4-status'].textContent === 'OK（同源回退）' &&
      hasClasses(els['v4-status'], 'status', 'warn'),
  );
  check('IPv4 回退：test 字段填充', els.test.textContent === V4);
  check('IPv4 回退：提示条显示', els.hint.style.display === 'block');
}

// —— IPv4 连接判定 ——
{
  const { els } = await runPage({
    ['https://4.' + BASE + '/']: { body: V4 + '\n' },
    ['https://test.' + BASE + '/']: { body: V4 + '\n' },
  });
  check(
    'IPv4：徽章为 IPv4 连接（非“优先”）',
    els.verdict.textContent === 'IPv4 连接' && hasClasses(els.verdict, 'badge', 'ipv4'),
  );
  check(
    'IPv4：test 状态说明无法判定',
    els['test-status'].textContent === '本次连接为 IPv4，无法判定 IPv6 是否存在',
  );
  check(
    'IPv4：v6 卡片保留真实占位符',
    els['v6-status'].textContent === '当前连接为 IPv4，未获取到 IPv6' && els.v6.textContent === '—',
  );
}

// —— IPv6 同源回退：/4 的真实 400 显示原因，/test 派生 IPv6 卡片 ——
{
  const { els } = await runPage(await fallbackRoutes(V6));
  check(
    'IPv6 回退：v4 显示真实错误原因',
    els['v4-status'].textContent === '当前通过 IPv6 连接' &&
      hasClasses(els['v4-status'], 'status', 'err') &&
      els.v4.textContent === '—',
  );
  check('IPv6 回退：test 与 v6 字段填充', els.test.textContent === V6 && els.v6.textContent === V6);
  check(
    'IPv6 回退：徽章判定 IPv6 访问优先',
    els.verdict.textContent === 'IPv6 访问优先' && hasClasses(els.verdict, 'badge', 'ipv6'),
  );
  check('IPv6 回退：提示条显示', els.hint.style.display === 'block');
}

report();
