/**
 * 通过公开 HTML 驱动 /webrtc 页：真实 DOM 点击、确定性时钟与贴近 W3C 规范的
 * RTCPeerConnection mock。不劫持 addEventListener，也不依赖事件处理器返回 Promise。
 */
import { createFetchMock, makeDom, runScript } from './dom-sandbox.mjs';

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
 * - candidates: 按序交付的候选。srflx 附带产生它的 stunUrl；默认末尾交付 null candidate。
 * - unreachableStunUrls: 本轮模拟不可达的 STUN 节点。
 * - endOfCandidates: false 时不发结束候选，仅由 watchdogMs 完成。
 * - watchdogMs: 预期 watchdog 超时毫秒数（默认 4000，仅 endOfCandidates: false 时使用）。
 * - respondToTest: 接收实际 Request 的同源 /test 处理器。
 */
export async function runWebrtc(html, options = {}) {
  const {
    webrtcSupported = true,
    candidates = [],
    unreachableStunUrls = [],
    endOfCandidates = true,
    watchdogMs = 4000,
    respondToTest,
  } = options;
  const { window, document, els, scripts } = makeDom(html);
  const clock = new FakeClock();
  const btn = document.querySelector('button');
  if (!btn) throw new Error('WebRTC page has no trigger button');
  const pcs = [];
  const {
    fetch,
    requests: fetchRequests,
    waitUntilIdle,
  } = createFetchMock('https://ip.example.com/webrtc', { '/test': respondToTest });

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
      const iceServers = this.config?.iceServers || [];
      const reachableStunUrls = new Set(
        iceServers
          .flatMap((server) => server.urls)
          .filter((url) => {
            const hasIceScheme = typeof url === 'string' && /^(?:stuns?|turns?):\S+$/i.test(url);
            return hasIceScheme && !unreachableStunUrls.includes(url);
          }),
      );
      const relayOnly = this.config?.iceTransportPolicy === 'relay';

      // 本地描述设定之后，候选与结束事件才随时钟推进到达。
      let offset = 5;
      if (hasMedia) {
        for (const { candidate, stunUrl } of candidates) {
          const kind = candidate?.type;
          if (relayOnly && kind && kind !== 'relay') continue;
          if (kind === 'srflx' && !reachableStunUrls.has(stunUrl)) continue;
          const delay = kind === 'srflx' ? offset + 15 : offset;
          offset = delay + 5;
          clock.setTimeout(() => this._emitIce({ candidate }), delay);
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
  await waitUntilIdle(() => btn.disabled === false, 2000, 'WebRTC page did not complete');

  return { document, els, btn, pcs, busy, beforeTimeout, fetchRequests, clock };
}
