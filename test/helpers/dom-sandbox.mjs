/**
 * DOM/vm 沙箱共享助手：供 simulate/ui-dom/webrtc-dom/bundle-gate 复用。
 * 页面经 linkedom 解析真实 onRequest HTML，脚本在同 Realm 的干净 vm 上下文中运行。
 */
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

/** 构造携带 EdgeOne request.eo 的 Request；ip 为空时模拟生产缺失 clientIp。 */
export function requestWithIp(url, ip) {
  const req = new Request(url);
  const eo = typeof ip === 'string' && ip ? { clientIp: ip, geo: {} } : { geo: {} };
  Object.defineProperty(req, 'eo', { value: eo, enumerable: true });
  return req;
}

/** 从真实 onRequest HTML 构建 DOM：保留初始占位符，未知 id 与浏览器一样返回 null。 */
export function makeDom(html) {
  const { window, document } = parseHTML(html);
  const els = {};
  for (const el of document.querySelectorAll('[id]')) els[el.id] = el;
  const scripts = Array.from(document.querySelectorAll('script'))
    .filter((s) => !s.getAttribute('src'))
    .map((s) => s.textContent);
  if (scripts.length === 0) throw new Error('页面应至少包含一个内联脚本');
  return { window, document, els, scripts };
}

/** 提取页面可见文本：排除 <script> 与 <style>，避免脚本源码被误计为可见内容。 */
export function visibleBodyText(document) {
  const clone = document.body.cloneNode(true);
  for (const node of clone.querySelectorAll('script, style, [hidden]')) node.remove();
  return clone.textContent;
}

/** 结合 hidden 属性、内联 style 与页面 <style> 中的 display:none 规则判断元素是否可见。 */
export function isElementVisible(document, el) {
  if (!el || el.hasAttribute('hidden')) return false;
  const inlineDisplay = (el.style && el.style.display ? el.style.display : '').trim().toLowerCase();
  if (inlineDisplay === 'none') return false;
  if (inlineDisplay) return true;
  const css = Array.from(document.querySelectorAll('style'))
    .map((s) => s.textContent)
    .join('\n');
  const selectors = [];
  if (el.id) selectors.push('#' + el.id);
  for (const cls of el.classList || []) selectors.push('.' + cls);
  for (const sel of selectors) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped + '\\s*\\{[^}]*display\\s*:\\s*none\\b', 'i');
    if (re.test(css)) return false;
  }
  return true;
}

/** 浏览器风格的数字 ID 定时器包装（仅在调用方未注入自定义时钟时使用）。 */
function makeBrowserTimers() {
  let nextId = 1;
  const handles = new Map();
  return {
    setTimeout(fn, delay = 0, ...args) {
      const id = nextId++;
      const handle = globalThis.setTimeout(
        () => {
          handles.delete(id);
          fn(...args);
        },
        Math.max(0, Number(delay) || 0),
      );
      if (typeof handle.unref === 'function') handle.unref();
      handles.set(id, handle);
      return id;
    },
    clearTimeout(id) {
      const handle = handles.get(id);
      if (handle !== undefined) {
        globalThis.clearTimeout(handle);
        handles.delete(id);
      }
    },
  };
}

/**
 * 在干净的同 Realm vm 沙箱中执行单个或多个内联脚本（多个 <script> 共享同一 window 上下文）：
 * - 内建类型（Array/Object/Promise/...）与脚本字面量同源，无跨 Realm 失真；
 * - Node 宿主全局（process/Buffer/require 等）不会泄漏进沙箱；
 * - globalThis / window / self 指向同一沙箱全局，typeof 未声明标识返回 'undefined'。
 */
export function runScript(scriptOrScripts, globals = {}) {
  const timers = makeBrowserTimers();
  const sandbox = {
    console,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ...globals,
  };
  const context = vm.createContext(sandbox);
  context.window = context;
  context.self = context;
  const list = Array.isArray(scriptOrScripts) ? scriptOrScripts : [scriptOrScripts];
  let result;
  for (const code of list) {
    result = vm.runInContext(code, context, { timeout: 5000 });
  }
  return { context, result };
}

/** 跟踪进行中的异步请求并在满足 isIdle 条件前持续排空事件循环（带上限超时）。 */
export function createPendingTracker() {
  const pending = new Set();
  return {
    track(promise) {
      pending.add(promise);
      promise.then(
        () => pending.delete(promise),
        () => pending.delete(promise),
      );
      return promise;
    },
    async waitUntilIdle(isIdle = () => true, timeoutMs = 3000, label = 'Page did not settle') {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (pending.size > 0) await Promise.allSettled([...pending]);
        await new Promise((r) => globalThis.setTimeout(r, 0));
        if (pending.size === 0 && isIdle()) break;
        if (Date.now() > deadline) throw new Error(label);
      }
    },
  };
}

/**
 * 执行真实页面内嵌脚本：
 * - 不依赖脚本完成值（await 挂起中的 fetch 与事件循环，而非最后一条表达式）；
 * - 保留真实 Response 状态与响应头，并对跨源请求执行浏览器 CORS 校验；
 * - 未登记 URL 视为网络失败（TypeError）。
 */
export async function runUiPage(html, routes, options = {}) {
  const pageUrl = options.pageUrl || 'https://ip.example.com/';
  const pageOrigin = new URL(pageUrl).origin;
  const calls = [];
  const requests = [];
  const tracker = createPendingTracker();
  const { window, document, els, scripts } = makeDom(html);

  const fetch = (url, init) => {
    const u = String(url);
    calls.push(u);
    requests.push({ url: u, init });
    return tracker.track(
      (async () => {
        const route = typeof routes === 'function' ? await routes(u, calls.length) : routes[u];
        if (!route) throw new TypeError('Failed to fetch: ' + u);
        const res =
          route instanceof Response
            ? route.clone()
            : new Response(route.body, { status: route.status ?? 200, headers: route.headers });
        const targetOrigin = new URL(u, pageUrl).origin;
        if (targetOrigin !== pageOrigin) {
          const allowOrigin = res.headers.get('access-control-allow-origin');
          if (allowOrigin !== '*' && allowOrigin !== pageOrigin) {
            throw new TypeError('CORS blocked: ' + u);
          }
        }
        return res;
      })(),
    );
  };

  runScript(scripts, { document, fetch, ...(options.globals || {}) });
  const waitUntilIdle = () =>
    tracker.waitUntilIdle(() => true, 3000, 'UI page did not settle within 3000ms');
  await waitUntilIdle();

  return { window, document, els, calls, requests, waitUntilIdle };
}

/** check/report 计数器（输出格式与各测试文件一致） */
export function checker() {
  const state = { passed: 0, failed: 0 };
  const check = (name, cond, detail) => {
    if (cond) {
      state.passed++;
      console.log('  ✔ ' + name);
    } else {
      state.failed++;
      console.log('  ✘ ' + name + (detail ? ' — ' + detail : ''));
    }
  };
  const report = () => {
    console.log('\n结果: ' + state.passed + ' 通过, ' + state.failed + ' 失败');
    process.exit(state.failed === 0 ? 0 : 1);
  };
  return { check, report };
}
