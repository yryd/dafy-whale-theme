# Changelog

## 2.5.0 — 2026-12-01

**新增色系预设与自定义色板。** 配色从「只能改主色」变成「四套预设 + 逐格自调」。

| 预设 | 说明 |
|---|---|
| 海洋 | 冷蓝基准表，主色可调（原默认） |
| 沙滩 | Solarized 基调：暖米底 + 冷灰字 + 冷蓝强调，整表固定 |
| 柠檬 | 暖黄底 + 橄榄字，主色可继续微调色相 |
| 夜间模式 | 深海军蓝 `#1B2360`（hue 233°）作深色底，浅色模式下配同色相的淡紫版 |

- 预设是**整表直出**（13 token × 浅/深），不做色相旋转 —— 「暖底 + 冷字」这类
  双色相方案靠单色派生做不出来。
- 新增「自定义」色系：26 格（13 token × 浅色/深色）逐个调，没改过的格子沿用
  海洋基准值；非法 token 名或颜色会被丢弃并回落，配置被手改坏也不会整屏失色。
- 切换色系时会把主色带回该色系的基准色（海洋→`#3B62F6`、柠檬→`#859900`），
  避免"选了海洋却还是上一次的绿色"。
- 光晕与文字选中色改为从品牌色派生，换色系时一起走（原先硬编码蓝/青/绿）。
- **修复**：离散控件（下拉、开关、取色器）只写了 `--dafy-*` 变量、没有推送主题
  token，导致"切换色系没反应 / 切不回海洋"。现在离散改动统一走 `applyTheme`，
  滑杆仍保持停手后应用，卡顿优化不回退。
- schema 从 32 项增至 34 项（`colorScheme` / `customTokens`），旧配置自动回落。

## 2.4.0 — 2026-12-01

**设置面板重做：分页 + 卡片化，滑动不再卡顿。**

- 面板分成四个分页：外观（品牌区 / 配色 / 主对话玻璃）、氛围（背景与氛围 / 鱼群）、
  文案（每日鱼语 / 界面）、重置。分页只隐藏不卸载，控件仍可被搜索与遍历命中。
- 分组改成卡片（圆角 + 描边 + `bg-layer-1` 底），控件换成自绘样式：开关是拨杆，
  滑杆是品牌色填充轨道 + 白色圆形滑块。
- 设置导航里「海洋主题」前面注册了鲸鱼小图标（`settings.section.icon` 插槽）。

**卡顿的三层原因，逐层修掉：**

1. 每次输入事件都走一次 `configForms.set()`（宿主 RPC）→ 按字段合并写回：
   首次立即写、同一字段 120ms 内的后续改动合并成一次尾部写；卸载/pagehide 时补写。
2. 每次输入事件都重渲染整个面板 → 滑杆改为非受控，拖动中只更新自己的
   数字与填充色，完全不经过 React；停手 90ms 后才广播一次。
3. 拖动中改写 `:root` 上的 CSS 变量会让**整篇文档**重算样式（长会话里一次几十毫秒）
   → 拖动期间不碰根变量，停手后一次性应用。

另外修掉一个真实缺陷：宿主在 `set()` 后会把配置整表回显，而回显延迟与顺序都不保证，
早先写下的旧值可能盖掉本地新值 —— 表现为「松手后滑块自己滑回去」。现在本地改动后
1.5 秒内不采信宿主回显。

- 设置面板打开时暂停海面动画（全屏浮层持续动画会与弹窗重绘抢主线程），外观不变。

## 2.3.1 — 2026-12-01

**右侧栏和底部面板的底色与左侧抽屉统一。**

- 左抽屉本来就用 `--dsw-specific-sidebar-fill`，右栏和底部面板各有自己的表面，
  同一屏里左蓝右白。现在三处共用同一个 token，换主色时一起走。
- 右栏只在 `[data-sidebar-right-open='true']` 时上色 —— `[data-rightbar-col]` 这个
  布局列在收起后仍然存在，铺它会留下一条空的色带。
- 底部面板由 `dsh-better-sidebar` 渲染（`position:absolute` 贴视口底部，不在
  `[data-shell-bottom]` 里），面板 `[data-dsh-bottom-panel]` 和窗格 `[data-dsh-pane]`
  两层都要铺，否则窗格自己的 `bg-base` 会盖住面板底色。
- 全部用 data 属性选元素，不依赖 CSS module 哈希类名。

