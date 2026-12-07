const { resolveRuntimePath } = require('./support/runtime-paths.js');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync(resolveRuntimePath('knowledgebaseWebController.js'), 'utf8');
const start = src.indexOf('knowledgebaseWebController.prototype.applyHtmlMDCommentUpdates =');
const end = src.indexOf('knowledgebaseWebController.prototype.mergeInlineLinkComments =', start);
assert(start >= 0 && end > start);
const markup = '<span id="idea">new</span>';
const oldRows = [{
  type: 'TextNote',
  text: 'one'
}, {
  type: 'PaintNote',
  paint: 'drawing'
}, {
  type: 'TextNote',
  text: 'two',
  markdown: true
}];
const htmlRow = text => ({
  type: 'TextNote',
  text,
  markdown: true
});

function fixture() {
  const hud = [],
    note = {
      noteId: 'CARD',
      notebookId: 'BOOK',
      comments: structuredClone(oldRows),
      get MNComments() {
        return this.comments.map(row => ({
          ...row
        }));
      },
      appendMarkdownComment(text) {
        this.comments.push(htmlRow(text));
      },
      sortCommentsByNewIndices(positions) {
        const old = this.comments.slice();
        positions.forEach((position, index) => {
          this.comments[position] = old[index];
        });
      },
      removeCommentByIndex(i) {
        this.comments.splice(i, 1);
      },
      refresh() {},
    };
  const owner = {
    currentManagedNote: note
  };
  const env = vm.createContext({
    knowledgebaseWebController: function() {},
    global: {
      MNKnowledgeBaseInstance: owner
    },
    MNNote: {
      new: id => id === note.noteId ? note : null
    },
    MNUtil: {
      currentNotebookId: 'BOOK',
      undoGrouping: fn => fn(),
      showHUD: message => hud.push(message)
    },
    KnowledgeBaseUtils: {
      log() {},
      addErrorLog() {}
    },
    KnowledgeBasePlanDigest: require(resolveRuntimePath('KnowledgeBasePlanDigest.js')),
    KnowledgeBaseCommentMove: require(resolveRuntimePath('KnowledgeBaseCommentMove.js'))
  });
  vm.runInContext(fs.readFileSync(resolveRuntimePath('KnowledgeBasePlanRuntime.js'), 'utf8'), env);
  vm.runInContext(src.slice(src.indexOf('knowledgebaseWebController.prototype.getCommentDataRevision ='), src.indexOf('knowledgebaseWebController.prototype.notifyCommentMutationComplete =')), env);
  vm.runInContext(src.slice(start, end), env);
  const c = new env.knowledgebaseWebController();
  Object.assign(c, {
    currentHTMLType: 'htmlmd-studio',
    view: {
      hidden: false
    },
    webViewLoaded: true,
    loadCommentData: async () => ({
      success: true
    })
  });
  const revision = c.getCommentDataRevision(note);
  const apply = (rows, rev = revision) => c.applyHtmlMDCommentUpdates('CARD', rows, rev);
  const append = (rev = revision) => c.appendHtmlMDComment('CARD', markup, rev);
  return {
    note,
    c,
    owner,
    hud,
    apply,
    append
  };
}

