/**
 * dafy-whale-theme —— 客户端半。
 *
 * 由 DSH 客户端 ModuleLoader 加载（构建产物为 lib/client.cjs）。
 * 职责：
 *  1. 注册主题 token（海洋蓝，可调主色）
 *  2. 注册 5 个插槽：鱼群 / 每日鱼语 / chip / 品牌标记 / 品牌文字
 *  3. 注册「设置 → 海洋主题」面板，配置即时生效并持久化
 *
 * 配置读写走官方 configForms（DSH 0.1.7）；改动**即时生效**（无草稿层）。
 */

import * as React from 'react'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  BASE_TOKENS,
  COLOR_SCHEMES,
  COLOR_SCHEME_LABELS,
  DEFAULTS,
  TOKEN_GROUPS,
  RANGES,
  ENTRY_ID,
  bubbleSpecs,
  buildFish,
  deriveTokens,
  isHexColor,
  normalizeConfig,
  toCssVars,
  type ColorScheme,
  type FishAsset,
  type WatermarkAsset,
  type WhaleConfig,
} from './config.js'
import { FISH_LOGO_PATH, FISH_LOGO_VIEWBOX } from './logo-path.js'

// ---------------------------------------------------------------------------
// DSH 客户端运行时接口（只声明本插件实际用到的成员）
// ---------------------------------------------------------------------------
//
// 为什么不用官方的 `SlotMap` 契约：**DSH 并没有把 `ctx.slots` 类型化**——
// 在所有 DSH 类型包里都搜不到 `slots: XxxService` 这样的服务声明，
// 官方自己的客户端插件也全是 JS 直接调 `ctx.slots.inject`。
// 既然拿不到官方的 `ctx.slots` 类型，这里就只声明所需的最小类型面；
// 插槽注册的正确性改由**运行时测试**兜底（见 test/client.test.mjs：
// 注册名字、id、order、成对注册、组件可渲染性、32 个字段全覆盖）。
// 同理，那 8 个只提供 SlotMap 声明合并的类型包已从 devDependencies 移除——
// 装了也参与不了检查，留着只是僵尸依赖。

/** 一个主题 token 的亮/暗取值。 */
interface TokenModes {
  light: string
  dark: string
}

interface ThemeService {
  /** 叠加一层 token 覆盖。source 会被 DSH 强制替换为包 id，同包重复调用互相替换。 */
  overrideTokens(source: string, tokens: Record<string, TokenModes>): () => void
}

interface SlotsService {
  inject(name: string, setup: () => unknown): unknown
  register(options: Record<string, unknown>, component: unknown): unknown
}

interface ClientContext {
  effect(fn: () => void | (() => void), label?: string): void
  slots: SlotsService
  theme: ThemeService
  /**
   * DSH 0.1.7 的配置服务。旧名 `settingsScope` 及其 `bind({ namespace })`
   * 均已移除，改为 `get(entryId)` —— 参数是**插件条目 id**，
   * 不再是我们自定义的命名空间字符串。
   */
  configForms: {
    get<T>(entryId: string): ConfigForm<T>
  }
}

export const inject = ['slots', 'theme', 'configForms']

// ---------------------------------------------------------------------------
// 配置 store：单一真源，组件经 useSyncExternalStore 订阅
// ---------------------------------------------------------------------------

let current: WhaleConfig = { ...DEFAULTS }
const listeners = new Set<() => void>()

function getConfig(): WhaleConfig {
  return current
}

