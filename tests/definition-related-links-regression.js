const { resolveRuntimePath } = require('./support/runtime-paths.js');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync(resolveRuntimePath('utils.js'), 'utf8');
const start = 0;
const end = source.indexOf('\nclass KnowledgeBaseIndexer');
if (end === -1) {
  throw new Error('Cannot locate KnowledgeBaseTemplate in utils.js');
}

const context = {
  console,
  Map,
  Set,
  Array,
  Object,
  String,
  Number,
  Boolean,
  RegExp,
  Date,
  Math,
  MNUtil: {
    log() {},
    showHUD() {},
  },
  KnowledgeBaseUtils: {
    log() {},
    addErrorLog(error) {
      throw error;
    },
  },
  HtmlMarkdownUtils: {
    isHtmlMDComment() {
      return false;
    },
  },
};
context.global = context;
vm.createContext(context);
vm.runInContext(`${source.slice(start, end)}\nthis.KnowledgeBaseTemplate = KnowledgeBaseTemplate;`, context);

const KBT = context.KnowledgeBaseTemplate;
const originalGetNoteType = KBT.getNoteType;
const originalParseNoteTitle = KBT.parseNoteTitle;
const notesById = new Map();
let nextId = 1;

class FakeNote {
  constructor(title, type) {
    this.noteId = `NOTE-${nextId++}`;
    this.noteTitle = title || '';
    this.title = title || '';
    this._type = type || '';
    this.comments = [];
    this.parentNote = null;
    this.childNotes = [];
    this.noteURL = `marginnote4app://note/${this.noteId}`;
    notesById.set(this.noteId.toUpperCase(), this);
  }

  get MNComments() {
    return this.comments;
  }

  appendNoteLink(note) {
    this.comments.push({ type: 'linkComment', text: note.noteURL });
  }

  appendMarkdownComment(text) {
    this.comments.push({ type: 'markdownComment', text });
  }

  replaceWithMarkdownComment(text, index) {
    this.comments[index] = { type: 'markdownComment', text };
  }

  removeCommentsByIndexArr(indices) {
    Array.from(new Set(indices)).sort((a, b) => b - a).forEach(index => {
      this.comments.splice(index, 1);
    });
  }

  removeCommentByIndex(index) {
    this.comments.splice(index, 1);
  }

  moveCommentsByIndexArr(indices, targetIndex) {
    const unique = Array.from(new Set(indices)).sort((a, b) => a - b);
    const moving = unique.map(index => this.comments[index]).filter(Boolean);
    unique.slice().reverse().forEach(index => this.comments.splice(index, 1));
    const beforeTarget = unique.filter(index => index < targetIndex).length;
    const adjustedTarget = Math.max(0, Math.min(this.comments.length, targetIndex - beforeTarget));
    this.comments.splice(adjustedTarget, 0, ...moving);
  }
}

context.MNNote = {
  new(noteIdOrUrl) {
    if (noteIdOrUrl instanceof FakeNote) return noteIdOrUrl;
    const noteId = KBT.extractNoteIdFromLinkUrl(String(noteIdOrUrl || '')) || String(noteIdOrUrl || '');
    return notesById.get(noteId.toUpperCase()) || null;
  },
};

function addField(note, fieldName) {
  note.comments.push({ type: 'HtmlComment', text: fieldName });
}

function linkMarkdown(note, display, targetNote) {
  note.appendMarkdownComment(`- [${display}](${targetNote.noteURL})`);
}

function linkNative(note, targetNote) {
  note.appendNoteLink(targetNote);
}

KBT.getNoteType = (note) => note && note._type;
KBT.isNSNullLike = value => value === null || typeof value === 'undefined';
KBT.parseNoteTitle = (note) => {
  const title = note ? (note.noteTitle || note.title || '') : '';
  return {
    type: KBT.getNoteType(note),
    content: title,
    titleLinkWordsArr: title ? [title] : [],
  };
};
KBT.moveCommentsArrToField = function(note, indexArr, fieldName, toBottom = true) {
  const fieldObj = this.findFieldObjectByNormalizedName(note, fieldName);
  assert(fieldObj, `missing field ${fieldName}`);
  const resolvedIndexArr = Array.isArray(indexArr)
    ? indexArr
    : String(indexArr).split(',').map(value => {
      const token = value.trim();
      if (token === 'Z') return note.comments.length - 1;
      if (token === 'Y') return note.comments.length - 2;
      return Number(token);
    }).filter(Number.isFinite);
  const targetIndex = toBottom
    ? (fieldObj.excludingFieldBlockIndexArr[fieldObj.excludingFieldBlockIndexArr.length - 1] ?? fieldObj.index) + 1
    : fieldObj.index + 1;
  note.moveCommentsByIndexArr(resolvedIndexArr, targetIndex);
};
KBT.removeLinkToNote = function(note, targetNoteId) {
  return this.removeLinksToNoteInField(note, '相关链接', targetNoteId) +
    this.removeLinksToNoteInField(note, '包含', targetNoteId) +
    this.removeLinksToNoteInField(note, '所属', targetNoteId);
};

