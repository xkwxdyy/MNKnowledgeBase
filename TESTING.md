# 测试说明

`tests/manifest.json` 明确列出离线、跨仓库和浏览器测试。所有保留的回归脚本均须归入对应清单。

## 离线回归

```sh
npm test
```

该入口要求 Node.js 24，依次运行离线清单中的脚本。测试不读取兄弟仓库或本机凭证文件。测试辅助数据使用合成卡片标识；基准测试辅助模块仅保留离线评分与候选构造函数。

公开持续集成执行离线回归和本地打包。`build/payload.json` 将 `src/` 下的文件路径映射到包内路径。测试通过 `tests/support/runtime-paths.js` 按包内路径读取源码。支持外部路径或解包输入的测试可用 `MNKB_TEST_ROOT` 指定输入目录。构建清单包含本地数学渲染资源。

使用 `npm run check:docs-hygiene` 运行 `tools/check-docs-hygiene.js` 检查现行文档。

`tests/proof-merge-check-fold-regression.js` 直接加载生产合并与折叠代码，覆盖多层父子、同级卡片、主摘录差异、重复内容、标题和后续评论保留、字段移动、链接清理、原生空值及来源字段变更，并检查异常中止和原生折叠读回。模拟测试不能替代宿主显示、展开和撤销验收。

修改普通制卡的卡尾归位后，运行 `node tests/trailing-text-proof-regression.js`。完整命题模板需覆盖只有链接、链接与手写交替、普通及合并图片、正文带内联链接、现有证明、独立 Markdown 链接列表和重复制卡。

归类树合并的离线回归分为运行流程、内容与通信检查。`definition-merge-runtime-regression.js` 串联真实数据建模、版本检查、前端方案和执行函数；`definition-merge-content-regression.js` 使用真实字段解析、合并、链接维护和评论提取函数，检查内容保留、缺失字段拒绝及异常传播；`definition-merge-bridge-regression.js` 检查重复请求和交换上下文。宿主卡片存取、部分字段移动及撤销注册使用隔离模拟，测试结果不代表设备验收。

## 跨仓库回归

```sh
npm run test:integration
```

运行前，通过 `MNKB_PROJECT_ROOTS` 环境变量提供 JSON 对象，并将各值设为对应项目的绝对路径。支持的键包括 `mntoolbar`、`mnutils`、`mnai`、`mnpinner`、`mnliterature`、`mncommentmanager`、`mathresearchos` 和 `internal`。`mntoolbar` 可指向包含 `xdyy_custom_actions_registry.js` 的插件目录或它的父目录。`internal` 指向包含 `build.zsh` 和 `fetch.zsh` 的 `Tooling/internal/workflows` 目录。`mathresearchos` 指向包含 `system/scripts` 的 MathResearchOS 根目录，供 `bridge-merge-python-receipt-regression.js` 通过 Python 3 验证真实 CLI 的回执对账与提交拦截。

该入口仅验证已配置源码的互操作契约。缺少路径配置时，测试明确失败；公开持续集成不运行该套件，不要求访问私有源码。

`definition-merge-workbench-regression.js` 还执行真实 Toolbar 注册回调，接入知识库的真实预检与打开函数，避免仅凭入口字符串和始终通过的预检模拟判断功能可用。

## 浏览器与设备验收

普通制卡修复须先在 Mac 验收候选包，覆盖与改动相关的常见卡尾排列，再交付 iPad 安装包。使用隔离卡片，先回读输入的原生评论类型和顺序，再用普通制卡入口核对字段归属、评论顺序、媒体标识及重复执行。记录 Mac 宿主版本、候选包摘要和验收结果。

浏览器脚本保留在 `tests/*.browser.mjs`。运行环境需另外提供 Playwright 或 Playwright Core，以及可用浏览器。脚本顶部记录对应环境变量。浏览器测试按包内路径加载网页及资源，并使用模拟原生接口，不能替代 MarginNote 的实际运行验收。

`definition-merge.browser.mjs` 通过 `DEFINITION_MERGE_PLAYWRIGHT` 指定 Playwright 模块，检查桌面与窄屏配对、预演、执行期间的操作限制、失败后刷新、回执匹配和交换限制。

Mac 和 iPad 验收应分别记录安装包、宿主版本、测试入口与观察结果。本次迁移没有自动安装或启动宿主应用。