function subscribeConfig(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(next: WhaleConfig): void {
  current = next
  for (const listener of listeners) listener()
}

function useConfig(): WhaleConfig {
  return React.useSyncExternalStore(subscribeConfig, getConfig, getConfig)
}

/** 配置表句柄（apply 时取得）。 */
let scope: ConfigForm<WhaleConfig> | undefined
/** 客户端上下文（供样式/令牌应用使用）。 */
let clientCtx: ClientContext | undefined

/**
 * 持久化节流。
 *
 * 拖动滑杆时 onChange 会按输入事件触发（一秒可达上百次），每次都走
 * `configForms.set()` 就是一次宿主 RPC —— 这正是面板"卡"的主因。
 *
 * 策略是**按字段合并**：
 *   · 某字段的第一次改动立即写入（单次点击/单次输入没有任何延迟）；
 *   · 同一字段在 {@link WRITE_COALESCE_MS} 内的后续改动只更新待写值并重置
 *     定时器，最后一次停顿后补写一次。
 * 于是拖一次滑杆 = 2 次 RPC（首帧 + 收尾），而不是数百次；不同字段互不影响。
 */
const WRITE_COALESCE_MS = 120

interface DeferredWrite {
  /** 待写入的最新值。 */
  value: unknown
  /** 已经真正写下去的值；与 value 相同就不必补写。 */
  written: unknown
  timer: ReturnType<typeof setTimeout> | undefined
}

const deferredWrites = new Map<keyof WhaleConfig, DeferredWrite>()

/**
 * 最近一次本地改配置的时间。
 *
 * 宿主在每次 `set()` 之后会把配置整表回显（通过 subscribe）。回显往返有延迟，
 * 顺序也不保证：拖动一开始写下去的值，可能在拖动结束、合并写已落盘之后才回来。
 * 那时若照单全收，滑杆就会被"旧值"拽回去 —— 这正是"松手后滑块自己动"的原因。
 *
 * 所以本地改动之后的一小段窗口内，一律不采信宿主的整表回显。
 */
const ECHO_SILENCE_MS = 1500
let lastLocalChangeAt = 0

function flushDeferredWrite(field: keyof WhaleConfig): void {
  const entry = deferredWrites.get(field)
  if (entry === undefined) return
  deferredWrites.delete(field)
  if (entry.timer !== undefined) clearTimeout(entry.timer)
  if (entry.value === entry.written) return
  void scope?.set(field, entry.value as never)
}

/** 立即写出所有待写字段（面板卸载 / 页面关闭时调用，避免丢掉最后一次拖动）。 */
function flushAllWrites(): void {
  for (const field of [...deferredWrites.keys()]) flushDeferredWrite(field)
}

function writeField<K extends keyof WhaleConfig>(field: K, value: WhaleConfig[K]): void {
  const entry = deferredWrites.get(field)
  if (entry === undefined) {
    // 首帧直写，保证单次交互立刻落盘
    void scope?.set(field, value)
    deferredWrites.set(field, { value, written: value, timer: undefined })
    return
  }
  entry.value = value
  if (entry.timer !== undefined) clearTimeout(entry.timer)
  entry.timer = setTimeout(() => flushDeferredWrite(field), WRITE_COALESCE_MS)
}

/**
 * 拖动中的「实时窗口」。
 *
 * 滑杆拖动时 onChange 会按输入事件连续触发。每次都 `publish` 会让整个面板
 * （8 张卡片 / 30+ 行控件）重渲染，这才是手感发涩的主因 —— 持久化节流只解决了
 * RPC，没解决渲染。
 *
 * 这里按字段开窗：窗口内**第一次**改动立刻 publish（单次点击、键盘步进零延迟），
 * 之后的连续改动只更新本地配置 + 写 CSS 变量（便宜），窗口结束后再统一广播一次，
 * 让读配置的浮层（鱼群、鱼语）跟上。
 */
const LIVE_WINDOW_MS = 90
const liveWindows = new Map<keyof WhaleConfig, ReturnType<typeof setTimeout>>()

/** 写回一个字段：本地立即生效 + 合并后的异步持久化。 */
function setField<K extends keyof WhaleConfig>(field: K, value: WhaleConfig[K], live = false): void {
  const next = normalizeConfig({ ...current, [field]: value })
  current = next
  lastLocalChangeAt = Date.now()
  writeField(field, next[field])

  // 离散控件（开关、输入框、下拉）：立刻生效并广播，零延迟。
  // ⚠️ 这里必须走 applyTheme 而不是 applyCssVars —— 后者只写 --dafy-* 变量，
  // 不推送主题 token。色系（colorScheme）和自定义色板改的都是 token，漏掉这一步
  // 就会出现"下拉选了没反应 / 切不回海洋"的现象。
  if (!live) {
    applyTheme(next)
    publish(next)
    return
  }

  // 连续控件（滑杆）：拖动中**不碰 :root 上的 CSS 变量**。
  // 改 :root 的自定义属性会让整篇文档重算样式，在长会话里一次就是几十毫秒，
  // 拖起来连数字都跟不上手。拖动期间只更新滑杆自己的 DOM（数字与填充），
  // 停手 LIVE_WINDOW_MS（90ms）后一次性把变量和配置广播出去。
  const pending = liveWindows.get(field)
  if (pending !== undefined) clearTimeout(pending)
  liveWindows.set(field, setTimeout(() => {
    liveWindows.delete(field)
    applyTheme(current)
    publish(current)
  }, LIVE_WINDOW_MS))
}

/** 恢复全部默认值。 */
function resetAll(): void {
  const next = normalizeConfig(DEFAULTS)
  lastLocalChangeAt = Date.now()
  publish(next)
  applyTheme(next)
  for (const field of [...deferredWrites.keys()]) {
    const entry = deferredWrites.get(field)
    if (entry?.timer !== undefined) clearTimeout(entry.timer)
  }
  deferredWrites.clear()
  for (const field of Object.keys(DEFAULTS) as (keyof WhaleConfig)[]) {
    void scope?.set(field, next[field])
  }
}

// ---------------------------------------------------------------------------
// 主题应用
// ---------------------------------------------------------------------------

let themeTimer: ReturnType<typeof setTimeout> | undefined
let themeAppliedOnce = false

/**
 * 把配置应用到界面。
 *
 * CSS 变量立即写（滑杆拖动时逐帧跟手）；token 覆盖分两种情况：
 *   - **首次**立即生效——否则页面加载时先用默认配色闪一下再变蓝；
 *   - 之后 200ms 防抖——DSH 每次 `overrideTokens` 调用都会在 fiber 上登记一个
 *     effect，逐帧调用会累积大量无效 effect。
 */
/**
 * 写 CSS 变量。
 *
 * ⚠️ 在 :root 上改自定义属性会让**整篇文档**重算样式（自定义属性会继承到每个
 * 元素）。这个会话 DOM 很大（几十轮消息 + 浮层 + 鱼群），一次重算几十毫秒 ——
 * 滑杆"卡卡的"根因就在这里，而不是 RPC。
 *
 * 因此：滑杆拖动期间根本不调用本函数（由 setField 的 live 分支在停手后统一应用），
 * 这里只服务开关/输入框这类离散改动，并仍然做两件事：
 *   1. 只写真正变了的项（逐项对比上次写入的值）；
 *   2. 连点开关时把写入合并到 60ms 一次。
 */
const VARS_THROTTLE_MS = 60
const appliedVars = new Map<string, string>()
let appliedGlass: string | undefined
let pendingVars: Record<string, string> | null = null
let pendingGlass: string | undefined
let varsTimer: ReturnType<typeof setTimeout> | undefined

function applyCssVars(cfg: WhaleConfig): void {
  if (typeof document === 'undefined') return
  pendingVars = toCssVars(cfg)
  pendingGlass = cfg.glassEnabled ? 'on' : 'off'
  if (varsTimer !== undefined) return
  varsTimer = setTimeout(flushCssVars, VARS_THROTTLE_MS)
}

function flushCssVars(): void {
  varsTimer = undefined
  const vars = pendingVars
  const glass = pendingGlass
  pendingVars = null
  pendingGlass = undefined
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (vars !== null) {
    for (const [name, value] of Object.entries(vars)) {
      if (appliedVars.get(name) === value) continue
      root.style.setProperty(name, value)
      appliedVars.set(name, value)
    }
  }
  // 玻璃开关挂在 <html> 上，由 CSS 的 [data-dafy-glass='on'] 消费。
  if (glass !== undefined && appliedGlass !== glass) {
    root.dataset.dafyGlass = glass
    appliedGlass = glass
  }
}

function applyTheme(cfg: WhaleConfig): void {
  applyCssVars(cfg)

  const pushTokens = (): void => {
    if (clientCtx === undefined) return
    clientCtx.theme.overrideTokens('dafy', deriveTokens(cfg.primaryLight, cfg.primaryDark, cfg.colorScheme))
  }

  if (!themeAppliedOnce) {
    themeAppliedOnce = true
    pushTokens()
    return
  }
  if (themeTimer !== undefined) clearTimeout(themeTimer)
  themeTimer = setTimeout(pushTokens, 200)
}

// ---------------------------------------------------------------------------
// 样式
// ---------------------------------------------------------------------------

const LOGO_MARK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${FISH_LOGO_VIEWBOX}"><path fill="black" d="${FISH_LOGO_PATH}"/></svg>`,
)}") center / contain no-repeat`

