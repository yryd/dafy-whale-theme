/**
 * 客户端产物接线测试（node:test + node:vm，零测试框架依赖）。
 *
 * 不启动 DSH，也不碰 DOM：伪造 `window.__ModuleLoader__` 与最小 DOM 桩，
 * 加载真实构建产物 `lib/client.cjs`，断言插槽注册与组件行为。
 * 这是「改客户端必须重启 dsh」约束下能做的最强自动化验证。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** 最小 DOM 桩：apply 只会用到这几处。 */
function makeDocument() {
  const appended = []
  return {
    appended,
    documentElement: { style: { setProperty() {} }, dataset: {} },
    querySelector: () => null,
    createElement: () => {
      const el = {
        dataset: {},
        textContent: '',
        parentNode: { removeChild() {} },
      }
      appended.push(el)
      return el
    },
    head: { appendChild() {} },
  }
}

/** React 桩：足够驱动组件函数。 */
function makeReact() {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    Fragment: Symbol('Fragment'),
  }
}

const jsxRuntime = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: Symbol('Fragment'),
}

/** 加载真实产物，返回 ModuleLoader 捕获到的声明。 */
async function loadBundle() {
  const code = await readFile(join(root, 'lib', 'client.cjs'), 'utf8')
  const document = makeDocument()
  let captured
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          captured = spec
        },
      },
    },
    document,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox)
  assert.ok(captured, '产物应调用 window.__ModuleLoader__.load')
  return { captured, document }
}

function makeRequire() {
  const React = makeReact()
  return (name) => {
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`意外的外部 require: ${name}`)
  }
}

