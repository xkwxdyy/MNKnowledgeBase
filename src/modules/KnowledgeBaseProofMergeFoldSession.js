// A source index remains its identity even when several CHECKs or drawings are identical.
var ProofMergeCheckFoldSession = ProofMergeCheckFoldSession || class ProofMergeCheckFoldSession {
  constructor(rootNote, sourceNotes, destinationNotes = [rootNote]) {
    this.rootNote = rootNote;
    this.destinationNotes = destinationNotes;
    this.records = new Map();
    this.restores = [];
    this.mergedCount = 0;
    this.foldedCount = 0;
    const sources = new Set(sourceNotes.map(note => this.noteId(note)));
    this.enabled = sourceNotes.some(note => this.comments(note).some(comment => this.isCheck(comment)));
    [rootNote].concat(sourceNotes, destinationNotes).forEach(note => {
      const id = this.noteId(note);
      if (!id) throw new Error("证明合并缺少稳定的卡片标识，尚未合并");
      if (this.records.has(id)) return;
      const comments = this.comments(note);
      const checks = comments.map((comment, index) => this.isCheck(comment) ? index : -1)
        .filter(index => index >= 0);
      if (sources.has(id) && checks.length > 1) {
        throw new Error("同一张证明卡片存在多个 Check，请整理为一个后再合并，尚未合并");
      }
      const checkIndex = sources.has(id) && checks.length === 1 ? checks[0] : -1;
      const ids = this.enabled ? this.commentIds(note, comments) : comments.map(comment => this.valueText(comment.commentId));
      this.records.set(id, {
        note,
        busy: false,
        excerptFold: checkIndex >= 0,
        tokens: comments.map((_, index) => ({ originNoteId: id, originalIndex: index, fold: index <= checkIndex, commentId: ids[index] })),
        keys: comments.map(comment => this.key(comment)),
      });
    });
    this.proofRecord = sourceNotes.length && typeof KnowledgeBaseProofMergeRecord !== "undefined"
      ? KnowledgeBaseProofMergeRecord.create(this, sourceNotes) : null;
    this.enabled = Array.from(this.records.values()).some(record => record.excerptFold);
    if (this.enabled) this.destinationNotes.forEach(note => this.readFoldState(note));
  }

  isNativeNull(value) {
    return value === undefined || value === null ||
      (typeof value === "object" && String(value) === "[object NSNull]");
  }

  valueText(value) { return this.isNativeNull(value) ? "" : String(value); }

  noteId(note) { return this.valueText(note && (note.noteId || note.id)); }

  comments(note) {
    const comments = note && note.comments;
    if (!comments || typeof comments.length !== "number") throw new Error("无法读取证明评论，已停止自动折叠");
    return Array.from(comments);
  }

  isCheck(comment) {
    return comment && (String(comment.type) === "TextNote" ? !this.isNativeNull(comment.markdown) && !!comment.markdown :
      ["markdownComment", "mergedMarkdownComment"].includes(String(comment.type))) &&
      /<span\b[^>]*\bid\s*=\s*["']check["'][^>]*>/i.test(String(comment.text || ""));
  }

  key(comment) {
    const primitive = value => {
      if (this.isNativeNull(value)) return "";
      try {
        return typeof value === "object" ? JSON.stringify(value, (_, item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          return Object.keys(item).sort().reduce((sorted, key) => { sorted[key] = item[key]; return sorted; }, {});
        }) : String(value);
      }
      catch (_) { throw new Error("无法核对证明媒体内容，已停止自动折叠"); }
    };
    // mergeInto rewrites/removes note links in place, without changing their positions.
    const normalizeLinks = value => this.valueText(value)
      .replace(/\[[^\]]*\]\(marginnote[34]app:\/\/[^)]+\)/g, "")
      .replace(/marginnote[34]app:\/\/[^\s)]+/g, "");
    // Native merge writes the source noteid onto ordinary comments as provenance.
    // Only LinkNote uses this field to identify linked content; original indices track other comments.
    const linkedNoteId = String(comment.type) === "LinkNote" ? comment.noteid || comment.noteId : "";
    return [comment.type, normalizeLinks(comment.text), comment.markdown, linkedNoteId,
      comment.paint, comment.drawing, comment.audio, normalizeLinks(comment.q_htext), comment.q_hpic,
      comment.q_hblank].map(primitive).join("\u001f");
  }

  commentIds(note, comments) {
    const raw = note.note || note;
    if (typeof raw.commentState === "function") {
      const state = raw.commentState();
      if (state && state.ok === true && Array.isArray(state.comments) && state.comments.length === comments.length &&
          state.comments.every((comment, index) => comment.index === index + 1)) {
        return state.comments.map(comment => this.valueText(comment.commentId));
      }
    }
    return comments.map(comment => this.valueText(comment.commentId));
  }

  verifyIds(record, comments, tokens, ids = this.commentIds(record.note, comments)) {
    tokens.forEach((token, index) => {
      if (token.commentId && token.commentId !== ids[index]) {
        throw new Error("评论稳定标识与记录的位置不一致，已停止自动折叠");
      }
      if (ids[index]) token.commentId = ids[index];
    });
  }

  requireUnambiguousMove(record, name, args) {
    const length = record.tokens.length;
    const order = Array.from({ length }, (_, index) => index);
    if (name === "moveComment" && length) {
      const clamp = value => Math.max(0, Math.min(length - 1, Number(value)));
      order.splice(clamp(args[1]), 0, order.splice(clamp(args[0]), 1)[0]);
    } else if (name === "sortCommentsByNewIndices" && Array.isArray(args[0])) {
      args[0].forEach((destination, index) => { order[destination] = index; });
    }
    // A swallowed no-op cannot be detected by values when only identical comments swap.
    if (order.every((source, index) => record.keys[source] === record.keys[index]) &&
        order.some((source, index) => record.tokens[source].fold !== record.tokens[index].fold &&
          (!record.tokens[source].commentId || !record.tokens[index].commentId))) {
      throw new Error("重复评论缺少稳定标识，无法确认移动后的折叠范围，已停止处理");
    }
    if (this.proofRecord) return this.proofRecord.guardMove(record, order);
  }

  check(record) {
    if (this.failure) throw this.failure;
    const comments = this.comments(record.note);
    const keys = comments.map(comment => this.key(comment));
    if (keys.length !== record.tokens.length || keys.some((key, index) => key !== record.keys[index])) {
      throw new Error("证明评论出现未记录的插入、删除或重排，已停止自动折叠");
    }
    this.verifyIds(record, comments, record.tokens);
    return comments;
  }

  commit(record, tokens, expectedKeys, comments, keys, ids) {
    if (tokens.length !== keys.length || expectedKeys.length !== keys.length ||
        keys.some((key, index) => key !== expectedKeys[index])) {
      throw new Error("证明合并后的评论位置无法确认，已停止自动折叠");
    }
    this.verifyIds(record, comments, tokens, ids);
    record.tokens = tokens;
    record.keys = keys;
  }

  nativeMergeInsertionIndex(record, source, before, after, afterKeys, afterIds, extra) {
    const count = record.tokens.length;
    const added = source.tokens.length + extra;
    if (!added) return count;
    const matches = (owner, from, to) => owner.keys[from] === afterKeys[to] &&
      (!owner.tokens[from].commentId || owner.tokens[from].commentId === afterIds[to]);

    // Removing the inserted block must leave the old destination in its original order.
    let last = 0;
    while (last < count && matches(record, last, last)) last++;
    let first = count;
    while (first > 0 && matches(record, first - 1, first - 1 + added)) first--;

    const sourceId = this.noteId(source.note).toUpperCase();
    const hasSourceProvenance = comment => String(comment.type) !== "LinkNote" &&
      this.valueText(comment.noteid || comment.noteId).toUpperCase() === sourceId;
    if (first < last && !before.some(hasSourceProvenance)) {
      // Newly assigned provenance can distinguish equal rows without comment IDs.
      after.forEach((comment, index) => {
        if (!hasSourceProvenance(comment)) return;
        first = Math.max(first, index - added + 1);
        last = Math.min(last, index - extra);
      });
    }
    let insertion = -1;
    for (let index = first; index <= last; index++) {
      const excerpt = after[index];
      if (extra && (String(excerpt.type) !== "LinkNote" ||
          String(excerpt.noteid || excerpt.noteId || "").toUpperCase() !== sourceId)) continue;
      if (!source.tokens.every((_, offset) => matches(source, offset, index + extra + offset))) continue;
      if (insertion >= 0) throw new Error("合并评论的位置存在歧义，已停止归位");
      insertion = index;
    }
    if (insertion < 0) throw new Error("证明合并后的评论位置无法确认，已停止归位");
    return insertion;
  }

  alignNativeHeading(target, heading) {
    const record = this.records.get(heading.target);
    this.check(record);
    const headingIndex = record.tokens.findIndex(token => token.nativeHeading === heading);
    const sourceIndex = record.tokens.findIndex(token => token.originNoteId === this.noteId(heading.source));
    if (headingIndex < 0 || sourceIndex < 0) throw new Error("无法核对合并标题的位置");
    if (headingIndex > sourceIndex) KnowledgeBaseTemplate.moveCommentsToInsertionIndex(target, [headingIndex], sourceIndex);
  }

  observe(record, name, original, args, receiver) {
    // The single-card Toolbar action lets MNUtils.mergeInto emit its own
    // unstyled heading. Attribute the actual append only inside that call.
    if (name === "mergeInto") {
      const previous = this.nativeHeading;
      const title = receiver.title;
      const plain = title && typeof title.toNoBracketPrefixContent === "function"
        ? title.toNoBracketPrefixContent() : title;
      const heading = title ? { source: receiver, target: this.noteId(args[0]),
        text: HtmlMarkdownUtils.createHtmlMarkdownText(plain, args[1] || "none") } : null;
      this.nativeHeading = heading;
      try {
        const result = original.apply(receiver, args);
        // A non-tail merge can put the body before the title MNUtils just wrote.
        if (heading?.displaced) this.alignNativeHeading(args[0], heading);
        return result;
      }
      finally { this.nativeHeading = previous; }
    }
    if (this.proofRecord && !this.proofRecordStarted) {
      // The merge operation snapshots the original tail in its callback. Stage the
      // marker only at the first actual mutation, after that snapshot.
      this.proofRecordStarted = true;
      this.proofRecord.begin();
    }
    if (record.busy) return original.apply(receiver, args);
    const before = this.check(record);
    const verifyMove = name === "moveComment" || name === "sortCommentsByNewIndices"
      ? this.requireUnambiguousMove(record, name, args) : null;
    let tokens = record.tokens.slice();
    let keys = record.keys.slice();
    const length = tokens.length;
    const clamp = value => Math.max(0, Math.min(length - 1, Number(value)));
    const generated = () => ({ originNoteId: "", originalIndex: -1, fold: false });
    let sourceRecord;
    let sourceComments;
    let legacyTargets;
    if (name === "merge") {
      sourceRecord = this.records.get(this.noteId(args[0]));
      if (!sourceRecord || sourceRecord === record) throw new Error("证明合并来源不在已记录范围内，已停止合并");
      sourceComments = this.check(sourceRecord);
    }
    if (name === "convertLinksToNewVersion") {
      legacyTargets = before.map(comment => {
        const match = String(comment.text || "").match(/^marginnote3app:\/\/note\/(.*)$/);
        if (String(comment.type) !== "TextNote" || !match) return undefined;
        const target = MNNote.new(match[1], false);
        return target ? String(target.noteURL || "") : null;
      });
    }
    record.busy = true;
    let result;
    try { result = original.apply(receiver, args); }
    finally { record.busy = false; }
    const after = this.comments(record.note);
    const afterKeys = after.map(comment => this.key(comment));
    if (verifyMove) verifyMove(after);
    let afterIds;

    if (name === "merge") {
      this.mergedCount++;
      if (this.proofRecord) this.proofRecord.merged(this.noteId(sourceRecord.note));
      const extra = after.length - before.length - sourceComments.length;
      if (extra !== 0 && extra !== 1) throw new Error("合并摘录的实际评论数量异常，已停止自动折叠");
      let insertion = before.length;
      if (this.allowNonAppendMerge) {
        afterIds = this.commentIds(record.note, after);
        insertion = this.nativeMergeInsertionIndex(record, sourceRecord, before, after, afterKeys, afterIds, extra);
        if (insertion < before.length && this.nativeHeading?.appended) this.nativeHeading.displaced = true;
      }
      const insertedTokens = sourceRecord.tokens.slice();
      const insertedKeys = sourceRecord.keys.slice();
      if (extra === 1) {
        const excerpt = after[insertion];
        if (!excerpt || String(excerpt.type) !== "LinkNote" ||
            String(excerpt.noteid || excerpt.noteId || "").toUpperCase() !== this.noteId(sourceRecord.note).toUpperCase()) {
          throw new Error("合并摘录的来源无法验证，已停止自动折叠");
        }
        const excerptToken = { originNoteId: this.noteId(sourceRecord.note), originalIndex: "excerpt", fold: sourceRecord.excerptFold };
        if (this.proofRecord) this.proofRecord.excerpt(excerptToken, excerptToken.originNoteId, this.hasExcerpt(sourceRecord.note));
        insertedTokens.unshift(excerptToken);
        insertedKeys.unshift(afterKeys[insertion]);
      } else if (sourceRecord.excerptFold && this.hasExcerpt(sourceRecord.note)) {
        throw new Error("原卡片摘录没有出现在合并结果中，已停止自动折叠");
      }
      tokens = tokens.slice(0, insertion).concat(insertedTokens, tokens.slice(insertion));
      keys = keys.slice(0, insertion).concat(insertedKeys, keys.slice(insertion));
    } else if (name === "removeCommentByIndex") {
      const index = Math.min(Number(args[0]), length - 1);
      if (!Number.isInteger(index) || index < 0) throw new Error("删除评论的索引无效，已停止自动折叠");
      tokens.splice(index, 1);
      keys.splice(index, 1);
    } else if (name === "removeCommentsByIndices") {
      const indices = Array.from(new Set(args[0])).map(clamp).sort((a, b) => b - a);
      indices.forEach(index => { tokens.splice(index, 1); keys.splice(index, 1); });
    } else if (name === "moveComment") {
      const from = clamp(args[0]);
      const to = clamp(args[1]);
      if (length) {
        tokens.splice(to, 0, tokens.splice(from, 1)[0]);
        keys.splice(to, 0, keys.splice(from, 1)[0]);
      }
    } else if (name === "sortCommentsByNewIndices") {
      const order = args[0];
      if (!Array.isArray(order) || order.length !== length || new Set(order).size !== length ||
          order.some(index => !Number.isInteger(index) || index < 0 || index >= length)) {
        throw new Error("评论重排的索引无效，已停止自动折叠");
      }
      const newTokens = [], newKeys = [];
      order.forEach((destination, index) => { newTokens[destination] = tokens[index]; newKeys[destination] = keys[index]; });
      tokens = newTokens;
      keys = newKeys;
    } else if (name === "convertLinksToNewVersion") {
      const newTokens = [], newKeys = [];
      legacyTargets.forEach((target, index) => {
        if (target === null) return;
        if (target === undefined) {
          newTokens.push(tokens[index]); newKeys.push(keys[index]);
        } else {
          const destination = newTokens.length;
          if (!target || !after[destination] || String(after[destination].text || "") !== target) {
            throw new Error("旧版卡片链接转换位置无法确认，已停止自动折叠");
          }
          newTokens.push({ ...tokens[index], commentId: "" });
          newKeys.push(afterKeys[destination]);
        }
      });
      tokens = newTokens;
      keys = newKeys;
    } else if (name === "replaceWithMarkdownComment" || name === "replaceWithTextComment") {
      const index = args[1];
      const valid = String(args[0] || "").trim();
      if (index !== undefined) {
        const actual = Math.min(Number(index), length - 1);
        const token = tokens.splice(actual, 1)[0];
        keys.splice(actual, 1);
        if (valid) {
          const destination = Math.max(0, Math.min(tokens.length, Number(index)));
          tokens.splice(destination, 0, { ...token, commentId: "" });
          keys.splice(destination, 0, afterKeys[destination]);
        }
      } else if (valid) {
        tokens.push(generated()); keys.push(afterKeys[afterKeys.length - 1]);
      }
    } else {
      const extra = after.length - length;
      if (extra !== 0 && extra !== 1) throw new Error("新增证明评论数量异常，已停止自动折叠");
      if (extra === 1) {
        const destination = name === "appendNoteLink" || args[1] === undefined
          ? length : Math.max(0, Math.min(length, Number(args[1])));
        tokens.splice(destination, 0, generated());
        keys.splice(destination, 0, afterKeys[destination]);
      }
    }
    this.commit(record, tokens, keys, after, afterKeys, afterIds);
    if (sourceRecord?.nestedProofHeader) {
      const index = record.tokens.indexOf(sourceRecord.nestedProofHeader);
      if (index < 0) throw new Error("嵌套证明字段头的位置已变化");
      record.note.removeCommentByIndex(index);
    }
    const heading = this.nativeHeading;
    if (heading && !heading.appended && name === "appendMarkdownComment" && after.length === before.length + 1 &&
        heading.target === this.noteId(receiver) && String(args[0]) === heading.text) {
      if (this.proofRecord) this.proofRecord.heading(receiver, heading.source);
      if (this.allowNonAppendMerge) record.tokens[record.tokens.length - 1].nativeHeading = heading;
      heading.appended = true;
    }
    return result;
  }

  hasExcerpt(note) {
    return !!(this.valueText(note.excerptText).trim() || (!this.isNativeNull(note.excerptPic) && note.excerptPic));
  }

  install() {
    const names = ["appendMarkdownComment", "appendTextComment", "appendNoteLink", "removeCommentByIndex",
      "removeCommentsByIndices", "moveComment", "sortCommentsByNewIndices", "replaceWithMarkdownComment",
      "replaceWithTextComment", "convertLinksToNewVersion", "merge"];
    if (this.proofRecord || this.allowNonAppendMerge) names.push("mergeInto");
    const installed = new Map();
    this.records.forEach(record => names.forEach(name => {
      let owner = record.note;
      while (owner && !Object.prototype.hasOwnProperty.call(owner, name)) owner = Object.getPrototypeOf(owner);
      if (!owner || typeof owner[name] !== "function") return;
      if (!installed.has(owner)) installed.set(owner, new Set());
      if (installed.get(owner).has(name)) return;
      const descriptor = Object.getOwnPropertyDescriptor(owner, name);
      const original = descriptor.value;
      if (typeof original !== "function") return;
      const session = this;
      // childNotes/parentNote create fresh MNNote wrappers; dispatch by noteId, not wrapper identity.
      Object.defineProperty(owner, name, { ...descriptor,
        value: function (...args) {
          const tracked = session.records.get(session.noteId(this));
          if (!tracked) return original.apply(this, args);
          try { return session.observe(tracked, name, original, args, this); }
          catch (error) { session.failure = session.failure || error; throw error; }
        } });
      installed.get(owner).add(name);
      this.restores.push(() => Object.defineProperty(owner, name, descriptor));
    }));
  }

  readFoldState(note = this.rootNote) {
    const raw = note.note || note;
    if (typeof raw.commentState !== "function" || typeof raw.setCommentsCollapsed !== "function") {
      throw new Error("当前宿主不支持评论自动折叠，尚未开始证明合并");
    }
    const state = raw.commentState();
    const record = this.records.get(this.noteId(note));
    if (!state || state.ok !== true || String(state.noteid || "").toUpperCase() !== this.noteId(note).toUpperCase() ||
        typeof state.revision !== "string" || !state.revision || !Array.isArray(state.comments) ||
        state.comments.length !== record.tokens.length || state.comments.some((comment, index) =>
          !comment || comment.index !== index + 1 || typeof comment.collapsed !== "boolean")) {
      throw new Error("无法核对宿主的评论折叠索引，已停止自动折叠");
    }
    return state;
  }

  finish(note = this.rootNote) {
    const record = this.records.get(this.noteId(note));
    this.check(record);
    const indices = record.tokens.map((token, index) => token.fold ? index : -1).filter(index => index >= 0);
    if (!indices.length) return;
    let state = this.readFoldState(note);
    const expected = state.comments.map(comment => comment.collapsed);
    const raw = note.note || note;
    for (let start = 0; start < indices.length; start += 200) {
      this.check(record);
      const batch = indices.slice(start, start + 200);
      const receipt = raw.setCommentsCollapsed(batch.map(index => ({ index: index + 1 })), true, state.revision);
      if (!receipt || receipt.ok !== true || receipt.persisted !== true || receipt.collapsed !== true ||
          receipt.requestedCount !== batch.length || !Number.isSafeInteger(receipt.changedCount) ||
          receipt.changedCount < 0 || receipt.changedCount > batch.length) {
        throw new Error("无法确认评论折叠已经保存，已停止后续折叠");
      }
      batch.forEach(index => { expected[index] = true; });
      state = this.readFoldState(note);
      if (state.revision !== receipt.revision || state.comments.some((comment, index) => comment.collapsed !== expected[index])) {
        throw new Error("评论折叠读回结果不一致，已停止后续折叠");
      }
      this.foldedCount += batch.length;
    }
    this.check(record);
  }

  // Original indices distinguish equal text and drawings on either side of a field boundary.
  indicesForProofField(originalTail) {
    const rootId = this.noteId(this.rootNote);
    const record = this.records.get(rootId);
    const raw = this.check(record);
    const comments = KnowledgeBaseTemplate.getSafeComments(this.rootNote, true);
    if (comments.length !== raw.length) throw new Error("无法核对证明字段的评论位置");
    const indices = [];
    record.tokens.forEach((token, index) => {
      if (token.originNoteId === rootId && !originalTail.has(token.originalIndex)) return;
      const comment = comments[index];
      if (KnowledgeBaseTemplate.getSafeCommentType(comment) === "markdownComment" &&
          KnowledgeBaseTemplate.isStandaloneMarkdownMarginNoteLinkText(KnowledgeBaseTemplate.getSafeCommentText(comment))) return;
      indices.push(index);
    });
    return indices;
  }

  run(operation, { trackFieldPositions = false, allowNonAppendMerge = false } = {}) {
    if (!this.enabled && !this.proofRecord && !trackFieldPositions) return operation();
    this.allowNonAppendMerge = allowNonAppendMerge;
    const previous = ProofMergeCheckFoldSession.current;
    try {
      this.install();
      ProofMergeCheckFoldSession.current = this.proofRecord;
      const result = operation();
      if (result && typeof result.then === "function") throw new Error("证明合并必须同步完成，已停止自动折叠");
      if (this.enabled) this.destinationNotes.forEach(note => this.finish(note));
      if (this.proofRecordStarted) this.proofRecord.save();
      return result;
    } catch (error) {
      throw new Error(`${error.message || error}；已合并 ${this.mergedCount} 张卡片，已核对折叠 ${this.foldedCount} 条评论`);
    } finally {
      ProofMergeCheckFoldSession.current = previous;
      this.restores.reverse().forEach(restore => restore());
    }
  }
}

if (typeof module === "object" && module.exports) module.exports = ProofMergeCheckFoldSession;
