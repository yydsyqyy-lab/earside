/*
 * 侧耳网页扩展：配对 + 上报。只访问 127.0.0.1 上的本地服务。
 *
 * 桌面端（4318）和网页端（4317）现在是两个独立服务，所以这里不绑定单一端口：
 * - 定期探测所有候选端口（默认 4317 / 4318），把活着的端口都登记下来；
 * - 每次上报广播给所有登记端口，哪个在跑哪个就收到；
 * - 某个端口 401 时只重配那一个端口，不影响另一个。
 */

'use strict';

const DEFAULT_PORT = 4317;
/** 网页端 4317、桌面端 4318。 */
const PORT_CANDIDATES = [4317, 4318];
/** 端口探测的有效期与超时（本地请求，700ms 足够）。 */
const PROBE_TTL_MS = 30_000;
const PROBE_TIMEOUT_MS = 700;
const HEARTBEAT_ALARM = 'earside-heartbeat';
const HEARTBEAT_INTERVAL_MS = 15_000;

/** 用户在 options 页手动指定的端口，优先级最高。 */
let preferredPort = DEFAULT_PORT;
/** 已连接的端点：port -> connector token。 */
const endpoints = new Map();
/** 最近一次探测时间、正在进行的探测（避免并发重复探测）。 */
let lastProbeAt = 0;
let probing = null;
/** 心跳重发用的最后一帧。 */
let lastPayload = null;
let lastPayloadAt = 0;

function badge(text, color) {
  try {
    chrome.action.setBadgeText({ text });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  } catch {
    // ignore
  }
}

async function setStatus(patch) {
  const data = await chrome.storage.local.get(['earsideStatus']);
  await chrome.storage.local.set({
    earsideStatus: {
      ...(data.earsideStatus || {}),
      ...patch,
      updatedAt: Date.now(),
    },
  });
}

/** 把端点表写回 storage；同时维护 earsidePort/earsideToken 以兼容 options/popup。 */
async function persist() {
  const first = [...endpoints.entries()][0] ?? [preferredPort, null];
  await chrome.storage.local.set({
    earsidePort: first[0],
    earsideToken: first[1] ?? null,
    earsideTokens: Object.fromEntries(endpoints),
  });
}

async function loadConfig() {
  const data = await chrome.storage.local.get(['earsidePort', 'earsideToken', 'earsideTokens']);
  preferredPort = Number(data.earsidePort) || DEFAULT_PORT;

  const stored = data.earsideTokens && typeof data.earsideTokens === 'object' ? data.earsideTokens : {};
  for (const [port, token] of Object.entries(stored)) {
    const value = Number(port);
    if (Number.isFinite(value) && value > 0 && typeof token === 'string' && token) {
      endpoints.set(value, token);
    }
  }
  // 兼容旧版本：只存过单端口 token 时也当作一个端点
  if (endpoints.size === 0 && typeof data.earsideToken === 'string' && data.earsideToken) {
    endpoints.set(preferredPort, data.earsideToken);
  }
  if (endpoints.size > 0) {
    await setStatus({ paired: true, lastError: null, ports: [...endpoints.keys()] });
  }
}

/** 候选端口：用户指定 + 默认两个，去重。 */
function candidatePorts() {
  const list = [preferredPort, ...PORT_CANDIDATES];
  return [...new Set(list.filter((port) => Number.isFinite(port) && port > 0))];
}

