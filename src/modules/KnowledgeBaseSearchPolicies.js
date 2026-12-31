// ============================================
// 📋 配置数据区（集中管理所有可自定义配置）
// ============================================
/**
 * 知识库搜索配置
 * 包含类型预设、同义词组、排除词组等搜索相关配置
 */
var kbSearchConfig = kbSearchConfig || {
  /**
   * 同义词组配置（用于搜索扩展）
   * ⭐ 这是用户经常手动维护的核心配置之一
   *
   * @typedef {Object} SynonymGroup
   * @property {string[]} words - 同义词列表，组内的词会被视为等价
   * @property {boolean} [partialReplacement=false] - 是否启用部分替换模式
   *   - true: 支持字符级别的替换，如 ||x|| ↔ ‖x‖
   *   - false: 仅支持完整词匹配
   *   - 示例：{"words": ["||", "‖"], "partialReplacement": true}
   *     → 搜索 ||x|| 时会扩展为 ‖x‖，反之亦然
   *
   * @property {boolean} [patternMode=false] - 是否启用模式匹配模式
   *   - true: 支持 {{}} 占位符，可以匹配任意内容
   *   - false: 普通同义词匹配
   *   - 示例：{"words": ["稠{{}}集", "稠密{{}}集"], "patternMode": true}
   *     → "稠开集" 会扩展为 "稠密开集"
   *
   * @property {boolean} [caseSensitive=false] - 是否大小写敏感
   *   - true: 严格区分大小写
   *   - false: 忽略大小写
   *   - 示例：{"words": ["Span", "span"], "caseSensitive": true}
   *     → "Span" 和 "span" 会被视为不同的词
   *
   * @property {string[]} [contextTriggers] - 上下文触发词
   *   - 仅在标题包含这些触发词时才启用该同义词组
   *   - 用于避免误匹配（如"正交"和"正交集"）
   *   - 示例：{"words": ["元素", "向量"], "contextTriggers": ["内积空间", "Hilbert 空间"]}
   *     → 只在标题包含"内积空间"或"Hilbert 空间"时才将"元素"和"向量"视为同义词
   *
   * @property {string} [contextMode="any"] - 上下文匹配模式
   *   - "any": 满足任意一个触发词即可
   *   - "all": 需要满足所有触发词
   *
   * @property {string} [id] - 同义词组的唯一标识符（可选，用于调试和管理）
   * @property {boolean} [enabled=true] - 是否启用该同义词组（可选，默认启用）
   *
   * @example
   * // 基础同义词组（完整词匹配）
   * {"words": ["两两不同", "两两不等", "互不相等"]}
   *
   * @example
   * // 部分替换模式（字符级别替换）
   * {"words": ["||", "‖"], "partialReplacement": true}
   * // 搜索 "||f(x)||" 时会自动扩展为 "‖f(x)‖"
   *
   * @example
   * // 模式匹配模式（占位符替换）
   * {"words": ["一列{{}}的并", "{{}}的可列并"], "patternMode": true}
   * // "一列开集的并" 会扩展为 "开集的可列并"
   *
   * @example
   * // 上下文敏感的同义词
   * {
   *   "words": ["元素", "向量"],
   *   "partialReplacement": true,
   *   "caseSensitive": true,
   *   "contextTriggers": ["内积空间", "Hilbert 空间"],
   *   "contextMode": "any"
   * }
   * 
   * {
      "words": ["",""],
    },
   */
  synonymGroups: [
    {
      "words": ["含幺","单位"],
    },
    {
      "words": ["闭凸包","凸包的闭包", "凸组合的闭包"],
    },
    {
      "words": ["凸{{}}集", "{{}}凸集"],
      "patternMode": true
    },
    {
      "words": ["属于{{}}内部", "是{{}}内点"],
      "patternMode": true
    },
    {
      "words": ["为", "是"],
      "partialReplacement": true,
    },
    {
      "words": ["两两不同", "两两不等", "互不相等", "各不相同", "各不相等", "互异", "两两不一样"],
      "partialReplacement":  false,
    },
    {
      "words": ["||", "‖"],
      "partialReplacement": true,
    },
    {
      "words": ["表示为", "表示成", "写成", "写为"],
      "partialReplacement": false,
    },
    {
      "words": ["扩张", "延拓"],
      "partialReplacement": false,
    },
    {
      "words": ["线性闭包", "闭线性扩张", "闭线性张成", "span 闭包"],
      "partialReplacement": false,
    },
    {
      "words": ["复可测函数", "可测复函数"],
      "partialReplacement": false,
    },
    {
      "words": ["实可测函数", "可测实函数"],
      "partialReplacement": false,
    },
    {
      "words": ["像空间", "值域"],
      "partialReplacement": false,
    },
    {
      "words": ["是全空间", "等于全空间"],
      "partialReplacement": false,
    },
    {
      "words": ["自己", "自身"],
      "partialReplacement": false,
    },
    {
      "words": ["并", "并上", "并集"],
      "partialReplacement": false,
    },
    {
      "words": ["交", "交上", "交集"],
      "partialReplacement": false,
    },
    {
      "words": ["一列{{}}的并", "{{}}的可列并"],
      "partialReplacement": false,
      "patternMode": true
    },
    {
      "words": ["稠{{}}集", "稠密{{}}集","{{}}稠集","{{}}稠密集"],
      "partialReplacement": false,
      "patternMode": true
    },
    {
      "words": ["不相交", "交集为空", "互不相交", "交为空", "交集为零", "交集为空集"],
      "partialReplacement": false,
    },
    {
      "words": ["[ab]", "[a,b]", "[a, b]"],
      "partialReplacement": false,
    },
    {
      "words": ["[01]", "[0,1]", "[0, 1]"],
      "partialReplacement": false,
    },
    {
      "words": ["第二纲空间", "第二纲的空间"],
      "partialReplacement": false,
    },
    {
      "words": ["第一纲空间", "第一纲的空间"],
      "partialReplacement": false,
    },
    {
      "words": ["子开集", "开子集"],
      "partialReplacement": false,
    },
    {
      "words": ["子闭集", "闭子集"],
      "partialReplacement": false,
    },
    {
      "words": ["子开球", "开子球"],
      "partialReplacement": false,
    },
    {
      "words": ["子闭球", "闭子球"],
      "partialReplacement": false,
    },
    {
      "words": ["存在内点","包含内点","有内点", "内部非空"],
    },
    {
      "words": ["无{{}}", "没有{{}}"],
      "partialReplacement": false,
      "patternMode": true
    },
    {
      "words": ["闭包点", "接触点", "粘着点"],
      "partialReplacement": true,
    },
    {
      "words": ["不是{{}}", "非{{}}"],
      "partialReplacement": true,
      "patternMode": true
    },
    { "id": "group_1754759704820", "words": ["⇔", "等价", "等价刻画", "等价条件", "当且仅当", "等价于"] },
    { "id": "group_1754814563774", "words": ["依范数收敛", "按范数收敛"] },
    { "id": "group_1754911082498", "words": ["𝕋", "单位圆周"] },
    { "id": "group_1754913614715", "words": ["严格正", "严格非负"] },
    { "id": "group_1754913687682", "words": ["为零", "为0", "等于零", "等于0", "=0", "为 0", "等于 0"], "partialReplacement": true },
    { "id": "group_1754918691589", "words": ["非零", "不是零", "不等于零", "≠0", "≠ 0", "非0", "非 0", "不是0", "不是 0", "不等于0", "不等于 0", "0≠", "0 ≠"] },
    { "id": "group_1754967275234", "words": ["傅立叶", "傅里叶", "Fourier", "fourier"], "partialReplacement": true },
    { "id": "group_1754968276839", "words": ["⊂", "⊆", "子集", "包含于", "包含在"], "partialReplacement": true },
    { "id": "group_1754968768370", "words": ["实数", "实数域", "实情形"] },
    { "id": "group_1754979122102", "words": ["径向极限", "边界值函数", "边界函数"] },
    { "id": "group_1755230758417", "words": ["有限", "<∞", "小于无穷", "小于∞"] },
    { "id": "group_1755231235279", "words": ["比较判别法", "比值判别法"] },
    { "id": "group_1755313248014", "words": ["-∞<", "大于负无穷", ">-∞"] },
    { "id": "group_1755328808715", "words": ["为1", "等于1", "=1", "= 1", "为 1", "等于 1"] },
    { "id": "group_1755330305335", "words": ["柯西", "Cauchy", "cauchy"], "partialReplacement": true },
    { "id": "group_1755333690290", "words": ["Blaschke 积", "Blaschke 乘积"] },
    { "id": "group_1755568637659", "words": ["对数", "log", "ln"], "partialReplacement": true },
    { "id": "group_1755574929841", "words": ["小于等于", "不超过", "≤"] },
    { "id": "group_1755837688967", "words": ["Laplace", "Laplacian", "拉普拉斯"], "partialReplacement": true },
    { "id": "group_1755838481600", "words": ["开右半平面", "ℂ₊", "ℍ₊"], "partialReplacement": true },
    { "id": "group_1755867678146", "words": ["<0", "小于零", "小于 0", "< 0", "小于0"] },
    { "id": "group_1755871359287", "words": ["几乎处处", "a.e."] },
    { "id": "group_1755871688608", "words": ["等于", "相等", "相同", "一致", "一样", "就是", "同一个"] },
    { "id": "group_1756092698001", "words": ["非零复同态", "非零可乘线性泛函"] },
    { "id": "group_1756108949936", "words": ["映射为", "被映成", "被映为", "映为", "映成", "映到"] },
    { "id": "group_1756109335070", "words": ["→0", "趋于零", "趋于 0", "趋于0", "收敛到0", "收敛到零", "收敛到 0", "到零", "到0", "到 0"], "partialReplacement": true },
    { "id": "group_1756111643605", "words": ["化归为", "化归到", "归结为", "归结到", "化归成", "归结成"] },
    { "id": "group_1756113664796", "words": ["弱收敛极限", "弱极限", "w极限", "w 极限"] },
    { "id": "group_1756128051903", "words": ["列紧的", "列紧集"], "partialReplacement": true },
    { "id": "group_1756182536173", "words": ["自反的", "自反空间"], "partialReplacement": true },
    { "id": "group_1756187328315", "words": ["级数展开", "级数表示"], "partialReplacement": true },
    { "id": "group_1756189859522", "words": ["非负", "大于等于零", "大于等于0", "大于等于 0"] },
    { "id": "group_1756194705074", "words": ["Bergman 核", "Bergman 再生核"] },
    { "id": "group_1756211764991", "words": ["相乘", "乘起来", "乘以", "乘积"] },
    { "id": "group_1756555538247", "words": ["弱收敛", "⇀"] },
    { "id": "group_1756630934460", "words": ["Gelfand 表示", "Gelfand 映射"], "partialReplacement": true },
    { "id": "group_1756631329614", "words": ["可数无限维", "可列无限维", "可数无穷维", "可列无穷维"] },
    { "id": "group_1756631743105", "words": ["标准正交", "规范正交"], "partialReplacement": true },
    { "id": "group_1756711035245", "words": ["Ker", "ker", "零空间", "核空间", "核"], "partialReplacement": true },
    { "id": "group_1756996762450", "words": ["正交集", "正交系"], "partialReplacement": true },
    { "id": "group_1757052040708", "words": ["正交", "垂直", "正交于", "垂直于"] },
    { "id": "group_1757055108773", "words": ["一列规范正交集", "一列标准正交集", "规范正交列", "标准正交列"] },
    { "id": "group_1757061618814", "words": ["{0}", "零向量的单点集"] },
    { "id": "group_1757077322983", "words": ["闭集", "闭子集"], "contextTriggers": ["子集"], "contextMode": "any" },
    { "id": "group_1757077335882", "words": ["开子集", "开集"], "contextTriggers": ["子集"], "contextMode": "any" },
    { "id": "group_1757077345680", "words": ["紧集", "紧子集"], "contextTriggers": ["子集"], "contextMode": "any" },
    { "id": "group_1757088664654", "words": ["元素", "向量"], "partialReplacement": true, "caseSensitive": true, "contextTriggers": ["内积空间", "Hilbert 空间", "赋范线性空间", "Banach 空间", "线性空间"], "contextMode": "any" },
    { "id": "group_1757143821142", "words": ["正交补", "^⊥"], "caseSensitive": true },
    { "id": "group_1757164613329", "words": ["至多是可数", "至多可数", "至多可列", "至多是可列"] },
    { "id": "group_1757337332491", "words": ["span", "线性扩张", "线性张成", "线性组合"] },
    { "id": "group_1757419393384", "words": ["非负整数", "∈ℕ"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1757420940564", "words": ["任意", "任取", "任意一个", "任取一个", "每个", "每一个"], "caseSensitive": true },
    { "id": "group_1757471519968", "words": ["σ 代数", "σ代数", "σ-代数", "σ-algebra", "σ algebra"], "partialReplacement": true },
    { "id": "group_1757487049845", "words": ["范数极限", "强极限"] },
    { "id": "group_1757666483247", "words": ["非空", "非空集", "不是空集", "不空", "不等于空集", "≠∅", "≠ ∅"], "caseSensitive": true },
    { "id": "group_1757673809311", "words": ["集代数", "布尔代数"], "caseSensitive": true },
    { "id": "group_1757675563901", "words": ["空集", "∅"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1757675577813", "words": ["属于", "∈", "包含"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1757755186225", "words": ["无限", "∞", "无穷"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1757755714989", "words": ["补封闭", "补集封闭", "补运算封闭", "补集运算封闭"] },
    { "id": "group_1757938639733", "words": ["T₄ 空间", "T₄ 正规空间", "满足 T₁ 和 T₄ 公理的正规空间", "满足 T₂ 和 T₄ 公理的正规空间", "满足 T₁ 和 T₄ 公理的空间", "满足 T₂ 和 T₄ 公理的空间"], "caseSensitive": true },
    { "id": "group_1758009495957", "words": ["{{}}封闭", "{{}}运算封闭"], "patternMode": true, "caseSensitive": true },
    { "id": "group_1758012441679", "words": ["单位模长", "模长等于1", "模长等于一", "模长等于 1", "模长为1", "模长为 1"], "caseSensitive": true },
    { "id": "group_1758087954345", "words": ["稀疏", "疏朗", "无处稠密"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758159036915", "words": ["复同态", "可乘线性泛函"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758188346528", "words": ["闭集", "闭子集"] },
    { "id": "group_1758286476524", "words": ["线性单射", "单射线性"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758286494590", "words": ["线性满射", "满射线性"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758287463421", "words": ["中的{{}}集", "{{}}子集"], "patternMode": true, "caseSensitive": true },
    { "id": "group_1758291189939", "words": ["中集合", "中的集合", "的子集", "中的子集"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758353425664", "words": ["TVS", "拓扑线性空间", "拓扑向量空间", "线性拓扑空间"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758370279950", "words": ["有限测度", "测度有限"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758448942673", "words": ["任意个集合", "任意多个集合", "一族集合", "集合族"], "partialReplacement": true },
    { "id": "group_1758454305523", "words": ["算子复合{{}}算子", "算子乘以{{}}算子"], "patternMode": true, "caseSensitive": true },
    { "id": "group_1758513747838", "words": ["等势", "基数相等", "基数相同"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758513869003", "words": ["扩张", "延拓"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758528115814", "words": ["Hilbert-Schmidt", "Hilbert–Schmidt"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758530473198", "words": ["*理想", "* 理想", "*-理想", "∗-理想", "∗理想", "∗ 理想"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758885172459", "words": ["变元", "变量"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758886170428", "words": ["复数域", "复数集", "复平面", "ℂ"], "partialReplacement": true },
    { "id": "group_1758980638734", "words": ["柯西列", "Cauchy 列", "柯西序列", "Cauchy 序列"], "partialReplacement": true, "caseSensitive": true },
    { "id": "group_1758982023604", "words": ["收敛", "趋于", "逼近"], "partialReplacement": true, "caseSensitive": true }
  ],

  /**
   * 排除词组配置（用于搜索过滤）
   */
  exclusionGroups: [
    {
      "triggerWords": ["𝔻", "开单位圆盘", "单位圆盘"],
      "excludeWords": ["闭单位圆盘"]
    },
    {
      "triggerWords": ["包含", "包含了"],
      "excludeWords": ["包含于", "包含在"]
    },
    {
      "triggerWords": ["开右半平面", "ℂ₊"],
      "excludeWords": ["右半平面"]
    },
    {
      "triggerWords": ["正交集", "正交子集"],
      "excludeWords": ["规范正交集", "标准正交集"]
    },
    {
      "triggerWords": ["正交"],
      "excludeWords": ["正交集", "正交补", "正交投影", "正交分解"]
    },
    {
      "triggerWords": ["ℝ"],
      "excludeWords": ["ℝ²", "ℝ³", "ℝⁿ", "ℝᵐ", "R²", "R³", "Rⁿ", "Rᵐ"]
    }
  ],

    /**
   * 搜索类型预设
   */
  typePresets: {
    all: {
      name: "全部类型",
      types: ["定义", "命题", "例子", "反例", "归类", "思想方法", "问题", "思路", "总结", "文献综述", "引用点", "结构脉络", "评注", "关键技法", "遗留问题", "疑问", "约定记号", "疏漏错误"],
      icon: "🔍"
    },
    definitionsAndClassifications: {
      name: "定义与归类",
      types: ["定义", "归类"],
      icon: "📒"
    },
    definitions: {
      name: "仅定义",
      types: ["定义"],
      icon: "📘"
    },
    classifications: {
      name: "仅归类",
      types: ["归类"],
      icon: "📁"
    },
    knowledge: {
      name: "知识点卡片",
      types: ["定义", "命题", "例子", "反例", "思想方法", "文献综述", "引用点", "结构脉络", "评注", "关键技法", "遗留问题", "疑问", "约定记号", "疏漏错误"],
      icon: "📚"
    }
  },
};

/**
 * 搜索配置管理类
 */
var SearchConfig = SearchConfig || class SearchConfig {
  /**
   * 预定义的搜索类型组合（引用配置对象）
   */
  static typePresets = kbSearchConfig.typePresets;

  /**
   * 获取可索引的所有类型列表
   * @param {Array<string>} customTypes - 自定义类型列表（可选）
   * @returns {Array<string>} 类型数组
   */
  static getIndexableTypes(customTypes = null) {
    if (customTypes && Array.isArray(customTypes)) {
      return customTypes;
    }
    // 默认返回知识库中最常用的类型
    return Array.from(new Set([
      "定义", "命题", "例子", "反例", "归类", "思想方法", "问题",
      ...KnowledgeBaseTemplate.getReadingClassificationTypes(),
    ]));
  }

  /**
   * 获取搜索类型选项（用于UI显示）
   * @returns {Array<{name: string, value: string, types: Array}>} 
   */
  static getSearchTypeOptions() {
    return Object.entries(this.typePresets).map(([key, preset]) => ({
      name: `${preset.icon} ${preset.name}`,
      value: key,
      types: preset.types
    }));
  }

  /**
   * 根据预设键获取类型列表
   * @param {string} presetKey - 预设键名
   * @returns {Array<string>|null} 类型数组
   */
  static getTypesByPreset(presetKey) {
    return this.typePresets[presetKey]?.types || null;
  }
}

/**
 * 同义词管理类
 */
var SynonymManager = SynonymManager || class SynonymManager {
  static LIBRARY_SCHEMA = 'mnkb.synonym-library.v1';
  static LIBRARY_FILENAME = 'mnkb-synonym-library.json';
  static _libraryState = null;
  static _synonymIndex = null;
  static synonymGroups = kbSearchConfig.synonymGroups;

  static normalizeWord(word) {
    return String(word === undefined || word === null ? '' : word)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  static makeGroupId(words) {
    const input = words.map(word => word.toLowerCase()).sort().join('\u0001');
    let hash = 2166136261;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `syn-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  }

  static makeLibraryFingerprint(groups) {
    const input = JSON.stringify((Array.isArray(groups) ? groups : [])
      .slice()
      .sort((left, right) => String(left.id).localeCompare(String(right.id))));
    let hash = 2166136261;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  static normalizeGroup(group, source = 'user') {
    if (!group || !Array.isArray(group.words)) return null;
    const seen = new Set();
    const words = [];
    group.words.forEach(word => {
      const normalized = this.normalizeWord(word);
      const key = group.caseSensitive === true ? normalized : normalized.toLowerCase();
      if (!normalized || seen.has(key)) return;
      seen.add(key);
      words.push(normalized);
    });
    if (words.length < 2) return null;

    const contextTriggers = Array.isArray(group.contextTriggers)
      ? Array.from(new Set(group.contextTriggers.map(trigger => this.normalizeWord(trigger)).filter(Boolean)))
      : [];
    const id = this.normalizeWord(group.id) || this.makeGroupId(words);
    return {
      id,
      words,
      enabled: group.enabled !== false,
      partialReplacement: group.partialReplacement === true,
      patternMode: group.patternMode === true,
      caseSensitive: group.caseSensitive === true,
      contextTriggers,
      contextMode: group.contextMode === 'all' ? 'all' : 'any',
      relation: this.normalizeWord(group.relation) || 'synonym',
      direction: this.normalizeWord(group.direction) || 'bidirectional',
      source: this.normalizeWord(group.source) || source,
      note: this.normalizeWord(group.note),
    };
  }

  static normalizeLibraryPayload(payload, source) {
    if (!payload || typeof payload !== 'object') return { revision: 0, groups: [] };
    if (payload.$schema && payload.$schema !== this.LIBRARY_SCHEMA) {
      return { revision: 0, groups: [] };
    }
    if (payload.version !== undefined && Number(payload.version) !== 1) {
      return { revision: 0, groups: [] };
    }
    const rawGroups = Array.isArray(payload.groups)
      ? payload.groups
      : (Array.isArray(payload.synonymGroups) ? payload.synonymGroups : []);
    return {
      revision: Number.isFinite(Number(payload.revision)) ? Number(payload.revision) : 0,
      groups: rawGroups.map(group => this.normalizeGroup(group, source)).filter(Boolean),
    };
  }

  static getGroupSafetyScore(group) {
    return (Array.isArray(group?.contextTriggers) && group.contextTriggers.length > 0 ? 100 : 0)
      + (group?.patternMode === true ? 10 : 0)
      + (group?.partialReplacement === true ? 2 : 0)
      + (group?.caseSensitive === true ? 1 : 0);
  }

  static getBundledLibraryPath() {
    const mainPath = typeof KnowledgeBaseConfig !== 'undefined' && KnowledgeBaseConfig
      ? String(KnowledgeBaseConfig.mainPath || '').trim()
      : '';
    return mainPath ? `${mainPath}/resources/search/${this.LIBRARY_FILENAME}` : '';
  }

  static getUserLibraryPath() {
    const dbFolder = typeof MNUtil !== 'undefined' && MNUtil ? String(MNUtil.dbFolder || '').trim() : '';
    return dbFolder ? `${dbFolder}/data/${this.LIBRARY_FILENAME}` : '';
  }

  static readLibraryFile(path) {
    if (!path || typeof MNUtil === 'undefined' || !MNUtil || typeof MNUtil.readJSON !== 'function') {
      return null;
    }
    try {
      if (typeof MNUtil.isfileExists === 'function' && !MNUtil.isfileExists(path)) return null;
      return MNUtil.readJSON(path) || null;
    } catch (error) {
      if (typeof KnowledgeBaseUtils !== 'undefined' && KnowledgeBaseUtils
        && typeof KnowledgeBaseUtils.emitRuntimeLog === 'function') {
        KnowledgeBaseUtils.emitRuntimeLog('WARN', {
          message: '读取同义词库失败，已跳过该文件',
          source: 'SynonymManager.readLibraryFile',
          path,
          error: error?.message || String(error),
        });
      }
      return null;
    }
  }

  static loadLibrary() {
    const merged = new Map();
    const append = (groups) => groups.forEach(group => merged.set(group.id, group));
    append((Array.isArray(this.synonymGroups) ? this.synonymGroups : [])
      .map(group => this.normalizeGroup(group, 'builtin'))
      .filter(Boolean));

    const bundled = this.normalizeLibraryPayload(
      this.readLibraryFile(this.getBundledLibraryPath()),
      'bundled',
    );
    append(bundled.groups);

    const user = this.normalizeLibraryPayload(
      this.readLibraryFile(this.getUserLibraryPath()),
      'user',
    );
    append(user.groups);

    const uniqueGroups = new Map();
    Array.from(merged.values()).forEach(group => {
      const key = group.words.map(word => word.toLowerCase()).sort().join('\u0001');
      const previous = uniqueGroups.get(key);
      if (!previous || this.getGroupSafetyScore(group) > this.getGroupSafetyScore(previous)) {
        uniqueGroups.set(key, group);
      }
    });

    const groups = Array.from(uniqueGroups.values());
    this._libraryState = {
      userPath: this.getUserLibraryPath(),
      bundledPath: this.getBundledLibraryPath(),
      groups,
      patterns: groups.filter(group => group.enabled && group.patternMode),
      revision: [
        `builtin-1`,
        `bundled-${bundled.revision}-${this.makeLibraryFingerprint(bundled.groups)}`,
        `user-${user.revision}-${this.makeLibraryFingerprint(user.groups)}`,
      ].join('|'),
      userRevision: user.revision,
      bundledRevision: bundled.revision,
    };
    this._synonymIndex = null;
    return this._libraryState;
  }

  static reloadLibrary() {
    this._libraryState = null;
    this._synonymIndex = null;
    return this.loadLibrary();
  }

  static currentLibrary() {
    const state = this._libraryState;
    if (state && state.userPath === this.getUserLibraryPath() && state.bundledPath === this.getBundledLibraryPath()) return state;
    return this.loadLibrary();
  }

  static getSynonymGroups() {
    return this.currentLibrary().groups;
  }

  static getSynonymRevision() {
    return this.currentLibrary().revision;
  }

  static getUserLibrary() {
    const payload = this.readLibraryFile(this.getUserLibraryPath());
    const normalized = this.normalizeLibraryPayload(payload, 'user');
    return {
      $schema: this.LIBRARY_SCHEMA,
      version: 1,
      revision: normalized.revision,
      groups: normalized.groups,
    };
  }

  static isContextAllowed(group, context = '') {
    const triggers = Array.isArray(group?.contextTriggers) ? group.contextTriggers : [];
    if (triggers.length === 0) return true;
    const text = String(context || '');
    if (!text) return false;
    if (group.contextMode === 'all') return triggers.every(trigger => text.toLowerCase().includes(trigger.toLowerCase()));
    return triggers.some(trigger => text.toLowerCase().includes(trigger.toLowerCase()));
  }

  static getPatternVariants(keyword, group) {
    if (!group?.patternMode || typeof KnowledgeBaseTemplate === 'undefined'
      || !KnowledgeBaseTemplate || typeof KnowledgeBaseTemplate.generatePatternVariants !== 'function') {
      return [];
    }
    try {
      return KnowledgeBaseTemplate.generatePatternVariants(keyword, group) || [];
    } catch (error) {
      return [];
    }
  }

  static buildSynonymIndex() {
    const library = this.currentLibrary();
    if (this._synonymIndex) return this._synonymIndex;
    const index = new Map();
    for (const group of library.groups) {
      if (!group.enabled) continue;
      for (const word of group.words) {
        if (group.patternMode && word.includes('{{}}')) continue;
        const key = group.caseSensitive ? word : word.toLowerCase();
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(group);
      }
    }
    this._synonymIndex = index;
    return index;
  }

  static expandKeyword(keyword, includeSelf = true, options = {}) {
    const original = this.normalizeWord(keyword);
    if (!original) return includeSelf ? [''] : [];
    const lower = original.toLowerCase();
    const output = new Set(includeSelf ? [original] : []);
    const index = this.buildSynonymIndex();
    const groups = new Set([...(index.get(original) || []), ...(index.get(lower) || []), ...this._libraryState.patterns]);
    for (const group of groups) {
      if (!this.isContextAllowed(group, options.context || '')) continue;
      const isSelf = word => group.caseSensitive ? word === original : word.toLowerCase() === lower;
      const literalWords = group.patternMode ? group.words.filter(word => !word.includes('{{}}')) : group.words;
      if (literalWords.some(isSelf)) {
        for (const word of literalWords) if (!isSelf(word)) output.add(word);
      }
      if (group.patternMode) {
        for (const word of this.getPatternVariants(original, group)) {
          if (word && !isSelf(word)) output.add(word);
        }
      }
    }
    return Array.from(output);
  }
}

// 排除词管理器
var ExclusionManager = ExclusionManager || class ExclusionManager {
  // 默认排除词组数据（引用配置对象）
  static exclusionGroups = kbSearchConfig.exclusionGroups;

  // 获取所有排除词组
  static getExclusionGroups() {
    return this.exclusionGroups;
  }
}

if (typeof module === "object" && module.exports) module.exports = { SearchConfig, SynonymManager, ExclusionManager };
