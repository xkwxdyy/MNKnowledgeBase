# 卡片整理计划

少量卡片整理采用局部计划：根据已有索引提供卡片编号和预期标题，导入时核对选定卡片及必要父子关系，预览后执行。该流程不要求导出完整学习集。原完整计划与跨批工作流继续作为独立命令行协议保留；相同标题不能代替编号核验。

## 局部计划与菜单入口

知识库主菜单的“导入整理计划”接收 `mnkb.scoped-plan.v1`。文件不含设备快照；编号来自已有索引，原标题必须与设备实时状态精确匹配。全部编号必须属于当前学习集，预览后切换窗口、学习集或修改相关标题、父子结构会阻止旧预览执行；正文和摘录不属于位置操作的预检条件。

```json
{
  "schema": "mnkb.scoped-plan.v1",
  "requestId": "small-organization-001",
  "relationMode": "preserve-fields",
  "indexSources": ["intermediate"],
  "operations": [
    { "op": "rename", "noteId": "CARD_ID", "expectedTitle": "原始标题", "title": "新标题" },
    { "op": "move", "noteId": "OTHER_CARD_ID", "expectedTitle": "待归类卡片", "targetParentId": "PARENT_ID", "expectedTargetTitle": "目标归类" }
  ]
}
```

每批最多3项操作，最多核验64张相关卡片。子树、祖先路径和父子清单的读取规模有上限，超出时拒绝，不截断。预览明确显示原父级及目标父级。首版只更改标题和物理父子位置，所属等模板关系字段保持原状；共享来源卡片与合并内部卡片受到保护，不支持新建、删除或合并。

执行前再次核对卡片身份、标题和父子结构；不读取或比较正文、评论、图片和摘录底层引用，旧摘录引用是否有效不构成位置操作的前提。每步回读实际标题或位置结果，使用同一个原生撤销组。回执和恢复依据保存在当前数据库的 `data/mnkb-organization/scoped/`。相同请求编号与相同计划不会重复执行，失败或部分执行的回执需要检查，不能靠重复导入继续写入。该回执是操作依据，不等同于独立原生版本备份。

`indexSources` 只刷新所选来源中已经收录的受影响卡片，不把未收录卡片加入索引；空数组表示不更新索引。索引失败与卡片修改结果分别记录，不重试卡片修改。文件选择取消时，菜单任务立即返回；旧选择回调受序号限制，不能覆盖后续预览。

完整快照的原生数据库副本导出在 Mac 实测出现长时间同步阻塞，因此菜单中的完整快照导出暂时暂停，旧完整整理计划及创建计划也不从菜单执行。少量整理不应再要求整集导出。下面的完整快照和跨批说明仅适用于旧命令行协议。

## 章节预备计划（`mnkb.chapter-prep.v1`）与宿主工程不变量

“导入预备 / 原子卡 / 整理计划”入口创建的卡片不自动加入复习，包括章节预备包与原子卡片包；知识学习、课题研究场景均遵守相同规则。导入不移除既有卡片的复习状态，普通制卡与手动加入复习仍遵循原有规则。

主菜单的“导入整理计划（文件）”与“从剪贴板导入章节预备包”同时支持 `mnkb.chapter-prep.v1`（实现位于 `src/modules/KnowledgeBaseChapterPrep.js`）。该协议在单个请求内完成既有卡片局部整理（`scopedCleanups`）、`$slot` 归类与叶子空壳建卡（`newClassifications` / `newLeafShells`）、真实卡片 ID 内存回填及 `MNPinner` `pinExport` 推送，全链路必须遵守以下宿主实现不变量：

1. **真实模板卡克隆合并（严禁手写 HTML 字段）**：新建角色卡片与空壳（含 `KnowledgeBaseChapterPrep.createEmptyShell` 与 `KnowledgeBasePlanCreate`）必须通过 `getEmptyCardTemplateSpec` 预检并调用标准 `makeCard` / `mergeTemplate` 克隆合并已配置的真实模板卡片，绝不使用 `appendHtmlComment` 构造 `<span style="font-weight:bold">` 伪字段头；重复制卡时对已具完整模板字段的卡片保持末尾新增正文原位。旧异常导入伪字段的无损克隆修补见 [template-field-repair.md](template-field-repair.md)。
2. **脑图宿主卡片 `Group ID` 归一与来源区分**：所有非 `$slot` 输入编号统一通过 `realGroupNoteIdForTopicId(studySetId)` / `groupNoteId` 解析至脑图宿主卡片 `Group ID`，并在事务内剥离合并子摘录残留的幽灵 `parentNote`；既有卡片按纯 `ID` 锚定（预期标题/旧父级差异仅记 `metadataDrift` 日志，不阻断预检）；`originNoteId` 指向外部文档 PDF 摘录（`document-excerpt`）时允许正常挂载子卡与改名，仅同学习集引用卡（`same-study-set-reference`）拦截直接改名。
3. **新建导入标准宽度 `1072`**：仅对本次新建的导入卡片在同一同步 `MNUtil.undoGrouping` 内调用 `setNewImportedCardWidth`（`StudyController.setMindMapNodeWidths`）设为 `1072`；幂等复用、字段修补、普通制卡与回执重放保留既有宽度，详见 [import-card-width.md](import-card-width.md)。
4. **严格 JSON 可序列化与单撤销组隔离**：`preview()` 返回对象与 `Runtime.writeJSON` 落盘对象均须先通过 `KnowledgeBasePlanCore.canonical` 严格校验，可选字段未启用时直接省略键名（禁止写入 `undefined`）；4 阶段 `MNNotification` 进度提示置于同步 `MNUtil.undoGrouping` 之外，确保整批原生变更可单次撤销/重做。
5. **`MNPinner` 联动目标、授权前置与备份恢复**：推送载荷使用 `importPlacement: "current"` 默认追入 `MNPinner` 当前文件夹，由 `MNPinner` 在事务前异步完成/等待订阅授权（`preparePinImportAccess`）并写入固定备份 `data/mnpinner/last-pin-import.json`；收到 `MNKBChapterPinnerReply` 确认后记录 `targetNodeId`，已完成回执重放时锁定该 `targetNodeId` 避免跨目录重复导入。

## 支持范围

整理计划 `mnkb.organization-plan.v1` 支持 `move` 和 `rename`。`move` 移动完整卡片及子树，可以指定兄弟位置；`rename` 保存给定的完整标题。全部操作限定在同一学习集。卡片编号、正文、评论及摘录媒体保持；正式模板卡片按照既有规则同步自动归属，人工归属与其他关联受到保护。

新建卡片采用独立的 `mnkb.create-plan.v1` 格式。新卡片必须指定角色、标准字段、标题、父级、索引来源和空正文状态。跨批工作流可以先新建，再依据实际生成的编号移动和重命名旧卡片。

删除、合并及移动到空的顶层目标不属于整理计划。来源关联卡片可以作为移动来源或顺序锚点，其共享标题和正文内关系保持，不能作为可写的分组目标。合并内部对象不能作为独立卡片修改。不支持的对象或操作在预检阶段拒绝。

## 准备环境与完整快照

Mac 需要启用本机 Bridge、MNUtils 和 MN KnowledgeBase，并打开目标学习集。命令行工具使用 Python 3 标准库和 Node.js 24；连接仅限本机回环地址。

在项目目录执行：

```bash
mkdir -p .tmp/organization-work
python3 -B tools/organization-plan.py export \
  --output .tmp/organization-work/snapshot.json
```

快照包含完整父子关系、有序子卡、标题、原始评论、摘录记录及修订摘要。合并内部记录保存在所属卡片的 `archive[编号].mergedRecords`，不计作脑图根节点。无标题卡片和图片摘录也进入清点范围。搜索索引用于检索及更新现有条目，不能代替完整清点。

当前写入采用 `mnkb.organization-snapshot.v2`。`roots` 表示无序的根节点集合，按编号排序形成稳定的文件表示；原生学习集清单未提供可靠的根节点位置顺序。`children` 继续逐项保存真实子卡顺序。该格式不描述根卡片的画布位置，不支持指定根节点插入位置。

旧 `mnkb.organization-snapshot.v1` 及其计划、快照与回执可以只读核验，原来的根数组顺序和摘要保持。旧格式不能进入移动、改标题、创建卡片或索引重试；需要重新导出完整 v2 快照并生成新的计划和工作流。计划及创建协议仍使用各自的 v1 名称，写入资格由其中完整的 `before.schema` 明确决定。v2 投影包含快照 schema，历史 v1 投影保留原有字段，混用版本的前后快照会被拒绝。根卡片移入其他父卡后的恢复提示要求使用原生版本恢复，不把规范编号顺序当作物理位置。


`archive`、回执、别名映射和工作流状态包含本地私人数据，不应提交到公开仓库。数据自动发现存在歧义时，显式传入全局参数 `--data-dir`，指向目标数据库的 `data/mnkb-organization` 目录。

全局参数 `--timeout` 控制持久结果的轮询等待，默认 60 秒，允许大于零且不超过 7200 秒的有限值。大批创建、整理或索引恢复可以在子命令前增加 `--timeout 7200`。只读 HTTP GET 的等待上限为 180 秒，写入 POST 仍为 25 秒；延长轮询只等待已提交请求的结果，不会重发写入。命令清单查询、POST 尝试及结果核对分别持久记录在 `client-transports/`。查询失败且尚未尝试 POST 时会明确报告未提交；POST 已尝试但结果未确认时保持未知状态。`post-started` 在调用前保存，表示后续结果必须按可能已提交处理，不能证明宿主已经执行。未发送 POST 的结论只适用于包含该阶段证据的新调用，不追补旧请求的缺失证据。

## 移动与标题修改

根据调整方案和实际编号创建操作文件：

```json
{
  "requestId": "measure-organization-001",
  "operations": [
    { "op": "move", "noteId": "source-card-id", "targetParentId": "category-card-id" },
    { "op": "rename", "noteId": "source-card-id", "title": "【定义 >> 测度论】测度空间 (X, Σ, μ)" }
  ]
}
```

示例编号需要替换为完整快照中的真实编号。每份新方案使用新的 `requestId`；相同编号不能代表不同方案。

新增标题需要使用完整的 Unicode 字符。链接文字的共同前缀按 Unicode 码点比较，避免拆开 `𝒜`、`𝔐` 等数学字符的代理对；新写标题会预检，Markdown 内联链接也会在格式化时校验并拒绝孤立代理项。旧快照和原始归档继续按原值保存。

```bash
python3 -B tools/organization-plan.py prepare \
  --changes .tmp/organization-work/changes.json \
  --output .tmp/organization-work/plan.json
python3 -B tools/organization-plan.py preview .tmp/organization-work/plan.json \
  --output .tmp/organization-work/preview.json
python3 -B tools/organization-plan.py apply .tmp/organization-work/plan.json --confirm \
  --output .tmp/organization-work/receipt.json
```

`prepare` 自动读取当前完整快照并运行宿主预检。`preview` 保存具体标题、父卡和顺序变化。首次 `apply` 取得并核验原生版本点，再发送正式执行请求。`--confirm` 表示执行已经审阅的方案。已有输出文件受到保护，命令拒绝覆盖。

`move` 可以增加 `beforeSiblingId`，指定目标父卡下的直接子卡作为顺序锚点：

```json
{ "op": "move", "noteId": "source-card-id", "targetParentId": "category-card-id", "beforeSiblingId": "next-card-id" }
```

显式指定 `"beforeSiblingId": null` 表示放到末尾。同父移动省略该字段时保持原顺序。操作按文件顺序执行，每项操作都根据前序操作后的结构校验。同一卡片可以移动并重命名，每种操作在同一批内最多出现一次。

标题修改不会隐含制卡、转换摘录、改写正文或合并知识点。普通来源卡片重命名时，预览列出同步变化的引用标题；来源关联卡片的标题不能通过该入口直接修改。图片摘录可以只调整脑图位置，继续保留空标题和原媒体。

## 新建空正文卡片

创建配置必须显式列出 `syncRelations`、`indexSources` 和各角色的标准颜色、字段。角色支持归类、定义、命题、例子、反例、思想方法、问题，以及没有模板字段的 `plain`。正式角色的标题必须能被既有模板规则识别；“问题”的标准颜色为 `12`，不能仅凭颜色推断角色。

创建规格示例：

```json
{
  "schema": "mnkb.create-spec.v1",
  "requestId": "measure-create-001",
  "profile": {
    "schema": "mnkb.create-profile.v1",
    "syncRelations": true,
    "indexSources": ["intermediate"],
    "types": {
      "归类": { "colorIndex": 0, "fields": ["所属", "相关思考", "包含"] },
      "定义": { "colorIndex": 2, "fields": ["相关思考", "相关链接"] }
    }
  },
  "nodes": [
    { "alias": "MEASURE", "type": "归类", "title": "“测度论”相关命题", "parent": null, "contentState": "empty" },
    { "alias": "MEASURE-SPACE", "type": "定义", "title": "【定义 >> 测度论】测度空间 (X, Σ, μ)", "parent": { "alias": "MEASURE" }, "contentState": "empty" }
  ]
}
```

父级可以为 `null`、`{"noteId":"现有编号"}` 或 `{"alias":"本批较早创建的别名"}`。父级别名按依赖排序。新建根卡片的位置由宿主确定；v2 核验根节点成员和完整有序子树，不依据学习集清单的枚举顺序推断物理位置。正文固定为 `empty`，仅建立所列标准字段；数学条件等外部规划元数据不能直接传入正式节点配置。

`syncRelations:true` 按正式模板规则同步所属和反向关系。既有父级必须同集、可写，并具有相应标准反向字段；普通裸根不能被隐式补写模板。需要正式归类容器时，先创建 `parent:null` 的归类卡片，再创建子卡片。`syncRelations:false` 仅建立物理父子结构。

索引来源必须显式指定，可以为空数组，或选择 `main`、`intermediate`、`history-card`、`literature-classification`。创建完成和索引完成分别记录；空标题或不符合检索资格的卡片应准确跳过或移除旧条目。

部分学习集会由宿主自动给新普通卡片分配文档载体。此时配置需要增加 `nativeCarrier:{docMd5,startPage:0,endPage:0}`，文档摘要必须来自当前完整基线中的实际记录。该配置只核验平台元数据，不清空文档来源，也不将自动载体当作摘录内容。缺省配置继续要求新卡片没有文档载体。

```bash
python3 -B tools/organization-plan.py create-prepare \
  --spec .tmp/organization-work/create-spec.json \
  --output .tmp/organization-work/create-plan.json
python3 -B tools/organization-plan.py create-preview .tmp/organization-work/create-plan.json \
  --output .tmp/organization-work/create-preview.json
python3 -B tools/organization-plan.py create-apply .tmp/organization-work/create-plan.json --confirm \
  --output .tmp/organization-work/create-receipt.json \
  --aliases .tmp/organization-work/create-aliases.json
python3 -B tools/organization-plan.py create-status measure-create-001 \
  --output .tmp/organization-work/create-status.json
```

实际生成的编号来自持久创建回执，并保存到别名映射。结果未知时只查询回执，不重复创建。索引失败可以使用 `create-retry-index 请求编号 --confirm --output 新文件`，该命令不会重新创建卡片。

## 跨批工作流

工作流将规划文件、显式映射和创建配置编译为数据方案，执行前需要审阅范围文件 `mnkb.organization-workflow-scope.v1`。范围字段包括：

| 字段 | 含义 |
| --- | --- |
| `workflowId`、`studySetId` | 工作流编号和唯一目标学习集 |
| `mode` | `isolated-projection` 用于隔离测试；`explicit-scope` 用于明确批准的正式范围 |
| `planningHash`、`profileHash` | 原始规划对象和创建配置对象的规范化摘要 |
| `approvedSourceIds`、`approvedAliases` | 获准处理的旧卡编号和新建别名 |
| `mapping` | 规划编号到实际学习集编号的一对一映射 |
| `approvedReviewIds` | 可选，已经单独审阅待核条件的旧卡编号 |
| `forbiddenNoteIds` | 可选，隔离测试禁止写入的业务编号 |

规范化摘要由 `KnowledgeBasePlanCore.canonical` 和 SHA-256 计算，不等同于原始文件字节摘要。隔离测试必须显式映射到测试学习集编号；原始业务编号受到禁止写入检查。标有 `approvedForProduction:false` 的创建项不能通过正式范围批准。

对 v3 规划执行准备和预览：

```bash
python3 -B tools/organization-plan.py workflow-prepare \
  --planning .tmp/organization-work/planning.json \
  --scope .tmp/organization-work/scope.json \
  --profile .tmp/organization-work/create-profile.json \
  --output .tmp/organization-work/workflow.json
python3 -B tools/organization-plan.py workflow-dry-run .tmp/organization-work/workflow.json \
  --output .tmp/organization-work/workflow-preview.json
python3 -B tools/organization-plan.py workflow-apply .tmp/organization-work/workflow.json --confirm \
  --state .tmp/organization-work/workflow-state.json
python3 -B tools/organization-plan.py workflow-status .tmp/organization-work/workflow.json \
  --state .tmp/organization-work/workflow-state.json
```

仅新建的批量任务可以将 `--planning` 和 `--profile` 替换为 `--creation-spec 文件`；创建规格内仍须有完整的显式配置。

工作流先按父级依赖新建，持久核对别名与原生创建回执，再依照有效的标题和父级差异生成移动与重命名。延期条目的 `proposedParentId` 只作审阅记录，不会成为实际操作；保护条目保持原始标题和父级。工作流不会顺带重排无关兄弟卡片。

每批均重新取得完整 `before`，按操作数量、投影预算和文件大小拆分。预览只作确定性模拟，不声称宿主已经接受全部批次。状态及其相邻的 `.files` 目录保存规划、初始快照、各批计划、真实回执、执行后快照和别名映射，必须共同保留。同步撤销组内逐步重读受影响卡片、父子边、正式关系目标、引用显示及合并内部档案，并执行完整投影校验；批末关闭旧的来源核验作用域，重新读取全部原生记录，与累计状态精确核对。范围外副作用会使批次失败并要求恢复。工作流首写前自动捕获索引来源，并创建一个贯穿全部批次的原生恢复点。

重复执行相同工作流会核对回执链、别名映射和最终状态；已完成任务不会重新创建或修补卡片。未知批次只查询持久回执。`workflow-status` 不提交新批次，也不自动重试索引；显式再次 `workflow-apply --confirm` 才能处理允许继续的阶段。发生了外部卡片修改或原生恢复后，旧工作流不能继续派发卡片修改。

## 查询、原生恢复与索引恢复

独立整理计划可以查询回执或仅重试索引：

```bash
python3 -B tools/organization-plan.py status measure-organization-001 \
  --output .tmp/organization-work/status.json
python3 -B tools/organization-plan.py retry-index measure-organization-001 --confirm \
  --output .tmp/organization-work/index-retry.json
```

卡片修改成功但索引失败时，卡片状态为 `complete`，索引状态单独为 `failed`。索引重试要求当前卡片仍符合执行后快照。继续工作流只查询失败索引的状态，不会隐式发送重试；工作流停留在 `needs-index`，核查后须显式执行 `retry-index` 或 `create-retry-index`。已经收录的旧卡片更新原有来源，未收录卡片不会被默认添加到全部来源。父卡标题或位置变化时，流程还会刷新原有来源中需要从祖先推断类型的后代；标题已经标明类型的后代保持原索引。卡片数据发生变化的条目始终刷新，缓存失效仅作用于内存。

原生批次使用同步撤销组，可立即使用宿主撤销和重做。跨重启或部分失败恢复采用保存的原生版本点。先在宿主中切离目标学习集，再恢复独立回执或工作流状态所绑定的版本：

`recover` 只恢复回执绑定的原生版本，不执行旧整理计划。版本查询前、恢复发送前和恢复后会分别通过专用只读入口的 `identity` 请求核对实际数据库目录；该请求不导出完整学习集，也不修改卡片。目标学习集需要切离，控制卡可以位于同一资料库内的其他学习集。缺少数据库绑定的历史回执需要显式提供准确的 `--data-dir`；数据库绑定、学习集或版本编号不符时拒绝恢复。每次身份核验使用新的传输编号。Bridge 恢复接口不接受预期数据库参数，因此客户端核验不能提供服务器端原子的跨库保证；恢复发送后无法确认身份时，结果保留为未知状态。旧 v1 回执仍可用于明确确认的原生恢复，但新的索引协调不能复用旧 v1 捕获。原生恢复与索引恢复分别保存结果，超时保持未知状态，不自动重发。


```bash
python3 -B tools/organization-plan.py recover .tmp/organization-work/workflow-state.json --confirm \
  --output .tmp/organization-work/native-recovery.json
```

目标仍在窗口中打开时，宿主明确拒绝恢复。恢复请求只发送一次；传输结果未知时保存 `unknown`，不能据此重新发送。`recover` 仅恢复原生学习集，结果中的 `nativeOnly:true` 和 `indexStatus:pending` 明确表示插件索引尚待处理。

带有首写前索引捕获记录的工作流，原生恢复成功后重新打开目标学习集，再执行：

```bash
python3 -B tools/organization-plan.py workflow-reconcile-index .tmp/organization-work/workflow.json \
  --state .tmp/organization-work/workflow-state.json \
  --recovery-result .tmp/organization-work/native-recovery.json --confirm \
  --output .tmp/organization-work/index-recovery.json
```

索引恢复核对工作流摘要、捕获摘要、学习集和原生版本编号，要求全部旧卡片的可见编号、根节点集合、有序子卡、父子结构和标题恢复到 v2 基线，并要求绑定创建回执中的新增编号在原生数据库中已经不存在。验证通过后，旧卡片只按捕获时的来源执行只读刷新，已回滚新卡片只从创建配置指定的来源移除。其他学习集的增量索引条目和删除标记受到前后核验。

索引恢复逐项持久保存进度，并固定首次原生恢复后的完整原始修订。开始和结束均进行完整快照核验，每次索引任务前后核对目标完整原生档案、共享来源和当前学习集；移除任务还要求新增编号在全库中仍不存在。失败后可以再次执行相同命令，仅继续索引任务；该命令不发送原生恢复、创建或卡片修改。插件只读回服务管理目录中的捕获和创建回执，不接受任意恢复文件路径。没有首写前捕获记录的独立计划或旧工作流不能补造索引恢复基线。原生卡片在失败后发生变化时，恢复重试会拒绝采用变化后的状态作为新基线。完成回执还保存受管理索引条目及删除标记的摘要；再次执行相同命令时必须与该摘要一致，否则拒绝报告成功，也不自动重建。缺少该摘要的历史完成回执仍可读取，但不能直接作为已核验的恢复重放结果。

宿主版本恢复可能改变评论布尔值等原始表示。索引恢复将结构和标题核验与 `rawRevisionMatched` 分开记录，不声称原始归档完全相同。索引操作前后仍要求恢复后完整原始快照精确不变。后续卡片修改需要重新导出并生成新方案。实机冷重连还曾改变原生来源事实中的 `zType`，即使正文和结构相同，旧计划仍会因原始修订变化而失效；未知原生字段不会被自动归一化。

## 菜单、持久协议与容量

当前知识库主菜单只接受上述局部整理计划，完整快照导出暂时暂停。旧完整整理计划、创建计划、自动原生版本点、跨批工作流和索引恢复仍属于命令行协议，不应作为已通过 iPad 菜单验证的功能。

常驻 Bridge 命令为 `mnkbOrganizationExport`、按请求绑定的 `mnkbRun<Base32摘要>` 和专用只读命令 `mnkbOrganizationIdentity`。执行命令的摘要绑定实际数据库目录、请求编号和完整请求摘要；完整的 SHA-256 摘要采用不带补位的 Base32 编码，命令共 59 个允许的字符，不截断摘要；固定的旧 `mnkbOrganizationRun` 会被拒绝。入口在分派前再次核对窗口、学习集和目录，错误资料库中的遗留请求不能被调用。身份请求只通过专用只读入口处理，不能触发整理或创建请求。工具通过当前学习集的普通卡片调用命令。数据保存到当前数据库的 `data/mnkb-organization/`，包含逐请求结果、整理回执、创建回执和 `index-recovery/` 捕获及恢复记录。

`indexCapture` 请求包含 `receiptId` 和 `bindingHash`，只捕获恢复依据，不修改卡片或索引；响应为 `mnkb.index-capture.v1`。`indexReconcile` 增加有序的 `creationReceiptIds` 和 `confirm:true`，响应为 `mnkb.index-recovery-receipt.v1`。恢复记录绑定数据库、学习集、基线修订和工作流摘要，相同编号不能替换为不同内容。完整回执必须覆盖全部索引任务后才可判定完成。手工调用仍须核对请求编号、动作、摘要和终态；HTTP 200 或 `ran:true` 不能证明任务完成。

输入文件上限为 20 MiB。完整宿主清点最多包含 20,000 条原生记录，模板字段和合并内部记录同样计入宿主清点。单批最多包含 200 项整理操作或 200 张新卡片；节点数与投影步数还受 2,000,000 项预算限制。创建按 `(原节点数 + 新卡数) × (新卡数 + 1)` 计算。完整 `before` 不能通过截断来满足上限；容量不足时明确停止，保持已有证据。

当前验收已经覆盖离线协议、异常中断、别名重放和恢复进度；Mac 已验证隔离学习集中 59 张正式类型卡片的真实创建、标准字段、自动双向关系和索引登记，小批移动、标题修改及原生恢复也已有独立设备证据。Mac 测试范围已收敛为可行性验证，全量整理调度已经停止，384 次移动和 1594 次改名未标记为完成。iPad 实际资料的完整快照、卡片编号、索引与恢复条件仍需在设备上预检，Mac 结果不代表已经完成 iPad 批量执行。
