# 分发清单 `manifest.json`（仓库索引格式）

插件文件本身在哪都能跑（`lingshu run --dir .`）；要让**宿主来拉取**（App 内“添加仓库”一次装多个），才需要 `manifest.json`。它是仓库根目录下的**索引文件**，宿主读它的 raw URL 发现插件。

**2026-11 起：插件头 `// ==Plugin==` 是内容元数据的唯一手工事实源，`manifest.json` 由它生成**——不要再两边各改一份。生成/校验命令：

```bash
lingshu manifest --dir lingshu-plugins --write   # 按插件头重写 manifest.json（保留 fileUrl）
lingshu manifest --dir lingshu-plugins --check   # CI 用：任一条目与插件头不一致即失败
```

## 文件形态

单个对象 + `plugins` 数组，每条目描述一个插件。最小完整示例（单插件仓库，插件文件与 manifest 同处仓根）：

```json
{
  "plugins": [
    {
      "id": "my-site",
      "name": "示例站点",
      "version": "1.0.0",
      "updatedAt": "2026-12-17",
      "author": "your-name",
      "description": "一句话描述插件做什么",
      "sourceUrl": "https://example.com",
      "categories": ["video"],
      "tags": ["热门", "国创"],
      "languages": ["zh-Hans"],
      "contentRating": "safe",
      "minRuntimeVersion": "1.6.0"
    }
  ]
}
```

对应插件头：

```js
// ==Plugin==
// id: my-site
// name: 示例站点
// version: 1.0.0
// updatedAt: 2026-12-17
// author: your-name
// description: 一句话描述插件做什么
// sourceUrl: https://example.com
// categories: video
// tags: 热门,国创
// languages: zh-Hans
// contentRating: safe
// minRuntimeVersion: 1.6.0
// ==EndPlugin==
```

## 字段表

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 稳定插件标识。必须等于插件头 `// id:`，且文件名必须为 `<id>.plugin.js` |
| `name` | 是 | 宿主 UI 显示名 |
| `version` | 是 | 类 semver 版本串。宿主靠它判断“有更新可装” |
| `updatedAt` | 是 | 插件最后更新日期，严格 `YYYY-MM-DD`（公历合法日期）。每次更新插件发版时同步修改 |
| `author` | 是 | 作者或维护者名 |
| `description` | 是 | 一句话站点/内容总体介绍（面向用户），**禁止写抓取方式、接口/加密等开发或代码内容**。必须与插件头 `// description:` 逐字一致 |
| `sourceUrl` | 是 | 插件读取的站点（公开 URL） |
| `categories` | 是 | **受控内容分类**，非空数组：`video` / `comic` / `novel` / `image` / `audio` / `news` / `live` / `code`。只表达内容形态，不要放 `search`/`reading` 这类能力词 |
| `tags` | 否 | **自由标签**数组（站点特征/题材/地区）。**默认使用中文**（如 `日漫`、`里番`、`会员`，专有缩写或站点通行词除外）；不要带前导 `#`，也不要重复 `categories` 或 `contentRating` |
| `languages` | 是 | 语言数组（BCP-47），第一项为主语言：`zh-Hans`、`zh-Hant`、`en`、`ja`、`ko`… |
| `contentRating` | 是 | 内容分级：`safe`（全年龄）/ `suggestive`（轻度）/ `adult`（成人）。公开示例仓只收 `safe` |
| `minRuntimeVersion` | 是 | 能跑本插件的最低**运行时契约版本**（不是 App 版本，也不是 npm 包版本；查 `lingshu-runtime` 包的 `contracts/lib-api.json` 的 `contractVersion`）。宿主实现版本 ≥ 声明值才允许安装 |
| `iconUrl` | 否 | 插件图标的绝对 `http(s)` URL；缺省由宿主按分类图标/名称首字回退 |
| `fileUrl` | 否 | **仅 manifest 可声明**：插件源码地址。绝对 `http(s)` URL 或相对 manifest 目录的 `.plugin.js` 路径；缺省 = `<id>.plugin.js`。插件头不写（插件被镜像时地址不属于插件本身） |

### 已退役字段（出现即报错）

| 旧字段 | 改成 |
| --- | --- |
| `file` | 删除；默认按 `<id>.plugin.js`，外部地址写 `fileUrl` |
| `lang` | `languages`（数组） |
| `nsfw: 0/1/2` | `contentRating: safe/suggestive/adult` |
| `capabilities` | 删除；宿主运行时探测插件导出的函数，清单不再声明 |

旧字段只做**兼容解码**（已安装用户的 Documents manifest、旧第三方仓库不会整份解码失败），但新清单/插件头不允许再写。