## 2.3.0 — 2026-12-01

**新增「玻璃面」**：输入卡、回答卡、提问气泡统一成同一套半透明卡片观感，可在
「设置 → 海洋主题 → 主对话玻璃」里开关并调不透明度。

- 三处共用一套 CSS 变量（`--dafy-glass-bg` / `--dafy-glass-shadow`），底色取自
  `--dsw-specific-sidebar-fill`，所以换主色时会一起走。
- **不使用 `backdrop-filter`**：这几处背后是 `.frame` 的纯色，糊纯色看不出效果，
  所以用「半透明底色 + 1px 描边 + 投影」做伪玻璃，零 GPU 开销。
- 回答卡按「每条回答」成卡，而不是整列一张大卡（整列卡看不到上边缘）；步骤过程块
  内部的 reasoning / tool-call 不成卡，保持平铺。
- 修掉展开「思考」时表头吸顶变白的白边：DSH 给吸顶表头铺的是页面底色，这里按卡片
  的等效不透明色覆盖（权重提到 0,5,1 才压得住）。
- 去掉过程块滚动到顶/底时的渐隐遮罩（在平铺卡片上像一条渐变白边）。
- 修掉一个真 bug：注入的 `<style>` 元素在热更新/fiber 重载时不会更新内容，导致 CSS
  改动必须整页刷新才生效。
- schema 从 30 项增至 32 项（`glassEnabled` / `glassOpacity`），旧配置不受影响。

## 2.2.2 — 2026-12-01

**品牌区改成两行锁定（文字在上、版本胶囊在下），尺寸照抄官方本地构建 fallback。**
同时**删掉两个不再成立的设置项**：`品牌文字大小` 与 `徽章文字`。

- 布局：垂直排列、左对齐、`gap: 1px`；标题 **12px / 13px 行高**，胶囊 **10px 高 /
  6px 等宽字 / `0 3px` 内衬**，合计 **24px** —— 正好等于外壳 `.brandIdentity` /
  `.brandName` 的固定高度（`.brand` 还有 `overflow:hidden`，多 1px 都会被裁）。
- 徽章内容**固定为当前 DSH 版本号**（读 `window.__DSH_BOOT__.release`，形如
  `0.2.3-alpha.3-e277c1f`），不再可编辑。
- 删除 `brandTextSize` / `brandBadgeText` 两个 schema 字段（32 → 30）。两行锁定下
  品牌区总高被外壳锁死 24px，标题再大就塞不进去，因此不再保留一个调了没反应的滑杆；
  旧配置里的这两个键会被 schema 忽略。
- `globalScale` 仍作用于品牌图标、鱼群、气泡、水印；品牌文字与胶囊不跟随
  （同上 24px 硬约束），面板与测试同步说明。

## 2.2.1 — 2026-12-01

**修复品牌区抢注冲突**：`sidebar.brand.mark` / `sidebar.brand.name` 是 single 插槽，
官方 `@deepseek-ai/dsh-client-ui-brand-official` 已用默认 priority `0` 注册，插件再用
`0` 注册会直接抛错（而不是覆盖）：

```
single slot "sidebar.brand.mark" already has a registration at priority 0
(registered by kT) — register at a different priority to shadow it (lowest renders)
```

表现为页面顶部「本页面的插件未能完成同步」，品牌区换字失败，其余效果正常。
现在两条注册固定用 `priority: -1`（cell 里数值最小的那个渲染），不再依赖加载顺序。

## 2.2.0 — 2026-11-30

**适配 DSH 0.2.3-alpha.3**（此前被版本上界挡在安装之外）。

