/**
 * DOM/vm 沙箱共享助手：供 simulate/ui-dom/webrtc-dom/bundle-gate 复用。
 * 页面经 linkedom 解析真实 onRequest HTML，脚本从解析后的唯一 script 元素取得。
 */
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

export function requestWithIp(url, ip) {
  const req = new Request(url);
  Object.defineProperty(req, 'eo', { value: { clientIp: ip, geo: {} }, enumerable: true });
  return req;
}

export const hasClasses = (el, ...names) => names.every((name) => el.classList.contains(name));

/** 从真实 onRequest HTML 构建 DOM：保留初始占位符，未知 id 与浏览器一样返回 null。 */
export function makeDom(html) {
  const { window, document } = parseHTML(html);
  const els = {};
  for (const el of document.querySelectorAll('[id]')) els[el.id] = el;
  const scripts = document.querySelectorAll('script');
  if (scripts.length !== 1) throw new Error('页面应包含且仅包含一个内联脚本');
  return { window, document, els, script: scripts[0].textContent };
}

/** 执行真实页面内嵌脚本；路由保留 HTTP 状态，未登记 URL 视为网络失败。 */
export async function runUiPage(html, routes) {
  const calls = [];
  const { document, els, script } = makeDom(html);
  const fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    const route = routes[u];
    if (!route) throw new Error('network fail: ' + u);
    return new Response(route.body, { status: route.status ?? 200 });
  };
  const { result } = runScript(script, { document, fetch });
  await result;
  return { els, calls };
}

/** 「页面无配置即可引用」白名单：一个空 vm 沙箱的全局对象只含纯 JS 语言内建
    （parseInt/String/Promise/…，随语言升级自动跟随）；vm 另预置少量宿主全局，其中 console
    在真实浏览器必然存在、页面脚本合法引用不属于泄漏，故显式并入白名单。 */
const intrinsics = vm.runInContext('globalThis', vm.createContext({}));
intrinsics.console = console;

/** 在 vm 沙箱中执行脚本；返回 { context, result }，result 为脚本完成值（可直接 await 入口调用）。
    全局经 Proxy 陷阱把守，解析顺序：测试提供的 mock → 白名单 → 其余一律抛错并点名
    （含模块级标识符泄漏与 typeof 探测）——泄漏类缺陷在测试期必现，而不是线上 ReferenceError。 */
export function runScript(script, globals) {
  const context = new Proxy(
    {
      setTimeout,
      clearTimeout,
      ...globals,
    },
    {
      has() {
        return true;
      },
      get(t, key) {
        if (typeof key === 'symbol') return undefined;
        if (Object.hasOwn(t, key)) return t[key];
        if (key in intrinsics) return intrinsics[key];
        throw new ReferenceError('浏览器脚本引用了未提供的全局: ' + String(key));
      },
    },
  );
  vm.createContext(context);
  const result = vm.runInContext(script, context, { timeout: 5000 });
  return { context, result };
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
