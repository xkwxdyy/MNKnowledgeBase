// ============================================
// 📋 ProofParser 类：数学证明小目标拆分
// ============================================
/**
 * ProofParser - 用于解析数学证明的层级结构
 *
 * 功能：将结构化的 Markdown 证明文本转换为脑图卡片
 *
 * 输入格式：
 * ```markdown
 * - **小目标 1**
 *   > 详细内容 1
 *   - **小目标 1.1**
 *     > 详细内容 1.1
 * ```
 *
 * 输出：JSON 树结构 + MN 卡片层级
 *
 * 使用示例：
 * ```javascript
 * let markdown = "- **证明**\n  > 目标是...\n  - **步骤1**\n    > 显然...";
 * let tree = ProofParser.parseProofMarkdown(markdown);
 * ProofParser.createProofCards(tree, parentNote);
 * ```
 */
var ProofParser = ProofParser || class ProofParser {
  /**
   * 解析数学证明 Markdown 为 JSON 树
   * @param {string} markdown - Markdown 文本
   * @returns {Object|Array} JSON 树结构
   *
   * 返回格式：
   * {
   *   title: "小目标",
   *   content: "详细内容",
   *   children: [...]
   * }
   */
  /**
   * 修复引用块外的孤立公式
   *
   * 问题：当 blockquote 以 > 空行结尾后，紧跟的独立公式块会被 marked.js
   * 解析为下一个列表项的内容，导致公式丢失
   *
   * 解决：将这种孤立的公式块移入前面的 blockquote 中（添加 > 前缀）
   *
   * @param {string} markdown - 原始 Markdown 文本
   * @return {string} - 修复后的 Markdown 文本
   */
  static fixOrphanedFormulas(markdown) {
    // 匹配模式：
    // 1. 以 > 开头的任意行（支持行首缩进）: (^\s*>.*\n)
    // 2. 后面可能有多个空白行或空引用行: ((?:[\s>]*\n)*)
    // 3. 后面是独立的行间公式: $$...$$ (没有 > 前缀)
    // 使用 negative lookahead (?!\s*>) 确保公式行前面没有 >
    return markdown.replace(
      /(^\s*>.*\n)((?:[\s>]*\n)*)((?!\s*>)\$\$[\s\S]+?\$\$)/gm,
      (match, blockquoteLine, emptyLines, formula) => {
        // 提取 blockquoteLine 的缩进
        const indent = blockquoteLine.match(/^(\s*)/)[1];
        // 返回：blockquoteLine（去除尾部空白）+ 换行 + 缩进 + > + 公式
        // 这样可以移除中间的空白行，同时保持正确的缩进
        return blockquoteLine.trimEnd() + '\n' + indent + '> ' + formula;
      }
    );
  }

  /**
   * 兜底检测：确保所有行间公式都有正确的 > 前缀
   *
   * 策略：逐行扫描，检测行间公式，如果前面有 blockquote 则确保公式也有 > 前缀
   * 智能处理缩进：自动匹配 blockquote 的缩进级别
   *
   * @param {string} markdown - Markdown 文本
   * @returns {string} - 处理后的 Markdown 文本
   */
  static ensureAllFormulasInBlockquote(markdown) {
    const lines = markdown.split('\n');
    const result = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // 检测行间公式开始（$$开头，且前面没有>）
      if (/^\s*\$\$/.test(line) && !/^\s*>/.test(line)) {
        // 向上查找最近的 blockquote（10行内）
        let blockquoteIndent = null;
        let hasBlockquoteAbove = false;

        for (let j = i - 1; j >= Math.max(0, i - 10); j--) {
          const prevLine = lines[j];

          // 检测到 blockquote 行
          const blockquoteMatch = prevLine.match(/^(\s*)>/);
          if (blockquoteMatch) {
            hasBlockquoteAbove = true;
            blockquoteIndent = blockquoteMatch[1]; // 提取缩进
            break;
          }

          // 遇到非空白且非blockquote的内容行，停止查找
          // 但要排除列表标记行（如 "- " 或 "  - "）
          if (!/^\s*$/.test(prevLine) &&
              !/^\s*>/.test(prevLine) &&
              !/^\s*[-*]\s/.test(prevLine)) {
            break;
          }
        }

        // 如果找到了 blockquote，添加相同缩进的 > 前缀
        if (hasBlockquoteAbove && blockquoteIndent !== null) {
          result.push(blockquoteIndent + '> ' + line.trim());
        } else {
          result.push(line);
        }
      } else {
        result.push(line);
      }
    }

    return result.join('\n');
  }

  static parseProofMarkdown(markdown) {
    try {
      // 预处理1：修复引用块外的孤立公式（正则模式）
      let fixedMarkdown = this.fixOrphanedFormulas(markdown);

      // 预处理2：兜底检测，确保所有公式都有 > 前缀（逐行扫描）
      fixedMarkdown = this.ensureAllFormulasInBlockquote(fixedMarkdown);

      // 使用 marked.lexer 进行词法分析
      const tokens = marked.lexer(fixedMarkdown);

      // 构建证明树
      const tree = this.buildProofTree(tokens);

      return tree;
    } catch (error) {
      KnowledgeBaseUtils.addErrorLog(error, "ProofParser.parseProofMarkdown");
      MNUtil.showHUD("解析 Markdown 失败：" + error.message);
      return null;
    }
  }

  /**
   * 递归提取 token 的文本内容
   * @param {Object} token - token 对象
   * @returns {string} 提取的文本
   */
  static getUnformattedText(token) {
    if ("tokens" in token && token.tokens && token.tokens.length === 1) {
      return this.getUnformattedText(token.tokens[0]);
    } else if ("text" in token) {
      return token.text || "";
    } else {
      return "";
    }
  }

  /**
   * 修复 AI 错误转义的 LaTeX 反斜杠
   * 将 \\alpha 修复为 \alpha，但保留 \\ 换行符
   * @param {string} text - 待处理的文本
   * @returns {string} 修复后的文本
   */
  static cleanLatexBackslashes(text) {
    if (!text) return text;

    // 修复：\\命令 → \命令
    // 只匹配 \\ 后紧跟字母的情况（LaTeX 命令）
    // 不影响 \\ 后是空格或 [ 的情况（LaTeX 换行符）
    return text.replace(/\\\\([a-zA-Z])/g, '\\$1');
  }

  /**
   * 从列表项 tokens 中提取小目标信息
   * @param {Array} tokens - 列表项的 tokens
   * @returns {Object} {title: "标题", content: "内容"}
   *
   * 提取规则：
   * - 标题：**...** 中的文本（strong token）
   * - 内容：> 引用块中的文本（blockquote token）
   */
  static extractGoalFromListItem(tokens) {
    let title = "";
    let content = "";
    let additionalContent = "";
    let blockquoteIndex = -1;

    if (!tokens || tokens.length === 0) {
      return { title, content };
    }

    // 日志：输出完整的 tokens 结构

    // 遍历所有 tokens 提取标题和内容
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];

      // 日志：输出当前 token

      // 处理段落或文本 token（可能包含 strong 或纯文本）
      if ((token.type === "text" || token.type === "paragraph") && token.tokens) {

        let foundStrong = false;
        for (let j = 0; j < token.tokens.length; j++) {
          const innerToken = token.tokens[j];

          if (innerToken.type === "strong") {
            // 使用递归方法提取标题（有加粗符号）
            title = this.getUnformattedText(innerToken);
            foundStrong = true;
            break;
          }
        }

        // 如果没有找到 strong，使用整个 token.text 作为标题（无加粗符号）
        if (!foundStrong && !title && token.text) {
          title = token.text.trim();
        }
      }

      // 处理引用块 token
      if (token.type === "blockquote") {
        // 使用 token.raw 保留 > 符号
        content = token.raw ? token.raw.trim() : "";
        blockquoteIndex = i;

        // ⭐ 优化：精确检测空 blockquote（只有单行且为空才判定）
        // 多行 blockquote 即使末尾有空行，也不应该被判定为"空"
        const lines = content.trim().split('\n');
        const isEmptyBlockquote = lines.length === 1 && /^\s*>\s*$/.test(lines[0]);

        if (isEmptyBlockquote) {
          // 将空 blockquote 替换为空字符串，让兜底处理去捕获后续内容
          content = "";
          blockquoteIndex = -1; // 重置索引，标记为无有效 blockquote
        } else {
        }
      }

      // 如果已经找到标题和内容，不再提前结束，继续收集后续 token
      if (title && content && blockquoteIndex === -1) {
        break;
      }
    }

    // 兜底处理：收集 blockquote 后的独立 token（如行间公式）
    if (blockquoteIndex !== -1 && blockquoteIndex < tokens.length - 1) {

      for (let i = blockquoteIndex + 1; i < tokens.length; i++) {
        const token = tokens[i];

        // 跳过空 token 和嵌套列表（嵌套列表由 buildProofTree 处理）
        if (!token || token.type === "list") {
          continue;
        }

        // 提取有内容的 token（text, paragraph, code, space, html 等，可能是行间公式）
        // ⭐ 优化：优先使用 raw，兜底使用 text
        const tokenContent = (token.raw || token.text || "").trim();
        if (tokenContent) {
          additionalContent += (additionalContent ? "\n" : "") + tokenContent;
        } else {
        }
      }

      // 将兜底内容追加到 content
      if (additionalContent) {
        // ⭐ 优先检测：blockquote 末尾是否有空引用行（> 后只有空白和换行）
        const emptyQuoteLinePattern = />\s*\n$/;

        if (emptyQuoteLinePattern.test(content)) {
          // 场景1：有空引用行 → 替换末尾的 ">\n" 为 "> 兜底内容\n"
          content = content.replace(/>\s*\n$/, `> ${additionalContent}\n`);
        } else {
          // 场景2：无空引用行 → 检查是否为完全空的 blockquote
          const trimmedContent = content.replace(/^>\s*/, "").trim();
          if (trimmedContent === "") {
            // blockquote 为空：直接用兜底内容替换
            content = "> " + additionalContent;
          } else {
            // blockquote 有内容但无空引用行：追加为新的引用行
            content += "\n> " + additionalContent;  // ⭐ 修改：添加 "> " 前缀
          }
        }
      } else {
      }
    } else {
      if (blockquoteIndex === -1) {
      } else {
      }
    }

    // ⭐ 新增：最终验证 - 如果 content 仍为空或只有 >，使用标题作为兜底
    const finalTrimmedContent = content.replace(/^>\s*/, "").trim();
    if (title && finalTrimmedContent === "") {
      content = `> ${title}`;
    }

    // ⭐ 最终清理：修复 AI 错误转义的反斜杠
    title = this.cleanLatexBackslashes(title);
    content = this.cleanLatexBackslashes(content);

    // 最终结果日志

    return { title, content };
  }

  /**
   * 从 tokens 构建证明树
   * @param {Array} tokens - marked.lexer 返回的 tokens
   * @param {number} depth - 当前递归深度（用于调试）
   * @returns {Array} 树节点数组
   *
   * 处理流程：
   * 1. 遍历 tokens，识别 list 类型
   * 2. 对每个 list_item：
   *    - 提取标题和内容（extractGoalFromListItem）
   *    - 递归处理嵌套列表（buildProofTree）
   *    - 构建 {title, content, children} 结构
   */
  static buildProofTree(tokens, depth = 0) {
    const result = [];

    if (!tokens || tokens.length === 0) {
      return result;
    }

    for (const token of tokens) {
      // 只处理列表类型
      if (token.type === "list" && token.items) {
        for (const item of token.items) {
          // 提取当前列表项的标题和内容
          const { title, content } = this.extractGoalFromListItem(item.tokens);

          // 创建节点
          const node = {
            title: title,
            content: content,
            children: []
          };

          // 递归处理嵌套列表
          if (item.tokens) {
            const nestedLists = item.tokens.filter(t => t.type === "list");
            for (const nestedList of nestedLists) {
              const childrenNodes = this.buildProofTree([nestedList], depth + 1);
              node.children.push(...childrenNodes);
            }
          }

          result.push(node);
        }
      }
    }

    return result;
  }

  /**
   * 从 JSON 树创建 MN 卡片
   * @param {Object|Array} tree - JSON 树（可以是单个对象或数组）
   * @param {MbBookNote} parentNote - 父卡片
   * @returns {Array} 创建的卡片数组
   *
   * 创建规则：
   * - 标题 → 卡片标题
   * - 内容 → 卡片摘录（Markdown 格式）
   * - children → 递归创建子卡片
   */
  static createProofCards(tree, parentNote) {
    const createdNotes = [];

    if (!tree || !parentNote) {
      MNUtil.showHUD("参数错误：缺少树结构或父卡片");
      return createdNotes;
    }

    try {
      // 确保 tree 是数组
      const nodes = Array.isArray(tree) ? tree : [tree];
      let nodeContent

      MNUtil.undoGrouping(() => {
        for (const node of nodes) {
          // 创建当前节点的卡片

          // 处理一些可能的内容问题
          // \\→\
          const childNote = parentNote.createChildNote({
            title: node.title || "未命名目标",
            excerptText: node.content || "",
            excerptTextMarkdown: true  // 使用 Markdown 格式
          });

          createdNotes.push(childNote);

          // 递归创建子卡片
          if (node.children && node.children.length > 0) {
            const subNotes = this.createProofCards(node.children, childNote);
            createdNotes.push(...subNotes);
          }
        }
      });

      MNUtil.showHUD(`✅ 已创建 ${createdNotes.length} 张卡片`);
      return createdNotes;
    } catch (error) {
      KnowledgeBaseUtils.addErrorLog(error, "ProofParser.createProofCards");
      MNUtil.showHUD("创建卡片失败：" + error.message);
      return createdNotes;
    }
  }

  /**
   * 便捷方法：直接从 Markdown 创建卡片
   * @param {string} markdown - Markdown 文本
   * @param {MbBookNote} parentNote - 父卡片
   * @returns {Array} 创建的卡片数组
   */
  static createCardsFromMarkdown(markdown, parentNote) {
    const tree = this.parseProofMarkdown(markdown);
    if (!tree) {
      return [];
    }
    return this.createProofCards(tree, parentNote);
  }
}

if (typeof module === "object" && module.exports) module.exports = ProofParser;
