# MN KnowledgeBase

## 1. 宿主与配置
MarginNote 3.6.11 起通过 JavaScriptCore 加载插件。Node 24 负责测试和打包。
公开构建保留空引用。个人构建从本地配置注入引用和候选戳，禁止提交配置和包体。

## 2. 加载与执行
- 宿主从 src/main.js 加载模块，执行 utils 时按声明位置同步调用 JSB.require。
- 索引器 → 搜索器 → 搜索策略依次声明。策略文件先定义搜索配置，静态字段随后读取它。
- 合证会话 → HTML/Markdown → Pangu → 类工具 → 证明解析依次声明。合证与 HTML 的双向调用发生在方法执行期。
- 广播由 main 分派。BridgeActionMessage 校验参数，BridgeCardCommands 执行，BridgeResults 回写回执。
- build/payload.json 将 src 下文件映射到包内路径。新增模块需要同时核对宿主加载和包内映射。

## 3. 模块与验证
| 位置 | 职责 | 风险与验证 |
| --- | --- | --- |
| src/utils.js | 模板、配置、网络、中间索引和模块入口 | 高，完整离线回归 |
| src/modules/KnowledgeBase*.js | 搜索、组织、证明、制卡与 Bridge | 写入高风险，按 TESTING.md 分域验证 |
| src/web | 工作台页面和交互 | 布局需浏览器及宿主验证 |
| src/shared | 公开共享母版镜像 | 仅供测试，校验 shared/shared-lock.json |
| build | 配置注入与压缩包校验 | 高，分别验证两种配置 |

## 4. 外部契约
contracts/ipc-contract.json 固定广播、动作参数、RPC、证明字段、注入标记及原生类签名。
变更前核对调用方。保留宿主 selector、持久化格式、同步行为和空配置语义。
tests/support/runtime-paths.js 可按实际加载顺序展开源码，供依赖类边界的回归使用。
tests/contract/utils-modules.test.js 另行执行未展开的加载入口。

## 5. 常用命令
- npm run check 执行语法、文档、契约与架构检查，架构检查需要工作区 Infrastructure。
- npm run test:fast 检查 IPC、共享工具与模块加载。
- npm test 运行完整离线套件。跨项目另配 MNKB_PROJECT_ROOTS 后执行 npm run test:integration。
- npm run pack 构包。明确选择公开包用 node build/build.js --public，个人包用 npm run pack:personal。
