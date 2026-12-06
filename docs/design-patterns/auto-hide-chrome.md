# 设计范式：顶部栏自动收起（AutoHideChrome）

## 适用场景

模块顶部有一组“辅助操作区”（工具栏、搜索栏、过滤条等），希望默认收起、把垂直空间还给内容；鼠标靠近顶部时再临时展开。Abstract Folder 是第一个使用者，后续模块可以直接复用同一套控制器，不需要重写计时器、焦点和边界判断。

## 行为契约

| 状态 / 操作 | 行为 |
| --- | --- |
| 开启开关 | 顶部栏立即收起，内容区上移 |
| 鼠标在 host 顶部 `topZonePx` 内停留 `expandDelayMs` | 展开；中途移出顶部则取消 |
| 鼠标在展开后的 target 矩形内 | 保持展开，不因计时器收起 |
| 鼠标移出 target / host | 延迟 `collapseDelayMs` 后收起 |
| target 内有焦点（搜索框输入等） | 保持展开，失焦后才允许收起 |
| 关闭开关 / 销毁 | 立即展开，移除 `inert`、`aria-hidden` 和收起类 |

默认参数：

- `expandDelayMs = 600`
- `collapseDelayMs = 280`
- `topZonePx = 16`

这些参数是控制器的选项，调用方可以按模块调整，但建议保持“展开慢一点、收起快一点”，避免鼠标穿过顶部时闪烁。

## 实现位置

- 控制器：`modules/shared/autoHideChrome.ts`
- 单测：`modules/abstract-folder/tests/auto-hide-chrome.test.ts`
- 第一个接入方：`modules/abstract-folder/src/ui/view/abstract-folder-view.ts`
- 设置项：`modules/abstract-folder/src/settings.ts` 的 `autoHideTopBars`，设置页在 `Toolbar & search` 分区

控制器会向 target 所在的 `Document` 注入一次 `.myobs-auto-hide` 样式，因此不依赖根 `styles.css` 的合并顺序；弹出窗口（popout）也会注入到自己的 document。

## 接入方式

```ts
import { AutoHideChrome } from "../../../../shared/autoHideChrome";

// 1. 把需要一起收起的顶部栏放进一个 target 容器
const chromeEl = this.contentEl.createDiv({ cls: "abstract-folder-chrome" });
const toolbarEl = chromeEl.createDiv({ cls: "abstract-folder-toolbar-container" });
const searchEl = chromeEl.createDiv({ cls: "abstract-folder-search-header" });

// 2. host 传视图内容根节点，target 传顶部栏容器
this.autoHideChrome = new AutoHideChrome({
  host: this.contentEl,
  target: chromeEl,
  enabled: this.settings.autoHideTopBars,
});

// 3. 顶部栏内容变化（显示/隐藏搜索栏、增删按钮）后同步高度
this.autoHideChrome.refresh();

// 4. 视图关闭时销毁监听器和计时器
this.autoHideChrome.destroy();
```

设置变化时调用 `setEnabled(value)` 即可，不需要重建整个视图：

```ts
this.autoHideChrome?.setEnabled(this.settings.autoHideTopBars);
```

## DOM / CSS 约定

- target 必须是 host 的子节点。
- target 建议只包“要一起收起的条”，不要把文件列表、标题一起包进去。
- target 的子元素保持普通块级布局即可；控制器用 `max-height` + `opacity` 做收起动画。
- 控制器注入的类名：
  - `.myobs-auto-hide`：启用状态的基础类（`overflow: hidden`、`flex: 0 0 auto`、过渡）
  - `.myobs-auto-hide-collapsed`：收起状态（`max-height: 0`、`opacity: 0`、`pointer-events: none`）
  - CSS 变量 `--myobs-auto-hide-height`：展开时的实际内容高度，由控制器测量
- 不要把 target 放进自身会滚动且需要 sticky 的容器；target 应位于滚动内容之外。

## 为什么不用纯 CSS

只靠 `:hover` 无法满足“顶部停留一段时间才展开”“展开区域内不收起”“搜索框聚焦时不收起”这三个条件。控制器把“指针位置、焦点、计时器”统一在一个状态机里，避免每个模块各自写一套容易互相冲突的 hover 逻辑。

## 可访问性

- 收起时 target 设置 `inert` 和 `aria-hidden="true"`，避免键盘 Tab 进入不可见按钮。
- 展开时移除这两个属性。
- 触摸设备在顶部按下会立即展开，不依赖 hover。
- 开启自动收起后，键盘用户无法通过 Tab 直接进入收起状态的顶部栏；如果模块需要完整的键盘访问，应在模块内提供一个“显示顶部栏”的命令或快捷键，再调用 `setEnabled(false)` 或临时展开。

## 验证清单

1. 开启开关后，顶部栏收起，内容区没有空白占位。
2. 鼠标从内容区移动到顶部，停留约 600ms 后才展开；快速穿过不会展开。
3. 鼠标在工具栏与搜索栏之间移动、在搜索框内输入时不收起。
4. 鼠标移出顶部栏约 280ms 后收起；移回立即取消收起。
5. 搜索框聚焦时移开鼠标不收起，失焦后按延迟收起。
6. 关闭开关立即展开，`inert` / `aria-hidden` 被移除。
7. 切换视图或重载插件后设置仍生效。
