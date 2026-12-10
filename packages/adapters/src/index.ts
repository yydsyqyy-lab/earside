export * from './types.js';
export * from './demo/catalog.js';
export * from './demo/generator.js';
export * from './mock.js';
export * from './netease.js';
export * from './netease_errors.js';
export * from './qqmusic.js';
export * from './kugou.js';

/** 平台页大小上限：网易云 100，QQ 音乐 50，酷狗 50（暂定）。 */
export const adapterPageSizes = { netease: 100, qqmusic: 50, kugou: 50 } as const;
