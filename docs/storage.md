# `$lib.storage` 语义与容量注意

## 实现

`createStorageAPI()`（`src/runtime/storage.ts`）是**单文件 JSON KV**：

- 构造时把 `runtime/.lingshu-storage.json`（或传入路径）读入内存；
- 每次 `set` / `remove` / `clear` 都把**整份**键值表 `JSON.stringify` 后重写文件；
- 值必须是字符串（对象自行 `JSON.stringify`）；所有插件共享同一文件、跨 run 持久。

## 对插件侧的约束

- **不要缓存整页 HTML / 二进制**：一个 590KB 的页面会让每次 `set` 都重写 ~590KB，而且其它插件的任何写入也会反复重写它。只缓存**解析后的小结果**（播放地址、配置、游标、token）。
- **高频写入要合并**：按条目逐次 `set` 是 O(存储文件大小) 的写放大；能一次写完就别循环写。
- **按插件前缀命名键**（如 `manga_site_l:play-cache`），调试/清理时可按前缀定位；fixture 残留会写进同一文件（见 `fixture-modes.md`「副作用」）。
- 大结果更适合放在插件模块级内存（随 sandbox 销毁）或只存可重建的 URL/路径索引，不要把整份响应体塞进持久存储。

## 案例

- manga_site_l 1.1.1：视频详情页 ~590KB/8s，`fetchDetail` 只把解析出的 `mp4Url` / 版本号 / 海报 / 时长（几百字节）写入 `manga_site_l:play-cache`（5 分钟 TTL），`fetchPlayUrl` 命中即复用；**不缓存整页 HTML**。
