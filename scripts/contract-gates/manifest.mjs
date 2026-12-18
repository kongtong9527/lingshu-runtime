// 门 5 · 插件清单门：`manifest.json` ↔ 插件头 `// ==Plugin==` 逐字段相等。
//
// 背景：manifest 曾经是**第二份手写事实源**——41 个插件里 39 个与插件头漂移
// （19 个 version、19 个 categories/tags、1 个 sourceUrl）。宿主读 manifest 显示版本，
// 设置页读插件头显示版本，用户看到两个版本号；仓库更新检测也可能永远看不到更新。
//
// 口径：
//   ① 插件头是插件内容元数据的**唯一手工事实源**；manifest 由 `lingshu manifest --write` 生成。
//   ② `fileUrl` 是唯一 manifest-only 字段（分发地址），不参与逐字段对比，但参与 scheme 校验。
//   ③ 旧字段 `file` / `lang` / `nsfw` / `capabilities` 在清单与插件头里都不允许再出现。
//   ④ Swift `PluginDescriptor` 的存储属性集必须与 TS `PluginMeta + PluginManifestEntry` 一致，
//      防止「清单加了字段、iOS 没解码」这类静默丢字段。
//
// 公开仓布局：插件仓是 `manifest.json` 在仓根；iOS 仓在 `Lingshu/Resources/lingshu-plugins/`；
// runtime/devconsole 仓没有插件清单 → 跳过并汇报（不算失败）。

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROOT, createReport, readText } from './lib.mjs'

export const PLUGIN_CATEGORIES = ['video', 'comic', 'novel', 'image', 'audio', 'news', 'live', 'code']
export const PLUGIN_CONTENT_RATINGS = ['safe', 'suggestive', 'adult']
export const LEGACY_KEYS = ['file', 'lang', 'nsfw', 'capabilities']

const MANIFEST_CANDIDATES = [
  'lingshu-plugins/manifest.json',
  'manifest.json',
  'Lingshu/Resources/lingshu-plugins/manifest.json',
]

function findManifest() {
  return MANIFEST_CANDIDATES.map(rel => ({ rel, abs: join(ROOT, rel) })).find(({ abs }) => existsSync(abs)) ?? null
}

function parseHeader(code) {
  const match = code.match(/\/\/ ==Plugin==\n([\s\S]*?)\/\/ ==EndPlugin==/)
  if (!match) return null
  const out = {}
  for (const line of match[1].split('\n')) {
    const kv = line.match(/\/\/\s*(\w+):\s*(.+)/)
    if (kv) out[kv[1]] = kv[2].trim()
  }
  return out
}

