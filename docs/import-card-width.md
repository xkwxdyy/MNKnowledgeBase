# 导入卡片宽度

2026-11-14：Mac MarginNote 5 原生实测。

新建导入卡片继续使用配置模板及标准制卡流程，完成后设置单卡宽度为 1072 脑图布局单位。章节预备和通用 JSON 建卡均适用。普通制卡、旧卡修补、同名卡复用及请求重放不设置宽度，因此保留已有单卡调整。旧宿主缺少该接口时沿用原尺寸。

调用位于原有整批原生撤销组内，无须另开撤销组：

```js
const result = MNUtil.studyController.setMindMapNodeWidths(
  [{ noteId: String(note.noteId), width: 1072 }],
  String(note.notebookId)
);
// Verify result.ok === true, result.updated === 1 and result.skipped is empty.
```

接口参数中的 `noteId` 区分大小写，不能写成 `noteid`，也不能改用 ID 到宽度的字典。单卡宽度和正文可以共同撤销、重做；高度随内容变化。

另有两个原生接口，经隔离测试确认参数：

```js
MNUtil.studyController.clearMindMapNodeWidthOverrides([noteId], notebookId);
MNUtil.studyController.setMindMapDefaultNodeWidth(1072, notebookId, "");
```

默认宽度接口第三参数为空字符串时修改学习集默认值；`null`／`undefined` 在本次实测返回 `invalidChildMindMapNote`。导入流程仅使用单卡接口。整个学习集默认宽度和模板卡片本身保持原值。

Mac 验收包括新建导入、整批撤销重做、手动宽度调整后重复制卡及完成请求重放。手动调整使用原生接口写入与单卡宽度调整相同的覆盖值，未模拟鼠标拖拽。131/131 离线脚本及冻结包专项通过；本次未验收 iPad。私有运行证据位于项目 `.tmp/card-width-20261114/`，不打包。

> **职责边界**：`KnowledgeBaseTemplate.setNewImportedCardWidth` 仅用于新建导入批次（失败时提示撤销本批导入）。Bridge 通用 `setWidth` 原语（`KnowledgeBaseBridgeCardCommands.applyBridgeSetWidth`）对全部合法宽度（含 `1072`）统一直接调用 `StudyController.setMindMapNodeWidths`，将“已达目标宽度”按幂等成功处理（`changed: false, unchanged: true`），将折叠/未挂载/不支持等跳过情况结构化返回 `state: 'skipped'` 且不弹窗报错，不自动展开折叠分支。