/** 收集 apply 期间的插槽注册。 */
async function applyWithStubs() {
  const { captured, document } = await loadBundle()
  const exportsObject = captured.factory(makeRequire())

  const registrations = []
  const injections = []
  const effects = []
  const tokenCalls = []
  const writes = []

  const slots = {
    inject(name, setup) {
      injections.push(name)
      const result = setup()
      // 驱动 generator（品牌区两个插槽是成对 yield 注册的）
      if (result !== null && typeof result === 'object' && Symbol.iterator in result) {
        for (const _ of result) void _
      }
      return result
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  }

  const ctx = {
    effect(fn) {
      effects.push(fn)
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    slots,
    theme: {
      overrideTokens(source, tokens) {
        tokenCalls.push({ source, tokens })
        return () => {}
      },
    },
    // DSH 0.1.7：settingsScope.bind({namespace}) 已换成 configForms.get(entryId)
    configForms: {
      get(entryId) {
        assert.equal(entryId, 'dafy-whale-theme', 'get() 的实参应是插件条目 id')
        return {
          getSnapshot: () => ({ value: undefined }),
          subscribe: () => () => {},
          set: (field, value) => {
            writes.push({ field, value })
            // 0.1.7 起 set() 返回 Promise<boolean>（是否被 Host 接受）
            return Promise.resolve(true)
          },
          unset: () => Promise.resolve(true),
        }
      },
    },
  }

  exportsObject.apply(ctx)
  return { exportsObject, registrations, injections, effects, tokenCalls, writes, document, captured }
}

test('产物声明了正确的 ModuleLoader id', async () => {
  const { captured } = await loadBundle()
  assert.equal(captured.id, 'dafy-whale-theme')
  assert.equal(typeof captured.factory, 'function')
})

test('注入声明包含 slots / theme / configForms', async () => {
  const { exportsObject } = await applyWithStubs()
  // 产物跑在 vm 的独立 realm 里，数组原型不同，因此比较内容而非结构
  assert.equal([...exportsObject.inject].join(','), 'slots,theme,configForms')
  assert.equal(typeof exportsObject.apply, 'function')
})

test('注册了全部 7 个插槽', async () => {
  const { registrations } = await applyWithStubs()
  const names = registrations.map((entry) => entry.options.name).sort()
  assert.deepEqual(names, [
    'conversation.input.dock',
    'settings.section',
    'settings.section.icon',
    'shell.overlay',
    'sidebar.brand.mark',
    'sidebar.brand.name',
    'sidebar.footer.action',
  ])
})

test('品牌区两个 single 插槽成对注册、不带 id、且用更低 priority 顶替官方', async () => {
  const { registrations } = await applyWithStubs()
  const mark = registrations.find((entry) => entry.options.name === 'sidebar.brand.mark')
  const name = registrations.find((entry) => entry.options.name === 'sidebar.brand.name')
  assert.ok(mark, 'brand.mark 应被注册')
  assert.ok(name, 'brand.name 应被注册')
  assert.equal(mark.options.id, undefined)
  assert.equal(name.options.id, undefined)
  // single 插槽同 priority 会抛错（官方 brand-official 占着 0），必须显式更小才能顶替。
  assert.equal(mark.options.priority, -1)
  assert.equal(name.options.priority, -1)
})

test('设置面板注册到 settings.section 且有 id 与 label', async () => {
  const { registrations } = await applyWithStubs()
  const section = registrations.find((entry) => entry.options.name === 'settings.section')
  assert.ok(section, 'settings.section 应被注册')
  assert.equal(section.options.id, 'dafy-marine')
  assert.equal(typeof section.options.label, 'function')
  assert.equal(section.options.label(), '海洋主题')
  assert.equal(typeof section.component, 'function')
})

test('插槽注册的 id / order 与改造前逐字段一致（改了会影响显示顺序）', async () => {
  const { registrations } = await applyWithStubs()
  const byName = Object.fromEntries(registrations.map((entry) => [entry.options.name, entry.options]))

  assert.equal(byName['shell.overlay'].id, 'dafy-school')
  assert.equal(byName['shell.overlay'].order, 10)
  assert.equal(byName['conversation.input.dock'].id, 'dafy-dock')
  assert.equal(byName['conversation.input.dock'].order, 5)
  assert.equal(byName['sidebar.footer.action'].id, 'dafy-chip')
  assert.equal(byName['sidebar.footer.action'].order, 5)
})

test('鱼群 chip 的 label 反映当前开关状态', async () => {
  const { registrations } = await applyWithStubs()
  const chip = registrations.find((entry) => entry.options.name === 'sidebar.footer.action')
  assert.ok(chip)
  // 默认 schoolEnabled = true → 显示「收起」文案
  assert.equal(chip.options.label(), '🐟 收起鱼群')
})

test('样式被注入到 head，且 effect 返回清理函数', async () => {
  const { document, effects } = await applyWithStubs()
  assert.ok(document.appended.length >= 1, '应创建一个 style 元素')
  assert.ok(effects.length >= 1, '应登记 effect')
})

test('品牌标记组件在关闭时渲染 null，开启时渲染 marker', async () => {
  const { registrations } = await applyWithStubs()
  const mark = registrations.find((entry) => entry.options.name === 'sidebar.brand.mark')
  const element = mark.component({})
  // 默认 brandIconVisible = true → 返回 span
  assert.ok(element, '默认应渲染标记')
  assert.equal(element.type, 'span')
  assert.equal(element.props.className, 'dafy-brand-mark')
})

test('设置面板组件可以渲染成树', async () => {
  const { registrations } = await applyWithStubs()
  const section = registrations.find((entry) => entry.options.name === 'settings.section')
  const tree = section.component({})
  assert.ok(tree, '面板应可渲染')
  assert.equal(tree.type, 'div')
  assert.equal(tree.props.className, 'dafy-panel')
  const children = childrenOf(tree)
  // 子节点：头部（logo + 标题）→ 分页标签 → 8 张分组卡片
  const head = expand(children[0])
  assert.equal(head.type, 'header')
  assert.equal(head.props.className, 'dafy-head')
  const nav = expand(children[1])
  assert.equal(nav.type, 'nav')
  assert.equal(nav.props.className, 'dafy-tabs')
  assert.equal(childrenOf(nav).length, 4, '应有 4 个分页标签')
  // 其余是 9 个分组卡片（品牌区 / 配色 / 自定义色板 / 背景与氛围 / 鱼群 /
  // 每日鱼语 / 界面 / 主对话玻璃 / 重置）；分页只负责隐藏，分组仍全部在树里。
  const groups = children.filter((child) => expand(child)?.props?.className === 'dafy-group')
  assert.equal(groups.length, 9)
})

test('外部 require 未知模块会抛出（保证没有偷偷引入依赖）', async () => {
  const { captured } = await loadBundle()
  const require = makeRequire()
  assert.throws(() => require('lodash'), /意外的外部 require/)
  // factory 本身只用 react 与 react/jsx-runtime
  const exportsObject = captured.factory(require)
  assert.equal(typeof exportsObject.apply, 'function')
})

test('CSS 必须消费 toCssVars 产出的每一个 --dafy-* 变量', async () => {
  const { toCssVars } = await import(join(root, 'lib', 'config.js'))
  const source = await readFile(join(root, 'lib', 'client.cjs'), 'utf8')
  const vars = Object.keys(toCssVars({}))
  // 2.2.2 起品牌文字与胶囊改成固定 24px 锁定，不再吃 CSS 变量，只剩这 4 个。
  assert.ok(vars.length >= 5, `应至少有 5 个 CSS 变量，实际 ${vars.length}`)
  for (const name of vars) {
    assert.ok(
      source.includes(`var(${name}`),
      `CSS 没有消费 ${name} —— 该配置项会形同虚设（globalScale 曾只影响水印就是这个原因）`,
    )
  }
})

// ---------------------------------------------------------------------------
// 面板 → 持久化 链路（展开函数组件树后找到控件，触发它的 onChange）
// ---------------------------------------------------------------------------

/** 展开函数组件（桩 React 不执行组件，需要手动调用）。 */
function expand(node) {
  let current = node
  let guard = 0
  while (
    current !== null &&
    typeof current === 'object' &&
    typeof current.type === 'function' &&
    guard++ < 100
  ) {
    current = current.type(current.props)
  }
  return current
}

function childrenOf(element) {
  const children = element?.props?.children
  if (children === undefined || children === null) return []
  return Array.isArray(children) ? children.flat(Infinity) : [children]
}

/** 深度优先收集指定 className 的元素。 */
function findByClass(node, className, out = []) {
  const element = expand(node)
  if (element === null || typeof element !== 'object') return out
  if (element.props?.className === className) out.push(element)
  for (const child of childrenOf(element)) findByClass(child, className, out)
  return out
}

/** 在子树里深度查找第一个真正的可交互控件（input / select / textarea）。 */
function findInteractive(node) {
  const element = expand(node)
  if (element === null || typeof element !== 'object') return null
  if (element.type === 'input' || element.type === 'select' || element.type === 'textarea') {
    return element
  }
  for (const child of childrenOf(element)) {
    const found = findInteractive(child)
    if (found !== null) return found
  }
  return null
}

/** 收集子树里全部可交互控件。 */
function findAllInteractive(node, out = []) {
  const element = expand(node)
  if (element === null || typeof element !== 'object') return out
  if (element.type === 'input' || element.type === 'select' || element.type === 'textarea') {
    out.push(element)
  }
  for (const child of childrenOf(element)) findAllInteractive(child, out)
  return out
}

/** 按行标签取该行的全部控件。 */
function controlsFor(tree, labelText) {
  for (const row of findByClass(tree, 'dafy-row')) {
    const [label, body] = childrenOf(row)
    if (expand(label)?.props?.children === labelText) {
      return findAllInteractive(body)
    }
  }
  throw new Error(`未找到标签为「${labelText}」的设置行`)
}

/** 按行标签取该行的控件元素（穿透 Slider / ColorInput 等包装组件）。 */
function controlFor(tree, labelText) {
  const controls = controlsFor(tree, labelText)
  if (controls.length === 0) throw new Error(`标签「${labelText}」的行没有控件`)
  return controls[0]
}

/** 渲染面板并返回 { tree, writes, rerender }（rerender 复用同一 bundle 实例）。 */
async function renderPanel() {
  const { registrations, writes, tokenCalls } = await applyWithStubs()
  const section = registrations.find((entry) => entry.options.name === 'settings.section')
  const rerender = () => expand(section.component({}))
  return { tree: rerender(), writes, rerender, tokenCalls }
}

test('面板：切换「显示鱼群」会写入 schoolEnabled', async () => {
  const { tree, writes } = await renderPanel()
  const toggle = controlFor(tree, '显示鱼群')
  assert.equal(toggle.props.type, 'checkbox')
  assert.equal(toggle.props.checked, true)
  toggle.props.onChange({ target: { checked: false } })
  const write = writes.find((entry) => entry.field === 'schoolEnabled')
  assert.ok(write, '应写入 schoolEnabled')
  assert.equal(write.value, false)
})

test('面板：拖动「鱼群数量」会写入 fishCount', async () => {
  const { tree, writes } = await renderPanel()
  const slider = controlFor(tree, '鱼群数量')
  assert.equal(slider.props.type, 'range')
  slider.props.onChange({ target: { value: '9' } })
  const write = writes.find((entry) => entry.field === 'fishCount')
  assert.ok(write, '应写入 fishCount')
  assert.equal(write.value, 9)
  assert.equal(typeof write.value, 'number', '必须转成数字而非字符串')
})

test('面板：输入越界值会被 clamp 后再写入', async () => {
  const { tree, writes } = await renderPanel()
  const slider = controlFor(tree, '鱼群数量')
  // 滑杆理论上给不出越界值，但 normalize 必须兜住
  slider.props.onChange({ target: { value: '999' } })
  const write = writes.find((entry) => entry.field === 'fishCount')
  assert.equal(write.value, 12, '应被 clamp 到最大值')
})

test('面板：切换色系会重新推送主题 token（否则切不回海洋）', async () => {
  const { tree, tokenCalls } = await renderPanel()
  const before = tokenCalls.length
  const select = controlFor(tree, '色系')
  assert.equal(select.type, 'select')

  select.props.onChange({ target: { value: 'sand' } })
  // token 推送有 200ms 去抖（首次是立即的，之后走定时器）
  await new Promise((resolve) => setTimeout(resolve, 260))

  assert.ok(tokenCalls.length > before, '切换色系后应推送 token')
  const last = tokenCalls[tokenCalls.length - 1]
  assert.equal(last.tokens['--dsw-alias-bg-base'].light, '#FDF6E3', '应换成沙滩的底色')
})

test('面板：改主色会写入 primaryLight', async () => {
  const { tree, writes } = await renderPanel()
  const color = controlFor(tree, '亮色主色')
  assert.equal(color.props.type, 'color')
  color.props.onChange({ target: { value: '#ff0000' } })
  const write = writes.find((entry) => entry.field === 'primaryLight')
  assert.ok(write, '应写入 primaryLight')
  assert.equal(write.value, '#FF0000', '颜色应归一化为大写')
})

test('面板：hex 输入框允许中间态，非法值不提交（否则根本打不出颜色）', async () => {
  const { tree, writes } = await renderPanel()
  const [colorInput, hexInput] = controlsFor(tree, '亮色主色')
  assert.equal(colorInput.props.type, 'color')
  assert.equal(hexInput.props.type, 'text')

  // 逐字符输入的中间态：都不合法，都不应提交
  for (const partial of ['#', '#F', '#FF', '#FF00', 'zzz']) {
    hexInput.props.onChange({ target: { value: partial } })
  }
  assert.equal(
    writes.filter((entry) => entry.field === 'primaryLight').length,
    0,
    '中间态不应触发写入',
  )

  // 凑成合法 hex 才提交
  hexInput.props.onChange({ target: { value: '#00ff00' } })
  const write = writes.find((entry) => entry.field === 'primaryLight')
  assert.ok(write, '合法 hex 应写入')
  assert.equal(write.value, '#00FF00')

  // 失焦时与真实值对齐（草稿被丢弃）
  assert.equal(typeof hexInput.props.onBlur, 'function')
  hexInput.props.onBlur()
})

test('面板：语录列表不吞换行（否则永远无法新增一条语录）', async () => {
  const { tree, writes } = await renderPanel()
  const textarea = controlFor(tree, '语录列表')
  assert.equal(textarea.type, 'textarea')
  const before = textarea.props.value
  const beforeCount = before.split('\n').length

  // 用户在末尾按 Enter，准备输入新语录
  textarea.props.onChange({ target: { value: `${before}\n` } })

  const write = writes.find((entry) => entry.field === 'dockLines')
  assert.ok(write, '应写入 dockLines')
  assert.equal(write.value.length, beforeCount + 1, '应保留这一行（空行）')
  assert.equal(write.value[write.value.length - 1], '', '末尾应是空行，供用户继续输入')
})

test('面板：语录列表按行拆分，空行原样保留', async () => {
  const { tree, writes } = await renderPanel()
  const textarea = controlFor(tree, '语录列表')
  textarea.props.onChange({ target: { value: '甲\n\n乙\n' } })
  const write = writes.find((entry) => entry.field === 'dockLines')
  assert.deepEqual([...write.value], ['甲', '', '乙', ''], '不丢空行')
})

test('面板：改品牌文字会写入 brandText', async () => {
  const { tree, writes } = await renderPanel()
  const input = controlFor(tree, '品牌文字')
  input.props.onChange({ target: { value: '深海大肥鱼' } })
  const write = writes.find((entry) => entry.field === 'brandText')
  assert.equal(write.value, '深海大肥鱼')
})

test('面板：每个设置行都能找到一个控件（无空行）', async () => {
  const { tree } = await renderPanel()
  const rows = findByClass(tree, 'dafy-row')
  assert.ok(rows.length >= 30, `设置行应不少于 30 行，实际 ${rows.length}`)
  for (const row of rows) {
    const [, body] = childrenOf(row)
    assert.ok(childrenOf(body).length > 0, '每个设置行都应有控件')
  }
})

/** 在面板树里找「恢复默认」按钮。 */
function findResetButton(tree) {
  const buttons = []
  const collect = (node) => {
    const element = expand(node)
    if (element === null || typeof element !== 'object') return
    if (element.type === 'button') buttons.push(element)
    for (const child of childrenOf(element)) collect(child)
  }
  collect(tree)
  return buttons.find((button) => String(childrenOf(button)[0] ?? '').includes('恢复'))
}

test('面板：恢复默认需二次确认——第一次点击不写入任何字段', async () => {
  const { rerender, writes } = await renderPanel()
  const button = findResetButton(rerender())
  assert.ok(button, '应存在恢复默认按钮')
  assert.equal(String(childrenOf(button)[0]), '恢复全部默认')

  button.props.onClick()
  assert.equal(writes.length, 0, '第一次点击只进入待确认态，不应写入')
})

test('面板：二次确认后确实写回全部默认值', async () => {
  const { DEFAULTS } = await import(join(root, 'lib', 'config.js'))
  const { rerender, writes } = await renderPanel()

  findResetButton(rerender()).props.onClick()

  // 重新渲染后按钮文案应变为确认提示，并带危险色类名
  const armed = findResetButton(rerender())
  assert.match(String(childrenOf(armed)[0]), /再点一次，确认恢复全部 \d+ 项/)
  assert.match(armed.props.className, /dafy-btn-danger/)

  armed.props.onClick()

  const fields = new Set(writes.map((entry) => entry.field))
  const expected = Object.keys(DEFAULTS)
  assert.equal(fields.size, expected.length, '应写回全部字段')
  for (const field of expected) {
    assert.ok(fields.has(field), `缺少字段 ${field}`)
  }
  // 写回的应是默认值本身
  const write = writes.find((entry) => entry.field === 'fishCount')
  assert.equal(write.value, DEFAULTS.fishCount)
})

test('面板覆盖全部配置字段：逐个触发控件后，写入的字段集合应等于 DEFAULTS', async () => {
  const { DEFAULTS } = await import(join(root, 'lib', 'config.js'))
  const { tree, writes } = await renderPanel()

  const controls = []
  const collect = (node) => {
    const element = expand(node)
    if (element === null || typeof element !== 'object') return
    if (
      (element.type === 'input' || element.type === 'select' || element.type === 'textarea') &&
      typeof element.props?.onChange === 'function'
    ) {
      controls.push(element)
    }
    for (const child of childrenOf(element)) collect(child)
  }
  collect(tree)

  // 逐个触发：值只要「形状对」即可，字段名由控件闭包决定
  for (const control of controls) {
    const type = control.props.type
    if (control.type === 'input' && type === 'checkbox') {
      control.props.onChange({ target: { checked: false } })
    } else if (control.type === 'input' && type === 'range') {
      control.props.onChange({ target: { value: String(control.props.min ?? 1) } })
    } else if (control.type === 'input' && type === 'color') {
      control.props.onChange({ target: { value: '#123456' } })
    } else if (control.type === 'select') {
      const first = childrenOf(control)[0]
      control.props.onChange({ target: { value: String(first?.props?.value ?? '') } })
    } else {
      control.props.onChange({ target: { value: '测试' } })
    }
  }

  const written = new Set(writes.map((entry) => entry.field))
  const missing = Object.keys(DEFAULTS).filter((field) => !written.has(field))
  assert.deepEqual(missing, [], `以下字段在面板里没有可写入口：${missing.join(', ')}`)
})