(async () => {
  {
    const h = fixture();
    h.note.comments.reverse();
    const before = structuredClone(h.note.comments);
    await h.apply([{
      index: 0,
      text: markup
    }]);
    assert.deepEqual(h.note.comments, before, 'stale editor must preserve current contents');
    assert.match(h.hud.at(-1), /变化|刷新/);
  } {
    const h = fixture();
    h.note.comments[0].commentId = 'replacement';
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }]), false);
    assert.equal(h.note.comments[0].text, 'one');
  }
  for (const invalid of [1, '2x', 2.5, -1, 3, 0]) {
    const h = fixture();
    await h.apply([{
      index: 0,
      text: markup
    }, {
      index: invalid,
      text: markup
    }]);
    assert.deepEqual(h.note.comments, oldRows, 'preflight before any write');
  } {
    const h = fixture();
    assert.equal(await h.apply([{
      index: 2,
      text: markup
    }, {
      index: 0,
      text: markup
    }]), true);
    assert.deepEqual(h.note.comments, [htmlRow(markup), oldRows[1], htmlRow(markup)]);
  }
  for (const append of [() => {}, function(text) {
      this.comments.push({
        type: 'TextNote',
        text
      });
    }, () => {
      throw Error('native append failed');
    }]) {
    const h = fixture();
    h.note.appendMarkdownComment = append;
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }]), false);
    assert.deepEqual(h.note.comments, oldRows);
    assert.equal(await h.append(), false);
    assert.deepEqual(h.note.comments, oldRows);
  } {
    const h = fixture();
    h.note.sortCommentsByNewIndices = () => {};
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }]), false);
    assert.deepEqual(h.note.comments, oldRows);
  } {
    const h = fixture();
    h.note.removeCommentByIndex = () => {};
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }]), false);
    assert(h.note.comments.some(r => r.text === 'one'));
    assert(h.note.comments.some(r => r.paint === 'drawing'));
  } {
    const h = fixture();
    h.note.comments[0].collapsed = true;
    const rev = h.c.getCommentDataRevision(h.note);
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }], rev), false);
    assert.equal(h.note.comments[0].collapsed, true);
    assert.equal(h.note.comments[0].text, 'one');
  } {
    const h = fixture();
    h.note.comments[0].noteid = 'OWNER';
    const rev = h.c.getCommentDataRevision(h.note);
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }], rev), false);
    assert.equal(h.note.comments.length, oldRows.length);
    h.note.appendMarkdownComment = function(text) {
      this.comments.push({
        ...htmlRow(text),
        noteid: 'OWNER'
      });
    };
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }], rev), true);
    assert.deepEqual(h.note.comments[0], {
      ...htmlRow(markup),
      noteid: 'OWNER'
    });
  } {
    const h = fixture();
    h.note.commentState = () => ({
      comments: oldRows.map((_, i) => ({
        collapsed: i === 0
      }))
    });
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }]), false);
    assert.deepEqual(h.note.comments, oldRows);
  } {
    const h = fixture();
    h.note.comments[0].text = '<!--mnkb-proof-tree:record-->';
    assert.equal(await h.apply([{
      index: 0,
      text: markup
    }], h.c.getCommentDataRevision(h.note)), false);
    assert.equal(h.note.comments[0].text, '<!--mnkb-proof-tree:record-->');
  } {
    const h = fixture();
    assert.equal(await h.append(), true);
    assert.equal(await h.append(), false);
    assert.deepEqual(h.note.comments, [...oldRows, htmlRow(markup)]);
    assert.equal(h.owner.currentHtmlMDStudioFocusIndex, 3);
  } {
    const h = fixture();
    h.owner.currentManagedNote = {
      noteId: 'OTHER'
    };
    assert.equal(await h.append(), false);
    assert.deepEqual(h.note.comments, oldRows);
  }
  {
    const h = fixture();
    let count = 0;
    h.note.appendMarkdownComment = function(text) {
      if (++count === 2) throw new Error('second native append failed');
      this.comments.push(htmlRow(text));
    };
    assert.equal(await h.apply([{index: 0, text: markup}, {index: 2, text: markup}]), false);
    assert.deepEqual(h.note.comments, oldRows, 'a failed second append must also clean up the first staged copy');
  }
  {
    const h = fixture();
    const unrelated = {type: 'PaintNote', paint: 'other'};
    h.note.appendMarkdownComment = function() { this.comments.push(unrelated); };
    assert.equal(await h.append(), false);
    assert.deepEqual(h.note.comments, [...oldRows, unrelated], 'ambiguous native changes must survive cleanup');
    assert.match(h.hud.at(-1), /核对卡片/);
  }
  console.log('HtmlMD native writes passed stale selection, batch preflight, markdown readback, order, failure and replay checks.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
