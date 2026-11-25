# 账号登录（声明式表单 + 图形验证码）

> 归属：`runtime` 宿主侧。插件侧写法见技能包 `lingshu-plugin-dev/references/data-model.md`「账号登录」；
> 决策（声明式写侧）、（`$lib.ui`）、（图形验证码）。宿主 UI 见 devconsole/ios 文档。

## 动作

`executeRun` 的账号动作（`commands/run.ts`）：

| 动作 | 分派 | 说明 |
| --- | --- | --- |
| `login` | `plugin.login(options.inputs ?? {})` | 宿主从表单收集的值经 `--inputs` 回传 |
| `captcha` | `plugin.getAccountCaptcha(options.inputs ?? {})` | 图形验证码现取；未导出即报「插件不支持 getAccountCaptcha」 |
| `me` / `logout` | `plugin.getMe()` / `plugin.logout()` | 登录态 / 退出 |

CLI：

```bash
lingshu run <id> captcha --inputs '{"username":"u"}'          # → { image, message? }
lingshu run <id> login --inputs '{"username":"u","password":"p","captcha":"AB12"}'
```

## 契约

```ts
interface AccountSchema {
  loginFields?: AccountField[]
  cookieFields?: AccountField[]
  captcha?: AccountCaptchaSpec       // 
}
interface AccountCaptchaSpec { field: string; label: string; placeholder?: string; required?: boolean }
interface AccountCaptcha { image: string; message?: string }   // base64（可带 data）或 http(s)

getAccountCaptcha?(inputs: Record<string, string>): Promise<AccountCaptcha | null>
```

- `captcha.field` 是 `login(inputs)` 中承载答案的字段名；**输入框由 spec 自带**，不重复进 `loginFields`。
- `required` 缺省 `true`；`getAccountCaptcha` 未导出 / 返回 `null` = 宿主不渲染图区。
- 插件不实现该方法时，`executeRun` 对 `login` 不做任何额外校验（旧插件零改动）。

## 为什么是两次 run

验证码图与会话绑定、一次性生成；`getAccountSchema()` 是静态返回，把图塞进去会在表单重新求值时过期，
也没有「刷新」语义。独立 `captcha` 动作让宿主按需现取：两次 run **共用宿主注入的共享 cookie jar**
（`RunOptions.cookieStore`），服务端按会话校验才成立；验证码 key / 表单令牌等中间态必须由插件落
`$lib.storage`（模块级变量不跨 run）。

## headless

CLI 无 `$lib.ui` 时，`login` 内部的 `showInputDialog` 会清晰报错（headed 约束）。
图形验证码走 `captcha` 动作 + `--inputs` 回放，不需要 UI 信道；后台续登仍可能用 `$lib.ui`，那属于
headed 场景。

## 通用写侧调用（`me` / `logout` / `invoke`）

- `me` 分派到 `plugin.getMe()`；`logout` 分派到 `plugin.logout()`。
- `invoke` 分派到 `plugin[function](params)`：**通用直调**，方法名取 target、参数取 `--params` JSON，宿主不映射方法；插件未导出该方法即报「插件不支持 `<name>`」。
- 终态以服务端返回为准；未登录抛错消息含 `loginRequired`。
- 写侧动作不进 RunBar 动作选择器（DevConsole 侧行为见 `../../devconsole/docs/interaction.md`）。

```bash
lingshu run <id> invoke addFavorite --params '{"id":123}'
```

## 测试

`src/__tests__/account.test.ts`：合成插件覆盖 `captcha` 分派、答案随 `login(inputs)` 回传、
未导出时的报错。宿主侧表单行为（打开即取/刷新/失败换图）在 DevConsole 与 iOS 各自的用例里锁。
