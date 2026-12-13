# Repository Guidelines

## Workspace guidance

Before working in this repository, search upward from its Git root for a directory containing both `AGENTS.md` and `MarginNote Addon/Tooling/internal/config/workspace-catalog.json`. That directory is the MarginNote Develop workspace. Read its `AGENTS.md` once per task before proceeding. If no such directory exists in a standalone checkout, follow this repository's guidance.

## Source layout

- Preserve `src/mnaddon.json` identity and version unless the requested change requires a release.
- Runtime entry points live in `src/` and native modules in `src/modules/`. Web panels and their scripts and styles live in `src/web/`, icons in `src/assets/`, and search data in `src/resources/`. Maintenance scripts live in `tools/`.
- This repository owns MN KnowledgeBase. The independent card-box addon and sibling plugin implementations belong to separate repositories.
- Do not add credentials, local notebook identifiers, private review reports, build outputs, or machine-specific configuration to the public source.

## 开发约定（oil-dev）

- 快测：`node tests/{target}`、`npm run check:docs-hygiene`
- 重测：`npm test`、`npm run test:integration`
- 门禁：`npm test`、`npm run check:docs-hygiene`、`node build/build.js --public`（公开包）
- 高风险：`build/payload.json`、`src/modules/KnowledgeBaseUnifiedIndex.js`、`src/modules/KnowledgeBaseOrganization*.js`、`src/modules/KnowledgeBaseMerge*.js`、`src/modules/KnowledgeBaseHandwritingOCR.js`
- 禁改：`docs/archive/`
- 文件上限：`800`

## 文档生命周期与路由表

- **根目录白名单**：仅保留 `AGENTS.md`、`CLAUDE.md`、`README.md`、`DESIGN.md`、`CHANGELOG.md`、`TESTING.md`。禁止向根目录散落审查/开发草稿，或新建 `dev-notes/`、`reviews/`、`plans/`、`docs/reviews/`、`docs/plans/`。
- **过程文档去向**：进行中的草稿/排障日志放 `.tmp/`（不入 Git，结案即清）；需保留追溯的历史过程稿统一迁入 `docs/archive/`（已由 `.ignore` 屏蔽日常检索），不作为现行规范依据。
- **现行权威入口**：
  - 测试与验收矩阵：[TESTING.md](TESTING.md)
  - 界面设计边界：[DESIGN.md](DESIGN.md)
  - 现行专题规范：`docs/unified-knowledge-index.md`、`docs/organization-plan.md`、`docs/organization-plan-design.md`、`docs/proof-tree-round-trip.md`、`docs/template-field-repair.md`、`docs/import-card-width.md`

## Build and verification

- Use Node.js 24. See [TESTING.md](TESTING.md) for focused, offline, integration and browser checks.
- Use `npm run pack:personal` for a configured package. Provide `reference-note-ids.local.json` in each worktree before building. A missing profile stops the build. Run the pre-delivery package verifier on the artifact before handoff.
- Use `node build/build.js --public` to build an unconfigured package for public CI or release verification.
- Packaging maps each `source` under `src/` to its existing archive `target` in `build/payload.json`. It checks ZIP integrity and exact parity with the selected configuration.
- Cross-repository tests require explicit `MNKB_PROJECT_ROOTS` values and are separate from public CI.
- Distribution is GitHub Release only. This repository has no 123pan package upload or plugin cold-archive directory; do not add one or copy the shared WebDAV release channel here.
- Keep syntax, offline tests, integration tests, browser checks, package checks, and MarginNote device acceptance distinct in reports.

## Configuration boundaries

- Preserve saved user configuration. Missing template, board, or search-root configuration must not select a personal default.
- OCR credentials belong to their configured endpoint. Never embed or inject credentials into source or packaged assets.
- Preserve upstream vendor headers and bundled renderer resources.
