var KnowledgeBaseClassUtils = KnowledgeBaseClassUtils || class KnowledgeBaseClassUtils {
  static async makeNoteAfterProcessNewExcerpt (note, addToReview = false) {
    let type = KnowledgeBaseTemplate.getNoteTypeByColor(note.colorIndex)
    switch (type) {
      case "归类":
        await this.createClassificationNoteAfterProcessNewExcerpt(note)
        break;
      default:
        let parentNote = note.parentNote
        let parentNoteType =  KnowledgeBaseTemplate.getNoteType(parentNote)
        let brotherIndex = note.indexInBrotherNotes
        if (
          parentNoteType &&
          parentNoteType == "归类" &&
          KnowledgeBaseTemplate.parseNoteTitle(parentNote).type == type
        ) {
          let processedNote = KnowledgeBaseTemplate.toNoExcerptVersion(note)
          if (typeof KnowledgeBaseDefinitionConcept !== 'undefined') KnowledgeBaseDefinitionConcept.getRuntime().retarget(note, processedNote)
          KnowledgeBaseTemplate.makeNote(processedNote, addToReview)
          //   KnowledgeBaseUtils.log("完整制卡", "onProcessNewExcerpt - 归类模式", {
          //   brotherIndex: brotherIndex,
          //   "父卡片": processedNote.parentNote.title,
          // })
          // parentNote.addChild(processedNote)
          processedNote.moveTo(brotherIndex)
          processedNote.focusInMindMap(0.5)
        } else {
          // KnowledgeBaseUtils.log("只能转为非摘录 不制卡", "onProcessNewExcerpt - 归类模式", {"1" : parentNoteType, "2 ": 
          // parentNoteType == "归类", "3 ":
          // KnowledgeBaseTemplate.parseNoteTitle(parentNote).type, 4:type})
          let processedNote = KnowledgeBaseTemplate.toNoExcerptVersion(note)
          if (typeof KnowledgeBaseDefinitionConcept !== 'undefined') KnowledgeBaseDefinitionConcept.getRuntime().retarget(note, processedNote)
          processedNote.focusInMindMap(0.3)
        }
        break;
    }
  }
  static async createClassificationNoteAfterProcessNewExcerpt (note) {
    let parentNote = note.parentNote
    if (!parentNote) { return }
    // KnowledgeBaseUtils.log("处理前卡片的标题为" + note.title, "onProcessNewExcerpt - 归类模式")
    if ( note.colorIndex !== KnowledgeBaseTemplate.types.归类.colorIndex ) { return }
    let finalParentNote
    if (KnowledgeBaseTemplate.getNoteType(parentNote)) {
      if (parentNote.childNotes.length > 1) {  // 因为此时自己也算子卡片了，所以从 1 开始算
        finalParentNote = parentNote.childNotes[parentNote.childNotes.length - 2] // 获取上一个兄弟卡片
      } else {
        finalParentNote = parentNote
      }
      note.moveTo(finalParentNote)
      let convertedNote = await KnowledgeBaseTemplate.convertNoteToClassificationNote(note, true, true)
      MNUtil.undoGrouping(()=>{
        convertedNote.focusInMindMap(0.3)
      })
    } else {
      // 此时表示摘录为独立卡片了
      let convertedNote = await KnowledgeBaseTemplate.convertNoteToClassificationNote(note, true, false)
      if (convertedNote) {
        MNUtil.undoGrouping(()=>{
          convertedNote.focusInMindMap(0.3)
        })
      }
    }
  }
  static async createClassificationNoteAfterTextEditingInMindMap (note) {
    let parentNote = note.parentNote
    let lastClassificationNote
    if (!parentNote || (
      !KnowledgeBaseTemplate.getNoteType(parentNote)
    )) {
      lastClassificationNote = await KnowledgeBaseTemplate.convertNoteToClassificationNote(note, true, false, false)
    } else {
      lastClassificationNote = await KnowledgeBaseTemplate.convertNoteToClassificationNote(note, true, true, false)
    }
    lastClassificationNote.focusInMindMap(0.2)
  }
}

if (typeof module === "object" && module.exports) module.exports = KnowledgeBaseClassUtils;