function assertFieldTexts(note, fieldName, expected) {
  const field = KBT.findFieldObjectByNormalizedName(note, fieldName);
  assert(field, `missing field ${fieldName}`);
  const actual = field.excludingFieldBlockIndexArr.map(index => KBT.stripClassificationBelongingMarker(note.comments[index].text));
  assert.deepStrictEqual(actual, expected);
}

function assertRelatedTexts(note, expected) {
  assertFieldTexts(note, '相关链接', expected);
}

function run() {
  const templateMergedCardMakeStart = source.indexOf('static templateMergedCardMake(note');
  const applicationLinkMoveCall = source.indexOf(
    'this.moveClassificationLinksFromApplicationToRelatedField(note)',
    templateMergedCardMakeStart,
  );
  const linkParentCall = source.indexOf('this.linkParentNote(note', templateMergedCardMakeStart);
  assert(templateMergedCardMakeStart !== -1, 'templateMergedCardMake must exist');
  assert(applicationLinkMoveCall !== -1, 'formal make-card must move application classification links');
  assert(
    applicationLinkMoveCall < linkParentCall,
    'application classification links must move before parent-link synchronization',
  );
  const classificationModeStart = source.indexOf('if (KnowledgeBaseConfig.config.classificationMode)');
  const preProcessModeStart = source.indexOf('if (KnowledgeBaseConfig.config.preProcessMode)');
  const classificationModeMoveCall = source.indexOf(
    'this.moveClassificationLinksFromApplicationToRelatedField(note)',
    classificationModeStart,
  );
  const classificationModeLinkParentCall = source.indexOf(
    'this.linkParentNote(note, false, false, noteType)',
    classificationModeStart,
  );
  const preProcessModeMoveCall = source.indexOf(
    'this.moveClassificationLinksFromApplicationToRelatedField(processedNote)',
    preProcessModeStart,
  );
  const preProcessModeLinkParentCall = source.indexOf(
    'this.linkParentNote(processedNote, false, false, lockedNoteType)',
    preProcessModeStart,
  );
  assert(
    classificationModeMoveCall > classificationModeStart &&
      classificationModeMoveCall < classificationModeLinkParentCall,
    'classification mode must move application classification links before parent-link synchronization',
  );
  assert(
    preProcessModeMoveCall > preProcessModeStart && preProcessModeMoveCall < preProcessModeLinkParentCall,
    'pre-process mode must move application classification links before parent-link synchronization',
  );

  const nativeBacklinkParent = new FakeNote('普通父卡', '命题');
  const nativeBacklinkChild = new FakeNote('普通子卡', '思路');
  addField(nativeBacklinkChild, '相关链接');
  linkMarkdown(nativeBacklinkChild, '普通父卡', nativeBacklinkParent);
  linkNative(nativeBacklinkChild, nativeBacklinkParent);

  const nativeBacklinkResult = KBT.upsertNoteNativeLinkInField(
    nativeBacklinkChild,
    nativeBacklinkParent,
    '相关链接',
  );
  assert.strictEqual(nativeBacklinkResult.removedDuplicates, 1);
  assertRelatedTexts(nativeBacklinkChild, [nativeBacklinkParent.noteURL]);
  const repeatedNativeBacklinkResult = KBT.upsertNoteNativeLinkInField(
    nativeBacklinkChild,
    nativeBacklinkParent,
    '相关链接',
  );
  assert.strictEqual(repeatedNativeBacklinkResult.removedDuplicates, 0);
  assertRelatedTexts(nativeBacklinkChild, [nativeBacklinkParent.noteURL]);

  const currentParent = new FakeNote('当前父归类', '归类');
  addField(currentParent, '包含');
  const oldParentWithReverse = new FakeNote('旧父归类', '归类');
  addField(oldParentWithReverse, '包含');
  const manualRelated = new FakeNote('手动相关归类', '归类');
  addField(manualRelated, '包含');
  const definition = new FakeNote('定义卡', '定义');
  addField(definition, '相关思考');
  addField(definition, '相关链接');

  oldParentWithReverse.appendMarkdownComment(`- [定义卡](${definition.noteURL})`);
  linkMarkdown(definition, '旧父归类', oldParentWithReverse);
  linkNative(definition, currentParent);
  linkMarkdown(definition, '手动相关归类', manualRelated);
  definition.parentNote = currentParent;

  const cleanup = KBT.cleanupLeadingStaleClassificationParentLinks(definition, currentParent);
  assert.strictEqual(cleanup.removed, 1);
  assertRelatedTexts(definition, [
    currentParent.noteURL,
    `- [手动相关归类](${manualRelated.noteURL})`,
  ]);

  const sync = KBT.syncChildRelatedClassificationNativeLinksForNote(definition);
  assert.strictEqual(sync.checked, 1);
  assertRelatedTexts(definition, [
    currentParent.noteURL,
    `- [手动相关归类](${manualRelated.noteURL})`,
  ]);

  const makeCleanup = KBT.cleanupMakeCardClassificationLinkFields(definition);
  assert.strictEqual(makeCleanup.relatedChecked, 0);
  assertRelatedTexts(definition, [
    currentParent.noteURL,
    `- [手动相关归类](${manualRelated.noteURL})`,
  ]);

  const definitionGrandparent = new FakeNote('归类卡 A', '归类');
  addField(definitionGrandparent, '包含');
  const definitionOwner = new FakeNote('定义卡 B', '定义');
  addField(definitionOwner, '相关链接');
  definitionOwner.parentNote = definitionGrandparent;
  definitionGrandparent.childNotes.push(definitionOwner);
  const ownedClassification = new FakeNote('归类卡 C', '归类');
  addField(ownedClassification, '所属');
  addField(ownedClassification, '相关思考');
  addField(ownedClassification, '包含');
  ownedClassification.parentNote = definitionOwner;
  definitionOwner.childNotes.push(ownedClassification);

  KBT.linkParentNote(ownedClassification);

  assertFieldTexts(ownedClassification, '所属', [definitionOwner.noteURL]);
  assertFieldTexts(definitionOwner, '相关链接', [
    `- [【归类】 归类卡 C](${ownedClassification.noteURL})`,
  ]);

  KBT.syncClassificationContainInlineLinksForNote(definitionOwner, definitionGrandparent);

  assertFieldTexts(
    ownedClassification,
    '所属',
    [definitionOwner.noteURL],
    'making definition B must preserve its owned classification C belonging link',
  );
  assertFieldTexts(ownedClassification, '包含', []);

  const upwardParent = new FakeNote('向上新增父归类', '归类');
  addField(upwardParent, '包含');
  const oldDefinitionParent = new FakeNote('旧定义父卡', '定义');
  const oldClassificationParent = new FakeNote('旧归类父卡', '归类');
  const classification = new FakeNote('待向上制卡的归类卡', '归类');
  addField(classification, '所属：');
  linkNative(classification, oldDefinitionParent);
  linkMarkdown(classification, '旧归类父卡', oldClassificationParent);
  classification.comments.push({
    type: 'linkComment',
    text: 'marginnote4app://note/MISSING-OLD-PARENT',
  });
  addField(classification, '相关链接：');
  linkMarkdown(classification, '保留的普通关联', oldDefinitionParent);
  addField(classification, '包含：');
  classification.parentNote = upwardParent;

  KBT.cleanupOldParentLinks(classification, upwardParent);
  assertFieldTexts(classification, '所属', [
    oldDefinitionParent.noteURL,
    `- [旧归类父卡](${oldClassificationParent.noteURL})`,
    'marginnote4app://note/MISSING-OLD-PARENT',
  ]);
  assertFieldTexts(classification, '相关链接', [
    `- [保留的普通关联](${oldDefinitionParent.noteURL})`,
  ]);

  const propositionParent = new FakeNote('命题父归类 B', '归类');
  addField(propositionParent, '包含');
  const manualRelatedClassification = new FakeNote('手动相关归类 C', '归类');
  addField(manualRelatedClassification, '包含');
  const proposition = new FakeNote('命题卡 A', '命题');
  addField(proposition, '相关链接');
  linkNative(proposition, propositionParent);
  linkNative(proposition, manualRelatedClassification);
  linkNative(manualRelatedClassification, proposition);
  proposition.parentNote = propositionParent;

  const propositionCleanup = KBT.cleanupLeadingStaleClassificationParentLinks(
    proposition,
    propositionParent,
  );
  assert.strictEqual(propositionCleanup.removed, 0);
  assertRelatedTexts(proposition, [
    propositionParent.noteURL,
    manualRelatedClassification.noteURL,
  ]);
  assertFieldTexts(manualRelatedClassification, '包含', [proposition.noteURL]);

  KBT.linkParentNote(proposition);
  KBT.cleanupMakeCardClassificationLinkFields(proposition);
  assertRelatedTexts(proposition, [
    propositionParent.noteURL,
    manualRelatedClassification.noteURL,
  ]);
  assertFieldTexts(manualRelatedClassification, '包含', [
    `- [命题卡 A](${proposition.noteURL})`,
  ]);

  const movedFrom = new FakeNote('移动前归类 A', '归类');
  const movedTo = new FakeNote('移动后归类 B', '归类');
  const movedKnowledge = new FakeNote('被移动的知识点 C', '命题');
  addField(movedFrom, '包含');
  addField(movedTo, '包含');
  addField(movedKnowledge, '相关链接');
  addField(movedKnowledge, '应用');
  movedKnowledge.parentNote = movedFrom;
  movedFrom.childNotes.push(movedKnowledge);
  KBT.upsertNoteNativeLinkInField(movedKnowledge, movedFrom, '相关链接');
  KBT.upsertNoteInlineLinkInField(movedFrom, movedKnowledge, '包含');
  assert.strictEqual(KBT.getFirstClassificationParentNote(movedKnowledge), movedFrom);

  movedFrom.childNotes = movedFrom.childNotes.filter(note => note !== movedKnowledge);
  movedTo.childNotes.push(movedKnowledge);
  movedKnowledge.parentNote = movedTo;
  KBT.linkParentNote(movedKnowledge);

  assert.strictEqual(
    KBT.getFirstClassificationParentNote(movedKnowledge),
    movedTo,
    'a cached classification parent must not survive a manual structural move',
  );
  assertRelatedTexts(movedKnowledge, [movedTo.noteURL]);
  assertFieldTexts(movedFrom, '包含', []);
  assertFieldTexts(movedTo, '包含', [
    `- [被移动的知识点 C](${movedKnowledge.noteURL})`,
  ]);

  const stackParent = new FakeNote('结构父归类 A', '归类');
  const manuallyRelated = new FakeNote('手动关联归类 B', '归类');
  const stackedKnowledge = new FakeNote('保留关联的知识点 C', '命题');
  addField(stackParent, '包含');
  addField(manuallyRelated, '相关链接');
  addField(manuallyRelated, '包含');
  addField(stackedKnowledge, '相关链接');
  addField(stackedKnowledge, '应用');
  stackedKnowledge.parentNote = stackParent;
  stackParent.childNotes.push(stackedKnowledge);
  KBT.upsertNoteNativeLinkInField(stackedKnowledge, stackParent, '相关链接');
  KBT.upsertNoteInlineLinkInField(stackParent, stackedKnowledge, '包含');
  linkNative(stackedKnowledge, manuallyRelated);
  linkNative(manuallyRelated, stackedKnowledge);
  KBT.moveCommentsArrToField(stackedKnowledge, 'Z', '相关链接');
  KBT.moveCommentsArrToField(manuallyRelated, 'Z', '相关链接');

  KBT.linkParentNote(stackedKnowledge);

  assertRelatedTexts(stackedKnowledge, [
    stackParent.noteURL,
    manuallyRelated.noteURL,
  ]);
  assertFieldTexts(stackParent, '包含', [
    `- [保留关联的知识点 C](${stackedKnowledge.noteURL})`,
  ]);
  assertFieldTexts(manuallyRelated, '包含', [
    `- [保留关联的知识点 C](${stackedKnowledge.noteURL})`,
  ]);

  const oneWayParent = new FakeNote('单向测试结构父 A', '归类');
  const oneWayRelated = new FakeNote('只有 C 指向的归类 B', '归类');
  const oneWayKnowledge = new FakeNote('单向相关知识点 C', '命题');
  addField(oneWayParent, '包含');
  addField(oneWayRelated, '包含');
  addField(oneWayKnowledge, '相关链接');
  addField(oneWayKnowledge, '应用');
  oneWayKnowledge.parentNote = oneWayParent;
  oneWayParent.childNotes.push(oneWayKnowledge);
  KBT.upsertNoteNativeLinkInField(oneWayKnowledge, oneWayParent, '相关链接');
  KBT.upsertNoteInlineLinkInField(oneWayParent, oneWayKnowledge, '包含');
  linkNative(oneWayKnowledge, oneWayRelated);
  KBT.moveCommentsArrToField(oneWayKnowledge, 'Z', '相关链接');

  KBT.linkParentNote(oneWayKnowledge);

  assertRelatedTexts(oneWayKnowledge, [
    oneWayParent.noteURL,
    oneWayRelated.noteURL,
  ]);
  assertFieldTexts(oneWayRelated, '包含', []);

  const applicationParent = new FakeNote('应用迁移结构父 A', '归类');
  const applicationRelated = new FakeNote('应用迁移关联归类 B', '归类');
  const applicationOneWay = new FakeNote('应用迁移单向归类 D', '归类');
  const applicationOrdinary = new FakeNote('应用中的普通知识点 E', '命题');
  const applicationKnowledge = new FakeNote('应用迁移知识点 C', '命题');
  addField(applicationParent, '包含');
  addField(applicationRelated, '包含');
  addField(applicationOneWay, '包含');
  addField(applicationKnowledge, '相关链接');
  addField(applicationKnowledge, '应用');
  applicationKnowledge.parentNote = applicationParent;
  applicationParent.childNotes.push(applicationKnowledge);
  KBT.upsertNoteNativeLinkInField(applicationKnowledge, applicationParent, '相关链接');
  KBT.upsertNoteInlineLinkInField(applicationParent, applicationKnowledge, '包含');
  linkNative(applicationKnowledge, applicationRelated);
  KBT.moveCommentsArrToField(applicationKnowledge, 'Z', '应用');
  linkMarkdown(applicationKnowledge, applicationOneWay.noteTitle, applicationOneWay);
  KBT.moveCommentsArrToField(applicationKnowledge, 'Z', '应用');
  linkNative(applicationKnowledge, applicationOrdinary);
  KBT.moveCommentsArrToField(applicationKnowledge, 'Z', '应用');
  linkNative(applicationRelated, applicationKnowledge);

  const applicationMoveResult = KBT.moveClassificationLinksFromApplicationToRelatedField(
    applicationKnowledge,
  );
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(applicationMoveResult)),
    { checked: 3, matched: 2, moved: 2 },
  );
  assertRelatedTexts(applicationKnowledge, [
    applicationParent.noteURL,
    applicationRelated.noteURL,
    `- [${applicationOneWay.noteTitle}](${applicationOneWay.noteURL})`,
  ]);
  assertFieldTexts(applicationKnowledge, '应用', [applicationOrdinary.noteURL]);

  KBT.linkParentNote(applicationKnowledge);
  assertFieldTexts(applicationParent, '包含', [
    `- [知识点 C](${applicationKnowledge.noteURL})`,
  ]);
  assertFieldTexts(applicationRelated, '包含', [
    `- [应用迁移知识点 C](${applicationKnowledge.noteURL})`,
  ]);
  assertFieldTexts(applicationOneWay, '包含', []);

  const literatureRoot = new FakeNote('文献 A', '文献');
  literatureRoot.comments.push({ type: 'HtmlComment', text: '文献元数据' });
  const readingClassification = new FakeNote('“文献 A”相关定义', '归类');
  addField(readingClassification, '所属');
  linkNative(readingClassification, literatureRoot);
  addField(readingClassification, '包含');

  const malformedReadingTitle = new FakeNote('文献 A 的普通归类', '归类');
  addField(malformedReadingTitle, '所属');
  linkNative(malformedReadingTitle, literatureRoot);
  assert.strictEqual(
    KBT.isReadingClassificationNote(malformedReadingTitle),
    false,
    'a literature-owned classification without the fixed reading title must remain ordinary',
  );

  const nestedReadingClassification = new FakeNote('“论文集”：“文献 A”相关命题', '归类');
  addField(nestedReadingClassification, '所属');
  linkNative(nestedReadingClassification, literatureRoot);
  assert.strictEqual(KBT.isReadingClassificationNote(nestedReadingClassification), true);

  const readingKnowledge = new FakeNote('阅读知识点 D', '命题');
  readingKnowledge.colorIndex = 10;
  addField(readingKnowledge, '相关链接');
  addField(readingKnowledge, '应用');
  readingKnowledge.parentNote = readingClassification;
  readingClassification.childNotes.push(readingKnowledge);

  assert.strictEqual(KBT.isReadingClassificationNote(readingClassification), true);
  assert.strictEqual(KBT.getReadingClassificationParentNote(readingKnowledge), readingClassification);
  const readingPolicy = KBT.getQuickReadingMakeCardPolicy(readingKnowledge);
  assert.strictEqual(readingPolicy.mode, 'normal', 'Explicit card commands use full processing for reading classification children');

  KBT.changeTitle(readingKnowledge, false, '命题', {
    syncContainLinks: false,
    syncIndex: false,
  });
  assert.strictEqual(readingKnowledge.title, '阅读知识点 D', 'reading classification children must not gain a title prefix');

  KBT.linkParentNote(readingKnowledge);
  assertRelatedTexts(readingKnowledge, []);
  assertFieldTexts(readingClassification, '包含', [
    readingKnowledge.noteURL,
  ]);
  assert.strictEqual(
    KBT.hasNoteLinkInField(readingKnowledge, '相关链接', readingClassification.noteId),
    false,
    'a reading-classification child must not keep a backlink to A',
  );
  assert.strictEqual(
    KBT.hasNoteLinkInField(readingClassification, '包含', readingKnowledge.noteId),
    true,
    'reading classification A must contain-link its child',
  );

  const propositionB = new FakeNote('命题 B', '命题');
  propositionB.parentNote = readingClassification;
  readingClassification.childNotes.push(propositionB);
  const normalClassificationC = new FakeNote('“内部知识库”相关命题', '归类');
  addField(normalClassificationC, '所属');
  linkNative(normalClassificationC, propositionB);
  addField(normalClassificationC, '包含');
  normalClassificationC.parentNote = propositionB;
  propositionB.childNotes.push(normalClassificationC);

  readingClassification.childNotes = readingClassification.childNotes.filter(note => note !== readingKnowledge);
  normalClassificationC.childNotes.push(readingKnowledge);
  readingKnowledge.parentNote = normalClassificationC;

  assert.strictEqual(KBT.isReadingClassificationNote(normalClassificationC), false);
  assert.strictEqual(
    KBT.getReadingClassificationParentNote(readingKnowledge),
    null,
    'a normal nearest classification C must hide the farther reading classification A',
  );
  context.KnowledgeBaseConfig = { config: { readingFollowMode: true } };
  const normalClassificationPolicy = KBT.getQuickReadingMakeCardPolicy(readingKnowledge);
  assert.strictEqual(normalClassificationPolicy.mode, 'normal');
  KBT.changeTitle(readingKnowledge, false, '命题', {
    syncContainLinks: false,
    syncIndex: false,
  });
  assert.match(readingKnowledge.title, /^【命题 >> /);
  delete context.KnowledgeBaseConfig;

  KBT.linkParentNote(readingKnowledge);
  assertRelatedTexts(readingKnowledge, [normalClassificationC.noteURL]);
  assert.strictEqual(
    KBT.hasNoteLinkInField(normalClassificationC, '包含', readingKnowledge.noteId),
    true,
    'D under normal classification C must restore the normal C -> D contain link',
  );
  assertFieldTexts(readingClassification, '包含', [
    readingKnowledge.noteURL,
  ]);

  const staleContainLink = 'marginnote4app://note/MISSING-CONTAIN-CHILD';
  const staleRelatedLink = 'marginnote4app://note/MISSING-RELATED-CHILD';
  const stalePlainInlineLink = 'marginnote4app://note/MISSING-PLAIN-INLINE';
  const validContainChild = new FakeNote('有效包含子卡', '命题');
  const classificationWithStaleContain = new FakeNote('待清理包含的归类卡', '归类');
  addField(classificationWithStaleContain, '包含');
  classificationWithStaleContain.appendMarkdownComment(`- [已删除子卡](${staleContainLink})`);
  classificationWithStaleContain.appendMarkdownComment(`- [有效包含子卡](${validContainChild.noteURL})`);
  classificationWithStaleContain.appendMarkdownComment(`[保留的普通行内链接](${stalePlainInlineLink})`);
  classificationWithStaleContain.appendMarkdownComment(`说明 - [保留的正文链接](${stalePlainInlineLink})`);
  addField(classificationWithStaleContain, '相关链接');
  classificationWithStaleContain.appendMarkdownComment(`- [保留的相关链接](${staleRelatedLink})`);

  const staleContainCleanup = KBT.cleanupMakeCardClassificationLinkFields(classificationWithStaleContain);
  assert.strictEqual(staleContainCleanup.removed, 1);
  assertFieldTexts(classificationWithStaleContain, '包含', [
    `- [有效包含子卡](${validContainChild.noteURL})`,
    `[保留的普通行内链接](${stalePlainInlineLink})`,
    `说明 - [保留的正文链接](${stalePlainInlineLink})`,
  ]);
  assertRelatedTexts(classificationWithStaleContain, [
    `- [保留的相关链接](${staleRelatedLink})`,
  ]);

  const ordinaryWithStaleContain = new FakeNote('非归类卡', '命题');
  addField(ordinaryWithStaleContain, '包含');
  ordinaryWithStaleContain.appendMarkdownComment(`- [非归类卡中的失效链接](${staleContainLink})`);
  KBT.cleanupClassificationLinkFields(ordinaryWithStaleContain);
  assertFieldTexts(ordinaryWithStaleContain, '包含', [
    `- [非归类卡中的失效链接](${staleContainLink})`,
  ]);
}