const CSS = `
.dafy-school { position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 0; }
/* 海面光晕：三层深浅都从品牌色派生，换主色时整体跟着走。
   以前这里是硬编码的蓝/青/绿，主色换成暖色后仍浮着一层冷色光晕，很割裂。 */
.dafy-wash {
  position: absolute; inset: 0;
  background:
    radial-gradient(1100px 620px at 88% -8%, color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent), transparent 62%),
    radial-gradient(900px 560px at -6% 108%, color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, white) 26%, transparent), transparent 58%),
    radial-gradient(520px 340px at 50% 46%, color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, black) 16%, transparent), transparent 70%);
  mix-blend-mode: soft-light;
  opacity: var(--dafy-wash-strength, 1);
}
.dafy-watermark {
  position: absolute; right: -3vw; bottom: -8vh;
  height: calc(74vh * var(--dafy-scale, 1)); width: auto;
  opacity: var(--dafy-watermark-opacity, .1); pointer-events: none;
}
.dafy-bubble-p {
  position: absolute; bottom: -30px; border-radius: 50%;
  background: radial-gradient(circle at 32% 30%, rgba(255,255,255,.9), rgba(120,190,255,.15) 72%);
  border: 1px solid rgba(110,180,255,.45);
  animation: dafy-rise linear infinite;
}
@keyframes dafy-rise {
  0% { transform: translateY(0); opacity: 0; }
  8% { opacity: .5; }
  90% { opacity: .3; }
  100% { transform: translateY(-108vh); opacity: 0; }
}
.dafy-fish { position: absolute; left: 0; transform: translateX(-24vw); animation: dafy-swim linear infinite; pointer-events: none; }
.dafy-fish-rev { animation-direction: reverse; }
.dafy-fish-big { filter: drop-shadow(0 10px 26px rgba(20,80,180,.35)); }
@keyframes dafy-swim {
  from { transform: translateX(-24vw); }
  to { transform: translateX(112vw); }
}
@keyframes dafy-pop { from { transform: translateY(8px) scale(.9); opacity: 0; } }
/* ---- 右栏 / 底部面板底色 ----
   左侧抽屉用 --dsw-specific-sidebar-fill，右侧栏和底部面板各有一套自己的表面，
   所以同一屏左边偏蓝、其余偏白。这里把它们都铺成同一个 token，换主色时一起走。
   钩子全部是 DSH / dsh-better-sidebar 暴露的 data 属性，不是 CSS module 哈希。 */
[data-sidebar-right-panel][data-sidebar-right-open='true'],
[data-sidebar-right-panel][data-sidebar-right-open='true'] [data-dockkit-surface],
[data-sidebar-right-panel][data-sidebar-right-open='true'] [data-sidebar-surface] {
  background: var(--dsw-specific-sidebar-fill);
}

/* 底部面板由 dsh-better-sidebar 渲染，position:absolute 贴在视口底部（不在
   [data-shell-bottom] 里）；窗格 .pane 又用自己的 bg-base 盖住面板，所以两层都铺。
   前面加 body 是为了压过它自己的类规则（同权重时顺序不保证）。 */
body [data-dsh-bottom-panel],
body [data-dsh-bottom-panel] [data-dsh-pane],
body [data-dsh-bottom-panel] [data-dockkit-surface] {
  background: var(--dsw-specific-sidebar-fill);
}

/* 设置面板打开时冻结海面动画：浮层是全屏且持续动画的，弹窗打开后每一帧仍要
   绘制它，输入事件会跟动画抢主线程。外观完全不变，只是不再逐帧重绘。
   用挂载时打上的属性而不是 :has() —— :has() 会在每次 DOM 变化时被重新求值。 */
html[data-dafy-panel] .dafy-school,
html[data-dafy-panel] .dafy-school * {
  animation-play-state: paused;
}

/* ---- 玻璃面 ----
   输入卡 / 回答卡 / 提问气泡三处共用一套观感。
   不用 backdrop-filter：这些面背后是 .frame 的纯色，糊纯色看不出效果，
   所以用「半透明底色 + 1px 描边 + 投影」做伪玻璃，零 GPU 开销。 */
/* ⚠️ 变量必须定义在 body 上，不能定义在 html 上：DSH 的 --dsw-* token 全部
   定义在 body 里，html 层拿不到 --dsw-specific-sidebar-fill，color-mix 会变成
   无效值，三张卡片就会整块透明（没有底色、没有投影）。 */
html[data-dafy-glass='on'] body {
  --dafy-glass-bg: color-mix(
    in srgb,
    var(--dsw-specific-sidebar-fill) var(--dafy-glass-alpha, 72%),
    transparent
  );
  --dafy-glass-shadow:
    0 0 0 1px color-mix(in srgb, var(--dsw-alias-border-l2) 42%, transparent),
    0 10px 22px -18px rgba(19, 58, 122, .38),
    0 1px 14px rgba(19, 58, 122, .10);
}

/* 回答卡排除步骤过程块内部的节点：reasoning / tool-call 行同样带
   [data-chat-flow-kind] 和 [data-chat-flow]，不排除会碎成一堆小卡。 */
html[data-dafy-glass='on'] [data-composer-card],
html[data-dafy-glass='on'] [data-chat-flow-kind='assistant-step']:not([data-step-process-content] *),
html[data-dafy-glass='on'] [data-message-bubble] {
  background: var(--dafy-glass-bg);
  box-shadow: var(--dafy-glass-shadow);
  /* 卡片底色的不透明等效色：卡片内部需要自己铺底色的元素（吸顶表头）用它，
     才不会比卡片浅一条。只定义在卡片上，卡片外回落到 DSH 原来的底色。 */
  --dafy-card-solid: color-mix(
    in srgb,
    var(--dsw-specific-sidebar-fill) var(--dafy-glass-alpha, 72%),
    var(--dsw-alias-bg-base)
  );
}

html[data-dafy-glass='on'] [data-chat-flow-kind='assistant-step']:not([data-step-process-content] *) {
  border-radius: 12px;
  padding: 10px 14px;
}

/* 简单轮次的思考块就渲染在回答卡内部：展开后表头吸顶，DSH 给它铺
   --dsw-alias-bg-base，在卡片上就是一条白边。
   权重必须压过 .root[data-expanded] [data-open] [data-disclosure-header] (0,4,0)。 */
html[data-dafy-glass='on'] [data-chat-flow] [data-expanded] [data-open] [data-disclosure-header] {
  background: var(--dafy-card-solid, var(--dsw-alias-bg-base));
}

/* 过程块的上下淡出遮罩（滚到顶/底时出现）。平铺卡片上它像一条渐变白边。 */
html[data-dafy-glass='on'] [data-step-process-body] {
  mask-image: none;
}

.dafy-dock { display: flex; justify-content: center; padding: 2px 0 6px; }
.dafy-dock-pill {
  display: inline-flex; align-items: center; gap: 7px;
  padding: 3px 12px; border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 80%, transparent);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12px; color: var(--dsw-alias-label-secondary);
}
.dafy-dock-emoji { font-size: 14px; }
.dafy-dock-text { display: inline-block; animation: dafy-pop .3s ease; }
.dafy-chip { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; padding: 2px 4px; border-radius: 8px; max-width: 100%; overflow: hidden; }
.dafy-chip:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
.dafy-chip-icon { width: 18px; height: 18px; object-fit: contain; flex: none; }
.dafy-chip-text { font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
::selection { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent); }
*::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent); border-radius: 8px; }
*::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 60%, transparent); }

/* ---- 品牌区 ---- */
.dafy-brand-mark {
  display: inline-block; flex: none; background-color: currentColor;
  width: var(--dafy-logo-size, 23px);
  height: calc(var(--dafy-logo-size, 23px) * ${(17.04 / 23.16).toFixed(5)});
  -webkit-mask: ${LOGO_MARK}; mask: ${LOGO_MARK};
}
/* 品牌区两行锁定（文字在上、版本胶囊在下），尺寸照抄官方本地构建 fallback：
   标题 12px/13px + 1px 间隙 + 胶囊 10px = 24px，正好卡在外壳固定的
   .brandIdentity / .brandName height:24px 内（.brand 还有 overflow:hidden）。 */
.dafy-brand-lockup {
  display: inline-flex; flex-direction: column; align-items: flex-start;
  justify-content: center; gap: 1px; height: 24px; min-width: 0;
}
.dafy-brand-name {
  font-size: 12px; line-height: 13px; font-weight: 600;
  letter-spacing: .01em; color: currentColor; white-space: nowrap;
}
.dafy-brand-badge {
  display: inline-flex; align-items: center; flex: none;
  height: 10px; padding: 0 3px; border-radius: 2px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-inverted);
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 6px; font-weight: 500;
  line-height: 10px; white-space: nowrap;
}

/* ---- 设置面板 ---- */
.dafy-head { display: flex; align-items: center; gap: 10px; }
.dafy-head-logo {
  flex: none; width: 30px; height: 30px; border-radius: 9px;
  background-color: var(--dsw-alias-brand-primary);
  background-image: none;
  -webkit-mask: ${LOGO_MARK}; mask: ${LOGO_MARK};
}
.dafy-nav-icon {
  display: inline-block; flex: none;
  background-color: currentColor;
  -webkit-mask: ${LOGO_MARK}; mask: ${LOGO_MARK};
}
.dafy-head-text { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
.dafy-head-title { font-size: 14px; font-weight: 600; }
.dafy-head-sub { font-size: 12px; color: var(--dsw-alias-label-caption); }
.dafy-panel { display: flex; flex-direction: column; gap: 14px; font-size: 13px; color: var(--dsw-alias-label-primary); }

/* ---- 分页标签 ---- */
.dafy-tabs {
  display: flex; gap: 4px; padding: 3px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  position: sticky; top: 0; z-index: 2;
}
.dafy-tab {
  flex: 1 1 0; min-width: 0; padding: 6px 10px; border: 0; border-radius: 7px;
  background: none; color: var(--dsw-alias-label-secondary);
  font: inherit; font-weight: 500; cursor: pointer;
  transition: background .15s ease, color .15s ease;
}
.dafy-tab:hover { color: var(--dsw-alias-label-primary); }
.dafy-tab.is-active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent);
  color: var(--dsw-alias-brand-primary);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-brand-primary) 26%, transparent);
}

/* ---- 分组卡片 ---- */
.dafy-group {
  display: flex; flex-direction: column; gap: 10px;
  padding: 14px 16px 16px; border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
}
.dafy-group[hidden] { display: none; }
.dafy-group-title {
  margin: 0 0 2px; font-size: 13px; font-weight: 600;
  color: var(--dsw-alias-label-primary);
  display: flex; align-items: center; gap: 8px;
}
.dafy-group-title::before {
  content: ''; width: 3px; height: 12px; border-radius: 2px;
  background: var(--dsw-alias-brand-primary);
}

/* ---- 设置行 ---- */
.dafy-token-group { display: flex; flex-direction: column; gap: 6px; }
.dafy-token-title {
  font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary);
  margin-top: 6px;
}
.dafy-token-group:first-child .dafy-token-title { margin-top: 0; }

.dafy-row {
  display: grid; grid-template-columns: 120px minmax(0, 1fr);
  align-items: center; gap: 12px; min-height: 30px;
}
.dafy-row-label { color: var(--dsw-alias-label-secondary); }
.dafy-row-body { display: flex; align-items: center; gap: 8px; min-width: 0; }

/* ---- 滑杆：自绘轨道 + 圆形滑块，填充由 --pct 驱动 ---- */
.dafy-slider { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
.dafy-slider input[type="range"] {
  -webkit-appearance: none; appearance: none;
  flex: 1; min-width: 0; height: 4px; border-radius: 999px; cursor: pointer;
  background:
    linear-gradient(
      to right,
      var(--dsw-alias-brand-primary) 0 var(--pct, 50%),
      var(--dsw-alias-border-l1) var(--pct, 50%) 100%
    );
}
.dafy-slider input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: 14px; height: 14px; border-radius: 50%;
  background: #fff; border: 2px solid var(--dsw-alias-brand-primary);
  box-shadow: 0 1px 3px rgba(19, 58, 122, .28);
}
.dafy-slider input[type="range"]::-moz-range-thumb {
  width: 14px; height: 14px; border-radius: 50%;
  background: #fff; border: 2px solid var(--dsw-alias-brand-primary);
}
.dafy-slider input[type="range"]:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
.dafy-slider-value {
  flex: none; min-width: 52px; text-align: right;
  font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary);
}

/* ---- 开关：checkbox 改画成拨杆 ---- */
.dafy-toggle {
  -webkit-appearance: none; appearance: none;
  position: relative; flex: none; margin: 0;
  width: 36px; height: 20px; border-radius: 999px; cursor: pointer;
  background: var(--dsw-alias-border-l2);
  transition: background .16s ease;
}
.dafy-toggle::after {
  content: ''; position: absolute; top: 2px; left: 2px;
  width: 16px; height: 16px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 2px rgba(19, 58, 122, .3);
  transition: transform .16s ease;
}
.dafy-toggle:checked { background: var(--dsw-alias-brand-primary); }
.dafy-toggle:checked::after { transform: translateX(16px); }
.dafy-toggle:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dafy-input, .dafy-textarea {
  box-sizing: border-box; width: 100%; min-width: 0;
  padding: 3px 7px; border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary); font: inherit;
}
.dafy-textarea { min-height: 96px; resize: vertical; line-height: 1.6; }
.dafy-input:focus, .dafy-textarea:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
.dafy-color { width: 34px; height: 24px; padding: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: none; cursor: pointer; }
.dafy-hex { width: 88px; flex: none; font-family: ui-monospace, monospace; text-transform: uppercase; }
.dafy-select {
  padding: 3px 7px; border-radius: 6px; font: inherit;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
}
.dafy-btn {
  padding: 4px 12px; border-radius: 6px; cursor: pointer; font: inherit;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
}
.dafy-btn:hover { border-color: var(--dsw-alias-brand-primary); }
/* 危险操作（全局重置的待确认态）：用状态色，与主题色独立 */
.dafy-btn-danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dafy-btn-danger:hover { border-color: var(--dsw-alias-state-error-primary); }
.dafy-hint { color: var(--dsw-alias-label-caption); font-size: 12px; line-height: 1.5; margin: 0 0 0 132px; }
`

