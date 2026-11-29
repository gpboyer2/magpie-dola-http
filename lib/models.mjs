/**
 * 豆包工作的模式与模型菜单。
 *
 * 菜单来自网页版首屏 SSR 的 `actionBarBriefList.modeSelectData`，内容是
 * mode_list → 每个 mode 的 model_list。我们要 `default_conversation_mode === 'office'`
 * 的那个（当前 mode_id=3、agent_mode=1），它才装着工作版的多模型。
 *
 * 字段含义（都是实测出来的）：
 *   model_item_key   真正发给上游的键，形如 person-kimi-k3-1-pro-261111
 *   name             展示名
 *   agent_mode       1 = 工作任务（会走 office 通道）
 *   item_id          请求里 option.need_deep_think 用
 *   model_extra_params.total_window_size  上下文窗口
 *   reasoning_effort_config.option_list   推理档位，可能是 3/4/5/6/7 或 3/8/5
 *   subscribe_config.need_upgrade          当前账号没订，跳过
 *   conversation_mode_list                 必须含 office
 *
 * 那份 SSR 数据由服务端 loader 取，网页里没有对应的前端接口（实测
 * `/alice/slot/action_bar_v3/brief_list` 只返回 entry_list 技能条，
 * `/alice/bot/...` 404）。所以这里内置一份基线，登录后仍会尝试在线刷新；
 * 在线拿不到就用基线，不会因为刷新失败而没有模型。
 */
import { ProviderError } from './errors.mjs'

/**
 * 从 tag_list 里取倍率。
 *
 * 豆包把倍率当标签返回：type 2 是纯倍率（"1.44x"），type 6 是「限时优惠 0.01x」
 * 这种带前缀的，两者都要认。type 6 且没有数字的（如「小额免费」）表示不计费。
 *
 * 倍率在服务端只是标签文案，没有独立字段，所以这里尽量放宽匹配：结尾的、中间的、
 * 带「倍」字的、全角数字的都认。文案格式变了也不至于把倍率丢掉。
 * @returns {{ rate?: number, free?: boolean, text: string }}
 */
export function readRate(tags) {
  const list = Array.isArray(tags) ? tags : []
  for (const tag of list) {
    // 全角数字、全角小数点、全角 x 先归一，其余按原文匹配
    const text = String(tag?.text ?? '')
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/．/g, '.')
      .replace(/[ｘＸ]/g, 'x')
      .trim()
    if (!text) continue
    const rate = rateFromText(text)
    if (rate !== undefined) return { rate, free: rate === 0, text }
    if (/免费/.test(text)) return { free: true, text }
  }
  return { text: '' }
}

/** 从一段文案里读倍率，读不到返回 undefined */
function rateFromText(text) {
  // 「0.47x」「1.44X」「0.80×」「0.47 倍」「0.47x起」都算；前面可以带任意前缀
  const patterns = [
    /(\d+(?:\.\d+)?)\s*[xX×]/,
    /(\d+(?:\.\d+)?)\s*倍/,
  ]
  for (const re of patterns) {
    const match = text.match(re)
    if (!match) continue
    const rate = Number(match[1])
    if (Number.isFinite(rate)) return rate
  }
  return undefined
}

/** magpie 的 cost 结构。
 *
 * cost 的语义是「每百万 token 的价格」，豆包给的是相对订阅的扣费倍率，两者量纲
 * 不同，不能直接填 input/output——填了就是编造价格。所以一律填 0，倍率单独放在
 * 模型的 rate 字段里，界面会把它渲染成徽章。
 * 注意 cache 是嵌套对象，社区插件都这么写。
 */
function costOf() {
  return { input: 0, output: 0, cache: { read: 0, write: 0 } }
}

/** 上游档位 → magpie 的推理档位名。8 是「自动」那一档 */
export const EFFORT_NAMES = { 3: 'low', 4: 'medium', 5: 'high', 6: 'xhigh', 7: 'max', 8: 'auto' }