function runExistingDefinitionAttachment() {
  KBT.getNoteType = originalGetNoteType;
  KBT.parseNoteTitle = originalParseNoteTitle;
  context.KnowledgeBaseConfig = { config: {} };
  context.KnowledgeBaseIndexer = { cleanHighlightMarkers: text => text };
  let undoGroups = 0;
  context.MNUtil.undoGrouping = execute => { undoGroups++; return execute(); };
  const indexed = [];
  KBT.syncFinalMakeCardIndex = note => {
    indexed.push([note.noteId, note.title]);
    return { success: true };
  };
  KBT.renewNote = () => { throw new Error('Attachment must preserve the original card'); };
  const make = (note, options = {}) => KBT.makeNote(note, false, false, false, { silent: true, ...options });

  const group = new FakeNote('“单调类”相关命题');
  const proposition = new FakeNote('【命题 >> 单调类】单调类定理');
  proposition.parentNote = group;
  addField(proposition, '证明');
  proposition.appendMarkdownComment('原证明');
  addField(proposition, '相关链接');
  addField(proposition, '应用');

  const definition = new FakeNote('【定义 >> 原归类】; 单调类; 别名');
  const child = new FakeNote('已有子卡片');
  const manualRelation = new FakeNote('原有相关卡片');
  definition.childNotes.push(child);
  child.parentNote = definition;
  definition.parentNote = proposition;
  proposition.childNotes.push(definition);
  definition.excerptType = 'image';
  const body = { type: 'imageComment', text: '原摘录' };
  const relatedThought = { type: 'markdownComment', text: '原思考' };
  definition.comments.push(body);
  addField(definition, '相关思考');
  definition.comments.push(relatedThought);
  addField(definition, '相关链接');
  linkNative(definition, manualRelation);
  linkMarkdown(definition, '旧式命题链接', proposition);
  linkNative(definition, proposition);
  linkNative(proposition, definition);
  linkMarkdown(proposition, '旧式定义链接', definition);

  const originalId = definition.noteId;
  assert.strictEqual(make(definition), definition);
  assert.strictEqual(definition.noteId, originalId);
  assert.strictEqual(definition.title, '【定义 >> 单调类｜单调类定理】; 单调类; 别名');
  assert.strictEqual(KBT.getNoteType(definition), '定义');
  assert.strictEqual(definition.colorIndex, KBT.types.定义.colorIndex);
  assert.strictEqual(definition.parentNote, proposition);
  assert.deepStrictEqual(definition.childNotes, [child]);
  assert.strictEqual(definition.comments[0], body);
  assert.strictEqual(definition.comments[2], relatedThought);
  assertFieldTexts(proposition, '证明', ['原证明']);
  assertRelatedTexts(definition, [proposition.noteURL, manualRelation.noteURL]);
  assertRelatedTexts(proposition, [`- [【定义】 单调类](${definition.noteURL})`]);
  assert.deepStrictEqual(indexed, [[originalId, definition.title]]);
  assert.strictEqual(undoGroups, 1);

  const afterFirst = JSON.stringify([definition.title, definition.comments, proposition.comments]);
  assert.strictEqual(make(definition, { undoGrouping: false, deferFinalIndexSync: true }), definition);
  assert.strictEqual(KBT.makeCard(definition, false, false, { silent: true }), definition);
  assert.strictEqual(JSON.stringify([definition.title, definition.comments, proposition.comments]), afterFirst);
  assert.strictEqual(indexed.length, 2, 'a deferred Toolbar call leaves final indexing to the caller');
  assert.strictEqual(undoGroups, 2, 'only calls without a caller undo group create one');

  const nextProposition = new FakeNote('【命题 >> 测度】唯一性');
  nextProposition.parentNote = group;
  addField(nextProposition, '相关链接');
  definition.parentNote = nextProposition;
  nextProposition.childNotes.push(definition);
  proposition.childNotes = [];
  context.KnowledgeBaseConfig.config.preProcessMode = true;
  assert.strictEqual(make(definition), definition);
  assert.strictEqual(definition.title, '【定义 >> 测度｜唯一性】; 单调类; 别名');
  assertRelatedTexts(nextProposition, [`- [【定义】 单调类](${definition.noteURL})`]);

  const template = new FakeNote('定义模板');
  addField(template, '相关思考');
  addField(template, '相关链接');
  template.clone = () => {
    const copy = new FakeNote(template.title);
    copy.note = copy;
    copy.comments = template.comments.map(comment => ({ ...comment }));
    return copy;
  };
  KBT.requireMakeCardTemplate = (_, type) => {
    assert.strictEqual(type, '定义');
    return template;
  };
  const legacyDefinition = new FakeNote('【定义 >> 旧前缀【补充】】; 旧定义【术语】');
  legacyDefinition.parentNote = nextProposition;
  legacyDefinition.merge = copy => legacyDefinition.comments.push(...copy.comments);
  legacyDefinition.comments.push(body);
  addField(legacyDefinition, '相关思考');
  legacyDefinition.comments.push(relatedThought);
  assert.strictEqual(make(legacyDefinition), legacyDefinition);
  assert.strictEqual(legacyDefinition.title, '【定义 >> 测度｜唯一性】; 旧定义【术语】');
  assert.strictEqual(legacyDefinition.comments[0], body);
  assert.strictEqual(legacyDefinition.comments[2], relatedThought);
  assertRelatedTexts(legacyDefinition, [nextProposition.noteURL]);
  assertRelatedTexts(nextProposition, [
    `- [【定义】 单调类](${definition.noteURL})`,
    `- [【定义】 旧定义【术语】](${legacyDefinition.noteURL})`,
  ]);

  const incompleteParent = new FakeNote('【命题 >> 测度】存在性');
  definition.parentNote = incompleteParent;
  const beforeFailure = JSON.stringify([definition.title, definition.comments]);
  assert.throws(() => make(definition), /命题.*相关链接/);
  assert.strictEqual(JSON.stringify([definition.title, definition.comments]), beforeFailure);

  // Legacy parent missing "相关链接": interactive classification make still throws,
  // while chapterPrep's deferLegacyParentReverseLink writes forward "所属" and preserves legacy parent intact.
  const oldParentDef = new FakeNote('【定义：方体】; 方体; 开方体', '定义');
  addField(oldParentDef, '证明');
  addField(oldParentDef, '所属');
  addField(oldParentDef, '归纳总结');
  assert.strictEqual(KBT.isOldTemplateCard(oldParentDef), true);
  const childCls = new FakeNote('“ℝⁿ 中的方体”相关定义', '归类');
  addField(childCls, '所属');
  addField(childCls, '相关思考');
  addField(childCls, '包含');
  childCls.parentNote = oldParentDef;
  oldParentDef.childNotes.push(childCls);
  assert.throws(() => KBT.linkParentNote(childCls, true, false, '归类'), /归属卡片缺少“相关链接”字段/);
  const oldParentBefore = JSON.stringify(oldParentDef.comments);
  const deferredRes = KBT.linkParentNote(childCls, true, false, '归类', { deferLegacyParentReverseLink: true });
  assert.strictEqual(deferredRes.synchronized, 0);
  assertFieldTexts(childCls, '所属', [oldParentDef.noteURL]);
  assert.strictEqual(JSON.stringify(oldParentDef.comments), oldParentBefore);
}

