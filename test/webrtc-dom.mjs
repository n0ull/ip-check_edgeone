/**
 * WebRTC 检查页端到端本地测试：消费 onRequest 公开 HTML，经真实 DOM click、
 * 确定性时钟和有状态 RTCPeerConnection mock 覆盖一致/不一致、watchdog、
 * 无出口 IP、协议族错配、CGNAT、真实 IPv6 候选与 mDNS。
 * 用法：node test/webrtc-dom.mjs
 */
import { onRequest } from '../edge-functions/[[default]].js';
import { checker, hasClasses } from './helpers/dom-sandbox.mjs';
import { runWebrtc } from './helpers/webrtc-sandbox.mjs';

const { check, report } = checker();

const response = await onRequest({
  request: new Request('https://ip.example.com/webrtc'),
  params: {},
  env: {},
  waitUntil: () => {},
});
if (!response.ok) throw new Error('GET /webrtc failed: ' + response.status);
const HTML = await response.text();

const HOST_CAND = {
  candidate: {
    candidate: 'candidate:1 1 udp 2130706431 192.168.1.5 54321 typ host generation 0',
    type: 'host',
  },
};
const srflx = (ip) => ({
  candidate: {
    candidate: 'candidate:2 1 udp 1694498815 ' + ip + ' 56789 typ srflx raddr 0.0.0.0 rport 0',
    type: 'srflx',
  },
});

// —— 公网映射与出口一致：点击先进入 busy，null candidate 完成后恢复 ——
{
  const { els, btn, pcs, busy } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchBody: '203.0.113.7\n',
  });
  check(
    '点击后立即禁用并显示检测中',
    busy.disabled === true && busy.textContent === '检测中…',
    'got: ' + busy.disabled + ' / ' + busy.textContent,
  );
  check(
    '公网 IP（srflx）已显示',
    els.pub.textContent === '203.0.113.7',
    'got: ' + els.pub.textContent,
  );
  check(
    '局域网 IP（host）已显示',
    els.loc.textContent === '192.168.1.5',
    'got: ' + els.loc.textContent,
  );
  check('当前出口 IP 已显示', els.ext.textContent === '203.0.113.7', 'got: ' + els.ext.textContent);
  check(
    '判定：未发现泄漏',
    hasClasses(els.verdict, 'ok') && els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
  check(
    '数据通道先于有效 offer，完成后 PC 已关闭',
    pcs[0].dataChannel !== null &&
      pcs[0].localDescription.type === 'offer' &&
      pcs[0].localDescription.sdp.length > 0 &&
      pcs[0].closed,
  );
  check(
    '完成后按钮恢复可点',
    btn.disabled === false && btn.textContent === '重新检测',
    'got: ' + btn.disabled + ' / ' + btn.textContent,
  );
}

// —— 公网映射与出口不一致 → 可能存在泄漏 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('198.51.100.23')],
    fetchBody: '203.0.113.7\n',
  });
  check(
    '泄漏：公网映射已显示',
    els.pub.textContent === '198.51.100.23',
    'got: ' + els.pub.textContent,
  );
  check('泄漏：出口 IP 不同', els.ext.textContent === '203.0.113.7', 'got: ' + els.ext.textContent);
  check(
    '判定：可能存在 WebRTC 泄漏',
    hasClasses(els.verdict, 'warn') && els.verdict.textContent.includes('可能存在 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— 无 null candidate：3999 ms 仍 busy，4000 ms watchdog 展示已收集的部分结果 ——
{
  const { els, btn, pcs, beforeTimeout } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchBody: '203.0.113.7\n',
    endOfCandidates: false,
  });
  check(
    'watchdog 前 1 ms 仍检测中且 PC 未关闭',
    beforeTimeout.disabled === true && beforeTimeout.closed === false,
    'got: ' + beforeTimeout.disabled + ' / ' + beforeTimeout.closed,
  );
  check(
    '4000 ms watchdog 关闭 PC',
    pcs[0].closed && pcs[0].closeCalls === 1 && pcs[0].closedAt === 4000,
    'got: ' + pcs[0].closed + ' / ' + pcs[0].closedAt,
  );
  check(
    'watchdog 后仍展示已收集的部分结果',
    els.pub.textContent === '203.0.113.7' && els.loc.textContent === '192.168.1.5',
    'got: ' + els.pub.textContent + ' / ' + els.loc.textContent,
  );
  check(
    'watchdog 后显示判定并恢复按钮',
    hasClasses(els.verdict, 'ok') &&
      els.verdict.textContent.includes('未发现 WebRTC 泄漏') &&
      btn.disabled === false &&
      btn.textContent === '重新检测',
    'got: ' + els.verdict.textContent + ' / ' + btn.textContent,
  );
}

