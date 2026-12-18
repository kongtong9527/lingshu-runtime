import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  PLUGIN_CATEGORIES,
  PLUGIN_CONTENT_RATINGS,
  isValidPluginDate,
  parsePluginMeta,
  type PluginCategory,
  type PluginContentRating,
  type PluginManifestEntry,
} from './types.js'

/** 插件实现文件后缀；`<id>.plugin.js` 也是 `fileUrl` 缺省时的分发地址。 */
export const PLUGIN_FILE_SUFFIX = '.plugin.js'
export const MANIFEST_FILE_NAME = 'manifest.json'

/**
 * 已退役的插件头字段。出现即报错（而不是静默忽略）——两边各留一份是漂移的根源：
 * `lang` → `languages`、`nsfw` → `contentRating`、`file` → 清单的 `fileUrl`/派生文件名、
 * `capabilities` → 宿主运行时探测（插件头不再声明）。
 */
export const LEGACY_HEADER_FIELDS: Record<string, string> = {
  lang: '改用 languages（逗号分隔的 BCP-47 数组）',
  nsfw: '改用 contentRating（safe/suggestive/adult）',
  file: '删除（清单按 id 派生 <id>.plugin.js；外部地址写 manifest 的 fileUrl）',
  capabilities: '删除（宿主运行时探测导出函数，插件头不再声明）',
}

export interface BuildPluginManifestResult {
  plugins: PluginManifestEntry[]
  errors: string[]
}

function headerFields(code: string): Record<string, string> | null {
  const match = code.match(/\/\/ ==Plugin==\r?\n([\s\S]*?)\/\/ ==EndPlugin==/)
  if (!match) return null
  const out: Record<string, string> = {}
  for (const line of match[1].split('\n')) {
    const kv = line.match(/\/\/\s*(\w+):\s*(.+)/)
    if (kv) out[kv[1]] = kv[2].trim()
  }
  return out
}

