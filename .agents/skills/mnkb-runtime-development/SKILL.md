---
name: mnkb-runtime-development
description: 仅在开发 MNKnowledgeBase 运行时、修改 Bridge 卡片命令、核对制卡、合证与章节预备的数据完整性，或构建、核验与交付该插件的候选包时使用。数学内容编写和学习集日常管理分别遵循相应的工作流程。
---

# MNKnowledgeBase 运行时开发

从插件仓根的 `AGENTS.md` 确认源码与包体边界，按 `TESTING.md` 选择验证层。在 `src/` 编辑运行期源码，通过 `build/payload.json` 核对源码路径与包内路径。跨项目协作时，与相关维护者确认接口与交付边界。

独立公开检出按本仓约定和测试矩阵执行构建与离线检查。涉及候选包交付、Bridge 协议、原生字段或菜单注册表变更时，如有配套交付规程，先查阅对应章节。

## Bridge 写入与回执

- 扩展命令时，从 `src/modules/KnowledgeBaseBridgeCardCommands.js` 检查动作与参数白名单，以及查询与执行路径。只消费本插件控制卡的请求。核对当前窗口、数据库、学习集、目标原生笔记与包装对象的身份，写前重新读取宿主状态。WebView 投影、传入的 JSON 和其他插件的回执均不能证明目标属于当前请求。
- 按位置移动或删除评论时传入并校验原生评论数 `expectedCount`。定向摘录另核对 `noteId`、物理 `excerptId`、一基索引和 `expectedRevision`，先 preview，确认后用新 `rpcId` 提交。批量删除须保留 LinkNote。
- `src/modules/KnowledgeBaseSummaryCard.js` 要求显式 `allowSummary=true`（也接受 1）。只执行已支持的原位动作，保留原卡 ID、原生 LinkNote、概要卡片 URL 及受保护前缀顺序，保存后回读比对。整卡迁移禁止，定向摘录仅可预览。
- 通过普通控制卡执行 `kbDispatchBridgeBroadcast`，提交 `ensureProofApplicationLinks` 并指定源卡 `noteId` 或 `id`。直接广播仅支持源卡自身承载待执行请求。概要源卡通过独立普通控制卡提交，无需 `allowSummary`。Bridge 显式启用 `skipSummaryTargets: true`，普通制卡和界面保留原有行为。回滚未核验时立即停止并返回 `saved: false`，省略数据库保存和刷新，检查或撤销本次操作后再重试。计数及回执见仓库 `TESTING.md` 的 Bridge 制卡回执一节。
- 在当前数据库按 `rpcId` 持久认领并回读回执，同一编号不重复执行。对账学习集、控制卡、目标与动作。只有 `completed` 且 `resultNoteId` 已核实才计完成，替换卡片应使用实际结果 ID。`skipped` 表示跳过，`deferred` 表示未排队，识别结束后另发新编号。`running` 或 `error` 先核对现场，避免重复写入。

## 数据完整性与验证

在本仓根目录使用 Node.js 24。按变更选取相应入口。

| 变更 | 先验证的行为及命令 |
| --- | --- |
| Bridge / 制卡 | `node tests/bridge-card-commands-regression.js` 覆盖身份替换、回执与重放。涉及普通制卡时另按测试矩阵核对原生评论类型和卡尾顺序。 |
| 合证 | `node tests/proof-merge-check-fold-regression.js` 检查主摘录、字段移动、后续评论与原生折叠，宿主展开与撤销单列。 |
| 章节预备 | 对照 `src/modules/KnowledgeBaseChapterPrep.js`，核对学习集、显式引用、壳卡槽位与真实 ID 的对应，再向 Pinner 交付。`node tests/chapter-prep-plan-regression.js` 检查计划，涉及证明树时再跑 `node tests/chapter-prep-proof-trees-regression.js`。 |

完整离线检查用 `npm test` 和 `npm run check:docs-hygiene`。验包先运行 `node tests/standalone-package-regression.js`，对照运行文件清单 `build/payload.json`。

- 个人候选包按工作区规程执行，L2 验包通过后再交付。
- 公开候选包使用 `node build/build.js --public` 构建。复验已有公开包时使用 `node build/build.js --public --verify "$PACKAGE"`。

记录候选包版本、SHA-256、ZIP 条目和各文件与所选配置的一致性。

分别记录离线回归、包体验证与 Mac、iPad 宿主验收。设备证据应含平台、宿主版本、确切包和实际入口；未覆盖的平台与宿主行为逐项注明。
