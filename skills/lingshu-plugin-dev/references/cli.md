# lingshu CLI 命令参考

> 归属：`lingshu-plugin-dev` 阶段 3 的全文。SKILL.md 只留 6 条 quickstart；本文件是全局命令 `lingshu`（`npm i -g lingshu-runtime` 后可用）的完整动作、选项与 fixture 约定。

## 全局命令

```bash
lingshu --version
lingshu list --dir .                 # 列出目录下可加载的插件（校验元数据头）
lingshu test <id> --dir .            # 校验元数据头 + 方法签名（七入口首参必须是 entry）；不验证返回结构
lingshu manifest --dir . --write     # 按插件头生成 manifest.json
lingshu manifest --dir . --check     # CI：任一条目与插件头不一致即失败
lingshu skill install                # 把包内 skill 装进各家 agent 目录（--project 装项目级）
lingshu skill list                   # 列出包内自带 skill
```

## `lingshu run <id> <action> [target]`

`[target]` 只有部分动作消费：

| action | target | 调用 | 常用选项 |
|---|---|---|---|
| `list` | — | `fetchList(entry)`（无参也传 `{}`） | `--page` `--cursor` `--category` `--url` `--channel` |
| `detail` | URL（必填） | `fetchDetail(entry)`（`entry.url` = 该 URL） | `--fixture` |
| `detail-segments` | URL（必填） | `fetchDetailSegments(entry)`（key 经 `--segments`；续批带 `--cursor`/`--page`） | `--segments` `--page` `--cursor` `--fixture` |
| `search` | 查询词（必填） | `search(entry)`（词进 `entry.query`） | `--page` `--cursor` `--category` `--fixture` |
| `reading` | URL（必填） | `fetchReadingPage(entry)`（默认 `entry.page=1` 分批模式；`--all-pages` 回整章全量） | `--page` `--all-pages` `--cursor` `--fixture` |
| `play` | URL（必填） | `fetchPlayUrl(entry)` → `{url, referer?, platform?}` | `--fixture`（多跳用目录形态） |
| `categories` | — | `getCategories()` | `--fixture` |
| `listings` | — | `getListings()`（同时打印目录页校验） | `--fixture`（目录形态） |
| `explore` | — | `getExplore(entry)`（无参也传 `{}`） | `--url`（探索页标识） `--page` `--cursor` |
| `tags` | — | `getTags(entry)`（无参也传 `{}`） | `--page` `--category` |
| `setting-action` | 字段 key（必填） | `runSettingAction(key)` | `--settings` |
| `login` | — | `login(inputs)` | `--inputs` |
| `captcha` | — | `getAccountCaptcha(inputs)` | `--inputs` |
| `me` | — | `getMe()` | `--settings` |
| `logout` | — | `logout()` | — |
| `invoke` | 方法名（必填） | 通用写侧直调 | `--params` `--settings` |

## 通用选项

| 选项 | 作用域 | 用途 |
|---|---|---|
| `--dir <path>` | 全部 | 插件目录（缺省当前目录） |
| `--fixture <path>` | 所有联网动作 | 离线快照。文件 = 所有请求共用一份；目录 = 读 `<dir>/index.json` 的 `routes` 按 URL 逐条匹配 |
| `--page <n>` | list / search / tags / explore / reading / detail-segments | 页码（1 起）；reading 为章内批次号（缺省 1），detail-segments 为分段续批页码 |
| `--cursor <token>` | list / search / explore / reading / detail-segments | 游标分页令牌（回传上一页 `pagination.nextCursor`） |
| `--all-pages` | reading | 回退旧行为整章全量（不传 = 默认第 1 批） |
| `--category <filter>` | list / search / tags | 组合查询串（筛选状态 / 标签索引筛选） |
| `--url <url>` | list / explore | 页面通道（list）+ 探索页标识（explore） |
| `--channel <id>` | list | 列表通道标识 |
| `--entry <json>` | 七个入口 | `PageEntry` 浅合并补丁（可塞 `origin`/`from`/`page`/`category`） |
| `--settings <json>` | 全部 | 注入 `$lib.settings` |
| `--inputs <json>` | login / captcha | 表单值 |
| `--params <json>` | invoke | 方法参数 |
| `--segments <keys>` | detail-segments | 逗号分隔的段 key |

## fixture：文件 vs 目录

单跳动作用**文件**即可；**多请求动作必须用目录**——play、延迟段、账号链路天然多跳，`detail` 也可能多请求（如 WP 站补相关推荐封面要另发 REST `posts?include=`）——单文件会把 A 的响应喂给 B，静默给出假结果。

`index.json` 最小形态：`match` 是 URL 子串，`regex` 用于锚定，`headers` 区分「同 URL 两副面孔」，自上而下第一条命中，`match:"*"` 是可选兜底（不写则未命中即报错）：

```json
{ "routes": [
  { "match": "player_api", "file": "player.json" },
  { "headers": { "X-Requested-With": "XMLHttpRequest" }, "match": "api/list", "file": "list.json" },
  { "regex": "^https://site\\.com/zh/$", "file": "home.html" },
  { "match": "*", "file": "fallback.html" }
] }
```

> URL 含 `?`/`&` 等特殊字符时必须用双引号包裹，否则会被 shell 解释（`&` 会被当作后台运行符）。

## 离线示例

```bash
lingshu run <id> list   --dir . --fixture _fixtures/<id>/list.html
lingshu run <id> detail "https://example.com/post/1" --dir . --fixture _fixtures/<id>/detail.json
lingshu run <id> categories --dir . --fixture _fixtures/<id>/categories.html
lingshu run <id> list   --dir . --page 2
lingshu run <id> search "关键字" --dir . --page 1 --fixture _fixtures/<id>
lingshu run <id> play "https://example.com/play/1" --dir . --fixture _fixtures/<id>
lingshu listings <id> --dir . --fixture _fixtures/<id>
```

## 账号、写侧与设置

```bash
lingshu run <id> login  --dir . --inputs '{"username":"u","password":"p"}'
lingshu run <id> captcha --dir . --inputs '{"username":"u"}'
lingshu run <id> me     --dir .
lingshu run <id> invoke setLike --dir . --params '{"id":"123","active":true}'
lingshu run <id> logout --dir .
lingshu run <id> setting-action refresh --dir .
```

## 在线回归

去掉 `--fixture` 即发真实请求。上线前至少跑通 `list` + `detail` + 一条分类/搜索路径。
