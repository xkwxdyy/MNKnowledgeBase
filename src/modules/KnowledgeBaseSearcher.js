/**
 * 快速搜索器 - 基于索引的快速搜索
 */
var KnowledgeBaseSearcher = KnowledgeBaseSearcher || class KnowledgeBaseSearcher {
  constructor(indexOrManifest, incrementalIndex = null) {
    this.database = MNUtil.dbFolder;
    this.manifest = Array.isArray(indexOrManifest?.parts) ? indexOrManifest : null;
    this.index = this.manifest ? null : indexOrManifest;
    this.mode = this.manifest ? 'sharded' : this.index ? 'legacy' : 'incremental';
    this.removedIds = new Set(KnowledgeBaseIndexer.getRemovedIdsFromIncrementalIndex(incrementalIndex));
    const latestCards = new Map();
    for (const card of incrementalIndex?.cards || []) {
      const id = String(card?.id ?? '').trim();
      if (id && !this.removedIds.has(id)) latestCards.set(id, card);
    }
    this.incrementalCards = Array.from(latestCards.values());
    this.replacedIds = new Set([...this.removedIds, ...latestCards.keys()]);
  }

  static legacyCards(index) {
    if (Array.isArray(index?.cards)) return index.cards;
    return Array.isArray(index?.searchData) ? index.searchData : null;
  }

  static lastSearchTypes
  static lastSearchKeyword
  // 初始化搜索历史（最多保存5条）
  static searchHistory = []
  static maxSearchHistory = 5
  /**
   * 去除字符串中的所有空白字符，用于搜索匹配
   * @param {string} str
   * @returns {string}
   */
  static normalizeForMatch(str) {
    return (str || '').replace(/\s+/g, '');
  }

  /**
   * 判断在允许忽略空白差异时，基准文本是否包含目标词
   * @param {string} base - 已转为小写的原始文本
   * @param {string} normalizedBase - 去除空白后的文本
   * @param {string} term - 待匹配的关键词
   * @returns {boolean}
   */
  static includesWithNormalized(base, normalizedBase, term) {
    if (!term) return false;
    if (base.includes(term)) {
      return true;
    }

    const normalizedTerm = this.normalizeForMatch(term);
    return normalizedTerm.length > 0 && normalizedBase.includes(normalizedTerm);
  }

  /**
   * 判断某个字段是否包含目标词，会自动处理大小写和空白
   * @param {string} field
   * @param {string} term
   * @returns {boolean}
   */
  static fieldIncludes(field, term) {
    if (!field) return false;
    const lowerField = field.toLowerCase();
    return this.includesWithNormalized(lowerField, this.normalizeForMatch(lowerField), term);
  }
  
  /**
   * 从文件加载索引并创建搜索器
   */
  static async loadFromFile(filename = "kb-search-index.json") {
    // 加载增量索引
    const incrementalIndex = KnowledgeBaseIndexer.loadIncrementalIndex();
    if (incrementalIndex?.cards?.length > 0) {
      KnowledgeBaseUtils.emitRuntimeLog('INFO', `加载增量索引：${incrementalIndex.cards.length} 张卡片`);
    }

    // 首先尝试加载新版分片索引
    const manifest = KnowledgeBaseIndexer.loadIndexManifest();
    if (Array.isArray(manifest?.parts)) {
      KnowledgeBaseUtils.emitRuntimeLog('INFO', "加载分片索引模式");
      return new KnowledgeBaseSearcher(manifest, incrementalIndex);
    }

    // 向后兼容：尝试加载旧版单文件索引
    const index = KnowledgeBaseIndexer.loadIndex(filename);
    if (this.legacyCards(index)) {
      KnowledgeBaseUtils.emitRuntimeLog('INFO', "加载单文件索引模式（旧版）");
      return new KnowledgeBaseSearcher(index, incrementalIndex);
    }

    return incrementalIndex?.cards?.length ? new KnowledgeBaseSearcher(null, incrementalIndex) : null;
  }

  /**
   * 从中间知识库索引加载搜索器
   */
  static async loadFromIntermediateKB(indexPrefix = "intermediate-kb-index", label = "中间知识库") {
    // 加载增量索引
    const incrementalIndex = IntermediateKnowledgeIndexer.loadIncrementalIndex(indexPrefix);
    if (incrementalIndex?.cards?.length > 0) {
      KnowledgeBaseUtils.emitRuntimeLog('INFO', `加载${label}增量索引：${incrementalIndex.cards.length} 张卡片`);
    }

    // 加载中间知识库的分片索引
    const manifest = IntermediateKnowledgeIndexer.loadIndexManifest(indexPrefix);
    if (Array.isArray(manifest?.parts)) {
      KnowledgeBaseUtils.emitRuntimeLog('INFO', `加载${label}分片索引`);
      return new KnowledgeBaseSearcher(manifest, incrementalIndex);
    }

    const index = KnowledgeBaseIndexer.loadIndex(indexPrefix + '.json');
    if (this.legacyCards(index)) return new KnowledgeBaseSearcher(index, incrementalIndex);
    return incrementalIndex?.cards?.length ? new KnowledgeBaseSearcher(null, incrementalIndex) : null;
  }
  
  /**
   * 解析搜索查询语法
   * @param {string} query - 用户输入的查询字符串
   * @returns {Object} 解析后的查询结构
   */
  static parseSearchQuery(query, preserveCase = false) {
    query = (query || '').toString();
    const term = value => preserveCase ? value.trim() : value.trim().toLowerCase();
    const result = {
      rawQuery: query,
      andGroups: [],    // AND 条件组
      orGroups: [],     // OR 条件组  
      excludeTerms: [], // 排除词
      exactPhrases: []  // 精确短语
    };
    
    // 1. 先提取精确匹配短语 [[xxx]]
    const exactMatches = query.match(/\[\[([^\]]+)\]\]/g) || [];
    exactMatches.forEach(match => {
      const phrase = match.replace(/\[\[|\]\]/g, '');
      result.exactPhrases.push(phrase.toLowerCase());
      // 从原查询中移除，避免重复处理
      query = query.replace(match, ' ');
    });
    
    // 2. 处理排除词 !!xxx
    const excludeMatches = query.match(/!![^\s]+/g) || [];
    excludeMatches.forEach(match => {
      result.excludeTerms.push(match.substring(2).toLowerCase());
      query = query.replace(match, ' ');
    });
    
    // 3. 处理 OR 运算 ;;
    if (query.includes(';;')) {
      result.orGroups = query.split(';;').map(term).filter(s => s);
      return result; // OR 运算优先级最低，有 OR 就不处理 AND
    }
    
    // 4. 处理 AND 运算（增强空格支持）
    const separators = ['//', 'v方根'];
    const hasSeparator = separators.some(sep => query.includes(sep));

    if (hasSeparator) {
      // 使用显式分隔符（// 或 v方根）
      const regexPattern = separators.map(sep => 
        sep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      ).join('|');
      const regex = new RegExp(regexPattern);
      
      result.andGroups = query.split(regex).map(term).filter(s => s);
    } else {
      // 智能空格分割逻辑
      if (query.includes('  ')) {
        // 有双空格或更多：用双空格及以上分割，单空格保留
        result.andGroups = query.split(/\s{2,}/).map(term).filter(s => s);
      } else if (query.includes(' ')) {
        // 只有单空格：用单空格分割
        result.andGroups = query.split(' ').map(term).filter(s => s);
      } else {
        // 没有空格：整个查询作为一个 AND 组
        const trimmed = term(query);
        if (trimmed) {
          result.andGroups = [trimmed];
        }
      }
    }
    
    return result;
  }

  /**
   * 为查询条件构建同义词扩展映射，避免逐条结果重复计算
   * @param {Object} parsedQuery
   * @returns {Map<string, Array<string>>}
   */
  static buildSynonymExpansionMap(parsedQuery) {
    const expansionMap = new Map();
    if (!parsedQuery) {
      return expansionMap;
    }

    const positive = parsedQuery.rawQuery ? this.parseSearchQuery(parsedQuery.rawQuery, true) : parsedQuery;
    const terms = [...(positive.andGroups || []), ...(positive.orGroups || [])];
    const phrases = KnowledgeBaseSynonymPhrase.aliasesByTerm([positive.andGroups || []],
      SynonymManager.getSynonymGroups(), group => SynonymManager.isContextAllowed(group, parsedQuery.rawQuery || ''));
    for (const term of new Set(terms)) {
      const key = term.toLowerCase();
      try {
        const expanded = SynonymManager.expandKeyword(term, true, {
          context: parsedQuery.rawQuery || term,
        }) || [term];
        const normalized = expanded
          .map(candidate => (candidate || '').toString().trim().toLowerCase())
          .filter(Boolean);
        for (const alias of phrases.get(term) || []) normalized.push(alias.toLowerCase());
        expansionMap.set(key, Array.from(new Set([...(expansionMap.get(key) || []), ...normalized])));
      } catch (error) {
        if (!expansionMap.has(key)) expansionMap.set(key, [key]);
      }
    }

    return expansionMap;
  }
  
  /**
   * 判断文本是否匹配查询条件
   * @param {string} searchText - 要搜索的文本
   * @param {Object} parsedQuery - 解析后的查询对象
   * @returns {boolean} 是否匹配
   */
  static matchesQuery(searchText, parsedQuery, synonymExpansionMap = null) {
    const text = (searchText || '').toLowerCase();
    const normalizedText = this.normalizeForMatch(text);
    const includesTerm = term => this.includesWithNormalized(text, normalizedText, term);
    const matchWithSynonyms = term => {
      const normalizedTerm = (term || '').toString().trim().toLowerCase();
      if (!normalizedTerm) return false;
      if (includesTerm(normalizedTerm)) {
        return true;
      }

      const cachedCandidates = synonymExpansionMap instanceof Map
        ? synonymExpansionMap.get(normalizedTerm)
        : null;

      try {
        const synonymCandidates = cachedCandidates || SynonymManager.expandKeyword(
          normalizedTerm,
          true,
          { context: parsedQuery.rawQuery || normalizedTerm },
        ) || [];
        for (const candidate of synonymCandidates) {
          if (!candidate) continue;
          const candidateLower = candidate.toLowerCase();
          if (candidateLower === normalizedTerm) continue;
          if (includesTerm(candidateLower)) {
            return true;
          }
        }
      } catch (error) {
        KnowledgeBaseUtils.emitRuntimeLog('ERROR', `同义词匹配失败: ${error.message}`);
      }
      return false;
    };

    // 1. 检查排除词
    for (const excludeTerm of parsedQuery.excludeTerms) {
      if (includesTerm(excludeTerm)) {
        return false; // 包含排除词，不匹配
      }
    }

    // 2. 检查精确短语
    for (const phrase of parsedQuery.exactPhrases) {
      if (!includesTerm(phrase)) {
        return false; // 缺少必需的精确短语
      }
    }

    // 3. 检查 OR 条件
    if (parsedQuery.orGroups.length > 0) {
      return parsedQuery.orGroups.some(term => matchWithSynonyms(term));
    }

    // 4. 检查 AND 条件（默认）
    if (parsedQuery.andGroups.length > 0) {
      return parsedQuery.andGroups.every(group => matchWithSynonyms(group));
    }

    return parsedQuery.exactPhrases.length > 0; // 只有精确短语时，已经在步骤2检查过
  }
  
  /**
   * 在索引中搜索
   * @param {string} keyword - 搜索关键词
   * @param {Object} options - 搜索选项
   * @param {Array<string>} options.types - 限定卡片类型
   * @param {Array<string>} options.classificationSubtypes - 限定归类卡片的细分类型
   * @param {number} options.limit - 结果数量限制
   * @returns {Promise<Array>} 搜索结果数组
   */
  async search(keyword, options = {}) {
    const { types, classificationSubtypes, limit = 100 } = options;
    const normalizedKeyword = (keyword || '').toString().trim();
    const internalLimit = Math.max(limit, 150);
    let results = [];

    try {
      if (this.database !== MNUtil.dbFolder) throw new Error("数据库已切换，请重新搜索");
      if (!normalizedKeyword) {
        return [];
      }

      // 解析搜索查询
      const parsedQuery = KnowledgeBaseSearcher.parseSearchQuery(normalizedKeyword);
      const synonymExpansionMap = KnowledgeBaseSearcher.buildSynonymExpansionMap(parsedQuery);
      
      // 如果解析后没有任何有效条件，返回空
      if (parsedQuery.andGroups.length === 0 && 
          parsedQuery.orGroups.length === 0 && 
          parsedQuery.exactPhrases.length === 0) {
        return [];
      }
      
      // 获取用户输入的关键词（用于排除词检查）
      const userKeywords = normalizedKeyword.split(/\s+/).filter(k => k.length > 0);
      
      // 获取激活的排除词信息
      const exclusionInfo = KnowledgeBaseTemplate.getActiveExclusions(userKeywords);
      const hasActiveExclusions = exclusionInfo.groups.length > 0;
      
      if (hasActiveExclusions) {
        KnowledgeBaseUtils.emitRuntimeLog('INFO', `激活的排除词组: ${exclusionInfo.groups.map(g => g.name).join(", ")}`);
      }
      
      // 根据模式选择搜索方式
      if (this.mode === 'sharded') {
        const parts = Array.isArray(this.manifest?.parts) ? this.manifest.parts : [];
        const totalParts = this.manifest?.metadata?.totalParts || parts.length;
        const hudStep = totalParts > 12 ? Math.max(1, Math.floor(totalParts / 8)) : 1;

        // 分片模式：逐个加载分片进行搜索
        for (const partInfo of parts) {
          const currentPart = partInfo.partNumber || 1;

          // 显示搜索进度
          if (currentPart === 1 || currentPart === totalParts || currentPart % hudStep === 0) {
            MNUtil.showHUD(`正在搜索第 ${currentPart}/${totalParts} 部分`);
          }
          
          // 加载分片
          const part = KnowledgeBaseIndexer.loadIndexPart(partInfo.filename);
          KnowledgeBaseIndexer.checkSearchPart(part, partInfo);
          
          // 在当前分片中搜索
          const partResults = this.searchInData(part.data, parsedQuery, {
            skipIds: this.replacedIds,
            types,
            classificationSubtypes,
            limit: internalLimit,
            exclusionInfo,
            hasActiveExclusions,
            synonymExpansionMap,
          });

          results = this.mergeSearchResults(results, partResults, internalLimit);
          
          // 让出控制权给 UI（避免卡死）
          await MNUtil.delay(0.005);
          if (this.database !== MNUtil.dbFolder) throw new Error("数据库已切换，请重新搜索");
        }
      } else if (this.mode === 'legacy') {
        // 旧版模式：直接搜索单文件索引
        results = this.searchInData(KnowledgeBaseSearcher.legacyCards(this.index) || [], parsedQuery, {
          skipIds: this.replacedIds,
          types,
          classificationSubtypes,
          limit: internalLimit,
          exclusionInfo,
          hasActiveExclusions,
          synonymExpansionMap,
        });
      }

      if (this.incrementalCards.length) {
        const incrementalResults = this.searchInData(this.incrementalCards, parsedQuery, {
          types,
          classificationSubtypes,
          limit: internalLimit,
          exclusionInfo,
          hasActiveExclusions,
          synonymExpansionMap,
        });

        results = this.mergeSearchResults(results, incrementalResults, internalLimit);
      }

    } catch (error) {
      MNUtil.showHUD("搜索失败：" + error.message);
      MNLog.error(error, "KnowledgeBaseSearcher: search");
      return [];
    }

    results.sort((a, b) => (b.score || 0) - (a.score || 0));

    return results.slice(0, limit);
  }

  /**
   * 合并并去重搜索结果（按 id 保留最高分）
   * @param {Array<Object>} baseResults
   * @param {Array<Object>} extraResults
   * @param {number} maxSize
   * @returns {Array<Object>}
   */
  mergeSearchResults(baseResults = [], extraResults = [], maxSize = 0) {
    const mergedMap = new Map();

    const addResult = (result) => {
      if (!result || !result.id) {
        return;
      }
      const key = String(result.id);
      const existing = mergedMap.get(key);
      if (!existing || (result.score || 0) > (existing.score || 0)) {
        mergedMap.set(key, result);
      }
    };

    if (Array.isArray(baseResults)) {
      baseResults.forEach(addResult);
    }
    if (Array.isArray(extraResults)) {
      extraResults.forEach(addResult);
    }

    let merged = Array.from(mergedMap.values());
    merged.sort((a, b) => (b.score || 0) - (a.score || 0));

    if (maxSize > 0 && merged.length > maxSize) {
      merged = merged.slice(0, maxSize);
    }

    return merged;
  }
  
  /**
   * 在数据集中搜索（内部方法）
   * @private
   */
  searchInData(searchData, parsedQuery, options) {
    const { types, classificationSubtypes, limit, exclusionInfo, hasActiveExclusions, synonymExpansionMap } = options;
    const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 100;
    let results = [];
    
    try {
      // 遍历数据进行搜索
      for (const entry of searchData) {
        if (!entry || options.skipIds?.has(String(entry.id).trim())) continue;
        // 类型过滤
        if (types && types.length > 0 && !types.includes(entry.type)) {
          continue;
        }
        
        // 归类细分类型过滤
        if (classificationSubtypes && classificationSubtypes.length > 0) {
          if (entry.type === "归类" && !classificationSubtypes.includes(entry.classificationSubtype)) {
            continue;
          }
        }
        
        // 使用新的匹配逻辑
        if (entry.searchText && KnowledgeBaseSearcher.matchesQuery(entry.searchText, parsedQuery, synonymExpansionMap)) {
          // 检查排除词（使用预处理的排除信息）
          let shouldExclude = false;
          
          if (hasActiveExclusions && entry.excludedGroups && entry.excludedGroups.length > 0) {
            // 检查卡片的排除组是否与激活的排除组匹配
            for (const activeGroup of exclusionInfo.groups) {
              for (const cardGroup of entry.excludedGroups) {
                if (cardGroup.groupId === activeGroup.id) {
                  // 检查触发词是否在受影响的触发词列表中
                  const hasAffectedTrigger = activeGroup.triggerWords.some(trigger => 
                    cardGroup.affectedTriggers.includes(trigger)
                  );
                  
                  if (hasAffectedTrigger) {
                    shouldExclude = true;
                    KnowledgeBaseUtils.emitRuntimeLog('INFO', `排除卡片 "${entry.title}": 匹配排除组 "${cardGroup.groupName}"`);
                    break;
                  }
                }
              }
              if (shouldExclude) break;
            }
          }
          
          // 如果不应该排除，则添加到结果
          if (!shouldExclude) {
            // 为了评分，需要传递完整的 entry 对象
            const score = this.calculateScoreWithParsedQuery(parsedQuery, entry);
            
            results.push({
              id: entry.id,
              type: entry.type,
              classificationSubtype: entry.classificationSubtype,
              title: entry.title,
              parentId: entry.parentId,  // 包含父ID
              prefix: entry.prefix,       // 包含前缀（用作路径显示）
              content: entry.content,     // 归类卡片的内容
              titleLinkWords: entry.titleLinkWords, // 用于评分
              keywords: entry.keywords,   // 用于评分
              score: score
            });
            if (results.length >= safeLimit * 2) results = this.mergeSearchResults([], results, safeLimit);
          }
        }
      }
      
      // 按相关性排序
      return this.mergeSearchResults([], results, safeLimit);
      
    } catch (error) {
      MNLog.error(error, "KnowledgeBaseSearcher: searchInData");
    }
    
    return [];
  }
  
  /**
   * 计算匹配分数（旧版本，保留兼容性）
   * @private
   */
  calculateScore(keyword, entry) {
    let score = 0;
    const keywordLower = (keyword || '').toLowerCase();
    const normalizedKeyword = KnowledgeBaseSearcher.normalizeForMatch(keywordLower);
    const searchTextLower = (entry.searchText || '').toLowerCase();
    const normalizedSearchText = KnowledgeBaseSearcher.normalizeForMatch(searchTextLower);

    // 完全匹配得分最高
    if (
      searchTextLower === keywordLower ||
      (normalizedKeyword.length > 0 && normalizedSearchText === normalizedKeyword)
    ) {
      score += 100;
    }

    // 在标题链接词中匹配
    if (KnowledgeBaseSearcher.fieldIncludes(entry.titleLinkWords, keywordLower)) {
      score += 50;
    }

    // 在关键词字段中匹配
    if (KnowledgeBaseSearcher.fieldIncludes(entry.keywords, keywordLower)) {
      score += 30;
    }

    // 在前缀内容中匹配
    if (KnowledgeBaseSearcher.fieldIncludes(entry.prefix, keywordLower)) {
      score += 20;
    }

    // 基础匹配分
    if (KnowledgeBaseSearcher.includesWithNormalized(searchTextLower, normalizedSearchText, keywordLower)) {
      score += 10;
    }

    return score;
  }
  
  /**
   * 使用解析后的查询计算匹配分数
   * @param {Object} parsedQuery - 解析后的查询对象
   * @param {Object} entry - 索引条目
   * @returns {number} 匹配分数
   */
  calculateScoreWithParsedQuery(parsedQuery, entry) {
    let score = 0;
    const searchText = (entry.searchText || '').toLowerCase();
    const normalizedSearchText = KnowledgeBaseSearcher.normalizeForMatch(searchText);
    const titleLinkWords = (entry.titleLinkWords || '').toLowerCase();
    const normalizedTitleLinkWords = KnowledgeBaseSearcher.normalizeForMatch(titleLinkWords);
    const prefix = (entry.prefix || '').toLowerCase();
    const normalizedPrefix = KnowledgeBaseSearcher.normalizeForMatch(prefix);
    const keywords = (entry.keywords || '').toLowerCase();
    const normalizedKeywords = KnowledgeBaseSearcher.normalizeForMatch(keywords);

    const includesInSearch = term => KnowledgeBaseSearcher.includesWithNormalized(searchText, normalizedSearchText, term);
    const includesInTitleLink = term => KnowledgeBaseSearcher.includesWithNormalized(titleLinkWords, normalizedTitleLinkWords, term);
    const includesInPrefix = term => KnowledgeBaseSearcher.includesWithNormalized(prefix, normalizedPrefix, term);
    const includesInKeywords = term => KnowledgeBaseSearcher.includesWithNormalized(keywords, normalizedKeywords, term);

    // 1. 精确短语匹配得分最高（每个短语100分）
    parsedQuery.exactPhrases.forEach(phrase => {
      if (includesInSearch(phrase)) {
        score += 100;
      }
      // 额外加分：如果精确短语出现在标题链接词中
      if (includesInTitleLink(phrase)) {
        score += 50;
      }
    });

    // 2. AND 组匹配（每个词独立评分）
    parsedQuery.andGroups.forEach(group => {
      const groupLower = group.toLowerCase();
      
      // 在标题链接词中匹配
      if (includesInTitleLink(groupLower)) {
        score += 50;
      }
      
      // 在前缀内容中匹配
      if (includesInPrefix(groupLower)) {
        score += 30;
      }
      
      // 在关键词字段中匹配
      if (includesInKeywords(groupLower)) {
        score += 20;
      }
      
      // 基础匹配分
      if (includesInSearch(groupLower)) {
        score += 10;
      }
    });

    // 3. OR 组匹配（匹配的越多分数越高）
    if (parsedQuery.orGroups.length > 0) {
      const matchedOrTerms = parsedQuery.orGroups.filter(term => includesInSearch(term));
      score += matchedOrTerms.length * 25; // 每个匹配的 OR 词加 25 分
    }
    
    // 4. 排除词惩罚（理论上不应该到这里，因为已经被过滤了）
    // 这里不需要处理，matchesQuery 已经过滤了
    
    // 5. 额外加分：如果多个条件都满足
    const totalConditions = parsedQuery.exactPhrases.length + 
                          parsedQuery.andGroups.length + 
                          parsedQuery.orGroups.length;
    if (totalConditions > 1) {
      score += totalConditions * 5; // 多条件奖励
    }
    
    return score;
  }
  
  /**
   * 获取搜索结果的详细信息
   * @param {Array} searchResults - search方法返回的结果
   * @returns {Array<MNNote>} 卡片对象数组
   */
  getDetailedResults(searchResults) {
    const notes = [];
    
    searchResults.forEach(result => {
      const note = MNNote.new(result.id);
      if (note) {
        // 附加搜索相关信息
        note._searchScore = result.score;
        note._searchType = result.type;
        notes.push(note);
      }
    });
    
    return notes;
  }

  static async showSearchResults(results, searcher, searchOptions = {}, focusMode = true, defaultHandle = true) {
    try {
      // 构建结果选项
      const options = results.map((result, index) => {
        const typeLabel = result.classificationSubtype 
          ? `[${result.type}-${result.classificationSubtype}]`
          : `[${result.type}-${result.prefix}]`;
        
        // 获取显示的标题（优先用简短形式）
        let displayTitle = result.classificationSubtype 
          ? `${result.content}`
          : ``;
        
        // 截取标题避免过长
        if (displayTitle.length > 40) {
          displayTitle = displayTitle.substring(0, 40) + "...";
        }

        if (!result.classificationSubtype){
          displayTitle = displayTitle + result.titleLinkWords
        }
        
        return `${index + 1}. ${typeLabel} ${displayTitle}`;
      });
      
      // 添加返回和分享选项
      // options.unshift("🔙 返回搜索");
      
      // 显示结果列表
      let selectResult = await MNUtil.userSelect(
        `搜索结果 (${results.length} 个)`,
        "选择要查看的卡片：",
        options,
      );

      if (selectResult === 0) {
        // 返回搜索，保留之前的配置
        const config = {
          defaultTypes: searchOptions.types,
          enableTypeSelection: searchOptions.config ? searchOptions.config.enableTypeSelection : true
        };
        this.showSearchDialog(searcher, config, focusMode, defaultHandle);
      } else if (selectResult > 0) {
        const selectedResult = results[selectResult - 1];
        const note = MNNote.new(selectedResult.id);
        if (note) {
          // 调用新的统一处理方法
          const enhancedOptions = Object.assign({}, searchOptions, {
            results: results,
            searcher: searcher,
            focusMode: focusMode,
            isFromHistory: searchOptions.isFromHistory
          });
          if (defaultHandle) {
            this.handleSelectedCard(note, selectedResult, enhancedOptions);
          } else {
            return note;
          }
        }
      }
      
    } catch (error) {
      MNUtil.showHUD("显示结果失败：" + error.message);
      MNLog.error(error, "MNKnowledgeBase: showSearchResults");
    }
  }


  /**
   * 处理选中的卡片，显示操作菜单
   */
  static async handleSelectedCard(note, searchResult, searchOptions = {}) {
    try {
      if (!note) {
        MNUtil.showHUD("❌ 无效的卡片");
        return;
      }

      // 构建操作菜单选项
      const menuOptions = [
        "📋 复制 Markdown 链接",
        "📋 复制卡片 URL",
        "🗺️ 在脑图中定位",
        "🪟 在浮窗中定位",
        "📌 Pin 到位置",
        "🔗 合并剪贴板卡片到摘录区",
        "🔙 返回搜索结果"
      ];

      const actionChoice = await MNUtil.userSelect(
        "选择操作",
        `卡片: ${searchResult ? searchResult.title : note.noteTitle}`,
        menuOptions
      );

      switch(actionChoice) {
        case 0: // 取消
          // 返回搜索结果列表
          if (searchOptions.results && searchOptions.searcher) {
            KnowledgeBaseSearcher.showSearchResults(searchOptions.results, searchOptions.searcher, searchOptions);
          }
          break;
          
        case 1: // 复制 Markdown 链接
          KnowledgeBaseTemplate.copyMarkdownLinkWithQuickPhrases(note);
          break;
        case 2:
          MNUtil.copy(note.noteURL);
          MNUtil.showHUD("已复制" + note.noteURL, 1);
          break;
        case 3: // 在脑图中定位
          if (MNUtil.mindmapView) {
            note.focusInMindMap();
          } else {
            MNUtil.showHUD("当前不在脑图视图");
          }
          break;
          
        case 4: // 在浮窗中定位
          if (MNUtil.mindmapView) {
            note.focusInFloatMindMap();
          } else {
            MNUtil.showHUD("当前不在脑图视图");
          }
          break;
          
        case 5: // Pin 到位置
          // 显示位置选择子菜单
          const pinOptions = [
            "📍 Midway Top",
            "📍 Midway Bottom",
            "📍 Focus Top",
            "📍 Focus Bottom",
            "🔙 返回"
          ];

          const pinChoice = await MNUtil.userSelect(
            "选择 Pin 位置",
            "选择要 Pin 到的位置：",
            pinOptions
          );

          if (pinChoice > 0 && pinChoice <= 4) {
            const sections = ["midway", "midway", "focus", "focus"];
            const positions = ["top", "bottom", "top", "bottom"];
            const section = sections[pinChoice - 1];
            const position = positions[pinChoice - 1];

            // 发送广播消息给 mnpinner
            MNUtil.postNotification("AddonBroadcast", {
              message: `mnpinner?action=pin&id=${encodeURIComponent(note.noteId)}&section=${section}&position=${position}`
            });

            MNUtil.showHUD(`✅ 已发送 Pin 请求到 ${section} ${position}`);
          } else if (pinChoice === 5) {
            // 返回主菜单
            this.handleSelectedCard(note, searchResult, searchOptions);
          }
          break;

        case 6: // 合并剪贴板卡片到摘录区
          try {
            // 获取剪贴板内容
            const clipboardContent = MNUtil.clipboardText;
            if (!clipboardContent) {
              MNUtil.showHUD("❌ 剪贴板为空");
              return;
            }

            // 尝试解析为 MarginNote 卡片
            let clipboardNote = null;

            // 检查是否为 MarginNote URL
            if (clipboardContent.includes("marginnote")) {
              clipboardNote = MNNote.new(clipboardContent);
            } else if (clipboardContent.match(/^[A-F0-9]{8}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{12}$/i)) {
              // 检查是否为 UUID 格式的 noteId
              clipboardNote = MNNote.new(clipboardContent);
            }

            if (!clipboardNote) {
              MNUtil.showHUD("❌ 剪贴板内容不是有效的卡片 ID 或 URL");
              return;
            }

            // 执行合并操作
            MNUtil.undoGrouping(() => {
              // 合并到选中卡片
              clipboardNote.mergeInto(note);

              // 自动移动到摘录区
              KnowledgeBaseTemplate.autoMoveNewContentToField(note, "摘录");
            });

            MNUtil.showHUD("✅ 已合并剪贴板卡片到摘录区");
          } catch (error) {
            MNUtil.showHUD("❌ 合并失败：" + error.message);
            MNLog.error(error, "MNKnowledgeBase: mergeClipboardCard");
          }
          break;

        case 7: // 返回搜索结果
          if (searchOptions.results && searchOptions.searcher) {
            KnowledgeBaseSearcher.showSearchResults(searchOptions.results, searchOptions.searcher, searchOptions);
          }
          break;
      }
      
    } catch (error) {
      MNUtil.showHUD("操作失败：" + error.message);
      MNLog.error(error, "MNKnowledgeBase: handleSelectedCard");
    }
  }

  static async showSearchDialog(searcher, config = {}, focusMode, defaultHandle = true) {
    try {
      // 默认配置
      const defaultConfig = {
        enableTypeSelection: true,      // 是否允许选择类型
        defaultTypes: null,              // 默认搜索类型（null表示全部）
        showAdvancedOptions: false,     // 是否显示高级选项
        presetKey: null                  // 预设键名
      };
      
      const searchConfig = Object.assign({}, defaultConfig, config);
      
      // 步骤1：类型选择（如果启用）
      let selectedTypes = searchConfig.defaultTypes;
      if (searchConfig.enableTypeSelection && !selectedTypes) {
        selectedTypes = await this.selectSearchTypes();
        if (selectedTypes === "cancel") return; // 用户取消
      }
      
      // 步骤2：获取搜索模式配置
      const searchModeConfig = KnowledgeBaseTemplate.getSearchConfig();
      const modeNames = {
        exact: "精确",
        synonym: "同义词",
        exclude: "排除词",
        full: "完整"
      };
      const modeText = modeNames[searchModeConfig.mode] || "精确";
      
      // 步骤3：构建标题信息
      let typeInfo = "(全部类型)";
      if (searchConfig.presetKey) {
        const preset = SearchConfig.typePresets[searchConfig.presetKey];
        typeInfo = preset ? `${preset.icon} ${preset.name}` : `(${selectedTypes.length}种类型)`;
      } else if (selectedTypes) {
        typeInfo = `(${selectedTypes.length}种类型)`;
      }
      
      // 步骤4：关键词输入
      let userInput = await MNUtil.userInput(
        `快速搜索 ${typeInfo} [${modeText}模式]`,
        "请输入搜索关键词：",
        ["取消", "搜索"]
      );
      
      if (userInput.button === 1) {
        let keyword = userInput.input.trim();
        if (!keyword) return;
        
        // 步骤5：根据配置扩展查询词
        let expandedKeyword = keyword;
        if (searchModeConfig.useSynonyms) {
          expandedKeyword = KnowledgeBaseIndexer.expandSearchQuery(keyword, true);
          KnowledgeBaseUtils.emitRuntimeLog('INFO', `扩展后的查询: ${expandedKeyword}`);
        }
        
        // 步骤6：执行搜索
        return this.performFastSearch(searcher, expandedKeyword, {
          types: selectedTypes,
          config: searchConfig,
          searchModeConfig: searchModeConfig,
          originalKeyword: keyword
        }, focusMode, defaultHandle);
      }
    } catch (error) {
      MNUtil.showHUD("搜索对话框错误：" + error.message);
      MNLog.error(error, "MNKnowledgeBase: showSearchDialog");
    }
  }

  /**
   * 选择搜索类型
   */
  static async selectSearchTypes() {
    try {
      const options = SearchConfig.getSearchTypeOptions();
      const displayOptions = options.map(opt => opt.name);
      displayOptions.push("⚙️ 自定义选择...");
      
      const choice = await MNUtil.userSelect(
        "选择搜索范围",
        "请选择要搜索的卡片类型：",
        displayOptions
      );
      
      if (choice === 0) return "cancel";
      
      if (choice < options.length + 1) {
        // 选择了预设
        return options[choice - 1].types;
      } else {
        // 自定义选择
        return await this.selectCustomTypes();
      }
    } catch (error) {
      MNLog.error(error, "MNKnowledgeBase: selectSearchTypes");
      return null; // 返回null表示搜索全部
    }
  }

    /**
   * 自定义类型选择
   */
  static async selectCustomTypes() {
    const allTypes = [
      "定义", "命题", "例子", "反例", "归类", "思想方法", "问题", "思路", "总结",
      ...Array.from(KnowledgeBaseTemplate.getReadingClassificationTypes()),
    ];
    const selectedTypes = [];
    
    // 使用多次单选来模拟多选
    for (let type of allTypes) {
      const choice = await MNUtil.userSelect(
        "自定义类型选择",
        `是否包含"${type}"类型？\n已选择：${selectedTypes.join(", ") || "无"}`,
        ["跳过", "选择", "完成选择"]
      );

      if (choice === 0 || choice === 3)  return;
      
      if (choice === 2) {
        selectedTypes.push(type);
      } else if (choice === 1) {
        break; 
      } 
    }
    
    return selectedTypes.length > 0 ? selectedTypes : null;
  }

  /**
   * 执行快速搜索（增强版）
   */
  static async performFastSearch(searcher, keyword, options = {}, focusMode = true, defaultHandle = true) {
    try {
      // 构建搜索参数
      const searchOptions = {
        limit: 50,
        types: options.types || null
      };
      
      // 记录搜索历史（使用原始关键词）
      this.lastSearchKeyword = options.originalKeyword || keyword;
      this.lastSearchTypes = options.types;
      
      // 执行搜索
      let results = await searcher.search(keyword, searchOptions);
      
      // 根据配置应用排除词过滤
      if (options.searchModeConfig && options.searchModeConfig.useExclusion) {
        const beforeCount = results.length;
        results = KnowledgeBaseIndexer.filterSearchResults(results, true);
        const afterCount = results.length;
        if (beforeCount > afterCount) {
          KnowledgeBaseUtils.emitRuntimeLog('INFO', `排除词过滤: ${beforeCount} → ${afterCount} 个结果`);
        }
      }
      
      if (results.length === 0) {
        const typeInfo = options.types ? `(${options.types.join(", ")})` : "(全部类型)";
        const originalKeyword = options.originalKeyword || keyword;
        MNUtil.showHUD(`未找到匹配 "${originalKeyword}" 的卡片 ${typeInfo}`);
        return;
      }
      
      // 保存搜索历史（根据 focusMode 确定模式名称）
      let modeName = "脑图定位";
      if (focusMode === false) {
        modeName = "浮窗定位";
      } else if (focusMode === 'markdown') {
        modeName = "复制链接";
      }
      
      const historyEntry = {
        keyword: options.originalKeyword || keyword,
        types: options.types || null,
        results: results.slice(0, 50), // 只保存前50条结果
        timestamp: Date.now(),
        mode: modeName,
        searchModeConfig: options.searchModeConfig || {}
      };
      
      // 添加到历史记录开头
      this.searchHistory.unshift(historyEntry);
      
      // 限制历史记录数量
      if (this.searchHistory.length > this.maxSearchHistory) {
        this.searchHistory = this.searchHistory.slice(0, this.maxSearchHistory);
      }
      
      // 显示搜索结果
      return this.showSearchResults(results, searcher, options, focusMode, defaultHandle);
      
    } catch (error) {
      MNUtil.showHUD("搜索执行失败：" + error.message);
      MNLog.error(error, "MNKnowledgeBase: performFastSearch");
    }
  }
}

if (typeof module === "object" && module.exports) module.exports = KnowledgeBaseSearcher;
