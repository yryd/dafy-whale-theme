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
  DEFAULTS,
  RANGES,
  ENTRY_ID,
  bubbleSpecs,
  buildFish,
  deriveTokens,
  isHexColor,
  normalizeConfig,
  toCssVars,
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

/** 写回一个字段：本地立即生效 + 异步持久化。 */
function setField<K extends keyof WhaleConfig>(field: K, value: WhaleConfig[K]): void {
  const next = normalizeConfig({ ...current, [field]: value })
  publish(next)
  applyTheme(next)
  void scope?.set(field, next[field])
}

/** 恢复全部默认值。 */
function resetAll(): void {
  const next = normalizeConfig(DEFAULTS)
  publish(next)
  applyTheme(next)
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
function applyTheme(cfg: WhaleConfig): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const [name, value] of Object.entries(toCssVars(cfg))) {
    root.style.setProperty(name, value)
  }
  // 玻璃开关挂在 <html> 上，由 CSS 的 [data-dafy-glass='on'] 消费。
  root.dataset.dafyGlass = cfg.glassEnabled ? 'on' : 'off'

  const pushTokens = (): void => {
    if (clientCtx === undefined) return
    clientCtx.theme.overrideTokens('dafy', deriveTokens(cfg.primaryLight, cfg.primaryDark))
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
.dafy-wash {
  position: absolute; inset: 0;
  background:
    radial-gradient(1100px 620px at 88% -8%, color-mix(in srgb, #3B62F6 30%, transparent), transparent 62%),
    radial-gradient(900px 560px at -6% 108%, color-mix(in srgb, #57C7E8 26%, transparent), transparent 58%),
    radial-gradient(520px 340px at 50% 46%, color-mix(in srgb, #2FD0B5 14%, transparent), transparent 70%);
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
::selection { background: color-mix(in srgb, #3B62F6 30%, transparent); }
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
.dafy-panel { display: flex; flex-direction: column; gap: 18px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.dafy-group { display: flex; flex-direction: column; gap: 8px; }
.dafy-group-title {
  margin: 0; font-size: 12px; font-weight: 600; letter-spacing: .04em;
  color: var(--dsw-alias-label-secondary);
  border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 5px;
}
.dafy-row { display: flex; align-items: center; gap: 10px; min-height: 26px; }
.dafy-row-label { flex: 0 0 132px; color: var(--dsw-alias-label-secondary); }
.dafy-row-body { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.dafy-slider { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.dafy-slider input[type="range"] { flex: 1; min-width: 0; accent-color: var(--dsw-alias-brand-primary); }
.dafy-slider-value {
  flex: none; min-width: 52px; text-align: right;
  font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-caption);
}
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
.dafy-hint { color: var(--dsw-alias-label-caption); font-size: 12px; margin: 0; }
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
    <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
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
  return (
    <span className="dafy-slider">
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="dafy-slider-value">
        {format !== undefined ? format(value) : value}
        {suffix}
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
}: {
  title: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <section className="dafy-group">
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

function MarineSettingsSection(): React.ReactElement {
  const cfg = useConfig()
  const set = setField

  return (
    <div className="dafy-panel">
      <Group title="品牌区">
        <Row label="显示鲸鱼图标">
          <Toggle value={cfg.brandIconVisible} onChange={(v) => set('brandIconVisible', v)} />
        </Row>
        <Row label="图标大小">
          <Slider field="brandIconSize" value={cfg.brandIconSize} suffix="px" onChange={(v) => set('brandIconSize', v)} />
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

      <Group title="配色">
        <Row label="亮色主色">
          <ColorInput value={cfg.primaryLight} onChange={(v) => set('primaryLight', v)} />
        </Row>
        <Row label="暗色主色">
          <ColorInput value={cfg.primaryDark} onChange={(v) => set('primaryDark', v)} />
        </Row>
        <p className="dafy-hint">整套色阶由主色自动派生；错误/成功/警告等状态色保持不变。</p>
      </Group>

      <Group title="背景与氛围">
        <Row label="海面光晕">
          <Toggle value={cfg.washEnabled} onChange={(v) => set('washEnabled', v)} />
        </Row>
        <Row label="光晕强度">
          <Slider field="washStrength" value={cfg.washStrength} suffix="%" onChange={(v) => set('washStrength', v)} />
        </Row>
        <Row label="背景水印">
          <Toggle value={cfg.watermarkVisible} onChange={(v) => set('watermarkVisible', v)} />
        </Row>
        <Row label="水印透明度">
          <Slider
            field="watermarkOpacity"
            value={cfg.watermarkOpacity}
            format={(v) => v.toFixed(2)}
            onChange={(v) => set('watermarkOpacity', v)}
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

      <Group title="鱼群">
        <Row label="显示鱼群">
          <Toggle value={cfg.schoolEnabled} onChange={(v) => set('schoolEnabled', v)} />
        </Row>
        <Row label="鱼群数量">
          <Slider field="fishCount" value={cfg.fishCount} suffix=" 条" onChange={(v) => set('fishCount', v)} />
        </Row>
        <Row label="游动速度">
          <Slider
            field="fishSpeedScale"
            value={cfg.fishSpeedScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => set('fishSpeedScale', v)}
          />
        </Row>
        <Row label="鱼群透明度">
          <Slider
            field="fishOpacityScale"
            value={cfg.fishOpacityScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => set('fishOpacityScale', v)}
          />
        </Row>
        <Row label="鱼的大小">
          <Slider
            field="fishSizeScale"
            value={cfg.fishSizeScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => set('fishSizeScale', v)}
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
          <Slider field="bubbleCount" value={cfg.bubbleCount} suffix=" 个" onChange={(v) => set('bubbleCount', v)} />
        </Row>
        <Row label="气泡速度">
          <Slider
            field="bubbleSpeedScale"
            value={cfg.bubbleSpeedScale}
            format={(v) => `${v.toFixed(2)}×`}
            onChange={(v) => set('bubbleSpeedScale', v)}
          />
        </Row>
      </Group>

      <Group title="每日鱼语">
        <Row label="显示鱼语">
          <Toggle value={cfg.dockEnabled} onChange={(v) => set('dockEnabled', v)} />
        </Row>
        <Row label="切换间隔">
          <Slider
            field="dockIntervalMs"
            value={cfg.dockIntervalMs}
            format={(v) => (v / 1000).toFixed(1)}
            suffix=" 秒"
            onChange={(v) => set('dockIntervalMs', v)}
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

      <Group title="界面">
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
            onChange={(v) => set('globalScale', v)}
          />
        </Row>
      </Group>

      <Group title="主对话玻璃">
        <Row label="启用玻璃面">
          <Toggle value={cfg.glassEnabled} onChange={(v) => set('glassEnabled', v)} />
        </Row>
        <Row label="不透明度">
          <Slider
            field="glassOpacity"
            value={cfg.glassOpacity}
            suffix="%"
            onChange={(v) => set('glassOpacity', v)}
          />
        </Row>
        <p className="dafy-hint">
          输入卡、回答卡、提问气泡共用同一套底色与投影；不使用 backdrop-filter，没有 GPU 开销。
        </p>
      </Group>

      <Group title="重置">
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

  // ---- 2. 取配置表并订阅 ----
  // 参数是插件条目 id（= cordis.patch.yml 的 insert[].id），
  // 也是宿主端导出 Config 后 DSH 为它分配的 settings 命名空间。
  const bound = ctx.configForms.get<WhaleConfig>(ENTRY_ID)
  scope = bound

  ctx.effect(() => {
    const read = (): void => {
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
}