// 模型 id 不加任何前缀，就用 `qwen4-max` 这种裸名字。
//
// 两个原因：
//
// 1. 显示。magpie 会拼成 `<provider>/<model>`，provider 已经叫 doubao，
//    再加前缀就成了 `doubao/doubao-qwen4-max`，列表又窄，只剩前几个字符可看。
//
// 2. **id 一旦变了，旧记录会永久留在用户的模型列表里。** magpie 的
//    providers-state.json 用 `chosen` 记用户勾选过的 id，只增不删；模型换了名字，
//    它不认识新 id，就把旧的当成「另一个模型」继续列出来，还挂在 `merge` 别名下。
//    这个插件先后用过 `doubao-qwen4-max` / `qwen-4-max` / `qwen4-max` 三种写法，
//    用户那边就叠出三份重复条目，还都没有倍率（旧的已经不在上游列表里了）。
//    清理只能由用户手改 providers-state.json，插件这边帮不上。
//
// 所以：**这里的映射规则不要轻易改动。** 改一次，所有已装用户的列表就脏一次。
// `slugify` 出来的名字要跟上游模型名保持稳定对应，别为了让名字好看而调整。
const ID_PREFIX = ''

/**
 * 基线菜单：2026-11 实测自真实账号的 office 模式。
 * need_upgrade 的条目保留在基线里但解析时跳过，账号升级后自动可用。
 */
export const FALLBACK_MENU = {
  modeId: '3',
  agentMode: 1,
  models: [
    { key: '9', name: '自动', itemId: 9, agentMode: 1, window: 256000, defaultMode: '3', levels: [3, 8, 5], defaultLevel: 8, needUpgrade: false, tag: '小额免费' },
    { key: 'seed-lite-7b', name: '豆包 2.1 Lite', itemId: 10001, agentMode: 1, window: 256000, defaultMode: '3', levels: [3, 4, 5], defaultLevel: 5, needUpgrade: false, tag: '限时优惠 0.01x' },
    { key: '5', name: '豆包 2.1 Pro', itemId: 5, agentMode: 1, window: 256000, defaultMode: '3', levels: [3, 4, 5], defaultLevel: 5, needUpgrade: true, tag: '0.65x' },
    { key: 'person-deepseek-v4-1-flash-261017', name: 'DeepSeek V4.1 Flash', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 4, 5, 6, 7], defaultLevel: 5, needUpgrade: false, tag: '限时优惠 0.01x' },
    { key: 'person-kimi-k3-1-pro-261111', name: 'Kimi K3.1 Pro', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 4, 5, 6, 7], defaultLevel: 5, needUpgrade: false, tag: '0.95x' },
    { key: 'person-kimi-k3-1-pro-highspeed-261111', name: 'Kimi K3.1 Pro 高速', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 4, 5, 6, 7], defaultLevel: 5, needUpgrade: false, tag: '1.44x' },
    { key: 'person-kimi-k3-261111', name: 'Kimi K3', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 4, 5, 6, 7], defaultLevel: 5, needUpgrade: false, tag: '1.48x' },
    { key: 'person-glm-5-3-261111', name: 'GLM 5.3', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 5, 7], defaultLevel: 5, needUpgrade: false, tag: '0.80x' },
    { key: 'person-glm-5-3-flash-261111', name: 'GLM 5.3 Flash', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 5, 7], defaultLevel: 5, needUpgrade: false, tag: '0.08x' },
    { key: 'person-deepseek-v4-pro-ga-260813', name: 'DeepSeek V4 Pro', itemId: 10001, agentMode: 1, window: 300000, defaultMode: '3', levels: [3, 4, 5, 6, 7], defaultLevel: 5, needUpgrade: false, tag: '0.46x' },
  ],
}

