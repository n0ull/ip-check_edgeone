/**
 * WebRTC 检查页端到端本地测试：消费 onRequest 公开 HTML，经真实 DOM click、
 * 确定性时钟、异步 ICE 交付与真实 /test 端点响应，覆盖一致/不一致、4s watchdog、
 * 无出口 IP、协议族错配、CGNAT、真实 IPv6 候选与 mDNS 过滤。
 * 用法：node test/webrtc-dom.mjs
 */
import { onRequest } from '../edge-functions/[[default]].js';
import { checker, requestWithIp } from './helpers/dom-sandbox.mjs';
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

async function testEndpointResponse(clientIp) {
  return onRequest({
    request: requestWithIp('https://ip.example.com/test', clientIp),
    params: {},
    env: {},
    waitUntil: () => {},
  });
}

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

// —— 公网映射与出口一致：点击先进入 busy，异步候选完成后关闭 PC 并恢复按钮 ——
{
  const { els, btn, pcs, busy, fetchRequests, clock } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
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
    '局域网 IP（host）已显示并标注已暴露本机地址',
    els.loc.textContent === '192.168.1.5' && els['loc-status'].textContent === '已暴露本机地址',
    'got: ' + els.loc.textContent + ' / ' + els['loc-status'].textContent,
  );
  check('当前出口 IP 已显示', els.ext.textContent === '203.0.113.7', 'got: ' + els.ext.textContent);
  check(
    '判定：未发现泄漏',
    els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
  const iceServers = pcs[0].config.iceServers;
  const stunUrls = iceServers.flatMap((server) => server.urls);
  check(
    '配置双 STUN 节点（miwifi + cloudflare）',
    stunUrls.length === 2 &&
      stunUrls.includes('stun:stun.miwifi.com:3478') &&
      stunUrls.includes('stun:stun.cloudflare.com:3478'),
    'got: ' + JSON.stringify(stunUrls),
  );
  const disclosedServers = stunUrls.map((url) => url.slice('stun:'.length)).join('、');
  const privacyNotice = btn.previousElementSibling;
  check(
    '检测按钮前的隐私提示列出实际配置的全部 STUN 节点',
    privacyNotice === els['stun-privacy'] &&
      btn.getAttribute('aria-describedby') === privacyNotice.id &&
      privacyNotice.textContent.includes(disclosedServers),
    'got: ' + privacyNotice?.textContent,
  );
  check(
    '请求 /test 携带 cache: no-store，完成后 PC 已关闭、定时器已清理且按钮恢复可点',
    fetchRequests.length === 1 &&
      fetchRequests[0].url === '/test' &&
      fetchRequests[0].init?.cache === 'no-store' &&
      pcs[0].closed &&
      clock.timers.size === 0 &&
      btn.disabled === false &&
      btn.textContent === '重新检测',
  );
}

// —— 公网映射与出口不一致 → 可能存在泄漏 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('198.51.100.23')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    '泄漏：公网映射与出口 IP 分别显示',
    els.pub.textContent === '198.51.100.23' && els.ext.textContent === '203.0.113.7',
    'got: ' + els.pub.textContent + ' / ' + els.ext.textContent,
  );
  check(
    '判定：可能存在 WebRTC 泄漏',
    els.verdict.textContent.includes('可能存在 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('203.0.113.7'), srflx('198.51.100.23')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    '多个同族公网候选：即使有匹配的出口也报告不一致的地址',
    els.verdict.textContent.includes('可能存在 WebRTC 泄漏') &&
      els.verdict.textContent.includes('不同的公网 IP（198.51.100.23）'),
    'got: ' + els.verdict.textContent,
  );
}

// —— 无结束候选：4s watchdog 到期前保持检测中，到期后关闭 PC 并展示已收集的部分结果 ——
{
  const { els, btn, pcs, beforeTimeout } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
    endOfCandidates: false,
    watchdogMs: 4000,
  });
  check(
    '4s watchdog 前 1 ms 仍检测中且 PC 未关闭',
    beforeTimeout.disabled === true && beforeTimeout.closed === false,
    'got: ' + beforeTimeout.disabled + ' / ' + beforeTimeout.closed,
  );
  check(
    '4s watchdog 后关闭 PC、展示已收集的部分结果并恢复按钮',
    pcs[0].closed &&
      els.pub.textContent === '203.0.113.7' &&
      els.loc.textContent === '192.168.1.5' &&
      els.verdict.textContent.includes('未发现 WebRTC 泄漏') &&
      btn.disabled === false &&
      btn.textContent === '重新检测',
    'got: ' + els.pub.textContent + ' / ' + els.verdict.textContent,
  );
}