// ---------------------------------------------------------------------------
// 插槽组件
// ---------------------------------------------------------------------------

/** 品牌标记：主题着色的官方鲸鱼轮廓。 */
function DafyBrandMark(): React.ReactElement | null {
  const cfg = useConfig()
  if (!cfg.brandIconVisible) return null
  return <span className="dafy-brand-mark" aria-hidden="true" />
}

/**
 * 当前 DSH 版本号，形如 `0.2.3-alpha.3-e277c1f`（和官方 fallback 的版本胶囊一致）。
 * 读不到 release 时返回空串。
 */
function dshVersionText(): string {
  const boot = (globalThis as {
    __DSH_BOOT__?: { release?: { version?: unknown; commit?: unknown } }
  }).__DSH_BOOT__
  const release = boot?.release
  if (release === undefined || typeof release.version !== 'string' || release.version === '') return ''
  const commit = typeof release.commit === 'string' ? release.commit.slice(0, 7) : ''
  return commit === '' ? release.version : `${release.version}-${commit}`
}

/** 品牌文字 + 徽章，两行锁定：文字在上，胶囊在下。 */
function DafyBrandName(): React.ReactElement | null {
  const cfg = useConfig()
  if (!cfg.brandTextVisible && !cfg.brandBadgeVisible) return null
  const badge = dshVersionText()
  return (
    <span className="dafy-brand-lockup">
      {cfg.brandTextVisible ? <span className="dafy-brand-name">{cfg.brandText}</span> : null}
      {cfg.brandBadgeVisible && badge !== ''
        ? <span className="dafy-brand-badge">{badge}</span>
        : null}
    </span>
  )
}