## Bridge 制卡回执

普通 `makeCard` 和 `ensureTemplateFields` 可使用同学习集的独立普通控制卡，并在消息中加入 `resultMode=terminal`。例如 `mnknowledgebase?action=makeCard&noteId=<SOURCE>&resultMode=terminal`。通过卡片命令执行，保持控制卡独占。从同一次 `batch-get` 的 MNKB addon-values 读取匹配的请求原文、`bridgeRpcResultId` 与 JSON 终态。必须等 `bridgeRpcPending` 清除。普通直接广播和省略此参数的磁盘回执入口保持原用法。

同一次批读须确认已找到请求中的控制卡，且实际控制卡 ID 和学习集与请求一致。若 `bridgeRpcResultChunkCount="0"`，解析 `bridgeRpcResult`。若计数为 `"2"`，按下标拼接 `bridgeRpcResultChunk0` 与 `bridgeRpcResultChunk1` 后再解析 JSON。其他正数同样从下标 `0` 起读取，任一块缺失或类型异常时停止核验。确认 `bridgeRpcResultId` 和回执 `rpcId` 均等于提交编号，再核对 `requestMessage` 或 `requestDigest`、`action`、`targetNoteId`、`anchorNoteId` 和 `studySetId`。迁移后的 `resultNoteId` 可以不同于请求的 `targetNoteId`。

| 回执状态 | 核对依据 |
| --- | --- |
| `completed` | 核对实际 `resultNoteId`、学习集、`changed` 和 `fieldVerification`。换卡时只使用回执核实的新 ID。 |
| `skipped` | 执行器确认跳过。 |
| `deferred` | 待识别，未排队。识别结束后另用编号提交。 |
| `error` 或无可验终态 | 核对错误、源卡与可能的结果卡。若只是结果发布中断，独占原控制卡，以原编号及逐字相同的消息重新暂存，重播磁盘终态。业务状态未知时先对账。 |

`mergeSingleExcerpt` 只接受显式卡片命令，默认把唯一指定的物理摘录放在原生评论首槽。使用真正的物理 ID，在独立普通控制卡上先提交 `mnknowledgebase?action=mergeSingleExcerpt&mode=preview&noteId=<HOST>&sourceNoteId=<PHYSICAL_ID>`。文档摘录与学习集脑图卡分属两个原生身份时，插件核对当前学习集映射及引用卡反向指向的物理 ID。预检只写回执元数据。提交时同一控制卡另用编号，将 `mode` 改为 `merge`，加入 `previewRpcId`，并将预检中的 `targetRevision`、`targetCommentCount`、`targetChildIdsHash` 和 `targetSubtreeHash` 分别原样编码为 `expectedTargetRevision`、`expectedTargetCommentCount`、`expectedChildIdsHash` 和 `expectedTargetSubtreeHash`。成功和错误终态均回显可唯一解析的顶层 `mode`。外部评论列表的修订号不用于该命令。核对实际物理归属、首槽及原证明子树。遇到 `requiresUndo:true` 时保留现场及未决记录，先在隔离环境对账或执行获准的原生撤销，再读取原对象并核验恢复。

**主库启用前必先在隔离学习集完成一次真机合并与撤销首验。** 写入许可位于当前数据库的 `data/mnkb-organization/bridge-rpc/merge-single-excerpt-allow.json`，格式为含 `entries` 数组的对象。由本机维护者在许可中登记学习集、`scope`、宿主 `appVersion`、`appBuild`、`platform` 和验包报告中的 `candidateFingerprint`。首验仅登记 `scope=isolated`，实机确认相同构建和包后才可登记 `verified`。公开包、未授权构建、换包以及缺少验真字段均保持禁止写入。候选构建和离线回归与实机验收分别记录。

既有撤销与重做记录允许通过预检及正常提交。失败后仅在写前两栈均空、观察期间本管理器仅发出本请求的匹配开闭通知、撤销前只有可撤销项时，才自动撤销一次，并在保存前后核对原始快照。其余发生变更的失败保留待对账记录，返回 `BRIDGE_MERGE_ROLLBACK_UNVERIFIED`、`changed:null`、`requiresUndo:true`。预检若返回 `writeErrorCode: "BRIDGE_MERGE_UNDO_UNAVAILABLE"`，`undoDiagnostic` 记录分组深度、接口可用性和宿主撤销查询的类型及标量值。

