/* Permanent menu and local Bridge entry. Files contain data only, never executable code. */
var KnowledgeBasePlanEntry = (function () {
  'use strict';
  const Core = KnowledgeBasePlanCore, Runtime = KnowledgeBasePlanRuntime;
  const EXPORT = 'mnkbOrganizationExport', RUN = 'mnkbOrganizationRun', BOUND_RUN = 'mnkbRun', IDENTITY = 'mnkbOrganizationIdentity', MAX_TEXT = 20 * 1024 * 1024;
  let busy = false;
  function need(value, message) { if (!value) throw Error(message); }
  function logEntry(level, stage, message, detail) {
    try {
      const normalizedLevel = String(level || 'INFO').trim().toUpperCase();
      const fullMessage = '[planEntry.' + stage + '] ' + String(message || '');
      if (typeof KnowledgeBaseUtils !== 'undefined' && KnowledgeBaseUtils && typeof KnowledgeBaseUtils.emitRuntimeLog === 'function') {
        KnowledgeBaseUtils.emitRuntimeLog(normalizedLevel, fullMessage, 'planEntry', detail);
        return;
      }
      if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.log === 'function') {
        MNUtil.log({
          source: 'MN KnowledgeBase:planEntry',
          level: normalizedLevel,
          message: fullMessage,
          detail
        });
      }
    } catch (_) {}
  }
  function hash(value) {
    const serialized = Core.canonical(value);
    return typeof KnowledgeBasePlanDigest !== 'undefined' ? KnowledgeBasePlanDigest.sha256(serialized)
      : MNUtil.sha256FromBase64(MNUtil.string2data(serialized).base64Encoding());
  }
  function creation() { need(typeof KnowledgeBasePlanCreate !== 'undefined', 'create-runtime-unavailable'); return KnowledgeBasePlanCreate; }
  function indexRecovery() { need(typeof KnowledgeBasePlanIndexRecovery !== 'undefined', 'index-recovery-runtime-unavailable'); return KnowledgeBasePlanIndexRecovery; }
  function identifier(value) { need(typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value), 'invalid-request-id'); }
  function parseJSON(text) {
    const value = JSON.parse(text), stack = [];
    // JSON.parse validates syntax but silently accepts duplicate fields.
    const tokens = text.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:]+/g) || [];
    for (const token of tokens) {
      const parent = stack[stack.length - 1];
      if (token === '{') stack.push({ object: true, key: true, seen: new Set() });
      else if (token === '[') stack.push({ object: false });
      else if (token === '}' || token === ']') stack.pop();
      else if (token === ',' && parent && parent.object) parent.key = true;
      else if (token[0] === '"' && parent && parent.object && parent.key) {
        const key = JSON.parse(token); need(!parent.seen.has(key), 'duplicate-json-field');
        parent.seen.add(key); parent.key = false;
      }
    }
    return value;
  }
  function read(path, limited = false) {
    need(MNUtil.isfileExists(path), 'plan-file-not-found');
    const text = String(MNUtil.readText(path));
    if (limited) {
      need(text.length <= MAX_TEXT, 'plan-file-too-large');
      let bytes = 0;
      for (const character of text) { const code = character.codePointAt(0); bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4; }
      need(bytes <= MAX_TEXT, 'plan-file-too-large');
      return parseJSON(text);
    }
    return JSON.parse(text);
  }
  function write(path, value) {
    // MNUtils creates parent directories through the selectors exposed by the host.
    need(MNUtil.writeJSON(path, value) === true, 'plan-result-write-failed');
    need(Core.same(read(path), value), 'plan-result-readback-failed');
  }
  function scope(owner, noteId) {
    need(owner && owner.window === MNUtil.currentWindow && MNUtil.currentNotebookId, 'wrong-window-or-study-set');
    if (noteId !== undefined) {
      const native = MNUtil.getNoteById(noteId, false);
      need(native && String(native.notebookId) === String(MNUtil.currentNotebookId), 'control-card-outside-study-set');
    }
  }
  function exportSnapshot(owner) {
    scope(owner);
    const storage = Runtime.paths(), statusPath = storage.directory + '/export-status.json', studySetId = String(MNUtil.currentNotebookId);
    write(statusPath, { schema: 'mnkb.organization-export.v1', state: 'running', studySetId });
    try {
      const snapshot = Runtime.snapshot(owner);
      write(storage.snapshot, snapshot);
      let digestBackend = 'legacy-mnutils';
      if (typeof KnowledgeBasePlanDigest !== 'undefined') {
        try { const name = KnowledgeBasePlanDigest.backendName; digestBackend = typeof name === 'string' ? name : 'unknown'; }
        catch (_) { digestBackend = 'unavailable'; }
      }
      write(statusPath, { schema: 'mnkb.organization-export.v1', state: 'complete', studySetId, revision: snapshot.revision, digestBackend });
      return snapshot;
    } catch (error) {
      const failed = { schema: 'mnkb.organization-export.v1', state: 'failed', studySetId, error: String(error && error.message || error) };
      if (typeof Runtime.diagnoseStructure === 'function') {
        try {
          const diagnostic = Runtime.diagnoseStructure(owner, studySetId);
          need(diagnostic && diagnostic.schema === 'mnkb.organization-structure-diagnostic.v1'
            && diagnostic.studySetId === studySetId && diagnostic.validated === false, 'invalid-structure-diagnostic');
          failed.structureDiagnostic = diagnostic;
        } catch (diagnosticError) { failed.structureDiagnosticError = String(diagnosticError && diagnosticError.message || diagnosticError); }
      }
      write(statusPath, failed);
      throw error;
    }
  }
  function validateRequest(request) {
    need(request && request.schema === 'mnkb.organization-request.v1', 'unsupported-request-schema');
    identifier(request.requestId);
    const fields = ['schema', 'requestId', 'action'];
    if (request.action === 'identity') { /* Fixed, readonly database and study identity. */ }
    else if (['preview', 'apply', 'createPreview', 'createApply'].includes(request.action)) fields.push('plan');
    else if (['status', 'retryIndex', 'createStatus', 'createRetryIndex'].includes(request.action)) fields.push('receiptId');
    else if (['indexCapture', 'indexReconcile'].includes(request.action)) {
      fields.push('receiptId', 'bindingHash');
      need(typeof request.bindingHash === 'string' && /^[a-f0-9]{64}$/.test(request.bindingHash), 'invalid-index-recovery-binding');
      if (request.action === 'indexReconcile') {
        fields.push('creationReceiptIds'); need(Array.isArray(request.creationReceiptIds) && request.creationReceiptIds.length <= 20000 && new Set(request.creationReceiptIds).size === request.creationReceiptIds.length, 'invalid-creation-receipt-ids');
        request.creationReceiptIds.forEach(identifier);
      }
    }
    else throw Error('unsupported-request-action');
    if (['apply', 'retryIndex', 'createApply', 'createRetryIndex', 'indexReconcile'].includes(request.action)) { fields.push('confirm'); need(request.confirm === true, 'confirmation-required'); }
    if (['apply', 'createApply'].includes(request.action) && request.recoverySnapshotId !== undefined) { fields.push('recoverySnapshotId'); identifier(request.recoverySnapshotId); }
    need(Core.same(Object.keys(request).sort(), fields.sort()), 'unsupported-or-missing-request-fields');
    if (request.plan) {
      Core.requireWritableSnapshot(request.plan.before);
      if (request.action.startsWith('create')) creation().prepare(request.plan); else Core.prepare(request.plan);
    }
    if (request.receiptId !== undefined) identifier(request.receiptId);
    return request;
  }
  function resultPath(id) { identifier(id); return Runtime.paths().directory + '/results/' + id + '.json'; }
  function commandDigest(hex) {
    need(typeof hex === 'string' && /^[a-f0-9]{64}$/.test(hex), 'organization-command-digest-invalid');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let buffer = 0, bits = 0, result = '';
    for (let index = 0; index < hex.length; index += 2) {
      buffer = (buffer << 8) | parseInt(hex.slice(index, index + 2), 16); bits += 8;
      while (bits >= 5) { bits -= 5; result += alphabet[(buffer >>> bits) & 31]; }
      buffer &= (1 << bits) - 1;
    }
    if (bits) result += alphabet[(buffer << (5 - bits)) & 31];
    return result;
  }
  function boundRunCommand(request, databaseFolder) {
    identifier(request.requestId);
    need(typeof databaseFolder === 'string' && databaseFolder.startsWith('/') && !databaseFolder.includes('\u0000'), 'organization-database-identity-required');
    return BOUND_RUN + commandDigest(hash({ databaseFolder, requestId: request.requestId, requestHash: hash(request) }));
  }
  async function dispatch(owner, request) {
    if (request.action === 'identity') {
      need(typeof Runtime.identity === 'function', 'organization-identity-unavailable');
      const value = Runtime.identity(owner);
      need(value && Core.same(Object.keys(value).sort(), ['databaseFolder', 'schema', 'studySetId'])
        && value.schema === 'mnkb.organization-identity.v1'
        && typeof value.databaseFolder === 'string' && value.databaseFolder.startsWith('/') && !value.databaseFolder.includes('\u0000')
        && typeof value.studySetId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value.studySetId), 'organization-identity-invalid');
      scope(owner);
      need(value.databaseFolder === MNUtil.dbFolder && value.studySetId === String(MNUtil.currentNotebookId), 'organization-identity-context-changed');
      return value;
    }
    if (request.action === 'indexCapture') return indexRecovery().capture(owner, request.receiptId, request.bindingHash);
    if (request.action === 'indexReconcile') return indexRecovery().reconcile(owner, request.receiptId, request.bindingHash, request.creationReceiptIds);
    if (request.action === 'createPreview') return creation().preview(owner, request.plan);
    if (request.action === 'createApply') return creation().apply(owner, request.plan, { recoverySnapshotId: request.recoverySnapshotId });
    if (request.action === 'createStatus') return creation().receipt(owner, request.receiptId);
    if (request.action === 'createRetryIndex') return creation().retryIndex(owner, request.receiptId);
    if (request.action === 'preview') return Runtime.preview(owner, request.plan);
    if (request.action === 'apply') return Runtime.apply(owner, request.plan, { recoverySnapshotId: request.recoverySnapshotId });
    if (request.action === 'retryIndex') return Runtime.retryIndex(owner, request.receiptId);
    return Runtime.receipt(owner, request.receiptId);
  }
  function runInternal(owner, command, noteId) {
    const bound = typeof command === 'string' && command.startsWith(BOUND_RUN) && /^[A-Z2-7]{52}$/.test(command.slice(BOUND_RUN.length));
    if (command !== EXPORT && command !== IDENTITY && !bound) return false;
    let request, storage;
    try {
      scope(owner, noteId);
      if (command === EXPORT) { exportSnapshot(owner); return true; }
      const databaseFolder = MNUtil.dbFolder, studySetId = String(MNUtil.currentNotebookId), currentWindow = MNUtil.currentWindow;
      storage = Runtime.paths();
      const requireSameScope = () => {
        scope(owner, noteId);
        need(MNUtil.dbFolder === databaseFolder && String(MNUtil.currentNotebookId) === studySetId
          && MNUtil.currentWindow === currentWindow && Runtime.paths().directory === storage.directory, 'organization-request-context-changed');
      };
      const candidate = read(storage.request, true);
      // Check the selector before associating any request or writing a result.
      // In another database a stale writable request must remain untouched.
      need(command === IDENTITY ? candidate && candidate.action === 'identity'
        : candidate && candidate.action !== 'identity' && command === boundRunCommand(candidate, databaseFolder), 'organization-request-command-binding-mismatch');
      requireSameScope();
      request = candidate;
      validateRequest(request);
      requireSameScope();
      const fingerprint = hash(request), path = storage.directory + '/results/' + request.requestId + '.json';
      if (MNUtil.isfileExists(path)) {
        const old = read(path);
        // A transport ID never overwrites an earlier request, even after restart.
        need(old.schema === 'mnkb.organization-result.v1' && old.requestId === request.requestId && old.action === request.action &&
          ['running', 'complete', 'failed'].includes(old.state) && old.requestHash === fingerprint, 'transport-request-id-conflict-or-corrupt-result');
        write(storage.result, old); return true;
      }
      need(!busy, 'organization-entry-busy');
      const record = { schema: 'mnkb.organization-result.v1', requestId: request.requestId,
        requestHash: fingerprint, action: request.action, state: 'running' };
      const save = () => { write(path, record); write(storage.result, record); };
      save(); busy = true;
      Promise.resolve().then(() => { requireSameScope(); return dispatch(owner, request); }).then(result => {
        record.result = result;
        record.state = result && ['failed', 'uncertain', 'running'].includes(result.status) ? 'failed' : 'complete';
      }).catch(error => { record.state = 'failed'; record.error = String(error && error.message || error); }).then(() => {
        try { save(); } catch (error) { report(owner, error); } finally { busy = false; }
      });
      return true;
    } catch (error) {
      // Rejected data must produce an explicit result; Bridge's ran:true is insufficient.
      if (request && request.requestId && storage) {
        try {
          identifier(request.requestId);
          const path = storage.directory + '/results/' + request.requestId + '.json';
          if (!MNUtil.isfileExists(path)) write(path, { schema: 'mnkb.organization-result.v1', requestId: request.requestId,
            requestHash: hash(request), action: request.action, state: 'failed', error: String(error.message || error) });
        } catch (_) {}
      }
      return false;
    }
  }
  function run(owner, command, noteId) { return command === IDENTITY ? false : runInternal(owner, command, noteId); }
  function runIdentity(owner, noteId) { return runInternal(owner, IDENTITY, noteId); }
  function formatChapterPrepHUD(rawMessage) {
    const m = /^chapter-prep-([a-z0-9-]+)(?::([^\s；]+))?(.*)$/i.exec(rawMessage);
    if (!m) return rawMessage;
    const kind = m[1], target = m[2] ? m[2].slice(0, 18) : '', suffix = m[3] || '';
    if (kind === 'card-not-found') return '未找到卡片 ' + target + '，请确认当前学习集是否正确（详见 MNLog）';
    if (kind === 'group-host-not-found') return '摘录 ' + target + ' 指向的宿主卡片（Group ID）不存在（详见 MNLog）';
    if (kind === 'group-cycle' || kind === 'group-depth-exceeded') return '卡片 ' + target + ' 的合并组引用链异常（详见 MNLog）';
    if (kind === 'card-outside-study-set') return '卡片 ' + target + ' 不属于当前打开的学习集（详见 MNLog）';
    if (kind === 'merged-internal-card') return '节点 ' + target + ' 是合并入其他卡片内部的子摘录，不能直接操作（详见 MNLog）';
    if (kind === 'reference-card-rename-blocked') return '引用卡 ' + target + ' 与源卡共享标题，请修改源卡（详见 MNLog）';
    if (kind === 'parent-title-changed' || kind === 'title-changed' || kind === 'target-title-changed') {
      return '卡片 ' + target + ' 标题与预期不一致（详见 MNLog 对照实际标题）';
    }
    if (kind === 'parent-changed') return '卡片 ' + target + ' 当前父节点与预期不一致（详见 MNLog）';
    if (kind === 'prior-result-requires-inspection') return '上次操作中断。请先检查结果，或在 MarginNote 中撤销（详见 MNLog）';
    if (kind === 'receipt-conflict') return '该 requestId 已有冲突回执（详见 MNLog）';
    return rawMessage + (suffix.indexOf('MNLog') >= 0 ? '' : '（详见 MNLog）');
  }
  function report(owner, error, extraDetail) {
    const rawMessage = String(error && error.message || error);
    const alreadyLogged = !!(error && typeof error === 'object' && error._mnkbLogged === true);
    if (!alreadyLogged) {
      const detail = Object.assign({
        message: rawMessage,
        code: error && error.code ? String(error.code) : undefined,
        studySetId: typeof MNUtil !== 'undefined' && MNUtil && MNUtil.currentNotebookId ? String(MNUtil.currentNotebookId) : '',
        stack: error && error.stack ? String(error.stack) : undefined
      }, error && error.detail && typeof error.detail === 'object' ? error.detail : {}, extraDetail || {});
      logEntry('ERROR', 'report', rawMessage, detail);
    } else if (extraDetail) {
      logEntry('ERROR', 'report.context', rawMessage, extraDetail);
    }
    let message = rawMessage;
    if (/organization-stale/.test(message)) message = '卡片内容或结构已变化，请重新生成整理计划。';
    else if (/organization-protected-card/.test(message)) message = '该对象的共享内容受到保护。来源关联卡片可以调整位置，标题应通过原卡片修改。';
    else if (/native-reference-/.test(message)) message = '来源关联状态核验未完成，请检查宿主与 MNUtils，并查看整理回执。';
    else if (/invalid-json-|plain-json-object-required|organization-file-/.test(message)) message = '回执或预检数据 JSON 序列化校验失败（详见 MNLog）';
    else if (/^chapter-prep-/.test(message)) message = formatChapterPrepHUD(message);
    else if (/^research-atoms-no-target/.test(message)) message = '请先在脑图中选中目标卡片，或在课题研究中开始课题后再导入。';
    else if (/^research-atoms-latex-dollar-forbidden/.test(message)) message = '原子卡片标题须使用纯 Unicode 数学符号，不能包含 $ 公式符号。';
    else if (/^research-atoms-/.test(message)) message = '原子卡片导入校验未通过：' + message.replace(/^research-atoms-/, '');
    try { Application.sharedInstance().showHUD(message, owner.window, 3); } catch (_) {}
  }
  function commands(owner, id) {
    try {
      scope(owner, id);
      const result = [{ id: EXPORT, title: '导出完整整理快照' }, { id: IDENTITY, title: '读取数据库身份' }];
      try {
        const storage = Runtime.paths();
        if (MNUtil.isfileExists(storage.request)) {
          const request = read(storage.request, true);
          if (request && request.action !== 'identity') result.splice(1, 0, { id: boundRunCommand(request, MNUtil.dbFolder), title: '处理整理计划文件' });
        }
      } catch (_) { /* Invalid request data never offers a writable command. */ }
      return result;
    }
    catch (_) { return []; }
  }
  async function shareSnapshot(owner) {
    report(owner, '完整整理快照导出已暂停，避免阻塞界面。少量整理请使用“导入整理计划”，无需导出完整学习集。');
    return null;
  }
  function describe(preview) {
    const prepared = preview.prepared || preview;
    const rows = prepared.steps || [];
    return rows.map((step, index) => {
      const op = step.operation, before = step.before.nodes.find(node => node.id === op.noteId);
      if (op.op === 'rename') return (index + 1) + '. 标题：' + JSON.stringify(before.title) + ' → ' + JSON.stringify(op.title) + ' [' + op.noteId + ']'
        + ((step.relatedTitleChanges || []).length ? '\n同步引用显示：' + step.relatedTitleChanges.map(row => row.noteId + ' → ' + JSON.stringify(row.afterTitle)).join('；') : '');
      const target = step.before.nodes.find(node => node.id === op.targetParentId);
      return (index + 1) + '. 移动：' + (before.title || '无标题') + ' [' + op.noteId + '] → ' + (target.title || '无标题') + ' [' + target.id + ']'
        + (op.beforeSiblingId ? '，排在 ' + op.beforeSiblingId + ' 之前' : op.beforeSiblingId === null ? '，放到末尾' : '')
        + (prepared.before.archive[op.noteId].reference && prepared.before.archive[op.noteId].reference.originLinked ? '（仅调整脑图位置，共享字段保持原状）' : '');
    }).join('\n');
  }
  function describeCreation(preview) {
    return preview.steps.map(step => (step.index + 1) + '. 新建 ' + step.type + '：' + JSON.stringify(step.title) + ' [' + step.alias + '] → ' +
      (!step.parent ? '顶层' : step.parent.alias ? '新节点 ' + step.parent.alias : step.parent.noteId) + '\n标准字段：' + (step.fields.join('、') || '无') + '；数学正文为空').join('\n') +
      '\n\n正式关系：' + (preview.syncRelations ? '同步' : '仅建立物理结构') + '；索引来源：' + (preview.indexSources.join('、') || '不登记');
  }
  function cancelPending(owner, options) {
    if (!owner) return;
    const pickerOpenedAt = Number(owner._mnkbFilePickerOpenedAt) || 0;
    if (options && options.preserveActiveFilePicker && owner._mnkbFilePickerActive
      && pickerOpenedAt > 0 && (Date.now() - pickerOpenedAt) < 10 * 60 * 1000) {
      logEntry('INFO', 'cancelPending.preserveFilePicker', '系统文件选择器打开期间保留当前导入令牌');
      return;
    }
    owner._mnkbFilePickerActive = false;
    owner._mnkbFilePickerOpenedAt = 0;
    owner._mnkbScopedImportToken = (Number(owner._mnkbScopedImportToken) || 0) + 1;
    if (typeof KnowledgeBaseScopedPlan !== 'undefined') KnowledgeBaseScopedPlan.invalidate(owner);
    if (typeof KnowledgeBaseChapterPrep !== 'undefined') KnowledgeBaseChapterPrep.invalidate(owner);
    if (typeof KnowledgeBaseResearchAtoms !== 'undefined') KnowledgeBaseResearchAtoms.invalidate(owner);
    const pending = owner._mnkbScopedDialog; owner._mnkbScopedDialog = null;
    if (pending && pending.alert) try { pending.alert.dismissWithClickedButtonIndexAnimated(0, false); } catch (_) {}
  }
  function stripCodeFence(rawText) {
    const trimmed = String(rawText || '').trim();
    const match = trimmed.match(/^```(?:json|jsonc)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
    return match ? match[1].trim() : trimmed;
  }
  function readClipboardText() {
    try {
      if (typeof MNUtil !== 'undefined' && MNUtil && typeof MNUtil.clipboardText === 'string') {
        return MNUtil.clipboardText;
      }
    } catch (_) {}
    try {
      if (typeof UIPasteboard !== 'undefined' && UIPasteboard && typeof UIPasteboard.generalPasteboard === 'function') {
        const pb = UIPasteboard.generalPasteboard();
        if (pb && typeof pb.string === 'string') return pb.string;
      }
    } catch (_) {}
    return '';
  }
  function parseLimitedJSONText(rawText) {
    const text = stripCodeFence(rawText);
    need(text.length > 0, '剪贴板为空，请先复制 JSON 内容。');
    need(text.length <= MAX_TEXT, 'plan-file-too-large');
    let bytes = 0;
    for (const character of text) { const code = character.codePointAt(0); bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4; }
    need(bytes <= MAX_TEXT, 'plan-file-too-large');
    return parseJSON(text);
  }
  function selectActionIndex(heading, detail, buttons) {
    return new Promise(resolve => {
      UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(heading, detail, 0, '取消', buttons, function (_, index) {
        resolve(Number(index) || 0);
      });
    });
  }
  async function resolveResearchAtomsTarget(owner, plan, importToken, studySetId, folder, options) {
    const explicit = options && options.targetNoteId ? String(options.targetNoteId).trim() : '';
    const planTarget = plan && plan.targetNoteId ? String(plan.targetNoteId).trim() : '';
    const allItemsTargeted = !!(plan && Array.isArray(plan.items) && plan.items.length > 0
      && plan.items.every(it => it && typeof it.targetNoteId === 'string' && it.targetNoteId.trim().length > 0));
    if (explicit || planTarget || allItemsTargeted) {
      return {
        targetNoteId: explicit || planTarget || String(plan.items[0].targetNoteId).trim(),
        targetMode: explicit ? (options && options.targetMode || 'explicit') : (planTarget ? 'planTarget' : 'perItemTargets')
      };
    }
    const candidates = KnowledgeBaseResearchAtoms.resolveAnchorCandidates(owner, '');
    const chosen = candidates.selected || candidates.activeProject;
    scope(owner);
    need(importToken === owner._mnkbScopedImportToken && String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
    return {
      targetNoteId: chosen ? chosen.noteId : '',
      targetMode: chosen ? chosen.mode : ''
    };
  }
  async function executeLoadedPlan(owner, plan, fileName, importToken, studySetId, folder, options) {
    const isChapterPrep = !!(plan && plan.schema === 'mnkb.chapter-prep.v1');
    const isResearchAtoms = !!(plan && plan.schema === 'mnkb.research-atoms.v1');
    logEntry('INFO', 'importSelectedPlan.read', '已读取导入计划数据', {
      fileName,
      schema: plan && plan.schema ? String(plan.schema) : '',
      requestId: plan && plan.requestId ? String(plan.requestId) : '',
      studySetId
    });
    need(plan && (plan.schema === 'mnkb.scoped-plan.v1' || isChapterPrep || isResearchAtoms), '当前菜单仅支持局部整理计划（mnkb.scoped-plan.v1）、章节预备计划（mnkb.chapter-prep.v1）或课题原子卡片包（mnkb.research-atoms.v1）。');
    if (isChapterPrep) need(typeof KnowledgeBaseChapterPrep !== 'undefined', '章节预备模块未加载。');
    if (isResearchAtoms) need(typeof KnowledgeBaseResearchAtoms !== 'undefined', '课题原子卡片导入模块未加载。');
    await MNUtil.delay(.01); scope(owner);
    need(importToken === owner._mnkbScopedImportToken && String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
    let previewOptions = undefined;
    if (isResearchAtoms) {
      const targetChoice = await resolveResearchAtomsTarget(owner, plan, importToken, studySetId, folder, options);
      if (!targetChoice) {
        logEntry('INFO', 'importSelectedPlan.targetCancelled', '用户取消选择导入位置', { fileName });
        cancelPending(owner);
        return null;
      }
      previewOptions = targetChoice;
    }
    const engine = isResearchAtoms
      ? KnowledgeBaseResearchAtoms
      : (isChapterPrep ? KnowledgeBaseChapterPrep : KnowledgeBaseScopedPlan);
    const dialogTitle = isResearchAtoms
      ? '导入课题原子卡片'
      : (isChapterPrep ? (plan.pinPlan ? '章节预备建壳与 Pin 回填' : '局部整理与归类计划') : '局部整理计划');
    const hasChapterPinPlan = !!(isChapterPrep && plan.pinPlan && Array.isArray(plan.pinPlan.items));
    const choices = Object.create(null);
    let archivePreview = null;
    if (hasChapterPinPlan) {
      archivePreview = engine.previewBookReadingImport(owner, plan, choices);
      while (archivePreview && archivePreview.conflicts && archivePreview.conflicts.length) {
        const item = archivePreview.conflicts[0];
        const choice = await selectActionIndex('选择要更新的顺读条目', item.title, item.items.map(candidate => candidate.label));
        scope(owner);
        need(importToken === owner._mnkbScopedImportToken && String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
        const candidate = item.items[choice - 1];
        if (!candidate) { cancelPending(owner); return null; }
        choices[item.key] = candidate.id;
        archivePreview = engine.previewBookReadingImport(owner, plan, choices);
      }
      if (archivePreview && archivePreview.newEntries) archivePreview = null;
    }
    const preview = archivePreview || (isResearchAtoms ? engine.preview(owner, plan, previewOptions) : engine.preview(owner, plan));
    if (hasChapterPinPlan && !archivePreview && Object.keys(choices).length) preview.bookReadingChoices = choices;
    logEntry('INFO', 'importSelectedPlan.previewReady', '整理计划预检完成，等待确认', {
      fileName,
      schema: String(plan.schema),
      requestId: plan.requestId ? String(plan.requestId) : '',
      replayed: !!(preview && preview.replayed)
    });
    const confirmButtons = hasChapterPinPlan
      ? (archivePreview ? ['更新顺读库', '更新并打开顺读库'] : ['仅归档书目库（推荐）', '归档并打开书目顺读库'])
      : ['执行'];
    // The native alert owns its callback. Do not retain the alert or full
    // preview on the owner: host cancellation may not invoke the tap block.
    let executing = false;
    UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(archivePreview ? '更新书目顺读库' : dialogTitle, engine.describe(preview), 0, '取消', confirmButtons, function (_, index) {
      if (executing) return;
      const buttonIndex = Number(index);
      const validConfirm = hasChapterPinPlan ? (buttonIndex === 1 || buttonIndex === 2) : (buttonIndex === 1);
      if (importToken !== owner._mnkbScopedImportToken) {
        if (validConfirm) report(owner, '该预览已失效，请重新导入整理计划。', { fileName, stage: 'alertTapStale' });
        return;
      }
      if (!validConfirm) {
        logEntry('INFO', 'importSelectedPlan.cancelled', '用户取消执行整理计划', { fileName, requestId: plan.requestId ? String(plan.requestId) : '' });
        cancelPending(owner);
        return;
      }
      executing = true;
      const applyOpts = hasChapterPinPlan
        ? { deliveryMode: 'archive-only' }
        : undefined;
      Promise.resolve().then(() => (applyOpts ? engine.apply(owner, plan, preview, applyOpts) : engine.apply(owner, plan, preview))).then(receipt => {
        if (!receipt || receipt.status !== 'complete') {
          report(owner, receipt && receipt.error || '计划未完成，请检查回执。', { fileName, stage: 'applyIncomplete' });
        } else if (!isChapterPrep && !isResearchAtoms && (receipt.refreshError || (receipt.index && receipt.index.status !== 'complete'))) {
          const warnings = [];
          if (receipt.refreshError) warnings.push('界面刷新失败：' + receipt.refreshError);
          if (receipt.index && receipt.index.status !== 'complete') warnings.push('搜索索引刷新未完成：' + (receipt.index.error || '请检查回执'));
          report(owner, '卡片整理已完成。' + warnings.join('。'), { fileName, stage: 'scopedRefreshWarning' });
        } else if (receipt.index && receipt.index.status !== 'complete') {
          logEntry('WARN', 'importSelectedPlan.indexWarning', '原生建壳已完成，局部搜索索引刷新有警告', {
            fileName,
            requestId: String(plan.requestId || ''),
            indexError: receipt.index.error || ''
          });
        } else {
          if (hasChapterPinPlan && buttonIndex === 2) openBookReadingLibrary(owner);
          logEntry('INFO', 'importSelectedPlan.applyDone', '整理计划执行完成', {
            fileName,
            schema: String(plan.schema),
            requestId: plan.requestId ? String(plan.requestId) : '',
            replayed: !!receipt.replayed,
            ...(applyOpts ? { deliveryMode: applyOpts.deliveryMode } : {})
          });
        }
      }).catch(error => report(owner, error, { fileName, stage: 'applyCatch' })).finally(() => {
        if (importToken === owner._mnkbScopedImportToken) cancelPending(owner);
      });
    });
    return preview;
  }
  async function importSelectedPlan(owner, path, importToken, studySetId, folder, options) {
    if (!path) return;
    const fileName = String(path).split(/[\\/]/).pop() || '';
    try {
      scope(owner); need(importToken === owner._mnkbScopedImportToken && String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
      const plan = read(String(path), true);
      return await executeLoadedPlan(owner, plan, fileName, importToken, studySetId, folder, options);
    } catch (error) { report(owner, error, { fileName, stage: 'previewOrReadCatch' }); }
  }
  function openPlanFilePicker(owner, importToken, studySetId, folder, options) {
    owner._mnkbFilePickerActive = true;
    owner._mnkbFilePickerOpenedAt = Date.now();
    const clearPicker = () => {
      if (importToken === owner._mnkbScopedImportToken) {
        owner._mnkbFilePickerActive = false;
        owner._mnkbFilePickerOpenedAt = 0;
      }
    };
    logEntry('INFO', 'importPlan.openPicker', '打开整理计划文件选择器', { studySetId });
    // The host does not call its completion block when the picker is cancelled.
    // Do not keep the menu task waiting; stale selection callbacks are fenced.
    Promise.resolve(MNUtil.importFile('public.json')).then(path => {
      clearPicker();
      return importSelectedPlan(owner, path, importToken, studySetId, folder, options);
    }).catch(error => {
      clearPicker();
      report(owner, error, { stage: 'filePickerCatch' });
    });
  }
  async function importPlan(owner, options) {
    try {
      scope(owner); cancelPending(owner);
      const studySetId = String(MNUtil.currentNotebookId), folder = MNUtil.dbFolder, importToken = owner._mnkbScopedImportToken;
      openPlanFilePicker(owner, importToken, studySetId, folder, options);
    } catch (error) { report(owner, error, { stage: 'importPlanEntryCatch' }); }
  }
  async function importClipboardPlan(owner, options) {
    try {
      scope(owner); cancelPending(owner);
      const studySetId = String(MNUtil.currentNotebookId), folder = MNUtil.dbFolder, importToken = owner._mnkbScopedImportToken;
      const plan = parseLimitedJSONText(readClipboardText());
      return await executeLoadedPlan(owner, plan, 'clipboard.json', importToken, studySetId, folder, options);
    } catch (error) { report(owner, error, { fileName: 'clipboard.json', stage: 'importClipboardCatch' }); }
  }
  async function importResearchAtoms(owner, options = {}) {
    try {
      scope(owner); cancelPending(owner);
      const studySetId = String(MNUtil.currentNotebookId), folder = MNUtil.dbFolder, importToken = owner._mnkbScopedImportToken;
      const sourceMode = String(options.source || 'auto');
      if (sourceMode === 'file') {
        openPlanFilePicker(owner, importToken, studySetId, folder, options);
        return null;
      }
      if (sourceMode === 'clipboard') {
        const plan = parseLimitedJSONText(readClipboardText());
        need(plan && plan.schema === 'mnkb.research-atoms.v1', '剪贴板中的 JSON 不是课题原子卡片包（mnkb.research-atoms.v1）。');
        return await executeLoadedPlan(owner, plan, 'clipboard.json', importToken, studySetId, folder, options);
      }
      let clipboardPlan = null;
      try {
        const candidate = parseLimitedJSONText(readClipboardText());
        if (candidate && candidate.schema === 'mnkb.research-atoms.v1' && Array.isArray(candidate.items)) {
          clipboardPlan = candidate;
        }
      } catch (_) {}
      if (!clipboardPlan) {
        openPlanFilePicker(owner, importToken, studySetId, folder, options);
        return null;
      }
      const choice = await selectActionIndex(
        '导入课题原子卡片',
        '检测到剪贴板中有课题原子卡片 JSON（共 ' + clipboardPlan.items.length + ' 张）：',
        ['从剪贴板导入（' + clipboardPlan.items.length + ' 张）', '选择 JSON 文件…']
      );
      scope(owner);
      need(importToken === owner._mnkbScopedImportToken && String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
      if (choice === 1) {
        return await executeLoadedPlan(owner, clipboardPlan, 'clipboard.json', importToken, studySetId, folder, options);
      }
      if (choice === 2) {
        openPlanFilePicker(owner, importToken, studySetId, folder, options);
        return null;
      }
      cancelPending(owner);
      return null;
    } catch (error) { report(owner, error, { stage: 'importResearchAtomsCatch' }); }
  }
  async function exportResearchProjectIndex(owner, options = {}) {
    try {
      scope(owner);
      need(typeof KnowledgeBaseResearchAtoms !== 'undefined' && typeof KnowledgeBaseResearchAtoms.exportProjectCardsIndex === 'function', '课题卡片索引导出模块未加载。');
      return KnowledgeBaseResearchAtoms.exportProjectCardsIndex(owner, options);
    } catch (error) {
      report(owner, error, { stage: 'exportResearchProjectIndexCatch' });
      return null;
    }
  }
  async function openBookReadingLibrary(owner) {
    let opening, controller, request;
    try {
      scope(owner);
      need(typeof KnowledgeBaseChapterPrep !== 'undefined' && typeof KnowledgeBaseChapterPrep.loadBookReadingLibrary === 'function', '书目顺读库模块未加载。');
      const studySetId = String(MNUtil.currentNotebookId), folder = MNUtil.dbFolder;
      need(folder, '当前数据库目录不可用，请重新打开学习集。');
      const existing = KnowledgeBaseUtils.commentWebViewController;
      if (!existing) KnowledgeBaseUtils.checkCommentWebViewController();
      controller = existing || KnowledgeBaseUtils.commentWebViewController;
      const previousType = controller.currentHTMLType;
      const previous = controller.bookReadingContext;
      const reuse = previousType === 'book-reading-library' && previous &&
        !controller.view.hidden && previous.owner === owner && previous.studySetId === studySetId && previous.folder === folder;
      request = { owner, studySetId };
      controller.bookReadingOpenRequest = request;
      if (!reuse) {
        const replaceable = await controller.canReplaceCommentSurface();
        if (controller.bookReadingOpenRequest !== request || controller.currentHTMLType !== previousType ||
            controller !== KnowledgeBaseUtils.commentWebViewController) return null;
        need(replaceable, '请先保存当前面板中的修改。');
      }
      scope(owner);
      need(String(MNUtil.currentNotebookId) === studySetId && MNUtil.dbFolder === folder, 'scoped-context-changed');
      const asset = 'book-reading-library.html';
      const htmlPath = KnowledgeBaseConfig.mainPath + '/' + asset;
      if (!MNUtil.isfileExists(htmlPath)) {
        throw Object.assign(Error('知识库插件缺少书目顺读库页面，请更新完整安装包后重试。'), {
          code: 'book-reading-page-missing',
          detail: { asset }
        });
      }
      // Checking an existing controller also moves its view into the active window.
      if (existing) KnowledgeBaseUtils.checkCommentWebViewController();
      if (!reuse || (!controller.webViewLoaded && !controller.webView.loading)) {
        const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        const url = 'file://' + htmlPath.split('/').map(encodeURIComponent).join('/') + '?session=' + id;
        opening = { owner, studySetId, folder, id, sequence: 0 };
        controller.bookReadingContext = opening;
        controller.currentHTMLType = 'book-reading-library';
        controller.webViewLoaded = false;
        controller.disableAutoClose = true;
        controller.webView.loadRequest(NSURLRequest.requestWithURL(NSURL.URLWithString(url)));
      }
      const session = controller.bookReadingContext;
      if (controller.miniMode) controller.fromMinimode();
      await controller.show();
      if (controller.bookReadingOpenRequest !== request || controller.bookReadingContext !== session || controller.currentHTMLType !== 'book-reading-library') return null;
      if (reuse && controller.webViewLoaded) await controller.updateBookReadingPanel();
      return true;
    } catch (error) {
      if (opening && controller.bookReadingContext === opening) dismissBookReadingLibrary(owner);
      report(owner, error, { stage: 'openBookReadingLibraryCatch' });
      return null;
    } finally {
      if (request && controller.bookReadingOpenRequest === request) controller.bookReadingOpenRequest = null;
    }
  }
  function dismissBookReadingLibrary(owner, notebookId, disconnected = false) {
    const panel = KnowledgeBaseUtils.commentWebViewController;
    const opening = panel?.bookReadingOpenRequest;
    if (opening?.owner === owner && (!notebookId || opening.studySetId === String(notebookId))) {
      panel.bookReadingOpenRequest = null;
    }
    const session = panel && panel.bookReadingContext;
    // Another window sharing this database can already be displaying the old picker's busy state.
    if (disconnected && panel?.bookReadingImports) {
      for (const [folder, importing] of panel.bookReadingImports) {
        if (importing.owner !== owner) continue;
        panel.bookReadingImports.delete(folder);
        if (session?.folder === folder && session.owner !== owner && session.owner.window === MNUtil.currentWindow &&
            session.studySetId === String(MNUtil.currentNotebookId) && folder === MNUtil.dbFolder &&
            panel.currentHTMLType === 'book-reading-library' && !panel.view.hidden) {
          panel.updateBookReadingPanel().catch(error => KnowledgeBaseUtils.addErrorLog(error, 'bookReadingDisconnect'));
        }
      }
    }
    if (!session || session.owner !== owner || (notebookId && session.studySetId !== String(notebookId))) return;
    panel.bookReadingContext = null;
    if (panel.currentHTMLType === 'book-reading-library') panel.view.hidden = true;
  }
  return { commands, run, runIdentity, exportSnapshot, shareSnapshot, cancelPending, importPlan, importClipboardPlan, importResearchAtoms, exportResearchProjectIndex, openBookReadingLibrary, dismissBookReadingLibrary, validateRequest, describe, describeCreation, resultPath, parseJSON };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBasePlanEntry;
