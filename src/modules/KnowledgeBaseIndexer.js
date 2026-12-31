/**
 * 知识库索引器 - 用于构建和管理搜索索引
 */
var KnowledgeBaseIndexer = KnowledgeBaseIndexer || class KnowledgeBaseIndexer {
  static supplementalSearchFieldConfig = {
    "定义": ["相关思考"],
    "命题": ["证明", "相关思考"],
    "例子": ["证明", "相关思考"],
    "反例": ["证明", "相关思考"],
    "思想方法": ["证明", "相关思考"],
  }

  /**
   * 清理文本中的高亮标记
   * MarginNote 内部使用 __HL_数字_数字__ 格式标记文本样式
   * 这些标记在构建索引时需要清理，避免显示乱码
   *
   * @param {string} text - 要清理的文本
   * @returns {string} 清理后的文本
   */
  static cleanHighlightMarkers(text) {
    if (!text) return "";
    // 移除 MarginNote 内部的高亮标记：__HL_数字_数字__
    return text.replace(/__HL_\d+_\d+__/g, "");
  }

  /**
   * 解码 HTML 实体为原始字符
   * 确保存储的标题是原始文本格式，避免 HTML 实体被双重转义
   *
   * @param {string} text - 可能包含 HTML 实体的文本（如 &lt;、&gt;、&amp; 等）
   * @returns {string} - 解码后的原始文本
   *
   * @example
   * // 输入: "&lt;Tx, y&gt;=&lt;x, Sy&gt;"
   * // 输出: "<Tx, y>=<x, Sy>"
   */
  static decodeHtmlEntities(text) {
    if (!text) return "";

    // HTML 实体映射表（常用实体）
    const entities = {
      '&lt;': '<',
      '&gt;': '>',
      '&amp;': '&',
      '&quot;': '"',
      '&apos;': "'",
      '&nbsp;': ' ',
      '&copy;': '©',
      '&reg;': '®',
      '&trade;': '™'
    };

    // 替换命名实体、十进制数字实体和十六进制数字实体
    return text
      .replace(/&[a-zA-Z]+;/g, (match) => entities[match] || match)
      .replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
      .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  static normalizeSupplementalSearchText(text) {
    if (!text) return "";
    return this.decodeHtmlEntities(this.cleanHighlightMarkers(String(text)))
      .replace(/\s+/g, " ")
      .trim();
  }

  static getStaleIndexIdsForNote(note, extraIds = []) {
    const ids = []
    if (Array.isArray(extraIds)) {
      extraIds.forEach(id => {
        if (id !== undefined && id !== null && String(id).trim()) {
          ids.push(String(id).trim())
        }
      })
    }
    if (note && note.kbSourceExcerptNoteId) {
      ids.push(String(note.kbSourceExcerptNoteId).trim())
    }
    const currentId = note && note.noteId ? String(note.noteId) : ""
    return Array.from(new Set(ids.filter(id => id && id !== currentId)))
  }

  static getRemovedIdsFromIncrementalIndex(incrementalIndex) {
    const metadataIds = incrementalIndex && incrementalIndex.metadata && Array.isArray(incrementalIndex.metadata.removedIds)
      ? incrementalIndex.metadata.removedIds
      : []
    const topLevelIds = incrementalIndex && Array.isArray(incrementalIndex.removedIds)
      ? incrementalIndex.removedIds
      : []
    return Array.from(new Set(metadataIds.concat(topLevelIds)
      .map(id => id === undefined || id === null ? "" : String(id).trim())
      .filter(Boolean)))
  }

  static updateIncrementalRemovedIds(incrementalIndex, staleIds = [], activeId = "") {
    if (!incrementalIndex.metadata) {
      incrementalIndex.metadata = {}
    }
    const currentRemovedIds = this.getRemovedIdsFromIncrementalIndex(incrementalIndex)
    const activeKey = String(activeId || "").trim()
    const removedIds = Array.from(new Set(currentRemovedIds.concat(staleIds)
      .map(id => id == null ? "" : String(id).trim())
      .filter(id => id && id !== activeKey)))
    incrementalIndex.metadata.removedIds = removedIds
    // Older readers still consume the top-level list when it is present.
    if (Array.isArray(incrementalIndex.removedIds)) incrementalIndex.removedIds = removedIds.slice()
  }

  static extractSearchableTextFromComment(comment) {
    if (!comment) return "";

    const commentType = KnowledgeBaseTemplate.getSafeCommentType(comment);
    if (!["textComment", "markdownComment", "mergedTextComment"].includes(commentType)) {
      return "";
    }

    let text = KnowledgeBaseTemplate.getSafeCommentText(comment);
    if (!text || !text.trim()) return "";

    if (commentType === "markdownComment") {
      const hasLeadingDash = text.startsWith("- ");
      const cleanText = hasLeadingDash ? text.substring(2) : text;
      if (
        typeof HtmlMarkdownUtils !== "undefined" &&
        HtmlMarkdownUtils &&
        typeof HtmlMarkdownUtils.isHtmlMDComment === "function" &&
        HtmlMarkdownUtils.isHtmlMDComment(cleanText)
      ) {
        try {
          text = HtmlMarkdownUtils.getSpanTextContent(cleanText) || "";
        } catch (_) {
          text = cleanText;
        }
      } else {
        text = cleanText
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/marginnote4app:\/\/note\/[0-9A-Fa-f-]{36}/g, " ");
      }
    }

    return this.normalizeSupplementalSearchText(text);
  }

  static extractSupplementalSearchText(note, noteType) {
    const fieldNames = this.supplementalSearchFieldConfig[noteType];
    if (!note || !noteType || !Array.isArray(fieldNames) || fieldNames.length === 0) {
      return "";
    }

    try {
      const commentsObj = KnowledgeBaseTemplate.parseNoteComments(note);
      const fields = commentsObj && Array.isArray(commentsObj.htmlCommentsObjArr)
        ? commentsObj.htmlCommentsObjArr
        : [];
      if (fields.length === 0) return "";

      const comments = KnowledgeBaseTemplate.getSafeComments(note, true);
      if (comments.length === 0) return "";

      const normalizedTargets = fieldNames
        .map(fieldName => KnowledgeBaseTemplate.resolveFieldName(fieldName, noteType))
        .map(fieldName => KnowledgeBaseTemplate.normalizeFieldName(fieldName))
        .filter(Boolean);
      const targetSet = new Set(normalizedTargets);
      const textParts = [];
      const seenTexts = new Set();

      fields.forEach(field => {
        const normalizedFieldName = KnowledgeBaseTemplate.normalizeFieldName(field && field.text ? field.text : "");
        if (!targetSet.has(normalizedFieldName)) return;

        const indices = Array.isArray(field.excludingFieldBlockIndexArr)
          ? field.excludingFieldBlockIndexArr
          : [];
        indices.forEach(index => {
          const text = this.extractSearchableTextFromComment(comments[index]);
          if (!text) return;
          const dedupeKey = text.toLowerCase();
          if (seenTexts.has(dedupeKey)) return;
          seenTexts.add(dedupeKey);
          textParts.push(text);
        });
      });

      return textParts.join(" ");
    } catch (error) {
      KnowledgeBaseUtils.addErrorLog(error, "KnowledgeBaseIndexer: extractSupplementalSearchText");
      return "";
    }
  }

  /**
   * 保存证明引用的稳定身份，供后续知识点关联消费；不读取目标卡片。
   * 缺少 proofLinks 的旧索引尚未采集，空数组表示本次采集没有引用。
   */
  static extractProofLinks(note, noteType) {
    if (!note || !["命题", "例子", "反例", "思想方法"].includes(noteType)) return [];
    const fieldName = KnowledgeBaseTemplate.resolveFieldName("证明", noteType);
    const urls = KnowledgeBaseTemplate.extractNoteLinkUrlsFromField(note, fieldName);
    const seen = new Set();
    const links = [];
    urls.forEach(url => {
      const noteId = KnowledgeBaseTemplate.extractNoteIdFromLinkUrl(url).toUpperCase();
      if (!noteId || seen.has(noteId)) return;
      seen.add(noteId);
      links.push({ noteId, url });
    });
    return links;
  }

  /**
   * 导出证明类字段内的有序评论结构快照（仅采集非空证明卡片，不读取图片或手写字节）。
   * 供章节预备与局部整理阶段审查旧式割裂证明（text + linkComment）并安全生成 proofUpgrades。
   */
  static extractProofComments(note, noteType) {
    if (!note || !["命题", "例子", "反例", "思想方法"].includes(noteType)) return [];
    try {
      const commentsObj = KnowledgeBaseTemplate.parseNoteComments(note);
      const fields = commentsObj && Array.isArray(commentsObj.htmlCommentsObjArr)
        ? commentsObj.htmlCommentsObjArr
        : [];
      if (fields.length === 0) return [];
      const comments = KnowledgeBaseTemplate.getSafeComments(note, true);
      if (comments.length === 0) return [];
      const targetNorm = KnowledgeBaseTemplate.normalizeFieldName(
        KnowledgeBaseTemplate.resolveFieldName("证明", noteType)
      );
      if (!targetNorm) return [];
      const out = [];
      for (const field of fields) {
        const fieldNorm = KnowledgeBaseTemplate.normalizeFieldName(field && field.text ? field.text : "");
        if (fieldNorm !== targetNorm) continue;
        const indices = Array.isArray(field.excludingFieldBlockIndexArr)
          ? field.excludingFieldBlockIndexArr
          : [];
        for (const index of indices) {
          if (out.length >= 60) break;
          const cm = comments[index];
          if (!cm) continue;
          const cType = KnowledgeBaseTemplate.getSafeCommentType(cm);
          const hasDrawing = Boolean(cm.paint || cm.drawing)
            || cType === "drawingComment"
            || cType.includes("Drawing");
          const hasImage = Boolean(cm.q_hpic || cm.image)
            || cType === "imageComment"
            || cType === "mergedImageComment";
          if (hasDrawing || hasImage) {
            out.push({ index, kind: hasDrawing ? "drawing" : "image" });
            continue;
          }
          const rawText = String(KnowledgeBaseTemplate.getSafeCommentText(cm) || cm.markdown || cm.q_htext || "").trim();
          if (cType === "linkComment" || cType === "LinkNote") {
            const linkId = typeof KnowledgeBaseTemplate.extractNoteIdFromLinkUrl === "function"
              ? String(KnowledgeBaseTemplate.extractNoteIdFromLinkUrl(rawText) || "").trim().toUpperCase()
              : "";
            if (linkId) {
              out.push({ index, kind: "link", linkNoteId: linkId });
            } else if (rawText) {
              out.push({ index, kind: "text", text: rawText.slice(0, 2000) });
            }
            continue;
          }
          if (!rawText) continue;
          let kind = "text";
          if (cType === "markdownComment" || Boolean(cm.markdown)) {
            kind = /^<span\b/i.test(rawText) ? "htmlmd" : "markdown";
          } else if (cType === "mergedTextComment") {
            kind = "mergedExcerpt";
          }
          out.push({
            index,
            kind,
            text: rawText.length <= 2000 ? rawText : `${rawText.slice(0, 1999)}…`,
          });
        }
        if (out.length >= 60) break;
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  /**
   * 提取「定义」卡片顶部定义区的结构化评论与图片/文本摘录快照（零媒体字节读取）。
   * 仅扫描首个模板字段标题之前（或全部无模板时的顶层评论）以及 excerptPic / excerptText，
   * 便于桌面端区分“真·空壳定义”与“已含截图/文本定义”。
   */
  static extractDefinitionComments(note, noteType) {
    if (!note || noteType !== "定义") return [];
    try {
      const commentsObj = KnowledgeBaseTemplate.parseNoteComments(note);
      const fields = commentsObj && Array.isArray(commentsObj.htmlCommentsObjArr)
        ? commentsObj.htmlCommentsObjArr
        : [];
      const comments = KnowledgeBaseTemplate.getSafeComments(note, true);
      const firstFieldIndex = fields.length > 0
        ? Math.min(...fields.map(field => {
          if (Number.isInteger(field && field.index)) return field.index;
          const fieldText = String((field && field.text) || '').trim();
          const matched = fieldText ? comments.findIndex(c => c && String(c.text || '').trim() === fieldText) : -1;
          return matched >= 0 ? matched : comments.length;
        }))
        : comments.length;
      const out = [];
      if (note.excerptPic) {
        out.push({ index: -1, kind: "image" });
      }
      const primaryText = String(note.excerptText || "").trim();
      if (primaryText) {
        out.push({
          index: -1,
          kind: "excerptText",
          text: primaryText.length <= 2000 ? primaryText : `${primaryText.slice(0, 1999)}…`,
        });
      }
      for (let index = 0; index < Math.min(firstFieldIndex, comments.length); index++) {
        if (out.length >= 30) break;
        const cm = comments[index];
        if (!cm) continue;
        const cType = KnowledgeBaseTemplate.getSafeCommentType(cm);
        const hasDrawing = Boolean(cm.paint || cm.drawing)
          || cType === "drawingComment"
          || cType.includes("Drawing");
        const hasImage = Boolean(cm.q_hpic || cm.image)
          || cType === "imageComment"
          || cType === "mergedImageComment";
        if (hasDrawing || hasImage) {
          out.push({ index, kind: hasDrawing ? "drawing" : "image" });
          continue;
        }
        const rawText = String(KnowledgeBaseTemplate.getSafeCommentText(cm) || cm.markdown || cm.q_htext || "").trim();
        if (cType === "linkComment" || cType === "LinkNote") {
          const linkId = typeof KnowledgeBaseTemplate.extractNoteIdFromLinkUrl === "function"
            ? String(KnowledgeBaseTemplate.extractNoteIdFromLinkUrl(rawText) || "").trim().toUpperCase()
            : "";
          if (linkId) {
            out.push({ index, kind: "link", linkNoteId: linkId });
          } else if (rawText) {
            out.push({ index, kind: "text", text: rawText.slice(0, 2000) });
          }
          continue;
        }
        if (!rawText) continue;
        let kind = "text";
        if (cType === "markdownComment" || Boolean(cm.markdown)) {
          kind = /^<span\b/i.test(rawText) ? "htmlmd" : "markdown";
        } else if (cType === "mergedTextComment") {
          kind = "mergedExcerpt";
        }
        out.push({
          index,
          kind,
          text: rawText.length <= 2000 ? rawText : `${rawText.slice(0, 1999)}…`,
        });
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  /**
   * 提取卡片顶部摘录区的文本。
   * 这里只读取 MarginNote 已经提供的文本字段，不读取 excerptPic、paint 或 drawing，
   * 因此图片和手写不会在全量索引阶段触发 OCR，也不会把媒体数据塞进 JSON。
   */
  static extractExcerptAreaText(note) {
    if (!note) return "";
    const candidates = [
      note.excerptText,
      note.mainExcerptText,
      note.excerpt && note.excerpt.text,
      note.excerpt && note.excerpt.content,
    ];
    for (const candidate of candidates) {
      const text = this.normalizeSupplementalSearchText(candidate);
      if (text) return text;
    }
    return "";
  }

  static truncateSearchEvidenceText(text, limit = 4000) {
    const normalized = this.normalizeSupplementalSearchText(text);
    if (!normalized) return "";
    const maxLength = Math.max(160, Number(limit) || 4000);
    return normalized.length <= maxLength
      ? normalized
      : `${normalized.slice(0, maxLength - 1)}…`;
  }

  /**
   * 为 AI 候选精排保留可追溯的字段证据。
   * evidence 的来源严格限定为：标题、顶部摘录区、关键词字段，以及已有的文本型
   * 证明/相关思考字段。图片、绘图和手写评论没有文本时直接跳过，不在此处 OCR。
   */
  static buildSearchEvidence(entry, keywordsContent, excerptAreaText, supplementalSearchText, noteType) {
    const evidence = [];
    const append = (field, text, extra = {}) => {
      const normalized = this.truncateSearchEvidenceText(text);
      if (!normalized) return;
      evidence.push({ field, text: normalized, ...extra });
    };

    append("title", entry && entry.title);
    append("excerptArea", excerptAreaText);
    append("keywords", keywordsContent);
    if (supplementalSearchText) {
      append("supportingFields", supplementalSearchText, {
        fieldNames: Array.isArray(this.supplementalSearchFieldConfig[noteType])
          ? this.supplementalSearchFieldConfig[noteType].slice()
          : [],
      });
    }
    return evidence;
  }

  /**
   * 构建搜索索引（异步分片版本）
   * @param {Array<string>|MNNote} rootNotes - 根卡片
   * @param {Array<string>} targetTypes - 目标卡片类型数组，如 ["定义", "命题", "归类"]
   * @param {string} mode - 索引模式: "light" (轻量，默认) 或 "full" (全量，含同义词扩展)
   * @param {Object} options - 可选的按来源过滤器
   * @param {Function} options.shouldIndexNote - 返回 false 时跳过该根或子孙卡片
   * @returns {Promise<Object>} 包含metadata的主索引对象
   */
  static async buildSearchIndex(rootNotes, targetTypes = ["定义", "命题", "例子", "反例", "归类", "思想方法", "问题"], mode = "light", options = {}) {
    if (typeof SynonymManager !== 'undefined' && SynonymManager && typeof SynonymManager.reloadLibrary === 'function') {
      SynonymManager.reloadLibrary();
    }
    // 显示构建提示
    MNUtil.showHUD(`正在构建${mode === "full" ? "全量" : "轻量"}索引...`);
    KnowledgeBaseUtils.createOrUpdateProgressNotification(
      'main-index',
      0,
      1,
      `正在构建${mode === "full" ? "全量" : "轻量"}索引...`,
      '主知识库索引'
    );

    const BATCH_SIZE = 500;  // 降低到 500，更频繁地清理内存
    const TEMP_FILE_PREFIX = "kb-index-temp-";
    const PART_SIZE = 5000;  // 每个最终分片包含 5000 个卡片
    const shouldIndexNote = typeof options.shouldIndexNote === 'function'
      ? options.shouldIndexNote
      : null
    const usageScoreMap = this.getPersistedUsageScoreMap(mode)

    const manifest = {
      metadata: {
        version: "3.0",  // 新版本号
        lastUpdated: new Date().toISOString(),
        updateTime: Math.floor(Date.now() / 1000),  // 🆕 添加秒级时间戳
        totalCards: 0,
        targetTypes: targetTypes,
        partSize: PART_SIZE,
        totalParts: 0,
        synonymRevision: typeof SynonymManager !== 'undefined' && SynonymManager
          ? SynonymManager.getSynonymRevision()
          : '',
        tempFiles: []  // 记录临时文件
      },
      parts: []
    };
    const circularNotificationSessionId = KnowledgeBaseUtils.beginCircularReferenceNotificationSession('KnowledgeBaseIndexer.buildSearchIndex')
    
    let publication;
    try {
      publication = this.beginShardPublication("kb-search-index-" + mode, MNUtil.dbFolder + "/data/kb-incremental-index.json");
      manifest.metadata.generation = publication.generation;
      let tempFileCount = 0;
      let currentBatch = [];
      let processedCount = 0;
      let validCount = 0;
      let totalEstimatedCount = 0;
      const processedIds = new Set();  // 使用 Set 而非 Map 节省内存
      
      const excluded = typeof KnowledgeBaseExcerptWorkflow === "undefined" ? () => false : KnowledgeBaseExcerptWorkflow.exclusionPredicate();
      // 先创建所有 rootNote 对象并缓存（避免重复创建导致 descendants 丢失）
      const rootNoteObjects = [];
      for (const _rootNote of rootNotes) {
        const rootNote = MNNote.new(_rootNote);
        if (excluded(rootNote)) continue;
        if (!rootNote) {
          MNLog.error({
            message: "无法创建 MNNote 对象，跳过此根卡片",
            source: "KnowledgeBaseIndexer"
          });
          continue;
        }

        // 🆕 添加详细的调试信息
        KnowledgeBaseUtils.emitRuntimeLog('INFO', {
          message: "开始处理根卡片",
          source: "KnowledgeBaseIndexer",
          detail: {
            noteId: rootNote.noteId,
            noteTitle: rootNote.noteTitle,
            childNotesCount: rootNote.childNotes?.length || 0
          }
        });

        // 🆕 使用 try-catch 捕获 descendantNodes 可能的栈溢出错误
        let descendantResult;
        try {
          // 获取 descendants 并缓存
          descendantResult = rootNote.descendantNodes;
        } catch (error) {
          // 捕获栈溢出错误（通常是循环引用导致）
          const errorMsg = error?.message || String(error);
          if (errorMsg.includes("Maximum call stack") || errorMsg.includes("stack")) {
            MNLog.error({
              message: "获取 descendants 时发生栈溢出（可能存在循环引用）",
              source: "KnowledgeBaseIndexer",
              detail: {
                noteId: rootNote.noteId,
                noteTitle: rootNote.noteTitle,
                errorMessage: errorMsg,
                errorStack: error?.stack
              }
            });
          } else {
            MNLog.error({
              message: "获取 descendants 失败",
              source: "KnowledgeBaseIndexer",
              detail: {
                noteId: rootNote.noteId,
                noteTitle: rootNote.noteTitle,
                errorMessage: errorMsg,
                errorStack: error?.stack
              }
            });
          }
          continue;
        }

        // 🆕 检查 descendantNodes 返回值
        if (!descendantResult) {
          MNLog.error({
            message: "descendantNodes 返回 undefined",
            source: "KnowledgeBaseIndexer",
            detail: {
              noteId: rootNote.noteId,
              noteTitle: rootNote.noteTitle,
              hasChildNotes: !!rootNote.childNotes,
              childNotesType: typeof rootNote.childNotes
            }
          });
          continue;
        }

        const descendants = (descendantResult.descendant || []).filter(note => !excluded(note));
        KnowledgeBaseUtils.emitRuntimeLog('INFO', {
          message: "成功获取 descendants",
          source: "KnowledgeBaseIndexer",
          detail: {
            noteId: rootNote.noteId,
            noteTitle: rootNote.noteTitle,
            descendantsCount: descendants.length
          }
        });

        totalEstimatedCount += descendants.length + 1;  // +1 是根节点本身

        // 缓存 rootNote 对象和它的 descendants
        rootNoteObjects.push({
          rootNote: rootNote,
          descendants: descendants
        });
      }

      // 🆕 全量模式启动提示：告知用户同义词扩展会耗时较长
      if (mode === "full") {
        MNUtil.showHUD("🔄 全量模式：将进行同义词扩展（耗时较长，请耐心等待）");
        await MNUtil.delay(2);  // 给用户 2 秒阅读时间
      }

      // 显示初始进度
      this.showProgressHUD(0, totalEstimatedCount, "开始构建索引");
      
      // 流式处理每个缓存的根节点
      for (let rootIndex = 0; rootIndex < rootNoteObjects.length; rootIndex++) {
        const { rootNote, descendants } = rootNoteObjects[rootIndex];
        
        // 先处理根节点本身
        if (!processedIds.has(rootNote.noteId)) {
          if (!shouldIndexNote || shouldIndexNote(rootNote, { rootNote, isRoot: true })) {
            const noteType = KnowledgeBaseTemplate.getNoteType(rootNote);
            if (noteType && targetTypes.includes(noteType)) {
              const entry = this.buildIndexEntry(rootNote, mode, {
                usageScore: usageScoreMap.get(String(rootNote.noteId)) || 0,
              });
              if (entry) {
                currentBatch.push(entry);
                validCount++;
              }
            }
          }
          processedIds.add(rootNote.noteId);
          processedCount++;
        }
        
        // 分批处理子孙节点
        for (let i = 0; i < descendants.length; i++) {
          const descendant = descendants[i];
          
          // 检查是否需要保存当前批次到临时文件
          if (currentBatch.length >= BATCH_SIZE) {
            // 保存到临时文件
            const tempFileName = `${TEMP_FILE_PREFIX}${publication.generation}-${tempFileCount}.json`;
            const tempFilePath = MNUtil.tempFolder + "/" + tempFileName;
            
            publication.assertCurrent();
            if (!MNUtil.writeJSON(tempFilePath, {
              batchNumber: tempFileCount,
              data: currentBatch,
              count: currentBatch.length
            })) throw new Error("索引临时批次写入失败");
            
            manifest.metadata.tempFiles.push(tempFileName);
            tempFileCount++;
            
            // 清空当前批次，释放内存
            currentBatch = [];
            
            // 显示进度
            this.showProgressHUD(processedCount, totalEstimatedCount, 
                                `处理中... 已保存 ${tempFileCount} 个临时文件`);
            
            // 给 UI 时间更新
            await MNUtil.delay(0.001);
          }
          
          // 处理单个节点
          const noteId = descendant.noteId || descendant;
          if (!processedIds.has(noteId)) {
            // 附属根会过滤大量卡片，先执行轻量来源筛选，避免无效的父级类型推断。
            const mnNote = MNNote.new(descendant);
            if (mnNote && mnNote.noteId) {
              const shouldInclude = !shouldIndexNote ||
                shouldIndexNote(mnNote, { rootNote, isRoot: false });
              if (shouldInclude) {
                const noteType = KnowledgeBaseTemplate.getNoteType(mnNote);
                if (noteType && targetTypes.includes(noteType)) {
                  const entry = this.buildIndexEntry(mnNote, mode, {
                    usageScore: usageScoreMap.get(String(mnNote.noteId)) || 0,
                  });
                  if (entry) {
                    currentBatch.push(entry);
                    validCount++;
                  }
                }
              }
              processedIds.add(noteId);
            }
          }
          processedCount++;
          if (processedCount % 100 === 0) {
            await this.yieldMainIndexProgress(
              processedCount,
              totalEstimatedCount,
              tempFileCount,
              mode,
            );
          }
        }
        
        // 释放 descendants 引用，帮助垃圾回收
        descendants.length = 0;
      }
      
      // 保存最后一批到临时文件
      if (currentBatch.length > 0) {
        const tempFileName = `${TEMP_FILE_PREFIX}${publication.generation}-${tempFileCount}.json`;
        const tempFilePath = MNUtil.tempFolder + "/" + tempFileName;
        
        publication.assertCurrent();
        if (!MNUtil.writeJSON(tempFilePath, {
          batchNumber: tempFileCount,
          data: currentBatch,
          count: currentBatch.length
        })) throw new Error("索引临时批次写入失败");
        
        manifest.metadata.tempFiles.push(tempFileName);
        tempFileCount++;
      }
      
      // 合并临时文件到最终分片
      MNUtil.showHUD(`正在合并${mode === "full" ? "全量" : "轻量"}索引文件...`);
      await this.mergeTempFilesToParts(manifest, mode, publication);

      // 更新元数据
      manifest.metadata.totalCards = validCount;

      // 保存主索引文件
      manifest.metadata.mode = mode;
      manifest.metadata.lastUpdated = new Date().toISOString();
      manifest.metadata.updateTime = Math.floor(Date.now() / 1000);
      publication.publish(manifest, () => this.clearIncrementalIndex());

      // 🆕 保存当前构建的索引模式到配置（确保 WebView 能正确加载）
      KnowledgeBaseConfig.config.searchIndexMode = mode;
      KnowledgeBaseConfig.save();
      KnowledgeBaseUtils.emitRuntimeLog('INFO', `✅ 已将搜索索引模式设置为: ${mode}`);

      const successMessage = `${mode === "full" ? "全量" : "轻量"}索引构建完成：共 ${validCount} 张卡片，${manifest.metadata.totalParts} 个分片`;
      KnowledgeBaseUtils.finishProgressNotification(
        'main-index',
        successMessage,
        `有效卡片：${validCount}\n分片：${manifest.metadata.totalParts}`,
        '主知识库索引'
      );
      MNUtil.showHUD(successMessage);

    } catch (error) {
      publication?.abandon();
      // 🆕 处理 error 为 undefined 的情况
      const errorMessage = error?.message || String(error) || "未知错误";
      const errorDetails = {
        message: error?.message || "未知错误",
        stack: error?.stack || "无堆栈信息",
        type: typeof error,
        raw: error
      };

      KnowledgeBaseUtils.createErrorNotification(
        '构建索引失败',
        errorMessage,
        '主知识库索引',
        errorDetails
      );
      MNUtil.showHUD("构建索引失败：" + errorMessage);
      MNLog.error({
        message: "索引构建失败",
        source: "KnowledgeBaseIndexer: buildSearchIndex",
        detail: errorDetails
      });
      return null;
    } finally {
      KnowledgeBaseIndexer.cleanupTempFiles(manifest.metadata.tempFiles, TEMP_FILE_PREFIX, publication?.generation);
      KnowledgeBaseUtils.endCircularReferenceNotificationSession(circularNotificationSessionId)
    }
    
    return manifest;
  }

  static async yieldMainIndexProgress(processedCount, totalEstimatedCount, tempFileCount, mode) {
    if (processedCount <= 0 || processedCount % 100 !== 0) return false;
    const message = mode === "full"
      ? `处理中（含同义词扩展）... (${tempFileCount} 个临时文件)`
      : `处理中... (${tempFileCount} 个临时文件)`;
    this.showProgressHUD(processedCount, totalEstimatedCount, message);
    await MNUtil.delay(0.001);
    return true;
  }
  
  /**
   * 统计挂载在证明类母卡之下、尚未合并的纯粉色证明步骤子卡数量（受限只读 BFS）。
   * 绝不读取图片/手写字节，也不写入卡片属性。
   */
  static extractPendingPinkSummary(note, noteType) {
    if (!note || !["命题", "例子", "反例", "思想方法"].includes(noteType)) {
      return { count: 0, rootCount: 0 };
    }
    const children = Array.isArray(note.childNotes) ? note.childNotes : [];
    if (children.length === 0) return { count: 0, rootCount: 0 };

    const visited = new Set([note]);
    const queue = [];
    let count = 0;
    let rootCount = 0;
    const MAX_VISITED = 100;
    const MAX_DEPTH = 12;

    for (const ch of children) {
      if (!ch || visited.has(ch)) continue;
      if (KnowledgeBaseTemplate.isUnmergedProofStepPinkCard && KnowledgeBaseTemplate.isUnmergedProofStepPinkCard(ch, { underProofCard: true })) {
        rootCount += 1;
        queue.push({ node: ch, depth: 1 });
      }
    }

    for (let i = 0; i < queue.length && visited.size < MAX_VISITED; i++) {
      const item = queue[i];
      const cur = item.node;
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      count += 1;
      if (item.depth >= MAX_DEPTH) continue;
      const subChildren = Array.isArray(cur.childNotes) ? cur.childNotes : [];
      for (const sub of subChildren) {
        if (!sub || visited.has(sub)) continue;
        if (KnowledgeBaseTemplate.isUnmergedProofStepPinkCard && KnowledgeBaseTemplate.isUnmergedProofStepPinkCard(sub, { underProofCard: true })) {
          queue.push({ node: sub, depth: item.depth + 1 });
        }
      }
    }

    return { count, rootCount };
  }

  /**
   * 构建单个卡片的索引条目
   * @private
   * @param {MNNote} note - 要建立索引的卡片
   * @param {string} mode - 索引模式: "light" (轻量) 或 "full" (全量，含同义词扩展)
   */
  static buildIndexEntry(note, mode = "light", options = {}) {
    if (typeof KnowledgeBaseExcerptWorkflow !== "undefined" && KnowledgeBaseExcerptWorkflow.excludes(note)) return null;
    if (KnowledgeBaseTemplate.isRequiredPropositionsClassification && KnowledgeBaseTemplate.isRequiredPropositionsClassification(note)) {
      if (options.diagnostic) options.diagnostic.reason = "workflow-classification";
      return null;
    }
    if (KnowledgeBaseTemplate.isUnmergedProofStepPinkCard && KnowledgeBaseTemplate.isUnmergedProofStepPinkCard(note, options)) {
      if (options.diagnostic) options.diagnostic.reason = "unmerged-pink-proof-step";
      return null;
    }
    // 基本防御性检查
    if (!note || !note.noteId) {
      if (options.diagnostic) options.diagnostic.reason = 'invalid-note';
      KnowledgeBaseUtils.log(`防御性检查没通过`, "buildIndexEntry");
      return null;
    }

    // 初始化基本条目信息
    const usageScore = this.normalizeUsageScore(
      options && options.usageScore !== undefined ? options.usageScore : 0,
    );
    const parentId = note.parentNoteId;
    let entry = {
      id: String(note.noteId),
      type: undefined,
      title: this.decodeHtmlEntities(this.cleanHighlightMarkers(note.title || "")),
      parentId: KnowledgeBaseTemplate.isNSNullLike(parentId) ? null : String(parentId) || null,
      usageScore,
    };

    try {
      // 获取卡片类型
      const noteType = KnowledgeBaseTemplate.getNoteType(note);
      entry.type = noteType;
      if (options.diagnostic) {
        options.diagnostic.hasType = !!noteType;
        options.diagnostic.classification = noteType === '归类';
      }

      // ✅ 过滤掉 noteType 为 undefined 的卡片
      if (!noteType) {
        if (options.diagnostic) options.diagnostic.reason = 'missing-type';
        // KnowledgeBaseUtils.log(`跳过无类型卡片: ${note.noteId}`, "buildIndexEntry");
        return null;
      }

      // 解析标题
      const parsedTitle = KnowledgeBaseTemplate.parseNoteTitle(note) || {};

      // 获取关键词
      const keywordsContent = KnowledgeBaseTemplate.getKeywordsFromNote(note) || "";
      const excerptAreaText = this.extractExcerptAreaText(note);

      // 根据卡片类型设置不同字段
      if (noteType === "归类") {
        entry.classificationSubtype = parsedTitle.type || "";
        entry.content = parsedTitle.content || "";
      } else {
        if (parsedTitle.prefixContent) {
          entry.prefix = parsedTitle.prefixContent;
        }
        if (parsedTitle.titleLinkWordsArr && parsedTitle.titleLinkWordsArr.length > 0) {
          entry.titleLinkWords = parsedTitle.titleLinkWordsArr.join("; ");
        }
      }

      // 添加关键词
      if (keywordsContent) {
        entry.keywords = keywordsContent;
      }

      if (excerptAreaText) {
        entry.excerptArea = this.truncateSearchEvidenceText(excerptAreaText);
      }

      // 构建搜索文本（基础版本）
      entry.searchText = this.buildSearchText(parsedTitle, noteType, keywordsContent);
      const supplementalSearchText = this.extractSupplementalSearchText(note, noteType);
      entry.proofLinks = this.extractProofLinks(note, noteType);
      const proofComments = typeof this.extractProofComments === "function"
        ? this.extractProofComments(note, noteType)
        : [];
      if (proofComments.length > 0) {
        entry.proofComments = proofComments;
      }
      const definitionComments = typeof this.extractDefinitionComments === "function"
        ? this.extractDefinitionComments(note, noteType)
        : [];
      if (definitionComments.length > 0) {
        entry.definitionComments = definitionComments;
      }
      const pendingPink = typeof this.extractPendingPinkSummary === "function"
        ? this.extractPendingPinkSummary(note, noteType)
        : { count: 0, rootCount: 0 };
      if (pendingPink.count > 0) {
        entry.pendingPinkCount = pendingPink.count;
        entry.pendingPinkRootCount = pendingPink.rootCount;
      }
      entry.searchEvidence = this.buildSearchEvidence(
        entry,
        keywordsContent,
        excerptAreaText,
        supplementalSearchText,
        noteType,
      );
      if (excerptAreaText) {
        entry.searchText = `${entry.searchText} ${excerptAreaText}`.trim().toLowerCase();
      }
      if (supplementalSearchText) {
        entry.searchText = `${entry.searchText} ${supplementalSearchText}`.trim().toLowerCase();
      }

      // 🆕 全量模式：扩展同义词
      if (mode === "full") {
        entry.searchText = this.expandSearchTextWithSynonyms(entry.searchText);
      }

      // ✅ 过滤掉搜索文本为空或只有类型名的卡片
      // 移除类型名后，如果没有实质性内容，则过滤掉
      const searchTextWithoutType = entry.searchText.replace(new RegExp(`^${noteType}\\s*`, 'i'), '').trim();
      if (!searchTextWithoutType) {
        if (options.diagnostic) options.diagnostic.reason = 'empty-search';
        // KnowledgeBaseUtils.log('移除类型名后，如果没有实质性内容', "KnowledgeBaseIndexer: buildIndexEntry");
        return null;
      }

      // ========================================
      // 📦 预处理排除词组信息（性能优化）
      // ========================================
      //
      // 在索引构建阶段，预先分析每张卡片的排除词污染情况，避免搜索时重复计算。
      //
      // 为什么需要预处理？
      // 1. 性能优化：索引构建时计算一次，搜索时直接使用（避免重复分析）
      // 2. 数据一致性：确保索引和搜索使用相同的排除逻辑
      // 3. 可追溯性：可在调试时查看每张卡片的排除词信息
      //
      // entry.excludedGroups 数据结构：
      // [
      //   {
      //     triggerWords: ["𝔻", "开单位圆盘", "单位圆盘"],  // 完整触发词列表（组识别）
      //     excludeWords: ["闭单位圆盘"],                  // 卡片包含的排除词
      //     affectedTriggers: ["单位圆盘"]                // 被污染的触发词（排除依据）
      //   }
      // ]
      //
      // 搜索时的使用逻辑：
      // - 用户搜索"单位圆盘"时，激活该排除词组
      // - 系统检查卡片的 affectedTriggers 是否包含"单位圆盘"
      // - 如果包含，则排除该卡片（完全污染）
      // - 如果不包含，则保留该卡片（部分污染或无污染）
      //
      const applicableGroups = this.analyzeExclusionGroups(entry.searchText);
      if (applicableGroups.length > 0) {
        entry.excludedGroups = applicableGroups;
      }

      return entry;

    } catch (error) {
      // 静默失败，返回 null（不索引出错的卡片）
      if (options.diagnostic) {
        options.diagnostic.reason = 'build-exception';
        options.diagnostic.errorName = error && error.name || 'Error';
      } else {
        KnowledgeBaseUtils.addErrorLog(error, "KnowledgeBaseIndexer: buildIndexEntry");
      }
      return null;
    }
  }

  static normalizeUsageScore(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    return Math.min(1000, Math.max(0, Math.round(numeric * 100) / 100));
  }

  static getPersistedUsageScoreMap(mode = 'light') {
    const scores = new Map();
    const absorb = (cards) => {
      (Array.isArray(cards) ? cards : []).forEach((card) => {
        const id = String(card?.id || '').trim();
        if (!id) return;
        const score = this.normalizeUsageScore(card?.usageScore);
        if (score > (scores.get(id) || 0)) scores.set(id, score);
      });
    };
    try {
      const manifest = this.loadIndexManifest(mode, false);
      (manifest?.parts || []).forEach((part) => absorb(this.loadIndexPart(part.filename)?.data));
      absorb(this.loadIndex(mode === 'legacy' ? 'kb-search-index.json' : 'kb-search-index.json')?.cards);
      absorb(this.loadIncrementalIndex()?.cards);
    } catch (error) {
      KnowledgeBaseUtils.addErrorLog(error, 'KnowledgeBaseIndexer.getPersistedUsageScoreMap');
    }
    return scores;
  }
  
  /**
   * 构建搜索文本
   * @private
   * @param {Object} parsedTitle - 解析后的标题
   * @param {string} noteType - 笔记类型
   * @param {string} keywordsContent - 关键词内容
   */
  static buildSearchText(parsedTitle, noteType, keywordsContent) {
    let searchableContent = "";
    
    if (noteType === "归类") {
      // 归类卡片：使用content（引号内的内容）+ 类型
      searchableContent = `${parsedTitle.content || ""} ${parsedTitle.type || ""}`.trim();
    } else {
      // 其他卡片类型（定义、命题等）：包含前缀内容和标题链接词
      let contentParts = [];
      
      // 重要：添加前缀内容（这是定义卡片的主要内容）
      if (parsedTitle.prefixContent) {
        contentParts.push(parsedTitle.prefixContent);
      }
      
      // 添加标题链接词
      if (parsedTitle.titleLinkWordsArr && parsedTitle.titleLinkWordsArr.length > 0) {
        contentParts.push(...parsedTitle.titleLinkWordsArr);
      }
      
      // 如果都没有，使用 content
      if (contentParts.length === 0 && parsedTitle.content) {
        contentParts.push(parsedTitle.content);
      }
      
      searchableContent = contentParts.join(" ");
    }
    
    // 处理关键词
    const keywordsForSearch = keywordsContent.replace(/[;；]/g, " ");

    // 在搜索文本中包含类型信息，这样用户可以通过输入类型名称来筛选
    const typeInfo = noteType ? `${noteType} ` : "";

    // 简化版：组合类型、原内容和关键词
    const finalText = `${typeInfo}${searchableContent} ${keywordsForSearch}`.trim().toLowerCase();

    return finalText;
  }

  /**
   * 扩展搜索文本（索引时预处理同义词）
   * 用于全量索引模式，在构建索引时预先展开所有同义词
   *
   * @param {string} text - 原始搜索文本
   * @returns {string} 扩展后的搜索文本（包含所有同义词）
   *
   * @example
   * expandSearchTextWithSynonyms("两两不同 集合")
   * // 返回: "两两不同 两两不等 互不相等 各不相同 集合"
   */
  static expandSearchTextWithSynonyms(text) {
    if (!text || !text.trim()) return text;

    try {
      const expandedWords = new Set();
      const groups = SynonymManager.getSynonymGroups();

      // 🆕 新逻辑：使用子串匹配而非精确词匹配
      // 遍历所有同义词组，检查文本是否包含该组中的任意词
      const lowerText = text.toLowerCase();
      groups.forEach(group => {
        if (group.enabled === false || !SynonymManager.isContextAllowed(group, text)) return;
        const words = group.patternMode ? group.words.filter(word => !word.includes('{{}}')) : group.words;
        const foundWord = words.some(word => group.caseSensitive ? text.includes(word) : lowerText.includes(word.toLowerCase()));
        const patternTextVariants = group.patternMode
          ? this.expandPatternTextWithSynonyms(text, group)
          : [];

        if (foundWord || patternTextVariants.length > 0) {
          // 如果找到匹配，添加该组的所有同义词
          if (foundWord) {
            words.forEach(syn => {
              if (syn && syn.trim()) {
                expandedWords.add(syn.toLowerCase());
              }
            });
          }

          // 生成局部替换变体（支持 ||x|| → ‖x‖）
          if (group.partialReplacement) {
            const partialVariants = KnowledgeBaseTemplate.generatePartialReplacements(text, group);
            partialVariants.forEach(variant => {
              if (variant && variant.trim()) {
                // 将文本变体拆分为单词，逐个添加到集合中（避免完整句子造成重复）
                const words = variant.split(/\s+/).filter(w => w.length > 0);
                words.forEach(word => expandedWords.add(word.toLowerCase()));
              }
            });
          }

          if (group.patternMode) {
            patternTextVariants.forEach(variant => {
              if (variant && variant.trim()) expandedWords.add(variant.toLowerCase());
            });
          }
        }
      });

      // 添加原始文本的所有词（保留原有内容）
      const originalWords = text.split(/\s+/).filter(w => w.length > 0);
      originalWords.forEach(word => expandedWords.add(word));

      // 将扩展后的词汇重新组合（使用空格分隔）
      return Array.from(expandedWords).join(" ");

    } catch (error) {
      // 扩展失败时返回原文本
      KnowledgeBaseUtils.addErrorLog(error, "KnowledgeBaseIndexer: expandSearchTextWithSynonyms");
      return text;
    }
  }

  static expandPatternTextWithSynonyms(text, group) {
    const variants = new Set();
    if (!group?.patternMode || !Array.isArray(group.words)) return [];
    const escapeRegex = value => String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    group.words.forEach(pattern => {
      if (!String(pattern).includes('{{}}')) return;
      const expression = String(pattern).split('{{}}').map(escapeRegex).join('(.*?)');
      const regex = new RegExp(expression, group.caseSensitive ? 'g' : 'gi');
      let match;
      while ((match = regex.exec(String(text))) !== null) {
        group.words.forEach(target => {
          if (target === pattern) return;
          let captureIndex = 1;
          const replacement = String(target).replace(/\{\{\}\}/g, () => match[captureIndex++] || '');
          if (!replacement) return;
          variants.add(`${text.slice(0, match.index)}${replacement}${text.slice(match.index + match[0].length)}`);
        });
        if (match[0] === '') regex.lastIndex += 1;
      }
    });
    return Array.from(variants);
  }

  /**
   * 扩展搜索查询（搜索时动态处理同义词）
   * @param {string} query - 用户输入的搜索词
   * @param {boolean} useSynonyms - 是否使用同义词扩展
   * @returns {string} 扩展后的搜索查询
   */
  static expandSearchQuery(query, useSynonyms = false) {
    if (!useSynonyms || !query) return query;
    
    try {
      // 先检查是否已经包含搜索语法符号，如果有则不扩展
      if (query.includes('v方根') || query.includes('//') || query.includes(';;') || query.includes('!!') || query.includes('[[') || query.includes("{{")) {
        return query;
      }
      
      // 不进行分词！保持用户输入的完整性
      // 只尝试为整个查询词查找同义词
      const expandedTerms = new Set([query.toLowerCase()]);
      
      // 尝试获取整个查询词的同义词
      const synonyms = SynonymManager.expandKeyword(query, true, { context: query });
      synonyms.forEach(s => expandedTerms.add(s.toLowerCase()));
      
      // 如果没有找到同义词（只有原词），直接返回原词
      if (expandedTerms.size === 1) {
        return query;
      }
      
      // 使用 ;; (OR) 连接原词和同义词
      // 这样可以匹配原词或其同义词
      return Array.from(expandedTerms).join(";;");
    } catch (error) {
      KnowledgeBaseUtils.emitRuntimeLog('ERROR', `扩展搜索查询失败: ${error.message}`);
      return query;
    }
  }
  
  /**
   * 过滤搜索结果（搜索时动态处理排除词）
   * @param {Array} results - 搜索结果数组
   * @param {boolean} useExclusion - 是否使用排除词过滤
   * @returns {Array} 过滤后的结果
   */
  static filterSearchResults(results, useExclusion = false) {
    if (!useExclusion || !results || results.length === 0) return results;
    
    try {
      const exclusionGroups = ExclusionManager.getExclusionGroups();
      
      return results.filter(result => {
        // 检查是否应该被排除
        const searchText = result.searchText || "";
        const applicableGroups = this.analyzeExclusionGroups(searchText, exclusionGroups);
        
        // 如果没有适用的排除词组，保留这个结果
        if (applicableGroups.length === 0) {
          return true;
        }
        
        // 检查是否有必须包含但未包含的词
        for (const group of applicableGroups) {
          if (group.mustInclude && group.mustInclude.length > 0) {
            const hasMustInclude = group.mustInclude.some(word => 
              searchText.includes(word.toLowerCase())
            );
            if (!hasMustInclude) {
              return false;  // 排除这个结果
            }
          }
        }
        
        return true;  // 保留这个结果
      });
    } catch (error) {
      KnowledgeBaseUtils.emitRuntimeLog('ERROR', `过滤搜索结果失败: ${error.message}`);
      return results;
    }
  }

  /**
   * 分析搜索文本中的排除词组，识别"完全污染"和"部分污染"情况
   *
   * @description
   * 该方法扫描卡片的搜索文本，判断是否包含排除词，并区分两种污染情况：
   *
   * **完全污染（Complete Pollution）**：
   * - 卡片文本包含排除词，且触发词在移除排除词后消失
   * - 示例：卡片包含"闭单位圆盘"，移除后"单位圆盘"不独立存在
   * - 结果：该卡片应被排除（触发词完全依附于排除词）
   *
   * **部分污染（Partial Pollution）**：
   * - 卡片文本包含排除词，但触发词仍独立存在
   * - 示例：卡片同时包含"闭单位圆盘"和独立的"单位圆盘"
   * - 结果：该卡片应保留（触发词有独立出现）
   *
   * 返回的对象中包含两个关键字段：
   * - **triggerWords**: 该排除词组的所有触发词（完整列表，用于组识别）
   * - **affectedTriggers**: 受到污染的触发词列表（仅包含完全污染的触发词）
   *
   * @param {string} searchText - 要分析的搜索文本（小写）
   * @param {Array} [exclusionGroups=null] - 预加载的排除词组（可选，不传则自动获取）
   *
   * @returns {Array<Object>} 适用的排除词组数组，每个对象包含：
   * @returns {string[]} return[].triggerWords - 该组的所有触发词（完整列表）
   * @returns {string[]} return[].excludeWords - 匹配到的排除词列表
   * @returns {string[]} return[].affectedTriggers - 受污染的触发词（完全污染，需排除）
   *
   * @example
   * // 场景1：完全污染
   * const text1 = "闭单位圆盘的性质";
   * const result1 = analyzeExclusionGroups(text1);
   * // result1[0].triggerWords = ["𝔻", "开单位圆盘", "单位圆盘"]
   * // result1[0].affectedTriggers = ["单位圆盘"]  // 被完全污染
   *
   * // 场景2：部分污染（触发词独立存在）
   * const text2 = "闭单位圆盘是单位圆盘的闭包";
   * const result2 = analyzeExclusionGroups(text2);
   * // result2[0].triggerWords = ["𝔻", "开单位圆盘", "单位圆盘"]
   * // result2[0].affectedTriggers = []  // 触发词独立存在，不排除
   *
   * @see shouldExcludeCard - 使用该方法判断是否排除卡片
   * @see buildIndexEntry - 在索引构建时调用，预处理卡片的排除信息
   */
  static analyzeExclusionGroups(searchText, exclusionGroups = null) {
    const applicableGroups = [];
    // 使用传入的排除词组或按需获取
    const groups = exclusionGroups || KnowledgeBaseTemplate.getExclusionGroups();

    for (const group of groups) {
      // 检查文本是否包含该组的任何排除词
      let containsExcludeWord = false;
      let matchedExcludeWords = [];

      for (const excludeWord of group.excludeWords) {
        if (searchText.includes(excludeWord.toLowerCase())) {
          containsExcludeWord = true;
          matchedExcludeWords.push(excludeWord);
        }
      }

      if (containsExcludeWord) {
        // 🔑 关键逻辑：检查触发词是否独立存在（通过移除排除词来判断）
        // 例如：文本"闭单位圆盘"，移除"闭"后剩余"单位圆盘"，说明"单位圆盘"被污染
        let tempText = searchText;
        for (const excludeWord of matchedExcludeWords) {
          // 将排除词替换为占位符，模拟"移除排除词"的效果
          tempText = tempText.replace(new RegExp(excludeWord.toLowerCase(), 'gi'), '###EXCLUDED###');
        }

        // 🎯 分析触发词的污染情况
        // affectedTriggers: 记录被完全污染的触发词（移除排除词后消失）
        const affectedTriggers = [];
        for (const trigger of group.triggerWords) {
          // ❌ 触发词在移除排除词后消失 → 完全污染，需排除
          if (!tempText.includes(trigger.toLowerCase())) {
            affectedTriggers.push(trigger);
          }
          // ✅ 触发词在移除排除词后仍存在 → 部分污染或独立存在，保留
        }

        // 只有存在完全污染的触发词时，才记录该组
        if (affectedTriggers.length > 0) {
          applicableGroups.push({
            triggerWords: group.triggerWords,      // 完整触发词列表（用于组识别）
            excludeWords: matchedExcludeWords,    // 匹配到的排除词
            affectedTriggers: affectedTriggers    // 受污染的触发词（排除依据）
          });
        }
      }
    }

    return applicableGroups;
  }
  
  /**
   * 显示进度条式 HUD
   */
  static showProgressHUD(current, total, message = "处理中", options = {}) {
    const safeTotal = total > 0 ? total : 1;
    const safeCurrent = Math.max(0, Math.min(Number(current) || 0, safeTotal));
    const percent = Math.max(0, Math.min(100, Math.round((safeCurrent / safeTotal) * 100)));
    if (options.progressNotification !== false) {
      const progressMeta = KnowledgeBaseUtils.resolveIndexProgressMeta(message, options);
      KnowledgeBaseUtils.createOrUpdateProgressNotification(
        progressMeta.progressKey,
        safeCurrent,
        safeTotal,
        message,
        progressMeta.source
      );
    }
    const progressBar = this.createProgressBar(percent);
    MNUtil.showHUD(`${message}\n${progressBar}\n${safeCurrent}/${safeTotal} (${percent}%)`);
  }
  
  /**
   * 创建进度条
   */
  static createProgressBar(percent) {
    const barLength = 20;
    const safePercent = Math.max(0, Math.min(100, Number(percent) || 0));
    const filled = Math.round(barLength * safePercent / 100);
    const empty = barLength - filled;
    return "█".repeat(filled) + "░".repeat(empty);
  }
  
  /**
   * 合并临时文件到最终分片
   * @param {Object} manifest - 主索引对象
   * @param {string} mode - 索引模式: "light" (轻量) 或 "full" (全量)
   */
  static async mergeTempFilesToParts(manifest, mode = "light", publication = null) {
    const PART_SIZE = mode === "full" ? 3000 : 5000;  // 全量模式减少分片大小
    let currentPart = [];
    let partNumber = 1;

    // 🆕 获取总文件数，用于进度显示
    const totalTempFiles = manifest.metadata.tempFiles.length;

    try {
      // 🆕 显示合并阶段初始提示
      this.showProgressHUD(70, 100, `开始合并 ${totalTempFiles} 个临时文件...`);
      await MNUtil.delay(0.5);  // 短暂延迟确保 HUD 显示

      for (let i = 0; i < totalTempFiles; i++) {
        const tempFileName = manifest.metadata.tempFiles[i];
        const tempFilePath = MNUtil.tempFolder + "/" + tempFileName;

        // 🆕 显示详细合并进度（70% - 95% 区间）
        const mergeProgress = 70 + (i / totalTempFiles) * 25;
        this.showProgressHUD(
          Math.round(mergeProgress),
          100,
          `合并文件 ${i + 1}/${totalTempFiles}`
        );

        // 读取临时文件
        publication?.assertCurrent();
        const tempData = this.readShardBatch(tempFilePath, i);

        // 添加到当前分片
        for (const entry of tempData.data) {
          currentPart.push(entry);

          // 检查是否需要保存分片
          if (currentPart.length >= PART_SIZE) {
            const { filename, sizeMB } = await this.saveIndexPart(currentPart, partNumber, mode, publication);
            manifest.parts.push({
              partNumber: partNumber,
              filename: filename,
              cardCount: currentPart.length,
              sizeMB: sizeMB  // 记录文件大小
            });

            currentPart = [];
            partNumber++;

            // 🔧 移除此处的简单 HUD，因为循环开始已显示详细进度条
            // MNUtil.showHUD(`正在生成第 ${partNumber} 个分片...`);
          }
        }
      }

      // 保存最后一个分片
      if (currentPart.length > 0) {
        const { filename, sizeMB } = await this.saveIndexPart(currentPart, partNumber, mode, publication);
        manifest.parts.push({
          partNumber: partNumber,
          filename: filename,
          cardCount: currentPart.length,
          sizeMB: sizeMB  // 记录文件大小
        });
      }

      manifest.metadata.totalParts = manifest.parts.length;

    } catch (error) {
      MNLog.error(error, "KnowledgeBaseIndexer: mergeTempFilesToParts");
      throw error;
    }
  }
  
  /**
   * 清理临时文件
   * @param {Array<string>} tempFiles - 临时文件名数组
   */
  static cleanupTempFiles(tempFiles, prefix, generation) {
    if (!generation || /[\\/\0]/.test(prefix + generation)) return;
    // The classic bridge can truncate these files. The host reclaims the empty files later.
    for (const [index, filename] of tempFiles.entries()) {
      if (filename !== prefix + generation + '-' + index + '.json') continue;
      try {
        const path = MNUtil.tempFolder + '/' + filename;
        if (MNUtil.isfileExists(path) && !MNUtil.writeText(path, '')) throw Error('临时批次未能清空');
      } catch (error) {
        KnowledgeBaseUtils.emitRuntimeLog('WARN', '索引临时批次清理失败：' + String(error.message || error));
      }
    }
  }
  
  /**
   * 保存索引分片
   * @param {Array} partData - 分片数据
   * @param {number} partNumber - 分片编号
   * @param {string} mode - 索引模式: "light" (轻量) 或 "full" (全量)
   * @returns {Object} - 返回 { filename, sizeMB }
   */
  static async saveIndexPart(partData, partNumber, mode = "light", publication = null) {
    try {
      const partContent = {
        partNumber: partNumber,
        data: partData,
        count: partData.length,
        mode: mode  // 记录模式
      };

      // 检测文件大小
      const jsonString = JSON.stringify(partContent);
      const sizeMB = jsonString.length / (1024 * 1024);

      if (sizeMB > 10) {
        MNUtil.showHUD(`⚠️ 警告：分片 ${partNumber} 大小 ${sizeMB.toFixed(2)} MB`);
      }

      if (publication) return { filename: publication.writePart(partNumber, partContent, jsonString), sizeMB };
      const filename = `kb-search-index-${mode}-part-${partNumber}.json`;
      const filepath = MNUtil.dbFolder + "/data/" + filename;
      if (!MNUtil.writeJSON(filepath, partContent)) throw new Error("索引分片写入失败");
      return { filename, sizeMB };
    } catch (error) {
      MNUtil.showHUD("保存分片失败：" + error.message);
      MNLog.error(error, "KnowledgeBaseIndexer: saveIndexPart");
      throw error;
    }
  }
  
  /**
   * 保存主索引文件
   * @param {Object} manifest - 索引清单对象
   * @param {string} mode - 索引模式: "light" (轻量) 或 "full" (全量)
   * @returns {string} - 文件路径
   */
  static async saveIndexManifest(manifest, mode = "light") {
    try {
      const filepath = MNUtil.dbFolder + `/data/kb-search-index-${mode}-manifest.json`;
      // 在 manifest 中添加模式标记
      manifest.metadata = manifest.metadata || {};
      manifest.metadata.mode = mode;
      // 更新时间戳为索引完成时间
      manifest.metadata.updateTime = Math.floor(Date.now() / 1000);  // 秒级时间戳
      manifest.metadata.lastUpdated = new Date().toISOString();  // ISO 格式
      if (!MNUtil.writeJSON(filepath, manifest)) throw new Error("索引清单写入失败");
      return filepath;
    } catch (error) {
      MNUtil.showHUD("保存主索引失败：" + error.message);
      MNLog.error(error, "KnowledgeBaseIndexer: saveIndexManifest");
      throw error;
    }
  }
  
  /**
   * 加载主索引文件
   * @param {string} mode - 索引模式: "light" (轻量) 或 "full" (全量)
   * @param {boolean} fallbackToLight - 如果 full 模式加载失败，是否降级到 light 模式
   * @returns {Object|null} - 索引清单对象，加载失败返回 null
   */
  static loadIndexManifest(mode = "light", fallbackToLight = true) {
    try {
      const filepath = MNUtil.dbFolder + `/data/kb-search-index-${mode}-manifest.json`;
      const manifest = MNUtil.readJSON(filepath);

      if (fallbackToLight && (mode === "light" || mode === "full")) {
        const altMode = mode === "full" ? "light" : "full";
        const altPath = MNUtil.dbFolder + `/data/kb-search-index-${altMode}-manifest.json`;
        let altManifest = null;
        try {
          if (typeof MNUtil.isfileExists !== "function" || MNUtil.isfileExists(altPath)) {
            altManifest = MNUtil.readJSON(altPath);
          }
        } catch (_) {}
        if (manifest && altManifest) {
          const curTime = Number(manifest.metadata?.updateTime || manifest.metadata?.lastUpdated) || 0;
          const altTime = Number(altManifest.metadata?.updateTime || altManifest.metadata?.lastUpdated) || 0;
          if (curTime > 0 && altTime > 0 && altTime > curTime) {
            return altManifest;
          }
        } else if (!manifest && altManifest) {
          if (mode === "full") {
            MNUtil.showHUD("未找到全量索引，使用轻量索引");
          }
          return altManifest;
        }
      }

      if (manifest) {
        return manifest;
      }

      // 如果未找到且启用降级
      if (!manifest && mode === "full" && fallbackToLight) {
        MNUtil.showHUD("未找到全量索引，使用轻量索引");
        const lightPath = MNUtil.dbFolder + "/data/kb-search-index-light-manifest.json";
        return MNUtil.readJSON(lightPath);
      }

      return null;
    } catch (error) {
      MNLog.error(error, `KnowledgeBaseIndexer: loadIndexManifest (mode: ${mode})`);

      // 降级逻辑
      if (mode === "full" && fallbackToLight) {
        try {
          MNUtil.showHUD("全量索引加载失败，降级到轻量索引");
          const lightPath = MNUtil.dbFolder + "/data/kb-search-index-light-manifest.json";
          return MNUtil.readJSON(lightPath);
        } catch (fallbackError) {
          MNLog.error(fallbackError, "KnowledgeBaseIndexer: loadIndexManifest fallback failed");
        }
      }

      return null;
    }
  }
  
  /**
   * 加载索引分片
   */
  static loadIndexPart(filename) {
    try {
      const filepath = MNUtil.dbFolder + "/data/" + filename;
      return MNUtil.readJSON(filepath);
    } catch (error) {
      MNLog.error(error, "KnowledgeBaseIndexer: loadIndexPart");
      return null;
    }
  }
  
  /**
   * 保存索引到文件（向后兼容）
   */
  static saveIndex(index, filename = "kb-search-index.json") {
    try {
      const filepath = MNUtil.dbFolder + "/data/" + filename;
      MNUtil.writeJSON(filepath, index);
      MNUtil.showHUD(`索引已保存到 ${filename}`);
      return filepath;
    } catch (error) {
      MNUtil.showHUD("保存索引失败：" + error.message);
      MNLog.error(error, "KnowledgeBaseIndexer: saveIndex");
      return null;
    }
  }
  
  static beginShardPublication(prefix, incrementalPath) {
    const database = MNUtil.dbFolder;
    const path = database + '/data/' + prefix + '-manifest.json';
    const readText = file => {
      if (!MNUtil.isfileExists(file)) return null;
      const text = MNUtil.readText(file);
      if (!text) throw new Error('索引文件无法读取');
      return text;
    };
    const previous = readText(path);
    const previousManifest = previous === null ? null : JSON.parse(previous);
    const staged = [];
    let visible = false;
    const incremental = readText(incrementalPath);
    if (incremental !== null) this.validateIncrementalData(JSON.parse(incremental));
    const generation = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const assertCurrent = () => {
      if (database !== MNUtil.dbFolder) throw new Error('数据库已切换，请重新执行索引');
    };
    return {
      generation, assertCurrent,
      writePart(number, payload, serialized) {
        assertCurrent();
        const oldName = previousManifest?.parts?.[number - 1]?.filename;
        if (typeof oldName === 'string' && oldName.startsWith(prefix + '-') && !oldName.includes('/')) {
          // An unchanged shard can serve readers of both manifests.
          try {
            const old = readText(database + '/data/' + oldName);
            if (old && JSON.stringify(JSON.parse(old)) === serialized) return oldName;
          } catch (_) { /* Rebuild a damaged shard from the collected cards. */ }
        }
        const name = prefix + '-' + generation + '-part-' + number + '.json';
        const file = database + '/data/' + name;
        if (!MNUtil.writeJSON(file, payload)) throw new Error('索引分片写入失败');
        staged.push(file);
        if (JSON.stringify(JSON.parse(readText(file))) !== serialized) throw new Error('索引分片保存校验失败');
        return name;
      },
      abandon() {
        if (visible) return;
        for (const file of staged) {
          try { MNUtil.moveFileToTempFolder(file); } catch (_) {}
        }
      },
      publish(manifest, clearIncremental) {
        assertCurrent();
        if (manifest.parts.reduce((sum, part) => sum + part.cardCount, 0) !== manifest.metadata.totalCards) {
          throw new Error('索引分片卡片总数校验失败');
        }
        if (readText(path) !== previous || readText(incrementalPath) !== incremental) {
          throw new Error('构建期间索引已更新，请重新执行');
        }
        // The native writer replaces each file atomically. Keep both writes in the same JS turn.
        if (!MNUtil.writeJSON(path, manifest)) throw new Error('索引清单写入失败');
        visible = true;
        if (incremental !== null && clearIncremental) {
          try {
            if (!clearIncremental()) throw new Error('增量索引清空失败');
          } catch (error) {
            const restored = previous === null ? MNUtil.moveFileToTempFolder(path) : MNUtil.writeJSON(path, previousManifest);
            if (restored) visible = false;
            if (!restored) throw new Error('增量索引清空失败，旧清单恢复失败');
            throw error;
          }
        }
      },
    };
  }

  static checkSearchPart(part, info) {
    const expected = info.cardCount ?? info.count;
    if (!Array.isArray(part?.data) || (expected != null && part.data.length !== Number(expected))) {
      throw new Error('搜索索引分片缺失或不完整，请重试或重建索引');
    }
  }

  static readShardBatch(path, number) {
    const batch = MNUtil.readJSON(path);
    if (!Array.isArray(batch?.data) || batch.batchNumber !== number || batch.count !== batch.data.length || !batch.count) {
      throw new Error('索引临时批次缺失或不完整：' + (number + 1));
    }
    return batch;
  }

  /**
   * 加载索引（向后兼容）
   */
  static loadIndex(filename = "kb-search-index.json") {
    try {
      const filepath = MNUtil.dbFolder + "/data/" + filename;
      return MNUtil.readJSON(filepath);
    } catch (error) {
      MNLog.error(error, "KnowledgeBaseIndexer: loadIndex");
      return null;
    }
  }

  static readIncrementalFile(path) {
    if (!MNUtil.isfileExists(path)) return null;
    // The persisted JSON is the index contract. NSJSONSerialization can
    // surface native dictionaries and NSNull objects through JSB.
    return this.validateIncrementalData(JSON.parse(MNUtil.readText(path)));
  }

  static validateIncrementalData(data) {
    if (!data || !Array.isArray(data.cards) ||
        (data.metadata != null && (typeof data.metadata !== 'object' || Array.isArray(data.metadata))) ||
        (data.removedIds != null && !Array.isArray(data.removedIds)) ||
        (data.metadata?.removedIds != null && !Array.isArray(data.metadata.removedIds)) ||
        data.cards.some(card => !card || card.id == null || !String(card.id).trim())) {
      throw new Error('增量索引格式异常，已保留原文件');
    }
    return data;
  }

  /**
   * 加载增量索引
   * @returns {Object|null} 增量索引对象，文件不存在时返回 null；已存在但不可读时抛错
   */
  static loadIncrementalIndex() {
    return KnowledgeBaseIndexer.readIncrementalFile(MNUtil.dbFolder + "/data/kb-incremental-index.json");
  }
  
  /**
   * 保存增量索引
   * @param {Object} data - 增量索引数据
   * @returns {boolean} 保存成功返回 true
   */
  static saveIncrementalIndex(data, options = {}) {
    try {
      const filepath = MNUtil.dbFolder + "/data/kb-incremental-index.json";
      if (MNUtil.writeJSON(filepath, data) === false) throw new Error('无法写入增量索引文件');
      return true;
    } catch (error) {
      if (options.showErrorHUD !== false) MNUtil.showHUD("保存增量索引失败：" + error.message);
      this.logIncrementalIndexFailure('main', 'save-failed', { errorName: error && error.name || 'Error' });
      return false;
    }
  }
  
  /**
   * 添加或覆盖单张卡片到增量索引
   * 如果卡片已存在，会删除旧条目并添加新条目
   * @param {MNNote} note - 要添加的卡片
   * @returns {{success:boolean, entry?:Object, error?:string, removedCount?:number, removedIds?:string[], cardCount?:number, mode?:string}}
   */
  static logIncrementalIndexFailure(indexer, reason, details = {}) {
    const reasons = ['invalid-note', 'missing-type', 'empty-entry', 'build-exception', 'save-failed', 'save-exception', 'upsert-exception'];
    const metadata = {
      indexer: indexer === 'intermediate' ? 'intermediate' : 'main',
      reason: reasons.includes(reason) ? reason : 'empty-entry',
    };
    ['hasTitle', 'hasRawTitle', 'hasType', 'classification', 'hasTextComment'].forEach(key => {
      if (typeof details[key] === 'boolean') metadata[key] = details[key];
    });
    if (['light', 'full'].includes(details.mode)) metadata.mode = details.mode;
    if (['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError'].includes(details.errorName)) metadata.errorName = details.errorName;
    return KnowledgeBaseUtils.emitRuntimeLog('ERROR', 'Incremental index update failed', 'index.incremental', metadata);
  }

  static upsertIncrementalIndexEntry(note, mode = undefined, options = {}) {
    if (KnowledgeBaseTemplate.isRequiredPropositionsClassification && KnowledgeBaseTemplate.isRequiredPropositionsClassification(note)) {
      return KnowledgeBaseTemplate.excludeWorkflowClassificationFromIndex(note);
    }
    const perf = typeof KnowledgeBaseTemplate !== "undefined" && KnowledgeBaseTemplate
      ? KnowledgeBaseTemplate._beginMakeCardPerf("incrementalIndex", note, { indexer: "KnowledgeBaseIndexer", mode })
      : null;
    let indexStage = 'prepare';
    try {
      if (typeof SynonymManager !== 'undefined' && SynonymManager && typeof SynonymManager.reloadLibrary === 'function') {
        SynonymManager.reloadLibrary();
      }
      let stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      const resolvedMode = mode || (
        typeof KnowledgeBaseConfig !== 'undefined'
        && KnowledgeBaseConfig
        && typeof KnowledgeBaseConfig.getSearchIndexMode === 'function'
          ? KnowledgeBaseConfig.getSearchIndexMode()
          : 'light'
      );
      const showErrorHUD = options.showErrorHUD !== false;
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "resolveMode", stepStart, { resolvedMode });

      // 1. 加载现有增量索引
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      let incrementalIndex = this.loadIncrementalIndex();
      if (incrementalIndex) incrementalIndex = { ...incrementalIndex, metadata: { ...(incrementalIndex.metadata || {}) }, cards: Array.isArray(incrementalIndex.cards) ? incrementalIndex.cards.slice() : [] };
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "loadIncrementalIndex", stepStart, {
        existingCardCount: incrementalIndex && Array.isArray(incrementalIndex.cards)
          ? incrementalIndex.cards.length
          : 0,
      });
      
      // 2. 如果索引不存在，初始化新索引
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      if (!incrementalIndex) {
        incrementalIndex = {
          metadata: {
            version: "incremental-1.0",
            lastUpdated: new Date().toISOString(),
            cardCount: 0
          },
          cards: []
        };
      }
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "initIncrementalIndexIfNeeded", stepStart, {
        cardCount: incrementalIndex && Array.isArray(incrementalIndex.cards)
          ? incrementalIndex.cards.length
          : 0,
      });
      
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      if (!incrementalIndex.metadata) {
        incrementalIndex.metadata = {
          version: "incremental-1.0",
          lastUpdated: new Date().toISOString(),
          cardCount: 0
        };
      }
      incrementalIndex.metadata.synonymRevision = typeof SynonymManager !== 'undefined' && SynonymManager
        ? SynonymManager.getSynonymRevision()
        : '';
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "ensureMetadata", stepStart);
      
      // 3. 读取旧条目的使用权重，构建成功前不提交修改
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      const noteId = String(note.noteId);
      const staleIds = options.preserveOtherIds === true ? [] : this.getStaleIndexIdsForNote(note, options.staleIds);
      const idsToRemove = new Set([noteId].concat(staleIds));
      const currentCards = Array.isArray(incrementalIndex.cards) ? incrementalIndex.cards : [];
      const previousUsageScore = currentCards.reduce((maxScore, card) => {
        if (String(card?.id || '') !== noteId) return maxScore;
        return Math.max(maxScore, this.normalizeUsageScore(card?.usageScore));
      }, this.normalizeUsageScore(options.usageScore));
      // 4. 构建新的索引条目
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      const buildDiagnostic = {};
      indexStage = 'build';
      const entry = this.buildIndexEntry(note, resolvedMode, {
        usageScore: previousUsageScore,
        diagnostic: buildDiagnostic,
      });
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "buildIndexEntry", stepStart, {
        resolvedMode,
        hasEntry: !!entry,
      });
      if (!entry) {
        const reason = buildDiagnostic.reason || 'empty-entry';
        const skipped = reason === 'empty-search';
        if (!skipped) {
          this.logIncrementalIndexFailure('main', reason, {
            ...buildDiagnostic, mode: resolvedMode,
            hasTitle: !!String(note.title || '').trim(),
            hasRawTitle: !!String(note.noteTitle || '').trim(),
          });
          if (showErrorHUD) MNUtil.showHUD("无法为该卡片构建索引条目");
        }
        KnowledgeBaseTemplate._finishMakeCardPerf(perf, {
          status: skipped ? 'skipped' : 'failed', reason,
          cardCount: currentCards.length, mode: resolvedMode,
        });
        return {
          success: false, skipped, reason,
          ...(skipped ? {} : { error: '无法为该卡片构建索引条目' }),
          removedCount: 0, removedIds: [], cardCount: currentCards.length,
          mode: resolvedMode,
        };
      }

      indexStage = 'commit';
      const beforeCount = currentCards.length;
      incrementalIndex.cards = currentCards.filter(card => !idsToRemove.has(String(card?.id)));
      const removedCount = beforeCount - incrementalIndex.cards.length;
      if (removedCount > 0) {
        KnowledgeBaseUtils.emitRuntimeLog('INFO', 'Incremental index entries replaced', 'index.incremental', { indexer: 'main', removedCount });
      }
      this.updateIncrementalRemovedIds(incrementalIndex, staleIds, noteId);
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "removeOldEntries", stepStart, {
        beforeCount,
        afterCount: incrementalIndex.cards.length,
        removedCount,
        staleIdCount: staleIds.length,
      });
      
      // 5. 添加新条目
      incrementalIndex.cards.push(entry);

      // 6. 防御性去重：保留每个 id 的最后一条记录
      // （避免历史文件里存在重复 id，导致 search.html 展示重复卡片）
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      const seenIds = new Set();
      const reversedDeduped = [];
      for (let i = incrementalIndex.cards.length - 1; i >= 0; i--) {
        const card = incrementalIndex.cards[i];
        const id = card?.id;
        if (!id) continue;
        const key = String(id);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
        reversedDeduped.push(card);
      }
      if (options.preserveOtherIds !== true) incrementalIndex.cards = reversedDeduped.reverse();
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "dedupeIncrementalCards", stepStart, {
        cardCount: incrementalIndex.cards.length,
        uniqueIdCount: seenIds.size,
      });
      
      // 7. 更新元数据
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      incrementalIndex.metadata.lastUpdated = new Date().toISOString();
      incrementalIndex.metadata.cardCount = incrementalIndex.cards.length;
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "updateMetadata", stepStart, {
        cardCount: incrementalIndex.metadata.cardCount,
      });
      
      // 8. 保存增量索引
      stepStart = KnowledgeBaseTemplate._makeCardPerfNow();
      indexStage = 'save';
      const saved = this.saveIncrementalIndex(incrementalIndex, {showErrorHUD});
      KnowledgeBaseTemplate._recordMakeCardPerf(perf, "saveIncrementalIndex", stepStart, {
        saved,
        cardCount: incrementalIndex.metadata.cardCount,
      });
      
      if (saved) {
        KnowledgeBaseTemplate._finishMakeCardPerf(perf, {
          status: "success",
          cardCount: incrementalIndex.metadata.cardCount,
          removedCount,
          mode: resolvedMode,
        });
        return {
          success: true,
          entry,
          removedCount,
          removedIds: staleIds,
          cardCount: incrementalIndex.metadata.cardCount,
          mode: resolvedMode,
        };
      } else {
        this.logIncrementalIndexFailure('main', 'save-failed', { mode: resolvedMode });
        KnowledgeBaseTemplate._finishMakeCardPerf(perf, {
          status: "failed",
          reason: "saveFailed",
          cardCount: incrementalIndex.metadata.cardCount,
          removedCount,
          mode: resolvedMode,
        });
        return {
          success: false,
          error: '保存增量索引失败',
          reason: 'save-failed',
          removedCount,
          removedIds: staleIds,
          cardCount: incrementalIndex.metadata.cardCount,
          mode: resolvedMode,
        };
      }
      
    } catch (error) {
      const reason = indexStage === 'build' ? 'build-exception' : indexStage === 'save' ? 'save-exception' : 'upsert-exception';
      KnowledgeBaseTemplate._finishMakeCardPerf(perf, { status: 'error', reason, errorName: error && error.name || 'Error' });
      this.logIncrementalIndexFailure('main', reason, { mode: mode || 'light', errorName: error && error.name || 'Error' });
      if (options.showErrorHUD !== false) MNUtil.showHUD("添加到增量索引失败");
      return {
        success: false,
        reason,
        error: error && error.message ? error.message : String(error),
      };
    }
  }

  static async upsertIncrementalIndexEntries(notes, mode = undefined, options = {}) {
    try {
      const dbFolder = MNUtil.dbFolder
      if (typeof SynonymManager !== 'undefined' && SynonymManager && typeof SynonymManager.reloadLibrary === 'function') {
        SynonymManager.reloadLibrary();
      }
      const resolvedMode = mode || (
        typeof KnowledgeBaseConfig !== 'undefined' &&
        KnowledgeBaseConfig &&
        typeof KnowledgeBaseConfig.getSearchIndexMode === 'function'
          ? KnowledgeBaseConfig.getSearchIndexMode()
          : 'light'
      )
      const showErrorHUD = options.showErrorHUD !== false
      const yieldEvery = Math.max(1, Number(options.yieldEvery) || 50)
      const excludedNotes = []
      const notesById = new Map()
      ;(Array.isArray(notes) ? notes : []).forEach(note => {
        const noteId = note && note.noteId ? String(note.noteId).trim() : ''
        if (!noteId) return
        if (typeof KnowledgeBaseTemplate !== "undefined" && KnowledgeBaseTemplate.isRequiredPropositionsClassification && KnowledgeBaseTemplate.isRequiredPropositionsClassification(note)) {
          excludedNotes.push(note);
          return;
        }
        if (notesById.has(noteId)) notesById.delete(noteId)
        notesById.set(noteId, note)
      })

      if (notesById.size === 0 && excludedNotes.length === 0) {
        return { success: false, error: '没有可写入的卡片', entries: [], failedIds: [], mode: resolvedMode }
      }

      const persistedUsageScores = typeof this.getPersistedUsageScoreMap === 'function'
        ? this.getPersistedUsageScoreMap(resolvedMode)
        : new Map()
      const entries = []
      const failedIds = []
      const uniqueNotes = Array.from(notesById.values())
      for (let index = 0; index < uniqueNotes.length; index += 1) {
        const note = uniqueNotes[index]
        const noteId = String(note.noteId)
        try {
          const entry = this.buildIndexEntry(note, resolvedMode, {
            usageScore: persistedUsageScores.get(noteId) || 0,
          })
          if (entry && entry.id) {
            entries.push(entry)
          } else {
            failedIds.push(noteId)
          }
        } catch (error) {
          failedIds.push(noteId)
          KnowledgeBaseUtils.addErrorLog(error, 'KnowledgeBaseIndexer.upsertIncrementalIndexEntries.build')
        }

        if ((index + 1) % yieldEvery === 0) {
          if (options.showProgressHUD !== false) MNUtil.showHUD(`正在构建补充索引... ${index + 1}/${uniqueNotes.length}`)
          await MNUtil.delay(0.001)
          if (MNUtil.dbFolder !== dbFolder) throw new Error('数据库已切换')
        }
      }

      if (options.beforeSave) {
        if (entries.length === 0) throw new Error('没有可导出的索引条目')
        options.beforeSave(entries, failedIds)
      }
      if (MNUtil.dbFolder !== dbFolder) throw new Error('数据库已切换')
      const excludedIds = excludedNotes.map(note => {
        const excluded = KnowledgeBaseTemplate.excludeWorkflowClassificationFromIndex(note)
        if (!excluded.success) throw new Error('所需命题归类索引移除失败')
        return String(note.noteId).trim()
      })
      if (notesById.size === 0) {
        return { success: true, skipped: true, entries: [], failedIds: [], removedIds: excludedIds, mode: resolvedMode }
      }
      if (entries.length === 0) {
        const errorMessage = '没有成功构建的索引条目'
        if (showErrorHUD) MNUtil.showHUD(errorMessage)
        return { success: false, error: errorMessage, entries, failedIds, mode: resolvedMode }
      }

      // Read after the build yields so concurrent changes to other cards survive this batch.
      const incrementalIndex = this.loadIncrementalIndex() || { cards: [] }
      incrementalIndex.metadata = incrementalIndex.metadata || { version: 'incremental-1.0' }
      incrementalIndex.metadata.synonymRevision = typeof SynonymManager !== 'undefined' && SynonymManager
        ? SynonymManager.getSynonymRevision()
        : ''
      const successfulIds = new Set(entries.map(entry => String(entry.id)))
      const currentCards = Array.isArray(incrementalIndex.cards) ? incrementalIndex.cards : []
      const beforeCount = currentCards.length
      const combinedCards = currentCards
        .filter(card => !successfulIds.has(String(card?.id || '')))
        .concat(entries)
      const seenIds = new Set()
      const reversedDeduped = []
      for (let index = combinedCards.length - 1; index >= 0; index -= 1) {
        const card = combinedCards[index]
        const cardId = card && card.id ? String(card.id) : ''
        if (!cardId || seenIds.has(cardId)) continue
        seenIds.add(cardId)
        reversedDeduped.push(card)
      }
      incrementalIndex.cards = reversedDeduped.reverse()
      const remainingRemovedIds = this.getRemovedIdsFromIncrementalIndex(incrementalIndex)
        .filter(noteId => !successfulIds.has(String(noteId)))
      incrementalIndex.metadata.removedIds = remainingRemovedIds
      if (Array.isArray(incrementalIndex.removedIds)) {
        incrementalIndex.removedIds = remainingRemovedIds.slice()
      }
      incrementalIndex.metadata.lastUpdated = new Date().toISOString()
      incrementalIndex.metadata.cardCount = incrementalIndex.cards.length

      const saved = this.saveIncrementalIndex(incrementalIndex)
      if (!saved) {
        return {
          success: false,
          error: '保存增量索引失败',
          entries: [],
          failedIds,
          removedCount: 0,
          cardCount: beforeCount,
          mode: resolvedMode,
        }
      }

      KnowledgeBaseUtils.emitRuntimeLog(
        'INFO',
        `主知识库批量补充索引完成：写入 ${entries.length} 张，失败 ${failedIds.length} 张`,
      )
      return {
        success: true,
        entries,
        failedIds,
        removedCount: beforeCount + entries.length - incrementalIndex.cards.length,
        cardCount: incrementalIndex.cards.length,
        mode: resolvedMode,
      }
    } catch (error) {
      if (options.showErrorHUD !== false) {
        MNUtil.showHUD('批量补充索引失败：' + (error?.message || String(error)))
      }
      MNLog.error(error, 'KnowledgeBaseIndexer: upsertIncrementalIndexEntries')
      return {
        success: false,
        error: error && error.message ? error.message : String(error),
        entries: [],
        failedIds: [],
        mode: mode || 'light',
      }
    }
  }

  static addToIncrementalIndex(note, mode = undefined, options = {}) {
    const result = this.upsertIncrementalIndexEntry(note, mode, options);
    return !!(result && result.success);
  }

  static removeFromIncrementalIndex(noteId) {
    try {
      const removedId = noteId === undefined || noteId === null ? "" : String(noteId).trim();
      if (!removedId) {
        return {
          success: false,
          error: "缺少卡片 ID",
        };
      }

      let incrementalIndex = this.loadIncrementalIndex();
      if (!incrementalIndex) {
        incrementalIndex = {
          metadata: {
            version: "incremental-1.0",
            lastUpdated: new Date().toISOString(),
            cardCount: 0,
          },
          cards: [],
        };
      }
      if (!incrementalIndex.metadata) {
        incrementalIndex.metadata = {
          version: "incremental-1.0",
          lastUpdated: new Date().toISOString(),
          cardCount: 0,
        };
      }

      const currentCards = Array.isArray(incrementalIndex.cards) ? incrementalIndex.cards : [];
      const beforeCount = currentCards.length;
      incrementalIndex.cards = currentCards.filter(card => String(card?.id || "").trim() !== removedId);
      const removedCount = beforeCount - incrementalIndex.cards.length;
      this.updateIncrementalRemovedIds(incrementalIndex, [removedId], "");
      incrementalIndex.metadata.lastUpdated = new Date().toISOString();
      incrementalIndex.metadata.cardCount = incrementalIndex.cards.length;

      const saved = this.saveIncrementalIndex(incrementalIndex);
      if (!saved) {
        return {
          success: false,
          error: "保存增量索引失败",
          removedIds: [removedId],
          removedCount,
          cardCount: incrementalIndex.metadata.cardCount,
        };
      }

      KnowledgeBaseUtils.emitRuntimeLog('INFO', `增量索引：标记失效卡片 ${removedId} 并移除旧条目 x${removedCount}`);
      return {
        success: true,
        removedIds: [removedId],
        removedCount,
        cardCount: incrementalIndex.metadata.cardCount,
      };
    } catch (error) {
      MNLog.error(error, "KnowledgeBaseIndexer: removeFromIncrementalIndex");
      return {
        success: false,
        error: error && error.message ? error.message : String(error),
      };
    }
  }
  
  /**
   * 清空增量索引
   * @returns {boolean} 清空成功返回 true
   */
  static clearIncrementalIndex() {
    try {
      const filepath = MNUtil.dbFolder + "/data/kb-incremental-index.json";
      
      // 初始化空的增量索引
      const emptyIndex = {
        metadata: {
          version: "incremental-1.0",
          lastUpdated: new Date().toISOString(),
          cardCount: 0
        },
        cards: []
      };
      
      if (MNUtil.writeJSON(filepath, emptyIndex) === false) return false;
      KnowledgeBaseUtils.emitRuntimeLog('INFO', "增量索引已清空");
      return true;
    } catch (error) {
      MNLog.error(error, "KnowledgeBaseIndexer: clearIncrementalIndex");
      return false;
    }
  }
}

if (typeof module === "object" && module.exports) module.exports = KnowledgeBaseIndexer;
