# 旧扩展骨架（保留参考）

这个目录是 P1 的 MV3 占位骨架，**不是当前运行入口**。

当前可用的网易云网页扩展在：

```text
extensions/netease-web/
```

它已经实现：

- 从网易云网页播放栏读取 songId；
- 读取 `navigator.mediaSession` / `<audio>` 的标题、歌手、进度；
- 自动配对本地侧耳；
- 通过 `/api/v1/nowplaying/report` 直出 songId，服务端不再按标题搜索。

安装与配对见 [extensions/netease-web/README.md](../../extensions/netease-web/README.md)。
