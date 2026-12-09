/**
 * 通过公开 HTML 驱动 /webrtc 页：真实 DOM 点击、确定性时钟与贴近 W3C 规范的
 * RTCPeerConnection mock。不劫持 addEventListener，也不依赖事件处理器返回 Promise。
 */
import { makeDom, runScript, createPendingTracker } from './dom-sandbox.mjs';

async function flushMicrotasks() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

class FakeClock {
  constructor() {
    this.now = 0;
    this.nextId = 1;
    this.timers = new Map();
    this.setTimeout = (fn, delay = 0, ...args) => {
      const id = this.nextId++;
      const ms = Math.max(0, Number(delay) || 0);
      this.timers.set(id, { at: this.now + ms, fn, args });
      return id;
    };
    this.clearTimeout = (id) => {
      this.timers.delete(id);
    };
  }

  async advance(ms) {
    if (!Number.isFinite(ms) || ms < 0)
      throw new Error('clock advance requires a nonnegative duration');
    const target = this.now + ms;
    for (;;) {
      let nextId = null;
      let next = null;
      for (const [id, timer] of this.timers) {
        if (
          timer.at <= target &&
          (!next || timer.at < next.at || (timer.at === next.at && id < nextId))
        ) {
          nextId = id;
          next = timer;
        }
      }
      if (!next) break;
      this.now = next.at;
      this.timers.delete(nextId);
      next.fn(...next.args);
      await flushMicrotasks();
    }
    this.now = target;
    await flushMicrotasks();
  }
}

/**
 * options:
 * - webrtcSupported: false 时模拟浏览器缺少 RTCPeerConnection。
 * - candidates: 按序发送的 RTCIceCandidateEvent 形状对象；默认随后异步发送 null candidate。
 * - endOfCandidates: false 时不发结束候选，仅由 watchdogMs 完成。
 * - watchdogMs: 预期 watchdog 超时毫秒数（默认 4000，仅 endOfCandidates: false 时使用）。
 * - fetchResponse: 真实 Response 实例（如来自 [[default]].js onRequest），优先于 fetchStatus/fetchBody。
 * - fetchStatus/fetchBody: 字面 /test 路由的 Response 状态与正文。
 */
export async function runWebrtc(html, options = {}) {
  const {
    webrtcSupported = true,
    candidates = [],
    endOfCandidates = true,
    watchdogMs = 4000,
    fetchResponse = null,
    fetchStatus = 200,
    fetchBody = '',
  } = options;
  const { window, document, els, scripts } = makeDom(html);
  const clock = new FakeClock();
  const btn = document.querySelector('button');
  if (!btn) throw new Error('WebRTC page has no trigger button');
  const pcs = [];
  const fetchRequests = [];
  const tracker = createPendingTracker();

  class MockPC {
    constructor(config) {
      this.config = config;
      this.dataChannel = null;
      this.transceivers = [];
      this.localDescription = null;
      this.closed = false;
      this.onicecandidate = null;
      this._listeners = new Map();
      pcs.push(this);
    }

    addEventListener(type, fn) {
      if (typeof fn !== 'function') return;
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      const set = this._listeners.get(type);
      if (set) set.delete(fn);
    }

    _emitIce(event) {
      if (this.closed) return;
      if (typeof this.onicecandidate === 'function') this.onicecandidate(event);
      const set = this._listeners.get('icecandidate');
      if (set) {
        for (const fn of [...set]) {
          if (this.closed) break;
          fn(event);
        }
      }
    }

    createDataChannel(name) {
      this.dataChannel = { name };
      return this.dataChannel;
    }

    addTransceiver(kind) {
      const t = { kind };
      this.transceivers.push(t);
      return t;
    }

    _hasMediaOrData() {
      return this.dataChannel !== null || this.transceivers.length > 0;
    }

    createOffer() {
      // 贴近真实浏览器：无数据通道/媒体轨道时不抛错，但 SDP 不含 m= 段，后续不会采集候选。
      const lines = ['v=0', 'o=- 0 0 IN IP4 0.0.0.0', 's=-', 't=0 0'];
      if (this._hasMediaOrData()) lines.push('m=application 9 UDP/DTLS/SCTP webrtc-datachannel');
      return Promise.resolve({
        type: 'offer',
        sdp: lines.join('\r\n') + '\r\n',
      });
    }

    async setLocalDescription(description) {
      const desc = description === undefined ? await this.createOffer() : description;
      if (!desc || desc.type !== 'offer' || typeof desc.sdp !== 'string' || desc.sdp.length === 0) {
        throw new TypeError('invalid local description');
      }
      this.localDescription = { type: desc.type, sdp: desc.sdp };
      const hasMedia = /\bm=/.test(desc.sdp) && this._hasMediaOrData();
      const urls = (
        this.config && Array.isArray(this.config.iceServers) ? this.config.iceServers : []
      )
        .flatMap((server) => (Array.isArray(server.urls) ? server.urls : [server.urls]))
        .filter((url) => typeof url === 'string');
      const canEmitSrflx = urls.some((url) => /^(?:stun|stuns|turn|turns):/i.test(url));

      // setLocalDescription 先落定，再经假时钟异步分批交付候选（host 早于 srflx，最后结束候选）。
      let offset = 5;
      if (hasMedia) {
        for (const event of candidates) {
          if (event.candidate && event.candidate.type === 'srflx' && !canEmitSrflx) continue;
          const delay = event.candidate && event.candidate.type === 'srflx' ? offset + 15 : offset;
          offset = delay + 5;
          clock.setTimeout(() => this._emitIce(event), delay);
        }
      }
      if (endOfCandidates) {
        clock.setTimeout(() => this._emitIce({ candidate: null }), offset + 5);
      }
    }

    close() {
      this.closed = true;
    }
  }

  const fetch = (url, init) => {
    const u = String(url);
    fetchRequests.push({ url: u, init });
    return tracker.track(
      (async () => {
        if (u !== '/test') throw new TypeError('Failed to fetch: ' + u);
        if (fetchResponse) return fetchResponse.clone();
        return new Response(fetchBody, { status: fetchStatus });
      })(),
    );
  };

  runScript(scripts, {
    document,
    RTCPeerConnection: webrtcSupported ? MockPC : undefined,
    fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });

  btn.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  // 点击后首个 await 之前按钮同步进入 busy 状态
  const busy = { disabled: btn.disabled, textContent: btn.textContent };
  await flushMicrotasks();

  // 推进足以交付全部异步候选但远小于 watchdog 的时间：endOfCandidates 为 true 时由此完成，而非超时。
  const candidateWindow = Math.min(Math.max(100, candidates.length * 30 + 50), watchdogMs - 1);
  await clock.advance(candidateWindow);

  let beforeTimeout = null;
  if (!endOfCandidates) {
    await clock.advance(watchdogMs - 1 - clock.now);
    beforeTimeout = { disabled: btn.disabled, closed: pcs[0] ? pcs[0].closed : false };
    await clock.advance(1);
  }
  await tracker.waitUntilIdle(() => btn.disabled === false, 2000, 'WebRTC page did not complete');

  return { document, els, btn, pcs, busy, beforeTimeout, fetchRequests, clock };
}