function runProofApplicationLinks() {
  for (const processCard of [
    note => KBT.mergeTemplateAndAutoMoveNoteContent(note, false, { noteType: '命题' }),
    note => KBT.autoMoveNewContent(note, '命题'),
  ]) {
    const a = new FakeNote('A', '命题');
    const b = new FakeNote('B', '命题');
    const c = new FakeNote('C', '命题');
    const alreadyLinked = new FakeNote('已有回链', '命题');
    const noField = new FakeNote('没有应用字段', '定义');
    addField(a, '证明');
    addField(b, '证明');
    linkNative(b, c);
    addField(b, '应用');
    addField(b, '相关链接');
    addField(c, '应用');
    addField(alreadyLinked, '应用');
    linkMarkdown(alreadyLinked, '另一显示名', a);
    const existingMarkdown = alreadyLinked.comments[1].text;
    addField(noField, '相关链接');
    a.appendMarkdownComment(`由 [B](${b.noteURL})、[已有回链](${alreadyLinked.noteURL}) 和 [定义](${noField.noteURL}) 可得。`);
    linkNative(a, b);

    for (let attempt = 0; attempt < 2; attempt++) {
      processCard(a);
      KBT.ensureProofLinkedNotesApplicationLinks(a);
      assertFieldTexts(b, '应用', [a.noteURL]);
      assertFieldTexts(b, '相关链接', []);
      assertFieldTexts(alreadyLinked, '应用', [existingMarkdown]);
      assertFieldTexts(noField, '相关链接', []);
      assertFieldTexts(c, '应用', []);
    }
    KBT.ensureProofLinkedNotesApplicationLinks(b);
    assertFieldTexts(c, '应用', [b.noteURL]);
  }
}

if (require.main === module) {
  runProofApplicationLinks();
  run();
  runExistingDefinitionAttachment();
  console.log('definition related links regression ok');
}
module.exports = { KBT, FakeNote, addField, linkNative, linkMarkdown, assertFieldTexts, notesById };