/** 鱼群 + 气泡 + 海面光晕 + 背景水印。 */
function FishSchool(): React.ReactElement | null {
  const cfg = useConfig()
  if (!cfg.schoolEnabled) return null

  const fish = buildFish(cfg)
  const bubbles = bubbleSpecs(cfg)

  return (
    <div className="dafy-school">
      {cfg.washEnabled ? <div className="dafy-wash" /> : null}
      {cfg.watermarkVisible ? (
        <img className="dafy-watermark" src={`/dafy-assets/${cfg.watermarkAsset}`} alt="" />
      ) : null}
      {bubbles.map((bubble, index) => (
        <span
          key={`b${index}`}
          className="dafy-bubble-p"
          style={{
            left: bubble.left,
            width: `${bubble.size}px`,
            height: `${bubble.size}px`,
            animationDuration: `${bubble.dur}s`,
            animationDelay: `${bubble.delay}s`,
          }}
        />
      ))}
      {fish.map((spec, index) => (
        <img
          key={`f${index}`}
          className={
            'dafy-fish' + (spec.rev ? ' dafy-fish-rev' : '') + (spec.big ? ' dafy-fish-big' : '')
          }
          src={`/dafy-assets/${spec.src}`}
          alt=""
          style={{
            top: spec.top,
            width: `${spec.size}px`,
            opacity: spec.op,
            animationDuration: `${spec.dur}s`,
            animationDelay: `${spec.delay}s`,
          }}
        />
      ))}
    </div>
  )
}

/** 每日鱼语轮播。空行在**渲染时**过滤，这样面板的 textarea 可以完全受控而不吞输入。 */
function FishDock(): React.ReactElement | null {
  const cfg = useConfig()
  const lines = cfg.dockLines.filter((line) => line.trim().length > 0)
  const [line, setLine] = React.useState(0)

  React.useEffect(() => {
    if (lines.length <= 1) return
    const id = setInterval(() => setLine((i) => (i + 1) % lines.length), cfg.dockIntervalMs)
    return () => clearInterval(id)
  }, [cfg.dockIntervalMs, lines.length])

  if (!cfg.dockEnabled || lines.length === 0) return null
  const text = lines[line % lines.length] ?? ''

  return (
    <div className="dafy-dock">
      <span className="dafy-dock-pill">
        {cfg.dockEmoji ? <span className="dafy-dock-emoji">🐋</span> : null}
        <span key={line} className="dafy-dock-text">
          {text}
        </span>
      </span>
    </div>
  )
}

