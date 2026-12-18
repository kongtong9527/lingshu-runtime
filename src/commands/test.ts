import fs from 'node:fs'
import { isValidPluginDate, parsePluginMeta } from '../types.js'
import { resolvePluginDir, findPluginFile } from './run.js'

/**
 * 七个页面入口：宿主一律传一个 `PageEntry` 对象，首参名恒为 `entry`。
 * 必填只有 `fetchList` / `fetchDetail`；其余五个是可选能力。
 */
const ENTRY_METHODS = ['fetchList', 'fetchDetail', 'fetchReadingPage', 'fetchPlayUrl', 'search', 'getExplore', 'getTags']
const REQUIRED_ENTRY_METHODS = new Set(['fetchList', 'fetchDetail'])

/**
 * 页面入口参数名检查：七入口若存在，首参必须叫 `entry`。
 * 三种定义形态都要认（2026-10 实测：19 个插件用对象方法简写，只认 `async function` 会漏）。
 * 首参带默认值（`entry = {}`）也算合规——那是旧宿主的防御写法，名字仍是 entry。
 */
function entryParamsOk(code: string): boolean {
  const re = /(?:async\s+function\s+|function\s+|(?:const|let|var)\s+|async\s+|^[ \t]*)(fetchList|fetchDetail|fetchReadingPage|fetchPlayUrl|search|getExplore|getTags)\s*(?:=\s*(?:async\s*)?(?:function\s*)?)?\(\s*([A-Za-z_$][\w$]*)?/gm
  for (const m of code.matchAll(re)) {
    if ((m[2] ?? '') !== 'entry') return false
  }
  return true
}

/** test 命令入口：轻量格式校验（元数据 + 接口完整性） */
export async function testCommand(
  pluginId: string,
  options: { dir?: string },
): Promise<void> {
  const pluginDir = resolvePluginDir(options.dir)
  const pluginFile = findPluginFile(pluginDir, pluginId)
  if (!pluginFile) {
    console.error(`错误: 找不到插件 "${pluginId}"（查找目录: ${pluginDir}）`)
    process.exit(1)
  }

  console.log(`校验插件: ${pluginId}\n`)
  const code = fs.readFileSync(pluginFile, 'utf-8')
  const meta = parsePluginMeta(code)

  // 可选入口缺失不算失败（打印为「未实现」），必填入口缺失才算
  const checks: Array<{ name: string; pass: boolean; optional?: boolean }> = []
  checks.push({ name: '// ==Plugin== 元数据头', pass: !!meta })
  if (meta) {
    checks.push({ name: 'id', pass: !!meta.id })
    checks.push({ name: 'name', pass: !!meta.name })
    checks.push({ name: 'version', pass: !!meta.version })
    checks.push({
      name: 'updatedAt（合法 YYYY-MM-DD）',
      pass: !!meta.updatedAt && isValidPluginDate(meta.updatedAt),
    })
    checks.push({ name: 'description', pass: !!meta.description })
    checks.push({ name: 'sourceUrl', pass: !!meta.sourceUrl })
    checks.push({ name: 'categories（受控分类非空）', pass: !!meta.categories?.length })
    checks.push({ name: 'languages（语言数组非空）', pass: !!meta.languages?.length })
    checks.push({ name: 'contentRating（safe/suggestive/adult）', pass: !!meta.contentRating })
    checks.push({ name: 'minRuntimeVersion', pass: !!meta.minRuntimeVersion })
  }
  for (const method of ENTRY_METHODS) {
    checks.push({
      name: `${method} 方法`,
      pass: code.includes(method),
      optional: !REQUIRED_ENTRY_METHODS.has(method),
    })
  }
  checks.push({
    name: '七入口首参收 entry 对象',
    pass: entryParamsOk(code),
  })

  let allPass = true
  for (const c of checks) {
    if (c.pass) console.log(`  ✓ ${c.name}`)
    else if (c.optional) console.log(`  – ${c.name}（未实现，可选）`)
    else {
      console.log(`  ✗ ${c.name}`)
      allPass = false
    }
  }
  console.log(`\n  结果: ${allPass ? '全部通过 ✓' : '部分失败 ✗'}`)
  if (!allPass) process.exit(1)
}
