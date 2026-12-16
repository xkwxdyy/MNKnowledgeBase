/* In-place Bridge edits for native summaries. Only a trimmed template donor may be merged. */
var KnowledgeBaseSummaryCard = (() => {
  'use strict';
  const raw = note => note.note || note;
  function comments(note) {
    const list = raw(note).comments;
    if (!list || !Number.isSafeInteger(list.length)) throw new Error('BRIDGE_SUMMARY_STATE_UNAVAILABLE');
    return Array.from(list);
  }
  function protectedRow(row) {
    return row?.type === 'LinkNote' || [row?.text, row?.html, row?.htmlText, row?.url].some(value =>
      typeof value === 'string' && /marginnote\d*app:\/\/note\/[^/\s<>"']+\/summary\//i.test(value));
  }
  const fieldUnreadable = () => new Error('BRIDGE_SUMMARY_FIELD_UNREADABLE');
  const tagOf = value => Object.prototype.toString.call(value);
  const kindOf = (value, type) => type != null && typeof value?.isKindOfClass === 'function' && value.isKindOfClass(type);
  function nullValue(value) {
    return value == null || (typeof NSNull !== 'undefined' &&
      (value === NSNull.new() || kindOf(value, NSNull)));
  }
  function scalar(value) {
    if (value === undefined) throw fieldUnreadable();
    if (nullValue(value)) return null;
    if (typeof value !== 'object') return value;
    switch (tagOf(value)) {
      case '[object String]': return String.prototype.valueOf.call(value);
      case '[object Number]': return Number.prototype.valueOf.call(value);
      case '[object Boolean]': return Boolean.prototype.valueOf.call(value);
    }
    if (typeof NSString !== 'undefined' && kindOf(value, NSString)) {
      const text = String(value);
      if (text === '[object Object]') throw fieldUnreadable();
      return text;
    }
    if (typeof NSNumber !== 'undefined' && kindOf(value, NSNumber)) {
      const number = typeof value.doubleValue === 'function' ? value.doubleValue() : value.doubleValue;
      if (!Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number))) throw fieldUnreadable();
      return number;
    }
    return value;
  }
  function readList(value) {
    if (Array.isArray(value)) return value;
    const count = typeof value?.count === 'function' ? value.count() : value?.count;
    if (typeof value?.objectAtIndex !== 'function' || !Number.isSafeInteger(count) || count < 0 || count > 4096) {
      throw fieldUnreadable();
    }
    return Array.from({length:count}, (_, index) => value.objectAtIndex(index));
  }
  function rowKeys(value) {
    if (typeof value.objectForKey === 'function') {
      const list = typeof value.allKeys === 'function' ? value.allKeys() : value.allKeys;
      const keys = Array.from(readList(list), scalar);
      if (keys.some(key => typeof key !== 'string') || new Set(keys).size !== keys.length) throw fieldUnreadable();
      return keys;
    }
    const prototype = Object.getPrototypeOf(value);
    if (tagOf(value) !== '[object Object]' || (prototype !== null && Object.getPrototypeOf(prototype) !== null)) {
      throw fieldUnreadable();
    }
    if (Object.getOwnPropertySymbols(value).length) throw fieldUnreadable();
    return Object.getOwnPropertyNames(value);
  }
  function readField(value, key) {
    if (typeof value.objectForKey !== 'function') return value[key];
    const field = value.objectForKey(key);
    return field == null && key in value ? value[key] : field;
  }
  function encodedBytes(value) {
    if (typeof value.base64Encoding === 'function') return scalar(value.base64Encoding());
    return null;
  }
  const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function fromBase64(value) {
    if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
      throw fieldUnreadable();
    }
    let bytes = '';
    for (let i = 0; i < value.length; i += 4) {
      const a = base64Alphabet.indexOf(value[i]), b = base64Alphabet.indexOf(value[i + 1]);
      const c = base64Alphabet.indexOf(value[i + 2]), d = base64Alphabet.indexOf(value[i + 3]);
      if ((c < 0 && (b & 15)) || (d < 0 && c >= 0 && (c & 3))) throw fieldUnreadable();
      bytes += String.fromCharCode(a * 4 + (b >> 4));
      if (c >= 0) bytes += String.fromCharCode(((b & 15) << 4) + (c >> 2));
      if (d >= 0) bytes += String.fromCharCode(((c & 3) << 6) + d);
    }
    return bytes;
  }
  const geometryNumber = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
  const geometryPair = '\\{\\s*(' + geometryNumber + ')\\s*,\\s*(' + geometryNumber + ')\\s*\\}';
  const geometryTypes = {
    1: { tag: 'point', key: 'NS.pointval', encoding: /^\{(?:CGPoint|_?NSPoint)=([df])\1\}$/,
      pattern: new RegExp('^(?:(?:CGPoint|NSPoint):\\s*)?' + geometryPair + '$') },
    2: { tag: 'size', key: 'NS.sizeval', encoding: /^\{(?:CGSize|_?NSSize)=([df])\1\}$/,
      pattern: new RegExp('^(?:(?:CGSize|NSSize):\\s*)?' + geometryPair + '$') },
    3: { tag: 'rect', key: 'NS.rectval',
      encoding: /^\{(?:CGRect|_?NSRect)=\{(?:CGPoint|_?NSPoint)=([df])\1\}\{(?:CGSize|_?NSSize)=\1\1\}\}$/,
      pattern: new RegExp('^(?:(?:CGRect|NSRect):\\s*)?\\{\\s*' + geometryPair + '\\s*,\\s*' + geometryPair + '\\s*\\}$') },
  };

  function geometrySignature(type, description) {
    if (typeof description !== 'string' || description.length > 512) return null;
    const coordinates = type.pattern.exec(description);
    if (!coordinates || coordinates[0] !== description) return null;
    const parts = coordinates.slice(1);
    // Keep the decimal tokens so comparison cannot lose digits to JS Number rounding.
    return parts.every(part => Number.isFinite(Number(part))) ? [type.tag, ...parts] : null;
  }

  // Read only the bounded keyed archive when JSB hides NSValue selectors.
  function archivedGeometry(bytes, expectedType) {
    if (!bytes.startsWith('bplist00') || bytes.length < 40 || bytes.length > 4096) return null;
    const trailer = bytes.length - 32;
    const byte = index => bytes.charCodeAt(index);
    function uint(index, width, end) {
      if (!Number.isInteger(index) || index < 0 || !Number.isInteger(width) || width < 1 || width > 8 || index + width > end) throw new Error();
      let value = 0;
      for (let i = 0; i < width; i++) value = value * 256 + byte(index + i);
      if (!Number.isSafeInteger(value)) throw new Error();
      return value;
    }
    try {
      const offsets = byte(trailer + 6), refs = byte(trailer + 7);
      const count = uint(trailer + 8, 8, bytes.length);
      const top = uint(trailer + 16, 8, bytes.length);
      const table = uint(trailer + 24, 8, bytes.length);
      if (count < 1 || count > 128 || offsets < 1 || offsets > 8 || refs < 1 || refs > 8 ||
          table < 8 || table + offsets * count > trailer) return null;
      let remaining = 256;
      function read(ref, depth = 0) {
        if (--remaining < 0 || ref >= count || depth > 8) throw new Error();
        const markerAt = uint(table + offsets * ref, offsets, trailer);
        if (markerAt < 8 || markerAt >= table) throw new Error();
        const kind = byte(markerAt) >> 4;
        let length = byte(markerAt) & 15, pos = markerAt + 1;
        if (kind === 1) return uint(pos, 2 ** length, table);
        if (kind === 8) return { uid: uint(pos, length + 1, table) };
        if (length === 15) {
          const marker = byte(pos++);
          if ((marker >> 4) !== 1) throw new Error();
          const width = 2 ** (marker & 15);
          length = uint(pos, width, table);
          pos += width;
        }
        if (kind === 5 && pos + length <= table) return bytes.slice(pos, pos + length);
        if ((kind !== 10 && kind !== 13) || length > 32) throw new Error();
        const element = index => read(uint(pos + index * refs, refs, table), depth + 1);
        if (kind === 10) return Array.from({length}, (_, index) => element(index));
        const result = Object.create(null);
        for (let index = 0; index < length; index++) {
          const key = element(index);
          if (typeof key !== 'string' || key in result) throw new Error();
          result[key] = element(index + length);
        }
        return result;
      }
      const archive = read(top);
      if (archive.$archiver !== 'NSKeyedArchiver' || !Array.isArray(archive.$objects)) return null;
      const lookup = ref => ref && Number.isSafeInteger(ref.uid) ? archive.$objects[ref.uid] : undefined;
      const root = lookup(archive.$top?.root);
      const type = lookup(root?.$class);
      const special = root?.['NS.special'];
      const geometry = Number.isInteger(special) && geometryTypes[special];
      if (!geometry || (expectedType && geometry !== expectedType) || Object.keys(root).length !== 3 ||
          type?.$classname !== 'NSValue') return null;
      return geometrySignature(geometry, lookup(root[geometry.key]));
    } catch (_) {
      return null;
    }
  }

  function isGeometryNSValue(value) {
    const tag = Object.prototype.toString.call(value);
    return tag === '[object NSConcreteValue]' || tag === '[object NSValue]' ||
      (typeof NSValue !== 'undefined' && typeof value.isKindOfClass === 'function' && value.isKindOfClass(NSValue));
  }

  function nativeGeometry(value) {
    const encoding = typeof value.objCType === 'function' ? value.objCType() : value.objCType;
    let expectedType;
    if (encoding !== undefined) {
      expectedType = typeof encoding === 'string' &&
        Object.values(geometryTypes).find(type => type.encoding.exec(encoding)?.[0] === encoding);
      if (!expectedType) return null;
      if (typeof Database !== 'undefined' && typeof Database.transArrayToJSCompatible === 'function') {
        const projected = Database.transArrayToJSCompatible([value]);
        const signature = geometrySignature(expectedType, projected?.[0]);
        if (signature !== null) return signature;
      }
    }
    if (typeof NSKeyedArchiver === 'undefined' || typeof NSKeyedArchiver.archivedDataWithRootObject !== 'function') return null;
    const data = NSKeyedArchiver.archivedDataWithRootObject(value);
    const base64 = data && typeof data.base64Encoding === 'function' ? String(data.base64Encoding()) : '';
    if (!base64 || base64.length > 5464) return null;
    return archivedGeometry(fromBase64(base64), expectedType);
  }

  function identity(row, ignoreOwner = false) {
    function content(value, depth) {
      if (depth > 24) throw fieldUnreadable();
      value = scalar(value);
      if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
          Number.isFinite(value)) return value;
      if (typeof value !== 'object') throw fieldUnreadable();
      if (tagOf(value) === '[object Date]') {
        const ms = Date.prototype.getTime.call(value);
        if (!Number.isFinite(ms)) throw fieldUnreadable();
        return ['date', ms];
      }
      if (typeof NSDate !== 'undefined' && kindOf(value, NSDate)) {
        const sec = typeof value.timeIntervalSince1970 === 'function' ? value.timeIntervalSince1970() : value.timeIntervalSince1970;
        if (!Number.isFinite(sec)) throw fieldUnreadable();
        return ['nsdate', sec];
      }
      if (isGeometryNSValue(value)) {
        let signature = null;
        try { signature = nativeGeometry(value); } catch (_) { /* Reject unreadable native values. */ }
        if (signature === null) throw fieldUnreadable();
        return signature;
      }
      const data = encodedBytes(value);
      if (data !== null) return ['bytes', fromBase64(data)];
      if (Array.isArray(value) || (typeof NSArray !== 'undefined' && kindOf(value, NSArray))) {
        return ['array', Array.from(readList(value), item => content(item, depth + 1))];
      }
      return ['dictionary', rowKeys(value).sort().filter(name => depth !== 0 ||
        (name !== 'index' && (!ignoreOwner || !['noteid','noteId','commentId','commentid'].includes(name))))
        .map(name => [name, content(readField(value, name), depth + 1)])];
    }
    return JSON.stringify(content(row, 0));
  }
  function order(note, rows) {
    const host = raw(note);
    const state = typeof host.commentState === 'function' && host.commentState();
    const ids = state?.ok && String(state.noteid) === String(host.noteId) && state.comments?.length === rows.length ? state.comments : [];
    return rows.map((row,i) => JSON.stringify([ids[i]?.commentId ?? row.commentId ?? null, row.type, row.noteid, row.noteId, row.text, identity(row)]));
  }
  function snapshot(note) {
    const rows = comments(note);
    return JSON.stringify(order(note, rows).flatMap((entry, i) => protectedRow(rows[i]) ? [[i, entry]] : []));
  }
  function richBytes(row) {
    const data = readField(row, 'rtf');
    if (nullValue(data)) return null;
    const invalid = () => new Error('BRIDGE_SUMMARY_RTF_UNREADABLE');
    let bytes;
    try {
      const value = scalar(data);
      bytes = typeof value === 'string' ? value : fromBase64(encodedBytes(value));
    } catch (_) { throw invalid(); }
    if (!/^\{\\rtf[0-9]+(?=[\\{}\s])/.test(bytes)) throw invalid();
    let open = 0;
    for (let i = 0; i < bytes.length; i++) {
      const char = bytes[i];
      if (char === '\\') {
        if (++i >= bytes.length) throw invalid();
        if (bytes.slice(i, i + 3) === 'bin' && /[0-9]/.test(bytes[i + 3] || '')) {
          const match = /^bin([0-9]+) ?/.exec(bytes.slice(i));
          const count = Number(match[1]);
          if (!Number.isSafeInteger(count) || i + match[0].length + count >= bytes.length) throw invalid();
          i += match[0].length + count - 1;
        }
      } else if (char === '{') open++;
      else if (char === '}' && --open === 0) {
        if (/^[ \t\r\n]*$/.test(bytes.slice(i + 1))) return bytes;
        throw invalid();
      }
    }
    throw invalid();
  }
  const legacyHeaderKeys = new Set(['type', 'text', 'html', 'tag', 'medialst', 'rtf', 'index']);
  function matchesLegacyHeader(row, template) {
    const media = readField(row, 'medialst'), tag = readField(row, 'tag');
    return rowKeys(row).every(key => legacyHeaderKeys.has(key)) &&
      readField(row, 'type') === 'HtmlNote' && readField(row, 'html') === template.html &&
      readField(row, 'text') === readField(template, 'text') &&
      (nullValue(tag) || scalar(tag) === '') && (nullValue(media) ||
        ((Array.isArray(media) || (typeof NSArray !== 'undefined' && kindOf(media, NSArray))) && !readList(media).length));
  }
  function cardPlacement(note) {
    const host = raw(note);
    return [host.noteId, host.notebookId, host.summary, host.noteTitle ?? note.title,
      host.colorIndex, host.parentNote?.noteId, Array.from(host.childNotes || [], child => child.noteId)];
  }
  function assertTarget(note, params, deps) {
    const host = raw(note);
    if (host.summary !== true || params.allowSummary !== true) throw new Error('BRIDGE_SUMMARY_OPT_IN_REQUIRED');
    const book = deps?.currentNotebookId || (typeof MNUtil !== 'undefined' && MNUtil.currentNotebookId);
    if (!host.noteId || (params.noteId && String(host.noteId) !== params.noteId) || !book ||
        String(host.notebookId) !== String(book) || host.hidden || host.groupNoteId || host.flashcard ||
        (host.originNoteId && String(host.originNoteId) !== String(host.noteId))) throw new Error('BRIDGE_TARGET_UNAVAILABLE');
  }
  function run(note, params, template, deps, execute) {
    assertTarget(note, params, deps);
    const lookup = deps?.getNote || (id => Database.sharedInstance().getNoteById(id));
    const initial = snapshot(note);
    const before = JSON.stringify(order(note, comments(note)));
    const verify = () => {
      if (snapshot(note) !== initial) throw new Error('BRIDGE_SUMMARY_LINKS_CHANGED');
    };
    const boundary = () => comments(note).map(protectedRow).lastIndexOf(true) + 1;
    const checkSelection = (indices, slot) => {
      const rows = comments(note);
      if (indices.some(i => protectedRow(rows[i]))) throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
      if (indices.some(i => i < boundary()) || (slot != null && slot < boundary())) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
    };
    if (params.action === 'toNoExcerpt') throw new Error('BRIDGE_SUMMARY_MIGRATION_UNSAFE');
    if (params.action === 'removeExcerptComment') {
      if (params.mode !== 'preview') throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
      const result = execute(params);
      verify();
      return result;
    }
    // Only write an ordinary row after proving that the preceding native operation
    // produced exactly its planned order. This also stops swallowed host errors.
    function requireOrder(expected) {
      verify();
      if (JSON.stringify(order(note, comments(note))) !== JSON.stringify(expected)) throw new Error('BRIDGE_SUMMARY_WRITE_UNVERIFIED');
    }
    function appendAt(slot, write, matches) {
      const prior = order(note, comments(note));
      checkSelection([], slot);
      if (slot < prior.length && typeof note.moveCommentsByIndexArr !== 'function') throw new Error('BRIDGE_MOVE_COMMENTS_UNSUPPORTED');
      write();
      const rows = comments(note), tail = rows[prior.length];
      if (rows.length !== prior.length + 1 || !matches(tail) || protectedRow(tail)) throw new Error('BRIDGE_SUMMARY_APPEND_UNVERIFIED');
      const added = order(note, rows)[prior.length];
      requireOrder(prior.concat(added));
      if (slot < prior.length) {
        note.moveCommentsByIndexArr([prior.length], slot);
        prior.splice(slot, 0, added);
        requireOrder(prior);
      }
    }
    function removeAt(index) {
      const expected = order(note, comments(note));
      checkSelection([index]);
      expected.splice(index, 1);
      note.removeCommentByIndex(index);
      requireOrder(expected);
    }
    const ordinaryLink = row => row?.type === 'TextNote' && !row.markdown && !protectedRow(row) &&
      /^marginnote([34])app:\/\/note\/([A-Za-z0-9_-]+)$/i.exec(row.text);
    function appendLink(target, slot) {
      appendAt(slot, () => raw(note).appendNoteLink(raw(target)), row =>
        String(ordinaryLink(row)?.[2]).toUpperCase() === String(target.noteId).toUpperCase());
    }
    function renewLinks() {
      for (let index = comments(note).length - 1; index >= boundary(); index--) {
        const link = ordinaryLink(comments(note)[index]);
        if (!link) continue;
        const target = lookup(link[2]);
        if (!target) { removeAt(index); continue; }
        const dest = target.groupNoteId ? lookup(String(target.groupNoteId)) : target;
        if (!dest || (link[1] === '4' && dest.noteId === target.noteId)) continue;
        appendLink(dest, index + 1);
        removeAt(index);
      }
    }
    function ensureFields(type, typeName) {
      const configured = template.requireMakeCardTemplate(type.templateNoteId, typeName);
      const source = configured.MNComments ? configured : MNNote.new(configured, false);
      const fields = template.parseNoteComments(source).htmlCommentsObjArr.map(field => {
        const indices = template.getRawCommentIndicesForManagerIndices(source, [field.index]);
        if (indices.length !== 1) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
        const [index] = indices;
        const row = comments(source)[index];
        if (!row || row.type !== 'HtmlNote' || protectedRow(row) || !row.html || !row.text) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
        const rich = richBytes(row);
        if (rich === null) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
        return { row, index, rich };
      });
      if (!fields.length) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
      const name = row => row?.type === 'HtmlNote' && !protectedRow(row) && template.normalizeFieldName(row.text || '');
      const names = fields.map(field => name(field.row));
      if (names.includes('') || new Set(names).size !== fields.length) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_INVALID');
      const current = comments(note);
      const start = boundary();
      const plan = fields.flatMap((field, i) => {
        const found = current.flatMap((row, position) => name(row) === names[i] ? [position] : []);
        if (found.length > 1) throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_AMBIGUOUS');
        const old = found[0];
        if (old !== undefined && old < start) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
        if (old === undefined && params.repairExistingOnly === true) return [];
        if (old !== undefined && richBytes(current[old]) !== null) return [];
        if (old !== undefined && !matchesLegacyHeader(current[old], field.row)) {
          throw new Error('BRIDGE_SUMMARY_TEMPLATE_FIELD_UNRECOGNIZED');
        }
        const next = current.findIndex(row => names.slice(i + 1).includes(name(row)));
        const slot = old ?? (i === 0 ? start : next < 0 ? current.length : next);
        return [{ ...field, old, slot, name: names[i] }];
      });
      params.bridgeEvidence?.prepare(note, typeName, 'preserve',
        plan.filter(field => field.old !== undefined).map(field => field.name));
      if (!plan.length) return false;
      const db = typeof Database !== 'undefined' && typeof Database.sharedInstance === 'function'
        ? Database.sharedInstance() : null;
      const hasNativeClone = typeof db?.cloneNotesToTopic === 'function';
      if ((!hasNativeClone && typeof source.clone !== 'function') || typeof note.merge !== 'function' ||
          typeof note.moveCommentsByIndexArr !== 'function' || typeof note.removeCommentByIndex !== 'function') {
        throw new Error('BRIDGE_SUMMARY_RICH_TEMPLATE_UNSUPPORTED');
      }
      const placement = cardPlacement(note);
      const original = order(note, current);
      const isCopiedHeader = (row, field) => name(row) === field.name && row.html === field.row.html &&
        row.text === field.row.text && richBytes(row) === field.rich;
      const hostId = String(note.noteId), sourceId = String(source.noteId);
      const bookId = String(raw(note).notebookId);
      const inBook = (donor, id) => donor && String(raw(donor).noteId) === id && String(raw(donor).notebookId) === bookId;
      const standalone = donor => !raw(donor).summary && !raw(donor).groupNoteId && !raw(donor).hidden && !raw(donor).parentNote;
      const children = donor => Array.from(raw(donor).childNotes || []);
      const independent = donor => standalone(donor) && !children(donor).length;
      const validCopyId = id => id && id !== hostId && id !== sourceId;
      function treeIds(donor) {
        const seen = new Set();
        const pending = [donor];
        while (pending.length) {
          const current = pending.pop();
          const id = raw(current).noteId == null ? null : String(raw(current).noteId);
          if (!validCopyId(id) || !inBook(current, id) || seen.has(id)) {
            throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
          }
          seen.add(id);
          for (const child of children(current)) pending.push(child);
        }
        return seen;
      }
      let copyId, allocatedIds, expected, attemptedMerge = false, removingOld = false, failure, restored = false;
      try {
        let copy;
        if (hasNativeClone) {
          const allocatedId = db.cloneNotesToTopic([raw(source)], bookId)?.[0];
          copyId = allocatedId == null ? null : String(allocatedId);
          const donor = validCopyId(copyId) ? lookup(copyId) : null;
          if (!inBook(donor, copyId) || !standalone(donor)) throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
          allocatedIds = treeIds(donor);
          copy = MNNote.new(copyId, false);
          if (!inBook(copy, copyId) || !standalone(copy)) throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
          if (children(copy).length) {
            if (Array.from(treeIds(copy)).some(id => !allocatedIds.has(id))) throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
            copy.deleteDescendants();
          }
        } else {
          copy = source.clone(false);
          copyId = copy?.noteId == null ? null : String(copy.noteId);
        }
        if (!validCopyId(copyId) || !inBook(copy, copyId) || !independent(copy)) {
          throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
        }
        const selected = template.resolveClonedCommentIndicesBySourceIndices(source, plan.map(field => field.index), copy);
        if (selected.length !== plan.length ||
            selected.some((index, i) => !Number.isSafeInteger(index) || index < 0 || (i && index <= selected[i - 1]))) {
          throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
        }
        const keep = new Set(selected);
        copy.removeCommentsByIndexArr(comments(copy).flatMap((_, i) => keep.has(i) ? [] : [i]).reverse());
        const donor = comments(copy);
        if (donor.length !== plan.length || !plan.every((field, i) => isCopiedHeader(donor[i], field))) {
          throw new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_INVALID');
        }
        copy.title = '';
        requireOrder(original);
        attemptedMerge = true;
        note.merge(raw(copy));
        const merged = comments(note);
        const signature = order(note, merged);
        const afterPlacement = cardPlacement(note);
        const placementChanged = placement.flatMap((value, i) => JSON.stringify(value) === JSON.stringify(afterPlacement[i]) ? [] :
          [['noteId','notebookId','summary','title','colorIndex','parent','children'][i]]);
        const wrongHeader = plan.findIndex((field, i) => !isCopiedHeader(merged[current.length + i], field));
        if (merged.length !== current.length + plan.length || placementChanged.length || wrongHeader >= 0) {
          const failure = new Error('BRIDGE_SUMMARY_RICH_MERGE_UNVERIFIED');
          failure.detail = { placementChanged, expectedCount: current.length + plan.length, actualCount: merged.length, wrongHeader };
          throw failure;
        }
        requireOrder(original.concat(signature.slice(current.length)));
        const tokens = merged.map((_, index) => index);
        const obsolete = new Set();
        for (const [i, field] of plan.entries()) {
          const from = tokens.indexOf(current.length + i);
          const to = field.slot === current.length ? from : tokens.indexOf(field.slot);
          if (from !== to) {
            note.moveCommentsByIndexArr([from], to);
            tokens.splice(to, 0, ...tokens.splice(from, 1));
            requireOrder(tokens.map(index => signature[index]));
          }
          if (field.old !== undefined) obsolete.add(field.old);
        }
        for (let i = tokens.length - 1; i >= start; i--) {
          if (!obsolete.has(tokens[i])) continue;
          removingOld = true;
          note.removeCommentByIndex(i);
          tokens.splice(i, 1);
          requireOrder(tokens.map(index => signature[index]));
        }
        if (JSON.stringify(cardPlacement(note)) !== JSON.stringify(placement)) throw new Error('BRIDGE_SUMMARY_TARGET_CHANGED');
        expected = tokens.map(index => signature[index]);
      } catch (error) {
        failure = error;
        try {
          if (!attemptedMerge) {
            requireOrder(original);
            restored = true;
          } else if (!removingOld && JSON.stringify(cardPlacement(note)) === JSON.stringify(placement)) {
            const rows = comments(note);
            const added = rows.flatMap((row, i) => plan.some(field => isCopiedHeader(row, field)) ? [i] : []);
            const addedSet = new Set(added);
            if (added.length <= plan.length && added.every(i => i >= start) &&
                JSON.stringify(order(note, rows).filter((_, i) => !addedSet.has(i))) === JSON.stringify(original)) {
              for (const i of added.reverse()) removeAt(i);
              requireOrder(original);
              restored = true;
            }
          }
        } catch (_) { /* Preserve the original error and report that undo is required. */ }
      } finally {
        let cleanup = 'unverified';
        try {
          if (validCopyId(copyId)) {
            const descendantsGone = () => !allocatedIds ||
              Array.from(allocatedIds).every(id => id === copyId || !lookup(id));
            const remaining = lookup(copyId);
            if (!remaining && descendantsGone()) cleanup = 'absent';
            else if (inBook(remaining, copyId)) {
              if (attemptedMerge && String(raw(remaining).groupNoteId) === hostId && descendantsGone()) cleanup = 'consumed';
              else if (standalone(remaining)) {
                try {
                  if (independent(remaining)) {
                    const deleteNote = deps?.deleteNote || (id => db.deleteBookNote(id));
                    deleteNote(copyId);
                  } else if (allocatedIds && Array.from(treeIds(remaining)).every(id => allocatedIds.has(id))) {
                    db.deleteBookNoteTree(copyId);
                  }
                } catch (_) { /* Readback determines whether the delete took effect. */ }
                if (!lookup(copyId) && descendantsGone()) cleanup = 'removed';
              }
            }
          }
        } catch (_) { /* The caller needs a reliable readback before considering the donor cleaned. */ }
        if (cleanup === 'unverified' && !failure) failure = new Error('BRIDGE_SUMMARY_TEMPLATE_COPY_CLEANUP_UNVERIFIED');
        if (failure) {
          const detail = { ...failure.detail, donorCleanup: cleanup, requiresUndo: !restored || cleanup === 'unverified' };
          if (cleanup === 'unverified' && validCopyId(copyId)) detail.copyId = copyId;
          failure.detail = detail;
        }
      }
      if (failure) throw failure;
      requireOrder(expected);
      if (JSON.stringify(cardPlacement(note)) !== JSON.stringify(placement)) throw new Error('BRIDGE_SUMMARY_TARGET_CHANGED');
      return true;
    }
    let result, entered = false;
    template.runUndoGroupingWithoutGlobalDBRefresh(() => {
      assertTarget(note, params, deps);
      if (entered || before !== JSON.stringify(order(note, comments(note)))) throw new Error('BRIDGE_SUMMARY_STATE_CHANGED');
      entered = true;
      try {
        const action = params.action;
        if (action === 'makeCard' || action === 'ensureTemplateFields') {
          const making = action === 'makeCard';
          if (making) template.assertSynchronousMakeAvailable(note);
          const name = params.noteType || template.getNoteType(note, true) || template.getNoteTypeByColor(note.colorIndex);
          const type = Object.prototype.hasOwnProperty.call(template.types, name) && template.types[name];
          if (!type) throw new Error('BRIDGE_UNKNOWN_NOTE_TYPE');
          const fieldsChanged = ensureFields(type, name);
          const colorChanged = (making || params.setColor !== false) && Number.isFinite(Number(type.colorIndex)) &&
            note.colorIndex !== Number(type.colorIndex);
          if (colorChanged) note.colorIndex = Number(type.colorIndex);
          if (making) {
            template.changeTitle(note, false, name, {syncContainLinks:false, syncIndex:false});
            renewLinks();
            const parent = params.linkParentNote !== false && template.getFirstClassificationParentNote(note);
            if (parent && parent.noteId !== note.noteId && !comments(note).some(row => ordinaryLink(row)?.[2] === parent.noteId)) {
              appendLink(parent, comments(note).length);
            }
            if (params.addToReview !== false && template.shouldAutoAddToReview()) template.addToReview(note, params.reviewEverytime === true);
            const indexed = template.syncFinalMakeCardIndex(note, {indexSource:'main', showErrorHUD:false});
            if (!indexed?.success) throw new Error('BRIDGE_SUMMARY_INDEX_FAILED');
          }
          result = making || fieldsChanged || colorChanged ? note : { noteId: note.noteId, changed: false };
        } else if (action === 'renewLinks') {
          renewLinks();
          result = note;
        } else {
          let next = params;
          if (action === 'moveCommentToField') {
            const field = template.resolveFieldName(params.field, template.getNoteType(note));
            const parsed = template.parseNoteComments(note).htmlCommentsObjArr;
            const names = parsed.map(f => template.normalizeFieldName(f.text));
            const position = names.indexOf(template.normalizeFieldName(field));
            let offset;
            if (field === '摘录' || field === '摘录区') {
              offset = template.getFieldInsertionIndex(note, field, true);
            } else {
              if (position < 0 || names.lastIndexOf(names[position]) !== position) throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
              const at = entry => {
                const [i] = template.getRawCommentIndicesForManagerIndices(note, [entry.index]);
                const row = comments(note)[i];
                if (row?.type !== 'HtmlNote' || template.normalizeFieldName(row.text || '') !== template.normalizeFieldName(entry.text)) {
                  throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
                }
                return i;
              };
              checkSelection([], at(parsed[position]));
              offset = parsed[position + 1] ? at(parsed[position + 1]) : comments(note).length;
            }
            if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('BRIDGE_MOVE_TO_FIELD_FAILED');
            next = {...params, action:'moveComments', indices:[params.index === 'Z' ? comments(note).length : params.index], toIndex:offset};
          }
          checkSelection((next.indices || []).map(i => i - 1), next.toIndex);
          result = execute(next);
        }
      } finally { verify(); }
    }, {notebookId:raw(note).notebookId, feature:'mnknowledgebase.bridge.' + params.action, finalRefreshAfterDBChanged:true});
    if (!entered) throw new Error('BRIDGE_SUMMARY_UNDO_NOT_ENTERED');
    verify();
    if (params.action === 'makeCard' && params.focus) note.focusInMindMap(0.3);
    if (params.action === 'ensureTemplateFields' || (params.action === 'makeCard' && params.bridgeEvidence)) {
      const expected = JSON.stringify(order(note, comments(note)));
      const placement = JSON.stringify(cardPlacement(note));
      return { noteId: note.noteId, changed: result.changed,
        verifySaved(saved) {
          if (JSON.stringify(order(saved, comments(saved))) !== expected ||
              JSON.stringify(cardPlacement(saved)) !== placement) throw new Error('BRIDGE_SUMMARY_WRITE_UNVERIFIED');
        }
      };
    }
    return result;
  }
  function checkExtractSelection(note, indices) {
    const rows = comments(note), boundary = rows.map(protectedRow).lastIndexOf(true) + 1;
    if (indices.some(i => protectedRow(rows[i]))) throw new Error('BRIDGE_SUMMARY_LINK_PROTECTED');
    if (indices.some(i => i < boundary)) throw new Error('BRIDGE_SUMMARY_LINK_POSITION');
  }
  return { run, snapshot, checkExtractSelection, readRows: note => order(note, comments(note)), identity, richBytes };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KnowledgeBaseSummaryCard;
