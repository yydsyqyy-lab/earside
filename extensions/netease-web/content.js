/*
 * 只读连接网易云网页播放器 → 本机侧耳。
 * 不读取 Cookie、不注入页面脚本、不控制播放。
 */
(() => {
  'use strict';

  const REPORT_INTERVAL_MS = 1000;
  let lastSentAt = 0;
  let lastKey = '';

  function idFromHref(href) {
    if (!href) return null;
    const match = String(href).match(/[?&#]id=(\d+)/) || String(href).match(/\/song\?id=(\d+)/);
    return match ? match[1] : null;
  }

  function songIdFromUrl() {
    try {
      const hash = window.location.hash || '';
      const path = window.location.pathname || '';
      if (!/\/song\?/.test(hash) && path !== '/song') return null;
      const match = hash.match(/[?&#]id=(\d+)/) || window.location.search.match(/[?&#]id=(\d+)/);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  function playbarSongId() {
    const selectors = [
      '.m-playbar .words .name a',
      '.m-playbar .j-flag .name a',
      '.m-playbar .name a',
      '.m-playbar a[href*="/song?id="]',
      '#g_player .words .name a',
      '#g_player .name a',
    ];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const id = idFromHref(node.getAttribute('href') || node.href);
      if (id) return id;
    }
    return null;
  }

  function firstText(selectors) {
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      const text = node && node.textContent ? node.textContent.trim() : '';
      if (text) return text;
    }
    return '';
  }

  function metadataFromMediaSession() {
    try {
      const metadata = navigator.mediaSession && navigator.mediaSession.metadata;
      if (!metadata) return { title: '', artist: '', album: '', coverUrl: '' };
      const artwork = Array.isArray(metadata.artwork) ? metadata.artwork[0] : null;
      return {
        title: metadata.title || '',
        artist: metadata.artist || '',
        album: metadata.album || '',
        coverUrl: artwork && artwork.src ? artwork.src : '',
      };
    } catch {
      return { title: '', artist: '', album: '', coverUrl: '' };
    }
  }

  function metadataFromDom() {
    const title =
      firstText([
        '.m-playbar .words .name a',
        '.m-playbar .name a',
        '.m-playbar .words .name',
        '.m-playbar .name',
        '#g_player .words .name a',
        '#g_player .name a',
      ]) || '';
    const artist =
      firstText([
        '.m-playbar .words .by a',
        '.m-playbar .by a',
        '.m-playbar .by',
        '#g_player .words .by a',
        '#g_player .by a',
      ]) || '';
    let album = '';
    const cover = document.querySelector('.m-playbar .head img, #g_player .head img');
    const coverUrl = cover ? cover.getAttribute('src') || '' : '';
    if (!title) {
      const parts = (document.title || '').split(' - ');
      if (parts.length >= 2) {
        const fallbackTitle = parts[0].trim();
        const fallbackArtist = parts[1].trim();
        if (fallbackTitle && fallbackTitle !== '网易云音乐') {
          return {
            title: fallbackTitle,
            artist: fallbackArtist === '网易云音乐' ? '' : fallbackArtist,
            album,
            coverUrl,
          };
        }
      }
    }
    return { title, artist, album, coverUrl };
  }

  function audioState() {
    const audio = document.querySelector('audio');
    if (!audio) return { durationMs: null, positionMs: 0, playing: false };
    const duration = Number.isFinite(audio.duration) && audio.duration > 0
      ? Math.round(audio.duration * 1000)
      : null;
    const position = Number.isFinite(audio.currentTime) && audio.currentTime > 0
      ? Math.round(audio.currentTime * 1000)
      : 0;
    return { durationMs: duration, positionMs: position, playing: !audio.paused };
  }

  function snapshot() {
    const platformTrackId = playbarSongId() || songIdFromUrl();
    if (!platformTrackId) return null;

    const media = metadataFromMediaSession();
    const dom = metadataFromDom();
    const audio = audioState();
    const playing = audio.playing || (navigator.mediaSession && navigator.mediaSession.playbackState === 'playing');

    return {
      platform: 'netease',
      platformTrackId,
      // 播放元数据以 SMTC 为准；扩展只提供「平台 + songId」，
      // 歌名/歌手/播放状态仅作为 SMTC 不可用时的兜底。
      title: dom.title || media.title || '',
      artist: dom.artist || media.artist || '',
      playing: Boolean(playing),
      sourceApp: 'EarSide Web Extension',
    };
  }

  function send(force) {
    const payload = snapshot();
    if (!payload) return;
    const now = Date.now();
    const key = `${payload.platformTrackId}|${payload.title}|${payload.artist}|${payload.playing}`;
    if (!force && key === lastKey && now - lastSentAt < REPORT_INTERVAL_MS) return;
    lastKey = key;
    lastSentAt = now;
    try {
      chrome.runtime.sendMessage({ type: 'earside.report', payload }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // 扩展被重载/卸载时忽略。
    }
  }

  function hello() {
    try {
      chrome.runtime.sendMessage(
        { type: 'earside.hello', payload: { url: window.location.href } },
        () => void chrome.runtime.lastError,
      );
    } catch {
      // 扩展被重载/卸载时忽略。
    }
  }

  window.addEventListener('hashchange', () => {
    hello();
    send(true);
  });
  window.addEventListener('popstate', () => send(true));
  document.addEventListener('play', () => send(true), true);
  document.addEventListener('pause', () => send(true), true);
  document.addEventListener('loadedmetadata', () => send(true), true);
  window.setInterval(() => send(false), REPORT_INTERVAL_MS);
  hello();
  send(true);
})();
