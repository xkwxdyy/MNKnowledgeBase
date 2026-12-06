// Match a multi-word alias to its own consecutive positive query terms.
var KnowledgeBaseSynonymPhrase = (() => {
  function aliasesByTerm(runs, groups, contextAllowed) {
    const result = new Map();
    for (const group of groups) {
      if (group.enabled === false) continue;
      const aliases = group.words.filter(word => !group.patternMode || !word.includes('{{}}'));
      if (!aliases.some(word => /\s/.test(word)) || !contextAllowed(group)) continue;
      for (const phrase of aliases) {
        const parts = phrase.split(/\s+/);
        if (parts.length < 2) continue;
        for (const terms of runs) {
          for (let start = 0; start <= terms.length - parts.length; start++) {
            const matches = parts.every((part, i) => group.caseSensitive
              ? part === terms[start + i] : part.toLowerCase() === terms[start + i].toLowerCase());
            if (!matches) continue;
            for (let i = start; i < start + parts.length; i++) {
              const term = terms[i];
              if (!result.has(term)) result.set(term, new Set());
              for (const alias of aliases) result.get(term).add(alias);
            }
          }
        }
      }
    }
    return result;
  }
  return { aliasesByTerm };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseSynonymPhrase;