// —— 无出口 IP：/test 的非 2xx Response 必须保持 ok:false ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchStatus: 503,
    fetchBody: 'temporarily unavailable',
  });
  check('无出口：出口显示占位', els.ext.textContent === '—', 'got: ' + els.ext.textContent);
  check(
    '判定：无法获取当前出口 IP',
    hasClasses(els.verdict, 'err') && els.verdict.textContent.includes('无法获取当前出口 IP'),
    'got: ' + els.verdict.textContent,
  );
}

// —— 协议族错配：IPv6 出口 + IPv4-only srflx → 无法对比而非泄漏 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('203.0.113.7')],
    fetchBody: '240e:390:abcd:1234::9\n',
  });
  check(
    '族错配：不误报泄漏，落入无法对比',
    hasClasses(els.verdict, 'warn') &&
      els.verdict.textContent.includes('无法对比') &&
      !els.verdict.textContent.includes('可能存在 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— CGNAT：100.64.0.0/10 内层地址不参与公网比对 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('100.64.1.2')],
    fetchBody: '203.0.113.7\n',
  });
  check(
    'CGNAT 内层地址不误报泄漏',
    els.verdict.textContent.includes('无法对比') &&
      !els.verdict.textContent.includes('可能存在 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— 真实格式 IPv6 host/srflx（含额外 token 与真实 raddr）——
const REAL_HOST6 = {
  candidate: {
    candidate:
      'candidate:1 1 udp 2130706431 240e:390:abcd:1234::1 54321 typ host generation 0 ufrag abcd network-id 1',
    type: 'host',
  },
};
const REAL_SRFLX6 = {
  candidate: {
    candidate:
      'candidate:2 1 udp 1694498815 240e:390:abcd:1234::9 56789 typ srflx raddr 240e:390:abcd:1234::1 rport 54321 generation 0 ufrag abcd',
    type: 'srflx',
  },
};
{
  const { els } = await runWebrtc(HTML, {
    candidates: [REAL_HOST6, REAL_SRFLX6],
    fetchBody: '240e:390:abcd:1234::9\n',
  });
  check(
    '真实格式 IPv6 srflx 已提取',
    els.pub.textContent === '240e:390:abcd:1234::9',
    'got: ' + els.pub.textContent,
  );
  check(
    '真实格式 IPv6 局域网已提取',
    els.loc.textContent === '240e:390:abcd:1234::1',
    'got: ' + els.loc.textContent,
  );
  check(
    '真实格式同族一致：未发现泄漏',
    hasClasses(els.verdict, 'ok') && els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— mDNS .local 候选被字符集校验拒绝并静默丢弃 ——
const MDNS_CAND = {
  candidate: {
    candidate: 'candidate:5 1 udp 2130706431 a1b2c3.local 54321 typ host generation 0',
    type: 'host',
  },
};
{
  const { els } = await runWebrtc(HTML, {
    candidates: [MDNS_CAND],
    fetchBody: '203.0.113.7\n',
  });
  check(
    'mDNS .local 候选被静默丢弃',
    els.loc.textContent === '—（未发现或已被 mDNS 隐藏）',
    'got: ' + els.loc.textContent,
  );
}

report();