function splitList(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function isHttpUrl(raw: string): boolean {
  if (!/^https?:\/\//i.test(raw)) return false
  try {
    new URL(raw)
    return true
  } catch {
    return false
  }
}

/** `fileUrl` 只允许绝对 http(s) 或相对 `.plugin.js` 路径（后者相对 manifest 目录）。 */
export function isPluginFileUrl(raw: string): boolean {
  if (isHttpUrl(raw)) return true
  if (raw.includes('://') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return false
  return raw.endsWith(PLUGIN_FILE_SUFFIX)
}

function validateHeaderFields(raw: Record<string, string>, at: string, errors: string[]): void {
  for (const [key, hint] of Object.entries(LEGACY_HEADER_FIELDS)) {
    if (raw[key] !== undefined) errors.push(`${at}: 插件头仍在使用旧字段 ${key} —— ${hint}`)
  }

  const updatedAt = raw['updatedAt']
  if (!updatedAt) {
    errors.push(`${at}: 插件头缺少 updatedAt（更新日期，形如 2026-12-17）`)
  } else if (!isValidPluginDate(updatedAt)) {
    errors.push(`${at}: updatedAt 必须是合法 YYYY-MM-DD 日期，实际「${updatedAt}」`)
  }

  const categories = splitList(raw['categories'])
  if (categories.length === 0) {
    errors.push(`${at}: 插件头缺少 categories（受控值：${PLUGIN_CATEGORIES.join('/')}）`)
  }
  for (const category of categories) {
    if (!(PLUGIN_CATEGORIES as readonly string[]).includes(category)) {
      errors.push(`${at}: categories 含未知值「${category}」（受控值：${PLUGIN_CATEGORIES.join('/')}）`)
    }
  }

  const languages = splitList(raw['languages'])
  if (languages.length === 0) {
    errors.push(`${at}: 插件头缺少 languages（BCP-47，如 zh-Hans / zh-Hant / en / ja / ko）`)
  }
  for (const language of languages) {
    if (!/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/.test(language)) {
      errors.push(`${at}: languages 含非法语言码「${language}」`)
    }
  }

  const rating = raw['contentRating']
  if (!rating) {
    errors.push(`${at}: 插件头缺少 contentRating（${PLUGIN_CONTENT_RATINGS.join('/')}）`)
  } else if (!(PLUGIN_CONTENT_RATINGS as readonly string[]).includes(rating)) {
    errors.push(`${at}: contentRating 非法「${rating}」（${PLUGIN_CONTENT_RATINGS.join('/')}）`)
  }

  const minRuntimeVersion = raw['minRuntimeVersion']
  if (!minRuntimeVersion) {
    errors.push(`${at}: 插件头缺少 minRuntimeVersion（运行时契约版本，如 1.6.0）`)
  } else if (!/^\d+\.\d+\.\d+$/.test(minRuntimeVersion)) {
    errors.push(`${at}: minRuntimeVersion 必须形如 1.6.0，实际「${minRuntimeVersion}」`)
  }

  const iconUrl = raw['iconUrl']
  if (iconUrl && !isHttpUrl(iconUrl)) {
    errors.push(`${at}: iconUrl 必须是绝对 http(s) URL，实际「${iconUrl}」`)
  }
}

function validateEntry(entry: PluginManifestEntry, at: string, errors: string[]): void {
  if (!entry.id) errors.push(`${at}: 缺少 id`)
  if (!entry.name) errors.push(`${at}: 缺少 name`)
  if (!entry.version) errors.push(`${at}: 缺少 version`)
  if (!entry.updatedAt || !isValidPluginDate(entry.updatedAt)) {
    errors.push(`${at}: manifest 条目缺少或含非法 updatedAt（需 YYYY-MM-DD）`)
  }
  if (!entry.description) errors.push(`${at}: 缺少 description（启动器行副标题/搜索都读它）`)
  if (!entry.categories?.length) errors.push(`${at}: manifest 条目缺少 categories`)
  if (!entry.languages?.length) errors.push(`${at}: manifest 条目缺少 languages`)
  if (!entry.contentRating) errors.push(`${at}: manifest 条目缺少 contentRating`)
  if (entry.fileUrl && !isPluginFileUrl(entry.fileUrl)) {
    errors.push(`${at}: fileUrl 必须是绝对 http(s) URL 或相对 .plugin.js 路径，实际「${entry.fileUrl}」`)
  }
}

/**
 * 从插件目录构建清单。**插件头是唯一事实源**；`fileUrl` 是唯一 manifest-only 字段，
 * 重新生成时按 id 从旧清单保留（插件头不声明分发地址）。
 */
export function buildPluginManifest(
  pluginsDir: string,
  previous?: { plugins?: PluginManifestEntry[] } | null
): BuildPluginManifestResult {
  const errors: string[] = []
  const files = readdirSync(pluginsDir)
    .filter(file => file.endsWith(PLUGIN_FILE_SUFFIX))
    .sort()
  const previousById = new Map((previous?.plugins ?? []).map(entry => [entry.id, entry]))
  const seen = new Set<string>()
  const plugins: PluginManifestEntry[] = []

  for (const file of files) {
    const at = file
    const source = readFileSync(join(pluginsDir, file), 'utf8')
    const raw = headerFields(source)
    if (!raw) {
      errors.push(`${at}: 缺少或无法解析 // ==Plugin== 元数据头`)
      continue
    }
    validateHeaderFields(raw, at, errors)

    const meta = parsePluginMeta(source)
    if (!meta) {
      errors.push(`${at}: 元数据头缺少 id/name/version`)
      continue
    }

    const idFromFile = file.slice(0, -PLUGIN_FILE_SUFFIX.length)
    if (meta.id && meta.id !== idFromFile) {
      errors.push(`${at}: id「${meta.id}」与文件名不一致（应为 ${idFromFile}）`)
    }
    if (meta.id) {
      if (seen.has(meta.id)) errors.push(`${at}: id「${meta.id}」重复`)
      seen.add(meta.id)
    }

    const entry: PluginManifestEntry = {
      id: meta.id,
      name: meta.name,
      version: meta.version,
      ...(meta.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      ...(meta.author ? { author: meta.author } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
      categories: (meta.categories ?? []) as PluginCategory[],
      ...(meta.tags?.length ? { tags: meta.tags } : {}),
      languages: meta.languages ?? [],
      contentRating: meta.contentRating as PluginContentRating | undefined,
      ...(meta.minRuntimeVersion ? { minRuntimeVersion: meta.minRuntimeVersion } : {}),
      ...(meta.iconUrl ? { iconUrl: meta.iconUrl } : {}),
    }
    // manifest-only 字段：按 id 保留旧值（插件头没有对应键，不能从插件头推导）。
    const preservedFileUrl = previousById.get(meta.id)?.fileUrl
    if (preservedFileUrl) {
      entry.fileUrl = preservedFileUrl
      // 相对 fileUrl 是相对 manifest 目录的本地路径，必须真实存在；绝对 URL 交给下载时校验。
      if (!isHttpUrl(preservedFileUrl) && !existsSync(join(pluginsDir, preservedFileUrl))) {
        errors.push(`${at}: fileUrl 指向的本地文件不存在：${preservedFileUrl}`)
      }
    }

    validateEntry(entry, at, errors)
    plugins.push(entry)
  }

  return { plugins, errors }
}

/** 确定性序列化：字段顺序与插件头一致，末尾换行（生成物统一）。 */
export function serializePluginManifest(plugins: PluginManifestEntry[]): string {
  return JSON.stringify({ plugins }, null, 2) + '\n'
}
