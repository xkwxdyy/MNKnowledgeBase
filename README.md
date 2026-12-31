# MN KnowledgeBase

制卡遇到缺栏时，先查[模板字段修补](docs/template-field-repair.md)。场景核心 [KnowledgeBaseResearchCore.js](src/modules/KnowledgeBaseResearchCore.js) 只在本仓维护，MarginNote Templates 仅保存导出快照，禁止两处独立修改。

在 MarginNote 中检索知识卡片、按模板整理摘录，并编辑结构化评论。OCR 与 AI 检索按配置接入相应服务。

[开始使用](#开始使用) · [功能与工作台](#功能与工作台) · [本地检查与打包](#本地检查与打包) · [反馈问题](https://github.com/xkwxdyy/MNKnowledgeBase/issues)

![MN KnowledgeBase 功能示意：原文与摘录经过模板制卡，整理后的卡片可用于知识检索和来源定位。](assets/readme/hero.svg)

原文与摘录提供内容和来源；模板决定卡片类型与评论字段；搜索索引支持查找整理后的卡片。上图为功能示意，具体界面与可用操作取决于插件配置和宿主能力。

## 开始使用

1. 安装已有 `.mnaddon` 安装包，或按[本地检查与打包](#本地检查与打包)生成公共安装包，再导入 MarginNote。启用 MNUtils 和 MN KnowledgeBase；OCR、AI 等功能需要另外配置对应依赖与服务。
2. 打开知识库入口，选择需要检索的知识库根目录。公开源码不预设学习集、搜索看板或模板卡片。
3. 使用“索引主知识库”建立索引，再打开“可视化搜索”，尝试查询已知卡片并定位来源。
4. 需要模板制卡、结构化评论或自动化处理时，再配置对应模板、字段和处理范围。

插件身份、源码版本及声明的最低宿主版本以 [src/mnaddon.json](src/mnaddon.json) 为准。开发分支中的功能与正式安装包可能存在差异，最低宿主版本也不表示全部功能已在该版本完成验收。

## 功能与工作台

- **知识检索**：建立主知识库、文献归类或所选子脑图的索引，通过可视化搜索查找卡片。数学术语库提供词条、别名与检索规则；AI 找卡片另需模型配置。
- **模板制卡**：使用配置的卡片类型、字段模板与根目录整理摘录，保留来源关系。缺少所需模板或看板配置时，相关操作提示配置要求并停止。
- **评论编辑**：在评论管理界面中查看和处理卡片评论，并使用结构化字段与模板组织内容。
- **阅读与研究**：按配置进行 OCR、阅读跟随和卡片预处理，或打开问题研究、证明结构及定义归类等工作台。

各入口读取当前配置和宿主能力。MNUtils 提供共享运行能力，MNOCR、MNChatAI 等依赖按具体功能使用；本地打包不读取其他插件的源码。

## 本地检查与打包

构建环境需要 **Node.js 24**、`zip` 和 `unzip`。当前构建没有需要安装的 npm 依赖。在仓库根目录执行：

```sh
npm test
npm run pack -- --public
```

`npm test` 运行 `tests/manifest.json` 中的离线清单。公开构建依据 [build/payload.json](build/payload.json) 将每个 `source` 写入对应的包内 `target`，并核验 ZIP 完整性、条目清单和逐文件字节内容。安装包位于 `dist/`，名称中的版本取自插件清单；打包保留现有版本，不上传、部署或安装。

复核已有公共安装包时，在同一命令中使用 `--public --verify` 并提供实际安装包路径。跨仓库、浏览器和设备检查另见[测试说明](TESTING.md)，不计入普通离线回归。

<details>
<summary>运行配置与个人安装包</summary>

### 根目录、模板与看板

已有搜索配置继续通过 `KnowledgeBaseTemplate_SearchConfig` 读取。首次使用需要选择知识库根目录；通用术语库不预设个人笔记来源绑定。

模板和看板标识保存在 `KnowledgeBaseConfig.config.referenceNoteIds` 中：

- `templates` 以卡片类型为键，`htmlCommentTemplates` 以字段名称为键。
- `keywordTemplateNoteId`、`simpleClassificationTemplateNoteId`、`relatedLinksTemplateNoteId` 和 `searchBoardId` 分别保存对应模板或看板标识。
- `roots` 使用 `src/main.js` 中列出的根目录名称为键；`circularScanRootIds` 单独指定循环引用扫描范围。

配置完成后，通过 `KnowledgeBaseConfig.save()` 保存。已有显式配置优先于安装包引用，显式空值也保留。

### 个人引用与打包

仓库根目录中已被 Git 忽略的 `reference-note-ids.local.json` 可以保存模板、字段及根目录引用，文件结构与 `referenceNoteIds` 相同。`npm run pack` 检测到该文件时会生成带 `_personal` 后缀的个人安装包；公共安装包使用上方的 `--public` 命令。

自用候选包使用 `npm run pack:personal`。隔离构建时先将本地引用文件复制到构建目录根部。此入口会在配置缺失、缺少定义模板或默认知识库根目录、以及缺少术语来源绑定时终止。

使用其他配置文件时，在 `npm run pack --` 后提供 `--references` 和该文件的绝对路径。构建仅在临时副本中注入引用，公共源码保持不变；个人配置和个人安装包仅供本地使用。

复核个人安装包时，使用相同的引用配置，并将实际安装包路径传给 `--verify`。校验分别报告归档完整性、配置注入后的内容一致性和个人引用状态，不将个人包报告为与公共源码逐字节一致。

### 范围恢复与术语来源

个人引用配置的 `rootScopes` 支持 `researchProcessRootIds`、`literatureClassificationRootIds` 和 `circularScanRootIds`。首次恢复时，迁移留下的空范围采用个人包原范围，已有非空范围保留；恢复标记保存后，后续显式清空也会保留。

默认搜索根目录从 `roots.defaultKnowledgeBase` 恢复，已有搜索根目录、选择、顺序与搜索选项优先保留。本地与云端搜索配置独立校验，一侧损坏不阻止读取另一侧的有效配置。

`mathTermSourceNoteIds` 按术语义项编号保存原卡片来源编号数组。构建只恢复术语库资源中的来源绑定，不将映射复制到原生运行代码。公共包不含个人来源编号；术语库结构变化导致映射无法对应时，个人包构建停止。

### OCR 凭证

`ocrConfig.modelSource(source)` 可以提供 `url` 和 `apiKey`。订阅服务的 `apikey` 仅在请求端点与订阅端点一致时复用；缺少匹配凭证时，OCR 入口提示配置要求并停止请求。密钥仅保存在本机运行配置中。

</details>

<details>
<summary>证明合并与 Check 折叠</summary>

MNToolbar 的证明合并入口在全部合并、字段移动与链接清理结束后，自动折叠各来源卡片的主摘录、Check 之前的评论及 Check 本身。证明要点标题与 Check 之后的内容保留原展开状态。来源按原卡片和原评论序号跟踪，主摘录单独计入合并结果。

内容全部处理完成后才执行合并，不增加完成状态筛选。没有 Check 的来源卡片不新增折叠范围；同一来源卡片存在多个 Check 时，合并提前停止。

折叠通过宿主原生接口保存并读回核验。评论位置无法确认时，插件停止后续操作，并提示已经完成的合并和折叠数量。普通合并入口保持原有行为。

</details>

## 开发与验证边界

运行入口位于 `src/main.js`，主要逻辑位于 `src/utils.js` 和 `src/knowledgebaseWebController.js`。独立宿主模块位于 `src/modules/`，网页及其脚本和样式位于 `src/web/`，图标和搜索数据分别位于 `src/assets/` 与 `src/resources/search/`。打包沿用 MarginNote 所需的路径，例如 `src/web/search.html` 打为 `search.html`。维护脚本位于 `tools/`。

源码回归、跨仓库集成、浏览器模拟、包体检查和 MarginNote 设备验收分别记录。离线或浏览器检查不能证明 Mac、iPad 上的实际行为已通过验收；设备验证需要注明宿主版本和安装包。

问题可提交至 [GitHub Issues](https://github.com/xkwxdyy/MNKnowledgeBase/issues)，附上插件版本、MarginNote 版本、设备、复现步骤与预期结果。截图和日志应避开私有笔记与密钥。