- **兼容性声明改用 `engines.dsh`**：`">=0.2.3-alpha.3"`，删除 `peerDependencies` 里的 `@deepseek-ai/dsh`。原因是旧范围 `>=0.1.7-rc.1 <0.1.8` 的**上界**会把 0.2.x 全部拒之门外——DSH 安装时返回 `incompatible-version`，插件根本装不上。只写下界后，0.2.3 及以后（含后续预发布版）都能装。
- 护栏 `check-dsh` 同步改为「`engines.dsh` 或 dsh peer 至少声明一种」。
- **素材路由显式声明 `auth: 'anonymous'`**：DSH 0.2.2-rc.2 起 `webServer.register` 的 `auth` 缺省为 `required`，未认证的部署里 `/dafy-assets/*` 会 503，表现为鱼群、气泡、水印、chip 图标全部裂图。已补回归断言（测试 64 → 65 项）。
- **客户端依赖升到 React 19**：`react` → `^19.3.1`、`@types/react` → `~19.3`。DSH 0.2.3-alpha.2 起 web 外壳只提供 React 19，不再支持 React 18。插件代码未使用 `ReactDOM.render`、`findDOMNode`、`defaultProps`、字符串 ref 等被移除的 API，重编后 `tsc` 与全部测试通过。
- **依赖与 DSH 0.2.3 对齐**：`@deepseek-ai/schemastery` → `^3.20.0-alpha.2`（与 DSH 自带同版本，保证 Config schema 方言一致）、`@deepseek-ai/dsh-client-ui-settings` → `^0.2.3-alpha.3`、`@types/node` → `^24`。
- `package-lock.json` 清掉了历史遗留的 DSH 0.1.7 孤儿依赖树（600 → 12 个条目），`npm ci` 不再拉一整套旧 DSH；`check-dsh-names` 因此改为校验真实运行中的 DSH 0.2.3，7 项全过。

## 2.1.0 — 2026-09-28

**适配 DSH 0.1.7 的配置 API 变更**（`settingsScope` → `configForms`）。

- 客户端改用 `ctx.configForms.get(entryId)`；服务名 `settingsScope` → `configForms`。
- 宿主端改为**导出 `Config`** 声明 schema（旧的 `settings.register(ns, schema)` 已被 DSH 移除），并声明 `settings.configure({ auto: false })`。
- 全部 32 个 schema 字段加 `.volatile()` —— DSH 0.1.7 的硬要求，否则配置对客户端不可见。
- settings 命名空间由自定义的 `dafy-whale` 改为**插件条目 id** `dafy-whale-theme`（0.1.7 起命名空间即条目 id）。⚠️ 旧命名空间下的配置不再读取；此前均为默认值，实际影响为零。
- **新增 `peerDependencies` 版本声明**：`@deepseek-ai/dsh: ">=0.1.7-rc.1 <0.1.8"`。此前没有该字段，DSH 会跳过版本兼容检查，导致 0.1.7 的破坏性变更表现为**插件静默失效**而非明确报错。
- 护栏：新增「必须声明 dsh peer 范围」检查（`check-dsh` 16 → 17 项）；`check-schema-align` 适配 `Config` 导出与 `.volatile()` 访问器语义。
- 测试 63 → 64 项。

## 2.0.0 — 2026-09-20

- **新增「设置 → 海洋主题」面板**：品牌区 / 配色 / 背景与氛围 / 鱼群 / 每日鱼语 / 界面 / 重置，共 7 组 32 项可调，改动即时生效并持久化。
- 全局重置带二次确认：首次点击只进入待确认态（按钮转危险色），4 秒无操作自动取消，避免误点丢掉全部自定义。
- 鱼群的数量、速度、透明度、大小从写死改为可调；气泡数量与速度同。
- 主色可调，整套色阶自动派生；错误/成功/警告状态色保持不变。
- 新增仿官方构建版本徽章（默认隐藏，文字可自定义）。
- 新增整体缩放（同时作用于品牌标记、鱼群、气泡、背景水印）。
- **构建改造**：引入 TypeScript + 纯 `tsc`（无打包器），产物 `lib/index.js`（宿主 ESM）与 `lib/client.cjs`（客户端 ModuleLoader）；新增 DSH 契约校验（16 项）、schema 对齐校验（5 项），以及覆盖配置模型、客户端接线与宿主端的 `node:test` 测试。
- 运行时依赖仅 `@deepseek-ai/schemastery`（DSH 设置 schema 的要求）。
- ⚠️ 破坏性变更：入口从 `index.mjs` / `client.js` 变为 `lib/`；从 git 直接安装不再可用，请用 npm 安装。

## 1.2.1 — 2026-09-20

- **修复**：左上角「蓝色大肥鱼」重复显示 4 次。
- 品牌替换改用官方 `sidebar.brand.mark` / `sidebar.brand.name` 插槽，不再依赖 DSH 内部 CSS 类名。
- 修正顶部过时素材注释。

## 1.2.1-rc.0

- 发布前幂等守卫，避免重推 tag 时报错。

## 1.2.0

- 删除吉祥物，清除素材许可债务（tarball 4.6MB → 1.4MB）。
- 上架 npm，OIDC 自动发布。