function list(raw) {
  if (!raw) return []
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function isHttpUrl(raw) {
  if (!/^https?:\/\//i.test(raw)) return false
  try {
    new URL(raw)
    return true
  } catch {
    return false
  }
}

function isPluginFileUrl(raw) {
  if (isHttpUrl(raw)) return true
  if (raw.includes('://') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return false
  return raw.endsWith('.plugin.js')
}

function isValidIsoDate(raw) {
  if (typeof raw !== 'string') return false
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

/** 从 TS 接口声明里抽字段名（`name: type` / `name?: type`）。 */
function tsInterfaceFields(source, name) {
  const re = new RegExp(`export interface ${name}(?:\\s+extends\\s+[^\\{]+)?\\s*\\{([\\s\\S]*?)\\n\\}`)
  const match = source.match(re)
  if (!match) return null
  const fields = new Set()
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^\s{2}(\w+)\??\s*:/)
    if (kv) fields.add(kv[1])
  }
  return fields
}

/** 从 Swift `PluginDescriptor` 抽存储属性（排除计算属性与 init 内局部变量）。 */
function swiftDescriptorFields(source) {
  const start = source.indexOf('struct PluginDescriptor')
  if (start < 0) return null
  const end = source.indexOf('\n}', start)
  if (end < 0) return null
  const body = source.slice(start, end)
  const fields = new Set()
  for (const line of body.split('\n')) {
    // 只看 4 空格缩进的 let/var；带 `{` 的是计算属性（如 fileName），不是线上字段。
    const kv = line.match(/^ {4}(?:let|var)\s+(\w+)\s*:\s*[^{]+$/)
    if (kv) fields.add(kv[1])
  }
  return fields
}

export function runManifestGate() {
  const report = createReport('门 5 · 插件清单（manifest ↔ 插件头）')
  const found = findManifest()
  if (!found) {
    report.note('本仓没有插件 manifest（runtime/devconsole 公开仓常态），跳过')
    report.pass('插件清单存在性', '跳过（无清单）')
    report.print()
    return report
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(found.abs, 'utf8'))
  } catch (e) {
    report.fail('manifest.json 可解析', `${found.rel}: ${e?.message ?? e}`)
    report.print()
    return report
  }
  report.pass('manifest.json 可解析', found.rel)

  const dir = dirname(found.abs)
  const pluginFiles = readdirSync(dir).filter(file => file.endsWith('.plugin.js')).sort()
  const entries = Array.isArray(manifest.plugins) ? manifest.plugins : []
  const entryById = new Map()
  const duplicateIds = []

  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id) {
      report.fail('清单条目 id', `存在无 id 的条目：${JSON.stringify(entry)?.slice(0, 80)}`)
      continue
    }
    if (entryById.has(entry.id)) duplicateIds.push(entry.id)
    entryById.set(entry.id, entry)

    for (const key of LEGACY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(entry, key)) {
        report.fail(`${entry.id}: 旧字段已退役`, `manifest 仍含 ${key}`)
      }
    }
    if (!Array.isArray(entry.categories) || entry.categories.length === 0) {
      report.fail(`${entry.id}: categories`, '必须是非空数组')
    } else {
      const unknown = entry.categories.filter(c => !PLUGIN_CATEGORIES.includes(c))
      if (unknown.length) report.fail(`${entry.id}: categories`, `未知值 ${unknown.join(', ')}`)
    }
    if (!Array.isArray(entry.languages) || entry.languages.length === 0) {
      report.fail(`${entry.id}: languages`, '必须是非空数组')
    }
    if (!PLUGIN_CONTENT_RATINGS.includes(entry.contentRating)) {
      report.fail(`${entry.id}: contentRating`, `非法值 ${JSON.stringify(entry.contentRating)}`)
    }
    if (entry.minRuntimeVersion && !/^\d+\.\d+\.\d+$/.test(entry.minRuntimeVersion)) {
      report.fail(`${entry.id}: minRuntimeVersion`, `应形如 1.6.0，实际 ${entry.minRuntimeVersion}`)
    }
    if (!entry.updatedAt || !isValidIsoDate(entry.updatedAt)) {
      report.fail(`${entry.id}: updatedAt`, `必须是合法 YYYY-MM-DD 日期，实际 ${JSON.stringify(entry.updatedAt)}`)
    }
    if (entry.iconUrl && !isHttpUrl(entry.iconUrl)) {
      report.fail(`${entry.id}: iconUrl`, `必须是绝对 http(s) URL，实际 ${entry.iconUrl}`)
    }
    if (entry.fileUrl && !isPluginFileUrl(entry.fileUrl)) {
      report.fail(`${entry.id}: fileUrl`, `必须是绝对 http(s) URL 或相对 .plugin.js 路径，实际 ${entry.fileUrl}`)
    }
  }
  report.expect(duplicateIds.length === 0, '清单 id 唯一', duplicateIds.length ? `重复：${duplicateIds.join(', ')}` : `${entryById.size} 个 id`)

  const fileIds = pluginFiles.map(file => file.slice(0, -'.plugin.js'.length))
  report.sameSet(fileIds, [...entryById.keys()], '清单条目 ↔ 插件文件一一对应')

  let compared = 0
  for (const id of fileIds) {
    const entry = entryById.get(id)
    if (!entry) continue
    const source = readFileSync(join(dir, `${id}.plugin.js`), 'utf8')
    const header = parseHeader(source)
    if (!header) {
      report.fail(`${id}: 插件头`, '缺少或无法解析 // ==Plugin==')
      continue
    }
    for (const key of LEGACY_KEYS) {
      if (header[key] !== undefined) {
        report.fail(`${id}: 插件头旧字段`, `仍含 ${key}（应删除/改名）`)
      }
    }

    const scalarFields = ['id', 'name', 'version', 'updatedAt', 'author', 'description', 'sourceUrl', 'contentRating', 'minRuntimeVersion', 'iconUrl']
    const listFields = ['categories', 'tags', 'languages']
    const mismatches = []
    for (const field of scalarFields) {
      const a = entry[field] ?? null
      const b = header[field] ?? null
      if (a !== b) mismatches.push(`${field}: manifest=${JSON.stringify(a)} header=${JSON.stringify(b)}`)
    }
    for (const field of listFields) {
      const a = JSON.stringify(Array.isArray(entry[field]) ? entry[field] : [])
      const b = JSON.stringify(list(header[field]))
      if (a !== b) mismatches.push(`${field}: manifest=${a} header=${b}`)
    }
    if (mismatches.length) report.fail(`${id}: 头 ↔ 清单逐字段相等`, mismatches.join('；'))
    else compared++
  }
  report.expect(compared === fileIds.length, '插件头 ↔ 清单逐字段相等', `${compared}/${fileIds.length} 个插件一致`)

  // 跨端字段集：TS PluginMeta + PluginManifestEntry ↔ Swift PluginDescriptor 存储属性。
  const typesRel = ['runtime/src/types.ts', 'src/types.ts'].find(rel => readText(rel) !== null)
  const swiftRel = 'ios/Lingshu/Models/PluginDescriptor.swift'
  const typesSource = typesRel ? readText(typesRel) : null
  const swiftSource = readText(swiftRel)
  if (typesSource && swiftSource) {
    const metaFields = tsInterfaceFields(typesSource, 'PluginMeta')
    const entryFields = tsInterfaceFields(typesSource, 'PluginManifestEntry')
    const swiftFields = swiftDescriptorFields(swiftSource)
    if (!metaFields || !entryFields || !swiftFields) {
      report.fail('跨端字段集可抽取', '未能从 types.ts / PluginDescriptor.swift 抽出字段集')
    } else {
      const tsFields = new Set([...metaFields, ...entryFields])
      report.sameSet([...swiftFields], [...tsFields], 'TS 清单字段集 ↔ Swift PluginDescriptor')
    }
  } else {
    report.note('缺 types.ts 或 PluginDescriptor.swift（公开仓单端布局），跳过跨端字段集')
  }

  report.print()
  return report
}

// 允许直接跑：node scripts/contract-gates/manifest.mjs
if (process.argv[1] && process.argv[1].endsWith('manifest.mjs')) {
  const report = runManifestGate()
  process.exit(report.failed.length === 0 ? 0 : 1)
}
