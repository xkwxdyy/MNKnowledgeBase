# MN KnowledgeBase 界面规范

更新：2026-11-02。

## 方向与范围

- 全部 HTML 沿用工作台结构，统一采用现有绿色强调、低饱和背景与系统中文字体。（用户确认）
- 页面功能、原生通信、保存配置和现有操作流程保持；演示与验收页面保留历史内容及证据边界。（用户确认）
- 评论按钮、删除入口与图标继续保持暂停调整，相关控件保留原有尺寸和字号；内容索引与辅助说明单独提高可读性。（用户确认）

## 品牌资产

- 保留 MN KnowledgeBase 名称、现有标志与运行资源。（用户确认）
- HtmlMD 生成内容的类型图标、预设样式及白色内容预览继续作为内容身份保留。（实施推断）

## 语义角色

共享变量在 `src/web/styles/workbench-tokens.css`，页面样式使用语义变量或兼容别名。

- `--color-canvas`、`--color-paper`、`--color-paper-2`：页面、内容与次级表面。（实施推断）
- `--color-accent`、`--color-accent-strong`：主操作、当前位置与选中状态；`--color-blue` 用于链接与辅助信息。（用户确认）
- `--color-red`、`--color-amber`、`--color-violet`：错误、警告与内容类型，状态同时保留文字或图标。（实施推断）
- `--color-focus`、`--color-focus-ring`：键盘焦点，独立于选中状态。（实施推断）
- `--font-body`：系统中文字体；标题与正文使用同一字族，技术标识使用 `--font-mono`。（用户确认）
- `--text-md` 为正文基准，辅助文字使用 `--text-sm`；避免使用小字补偿布局。（用户确认）
- `--space-*`、`--radius-*`、`--control-height`、`--control-touch`：统一间距、形状与控件尺寸。（实施推断）
- `--shadow-panel`、`--shadow-float`：分组与浮层；普通内容优先依靠间距和分隔线。（实施推断）
- `--dur-fast`、`--dur-medium` 与现有缓动：用于局部状态过渡，保留减少动态效果设置。（实施推断）

## 页面与组件

- `src/web/template-workbench.html`：表单、预览、分段选择与可见执行区的代表页面。（实施推断）
- `src/web/search.html`：搜索来源在独立区域内滚动，手动筛选折叠状态保持。（用户确认）
- `src/web/question-research-workbench.html`：窄屏标题与操作区分行，长标题不能被挤成逐字竖排。（实施推断）
- `src/web/proof-structure-workbench.html`：保留公式、媒体、目录、路线图及各自滚动区域。（用户确认）
- `.ui-icon`：通用 SVG 图标尺寸与线条；图标按钮保留悬停提示与无障碍名称。（用户确认）
- `resources/scene-workflow-design/html-demo/build.py`：从正式共享变量嵌入演示页面，显式明暗主题独立于系统设置。（实施推断）

## 验收约束

- 检查桌面、窄屏、平板分屏及亮色、深色；图形画布与宽表格允许在所属区域滚动。（用户确认）
- 评论内容选择、字段归属与移动选区规则保持，搜索不会因输入或清空自动展开筛选。（用户确认）
- 常规处理不新增 HUD；保存、失败恢复与原生通信分别验证。（用户确认）
- 浏览器模拟结果不替代 MarginNote 的 Mac 与 iPad 验收。（用户确认）
