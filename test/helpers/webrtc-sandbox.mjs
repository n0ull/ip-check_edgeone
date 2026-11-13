/**
 * 通过公开 HTML 驱动 /webrtc 页：真实 DOM 点击、确定性时钟与有状态
 * RTCPeerConnection mock。源文件与打包产物只需各自经 onRequest 取得 HTML。
 */
import { makeDom, runScript } from './dom-sandbox.mjs';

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
      // 让 timer 解决的 Promise continuation 运行，但不引入真实时间等待。
      await Promise.resolve();
    }
    this.now = target;
  }
}

/**
 * options:
 * - candidates: 按序发送的 RTCIceCandidateEvent 形状对象；默认随后发送 null candidate。
 * - endOfCandidates: false 时保留 ICE gathering，只能由 4000 ms watchdog 完成。
 * - fetchStatus/fetchBody: 字面 /test 路由的 Response 状态与正文。
 */
export async function runWebrtc(html, options = {}) {
  const { candidates = [], endOfCandidates = true, fetchStatus = 200, fetchBody = '' } = options;
  const { window, document, els, script } = makeDom(html);
  const clock = new FakeClock();
  const btn = document.getElementById('run');
  const pcs = [];
  let bound = false;
  let resolveCompletion;
  let rejectCompletion;
  const completion = new Promise((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  async function awaitBounded(promise) {
    let deadline;
    const failure = new Promise((_, reject) => {
      deadline = setTimeout(() => reject(new Error('WebRTC page did not complete')), 1000);
    });
    try {
      await Promise.race([promise, failure]);
    } finally {
      clearTimeout(deadline);
    }
  }

  // 保留 addEventListener/dispatchEvent 的浏览器边界，同时取得原生事件系统不会返回的 async listener Promise。
  const addEventListener = btn.addEventListener.bind(btn);
  btn.addEventListener = function (type, listener, listenerOptions) {
    if (type !== 'click' || typeof listener !== 'function') {
      return addEventListener(type, listener, listenerOptions);
    }
    bound = true;
    return addEventListener(
      type,
      function (event) {
        let result;
        try {
          result = listener.call(this, event);
        } catch (e) {
          rejectCompletion(e);
          throw e;
        }
        Promise.resolve(result).then(resolveCompletion, rejectCompletion);
        return result;
      },
      listenerOptions,
    );
  };

  class MockPC {
    constructor(config) {
      this.config = config;
      this.dataChannel = null;
      this.offer = null;
      this.localDescription = null;
      this.closed = false;
      this.closeCalls = 0;
      this.closedAt = null;
      this.candidatesSent = new Promise((resolve) => {
        this.markCandidatesSent = resolve;
      });
      pcs.push(this);
    }

    createDataChannel(name) {
      this.dataChannel = { name };
      return this.dataChannel;
    }

    createOffer() {
      if (!this.dataChannel)
        return Promise.reject(new Error('createDataChannel must precede createOffer'));
      this.offer = {
        type: 'offer',
        sdp: 'v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n',
      };
      return Promise.resolve(this.offer);
    }

    setLocalDescription(description) {
      if (
        !this.dataChannel ||
        !description ||
        description !== this.offer ||
        description.type !== 'offer' ||
        typeof description.sdp !== 'string' ||
        description.sdp.length === 0
      ) {
        return Promise.reject(new Error('invalid local description'));
      }
      this.localDescription = description;
      return Promise.resolve().then(() => {
        const urls = (
          this.config && Array.isArray(this.config.iceServers) ? this.config.iceServers : []
        )
          .flatMap((server) => (Array.isArray(server.urls) ? server.urls : [server.urls]))
          .filter((url) => typeof url === 'string');
        const canEmitSrflx = urls.some((url) => /^(?:stun|stuns|turn|turns):/i.test(url));
        const events = endOfCandidates ? [...candidates, { candidate: null }] : [...candidates];
        for (const event of events) {
          if (this.closed) break;
          if (event.candidate && event.candidate.type === 'srflx' && !canEmitSrflx) continue;
          if (this.onicecandidate) this.onicecandidate(event);
        }
        this.markCandidatesSent();
      });
    }

    close() {
      this.closeCalls++;
      this.closed = true;
      this.closedAt = clock.now;
    }
  }

  const fetch = async (url) => {
    const u = String(url);
    if (u !== '/test') throw new Error('network fail: ' + u);
    return new Response(fetchBody, { status: fetchStatus });
  };

  runScript(script, {
    document,
    RTCPeerConnection: MockPC,
    fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  });
  if (!bound) throw new Error('run button has no click listener');

  btn.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  // async run() 在首个 await 之前同步进入 busy 状态；此时任何候选/计时器都尚未完成。
  const busy = { disabled: btn.disabled, textContent: btn.textContent };
  let beforeTimeout = null;
  if (endOfCandidates) {
    await awaitBounded(completion);
  } else {
    // 先交付本批 ICE，再分别观察 3999 ms 的未完成态和 4000 ms 的 watchdog 完成态。
    await awaitBounded(Promise.race([pcs[0].candidatesSent, completion]));
    await clock.advance(3999);
    beforeTimeout = { disabled: btn.disabled, closed: pcs[0].closed };
    await clock.advance(1);
    await awaitBounded(completion);
  }

  return { els, btn, pcs, busy, beforeTimeout };
}