// —— 无出口 IP：真实 /test 400 与网关 503 均判定无法获取当前出口 IP ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchResponse: await testEndpointResponse(null),
  });
  check(
    '真实 /test 400（无 IP）→ 显示占位并提示无法获取当前出口 IP',
    els.ext.textContent === '—' && els.verdict.textContent.includes('无法获取当前出口 IP'),
    'got: ' + els.ext.textContent + ' / ' + els.verdict.textContent,
  );
}
{
  const { els } = await runWebrtc(HTML, {
    candidates: [HOST_CAND, srflx('203.0.113.7')],
    fetchStatus: 503,
    fetchBody: 'temporarily unavailable',
  });
  check(
    '非 2xx 503 响应 → 显示占位并提示无法获取当前出口 IP',
    els.ext.textContent === '—' && els.verdict.textContent.includes('无法获取当前出口 IP'),
    'got: ' + els.ext.textContent + ' / ' + els.verdict.textContent,
  );
}

// —— 协议族错配：IPv6 出口 + IPv4-only srflx → 无法对比而非泄漏 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('203.0.113.7')],
    fetchResponse: await testEndpointResponse('240e:390:abcd:1234::9'),
  });
  check(
    '族错配：不误报泄漏，落入无法对比',
    els.verdict.textContent.includes('无法对比') &&
      !els.verdict.textContent.includes('可能存在 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— CGNAT：100.64.0.0/10 内层地址不参与公网比对 ——
{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('100.64.1.2')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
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
    fetchResponse: await testEndpointResponse('240e:390:abcd:1234::9'),
  });
  check(
    '真实格式 IPv6 srflx 与局域网地址已提取',
    els.pub.textContent === '240e:390:abcd:1234::9' &&
      els.loc.textContent === '240e:390:abcd:1234::1',
    'got: ' + els.pub.textContent + ' / ' + els.loc.textContent,
  );
  check(
    '真实格式同族一致：未发现泄漏',
    els.verdict.textContent.includes('未发现 WebRTC 泄漏'),
    'got: ' + els.verdict.textContent,
  );
}

// —— mDNS 保护状态区分：混合候选 / 仅 .local / 无局域网候选三态明确区分 ——
const MDNS_CAND = {
  candidate: {
    candidate:
      'candidate:5 1 udp 2130706431 4f2c3a1b-1234-4567-89ab-cdef01234567.local 54321 typ host generation 0',
    type: 'host',
  },
};
{
  const { els } = await runWebrtc(HTML, {
    candidates: [MDNS_CAND, HOST_CAND],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    'mDNS 混合候选：单独标注部分隐藏并显示可见的局域网 IP',
    els.loc.textContent === '192.168.1.5' &&
      els['loc-status'].textContent === '部分局域网 IP 已被 mDNS 隐藏',
    'got: ' + els.loc.textContent + ' / ' + els['loc-status'].textContent,
  );
}
{
  const { els } = await runWebrtc(HTML, {
    candidates: [MDNS_CAND],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    '仅有 mDNS 候选：地址栏显示占位，状态单独说明 mDNS 保护',
    els.loc.textContent === '—' &&
      els['loc-status'].textContent === '浏览器已启用 mDNS 隐藏局域网 IP',
    'got: ' + els.loc.textContent + ' / ' + els['loc-status'].textContent,
  );
}
{
  const { els } = await runWebrtc(HTML, {
    candidates: [srflx('203.0.113.7')],
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    '无局域网候选：地址栏显示占位，状态提示未发现局域网 IP',
    els.loc.textContent === '—' && els['loc-status'].textContent === '未发现局域网 IP',
    'got: ' + els.loc.textContent + ' / ' + els['loc-status'].textContent,
  );
}

{
  const { els } = await runWebrtc(HTML, {
    webrtcSupported: false,
    fetchResponse: await testEndpointResponse('203.0.113.7'),
  });
  check(
    '浏览器不支持 WebRTC：局域网状态为无法检测',
    els.pub.textContent.includes('浏览器不支持 WebRTC') &&
      els.loc.textContent === '—' &&
      els['loc-status'].textContent === '无法检测局域网 IP',
    'got: ' + els.pub.textContent + ' / ' + els['loc-status'].textContent,
  );
}

report();
