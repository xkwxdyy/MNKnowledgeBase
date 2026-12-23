var HtmlMarkdownUtils = HtmlMarkdownUtils || class HtmlMarkdownUtils {
  // The native callback's executing addon owns the note's addonValues namespace.
  static isToolbarKnowledgeContextCurrent({ sourceWindow, notebookId, db }) {
    return !!sourceWindow && !!notebookId && !!db && sourceWindow === MNUtil.currentWindow &&
      notebookId === String(MNUtil.currentNotebookId || "") && db === MNUtil.dbFolder;
  }

  static getToolbarKnowledgeCapabilities() {
    return Object.freeze({version: 1, attachSingleExcerptToTarget: typeof KnowledgeBaseExcerptWorkflow !== "undefined"});
  }

  static requestToolbarKnowledgeOperation(action, origin, note, option) {
    if (this.toolbarKnowledgeRequest) throw new Error("知识库正在处理其他操作，请稍后再试");
    if (!this.isToolbarKnowledgeContextCurrent(origin)) {
      throw new Error("窗口、学习集或数据库已切换，请重新打开菜单");
    }
    if (!note?.noteId || String(note.notebookId || "") !== origin.notebookId) {
      throw new Error("请选择当前学习集中的卡片");
    }
    const request = { action, origin, note, option: action === "attachSingleExcerptToTarget" && option ? {...option} : option };
    this.toolbarKnowledgeRequest = request;
    try {
      MNUtil.postNotification("AddonBroadcast", { message: "mnknowledgebase?action=runToolbarKnowledgeOperation" });
    } finally {
      this.toolbarKnowledgeRequest = null;
    }
    if (request.failure) throw request.failure.error;
    if (!request.completed) {
      if (!this.isToolbarKnowledgeContextCurrent(origin)) {
        throw new Error("窗口、学习集或数据库已切换，请重新打开菜单");
      }
      throw new Error("知识库未执行操作，请安装或更新并启用 MNKnowledgeBase");
    }
    return request.result;
  }

  static runToolbarKnowledgeOperation(window, owner) {
    const request = this.toolbarKnowledgeRequest;
    if (!request || request.started) return;
    const { action, origin, note, option } = request;
    if (origin.sourceWindow !== window) return;
    request.started = true;
    const checkContext = () => {
      if (!this.isToolbarKnowledgeContextCurrent(origin) || String(note.notebookId || "") !== origin.notebookId) {
        throw new Error("窗口、学习集或数据库已切换，请重新打开菜单");
      }
    };
    try {
      checkContext();
      switch (action) {
        case "attachSingleExcerptToTarget":
          if (!option || option.targetNoteId !== String(note.noteId) || option.studySetId !== origin.notebookId ||
              option.windowId !== origin.sourceWindow || owner?.window !== window) {
            throw new Error("BRIDGE_CONTEXT_CHANGED");
          }
          request.result = KnowledgeBaseBridgeCardCommands.attachToolbarExcerpt(owner, option);
          break;
        case "moveProof":
        case "keepProof":
        case "mergeProofChild":
          request.result = this.runToolbarProofWrite(request, checkContext);
          break;
        case "manageComments":
          KnowledgeBaseTemplate.manageCommentsByPopup(note, (card, indices) => {
            this.requestToolbarKnowledgeOperation("extractComments", origin, card, indices);
          });
          break;
        case "extractComments":
          request.result = KnowledgeBaseTemplate.performExtract(note, option);
          break;
        case "renewDuplicate": {
          const parent = note.parentNote;
          if (!parent || String(parent.noteId) !== option || String(parent.notebookId || "") !== origin.notebookId) {
            throw new Error("父卡片已变化或不在当前学习集，尚未合并");
          }
          request.result = KnowledgeBaseTemplate.renewKnowledgeNotes(parent, note, { showHUD: false, checkContext });
          break;
        }
        default:
          throw new Error("知识库操作不受支持");
      }
      request.completed = true;
    } catch (error) {
      request.failure = { error };
    }
  }

  static runToolbarProofWrite({ action, note, option, origin }, checkContext) {
    let accepting = true, entered = false, result, failure;
    try {
      MNUtil.undoGrouping(() => {
        if (!accepting || entered) return;
        entered = true;
        try {
          checkContext();
          if (action === "mergeProofChild") {
            const parent = note.parentNote;
            if (!parent || String(parent.noteId) !== option || String(parent.notebookId || "") !== origin.notebookId) {
              throw new Error("父卡片已变化或不在当前学习集，尚未合并");
            }
            if (!KnowledgeBaseTemplate.getNoteType(note, true, false)) result = this.mergeChildIntoProof(parent, note);
          } else if (action === "keepProof") {
            const sources = this.getProofMergeCandidates(note);
            result = sources.length > 0 && this.runProofMergeWithCheckFolding(note, sources, () => {
              this.upwardMergeWithStyledComments(note, option);
              return true;
            });
          } else {
            result = this.mergeDescendantsIntoProof(note, option);
          }
        } catch (error) {
          failure = { error };
        }
      }, origin.notebookId);
    } finally {
      accepting = false;
    }
    if (failure) throw failure.error;
    if (!entered) throw new Error("撤销分组未同步执行，尚未合并证明");
    return result;
  }

  static getProofMergeCandidates(rootNote, explicitSources) {
    if (!rootNote) return [];
    const tree = rootNote.descendantNodes;
    const nodes = tree && Array.isArray(tree.descendant) ? tree.descendant : [];
    const paths = tree && Array.isArray(tree.treeIndex) ? tree.treeIndex : [];
    const protectedPaths = [];
    nodes.forEach((note, index) => {
      if (KnowledgeBaseTemplate.isClassificationNote(note) || KnowledgeBaseTemplate.isKnowledgeNote(note) ||
          (typeof KnowledgeBaseTemplate.isIntermediateKnowledge === "function" && KnowledgeBaseTemplate.isIntermediateKnowledge(note, rootNote))) {
        if (Array.isArray(paths[index])) protectedPaths.push(paths[index]);
      }
    });
    const isPrefix = (left, right) => left.length <= right.length && left.every((value, index) => value === right[index]);
    const requested = Array.isArray(explicitSources) ? new Set(explicitSources.map(note => String(note.noteId))) : null;
    return nodes.filter((note, index) => {
      const path = paths[index];
      if (!Array.isArray(path) || !path.length || (requested && !requested.has(String(note.noteId)))) return false;
      // Protect both the complete subtree and each ancestor which would move it on merge.
      return !protectedPaths.some(protectedPath => isPrefix(path, protectedPath) || isPrefix(protectedPath, path));
    });
  }

  static runProofMergeWithCheckFolding(rootNote, sourceNotes, operation) {
    const candidates = this.getProofMergeCandidates(rootNote, sourceNotes);
    if (Array.isArray(sourceNotes) && candidates.length !== sourceNotes.length) {
      throw new Error("所选证明步骤包含受保护的知识或归类分支，已停止合并");
    }
    return this.createProofMergeSession(rootNote, candidates).run(operation);
  }

  static createProofMergeSession(rootNote, sourceNotes) {
    const candidateIds = new Set(sourceNotes.map(note => String(note.noteId)));
    const destinations = new Map([[String(rootNote.noteId), rootNote]]);
    sourceNotes.forEach(note => {
      const parent = note.parentNote;
      if (parent && !candidateIds.has(String(parent.noteId))) destinations.set(String(parent.noteId), parent);
    });
    return new ProofMergeCheckFoldSession(rootNote, sourceNotes, Array.from(destinations.values()));
  }

  // Called synchronously inside the menu's undo group, including after a style choice.
  static mergeDescendantsIntoProof(rootNote, firstLevelType) {
    const sources = this.getProofMergeCandidates(rootNote);
    if (!sources.length) return false;
    return this.mergeSourcesIntoProof(rootNote, sources, { includeOriginalTail: true }, () => {
      this.upwardMergeWithStyledComments(rootNote, firstLevelType);
    });
  }

  static mergeChildIntoProof(rootNote, child) {
    const sources = this.getProofMergeCandidates(rootNote, [child]);
    if (!sources.length || String(child.parentNote?.noteId) !== String(rootNote.noteId)) return false;
    return this.mergeSourcesIntoProof(rootNote, sources, { allowNonAppendMerge: true }, () => child.mergeInto(rootNote));
  }

  static mergeSourcesIntoProof(rootNote, sources, { includeOriginalTail, allowNonAppendMerge }, merge) {
    KnowledgeBaseTemplate.requireMergeField(rootNote, "证明");
    const session = this.createProofMergeSession(rootNote, sources);
    return session.run(() => {
      const previousLinks = KnowledgeBaseTemplate.getLinkCommentUrls(rootNote);
      const originalTail = new Set(includeOriginalTail ? KnowledgeBaseTemplate.autoGetNewContentToMoveIndexArr(rootNote) : []);
      merge();
      if (session.mergedCount !== sources.length) throw new Error("部分来源卡尚未完成合并");
      const indices = session.indicesForProofField(originalTail);
      if (indices.length && !KnowledgeBaseTemplate.moveCommentsToFieldWithLinks(rootNote, indices, "证明").length) {
        throw new Error("合并评论未能移入证明字段");
      }
      KnowledgeBaseTemplate.dedupeApplicationLinksForNewLinkComments(rootNote, previousLinks);
      return true;
    }, { trackFieldPositions: true, allowNonAppendMerge });
  }

  static icons = {
    // step: '🚩',
    // point: '▸',
    // subpoint: '▪',
    // subsubpoint: '•',
    level1: '🚩',
    level2: '▸',
    level3: '▪',
    level4: '•',
    level5: '·',
    key: '🔑',
    alert: '⚠️',
    danger: '❗❗❗',
    remark: '📝',
    goal: '🎯',
    question: '❓',
    idea: '💡',
    method: '✨',
    check: '🔍',
    sketch: '✏️',
    case: '📋',
    step: '👣',
  };
  static prefix = {
    danger: '',
    alert: '',
    key: '',
    // step: '',
    // point: '',
    // subpoint: '',
    // subsubpoint: '',
    level1: '',
    level2: '',
    level3: '',
    level4: '',
    level5: '',
    remark: '',
    goal: '',
    question: '',
    idea: '思路：',
    method: '方法：',
    check: 'CHECK',
    sketch: 'SKETCH',
    case: '',  // 序号将动态生成
    step: '',  // 序号将动态生成
  };
  static styles = {
    // 格外注意
    danger: 'display:inline-block;box-sizing:border-box;font-weight:700;font-size:0.96em;line-height:1.55;color:#991B1B;background:linear-gradient(90deg,rgba(220,38,38,0.14) 0%,rgba(220,38,38,0.03) 85%,transparent 100%);border-left:5px solid #DC2626;padding:5px 12px;margin:3px 0;',
    // 注意
    alert: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.94em;line-height:1.5;color:#92400E;background:linear-gradient(90deg,rgba(245,158,11,0.14) 0%,transparent 90%);border-left:3.5px solid #F59E0B;padding:3px 10px;margin:2px 0;',
    // 关键
    key: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.96em;line-height:1.55;color:#92400E;background:linear-gradient(90deg,rgba(217,119,6,0.13) 0%,rgba(217,119,6,0.02) 85%,transparent 100%);border-left:4px solid #D97706;padding:5px 11px;margin:3px 0;',
    level1: 'display:inline-block;box-sizing:border-box;font-weight:700;font-size:1.02em;line-height:1.5;color:#1E3A8A;background:linear-gradient(90deg,rgba(37,99,235,0.11) 0%,rgba(37,99,235,0.02) 75%,transparent 100%);border-left:4px solid #2563EB;padding:5px 12px;margin:4px 0;',
    level2: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.98em;line-height:1.5;color:#1E40AF;background:linear-gradient(90deg,rgba(59,130,246,0.08) 0%,transparent 85%);border-left:3.5px solid #3B82F6;padding:4px 10px;margin:3px 0 3px 15px;',
    level3: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.95em;line-height:1.45;color:#2563EB;background:linear-gradient(90deg,rgba(96,165,250,0.06) 0%,transparent 80%);border-left:2.5px solid #60A5FA;padding:3px 9px;margin:2px 0 2px 30px;',
    level4: 'display:inline-block;box-sizing:border-box;font-weight:500;font-size:0.92em;line-height:1.45;color:#334155;background:transparent;border-left:2px solid #64748B;padding:2px 8px;margin:2px 0 2px 45px;',
    level5: 'display:inline-block;box-sizing:border-box;font-weight:500;font-size:0.89em;line-height:1.4;color:#475569;background:transparent;border-left:2px dashed #94A3B8;padding:2px 8px;margin:2px 0 2px 60px;',
    remark: 'display:inline-block;box-sizing:border-box;font-weight:400;font-size:0.93em;line-height:1.5;color:#57534E;background:transparent;border-left:3px solid #D6D3D1;padding:2px 9px;margin:2px 0;vertical-align:baseline;',
    // 目标
    goal: 'display:block;box-sizing:border-box;font-weight:700;font-size:1.06em;line-height:1.55;color:#0F172A;background:#F8FAFC;border-top:2px solid #1E3A8A;border-bottom:1.5px solid #93C5FD;padding:8px 13px;margin:6px 0;',
    // 问题
    question: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.96em;line-height:1.55;color:#581C87;background:linear-gradient(90deg,rgba(147,51,234,0.09) 0%,transparent 85%);border-left:3.5px solid #9333EA;padding:4px 11px;margin:3px 0;',
    // 思路
    idea: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.95em;line-height:1.5;color:#4C1D95;background:linear-gradient(90deg,rgba(139,92,246,0.10) 0%,transparent 85%);border-left:3px dashed #8B5CF6;padding:4px 11px;margin:3px 0;',
    // 方法
    method: 'display:block;box-sizing:border-box;font-weight:700;font-size:1.05em;line-height:1.55;color:#064E3B;background:linear-gradient(90deg,rgba(5,150,105,0.12) 0%,rgba(5,150,105,0.03) 60%,transparent 100%);border-left:5px solid #059669;padding:8px 14px;margin:6px 0;',
    // 检查
    check: 'display:inline-block;box-sizing:border-box;font-weight:700;font-size:0.88em;line-height:1.35;letter-spacing:0.02em;color:#065F46;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.45);border-radius:999px;padding:2px 10px;margin:2px 2px;vertical-align:baseline;',
    // 草稿/手绘
    sketch: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.9em;line-height:1.35;color:#78350F;background:linear-gradient(90deg,rgba(245,158,11,0.12) 0%,transparent 95%);border-left:2.5px dashed #D97706;padding:2px 9px;margin:2px 2px;vertical-align:baseline;',
    // 案例
    case: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.95em;line-height:1.5;color:#9A3412;background:linear-gradient(90deg,rgba(234,88,12,0.11) 0%,rgba(234,88,12,0.02) 80%,transparent 100%);border-left:3.5px solid #EA580C;padding:4px 11px;margin:3px 0;',
    // 步骤
    step: 'display:inline-block;box-sizing:border-box;font-weight:600;font-size:0.95em;line-height:1.5;color:#0F766E;background:linear-gradient(90deg,rgba(20,184,166,0.09) 0%,transparent 85%);border-left:3px solid #14B8A6;padding:3px 10px;margin:2px 0;',
  };
  // 定义即使内容为空也要输出的类型白名单
  static emptyContentWhitelist = ['check', 'sketch'];
  
  static parseLevelNumber(type) {
    if (typeof type !== 'string') return null;
    const match = type.trim().match(/^level([1-9]\d*)$/);
    return match ? parseInt(match[1], 10) : null;
  }

  static getLevelRank(type) {
    if (type === 'goal') return 0;
    const levelNum = this.parseLevelNumber(type);
    return levelNum !== null ? levelNum : -1;
  }

  static getLevelTypeByRank(rank) {
    const safeRank = Math.max(0, Math.floor(Number(rank) || 0));
    return safeRank === 0 ? 'goal' : `level${safeRank}`;
  }

  static getIconForType(type) {
    if (Object.prototype.hasOwnProperty.call(this.icons, type)) {
      return this.icons[type];
    }
    const levelNum = this.parseLevelNumber(type);
    if (levelNum !== null && levelNum > 5) {
      return '·';
    }
    return '';
  }

  static getPrefixForType(type) {
    if (Object.prototype.hasOwnProperty.call(this.prefix, type)) {
      return this.prefix[type];
    }
    return '';
  }

  static getStyleForType(type) {
    if (Object.prototype.hasOwnProperty.call(this.styles, type)) {
      return this.styles[type];
    }
    const levelNum = this.parseLevelNumber(type);
    if (levelNum !== null && levelNum > 5) {
      const indentPx = (levelNum - 1) * 15;
      return `display:inline-block;box-sizing:border-box;font-weight:500;font-size:0.87em;line-height:1.4;color:#64748B;background:transparent;border-left:1.5px dashed #CBD5E1;padding:2px 8px;margin:2px 0 2px ${indentPx}px;`;
    }
    return '';
  }

  static createHtmlMarkdownText(text, type = 'none') {
    // 对于白名单中的类型，特殊处理
    if (this.emptyContentWhitelist.includes(type) && (!text || (typeof text === 'string' && text.trim() === ''))) {
      // 对于白名单类型，即使内容为空也返回完整的 HTML
      return `<span id="${type}" style="${this.getStyleForType(type)} ">${this.getIconForType(type)} ${this.getPrefixForType(type)}</span>`;
    }
    
    // 处理 undefined 或 null 的情况
    if (!text) {
      if (type === 'none') {
        return '';
      } else {
        return '';
      }
    }
    
    let handledText = Pangu.spacing(text)
    if (type === 'none') {
      return text.trim();
    } else {
      // 如果内容为空且类型不在白名单中，返回空字符串
      if (!handledText) {
        handledText = ' ';
        // switch (type) {
        //   case "sketch":
        //     handledText = ":"
        //     break;
        // }
      } else {
        switch (type) {
          case "sketch":
          case "check":
            handledText = ": " + handledText.replace(/^[:：]\s*/, "")
            break;
        }
      }
      // 防御性编程：确保 icons 和 prefix 不会返回 undefined
      const icon = this.getIconForType(type);
      const prefix = this.getPrefixForType(type);
      const style = this.getStyleForType(type);
      return `<span id="${type}" style="${style} ">${icon} ${prefix}${handledText}</span>`;
    }
  }

  /**
   * 正则匹配获取 span 标签的内容
   */
  static getSpanContent(comment) {
    let text
    switch (MNUtil.typeOf(comment)) {
      case "string":
        text = comment
        break;
      case "MNComment":
        text = comment.text?comment.text:""
        break;
    }
    const regex = /<span[^>]*>(.*?)<\/span>/;
    const match = text.match(regex);
    if (match && match[1]) {
      return match[1].trim();
    } else {
      return text;
    }
  }

  /**
   * 正则匹配获取 span 标签的文本内容（不含 emoji 和前缀）
   */
  static getSpanTextContent(comment) {
    let text
    switch (MNUtil.typeOf(comment)) {
      case "string":
        text = comment
        break;
      case "MNComment":
        text = comment.text?comment.text:""
        break;
    }
    const regex = /<span[^>]*>(.*?)<\/span>/;
    const match = text.match(regex);
    if (match && match[1]) {
      text = match[1].trim();
      // 去掉图标
      Object.values(this.icons).forEach(icon => {
        text = text.replace(icon, '').trim();
      });
      // 去掉前缀文本
      Object.values(this.prefix).forEach(prefix => {
        if (prefix && text.startsWith(prefix)) {
          text = text.substring(prefix.length).trim();
          if (prefix === 'SKETCH' || prefix === 'CHECK') {
            text = text.replace(/^[:：]\s*/, '').trim();
          }
        }
      });
      return text
    } else {
      return text;
    }
  }

  /**
   * 正则匹配获取 span 的 id（类型）
   */
  static getSpanType(comment) {
    let span
    switch (MNUtil.typeOf(comment)) {
      case "string":
        span = comment
        break;
      case "MNComment":
        span = comment.text?comment.text:""
        break;
    }
    const regex = /<span\s*id="([^"]*)"/;  // \s* 允许0个或多个空格，修复无法匹配自身生成HTML的Bug
    const match = span.match(regex);
    if (match && match[1]) {
      return match[1].trim();
    } else {
      return span;
    }
  }

  /**
   * 获取 id（类型） 往下一级的类型
   */
  static getSpanNextLevelType(type) {
    if (type === 'goal') return 'level1';
    const levelNum = this.parseLevelNumber(type);
    if (levelNum !== null) return `level${levelNum + 1}`;
    return undefined;
  }

  /**
   * 获取 id（类型） 往上一级的类型
   */
  static getSpanLastLevelType(type) {
    if (type === 'goal') return 'goal';
    const levelNum = this.parseLevelNumber(type);
    if (levelNum !== null) return levelNum <= 1 ? 'goal' : `level${levelNum - 1}`;
    return undefined;
  }

  /**
   * 是否属于可升降级类型
   * 
   * 防止对 remark 等类型进行处理
   */
  static isLevelType(type) {
    return type === 'goal' || this.parseLevelNumber(type) !== null;
  }

  /**
   * 获取 note 的 HtmlMD 评论的 index 和类型
   */
  static getHtmlMDCommentIndexAndTypeObjArr(note) {
    let comments = note.MNComments
    let htmlMDCommentsObjArr = []
    comments.forEach(
      (comment, index) => {
        if (HtmlMarkdownUtils.isHtmlMDComment(comment)) {
          htmlMDCommentsObjArr.push(
            {
              index: index,
              type: this.getSpanType(comment.text)
            }
          )
        }
      }
    )
    return htmlMDCommentsObjArr
  }

  /**
   * 判定评论是否是 HtmlMD 评论
   */
  static isHtmlMDComment(comment) {
    let text
    switch (MNUtil.typeOf(comment)) {
      case "string":
        text = comment
        break;
      case "MNComment":
        text = comment.text?comment.text:""
        break;
    }
    if (text == undefined) {
      return false
    } else {
      return !!text.startsWith("<span")
    }
  }

  /**
   * 将 HtmlMD 评论类型变成下一级
   */
  static changeHtmlMDCommentTypeToNextLevel(comment) {
    if (MNUtil.typeOf(comment) === "MNComment") {
      let content = this.getSpanTextContent(comment)
      let type = this.getSpanType(comment)
      if (HtmlMarkdownUtils.isHtmlMDComment(comment) && this.isLevelType(type)) {
        let nextLevelType = this.getSpanNextLevelType(type)
        comment.text = HtmlMarkdownUtils.createHtmlMarkdownText(content, nextLevelType)
      }
    }
  }

  /**
   * 将 HtmlMD 评论类型变成上一级
   */
  static changeHtmlMDCommentTypeToLastLevel(comment) {
    if (MNUtil.typeOf(comment) === "MNComment") {
      let content = this.getSpanTextContent(comment)
      let type = this.getSpanType(comment)
      if (HtmlMarkdownUtils.isHtmlMDComment(comment) && this.isLevelType(type)) {
        let lastLevelType = this.getSpanLastLevelType(type)
        comment.text = HtmlMarkdownUtils.createHtmlMarkdownText(content, lastLevelType)
      }
    }
  }


  /**
   * 获取评论中最后一个 HtmlMD 评论
   */
  static getLastHtmlMDComment(note) {
    let comments = note.MNComments
    let lastHtmlMDComment = undefined
    if (comments.length === 2 && comments[0] == undefined && comments[1] == undefined) {
      return false
    }
    comments.forEach(
      comment => {
        if (HtmlMarkdownUtils.isHtmlMDComment(comment)) {
          lastHtmlMDComment = comment
        }
      }
    )
    return lastHtmlMDComment
  }

  /**
   * 判断是否有 HtmlMD 评论
   */
  static hasHtmlMDComment(note) {
    return !!this.getLastHtmlMDComment(note)
  }

  /**
   * 增加同级评论
   */
  static addSameLevelHtmlMDComment(note, text, type) {
    note.appendMarkdownComment(
      HtmlMarkdownUtils.createHtmlMarkdownText(text, type),
    )
  }

  /**
   * 增加下一级评论
   */
  static addNextLevelHtmlMDComment(note, text, type) {
    let nextLevelType = this.getSpanNextLevelType(type)
    if (nextLevelType) {
      note.appendMarkdownComment(
        HtmlMarkdownUtils.createHtmlMarkdownText(text, nextLevelType)
      )
    } else {
      note.appendMarkdownComment(
        HtmlMarkdownUtils.createHtmlMarkdownText(text, type)
      )
    }
  }

  /**
   * 刷新单条 HtmlMarkdown 评论的 style 属性为最新预设样式（保留原有正文、序号与前导破折号）
   */
  static refreshHtmlMDCommentStyle(comment) {
    if (!comment || typeof comment.text !== "string") return false;
    let hasLeadingDash = false;
    let cleanText = comment.text;
    if (cleanText.startsWith("- ")) {
      hasLeadingDash = true;
      cleanText = cleanText.substring(2);
    }
    if (!this.isHtmlMDComment(cleanText)) return false;
    const type = this.getSpanType(cleanText);
    const nextStyle = this.getStyleForType(type);
    if (!nextStyle) return false;
    const updatedSpan = cleanText.replace(
      /^<span(\s+[^>]*?)style="[^"]*"([^>]*)>/i,
      `<span$1style="${nextStyle} "$2>`
    );
    const nextFullText = hasLeadingDash ? "- " + updatedSpan : updatedSpan;
    if (nextFullText === comment.text) return false;
    comment.text = nextFullText;
    return true;
  }

  /**
   * 批量将卡片内所有 HtmlMarkdown 评论刷新为最新预设样式
   */
  static refreshAllHtmlMDStyles(note) {
    const comments = note && note.MNComments;
    if (!comments || comments.length === 0) {
      MNUtil.showHUD("当前卡片没有评论");
      return 0;
    }
    let refreshedCount = 0;
    MNUtil.undoGrouping(() => {
      comments.forEach(comment => {
        if (this.refreshHtmlMDCommentStyle(comment)) {
          refreshedCount++;
        }
      });
      if (refreshedCount > 0 && typeof note.refresh === "function") {
        note.refresh();
      }
    });
    return refreshedCount;
  }

  /**
   * 批量调整所有 HtmlMarkdown 评论的层级
   * 
   * @param {MNNote} note - 要处理的卡片
   * @param {string} direction - 调整方向："up" 表示层级上移（level2->level1），"down" 表示层级下移（level1->level2）
   * @returns {number} 返回调整的评论数量
   */
  static adjustAllHtmlMDLevels(note, direction = "up") {
    const comments = note.MNComments;
    let adjustedCount = 0;
    
    if (!comments || comments.length === 0) {
      MNUtil.showHUD("当前卡片没有评论");
      return 0;
    }
    
    // 遍历所有评论
    comments.forEach((comment, index) => {
      if (!comment || !comment.text) return;
      
      // 处理可能的 "- " 前缀
      let hasLeadingDash = false;
      let cleanText = comment.text;
      if (cleanText.startsWith("- ")) {
        hasLeadingDash = true;
        cleanText = cleanText.substring(2);
      }
      
      // 检查是否是 HtmlMarkdown 评论且是层级类型
      if (this.isHtmlMDComment(cleanText)) {
        const type = this.getSpanType(cleanText);
        const content = this.getSpanTextContent(cleanText);
        
        if (this.isLevelType(type)) {
          let newType;
          
          if (direction === "up") {
            // 层级上移（数字变小）
            newType = this.getSpanLastLevelType(type);
          } else if (direction === "down") {
            // 层级下移（数字变大）
            newType = this.getSpanNextLevelType(type);
          } else {
            return;
          }
          
          // 只有当类型真的改变时才更新
          if (newType && newType !== type) {
            const newHtmlText = this.createHtmlMarkdownText(content, newType);
            comment.text = hasLeadingDash ? "- " + newHtmlText : newHtmlText;
            adjustedCount++;
          }
        }
      }
    });
    
    if (adjustedCount > 0) {
      MNUtil.showHUD(`已调整 ${adjustedCount} 条层级评论`);
    } else {
      MNUtil.showHUD("没有可调整的层级评论");
    }
    
    return adjustedCount;
  }

  /**
   * 根据指定的最高级别调整所有层级
   * 
   * @param {MNNote} note - 要处理的卡片
   * @param {string} targetHighestLevel - 目标最高级别（如 "goal", "level1", "level2" 等）
   * @returns {number} 返回调整的评论数量
   */
  static adjustHtmlMDLevelsByHighest(note, targetHighestLevel) {
    const comments = note.MNComments;
    if (!comments || comments.length === 0) {
      MNUtil.showHUD("当前卡片没有评论");
      return 0;
    }
    
    // 支持 goal 与任意正整数 levelN（不再在 level5 处截断）
    const targetIndex = this.getLevelRank(targetHighestLevel);
    
    if (targetIndex === -1) {
      MNUtil.showHUD("无效的目标层级");
      return 0;
    }
    
    // 第一遍扫描：找出当前最高层级
    let currentHighestLevel = null;
    let currentHighestIndex = Infinity;
    
    // 收集所有层级类型的评论信息
    const levelComments = [];
    
    comments.forEach((comment, index) => {
      if (!comment || !comment.text) return;
      
      let cleanText = comment.text;
      let hasLeadingDash = false;
      
      if (cleanText.startsWith("- ")) {
        hasLeadingDash = true;
        cleanText = cleanText.substring(2);
      }
      
      if (this.isHtmlMDComment(cleanText)) {
        const type = this.getSpanType(cleanText);
        
        if (this.isLevelType(type)) {
          const levelIndex = this.getLevelRank(type);
          if (levelIndex !== -1) {
            levelComments.push({
              comment: comment,
              index: index,
              type: type,
              levelIndex: levelIndex,
              content: this.getSpanTextContent(cleanText),
              hasLeadingDash: hasLeadingDash
            });
            
            // 更新当前最高层级
            if (levelIndex < currentHighestIndex) {
              currentHighestIndex = levelIndex;
              currentHighestLevel = type;
            }
          }
        }
      }
    });
    
    if (levelComments.length === 0) {
      MNUtil.showHUD("没有找到层级类型的评论");
      return 0;
    }
    
    // 计算偏移量
    const offset = targetIndex - currentHighestIndex;
    
    if (offset === 0) {
      MNUtil.showHUD(`最高层级已经是 ${targetHighestLevel}`);
      return 0;
    }
    
    // 第二遍：根据偏移量调整所有层级
    let adjustedCount = 0;
    
    levelComments.forEach(item => {
      const newLevelIndex = Math.max(0, item.levelIndex + offset);
      const newType = this.getLevelTypeByRank(newLevelIndex);
      
      if (newType !== item.type) {
        const newHtmlText = this.createHtmlMarkdownText(item.content, newType);
        item.comment.text = item.hasLeadingDash ? "- " + newHtmlText : newHtmlText;
        adjustedCount++;
      }
    });
    
    if (adjustedCount > 0) {
      const direction = offset > 0 ? "下移" : "上移";
      MNUtil.showHUD(`已将最高层级调整为 ${targetHighestLevel}，共${direction} ${Math.abs(offset)} 级，调整了 ${adjustedCount} 条评论`);
    }
    
    return adjustedCount;
  }

  /**
   * 增加上一级评论
   */
  static addLastLevelHtmlMDComment(note, text, type) {
    let lastLevelType = this.getSpanLastLevelType(type)
    if (lastLevelType) {
      note.appendMarkdownComment(
        HtmlMarkdownUtils.createHtmlMarkdownText(text, lastLevelType)
      )
    } else {
      note.appendMarkdownComment(
        HtmlMarkdownUtils.createHtmlMarkdownText(text, type)
      )
    }
  }

  /**
   * 自动根据最后一个 HtmlMD 评论的类型增加 Level 类型评论
   */
  static autoAddLevelHtmlMDComment(note, text, goalLevel = "same") {
    let lastHtmlMDComment = this.getLastHtmlMDComment(note)
    if (lastHtmlMDComment) {
      let lastHtmlMDCommentType = this.getSpanType(lastHtmlMDComment.text)
      switch (goalLevel) {
        case "same":
          this.addSameLevelHtmlMDComment(note, text, lastHtmlMDCommentType)
          break;
        case "next":
          this.addNextLevelHtmlMDComment(note, text, lastHtmlMDCommentType)
          break;
        case "last":
          this.addLastLevelHtmlMDComment(note, text, lastHtmlMDCommentType)
          break
        default: 
          MNUtil.showHUD("未找到目标层级：" + goalLevel)
          break;
      }
    } else {
      // 如果没有 HtmlMD 评论，就添加一个一级
      note.appendMarkdownComment(
        HtmlMarkdownUtils.createHtmlMarkdownText(text, 'goal')
      )
    }
  }

  // 解析开头的连字符数量
  static parseLeadingDashes(str) {
    let count = 0;
    let index = 0;
    const maxDashes = 5;
    
    while (count < maxDashes && index < str.trim().length) {
      if (str[index] === '-') {
        count++;
        index++;
        // 跳过后续空格
        while (index < str.length && (str[index] === ' ' || str[index] === '\t')) {
          index++;
        }
      } else {
        break;
      }
    }
    
    return {
      count: count > 0 ? Math.min(count, maxDashes) : 0,
      remaining: str.slice(index).trim()
    };
  }

  /**
   * 检查笔记的后代中是否有任何子卡片包含标题
   * @param {MNNote} rootFocusNote 要检查的根笔记
   * @returns {boolean} 如果有任何后代包含标题返回 true，否则返回 false
   */
  static hasDescendantWithTitle(rootFocusNote, candidates = this.getProofMergeCandidates(rootFocusNote)) {
    return candidates.some(note => String(note.title || note.noteTitle || "").trim());
  }

  /**
   * 执行向上合并操作，将被聚焦笔记的后代笔记合并到其自身。
   * 子笔记的标题会作为带样式的、独立的评论添加到它们各自的直接父笔记中，
   * 然后子笔记（清空标题后）的结构内容再合并到父笔记。
   *
   * @param {MNNote} rootFocusNote 要处理的主笔记，其后代笔记将被向上合并到此笔记中。
   * @param {string} [firstLevelType] rootFocusNote 直接子笔记的 HtmlMarkdownUtils 类型 (例如：'goal', 'level1')。如果不提供，将跳过标题样式化步骤。
   */
  static upwardMergeWithStyledComments(rootFocusNote, firstLevelType) {
      // 确保 MNUtil 和 HtmlMarkdownUtils 在当前作用域中可用
      if (typeof MNUtil === 'undefined' || typeof HtmlMarkdownUtils === 'undefined') {
          MNUtil.error("MNUtil 或 HtmlMarkdownUtils 未定义。");
          if (typeof MNUtil !== 'undefined' && typeof MNUtil.showHUD === 'function') {
              MNUtil.showHUD("错误：找不到必要的工具库。", 2);
          }
          return;
      }

      // 1. API 名称更正：使用属性访问 rootFocusNote.descendantNodes
      let allDescendants, treeIndex;
      try {
          // 假设 descendantNodes 是一个直接返回所需对象的属性
          const nodesData = rootFocusNote.descendantNodes;
          if (!nodesData || typeof nodesData.descendant === 'undefined' || typeof nodesData.treeIndex === 'undefined') {
              throw new Error("descendantNodes 属性未返回预期的 {descendant, treeIndex} 对象结构。");
          }
          allDescendants = nodesData.descendant;
          treeIndex = nodesData.treeIndex;
      } catch (e) {
          MNUtil.error("无法获取后代笔记。请确保 rootFocusNote.descendantNodes 属性存在且能正确返回数据。", e);
          MNUtil.showHUD("错误：无法获取后代笔记数据。", 2);
          return;
      }

      if (!allDescendants || allDescendants.length === 0) {
          MNUtil.showHUD("没有可合并的后代笔记。", 2);
          return;
      }

      const eligibleIds = new Set(this.getProofMergeCandidates(rootFocusNote).map(note => String(note.noteId)));
      const allDescendantIds = new Set(allDescendants.map(note => String(note.noteId)));
      const eligible = allDescendants.map((node, index) => ({ node, path: treeIndex[index] }))
        .filter(item => eligibleIds.has(String(item.node.noteId)));
      allDescendants = eligible.map(item => item.node);
      treeIndex = eligible.map(item => item.path);
      if (!allDescendants.length) return;

      const nodesWithInfo = allDescendants.map((node, i) => ({
          node: node,
          level: treeIndex[i].length // 相对于 rootFocusNote 子笔记的深度 (1 代表直接子笔记)
      }));

      let maxLevel = 0;
      if (nodesWithInfo.length > 0) {
          maxLevel = Math.max(...nodesWithInfo.map(item => item.level));
      }

      const isNullish = v => v === undefined || v === null || (typeof v === 'object' && String(v) === '[object NSNull]');
      const strVal = v => isNullish(v) ? '' : String(v);
      const extractNodeIdFromUrl = rawUrl => {
          const m = strVal(rawUrl).trim().match(/^marginnote\d*app:\/\/note\/([^\s/?#)]+)/i);
          return m ? m[1].toUpperCase() : '';
      };
      const originalNonLeafIds = new Set();
      allDescendants.forEach(node => {
          const ch = node && node.childNotes;
          if (Array.isArray(ch) && ch.length > 0) {
              originalNonLeafIds.add(strVal(node.noteId));
          }
          const p = node && node.parentNote;
          if (p && p.noteId) {
              originalNonLeafIds.add(strVal(p.noteId));
          }
      });

      function isStructuralParentLinkComment(c, parentIdUpper) {
          if (!c || isNullish(c)) return false;
          const hasExcerptPayload = !!strVal(c.q_htext).trim() || (!isNullish(c.q_hpic) && !!c.q_hpic);
          if (hasExcerptPayload) return false;
          const cType = strVal(c.type);
          if (cType === 'LinkNote' || cType === 'linkComment') {
              const linked = strVal(c.noteid || c.noteId).trim().toUpperCase() || extractNodeIdFromUrl(c.text);
              return !!linked && linked === parentIdUpper;
          }
          if (cType === 'TextNote' || cType === 'textComment' || cType === 'markdownComment') {
              const linked = extractNodeIdFromUrl(c.text);
              return !!linked && linked === parentIdUpper;
          }
          return false;
      }

      function isCleanSingleInferenceComment(c) {
          if (!c || isNullish(c)) return false;
          if (!isNullish(c.drawing) && c.drawing) return false;
          if (!isNullish(c.paint) && c.paint) return false;
          if (!isNullish(c.audio) && c.audio) return false;
          if (!isNullish(c.q_hpic) && c.q_hpic) return false;
          const cType = strVal(c.type);
          if (!['TextNote', 'textComment', 'markdownComment'].includes(cType)) return false;
          const txt = strVal(c.text).trim();
          if (!txt || /[\r\n]/.test(txt)) return false;
          if (/^(?:-\s+)?<span\b/i.test(txt)) return false;
          if (/<span\b[^>]*\bid\s*=\s*["']check["'][^>]*>/i.test(txt)) return false;
          if (/^\s*证明[:：]?\s*$/.test(txt)) return false;
          if (/^(?:-\s+)?marginnote\d*app:\/\/note\/[^\s]+$/i.test(txt)) return false;
          return true;
      }

      function isCleanUntitledInferenceLeaf(currentNode, parentNode, rawTitleText) {
          if (rawTitleText) return false;
          const curId = strVal(currentNode && currentNode.noteId);
          const parentIdUpper = strVal(parentNode && parentNode.noteId).toUpperCase();
          if (!curId || !parentIdUpper || originalNonLeafIds.has(curId)) return false;
          if (strVal(currentNode.excerptText).trim()) return false;
          if (!isNullish(currentNode.excerptPic) && currentNode.excerptPic) return false;
          const currentChildren = currentNode.childNotes;
          if (Array.isArray(currentChildren) && currentChildren.length > 0) return false;
          const rawComments = Array.from(currentNode.comments || []);
          if (rawComments.length === 0 || rawComments.length > 2) return false;
          const contentComments = rawComments.filter(c => !isStructuralParentLinkComment(c, parentIdUpper));
          if (contentComments.length !== 1) return false;
          return isCleanSingleInferenceComment(contentComments[0]);
      }

      // (移除 aggregatedRawTextFromChildren Map，因为不再需要向上聚合标题文本)

      /**
       * 根据笔记在 treeIndex 中的层级（相对于 rootFocusNote 子笔记的深度）
       * 和第一层子笔记的初始类型，来确定该笔记的 HtmlMarkdownUtils 类型。
       * @param {number} level - 笔记的层级 (1 代表 rootFocusNote 的直接子笔记)
       * @param {string} initialTypeForLevel1 - 第一层子笔记的初始类型
       * @returns {string} - 计算得到的 HtmlMarkdownUtils 类型
       */
      function getNodeTypeForTreeIndexLevel(level, initialTypeForLevel1) {
          // 仅在提供了 initialTypeForLevel1 时才执行
          if (!initialTypeForLevel1) {
              return null;
          }
          
          // 检查是否是层级类型（goal, level1-5）
          if (HtmlMarkdownUtils.isLevelType(initialTypeForLevel1)) {
              // 原有逻辑：层级类型按原规则递减
              let currentType = initialTypeForLevel1;
              if (level === 1) {
                  return currentType;
              }
              for (let i = 1; i < level; i++) {
                  const nextType = HtmlMarkdownUtils.getSpanNextLevelType(currentType);
                  if (!nextType || nextType === currentType) {
                      return currentType;
                  }
                  currentType = nextType;
              }
              return currentType;
          } else {
              // 新逻辑：非层级类型（如 method, idea, question 等）
              if (level === 1) {
                  // 第一层使用指定的非层级类型
                  return initialTypeForLevel1;
              } else {
                  // 从第二层开始，使用 level1 并按层级递减
                  let currentType = 'level1';
                  // 注意：level 是从 1 开始的，level=2 表示第二层
                  for (let i = 2; i < level; i++) {
                      const nextType = HtmlMarkdownUtils.getSpanNextLevelType(currentType);
                      if (!nextType || nextType === currentType) {
                          return currentType;
                      }
                      currentType = nextType;
                  }
                  return currentType;
              }
          }
      }

      // 从最深层级开始，逐层向上处理
      for (let currentTreeIndexLevel = maxLevel; currentTreeIndexLevel >= 1; currentTreeIndexLevel--) {
          const nodesAtThisLevel = nodesWithInfo.filter(item => item.level === currentTreeIndexLevel);
          let pendingUntitledRun = null;

          const flushUntitledRun = () => {
              const run = pendingUntitledRun;
              pendingUntitledRun = null;
              if (!run || run.count < 2 || !run.parentNode) return;
              const p = run.parentNode;
              if (typeof p.removeCommentByIndex !== 'function' || typeof p.appendMarkdownComment !== 'function') return;
              const pComments = Array.from(p.comments || []);
              const collected = [];
              for (let idx = pComments.length - 1; idx >= 0 && collected.length < run.count; idx--) {
                  const c = pComments[idx];
                  const cType = strVal(c && c.type);
                  const linkedUpper = strVal(c && (c.noteid || c.noteId)).trim().toUpperCase();
                  if (cType === 'LinkNote' && run.sourceIdsUpper.has(linkedUpper) &&
                      !strVal(c.q_htext).trim() && (isNullish(c.q_hpic) || !c.q_hpic)) {
                      continue;
                  }
                  if (!isCleanSingleInferenceComment(c)) {
                      return;
                  }
                  collected.push({ index: idx, text: strVal(c.text).trim() });
              }
              if (collected.length !== run.count) return;
              const orderedTexts = collected.slice().reverse().map(entry => entry.text);
              const joinedText = orderedTexts.join(' ');
              const recorder = ProofMergeCheckFoldSession.current;
              const parts = recorder && recorder.beforeJoin(p, collected.slice().reverse().map(entry => entry.index));
              for (const entry of collected) {
                  p.removeCommentByIndex(entry.index);
              }
              p.appendMarkdownComment(joinedText);
              if (recorder) recorder.afterJoin(p, parts);
          };

          for (const item of nodesAtThisLevel) {
              const currentNode = item.node;
              const parentNode = currentNode.parentNote;

              if (!parentNode) {
                  flushUntitledRun();
                  MNUtil.error(`层级 ${currentTreeIndexLevel} 的笔记 ${currentNode.id || '(无ID)'} 没有父笔记。已跳过。`);
                  continue;
              }
              if (String(parentNode.noteId) !== String(rootFocusNote.noteId) && !allDescendantIds.has(String(parentNode.noteId))) {
                  flushUntitledRun();
                  MNUtil.warn(`笔记 ${currentNode.id} 的父笔记 ${parentNode.id} 不在 rootFocusNote 后代笔记的合并范围内。已跳过此笔记的合并。`);
                  continue;
              }

              // 1. 仅在提供了 firstLevelType 时确定类型
              let typeForCurrentNodeTitleInParentComment;
              if (firstLevelType) {
                  // 确定 currentNode 的标题在添加到 parentNode 的评论中时应采用的 'type'。
                  // 这个 type 是基于 currentNode 相对于 rootFocusNote 的深度来决定的。
                  typeForCurrentNodeTitleInParentComment = getNodeTypeForTreeIndexLevel(currentTreeIndexLevel, firstLevelType);
              }

              // 2. 准备来自 currentNode 标题的原始文本内容。
              let rawTextFromTitle;
              if (typeof currentNode.title === 'string') {
                  if (typeof currentNode.title.toNoBracketPrefixContent === 'function') { // 您提到的特定方法
                      rawTextFromTitle = currentNode.title.toNoBracketPrefixContent();
                  } else if (HtmlMarkdownUtils.isHtmlMDComment(currentNode.title)) {
                      rawTextFromTitle = HtmlMarkdownUtils.getSpanTextContent(currentNode.title);
                  } else {
                      rawTextFromTitle = currentNode.title;
                  }
              } else {
                  rawTextFromTitle = "";
              }
              rawTextFromTitle = rawTextFromTitle.trim();

              const parentIdStr = String(parentNode.noteId);
              const canConcatUntitled = typeof currentNode.mergeInto === 'function' &&
                  isCleanUntitledInferenceLeaf(currentNode, parentNode, rawTextFromTitle);
              if (!canConcatUntitled || (pendingUntitledRun && pendingUntitledRun.parentId !== parentIdStr)) {
                  flushUntitledRun();
              }

              // 3. 如果提供了 firstLevelType，将标题转换为带样式的评论
              if (firstLevelType) {
                  // 将 currentNode 的 rawTextFromTitle (原始标题文本) 作为一个新的带样式的评论添加到 parentNode。
                  // 评论的类型由 currentNode 自身的层级决定。
                  if (rawTextFromTitle) { // 仅当标题有内容时才添加评论
                      // HtmlMarkdownUtils.addSameLevelHtmlMDComment(parentNode, rawTextFromTitle, typeForCurrentNodeTitleInParentComment);
                      // 或者，如果更倾向于直接使用 appendMarkdownComment:
                      if (typeof parentNode.appendMarkdownComment === 'function') {
                          // 检查是否是需要序号的类型（case, step）
                          const numberedTypes = ['case', 'step'];
                          let commentHtml;

                          if (numberedTypes.includes(typeForCurrentNodeTitleInParentComment)) {
                              // 使用带序号的创建方法
                              commentHtml = HtmlMarkdownUtils.createNumberedHtmlText(
                                  rawTextFromTitle,
                                  typeForCurrentNodeTitleInParentComment,
                                  null,  // number 参数为 null，自动计算
                                  parentNode  // 传入 parentNode 用于自动计算序号
                              );
                          } else {
                              // 使用普通创建方法
                              commentHtml = HtmlMarkdownUtils.createHtmlMarkdownText(
                                  rawTextFromTitle,
                                  typeForCurrentNodeTitleInParentComment
                              );
                          }

                          parentNode.appendMarkdownComment(commentHtml);
                          const recorder = ProofMergeCheckFoldSession.current;
                          if (recorder) recorder.heading(parentNode, currentNode);
                      } else {
                          MNUtil.warn(`parentNode ${parentNode.id} 上未找到 appendMarkdownComment 方法。`);
                      }
                  }

                  // 4. 清空 currentNode 的标题。
                  if (typeof currentNode.setTitle === 'function') {
                      currentNode.setTitle("");
                  } else {
                      currentNode.title = "";
                  }
              }

              // 5. 执行 currentNode（现在已无标题，但包含其原有评论、子节点等）到 parentNode 的结构性合并。
              if (typeof currentNode.mergeInto === 'function') {
                  const curIdUpper = strVal(currentNode.noteId).toUpperCase();
                  currentNode.mergeInto(parentNode);
                  if (canConcatUntitled) {
                      if (!pendingUntitledRun) {
                          pendingUntitledRun = {
                              parentNode,
                              parentId: parentIdStr,
                              count: 1,
                              sourceIdsUpper: new Set([curIdUpper]),
                          };
                      } else {
                          pendingUntitledRun.parentNode = parentNode;
                          pendingUntitledRun.count += 1;
                          pendingUntitledRun.sourceIdsUpper.add(curIdUpper);
                      }
                  }
              } else {
                  flushUntitledRun();
                  MNUtil.warn(`笔记 ${currentNode.id || '(无ID)'} 上未找到 mergeInto 方法。结构性合并已跳过。`);
              }
          }

          flushUntitledRun();
      }
      
      rootFocusNote.focusInMindMap(0.5);
  }


  /**
   * 通过弹窗选择字段并将其内容转换为 HtmlMarkdown 评论
   * @param {MNNote} note - 要操作的笔记
   */
  static convertFieldContentToHtmlMDByPopup(note) {
    let htmlCommentsTextArr = KnowledgeBaseTemplate.parseNoteComments(note).htmlCommentsTextArr;
    
    if (htmlCommentsTextArr.length === 0) {
      MNUtil.showHUD("当前笔记没有字段");
      return;
    }

    // 在字段列表前添加特殊选项
    htmlCommentsTextArr.unshift("📋 从所有评论中选择");

    // 第一个弹窗：选择字段
    UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(
      "选择要转换内容的字段",
      "请选择一个字段，将其内容转换为 HtmlMarkdown 格式",
      0,
      "取消",
      htmlCommentsTextArr,
      (alert, buttonIndex) => {
        if (buttonIndex === 0) return; // 用户取消
        
        if (buttonIndex === 1) {
          // 用户选择了"从所有评论中选择"
          let contents = this.getAllNonHtmlMDContents(note);
          
          if (contents.length === 0) {
            MNUtil.showHUD("没有可转换的内容");
            return;
          }
          
          // 直接显示内容选择弹窗
          this.showFieldContentSelectionPopup(note, contents, "所有评论");
        } else {
          // 原有逻辑：选择了特定字段
          let selectedField = htmlCommentsTextArr[buttonIndex - 2]; // 因为添加了一个选项，索引要减2
          let contents = this.getFieldNonHtmlMDContents(note, selectedField);
          
          if (contents.length === 0) {
            MNUtil.showHUD("该字段下没有可转换的内容");
            return;
          }
          
          // 显示内容选择弹窗
          this.showFieldContentSelectionPopup(note, contents, selectedField);
        }
      }
    );
  }

  /**
   * 获取指定字段下的非 HtmlMarkdown 内容
   * @param {MNNote} note - 笔记对象
   * @param {string} fieldName - 字段名称
   * @returns {Array} 包含内容信息的数组
   */
  static getFieldNonHtmlMDContents(note, fieldName) {
    let commentsObj = KnowledgeBaseTemplate.parseNoteComments(note);
    let htmlCommentsObjArr = commentsObj.htmlCommentsObjArr;
    
    // 找到对应字段
    let fieldObj = htmlCommentsObjArr.find(obj => obj.text.includes(fieldName));
    if (!fieldObj) return [];
    
    let contents = [];
    let excludingIndices = fieldObj.excludingFieldBlockIndexArr;
    
    excludingIndices.forEach(index => {
      let comment = note.MNComments[index];
      
      // 只处理文本评论和 Markdown 评论（非 HtmlMarkdown）
      if (comment.type === "textComment" || 
          (comment.type === "markdownComment" && !HtmlMarkdownUtils.isHtmlMDComment(comment.text))) {
        
        let text = comment.text || "";
        let displayText = text;
        let hasLeadingDash = false;
        
        // 检查是否有 "- " 前缀
        if (text.startsWith("- ")) {
          hasLeadingDash = true;
          displayText = text; // 显示时保留 "- "
        }
        
        contents.push({
          index: index,
          text: text,
          displayText: displayText,
          type: comment.type,
          hasLeadingDash: hasLeadingDash
        });
      }
    });
    
    return contents;
  }

  /**
   * 获取所有评论中的非 HtmlMarkdown 内容
   * @param {MNNote} note - 笔记对象
   * @returns {Array} 包含所有可转换内容的数组
   */
  static getAllNonHtmlMDContents(note) {
    let contents = [];
    let comments = note.MNComments;
    
    comments.forEach((comment, index) => {
      // 只处理文本评论和非 HtmlMarkdown 的 Markdown 评论
      if (comment.type === "textComment" || 
          (comment.type === "markdownComment" && !HtmlMarkdownUtils.isHtmlMDComment(comment.text))) {
        
        let text = comment.text || "";
        let displayText = text;
        let hasLeadingDash = false;
        
        // 检查是否有 "- " 前缀
        if (text.startsWith("- ")) {
          hasLeadingDash = true;
          displayText = text; // 显示时保留 "- "
        }
        
        // 添加字段信息以便用户识别
        let fieldInfo = this.getCommentFieldInfo(note, index);
        if (fieldInfo) {
          displayText = `[${fieldInfo}] ${displayText}`;
        }
        
        contents.push({
          index: index,
          text: text,
          displayText: displayText,
          type: comment.type,
          hasLeadingDash: hasLeadingDash,
          fieldName: fieldInfo
        });
      }
    });
    
    return contents;
  }

  /**
   * 获取评论所属的字段信息
   * @param {MNNote} note - 笔记对象
   * @param {number} commentIndex - 评论索引
   * @returns {string|null} 字段名称，如果不属于任何字段则返回 null
   */
  static getCommentFieldInfo(note, commentIndex) {
    let commentsObj = KnowledgeBaseTemplate.parseNoteComments(note);
    let htmlCommentsObjArr = commentsObj.htmlCommentsObjArr;
    
    // 遍历所有字段，找到包含该评论的字段
    for (let fieldObj of htmlCommentsObjArr) {
      if (fieldObj.excludingFieldBlockIndexArr.includes(commentIndex)) {
        return fieldObj.text;
      }
    }
    
    return null; // 不属于任何字段
  }

  /**
   * 显示内容选择弹窗
   * @param {MNNote} note - 笔记对象
   * @param {Array} contents - 可转换的内容数组
   * @param {string} fieldName - 字段名称
   */
  static showFieldContentSelectionPopup(note, contents, fieldName) {
    // 准备显示选项
    let options = contents.map((content, idx) => {
      return `${idx + 1}. ${content.displayText.substring(0, 50)}${content.displayText.length > 50 ? '...' : ''}`;
    });
    
    // 添加多选和全部转换选项
    options.unshift("✅ 多选内容");
    options.unshift("转换全部内容");
    
    UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(
      "选择要转换的内容",
      `字段"${fieldName}"下共有 ${contents.length} 条可转换内容`,
      0,
      "取消",
      options,
      (alert, buttonIndex) => {
        if (buttonIndex === 0) return; // 用户取消
        
        let selectedContents = [];
        
        if (buttonIndex === 1) {
          // 选择了"转换全部内容"
          selectedContents = contents;
          // 显示类型选择弹窗
          this.showTypeSelectionPopup(note, selectedContents);
        } else if (buttonIndex === 2) {
          // 选择了"多选内容"
          let selectedIndices = new Set();
          this.showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices);
        } else {
          // 选择了单个内容
          selectedContents = [contents[buttonIndex - 3]]; // 因为增加了两个选项，所以索引要减3
          // 显示类型选择弹窗
          this.showTypeSelectionPopup(note, selectedContents);
        }
      }
    );
  }

  /**
   * 显示内容多选对话框
   * @param {MNNote} note - 笔记对象
   * @param {Array} contents - 所有可转换的内容
   * @param {string} fieldName - 字段名称
   * @param {Set} selectedIndices - 已选中的索引集合
   */
  static showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices) {
    // 构建显示选项
    let displayOptions = contents.map((content, idx) => {
      let prefix = selectedIndices.has(content.index) ? "✅ " : "";
      let displayText = content.displayText.substring(0, 50) + (content.displayText.length > 50 ? '...' : '');
      return prefix + `${idx + 1}. ${displayText}`;
    });
    
    // 添加全选/取消全选选项
    let allSelected = selectedIndices.size === contents.length;
    let selectAllText = allSelected ? "⬜ 取消全选" : "☑️ 全选所有内容";
    displayOptions.unshift(selectAllText);
    
    // 添加分隔线和操作选项
    displayOptions.push("──────────────");
    displayOptions.push("➡️ 转换选中内容");
    
    UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(
      `多选内容 - ${fieldName}`,
      `已选中 ${selectedIndices.size}/${contents.length} 项`,
      0,
      "取消",
      displayOptions,
      (alert, buttonIndex) => {
        if (buttonIndex === 0) return; // 用户取消
        
        if (buttonIndex === 1) {
          // 用户选择了全选/取消全选
          if (allSelected) {
            // 取消全选
            selectedIndices.clear();
          } else {
            // 全选
            contents.forEach((content) => {
              selectedIndices.add(content.index);
            });
          }
          
          // 递归显示更新后的对话框
          this.showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices);
          
        } else if (buttonIndex === displayOptions.length) {
          // 用户选择了"转换选中内容"
          if (selectedIndices.size === 0) {
            MNUtil.showHUD("没有选中任何内容");
            this.showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices);
            return;
          }
          
          // 获取选中的内容
          let selectedContents = [];
          contents.forEach(content => {
            if (selectedIndices.has(content.index)) {
              selectedContents.push(content);
            }
          });
          
          // 显示类型选择弹窗
          this.showTypeSelectionPopup(note, selectedContents);
          
        } else if (buttonIndex === displayOptions.length - 1) {
          // 用户选择了分隔线，忽略并重新显示
          this.showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices);
          
        } else {
          // 用户选择了某个内容，切换选中状态
          let selectedContent = contents[buttonIndex - 2]; // 因为加了全选选项，所以索引要减2
          
          if (selectedIndices.has(selectedContent.index)) {
            selectedIndices.delete(selectedContent.index);
          } else {
            selectedIndices.add(selectedContent.index);
          }
          
          // 递归显示更新后的对话框
          this.showFieldContentMultiSelectDialog(note, contents, fieldName, selectedIndices);
        }
      }
    );
  }

  /**
   * 显示类型选择弹窗
   * @param {MNNote} note - 笔记对象
   * @param {Array} contents - 要转换的内容数组
   */
  static showTypeSelectionPopup(note, contents) {
    // 定义可选的类型
    let typeOptions = [
      "goal - 🎯 目标",
      "level1 - 🚩 一级",
      "level2 - ▸ 二级",
      "level3 - ▪ 三级",
      "level4 - • 四级",
      "level5 - · 五级",
      "key - 🔑 关键",
      "alert - ⚠️ 警告",
      "danger - ❗❗❗ 危险",
      "remark - 📝 备注",
      "question - ❓ 问题",
      "idea - 💡 想法",
      "method - ✨ 方法"
    ];
    
    UIAlertView.showWithTitleMessageStyleCancelButtonTitleOtherButtonTitlesTapBlock(
      "选择转换类型",
      "请选择要转换成的 HtmlMarkdown 类型",
      0,
      "取消",
      typeOptions,
      (alert, buttonIndex) => {
        if (buttonIndex === 0) return; // 用户取消
        
        // 提取类型名
        let selectedType = typeOptions[buttonIndex - 1].split(" - ")[0];
        
        // 执行转换
        this.convertContentsToHtmlMD(note, contents, selectedType);
      }
    );
  }

  /**
   * 执行内容转换
   * @param {MNNote} note - 笔记对象
   * @param {Array} contents - 要转换的内容数组
   * @param {string} type - 目标类型
   */
  static convertContentsToHtmlMD(note, contents, type) {
    MNUtil.undoGrouping(() => {
      // 按索引从大到小排序，避免删除时索引变化
      let sortedContents = contents.sort((a, b) => b.index - a.index);
      
      sortedContents.forEach(content => {
        let textToConvert = content.text;
        
        // 如果有 "- " 前缀，去掉它
        if (content.hasLeadingDash) {
          textToConvert = textToConvert.substring(2).trim();
        }
        
        // 创建 HtmlMarkdown 文本
        let htmlMdText = HtmlMarkdownUtils.createHtmlMarkdownText(textToConvert, type);
        
        // 获取原评论
        let comment = note.MNComments[content.index];
        
        // 替换原评论的文本
        if (comment) {
          comment.text = htmlMdText;
        }
      });
      
      // 刷新笔记显示
      note.refresh();
    });
    
    MNUtil.showHUD(`成功转换 ${contents.length} 条内容`);
  }

  /**
   * 智能添加空格
   * 在中文和英文/数字之间添加空格
   * @param {string} text - 要处理的文本
   * @returns {string} 处理后的文本
   */

  /**
   * 创建等价证明文本
   * @param {string} propositionA - 命题 A
   * @param {string} propositionB - 命题 B
   * @returns {Object} 包含两个方向证明的对象
   */
  static createEquivalenceProof(propositionA, propositionB) {
    // 处理空格
    const spacedA = this.smartSpacing(propositionA);
    const spacedB = this.smartSpacing(propositionB);
    
    // 生成两个方向的证明（纯文本格式）
    const proofAtoB = `若 ${spacedA} 成立，则 ${spacedB} 成立`;
    const proofBtoA = `若 ${spacedB} 成立，则 ${spacedA} 成立`;
    const equivalence = `${spacedA} ⇔ ${spacedB}`;
    
    return {
      proofAtoB,
      proofBtoA,
      equivalence,
      fullProof: [equivalence, proofAtoB, proofBtoA]
    };
  }

  /**
   * 通过弹窗输入创建等价证明（使用模板选择）
   * @param {MNNote} note - 目标笔记
   */
  
  /**
   * 通用的证明添加入口
   * @param {MNNote} note - 目标笔记
   */

  // ==================== 证明模板管理系统 ====================
  
  /**
   * 初始化证明模板配置
   */

  /**
   * 从存储加载证明模板配置
   */

  /**
   * 获取默认证明模板配置
   */

  /**
   * 保存证明模板配置
   */

  /**
   * 获取所有证明模板
   */
  
  /**
   * 获取所有启用的证明模板
   */
  
  /**
   * 收集证明输入数据
   * @param {Object} template - 选中的模板
   * @returns {Object|null} 输入数据对象或null（如果取消）
   */
  
  /**
   * 显示输入对话框
   * @param {string} title - 对话框标题
   * @param {string} message - 对话框消息
   * @param {string} confirmText - 确认按钮文本
   * @returns {Promise<string|null>} 输入文本或null（如果取消）
   */
  
  /**
   * 使用模板生成证明内容
   * @param {Object} template - 证明模板
   * @param {Object} inputs - 输入数据
   * @returns {Object} 生成的证明内容
   */
  static generateProofFromTemplate(template, inputs) {
    const result = {
      mainContent: null,
      forwardProof: null,
      reverseProof: null
    };
    
    // 替换占位符
    const replacePlaceholders = (text) => {
      if (!text) return "";
      const valueA = inputs.A || "";
      const valueB = inputs.B || "";
      return text.replace(/\{A\}/g, this.smartSpacing(valueA))
                 .replace(/\{B\}/g, this.smartSpacing(valueB));
    };
    
    // 生成主要内容（根据模板类型）- 纯文本格式
    if (template.type === "equivalence") {
      const spacedA = this.smartSpacing(inputs.A || "");
      const spacedB = this.smartSpacing(inputs.B || "");
      if (spacedA && spacedB) {
        result.mainContent = `${spacedA} ⇔ ${spacedB}`;
      }
    } else if (template.type === "implication") {
      const spacedA = this.smartSpacing(inputs.A || "");
      const spacedB = this.smartSpacing(inputs.B || "");
      if (spacedA && spacedB) {
        result.mainContent = `${spacedA} ⇒ ${spacedB}`;
      }
    }
    
    // 生成正向证明（纯文本格式）
    if (template.forwardTemplate) {
      const forwardText = replacePlaceholders(template.forwardTemplate);
      result.forwardProof = forwardText;
    }
    
    // 生成反向证明（纯文本格式）
    if (template.reverseTemplate) {
      const reverseText = replacePlaceholders(template.reverseTemplate);
      result.reverseProof = reverseText;
    }
    
    return result;
  }
  
  /**
   * 将证明内容添加到笔记
   * @param {MNNote} note - 目标笔记
   * @param {Object} template - 使用的模板
   * @param {Object} proof - 生成的证明内容
   */

  /**
   * 添加证明模板
   */

  /**
   * 更新证明模板
   */

  /**
   * 删除证明模板
   */

  /**
   * 证明模板管理 - 主界面
   */

  /**
   * 编辑证明模板对话框
   */

  /**
   * 添加证明模板对话框
   */

  /**
   * 显示文本输入对话框
   */

  /**
   * 导出证明模板配置
   */

  /**
   * 导入证明模板配置
   */

  /**
   * ========== Case/Step 带序号评论功能 ==========
   */

  /**
   * 获取笔记中某类型的下一个序号
   * @param {MNNote} note - 笔记对象
   * @param {string} typePrefix - 类型前缀，如 "Case", "Step" 等
   * @returns {number} 下一个可用的序号
   */
  static getNextNumberForType(note, typePrefix) {
    const pattern = new RegExp(`${typePrefix}\\s*(\\d+)`, 'gi');
    let maxNumber = 0;

    // 遍历所有评论查找最大序号
    const comments = note.comments || note.MNComments || [];
    for (const comment of comments) {
      if (comment && comment.text) {
        const matches = [...comment.text.matchAll(pattern)];
        for (const match of matches) {
          const num = parseInt(match[1]);
          if (num > maxNumber) maxNumber = num;
        }
      }
    }

    return maxNumber + 1;
  }

  /**
   * 创建带序号的 HTML 文本
   * @param {string} text - 内容文本
   * @param {string} type - 类型（如 'case', 'step'）
   * @param {number} number - 序号（可选，不提供则自动计算）
   * @param {MNNote} note - 笔记对象（用于自动计算序号）
   * @returns {string} 格式化后的 HTML 文本
   */
  static createNumberedHtmlText(text, type, number, note) {
    // 支持的带序号类型配置
    const numberedTypes = {
      'case': { prefix: 'Case', icon: '📋' },
      'step': { prefix: 'Step', icon: '👣' },
    };

    // 如果不是带序号的类型，使用原有方法
    if (!numberedTypes[type]) {
      return this.createHtmlMarkdownText(text, type);
    }

    const config = numberedTypes[type];

    // 如果没有提供序号，自动计算
    if (!number && note) {
      number = this.getNextNumberForType(note, config.prefix);
    }

    // 如果还是没有序号，默认为 1
    if (!number) {
      number = 1;
    }

    // 构建带序号的文本
    const formattedText = `${config.prefix} ${number}: ${typeof Pangu !== 'undefined' ? Pangu.spacing(text) : text}`;

    // 使用对应的样式
    const style = this.styles[type] || '';
    const icon = this.icons[type] || config.icon;

    return `<span id="${type}" style="${style}">${icon} ${formattedText}</span>`;
  }

  /**
   * 添加带序号的 Case 评论
   * @param {MNNote} note - 笔记对象
   * @param {string} text - 评论内容
   * @param {number} customNumber - 自定义序号（可选）
   * @returns {number} 使用的序号
   */
  static addCaseComment(note, text, customNumber) {
    const number = customNumber || this.getNextNumberForType(note, 'Case');
    const htmlText = this.createNumberedHtmlText(text, 'case', number, note);
    note.appendMarkdownComment(htmlText);
    return number;
  }

  /**
   * 添加带序号的 Step 评论
   * @param {MNNote} note - 笔记对象
   * @param {string} text - 评论内容
   * @param {number} customNumber - 自定义序号（可选）
   * @returns {number} 使用的序号
   */
  static addStepComment(note, text, customNumber) {
    const number = customNumber || this.getNextNumberForType(note, 'Step');
    const htmlText = this.createNumberedHtmlText(text, 'step', number, note);
    note.appendMarkdownComment(htmlText);
    return number;
  }

  /**
   * 通用的添加带序号评论方法
   * @param {MNNote} note - 笔记对象
   * @param {string} text - 评论内容
   * @param {string} type - 类型（'case', 'step' 等）
   * @param {number} customNumber - 自定义序号（可选）
   * @returns {number} 使用的序号
   */
  static addNumberedComment(note, text, type, customNumber) {
    // 获取类型对应的前缀
    const numberedTypes = {
      'case': 'Case',
      'step': 'Step'
    };

    const prefix = numberedTypes[type];
    if (!prefix) {
      // 如果不是带序号的类型，使用普通方法
      note.appendMarkdownComment(this.createHtmlMarkdownText(text, type));
      return null;
    }

    const number = customNumber || this.getNextNumberForType(note, prefix);
    const htmlText = this.createNumberedHtmlText(text, type, number, note);
    note.appendMarkdownComment(htmlText);
    return number;
  }
}

if (typeof module === "object" && module.exports) module.exports = HtmlMarkdownUtils;