写后模型根必须与预期集合精确相等。刷新前脑图只可保留合并前的完整投影或显示合并后的精确顺序。刷新后每轮先核对完整原生模型，包括首槽、旧评论、原文与证明子树，再读取脑图投影。模型核验通过后，若脑图仍为完整旧投影，终态保持待核验，最多等待一秒。模型出现差异即停止，成功时脑图必须严格匹配合并后的根顺序。跨原生调用周期后无法安全确证撤销归属，逾期或检查失败时保留待对账记录。终态错误中的 `mergeDiagnostic` 保留首错阶段、原因、未通过的检查与原生组和根节点计数等标量，回滚结果沿用原错误码。

`node tests/bridge-card-commands-regression.js` 使用原生对象替身，直接运行生产制卡和等待判断。覆盖同步完成、跳过、待识别、失败回读、替换后的卡片身份和请求重放。普通插件广播另由 `node tests/broadcast-make-card-regression.js` 覆盖。

`kbDispatchBridgeBroadcast` 读取控制卡上属于知识库插件的 `bridgeRpcPending`、`bridgeRpcId` 与 `bridgeRpcMessage`。当前请求须显式指定同一学习集的知识库目标。入口支持 `makeCard`（含不链接父卡的归类制卡）、`removeExcerptComment`、`mergeSingleExcerpt` 及 8 个低层卡片原语（`removeComments`、`moveComments`、`moveCommentToField`、`renewLinks`、`ensureProofApplicationLinks`、`toNoExcerpt`、`ensureTemplateFields`、`setWidth`）。跨插件消息和其他未列入白名单的动作不会出现在该入口。

写入证明或反例并归位后，在普通控制卡上写入 Bridge 请求，消息为 `mnknowledgebase?action=ensureProofApplicationLinks&noteId=<SOURCE_ID>`。`id` 是 `noteId` 的别名，须且只能提供其中一个。对该控制卡发起 `POST /notes/<CONTROL_ID>/addon-command`，传入 `addon: "marginnote.extension.mnknowledgebase"`、`commandId: "kbDispatchBridgeBroadcast"` 和 `confirm: true`。直接广播只在源卡自身是普通控制卡且已写入同一待执行请求时生效。概要源卡须通过独立的普通控制卡和显式卡片命令提交，无需 `allowSummary`。

命令扫描「证明」和「反例」栏中的原生、Markdown 和 HTML 链接。普通栏头和自定义栏头均结束当前栏位。HTML 评论含有真实的笔记锚点时按正文处理，`html` 和 `htmlText` 中的 HTML 注释均不计作引用。普通 URL 与带 `/summary/0` 等后缀的 URL 按同一卡片 ID 去重，比较时忽略大小写。「应用」栏已有任一形态的反链就会跳过。Bridge 命令始终跳过概要目标卡，包括请求带有 `allowSummary=true` 的情况。普通制卡和界面调用沿用既有的概要目标卡行为，只有显式传入 `skipSummaryTargets: true` 的调用才启用保护。

成功回执的 `resultNoteId` 是源卡 ID。`checked` 统计已检查的目标，`added` 统计已核验移入「应用」栏的链接，`skipped` 统计无需修改或已核验恢复原状的目标。写入失败且已核验恢复原状时，命令继续处理其它目标，成功写入仍会保存并刷新对应学习集。失败回执保留计数和 `failures`，每项包含 `targetNoteId` 与 `errorCode`。新增操作共用一个原生撤销组。

若无法核验回滚，命令立即停止，返回 `BRIDGE_PROOF_BACKLINK_ROLLBACK_UNVERIFIED` 和 `saved: false`，并省略数据库保存和刷新。此时 `checked` 包含未能恢复的目标，`skipped` 不包含该目标，先前的 `added` 只表示当时已核验写入，现场可能仍有未保存变更。先检查或撤销本次操作，再决定是否重试。宿主保存失败时返回 `BRIDGE_DATABASE_SAVE_FAILED` 和 `saved: false`。使用 `node tests/bridge-proof-application-links-regression.js` 验证栏位边界、概要槽位、回滚、回执和重放。

控制卡上的 `bridgeRpcResultId` 与请求编号一致时，可读取 `bridgeRpcResult` 中的终态 JSON。同一回执也保存在本机的请求回执目录中。使用有效的普通控制卡提交时，缺失或无效参数返回 `BRIDGE_INVALID_PARAMS`，源卡不存在或不在当前学习集返回 `BRIDGE_TARGET_UNAVAILABLE`。

概要卡片的 `ensureTemplateFields` 从配置模板复制原生 RTF 栏头，并替换由旧版生成的无 RTF 同名栏头。单卡仅升级已有栏头时，使用 `ensureTemplateFields&noteId=<ID>&noteType=命题&allowSummary=true&repairExistingOnly=true&setColor=false`。已是原生 RTF 的栏头会跳过。验收时核对三条 `/summary/0` 和摘录 `LinkNote` 的绝对槽位、原有正文和媒体，以及原生 RTF 字节。

`removeExcerptComment` 要求宿主 `noteId`、单条物理 `excerptId`、一基 `index`、`expectedCount`、宿主原生评论 `expectedRevision` 和 `mode`。先以 `mode=preview` 验证宿主和来源，预览只记录回执。确认后以新请求编号和当前版本提交 `mode=remove`。命令仅处理宿主持有的单条文档摘录 `LinkNote`，写后核对其余原生评论的内容和顺序。该命令只从卡片 Bridge 调用。原有批量 `removeComments` 继续拒绝所有 `LinkNote`。专项测试覆盖旧版本、错行、重复标识、非摘录、撤销分组回调和写后不一致。

概要卡原位 RPC 接受显式 `allowSummary=true` 或 `allowSummary=1`。支持 `makeCard`、`ensureTemplateFields`、`moveComments`、`moveCommentToField`、`removeComments`、`renewLinks` 和 `setWidth`。缺少授权时隐藏命令，直接执行返回 `BRIDGE_SUMMARY_OPT_IN_REQUIRED`。删除或移动原生 LinkNote、概要 URL 评论返回 `BRIDGE_SUMMARY_LINK_PROTECTED`，进入受保护前缀返回 `BRIDGE_SUMMARY_LINK_POSITION`。概要卡制卡沿用原卡 ID，只在链接区后补栏，原位整理标题、颜色与普通链接，按选项加入复习并更新索引。改宽通过独立的 `setWidth`。整卡迁移 `toNoExcerpt` 返回 `BRIDGE_SUMMARY_MIGRATION_UNSAFE`，定向摘录仅开放已验身份的 `mode=preview`。保存后重新读取概要卡并核对链接身份与顺序。

回执保存在宿主本机数据库目录的 `data/mnkb-organization/bridge-rpc/` 下，按 `rpcId` 对账。只有回执进入 `completed` 并包含已核对的 `resultNoteId` 才能按完成处理。`skipped` 表示此次未执行动作，`deferred` 表示后台识别尚未完成且本次未排队。识别完成后用新编号提交。`running` 或 `error` 时先检查现场，再决定是否重试。已记录的编号不会再次执行。HTTP 请求成功或命令从菜单消失均不足以确认写入。

对于 `setWidth` 原语（默认 `1072`，支持 `200`–`4000`），所有宽度统一调用原生 `StudyController.setMindMapNodeWidths([{ noteId, width }], notebookId)`，不再复用批量导入专用的 `setNewImportedCardWidth` 报错文案，且 Bridge RPC 后台日志关闭弹窗（`showHUD = false`）。回执附加结构化字段 `width`、`applied`、`changed`、`unchanged`、`updated`、`skipped`、`reason` 与 `nativeResult`：正常改宽为 `state: 'completed'` 且 `changed: true`；卡片已达目标宽度（`ok: true, updated: 0` 且无非幂等跳过）按幂等成功记为 `state: 'completed'`、`applied: true`、`changed: false`、`unchanged: true`；当折叠、未挂载、宿主不支持或学习集不一致导致节点被跳过时，记为 `state: 'skipped'`、`applied: false`、`changed: false` 并保留 `skipped` / `reason` / `nativeResult`，不弹窗报错。因宿主 JSB 仅暴露 `StudyController.setMindMapNodeWidths`（`MbBookNote` 无直接宽度属性），折叠/未加载子卡不会自动展开父分支或抢夺焦点。