/** 带超时的 GET，避免某个死端口拖住整个探测。 */
async function getJson(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
      headers: { 'X-EarSide-Connector': 'web-extension' },
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/** 给单个端口配对；成功则登记 token。 */
async function pairPort(port) {
  try {
    const { ok, data } = await getJson(`http://127.0.0.1:${port}/api/v1/connector/pair`, PROBE_TIMEOUT_MS);
    if (!ok || !data || typeof data.token !== 'string') return false;
    endpoints.set(port, data.token);
    return true;
  } catch {
    return false;
  }
}

/**
 * 探测所有候选端口：
 * - /health 通 → 保留，没有 token 就配对；
 * - 连不上 → 从端点表移除，避免一直往死端口上报。
 */
async function probePorts(force) {
  const now = Date.now();
  if (!force && now - lastProbeAt < PROBE_TTL_MS) return;
  if (probing) return probing;
  lastProbeAt = now;

  probing = (async () => {
    const alive = [];
    for (const port of candidatePorts()) {
      try {
        const { ok, data } = await getJson(`http://127.0.0.1:${port}/health`, PROBE_TIMEOUT_MS);
        if (!ok || !data || data.ok !== true) continue;
        alive.push(port);
        if (!endpoints.has(port)) await pairPort(port);
      } catch {
        // 这个端口没人在听
      }
    }

    for (const port of [...endpoints.keys()]) {
      if (!alive.includes(port)) endpoints.delete(port);
    }

    await persist();
    await setStatus({
      paired: endpoints.size > 0,
      ports: [...endpoints.keys()],
      lastError: endpoints.size > 0 ? null : '没有检测到本地侧耳，请先启动桌面端或 npm run demo:live',
    });
    badge(endpoints.size > 0 ? '●' : '!', endpoints.size > 0 ? '#2f9e44' : '#c92a2a');
  })();

  try {
    await probing;
  } finally {
    probing = null;
  }
}

/**
 * 向一个端口上报，返回 'ok' | 'auth' | 'dead'。
 * auth 表示 token 失效（服务重启过），调用方负责重配后重试一次。
 */
async function deliver(port, token, body) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/nowplaying/report`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-EarSide-Connector-Token': token,
      },
      body,
    });
    if (response.status === 401) return 'auth';
    return response.ok ? 'ok' : 'dead';
  } catch {
    return 'dead';
  }
}

async function report(payload, heartbeat = false) {
  if (!heartbeat) {
    lastPayload = payload;
    lastPayloadAt = Date.now();
  }

  await probePorts(false);
  if (endpoints.size === 0) return;

  const body = JSON.stringify(payload);
  let delivered = 0;

  for (const [port, token] of [...endpoints.entries()]) {
    let result = await deliver(port, token, body);

    // token 失效：只重配这个端口，再重试一次
    if (result === 'auth') {
      endpoints.delete(port);
      if (await pairPort(port)) {
        const fresh = endpoints.get(port);
        if (fresh) result = await deliver(port, fresh, body);
      } else {
        result = 'dead';
      }
    }

    if (result === 'ok') delivered += 1;
    if (result === 'dead') endpoints.delete(port);
  }

  if (delivered > 0) {
    await persist();
    await setStatus({
      paired: true,
      ports: [...endpoints.keys()],
      lastReportAt: Date.now(),
      lastSong: payload.title || payload.platformTrackId,
      lastError: null,
    });
    badge('●', '#2f9e44');
  } else if (endpoints.size === 0) {
    await setStatus({ paired: false, lastError: '本地侧耳已断开' });
    badge('!', '#c92a2a');
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (!message || !message.type) return;
  if (message.type === 'earside.hello') {
    void setStatus({
      contentSeenAt: Date.now(),
      lastPage: message.payload?.url || null,
    });
    return;
  }
  if (message.type !== 'earside.report' || !message.payload) return;
  void report(message.payload);
});

/*
 * 后台保活：
 * - content script 每 1s 上报时顺带刷新 lastPayload；
 * - 页面被节流/进入后台时，用 15s 定时器和 alarms 重发最后一帧；
 * - 超过 2 分钟没有新页面消息就停止心跳，避免把旧歌一直挂在连接器上。
 */
async function heartbeat() {
  if (!lastPayload) return;
  if (Date.now() - lastPayloadAt > 120_000) return;
  await report(lastPayload, true);
}

function ensureHeartbeat() {
  try {
    chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
  } catch {
    // ignore
  }
  setInterval(() => void heartbeat(), HEARTBEAT_INTERVAL_MS);
  // 即使页面不在播放，也定期探测端口，保证一端启动后能自动接上
  setInterval(() => void probePorts(true), PROBE_TTL_MS);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) void heartbeat();
});

chrome.runtime.onInstalled.addListener(() => {
  ensureHeartbeat();
  void loadConfig().then(() => probePorts(true));
});

chrome.runtime.onStartup.addListener(() => {
  ensureHeartbeat();
  void loadConfig().then(() => probePorts(true));
});

ensureHeartbeat();
void loadConfig().then(() => probePorts(true));
