/**
 * DOM/vm 沙箱共享助手：供 simulate/ui-dom/webrtc-dom/bundle-gate 复用。
 * 页面经 linkedom 解析真实 onRequest HTML，脚本在同 Realm 的干净 vm 上下文中运行。
 */
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

/** 构造携带 EdgeOne request.eo 的 Request；ip 为空时模拟生产缺失 clientIp。 */
export function requestWithIp(input, ip) {
  const req = new Request(input);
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

/** 正文内容断言只读 HTML 文本，排除脚本、样式和显式隐藏的元素。 */
export function bodyText(document) {
  const clone = document.body.cloneNode(true);
  for (const node of clone.querySelectorAll('script, style, [hidden]')) node.remove();
  return clone.textContent;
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
    URL,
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
      let timeoutId;
      const deadline = new Promise((_, reject) => {
        timeoutId = globalThis.setTimeout(() => reject(new Error(label)), timeoutMs);
      });
      try {
        for (;;) {
          if (pending.size > 0) await Promise.race([Promise.allSettled(pending), deadline]);
          const nextTurn = new Promise((resolve) => globalThis.setTimeout(resolve, 0));
          await Promise.race([nextTurn, deadline]);
          if (pending.size === 0 && isIdle()) return;
        }
      } finally {
        globalThis.clearTimeout(timeoutId);
      }
    },
  };
}

function requestTarget(url, base) {
  const target = new URL(url, base);
  target.hash = '';
  return target;
}

/** 以 HTTP 目标 URL 匹配测试路由，并把实际 Request 交给端点。 */
export function createFetchMock(pageUrl, routes) {
  const pageOrigin = new URL(pageUrl).origin;
  const handlers = new Map(
    Object.entries(routes).map(([url, handler]) => [requestTarget(url, pageUrl).href, handler]),
  );
  const requests = [];
  const tracker = createPendingTracker();

  const fetch = (input, init) =>
    tracker.track(
      (async () => {
        const target = input instanceof Request ? input : requestTarget(input, pageUrl);
        const request = new Request(target, init);
        requests.push(request);
        const targetUrl = requestTarget(request.url);
        const isCrossOrigin = targetUrl.origin !== pageOrigin;
        if (isCrossOrigin && request.mode !== 'cors') {
          throw new TypeError('Unsupported cross-origin mode: ' + request.mode);
        }
        const handler = handlers.get(targetUrl.href);
        if (!handler) throw new TypeError('Failed to fetch: ' + request.url);
        const response = await handler(request);
        if (!isCrossOrigin) return response;

        const origin = response.headers.get('access-control-allow-origin');
        const withCredentials = request.credentials === 'include';
        const originAllowed = origin === pageOrigin || (origin === '*' && !withCredentials);
        const credentialsAllowed =
          !withCredentials || response.headers.get('access-control-allow-credentials') === 'true';
        if (!originAllowed || !credentialsAllowed) {
          throw new TypeError('CORS blocked: ' + request.url);
        }
        return response;
      })(),
    );

  return { fetch, requests, waitUntilIdle: tracker.waitUntilIdle };
}

/** 执行真实页面内嵌脚本，等待请求和本轮页面更新完成。 */
export async function runUiPage(html, routes, options = {}) {
  const pageUrl = options.pageUrl || 'https://ip.example.com/';
  const { fetch, requests, waitUntilIdle } = createFetchMock(pageUrl, routes);
  const { window, document, els, scripts } = makeDom(html);
  runScript(scripts, { document, fetch, ...(options.globals || {}) });
  await waitUntilIdle();

  return { window, document, els, requests, waitUntilIdle };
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