/**
 * 稳定的模型 id。
 *
 * 这套 id 是**写死对照表**，不从上游 key 推导。原因见 ID_PREFIX 上面那段：
 * 上游的 key 写法不固定（`person-qwen4-max` 和 `person-qwen3-8-max` 一个不带连字符
 * 一个带，`person-glm-5-4` 和 `person-deepseek-v4-1-flash-261017` 一个有日期后缀
 * 一个没有）。之前 slugify 直接照抄 key，上游一改写法我们 id 就跟着变，
 * 用户的模型列表里就多出一份重复条目，还查不出原因。
 *
 * 表里没出现的新模型才走 slugify 兜底——新模型第一次出现时 id 是什么，
 * 以后就一直是什么，别再去动它。
 */
const STABLE_IDS = {
  'person-qwen4-max': 'qwen4-max',
  // 上游早先的写法，带连字符。历史上已经有一批用户拿到过这个 id，
  // 留着它，将来上游再改回这种写法也不会换 id。
  'person-qwen-4-max': 'qwen4-max',
  'person-qwen3-8-max': 'qwen3-8-max',
  'person-qwen-3.8-max': 'qwen3-8-max',
  'person-qwen3-8-flash': 'qwen3-8-flash',
  'person-qwen-3.8-flash': 'qwen3-8-flash',
  'person-mimo-v2-6-pro': 'mimo-v2-6-pro',
  'person-mimo-v2.6-pro': 'mimo-v2-6-pro',
  'person-mimo-v2-6-flash': 'mimo-v2-6-flash',
  'person-mimo-v2.6-flash': 'mimo-v2-6-flash',
  'person-glm-5-4': 'glm-5-4',
  'person-glm-5.4': 'glm-5-4',
  'person-glm-5-3': 'glm-5-3',
  'person-glm-5.3': 'glm-5-3',
  'person-glm-5-3-flash': 'glm-5-3-flash',
  'person-glm-5.3-flash': 'glm-5-3-flash',
  'person-kimi-k3': 'kimi-k3',
  'person-kimi-k3-1-pro': 'kimi-k3-1-pro',
  'person-kimi-k3.1-pro': 'kimi-k3-1-pro',
  'person-kimi-k3-1-pro-highspeed': 'kimi-k3-1-pro-highspeed',
  'person-deepseek-v4-pro-ga': 'deepseek-v4-pro-ga',
  'person-deepseek-v4-pro': 'deepseek-v4-pro',
  'person-deepseek-v4-1-flash': 'deepseek-v4-1-flash',
  'person-deepseek-v4.1-flash': 'deepseek-v4-1-flash',
}

function slugify(name, key) {
  // 纯数字键（9 / 5 / 0 / 3）没有语义，优先用别名，别名缺失才用名字派生
  if (/^\d+$/.test(String(key))) {
    const ALIAS = { 0: 'fast', 3: 'expert', 5: 'pro', 9: 'auto' }
    if (ALIAS[Number(key)]) return ALIAS[Number(key)]
    const fromName = String(name)
      .replace(/[^a-zA-Z0-9.]+/g, '-')
      .toLowerCase()
      .replace(/^-+|-+$/g, '')
    return /[a-z]/.test(fromName) ? fromName : `mode-${key}`
  }
  // 先查稳定表：去掉日期后缀再查一遍，上游加/去日期后缀不影响结果
  const bare = String(key).replace(/-(261017|261111|260813|261010|\d{6})$/, '')
  if (STABLE_IDS[bare]) return STABLE_IDS[bare]
  if (STABLE_IDS[key]) return STABLE_IDS[key]

  const fromKey = String(key)
    .replace(/^person-/, '')
    .replace(/-(261017|261111|260813|261010|\d{6})$/, '')
  const base = /^[a-z0-9-]+$/i.test(fromKey) ? fromKey : String(name)
  return base.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '')
}