/** 侧栏底部的鱼群开关。点击直接切换持久配置。 */
function FishChip(props: { wide?: boolean }): React.ReactElement {
  const cfg = useConfig()
  const wide = props.wide !== false
  return (
    <div
      className="dafy-chip"
      title={cfg.schoolEnabled ? cfg.chipTextOn : cfg.chipTextOff}
      onClick={() => setField('schoolEnabled', !cfg.schoolEnabled)}
    >
      <img className="dafy-chip-icon" src="/dafy-assets/whale_icon.png" alt="" />
      {wide ? (
        <span className="dafy-chip-text">{cfg.schoolEnabled ? cfg.chipTextOn : cfg.chipTextOff}</span>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// 面板控件
// ---------------------------------------------------------------------------

function Row({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <label className="dafy-row">
      <span className="dafy-row-label">{label}</span>
      <span className="dafy-row-body">{children}</span>
    </label>
  )
}

function Toggle({
  value,
  onChange,
}: {
  value: boolean
  onChange: (next: boolean) => void
}): React.ReactElement {
  return (
    <input
      type="checkbox"
      className="dafy-toggle"
      checked={value}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

function Slider({
  field,
  value,
  suffix = '',
  format,
  onChange,
}: {
  field: keyof typeof RANGES
  value: number
  suffix?: string
  format?: (value: number) => string
  onChange: (next: number) => void
}): React.ReactElement {
  const range = RANGES[field]
  const inputRef = React.useRef<HTMLInputElement>(null)
  const labelRef = React.useRef<HTMLSpanElement>(null)
  const text = (v: number): string => `${format !== undefined ? format(v) : v}${suffix}`
  const pct = (v: number): string => {
    const span = range.max - range.min
    const ratio = span === 0 ? 0 : (v - range.min) / span
    return `${(Math.min(1, Math.max(0, ratio)) * 100).toFixed(1)}%`
  }

  // 非受控：外部值（重置、切换分页、另一处改动）变了才同步回 DOM。
  // 拖动过程中完全不经过 React —— 这是滑杆跟手的关键。
  React.useEffect(() => {
    const el = inputRef.current
    if (el !== null) {
      if (Number(el.value) !== value) el.value = String(value)
      el.style.setProperty('--pct', pct(value))
    }
    if (labelRef.current !== null) labelRef.current.textContent = text(value)
  }, [value, range.min, range.max])

  return (
    <span className="dafy-slider">
      <input
        ref={inputRef}
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        defaultValue={value}
        style={{ '--pct': pct(value) } as React.CSSProperties}
        onInput={(event) => {
          const el = event.target as HTMLInputElement
          const v = Number(el.value)
          el.style.setProperty('--pct', pct(v))
          if (labelRef.current !== null) labelRef.current.textContent = text(v)
        }}
        onChange={(event) => onChange(Number((event.target as HTMLInputElement).value))}
      />
      <span ref={labelRef} className="dafy-slider-value">
        {text(value)}
      </span>
    </span>
  )
}

function TextInput({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}): React.ReactElement {
  return (
    <input
      className="dafy-input"
      type="text"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

/**
 * 颜色输入：取色器 + hex 文本框。
 *
 * hex 文本框必须保留**本地草稿态**：若直接把校验后的值灌回输入框，
 * 用户敲下第一个字符 `#` 时就会被判定非法并回落到默认色，导致**根本无法输入**。
 * 因此草稿照单全收，只有合法 hex 才提交，失焦时再与真实值对齐。
 */
function ColorInput({
  value,
  onChange,
}: {
  value: string
  onChange: (next: string) => void
}): React.ReactElement {
  const [draft, setDraft] = React.useState(value)
  React.useEffect(() => {
    setDraft(value)
  }, [value])

  return (
    <>
      <input
        className="dafy-color"
        type="color"
        value={value}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
      />
      <input
        className="dafy-input dafy-hex"
        type="text"
        value={draft}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value
          setDraft(next)
          if (isHexColor(next)) onChange(next.toUpperCase())
        }}
        onBlur={() => setDraft(value)}
      />
    </>
  )
}

function AssetSelect<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: readonly T[]
  onChange: (next: T) => void
}): React.ReactElement {
  return (
    <select
      className="dafy-select"
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  )
}

function Group({
  title,
  children,
  hidden = false,
}: {
  title: string
  children: React.ReactNode
  hidden?: boolean
}): React.ReactElement {
  return (
    <section className="dafy-group" hidden={hidden}>
      <h3 className="dafy-group-title">{title}</h3>
      {children}
    </section>
  )
}

/**
 * 全局重置按钮。
 *
 * 它会一次改掉全部 32 项（品牌文字、语录列表、配色…），误点代价大，
 * 因此做成**二次确认**：第一次点击只进入待确认态（按钮转危险色、文案改为确认提示），
 * 4 秒无操作自动取消，第二次点击才真正执行。
 *
 * 「待确认」用模块级变量而不是 useState：状态在重渲染之间稳定，
 * 且测试可以直接观察「第一次点击不写入、第二次才写入」这一行为。
 */
let resetArmedUntil = 0

function ResetRow(): React.ReactElement {
  const [, bump] = React.useState(0)
  const armed = Date.now() < resetArmedUntil
  const total = Object.keys(DEFAULTS).length

  React.useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => {
      resetArmedUntil = 0
      bump((n) => n + 1)
    }, 4000)
    return () => clearTimeout(timer)
  }, [armed])

  return (
    <Row label="恢复默认">
      <button
        className={armed ? 'dafy-btn dafy-btn-danger' : 'dafy-btn'}
        type="button"
        onClick={() => {
          if (armed) {
            resetAll()
            resetArmedUntil = 0
          } else {
            resetArmedUntil = Date.now() + 4000
          }
          bump((n) => n + 1)
        }}
      >
        {armed ? `再点一次，确认恢复全部 ${total} 项` : '恢复全部默认'}
      </button>
      {armed ? <span className="dafy-hint">4 秒内未确认将自动取消</span> : null}
    </Row>
  )
}

// ---------------------------------------------------------------------------
// 设置面板
// ---------------------------------------------------------------------------

const WATERMARK_OPTIONS: readonly WatermarkAsset[] = [
  'whale_side.png',
  'whale_front.png',
  'whale_icon.png',
]
const FISH_OPTIONS: readonly FishAsset[] = ['fish_idle.png', 'fish_happy.png']

/** 设置面板的分页。分组很多，平铺一列既难找也难快速扫读。 */
const PANEL_TABS = [
  { id: 'look', label: '外观' },
  { id: 'mood', label: '氛围' },
  { id: 'text', label: '文案' },
  { id: 'more', label: '重置' },
] as const

type PanelTab = (typeof PANEL_TABS)[number]['id']

function MarineSettingsSection(): React.ReactElement {
  const cfg = useConfig()
  const set = setField
  // 滑杆走 live 通道：拖动过程中不触发面板重渲染
  const setLive = <K extends keyof WhaleConfig>(field: K, value: WhaleConfig[K]): void =>
    setField(field, value, true)
  const [tab, setTab] = React.useState<PanelTab>('look')
  React.useEffect(() => {
    document.documentElement.dataset.dafyPanel = '1'
    return () => {
      delete document.documentElement.dataset.dafyPanel
    }
  }, [])

  // 分组 → 所属分页。分页只是「隐藏其余 page」，所有控件仍在树里（可被搜索/测试遍历）。
  const groups: Array<{ tab: PanelTab; node: React.ReactElement }> = []

  return (
    <div className="dafy-panel">
      <header className="dafy-head">
        <span className="dafy-head-logo" aria-hidden />
        <span className="dafy-head-text">
          <span className="dafy-head-title">海洋主题</span>
          <span className="dafy-head-sub">蓝鲸配色 · 鱼群 · 每日鱼语</span>
        </span>
      </header>

      <nav className="dafy-tabs" role="tablist" aria-label="海洋主题设置">
        {PANEL_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={tab === item.id ? 'dafy-tab is-active' : 'dafy-tab'}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <Group title="品牌区" hidden={tab !== 'look'}>
        <Row label="显示鲸鱼图标">
          <Toggle value={cfg.brandIconVisible} onChange={(v) => set('brandIconVisible', v)} />
        </Row>
        <Row label="图标大小">
          <Slider field="brandIconSize" value={cfg.brandIconSize} suffix="px" onChange={(v) => setLive('brandIconSize', v)} />
        </Row>
        <Row label="显示品牌文字">
          <Toggle value={cfg.brandTextVisible} onChange={(v) => set('brandTextVisible', v)} />
        </Row>
        <Row label="品牌文字">
          <TextInput value={cfg.brandText} onChange={(v) => set('brandText', v)} />
        </Row>
        <Row label="显示徽章">
          <Toggle value={cfg.brandBadgeVisible} onChange={(v) => set('brandBadgeVisible', v)} />
        </Row>
        <p className="dafy-hint">徽章固定显示当前 DSH 版本号（如 0.2.3-alpha.3-e277c1f）。</p>
      </Group>

      <Group title="配色" hidden={tab !== 'look'}>
        <Row label="色系">
          <select
            className="dafy-select"
            value={cfg.colorScheme}
            onChange={(event) => {
              const scheme = event.target.value as ColorScheme
              set('colorScheme', scheme)
              // 切色系时把主色带回该色系的基准色，否则"海洋"会沿用上一次的绿色主色
              if (scheme === 'whale') {
                set('primaryLight', '#3B62F6')
                set('primaryDark', '#6C8CFF')
              } else if (scheme === 'lemon') {
                set('primaryLight', '#859900')
                set('primaryDark', '#A3B81F')
              }
            }}
          >
            {COLOR_SCHEMES.map((scheme) => (
              <option key={scheme} value={scheme}>
                {COLOR_SCHEME_LABELS[scheme]}
              </option>
            ))}
          </select>
        </Row>
        <Row label="亮色主色">
          <ColorInput value={cfg.primaryLight} onChange={(v) => set('primaryLight', v)} />
        </Row>
        <Row label="暗色主色">
          <ColorInput value={cfg.primaryDark} onChange={(v) => set('primaryDark', v)} />
        </Row>
        <p className="dafy-hint">
          {cfg.colorScheme === 'sand'
            ? '沙滩是整表预设（暖米底 + 冷灰字 + 冷蓝强调），主色不参与派生；要在下面逐格调色请选「自定义」。'
            : cfg.colorScheme === 'lemon'
              ? '柠檬是整表预设（亮黄底 + 橄榄字），主色可继续微调色相。'
            : cfg.colorScheme === 'navy'
              ? '黯月：深色模式下是深海军蓝底，浅色模式下是配套的淡紫版（同一色相）。'
            : cfg.colorScheme === 'silver'
              ? '扉页：银灰极简。海报里的中灰留作边框与次级文字，底色明度拉开来保证可读性。'
            : cfg.colorScheme === 'custom'
              ? '自定义色板：下面每一格都能单独改浅色/深色，改一格立刻生效。'
              : '整套色阶由主色自动派生；错误/成功/警告等状态色保持不变。'}
        </p>
      </Group>

      <Group title="自定义色板" hidden={tab !== 'look' || cfg.colorScheme !== 'custom'}>
        {TOKEN_GROUPS.map((group) => (
          <div className="dafy-token-group" key={group.title}>
            <div className="dafy-token-title">{group.title}</div>
            {group.tokens.map((token) => {
              const entry = cfg.customTokens[token.name]
              const light = entry?.light ?? BASE_TOKENS[token.name]?.light ?? '#FFFFFF'
              const dark = entry?.dark ?? BASE_TOKENS[token.name]?.dark ?? '#000000'
              const write = (mode: 'light' | 'dark', value: string): void => {
                set('customTokens', {
                  ...cfg.customTokens,
                  [token.name]: { light, dark, [mode]: value },
                })
              }
              return (
                <Row key={token.name} label={token.label}>
                  <ColorInput value={light} onChange={(v) => write('light', v)} />
                  <ColorInput value={dark} onChange={(v) => write('dark', v)} />
                </Row>
              )
            })}
          </div>
        ))}
        <p className="dafy-hint">左格是浅色模式，右格是深色模式。没改过的格子沿用「海洋」的基准值。</p>
      </Group>

      <Group title="背景与氛围" hidden={tab !== 'mood'}>
        <Row label="海面光晕">
          <Toggle value={cfg.washEnabled} onChange={(v) => set('washEnabled', v)} />
        </Row>
        <Row label="光晕强度">
          <Slider field="washStrength" value={cfg.washStrength} suffix="%" onChange={(v) => setLive('washStrength', v)} />
        </Row>
        <Row label="背景水印">
          <Toggle value={cfg.watermarkVisible} onChange={(v) => set('watermarkVisible', v)} />
        </Row>
        <Row label="水印透明度">
          <Slider
            field="watermarkOpacity"
            value={cfg.watermarkOpacity}
            format={(v) => v.toFixed(2)}
            onChange={(v) => setLive('watermarkOpacity', v)}
          />
        </Row>
        <Row label="水印素材">
          <AssetSelect
            value={cfg.watermarkAsset}
            options={WATERMARK_OPTIONS}
            onChange={(v) => set('watermarkAsset', v)}
          />
        </Row>
      </Group>

      <Group title="鱼群" hidden={tab !== 'mood'}>
        <Row label="显示鱼群">
          <Toggle value={cfg.schoolEnabled} onChange={(v) => set('schoolEnabled', v)} />
        </Row>
        <Row label="鱼群数量">
          <Slider field="fishCount" value={cfg.fishCount} suffix=" 条" onChange={(v) => setLive('fishCount', v)} />
        </Row>
        <Row label="游动速度">
          <Slider
            field="fishSpeedScale"
            value={cfg.fishSpeedScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => setLive('fishSpeedScale', v)}
          />
        </Row>
        <Row label="鱼群透明度">
          <Slider
            field="fishOpacityScale"
            value={cfg.fishOpacityScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => setLive('fishOpacityScale', v)}
          />
        </Row>
        <Row label="鱼的大小">
          <Slider
            field="fishSizeScale"
            value={cfg.fishSizeScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => setLive('fishSizeScale', v)}
          />
        </Row>
        <Row label="显示大鲸鱼">
          <Toggle value={cfg.showBigWhale} onChange={(v) => set('showBigWhale', v)} />
        </Row>
        <Row label="小鱼素材 A">
          <AssetSelect value={cfg.fishIdleAsset} options={FISH_OPTIONS} onChange={(v) => set('fishIdleAsset', v)} />
        </Row>
        <Row label="小鱼素材 B">
          <AssetSelect value={cfg.fishHappyAsset} options={FISH_OPTIONS} onChange={(v) => set('fishHappyAsset', v)} />
        </Row>
        <Row label="气泡">
          <Toggle value={cfg.bubbleEnabled} onChange={(v) => set('bubbleEnabled', v)} />
        </Row>
        <Row label="气泡数量">
          <Slider field="bubbleCount" value={cfg.bubbleCount} suffix=" 个" onChange={(v) => setLive('bubbleCount', v)} />
        </Row>
        <Row label="气泡速度">
          <Slider
            field="bubbleSpeedScale"
            value={cfg.bubbleSpeedScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => setLive('bubbleSpeedScale', v)}
          />
        </Row>
      </Group>

      <Group title="每日鱼语" hidden={tab !== 'text'}>
        <Row label="显示鱼语">
          <Toggle value={cfg.dockEnabled} onChange={(v) => set('dockEnabled', v)} />
        </Row>
        <Row label="切换间隔">
          <Slider
            field="dockIntervalMs"
            value={cfg.dockIntervalMs}
            format={(v) => (v / 1000).toFixed(1)}
            suffix=" 秒"
            onChange={(v) => setLive('dockIntervalMs', v)}
          />
        </Row>
        <Row label="显示表情">
          <Toggle value={cfg.dockEmoji} onChange={(v) => set('dockEmoji', v)} />
        </Row>
        <Row label="语录列表">
          <textarea
            className="dafy-textarea"
            value={cfg.dockLines.join('\n')}
            spellCheck={false}
            onChange={(event) => set('dockLines', event.target.value.split('\n'))}
          />
        </Row>
        <p className="dafy-hint">每行一条语录；空行会被忽略（不显示），可留空行继续编辑。</p>
      </Group>

      <Group title="界面" hidden={tab !== 'text'}>
        <Row label="收起时文字">
          <TextInput value={cfg.chipTextOn} onChange={(v) => set('chipTextOn', v)} />
        </Row>
        <Row label="召唤时文字">
          <TextInput value={cfg.chipTextOff} onChange={(v) => set('chipTextOff', v)} />
        </Row>
        <Row label="整体缩放">
          <Slider
            field="globalScale"
            value={cfg.globalScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => setLive('globalScale', v)}
          />
        </Row>
      </Group>

      <Group title="主对话玻璃" hidden={tab !== 'look'}>
        <Row label="启用玻璃面">
          <Toggle value={cfg.glassEnabled} onChange={(v) => set('glassEnabled', v)} />
        </Row>
        <Row label="不透明度">
          <Slider
            field="glassOpacity"
            value={cfg.glassOpacity}
            suffix="%"
            onChange={(v) => setLive('glassOpacity', v)}
          />
        </Row>
        <p className="dafy-hint">
          输入卡、回答卡、提问气泡共用同一套底色与投影；不使用 backdrop-filter，没有 GPU 开销。
        </p>
      </Group>

      <Group title="重置" hidden={tab !== 'more'}>
        <ResetRow />
        <p className="dafy-hint">
          把全部 {Object.keys(DEFAULTS).length} 项恢复为出厂默认，含品牌文字、语录列表与配色。
        </p>
      </Group>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export function apply(ctx: ClientContext): void {
  clientCtx = ctx

  // ---- 1. 样式注入 ----
  ctx.effect(() => {
    const id = 'dafy-whale-theme-css'
    let el = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${id}"]`)
    if (el === null) {
      el = document.createElement('style')
      el.dataset.pluginCss = id
      el.dataset.plugin = 'dafy-whale-theme'
      document.head.appendChild(el)
    }
    // 热更新 / fiber 重载时上一代的 <style> 还在 head 里；只在元素不存在时写
    // textContent 会让 CSS 改动必须整页刷新才生效，所以这里每次都对齐。
    if (el.textContent !== CSS) el.textContent = CSS
    return () => {
      if (el !== null && el.parentNode !== null) el.parentNode.removeChild(el)
    }
  })

  // 面板卸载 / 页面关闭时补写最后一次拖动，避免合并窗口里的值丢失。
  ctx.effect(() => {
    const flush = (): void => flushAllWrites()
    const canListen = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    if (canListen) window.addEventListener('pagehide', flush)
    return () => {
      if (canListen) window.removeEventListener('pagehide', flush)
      flushAllWrites()
    }
  })

  // ---- 2. 取配置表并订阅 ----
  // 参数是插件条目 id（= cordis.patch.yml 的 insert[].id），
  // 也是宿主端导出 Config 后 DSH 为它分配的 settings 命名空间。
  const bound = ctx.configForms.get<WhaleConfig>(ENTRY_ID)
  scope = bound

  ctx.effect(() => {
    const read = (): void => {
      // 本地刚改过配置时忽略宿主回显：它的值可能是拖动早期写下去的旧值，
      // 采信它会把滑杆拽回去（见 ECHO_SILENCE_MS 的说明）。
      if (deferredWrites.size > 0 || liveWindows.size > 0) return
      if (Date.now() - lastLocalChangeAt < ECHO_SILENCE_MS) return
      const snapshot = bound.getSnapshot()
      const value = snapshot.value
      if (value === undefined) return
      const cfg = normalizeConfig(value)
      publish(cfg)
      applyTheme(cfg)
    }
    read()
    return bound.subscribe(read)
  })

  // 先用默认值把主题铺上，避免首帧无样式
  applyTheme(current)

  // ---- 3. 插槽注册 ----
  const { slots } = ctx
  slots.inject('shell.overlay', () =>
    slots.register({ name: 'shell.overlay', id: 'dafy-school', order: 10 }, () => <FishSchool />),
  )
  slots.inject('conversation.input.dock', () =>
    slots.register({ name: 'conversation.input.dock', id: 'dafy-dock', order: 5 }, () => <FishDock />),
  )
  slots.inject('sidebar.footer.action', () =>
    slots.register(
      {
        name: 'sidebar.footer.action',
        id: 'dafy-chip',
        order: 5,
        label: () => `🐟 ${getConfig().schoolEnabled ? getConfig().chipTextOn : getConfig().chipTextOff}`,
      },
      (props: { wide?: boolean }) => <FishChip {...props} />,
    ),
  )
  // 品牌区两个 single 插槽成对注册（写法照官方 brand-official 插件）。
  //
  // ⚠️ 这两个是 single 插槽，同一 cell 撞上**同一 priority 会直接抛错**，不是覆盖：
  //   single slot "sidebar.brand.mark" already has a registration at priority 0
  //   (registered by kT) — register at a different priority to shadow it (lowest renders)
  // 官方 @deepseek-ai/dsh-client-ui-brand-official 用默认 priority 0 注册自己那对，
  // 所以这里必须显式用**数值更小**的 priority —— 渲染的是 cell 里最小的那个 ——
  // 否则谁先加载谁赢，另一方的 apply 里这条 effect 直接失败（品牌区不生效）。
  //
  const BRAND_PRIORITY = -1
  slots.inject('sidebar.brand.mark', () =>
    slots.inject('sidebar.brand.name', function* () {
      yield slots.register({ name: 'sidebar.brand.mark', priority: BRAND_PRIORITY }, DafyBrandMark)
      yield slots.register({ name: 'sidebar.brand.name', priority: BRAND_PRIORITY }, DafyBrandName)
    }),
  )

  // ---- 4. 设置面板 ----
  slots.inject('settings.section', () =>
    slots.register(
      {
        name: 'settings.section',
        id: 'dafy-marine',
        order: 20,
        label: () => '海洋主题',
      },
      MarineSettingsSection,
    ),
  )
  // 设置导航里「海洋主题」前面那个小图标：id 必须与 section 的 id 一致。
  slots.inject('settings.section.icon', () =>
    slots.register(
      { name: 'settings.section.icon', id: 'dafy-marine', order: 20, label: () => '海洋主题' },
      (props: { size: number }) => (
        <span className="dafy-nav-icon" style={{ width: props.size, height: props.size }} aria-hidden />
      ),
    ),
  )
}