## 一致性由工具保证

1. `id`：`manifest` 条目 == 插件头 `// id:` == 文件名 `<id>.plugin.js`，且 `module.exports` 同样导出 `id`
2. 其余字段（`name`/`version`/`updatedAt`/`author`/`description`/`sourceUrl`/`categories`/`tags`/`languages`/`contentRating`/`minRuntimeVersion`/`iconUrl`）：插件头 ↔ manifest **逐字段相等**
3. `fileUrl` 是唯一例外（manifest-only）；`lingshu manifest --write` 重新生成时按 `id` 保留旧值

`lingshu test <id>` 校验插件头与方法签名；`lingshu manifest --check` 校验清单与插件头一致。两者都过再发。

## `iconUrl` 怎么选（2026-11 实测）

目标：44pt 方形图标位（iOS 按 132px 小图档加载，`scaledToFill` 裁切），优先让图标**不依赖代理也能加载**。

**取图顺序**

1. **站点自有高清图标**：`<link rel="apple-touch-icon">` / `rel="icon"`、`/android-chrome-192x192.png`、`/icon-192.png`、PWA `manifest.json` 的 `icons[]`。常见 180/192/256/512px。
2. 站点被 Cloudflare/WAF 拦截（首页 403/challenge）时，**同域图标也会失败**（宿主 `ImageLoader` 过不了挑战）——改用浏览器可访问的镜像域名上的同款图标，或第三方 favicon 缓存（Google s2 / DuckDuckGo / icon.horse）兜底。
3. 只有 16px ICO、站点已失效、或纯 API 无品牌站时：**宁可不填**，宿主分类图标回退比放大糊图好看。

**硬要求**

- 绝对 `http(s)`，直接返回图片（不要给页面 URL）。
- **方形优先**；非方形会被 `scaledToFill` 裁切，宽幅 wordmark 不要用。
- 目标 ≥128px；≥64px 只适合简单字形；<64px 放大后明显糊。
- 镜像域名会轮换、`secure=` 签名的 token 会失效：优先稳定自有地址。
- 透明底 PNG 没问题（宿主 0.1.267 起出图时撤掉渐变回退并垫白底）。

**实测方法（必须按 App 的请求头）**

```bash
curl -sL -A 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' \
  -H 'Referer: https://<icon-host>/' -o /tmp/icon \
  -w '%{http_code} %{content_type} %{size_download}\n' '<iconUrl>'
file /tmp/icon   # 需为 PNG/JPEG/WebP/GIF；SVG 宿主可自绘但别首选，真 ICO 在 iOS 解码不可靠
```

- **别信扩展名**：`favicon.ico` 可能实际是 PNG（能渲染）；真 ICO 不要用，以 `file`/魔数为准。
- **别信 HEAD**：不少站点 HEAD 403 但 GET 正常——必须 GET 并解码验证。
- **别只看 200**：第三方服务会返回占位图（Google 16×16 / 约 726B 的通用地球、DDG 48×48 / 约 1478B 的兜底图、icon.horse 的灰底字母），必须看尺寸/字节并肉眼确认。
- 带 `secure=` 签名的 CDN 地址（如 anime_site_a 的 `tab_logo.png?secure=...`）要确认 token 有效期；长期有效才用。

## 投稿与公开仓（2026-11）

- **自建分发仓**：把 `<id>.plugin.js` + `_fixtures/<id>/` 提交到自己的仓库，跑 `lingshu manifest --dir . --write` 生成 `manifest.json`，App 填该文件的 raw 地址即可消费。
- **向官方 `lingshu-plugins` 投稿**：先读该仓 `CONTENT-POLICY.md`（只收公开、可匿名访问、`contentRating: safe` 的源），再按其 `CONTRIBUTING.md` 走 PR；母仓模板在 `publish/templates/plugins/{CONTENT-POLICY,CONTRIBUTING}.md`。
- **母仓内**：插件 + fixture 提交后跑 `lingshu manifest --dir lingshu-plugins --write`，并把 `manifest.json` 一起提交。
- CI 用 `lingshu manifest --dir <dir> --check`：任一条目与插件头不一致即失败。

## 宿主消费（一句话）

App 内：插件页 → 右上角「仓库」→「添加仓库」，粘贴你的 `manifest.json` 的 raw 地址（如 `https://raw.githubusercontent.com/<你>/<仓>/main/manifest.json`）。`fileUrl` 缺省时宿主按 `<id>.plugin.js` 相对 manifest 目录下载；fork 或镜像换个地址即用，不用改插件文件。