/** 把一条模型配置变成内部结构 */
function toEntry(item, modeId, modeAgentMode) {
  // 在线结构是 subscribe_config.need_upgrade，基线是扁平 needUpgrade
  if (item.subscribe_config?.need_upgrade || item.needUpgrade) return undefined
  const key = String(item.model_item_key ?? item.key ?? '')
  if (!key) return undefined
  const modesList = Array.isArray(item.conversation_mode_list)
    ? item.conversation_mode_list
    : (Array.isArray(item.modes) ? item.modes : [])
  if (modesList.length && !modesList.includes('office')) return undefined

  const name = String(item.name ?? key)
  const id = ID_PREFIX + slugify(name, key)
  const levels = {}
  // 在线结构是 option_list，基线是 levels 数组
  const rawLevels = Array.isArray(item.reasoning_effort_config?.option_list)
    ? item.reasoning_effort_config.option_list.map((o) => o.level)
    : (item.levels ?? [])
  for (const level of rawLevels) {
    const effort = EFFORT_NAMES[level]
    if (effort && !(effort in levels)) levels[effort] = level
  }
  const rawDefault = item.reasoning_effort_config?.default_level ?? item.defaultLevel
  const defaultEffort = EFFORT_NAMES[rawDefault]
  const window = Number(item.model_extra_params?.total_window_size ?? item.window ?? 0)
  const extra = item.model_extra_params ?? {}
  // 基线没写 extra_params 时，按在线结构补出最小可用的那份
  if (!extra.total_window_size && window) extra.total_window_size = String(window)
  if (!extra.memory_profile) extra.memory_profile = window >= 300000 ? '300k_230' : '256k'

  const tag = item.tag_list?.[0]?.text ?? item.tag ?? ''
  const rate = readRate(item.tag_list ?? (tag ? [{ text: tag }] : []))

  return [id, {
    id, name, key,
    itemId: Number(item.item_id ?? item.itemId ?? 0),
    modeId: String(modeId ?? ''),
    agentMode: Number(item.agent_mode ?? item.agentMode ?? modeAgentMode ?? 1),
    extraParams: extra,
    levels,
    defaultEffort: defaultEffort && levels[defaultEffort] ? defaultEffort : Object.keys(levels)[0],
    context: Number.isSafeInteger(window) && window > 0 ? window : 0,
    tag,
    // 倍率与免费标记：豆包按订阅额度扣费，这个倍率决定同一积分能跑多少量
    rate: rate.rate,
    free: rate.free === true,
    rateText: rate.text,
  }]
}

/** 从在线响应解析；格式不符返回 null，不抛错，交给基线兜底 */
export function parseModels(payload) {
  const data = payload?.data ?? payload
  const conf = data?.modeSelectData?.menuConfV2 ?? data?.menuConfV2
  const modes = conf?.mode_list?.item_list
  if (!Array.isArray(modes) || !modes.length) return null

  const workMode = modes.find((m) => m.default_conversation_mode === 'office' && m.model_list?.item_list?.length)
  if (!workMode) return null

  const catalog = new Map()
  for (const item of workMode.model_list.item_list) {
    const entry = toEntry(item, workMode.mode_id, workMode.agent_mode)
    if (entry && !catalog.has(entry[0])) catalog.set(entry[0], entry[1])
  }
  return catalog.size ? catalog : null
}

/**
 * 从 /chat 的 SSR HTML 里取模型菜单。
 *
 * 思路来自 @GuiXunTaiYi（PR #6）：`brief_list` 拿不到完整菜单时改为解析页面 SSR。
 * 采纳的是这个方向，实现另写——他把解析结果直接当作模型表，那会让只有两三档的
 * 账号（飞书登录的）模型变少；这里只负责解析，由调用方和基线取并集（见 session.mjs）。
 * 括号配对处理和「页面里可能有多处 modeSelectData」这两点参考了他的实现。
 *
 * 前端接口 `/alice/slot/action_bar_v3/brief_list` 只返回 entry_list（底部工具条），
 * 完整的 office 菜单由服务端内联进页面。页面里可能有多处 "modeSelectData"，
 * 逐个取出平衡的 JSON 对象，能解析出 office 模式就用。
 *
 * 注意这份数据按账号类型给：订阅账号能拿到 Qwen 那几档，飞书账号只有自动和 2.1 Lite
 * （飞书没有 office 的 model_list）。所以调用方要拿它和基线做并集，不能直接覆盖。
 */
