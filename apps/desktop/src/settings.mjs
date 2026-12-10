import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_SETTINGS = {
  width: 420,
  height: 720,
  x: null,
  y: null,
  orbX: null,
  orbY: null,
  expanded: false,
  alwaysOnTop: true,
  opacity: 1,
  dimOnBlur: false,
  autostart: false,
};

export function settingsPath(userDataDir) {
  return path.join(userDataDir, 'settings.json');
}

export function loadSettings(userDataDir) {
  try {
    const raw = fs.readFileSync(settingsPath(userDataDir), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(userDataDir, settings) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(settingsPath(userDataDir), `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  } catch {
    // 偏好写不进去不影响使用
  }
}
