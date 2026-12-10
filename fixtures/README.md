# fixtures

这里的两个 JSON 是**合成的契约样本**，只用来验证适配器能够在字段缺失/多余时稳定解析：

- `netease-comments-page.json`：模仿网易云评论区 XHR 的 `{ code, data: { comments, hotComments, total, more } }` 形状。
- `qqmusic-comments-page.json`：模仿 QQ 音乐 `{ code, comment: { commentlist, total, hasmore } }` 形状。

它们**不是**真实平台响应，也不包含任何真实用户信息。字段名来自设计书 §2.1 的观察结论，平台随时可能变化；P0 阶段必须用真实登录态重新录制并复核。