export function parseSsrModels(html) {
  if (typeof html !== 'string' || !html) return null
  const KEY = '"modeSelectData"'
  for (let at = 0; ;) {
    const found = html.indexOf(KEY, at)
    if (found < 0) return null
    at = found + KEY.length
    let i = at
    while (i < html.length && /\s/u.test(html[i])) i++
    if (html[i] !== ':') continue
    i++
    while (i < html.length && /\s/u.test(html[i])) i++
    if (html[i] !== '{') continue
    const end = endOfJsonObject(html, i)
    if (end < 0) continue
    let data
    try { data = JSON.parse(html.slice(i, end)) } catch { continue }
    const catalog = parseModels({ modeSelectData: data })
    if (catalog) return catalog
  }
}

/** JSON 对象的结束位置；字符串里的花括号不算。 */
function endOfJsonObject(source, start) {
  let depth = 0
  let quoted = false
  let escaped = false
  for (let i = start; i < source.length; i++) {
    const c = source[i]
    if (escaped) { escaped = false; continue }
    if (quoted && c === '\\') { escaped = true; continue }
    if (c === '"') { quoted = !quoted; continue }
    if (quoted) continue
    if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  return -1
}

/** 基线菜单 */
export function fallbackModels() {
  const catalog = new Map()
  for (const item of FALLBACK_MENU.models) {
    const entry = toEntry(item, FALLBACK_MENU.modeId, FALLBACK_MENU.agentMode)
    if (entry && !catalog.has(entry[0])) catalog.set(entry[0], entry[1])
  }
  return catalog
}

export function selectModel(catalog, request) {
  const model = catalog.get(request.model)
    // 兼容旧 id：0.4.9 之前所有模型都带 `doubao-` 前缀（`doubao-qwen4-max`），
    // 现在去掉了（`qwen4-max`）。magpie 的 providers-state 里存的是旧选择，
    // 升级后如果不对上就会报「没有这个模型」，用户得重新勾一遍。
    // 这里退一步再试一次去掉前缀的名字，老配置就能无缝继续用。
    ?? catalog.get(String(request.model).replace(/^doubao-/, ''))
  if (!model) {
    throw new ProviderError(`当前账号没有模型 ${request.model}，请重新获取模型列表。`, 404, 'unknown_model')
  }
  const effort = request.reasoning_effort ?? model.defaultEffort
  if (effort && !(effort in model.levels)) {
    throw new ProviderError(
      `模型 ${model.name} 不支持推理强度 ${effort}（可选：${Object.keys(model.levels).join(' / ')}）。`,
      400, 'invalid_reasoning_effort',
    )
  }
  return { ...model, effort, level: model.levels[effort] }
}

/** 供应商声明。models 故意不写，交给 config 钩子补齐占位模型。 */
export function buildProvider(providerId = 'doubao') {
  return {
    name: 'Dola Work',
    icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAACtdUlEQVR4nO29B5gc13Umeqqq40QMciASSZAgRYIixaRESaZEBVvZ8nrlIK1keyXbb+1d+zl77XVcW37rLDlJn+21bDkoy4oUaYlizgkECZDIYTADTJ6eDlX1vv+cc6tv36nqGZCYwQzYl4Kmu7rSrbon/ScRdUZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndEZndMY5HB69eIeXsS1+kT+X833E89z2ohjei3Cu3hzb7N86zOD8GLHzTt3t9uf4xcQccnT+Di/lr0v8c+0z1/njF/C9M87NiDOIPW7zm73PeTXONwaQRdBZ/yjt+8DAQMIEoih6MWlJ59Xwfb+FYEdGRuI2xB6lfLf3PS8ZgfciIXrf/jswMOD39vb6XV1dfqlU8kHkk5OTNDU1RYODg2kvvDOWv+rPf9etW+d1d3dTT08PM4iZmZloeno6mpiYiEZGRiKLEdhMIe2fe41lOZY7A0gjej/lr3/BBRfkVq9eHYyNjfn79+/Hi20QUV1fsqfaUJ6ICuvXr89v3bq10LVihV84a7daw6lpqY04jvkZep4X4x7jOH8G393jn+/3KnleKflufjsb3zFGR0ejgwcP1k6cOFHXF1HX9x/r+sB7z1144YVeX19fPDw8HB45ciQkotBiBC5zOC8YwXJkAGl2fAux20S/cuXK3GOPPUbWi/cHBgZW/Mqv/Mqma665ZtvGjRsv7uvr21wulzcGQbAql8v1+b5f8jwP/wKzYJsjDRe0t7lCh+bYPt9xpsc/n+u9kLm9kKV0psef8dwacRzNRFE802g0xsMwPFWpVI6Nj48fPnbs2L6HHnrowC//8m8dnZkZGVOiZ0Gwa9cuOn36dOPIkSMNiwHYTGHZM4LlxgBc290l/KC/vz9Ys2ZN/vjx497U1JQh+t5PfOITO17+8pffsG7duuu7u7t3BbnctsD3i+d4Pp2xBEYYhtV6vX6wUqk8Ojg4eN/dd9997wc+8IG9RDQBzaC7u7u0YcOGaGhoqD42NhZajCBKYQbLihF4y1zVZ6LH3/7+/tzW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',
    npm: '@ai-sdk/openai-compatible',
    api: 'https://www.dola.com/v1',
  }
}

/** 未登录时的占位模型：让供应商那一行可见，登录后由 provider.models 覆盖 */
export function buildModels() {
  return {
    'doubao-auto': {
      name: '自动',
      context: 256_000,
      limit: { context: 256_000, output: 0 },
      tool_call: true,
      reasoning: true,
    },
  }
}

/** 转成 magpie 的 Model 形状 */
export function magpieModels(catalog, providerId = 'doubao') {
  return Object.fromEntries([...catalog].map(([id, model]) => {
    const context = model.context || 256_000
    const entry = {
      id,
      providerID: providerId,
      // 名字只放模型本名，倍率交给 magpie 用 rate 字段渲染成徽章
      name: model.name,
      api: { id, url: 'https://www.dola.com/v1', npm: '@ai-sdk/openai-compatible' },
      status: 'active',
      headers: {},
      options: {},
      // 豆包按订阅额度扣费，没有每百万 token 的单价，所以 cost 一律填 0。
      // 注意 cache 是嵌套对象，community 插件都是这么写的。
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      // 上下文：limit.context 是 OpenCode v1 的字段，社区插件都用这个
      limit: { context, output: 0 },
      capabilities: {
        temperature: false,
        reasoning: Object.keys(model.levels).length > 0,
        // 图片输入已经打通（见 lib/image.mjs 顶部说明的四步上传）。
        // 真正决定 magpie 认不认图片能力的是下面 input.image 这个布尔值：
        // host.js 里 image = !!capabilities.input.image、
        // imageSaid = typeof capabilities.input.image === "boolean"，
        // 两者都为真，magpie 才会往各个下游 agent 写 vision / modalities。
        // attachment 是 OpenCode v1 的旧字段（新版已弃用），留着照顾老客户端。
        attachment: true,
        toolcall: true,
        input: { text: true, image: true, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
        interleaved: false,
      },
      release_date: '',
      variants: Object.fromEntries(Object.keys(model.levels).map((effort) => [effort, { reasoningEffort: effort }])),
    }
    // magpie 自己的字段：一次请求消耗的倍数，界面会渲染成「0.01x」那种徽章。
    // 免费档用 0 表示不计费。
    if (model.free) entry.rate = 0
    else if (Number.isFinite(model.rate)) entry.rate = model.rate
    return [id, entry]
  }))
}

export const _internal = { slugify, toEntry }
