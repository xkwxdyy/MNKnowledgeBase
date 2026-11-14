    function clearFieldHeaderClickTimer() {
	      if (fieldHeaderClickTimer) {
	        clearTimeout(fieldHeaderClickTimer);
	        fieldHeaderClickTimer = null;
	      }
	    }

    const FIELD_HEADER_LONG_PRESS_DURATION = 520;

// Pencil/stylus contacts get a wider hold window; finger and mouse retain the original timing.
function getLongPressDelay(event, baseMs) {
  const pointerType = String(event?.pointerType || '').toLowerCase();
  const touch = (event?.touches && event.touches[0]) || (event?.changedTouches && event.changedTouches[0]);
  const touchType = String(touch?.touchType || '').toLowerCase();
  return (pointerType === 'pen' || pointerType === 'stylus' || touchType === 'stylus')
    ? Math.min(Number(baseMs) + 220, 760)
    : Number(baseMs);
}
    const FIELD_HEADER_LONG_PRESS_MOVE_TOLERANCE = 10;
    const fieldHeaderLongPressState = {
      timer: null,
      pointerId: null,
      header: null,
      startPoint: null,
      handled: false,
    };
    const htmlMDGroupLongPressState = {
      timer: null,
      pointerId: null,
      header: null,
      startPoint: null,
      handled: false,
    };

    function extractFieldHeaderPointerPoint(event) {
      if (!event) return null;
      const touch = (event.touches && event.touches[0]) || (event.changedTouches && event.changedTouches[0]);
      if (touch) {
        return { x: touch.clientX, y: touch.clientY };
      }
      if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
        return { x: event.clientX, y: event.clientY };
      }
      return null;
    }

    function resetFieldHeaderLongPressState(options = {}) {
      const { preserveHandled = false } = options;
      if (fieldHeaderLongPressState.timer !== null) {
        clearTimeout(fieldHeaderLongPressState.timer);
        fieldHeaderLongPressState.timer = null;
      }
      if (!preserveHandled) {
        fieldHeaderLongPressState.handled = false;
      }
      fieldHeaderLongPressState.pointerId = null;
      fieldHeaderLongPressState.header = null;
      fieldHeaderLongPressState.startPoint = null;
    }

    function resetHtmlMDGroupLongPressState(options = {}) {
      const { preserveHandled = false } = options;
      if (htmlMDGroupLongPressState.timer !== null) {
        clearTimeout(htmlMDGroupLongPressState.timer);
        htmlMDGroupLongPressState.timer = null;
      }
      if (!preserveHandled) {
        htmlMDGroupLongPressState.handled = false;
      }
      htmlMDGroupLongPressState.pointerId = null;
      htmlMDGroupLongPressState.header = null;
      htmlMDGroupLongPressState.startPoint = null;
    }

    function resolveLongPressFieldHeader(target) {
      if (!target || typeof target.closest !== 'function' || !dom.commentsList) return null;
      const fieldHeader = target.closest('.field-header');
      if (!fieldHeader || !dom.commentsList.contains(fieldHeader)) return null;
      if (target.closest('.field-checkbox, .proof-structure-open-btn')) return null;
      if (target.closest('.field-fold-btn, .field-count, label')) return null;
      return fieldHeader;
    }

    function resolveLongPressHtmlMDGroupHeader(target) {
      if (!target || typeof target.closest !== 'function' || !dom.commentsList) return null;
      const groupHeader = target.closest('.htmlmd-group-header');
      if (!groupHeader || !dom.commentsList.contains(groupHeader)) return null;
      if (target.closest('.htmlmd-group-checkbox, label.comment-select-hit')) return null;
      return groupHeader;
    }

    function getHtmlMDGroupByHeaderElement(header) {
      if (!header) return null;
      const groupId = header.dataset.groupId;
      if (!groupId) return null;
      return (htmlMDGroupLookupById && htmlMDGroupLookupById.get(groupId)) || null;
    }

    function triggerFieldHeaderLongPress(fieldHeader) {
      const field = getFieldByHeaderElement(fieldHeader);
      if (!field || typeof field.index !== 'number' || field.index < 0) {
        resetFieldHeaderLongPressState();
        return;
      }

      clearFieldHeaderClickTimer();
      fieldHeaderLongPressState.timer = null;
      fieldHeaderLongPressState.handled = true;
      selectFieldComments(field);
      fieldHeader.classList.add('long-press-active');
      setTimeout(() => {
        fieldHeader.classList.remove('long-press-active');
      }, 240);
    }

    function triggerHtmlMDGroupLongPress(groupHeader) {
      const group = getHtmlMDGroupByHeaderElement(groupHeader);
      if (!group) {
        resetHtmlMDGroupLongPressState();
        return;
      }

      clearFieldHeaderClickTimer();
      htmlMDGroupLongPressState.timer = null;
      htmlMDGroupLongPressState.handled = true;
      selectHtmlMDGroupComments(group);
      groupHeader.classList.add('long-press-active');
      setTimeout(() => {
        groupHeader.classList.remove('long-press-active');
      }, 240);
    }

    function startFieldHeaderLongPress(event) {
      const fieldHeader = resolveLongPressFieldHeader(event && event.target);
      if (!fieldHeader) return;

      resetFieldHeaderLongPressState();
      fieldHeaderLongPressState.header = fieldHeader;
      fieldHeaderLongPressState.pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
      fieldHeaderLongPressState.startPoint = extractFieldHeaderPointerPoint(event);
      fieldHeaderLongPressState.timer = setTimeout(() => {
        triggerFieldHeaderLongPress(fieldHeader);
      }, getLongPressDelay(event, FIELD_HEADER_LONG_PRESS_DURATION));
    }

    function startHtmlMDGroupLongPress(event) {
      const groupHeader = resolveLongPressHtmlMDGroupHeader(event && event.target);
      if (!groupHeader) return;

      resetHtmlMDGroupLongPressState();
      htmlMDGroupLongPressState.header = groupHeader;
      htmlMDGroupLongPressState.pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
      htmlMDGroupLongPressState.startPoint = extractFieldHeaderPointerPoint(event);
      htmlMDGroupLongPressState.timer = setTimeout(() => {
        triggerHtmlMDGroupLongPress(groupHeader);
      }, getLongPressDelay(event, FIELD_HEADER_LONG_PRESS_DURATION));
    }

    function moveFieldHeaderLongPress(event) {
      if (fieldHeaderLongPressState.timer === null || !fieldHeaderLongPressState.startPoint) return;
      if (
        typeof event.pointerId === 'number'
        && fieldHeaderLongPressState.pointerId !== null
        && event.pointerId !== fieldHeaderLongPressState.pointerId
      ) {
        return;
      }

      const point = extractFieldHeaderPointerPoint(event);
      if (!point) return;
      if (
        Math.hypot(
          point.x - fieldHeaderLongPressState.startPoint.x,
          point.y - fieldHeaderLongPressState.startPoint.y
        ) > FIELD_HEADER_LONG_PRESS_MOVE_TOLERANCE
      ) {
        resetFieldHeaderLongPressState();
      }
    }

    function moveHtmlMDGroupLongPress(event) {
      if (htmlMDGroupLongPressState.timer === null || !htmlMDGroupLongPressState.startPoint) return;
      if (
        typeof event.pointerId === 'number'
        && htmlMDGroupLongPressState.pointerId !== null
        && event.pointerId !== htmlMDGroupLongPressState.pointerId
      ) {
        return;
      }

      const point = extractFieldHeaderPointerPoint(event);
      if (!point) return;
      if (
        Math.hypot(
          point.x - htmlMDGroupLongPressState.startPoint.x,
          point.y - htmlMDGroupLongPressState.startPoint.y
        ) > FIELD_HEADER_LONG_PRESS_MOVE_TOLERANCE
      ) {
        resetHtmlMDGroupLongPressState();
      }
    }

    function endFieldHeaderLongPress() {
      if (fieldHeaderLongPressState.handled) {
        return;
      }
      resetFieldHeaderLongPressState();
    }

    function endHtmlMDGroupLongPress() {
      if (htmlMDGroupLongPressState.handled) {
        return;
      }
      resetHtmlMDGroupLongPressState();
    }

    function cancelFieldHeaderContextMenu(event) {
      const fieldHeader = resolveLongPressFieldHeader(event && event.target);
      if (!fieldHeader) return;
      stopDelegatedEvent(event);
    }

    function cancelHtmlMDGroupContextMenu(event) {
      const groupHeader = resolveLongPressHtmlMDGroupHeader(event && event.target);
      if (!groupHeader) return;
      stopDelegatedEvent(event);
    }

	    function getFieldByHeaderElement(header) {
	      if (!header) return null;
	      const fieldId = header.dataset.fieldId;
	      if (!fieldId) return null;
	      if (fieldLookupById && fieldLookupById.has(fieldId)) {
	        return fieldLookupById.get(fieldId);
	      }
	      return (state.fields || []).find((field) => (field.uid || getFieldUID(field)) === fieldId) || null;
	    }

	    function parseCommentIndexFromCard(card) {
	      if (!card) return NaN;
	      const value = parseInt(card.dataset.index, 10);
	      return Number.isNaN(value) ? NaN : value;
	    }

    function safeDecodeURIComponent(value) {
      if (typeof value !== 'string') return '';
      try {
        return decodeURIComponent(value);
      } catch (error) {
        return value;
      }
    }

    const QUICK_MOVE_LONG_PRESS_DURATION = 520;
    const QUICK_MOVE_LONG_PRESS_MOVE_TOLERANCE = 10;
    const quickMoveLongPressState = {
      timer: null,
      pointerId: null,
      startPoint: null,
      button: null,
      consumeClick: false,
      consumeResetTimer: null,
    };

    const LINK_LOCATE_LONG_PRESS_DURATION = 520;
    const LINK_LOCATE_LONG_PRESS_MOVE_TOLERANCE = 10;
    const linkLocateLongPressState = {
      timer: null,
      pointerId: null,
      startPoint: null,
      button: null,
      consumeClick: false,
      consumeButton: null,
      consumeResetTimer: null,
    };

    function extractPointerPoint(event) {
      if (!event) return null;
      const touch = (event.touches && event.touches[0]) || (event.changedTouches && event.changedTouches[0]);
      if (touch) return { x: touch.clientX, y: touch.clientY };
      if (typeof event.clientX === 'number' && typeof event.clientY === 'number') {
        return { x: event.clientX, y: event.clientY };
      }
      return null;
    }

    function suppressControlPressDefaults(event) {
      if (!event) return;
      if (event.cancelable !== false) {
        event.preventDefault();
      }
      event.stopPropagation();
      const target = event.target && event.target.closest
        ? event.target.closest('.quick-move-btn, .link-locate-btn')
        : null;
      if (target && target.setPointerCapture && typeof event.pointerId === 'number') {
        try {
          target.setPointerCapture(event.pointerId);
        } catch (_) {
          // Some WebViews throw if capture is already released.
        }
      }
      if (window.getSelection) {
        const selection = window.getSelection();
        if (selection && selection.removeAllRanges) selection.removeAllRanges();
      }
    }

    function releaseControlPressCapture(event) {
      if (!event) return;
      const target = event.target && event.target.closest
        ? event.target.closest('.quick-move-btn, .link-locate-btn')
        : null;
      if (!target) return;
      if (event.cancelable !== false) {
        event.preventDefault();
      }
      event.stopPropagation();
      if (target && target.releasePointerCapture && typeof event.pointerId === 'number') {
        try {
          target.releasePointerCapture(event.pointerId);
        } catch (_) {
          // Pointer capture may already be released after cancel/leave.
        }
      }
      if (window.getSelection) {
        const selection = window.getSelection();
        if (selection && selection.removeAllRanges) selection.removeAllRanges();
      }
    }

    function resetQuickMoveLongPress(options = {}) {
      const { keepConsumeClick = false } = options;
      if (quickMoveLongPressState.timer !== null) {
        clearTimeout(quickMoveLongPressState.timer);
        quickMoveLongPressState.timer = null;
      }
      if (quickMoveLongPressState.button) {
        quickMoveLongPressState.button.classList.remove('long-press-active');
      }
      quickMoveLongPressState.pointerId = null;
      quickMoveLongPressState.startPoint = null;
      quickMoveLongPressState.button = null;
      if (!keepConsumeClick) {
        quickMoveLongPressState.consumeClick = false;
        if (quickMoveLongPressState.consumeResetTimer !== null) {
          clearTimeout(quickMoveLongPressState.consumeResetTimer);
          quickMoveLongPressState.consumeResetTimer = null;
        }
      }
    }

    function scheduleQuickMoveConsumeReset() {
      if (quickMoveLongPressState.consumeResetTimer !== null) {
        clearTimeout(quickMoveLongPressState.consumeResetTimer);
      }
      quickMoveLongPressState.consumeResetTimer = setTimeout(() => {
        quickMoveLongPressState.consumeClick = false;
        quickMoveLongPressState.consumeResetTimer = null;
      }, 700);
    }

    function resolveQuickMoveButton(target) {
      const button = target && target.closest ? target.closest('.quick-move-btn') : null;
      if (!button || !dom.commentsList || !dom.commentsList.contains(button)) return null;
      return button;
    }

    function startQuickMoveLongPress(event) {
      const button = resolveQuickMoveButton(event && event.target);
      if (!button || button.disabled) return;

      suppressControlPressDefaults(event);
      resetQuickMoveLongPress();
      quickMoveLongPressState.pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
      quickMoveLongPressState.startPoint = extractPointerPoint(event);
      quickMoveLongPressState.button = button;
      button.classList.add('long-press-active');

      quickMoveLongPressState.timer = setTimeout(() => {
        const commentIndex = parseInt(button.dataset.index, 10);
        const direction = button.dataset.direction === 'up' ? 'up' : 'down';
        quickMoveLongPressState.consumeClick = true;
        if (!Number.isNaN(commentIndex)) {
          if (typeof triggerRowQuickMoveToEdge === 'function') {
            triggerRowQuickMoveToEdge(commentIndex, direction);
          } else {
            quickMoveSingleCommentToEdge(commentIndex, direction);
          }
        }
        scheduleQuickMoveConsumeReset();
        resetQuickMoveLongPress({ keepConsumeClick: true });
      }, getLongPressDelay(event, QUICK_MOVE_LONG_PRESS_DURATION));
    }

    function moveQuickMoveLongPress(event) {
      if (quickMoveLongPressState.timer === null || !quickMoveLongPressState.startPoint) return;
      suppressControlPressDefaults(event);
      if (typeof event.pointerId === 'number'
        && quickMoveLongPressState.pointerId !== null
        && event.pointerId !== quickMoveLongPressState.pointerId) {
        return;
      }
      const point = extractPointerPoint(event);
      if (!point) return;
      if (Math.hypot(point.x - quickMoveLongPressState.startPoint.x, point.y - quickMoveLongPressState.startPoint.y) > QUICK_MOVE_LONG_PRESS_MOVE_TOLERANCE) {
        resetQuickMoveLongPress();
      }
    }

    function endQuickMoveLongPress(event) {
      if (quickMoveLongPressState.consumeClick) {
        releaseControlPressCapture(event);
        return;
      }
      const button = quickMoveLongPressState.button;
      const shouldClickMove = quickMoveLongPressState.timer !== null && button && !button.disabled;
      releaseControlPressCapture(event);
      if (shouldClickMove) {
        const commentIndex = parseInt(button.dataset.index, 10);
        const direction = button.dataset.direction === 'up' ? 'up' : 'down';
        resetQuickMoveLongPress({ keepConsumeClick: true });
        quickMoveLongPressState.consumeClick = true;
        scheduleQuickMoveConsumeReset();
        if (!Number.isNaN(commentIndex)) {
          if (typeof triggerRowQuickMove === 'function') {
            triggerRowQuickMove(commentIndex, direction);
          } else {
            quickMoveSingleComment(commentIndex, direction);
          }
        }
        return;
      }
      resetQuickMoveLongPress();
    }

    function cancelQuickMoveContextMenu(event) {
      const button = resolveQuickMoveButton(event && event.target);
      if (!button) return;
      stopDelegatedEvent(event);
    }

    function resetLinkLocateLongPress(options = {}) {
      const { keepConsumeClick = false } = options;
      if (linkLocateLongPressState.timer !== null) {
        clearTimeout(linkLocateLongPressState.timer);
        linkLocateLongPressState.timer = null;
      }
      if (linkLocateLongPressState.button) {
        linkLocateLongPressState.button.classList.remove('long-press-active');
      }
      linkLocateLongPressState.pointerId = null;
      linkLocateLongPressState.startPoint = null;
      linkLocateLongPressState.button = null;
      if (!keepConsumeClick) {
        linkLocateLongPressState.consumeClick = false;
        linkLocateLongPressState.consumeButton = null;
        if (linkLocateLongPressState.consumeResetTimer !== null) {
          clearTimeout(linkLocateLongPressState.consumeResetTimer);
          linkLocateLongPressState.consumeResetTimer = null;
        }
      }
    }

    function scheduleLinkLocateConsumeReset() {
      if (linkLocateLongPressState.consumeResetTimer !== null) {
        clearTimeout(linkLocateLongPressState.consumeResetTimer);
      }
      linkLocateLongPressState.consumeResetTimer = setTimeout(() => {
        linkLocateLongPressState.consumeClick = false;
        linkLocateLongPressState.consumeButton = null;
        linkLocateLongPressState.consumeResetTimer = null;
      }, 700);
    }

    function resolveLinkLocateButton(target) {
      if (!target || typeof target.closest !== 'function' || !dom.commentsList) return null;
      const dedicatedButton = target.closest('.link-locate-btn');
      if (dedicatedButton && dom.commentsList.contains(dedicatedButton)) {
        return dedicatedButton;
      }
      if (target.closest('button, summary, input, label, a, .comment-row-menu')) return null;
      const portalNode = target.closest('.link-target[data-note-id]:not([data-note-id=""]), .link-subitem[data-note-id]:not([data-note-id=""])');
      if (!portalNode || !dom.commentsList.contains(portalNode)) return null;
      return portalNode;
    }

    function startLinkLocateLongPress(event) {
      const button = resolveLinkLocateButton(event && event.target);
      if (!button) return;

      const isDedicatedButton = button.classList.contains('link-locate-btn');
      if (isDedicatedButton) {
        suppressControlPressDefaults(event);
      }
      resetLinkLocateLongPress();
      linkLocateLongPressState.pointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
      linkLocateLongPressState.startPoint = extractPointerPoint(event);
      linkLocateLongPressState.button = button;
      button.classList.add('long-press-active');

      linkLocateLongPressState.timer = setTimeout(() => {
        const noteId = button.dataset.noteId;
        const title = button.dataset.linkedTitle || '';
        linkLocateLongPressState.consumeClick = true;
        linkLocateLongPressState.consumeButton = button;
        if (noteId) {
          locateLinkedCard(noteId, {
            floatWindow: true,
            sourceNode: button,
            title,
          });
          const openMenu = button.closest && button.closest('details.comment-row-menu[open]');
          if (openMenu) openMenu.open = false;
        }
        scheduleLinkLocateConsumeReset();
        resetLinkLocateLongPress({ keepConsumeClick: true });
      }, getLongPressDelay(event, LINK_LOCATE_LONG_PRESS_DURATION));
    }

    function moveLinkLocateLongPress(event) {
      if (linkLocateLongPressState.timer === null || !linkLocateLongPressState.startPoint) return;
      if (linkLocateLongPressState.button && linkLocateLongPressState.button.classList.contains('link-locate-btn')) {
        suppressControlPressDefaults(event);
      }
      if (typeof event.pointerId === 'number'
        && linkLocateLongPressState.pointerId !== null
        && event.pointerId !== linkLocateLongPressState.pointerId) {
        return;
      }
      const point = extractPointerPoint(event);
      if (!point) return;
      if (Math.hypot(point.x - linkLocateLongPressState.startPoint.x, point.y - linkLocateLongPressState.startPoint.y) > LINK_LOCATE_LONG_PRESS_MOVE_TOLERANCE) {
        resetLinkLocateLongPress();
      }
    }

    function endLinkLocateLongPress(event) {
      if (linkLocateLongPressState.button && linkLocateLongPressState.button.classList.contains('link-locate-btn')) {
        releaseControlPressCapture(event);
      }
      if (linkLocateLongPressState.timer !== null) {
        resetLinkLocateLongPress();
      }
    }

    function cancelLinkLocateContextMenu(event) {
      const button = resolveLinkLocateButton(event && event.target);
      if (!button) return;
      stopDelegatedEvent(event);
    }

    function cancelPressControlSelection(event) {
      const target = event && event.target;
      const button = target && target.closest ? target.closest('.quick-move-btn, .link-locate-btn') : null;
      if (!button || !dom.commentsList || !dom.commentsList.contains(button)) return;
      stopDelegatedEvent(event);
      if (window.getSelection) {
        const selection = window.getSelection();
        if (selection && selection.removeAllRanges) selection.removeAllRanges();
      }
    }

    function normalizeCommentIndex(index) {
      const parsed = Number(index);
      return Number.isFinite(parsed) ? parsed : NaN;
    }

    function getCommentIndicesFromComments(comments) {
      return (Array.isArray(comments) ? comments : [])
        .map((comment) => normalizeCommentIndex(comment && comment.index))
        .filter((index) => !Number.isNaN(index));
    }

    function replaceSelection(indexCollection) {
      const nextSelection = Array.isArray(indexCollection)
        && indexCollection.some((item) => item && typeof item === 'object')
        ? getUniqueSortedIndices(getCommentIndicesFromComments(indexCollection))
        : getUniqueSortedIndices(indexCollection);
      state.selectedIndices.clear();
      nextSelection.forEach((index) => state.selectedIndices.add(index));
      return nextSelection;
    }

    function getAppendTargetIndex() {
      const comments = Array.isArray(state.comments) ? state.comments : [];
      return comments.length;
    }

    function getCommentIndexAtPosition(position, options = {}) {
      const comments = Array.isArray(state.comments) ? state.comments : [];
      const parsedPosition = parseInt(position, 10);
      const { fallbackToAppend = false } = options;

      if (Number.isNaN(parsedPosition) || parsedPosition < 0) {
        return NaN;
      }

      if (parsedPosition < comments.length) {
        return normalizeCommentIndex(comments[parsedPosition] && comments[parsedPosition].index);
      }

      if (fallbackToAppend) {
        return getAppendTargetIndex();
      }

      return NaN;
    }

    function getCommentIndicesBetween(startIndex, endIndex) {
      const startPosition = getCommentPositionByIndex(startIndex);
      const endPosition = getCommentPositionByIndex(endIndex);

      if (startPosition < 0 || endPosition < 0) {
        return [];
      }

      const rangeStart = Math.min(startPosition, endPosition);
      const rangeEnd = Math.max(startPosition, endPosition);
      return getCommentIndicesFromComments(state.comments.slice(rangeStart, rangeEnd + 1));
    }

    function getFieldCommentIndices(field) {
      return getCommentIndicesFromComments(field && field.comments);
    }

    function rebuildCommentLookup() {
      const nextMap = new Map();
      const nextPositionMap = new Map();
      (state.comments || []).forEach((comment, arrayIndex) => {
        if (!comment) return;
        const commentIndex = normalizeCommentIndex(comment.index);
        if (!Number.isNaN(commentIndex)) {
          nextMap.set(commentIndex, comment);
          nextPositionMap.set(commentIndex, arrayIndex);
          return;
        }
        nextMap.set(arrayIndex, comment);
        nextPositionMap.set(arrayIndex, arrayIndex);
      });
      commentLookupByIndex = nextMap;
      commentPositionByIndex = nextPositionMap;
    }

    function rebuildFieldLookup() {
      const nextMap = new Map();
      (state.fields || []).forEach((field) => {
        if (!field) return;
        const fieldId = field.uid || getFieldUID(field);
        if (!fieldId) return;
        nextMap.set(fieldId, field);
      });
      fieldLookupById = nextMap;
      rebuildHtmlMDGroupLookup();
    }

    function rebuildHtmlMDGroupLookup() {
      const nextMap = new Map();
      (state.fields || []).forEach((field) => {
        const groups = Array.isArray(field && field.htmlMDGroups) ? field.htmlMDGroups : [];
        groups.forEach((group) => {
          if (group && group.uid) {
            nextMap.set(group.uid, group);
          }
        });
      });
      htmlMDGroupLookupById = nextMap;
    }

    function handleCommentsListChange(event) {
      if (state.pendingMutations.size || (typeof workspaceShiftClick !== 'undefined' && workspaceShiftClick)) return;
      const groupCheckbox = event.target.closest('.htmlmd-group-checkbox');
      if (groupCheckbox && dom.commentsList.contains(groupCheckbox)) {
        event.stopPropagation();
        const header = groupCheckbox.closest('.htmlmd-group-header');
        const group = getHtmlMDGroupByHeaderElement(header);
        if (!group) return;
        selectHtmlMDGroupComments(group);
        return;
      }

      const fieldCheckbox = event.target.closest('.field-checkbox');
      if (fieldCheckbox && dom.commentsList.contains(fieldCheckbox)) {
        event.stopPropagation();
        const header = fieldCheckbox.closest('.field-header');
        const field = getFieldByHeaderElement(header);
        if (!field) return;
        toggleFieldSelection(field);
        return;
	      }

	      const checkbox = event.target.closest('.comment-checkbox');
	      if (!checkbox || !dom.commentsList.contains(checkbox)) return;

	      const card = checkbox.closest('.comment-card');
	      const commentIndex = parseCommentIndexFromCard(card);
	      if (Number.isNaN(commentIndex)) return;

	      if (state.selectionMode === 'manual') {
	        toggleSelection(commentIndex);
        state.selectionAnchor = commentIndex;
	      } else {
	        checkbox.checked = state.selectedIndices.has(commentIndex);
	      }
	    }

	    function stopDelegatedEvent(event) {
      if (!event) return;
      event.preventDefault();
      event.stopPropagation();
    }

    function handleFieldHeaderClickTarget(target, event) {
      const fieldHeader = target.closest('.field-header');
      if (!fieldHeader || !dom.commentsList.contains(fieldHeader)) return false;
      if (target.closest('.field-checkbox, .field-fold-btn, label.comment-select-hit')) return true;

      const proofStructureButton = target.closest('.proof-structure-open-btn');
      if (proofStructureButton) {
        stopDelegatedEvent(event);
        clearFieldHeaderClickTimer();
        resetFieldHeaderLongPressState();
        const fieldName = String(proofStructureButton.dataset.fieldName || fieldHeader.dataset.field || '').trim();
        if (!state.noteId || !fieldName || !window.Bridge || typeof Bridge.openProofStructureWorkbench !== 'function') {
          showToast('结构图入口尚未就绪');
          return true;
        }
        Bridge.openProofStructureWorkbench(state.noteId, fieldName);
        return true;
      }

      const fieldCountBadge = target.closest('.field-count');
      if (fieldCountBadge) {
        stopDelegatedEvent(event);
        clearFieldHeaderClickTimer();
        resetFieldHeaderLongPressState();
        const field = getFieldByHeaderElement(fieldHeader);
        if (field) {
          selectFieldComments(field);
        }
        return true;
      }

      if (fieldHeaderLongPressState.handled && fieldHeaderLongPressState.header === fieldHeader) {
        stopDelegatedEvent(event);
        resetFieldHeaderLongPressState();
        return true;
      }

      const field = getFieldByHeaderElement(fieldHeader);
      if (!field) return true;

      clearFieldHeaderClickTimer();
      const isCustomField = (typeof field.index === 'number' && field.index >= 0);
      if (state.selectionMode === 'range' && isCustomField) {
        stopDelegatedEvent(event);
        handleRangeSelectField(field);
        return true;
      }

      stopDelegatedEvent(event);
      const fieldId = fieldHeader.dataset.fieldId || (field.uid || (typeof getFieldUID === 'function' ? getFieldUID(field) : ''));
      if (fieldId && state.collapsedFields) {
        if (state.collapsedFields.has(fieldId)) {
          state.collapsedFields.delete(fieldId);
        } else {
          state.collapsedFields.add(fieldId);
        }
        if (typeof applyCommentFilters === 'function') {
          applyCommentFilters();
        }
      }
      return true;
    }

    function toggleHtmlMDGroupCollapsed(groupHeader) {
      if (!groupHeader || !groupHeader.dataset.groupId) return;
      const groupId = groupHeader.dataset.groupId;
      const groupNode = groupHeader.closest('.htmlmd-group');
      const nextCollapsed = !(groupNode && groupNode.classList.contains('collapsed'));

      if (nextCollapsed) {
        htmlMDGroupCollapsedIds.add(groupId);
      } else {
        htmlMDGroupCollapsedIds.delete(groupId);
      }

      if (groupNode) {
        groupNode.classList.toggle('collapsed', nextCollapsed);
      }
      syncHtmlMDGroupCollapseVisibility();
      if (typeof updateCommentWorkspaceUI === 'function') updateCommentWorkspaceUI();
      scheduleFieldHeaderPositionRefresh();
    }

    function handleHtmlMDGroupHeaderClickTarget(target, event) {
      const groupHeader = target.closest('.htmlmd-group-header');
      if (!groupHeader || !dom.commentsList.contains(groupHeader)) return false;
      if (target.closest('.htmlmd-group-checkbox, label.comment-select-hit')) return true;

      if (htmlMDGroupLongPressState.handled && htmlMDGroupLongPressState.header === groupHeader) {
        stopDelegatedEvent(event);
        resetHtmlMDGroupLongPressState();
        return true;
      }

      stopDelegatedEvent(event);
      toggleHtmlMDGroupCollapsed(groupHeader);
      return true;
    }

    function handleInsertPointClickTarget(target, event) {
      const insertPoint = target.closest('.insert-point');
      if (!insertPoint || !dom.commentsList.contains(insertPoint)) return false;

      stopDelegatedEvent(event);
      if (!state.moveMode) return true;

      const targetIndex = parseInt(insertPoint.dataset.targetIndex, 10);
      if (Number.isNaN(targetIndex)) return true;

      handleInsertPointClick(targetIndex);
      return true;
    }

    function handleQuickMoveClickTarget(target, event) {
      const quickMoveBtn = target.closest('.quick-move-btn');
      if (!quickMoveBtn || !dom.commentsList.contains(quickMoveBtn)) return false;

      stopDelegatedEvent(event);
      if (quickMoveBtn.disabled) return true;
      if (quickMoveLongPressState.consumeClick) {
        quickMoveLongPressState.consumeClick = false;
        return true;
      }

      const commentIndex = parseInt(quickMoveBtn.dataset.index, 10);
      const direction = quickMoveBtn.dataset.direction === 'up' ? 'up' : 'down';
      if (!Number.isNaN(commentIndex)) {
        if (typeof triggerRowQuickMove === 'function') {
          triggerRowQuickMove(commentIndex, direction);
        } else {
          quickMoveSingleComment(commentIndex, direction);
        }
      }
      return true;
    }

    function toggleCommentPreview(card, expandBtn) {
      const preview = card.querySelector('.comment-preview');
      if (!preview) return;
      preview.classList.toggle('collapsed');
      expandBtn.textContent = preview.classList.contains('collapsed') ? '展开' : '收起';
    }

    function handleExpandButtonTarget(target, card, event) {
      const expandBtn = target.closest('.expand-btn');
      if (!expandBtn) return false;
      stopDelegatedEvent(event);
      toggleCommentPreview(card, expandBtn);
      return true;
    }

    function closeContainingRowMenu(node, options = {}) {
      if (!node || typeof node.closest !== 'function') return;
      const openMenu = node.closest('details.comment-row-menu[open]');
      if (!openMenu) return;
      openMenu.open = false;
      if (options.focusSummary) {
        const summary = openMenu.querySelector('summary');
        if (summary && typeof summary.focus === 'function') {
          summary.focus({ preventScroll: true });
        }
      }
    }

    function handleMarginNoteLinkTarget(target, event) {
      const mnLink = target.closest('.mn-link');
      if (!mnLink) return false;
      stopDelegatedEvent(event);
      const noteId = mnLink.dataset.noteId;
      if (noteId) {
        locateLinkedCard(noteId, {
          floatWindow: !!(event && event.altKey),
          sourceNode: mnLink,
          title: mnLink.textContent || '',
        });
      }
      return true;
    }

    function handleLocateButtonTarget(target, event) {
      const locateBtn = target.closest('.link-locate-btn');
      if (!locateBtn) return false;
      stopDelegatedEvent(event);
      if (linkLocateLongPressState.consumeClick) {
        const shouldConsume = linkLocateLongPressState.consumeButton === locateBtn;
        resetLinkLocateLongPress();
        if (shouldConsume) return true;
      }
      const noteId = locateBtn.dataset.noteId;
      closeContainingRowMenu(locateBtn, { focusSummary: true });
      if (!noteId) return true;
      const card = locateBtn.closest('.comment-card');
      const linkTargetNode = card && card.querySelector ? card.querySelector('.link-target') : null;
      const title = (linkTargetNode && linkTargetNode.dataset.linkedTitle) || '';
      locateLinkedCard(noteId, {
        floatWindow: !!(event && event.altKey),
        sourceNode: linkTargetNode || locateBtn,
        title,
      });
      return true;
    }

    function handleEditButtonTarget(target, event) {
      const editBtn = target.closest('.link-edit-btn');
      if (!editBtn) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(editBtn, { focusSummary: true });
      const commentIndex = parseInt(editBtn.dataset.commentIndex, 10);
      const linkIndex = parseInt(editBtn.dataset.linkIndex, 10);
      if (Number.isNaN(commentIndex) || Number.isNaN(linkIndex)) return true;
      const displayText = safeDecodeURIComponent(editBtn.dataset.displayText || '');
      const linkUrl = safeDecodeURIComponent(editBtn.dataset.linkUrl || '');
      showEditLinkModal(commentIndex, linkIndex, displayText, linkUrl);
      return true;
    }

    function handleUpdateButtonTarget(target, event) {
      const updateBtn = target.closest('.link-update-btn');
      if (!updateBtn) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(updateBtn, { focusSummary: true });
      const commentIndex = parseInt(updateBtn.dataset.commentIndex, 10);
      const rawLinkIndex = updateBtn.dataset.linkIndex;
      const linkIndex = rawLinkIndex === undefined ? undefined : parseInt(rawLinkIndex, 10);
      if (Number.isNaN(commentIndex) || (rawLinkIndex !== undefined && Number.isNaN(linkIndex))) return true;
      handleUpdateSingleLink(commentIndex, linkIndex);
      return true;
    }

    function handlePlaceholderReplaceButtonTarget(target, event) {
      const replaceBtn = target.closest('.placeholder-replace-btn');
      if (!replaceBtn) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(replaceBtn, { focusSummary: true });
      const commentIndex = parseInt(replaceBtn.dataset.commentIndex, 10);
      const rawLinkIndex = replaceBtn.dataset.linkIndex;
      const linkIndex = rawLinkIndex === undefined ? undefined : parseInt(rawLinkIndex, 10);
      if (Number.isNaN(commentIndex) || (rawLinkIndex !== undefined && Number.isNaN(linkIndex))) return true;
      handlePlaceholderReplaceSingleLink(commentIndex, linkIndex);
      return true;
    }

    function handleIndexedCommentActionButton(target, selector, event, handler) {
      const button = target.closest(selector);
      if (!button) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(button, { focusSummary: true });
      const commentIndex = parseInt(button.dataset.index, 10);
      if (!Number.isNaN(commentIndex)) {
        handler(commentIndex);
      }
      return true;
    }

    function handleMediaThumbnailTarget(target, card, event) {
      if (state.selectionMode === 'range' || state.moveMode) return false;
      const thumbnail = target.closest('.thumbnail');
      if (!thumbnail || !card.contains(thumbnail)) return false;
      stopDelegatedEvent(event);
      const commentIndex = parseCommentIndexFromCard(card);
      if (Number.isNaN(commentIndex)) return true;
      const mediaIndex = parseInt(thumbnail.dataset.mediaIndex || '0', 10) || 0;
      if (typeof openMediaPreviewModal === 'function') {
        openMediaPreviewModal(commentIndex, mediaIndex, thumbnail);
      }
      return true;
    }

    function handleLinkPortalTarget(target, card, event) {
      if (state.selectionMode === 'range' || state.moveMode) return false;
      if (target.closest('button, a, input, label, summary, .comment-row-menu')) return false;

      const subitem = target.closest('.link-subitem');
      if (subitem && card.contains(subitem)) {
        stopDelegatedEvent(event);
        if (linkLocateLongPressState.consumeClick) {
          const shouldConsume = linkLocateLongPressState.consumeButton === subitem;
          resetLinkLocateLongPress();
          if (shouldConsume) return true;
        }
        const noteId = subitem.dataset.noteId || '';
        if (noteId) {
          locateLinkedCard(noteId, {
            floatWindow: !!(event && event.altKey),
            sourceNode: subitem,
            title: subitem.dataset.linkedTitle || '',
          });
          return true;
        }
        const commentIndex = parseInt(subitem.dataset.commentIndex, 10);
        const linkIndex = parseInt(subitem.dataset.linkIndex, 10);
        if (!Number.isNaN(commentIndex) && !Number.isNaN(linkIndex)) {
          const displayText = safeDecodeURIComponent(subitem.dataset.displayText || '');
          const linkUrl = safeDecodeURIComponent(subitem.dataset.linkUrl || '');
          showEditLinkModal(commentIndex, linkIndex, displayText, linkUrl);
        }
        return true;
      }

      const linkTarget = target.closest('.link-target');
      if (linkTarget && card.contains(linkTarget)) {
        const noteId = linkTarget.dataset.noteId || '';
        if (!noteId) return false;
        stopDelegatedEvent(event);
        if (linkLocateLongPressState.consumeClick) {
          const shouldConsume = linkLocateLongPressState.consumeButton === linkTarget;
          resetLinkLocateLongPress();
          if (shouldConsume) return true;
        }
        locateLinkedCard(noteId, {
          floatWindow: !!(event && event.altKey),
          sourceNode: linkTarget,
          title: linkTarget.dataset.linkedTitle || '',
        });
        return true;
      }

      return false;
    }

    function handleRowMoveButtonTarget(target, event) {
      const button = target.closest('.row-move-btn');
      if (!button) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(button);
      if (button.disabled) return true;
      const commentIndex = parseInt(button.dataset.index, 10);
      if (Number.isNaN(commentIndex)) return true;
      const action = button.dataset.rowMove;
      if (action === 'up' || action === 'down') {
        if (typeof triggerRowQuickMove === 'function') triggerRowQuickMove(commentIndex, action);
        else quickMoveSingleComment(commentIndex, action);
      }
      else if (action === 'field-top' || action === 'field-bottom') moveSingleCommentToFieldEdge(commentIndex, action === 'field-top' ? 'top' : 'bottom');
      else if (action === 'destination') openMoveDestinationForComment(commentIndex);
      return true;
    }

    function handleMediaOpenPreviewButtonTarget(target, card, event) {
      const previewBtn = target.closest('.media-open-preview-btn');
      if (!previewBtn) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(previewBtn, { focusSummary: false });
      const commentIndex = parseCommentIndexFromCard(card);
      if (!Number.isNaN(commentIndex) && typeof openMediaPreviewModal === 'function') {
        const thumb = card && card.querySelector ? card.querySelector('.thumbnail') : null;
        openMediaPreviewModal(commentIndex, 0, thumb || previewBtn);
      }
      return true;
    }

    function handleRowDeleteSingleButtonTarget(target, event) {
      const removeBtn = target.closest('.row-delete-single-btn');
      if (!removeBtn) return false;
      stopDelegatedEvent(event);
      closeContainingRowMenu(removeBtn, { focusSummary: false });
      const commentIndex = parseInt(removeBtn.dataset.index, 10);
      if (Number.isNaN(commentIndex)) return true;
      replaceSelection([commentIndex]);
      updateUI();
      if (typeof handleNormalDelete === 'function') {
        handleNormalDelete();
      }
      return true;
    }

    function handleCommentCardActionClick(target, card, event) {
      if (handleRowMoveButtonTarget(target, event)) return true;
      if (handleMediaOpenPreviewButtonTarget(target, card, event)) return true;
      if (handleRowDeleteSingleButtonTarget(target, event)) return true;
      if (handleExpandButtonTarget(target, card, event)) return true;
      if (handleMarginNoteLinkTarget(target, event)) return true;
      if (handleLocateButtonTarget(target, event)) return true;
      if (handlePlaceholderReplaceButtonTarget(target, event)) return true;
      if (handleUpdateButtonTarget(target, event)) return true;
      if (handleEditButtonTarget(target, event)) return true;
      if (handleIndexedCommentActionButton(target, '.copy-comment-btn', event, copyCommentText)) return true;
      if (handleIndexedCommentActionButton(target, '.row-copy-comment-btn', event, copyCommentText)) return true;
      if (handleIndexedCommentActionButton(target, '.pin-comment-btn', event, pinCommentText)) return true;
      if (handleLinkPortalTarget(target, card, event)) return true;
      return false;
    }

    function hasActiveUserTextSelection() {
      const getter = (typeof window !== 'undefined' && window && typeof window.getSelection === 'function')
        ? () => window.getSelection()
        : ((typeof document !== 'undefined' && document && typeof document.getSelection === 'function') ? () => document.getSelection() : null);
      if (!getter) return false;
      const selection = getter();
      if (!selection || selection.isCollapsed === true) return false;
      return String(selection.toString ? selection.toString() : '').trim().length > 0;
    }

    function handleCommentCardSelectionClick(target, card, event) {
      if (target.closest('.comment-checkbox')) return true;

      const commentIndex = parseCommentIndexFromCard(card);
      if (Number.isNaN(commentIndex)) return true;

      if (state.selectionMode === 'range') {
        handleRangeSelect(commentIndex);
        return true;
      }

      if (
        state.selectionMode === 'manual'
        && !state.moveMode
        && !target.closest('button, summary, label, input, a, .mn-link, .external-link, .link-subitem, .link-target, .comment-row-menu, .comment-order-controls, .comment-select-hit, .comment-drag-handle')
      ) {
        if (event && event.shiftKey && state.selectionAnchor != null && typeof getVisibleCommentIndices === 'function') {
          const indices = getVisibleCommentIndices();
          const a = indices.indexOf(state.selectionAnchor);
          const b = indices.indexOf(commentIndex);
          if (a >= 0 && b >= 0) {
            if (typeof window !== 'undefined' && window && typeof window.getSelection === 'function') {
              const sel = window.getSelection();
              if (sel && typeof sel.removeAllRanges === 'function') sel.removeAllRanges();
            }
            indices.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((i) => state.selectedIndices.add(i));
            updateUI();
            return true;
          }
        }
        if (hasActiveUserTextSelection()) {
          return false;
        }
        toggleSelection(commentIndex);
        state.selectionAnchor = commentIndex;
        return true;
      }

      return false;
    }

    function handleCommentsListClick(event) {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;

      const retryButton = target.closest('[data-empty-retry]');
      if (retryButton && dom.commentsList && dom.commentsList.contains(retryButton)) {
        stopDelegatedEvent(event);
        requestCurrentNoteRefresh();
        return;
      }

      if (typeof handleWorkspaceListClick === 'function' && handleWorkspaceListClick(event)) return;
      if (handleHtmlMDGroupHeaderClickTarget(target, event)) return;
      if (handleFieldHeaderClickTarget(target, event)) return;
      if (handleInsertPointClickTarget(target, event)) return;
      if (handleQuickMoveClickTarget(target, event)) return;

      const card = target.closest('.comment-card');
      if (!card || !dom.commentsList.contains(card)) return;

      if (handleCommentCardActionClick(target, card, event)) return;
      handleCommentCardSelectionClick(target, card, event);
    }

    function handleCommentsListKeydown(event) {
      if (!event || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (state.pendingMutations.size || state.isCommentsRendering) return;

      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      const tagName = String(target.tagName || '').toUpperCase();
      if (tagName === 'BUTTON' || tagName === 'INPUT' || tagName === 'SUMMARY' || tagName === 'A' || tagName === 'SELECT' || tagName === 'TEXTAREA') {
        return;
      }

      const fieldCountBadge = target.closest('.field-count[role="button"]');
      if (fieldCountBadge && dom.commentsList && dom.commentsList.contains(fieldCountBadge)) {
        handleFieldHeaderClickTarget(fieldCountBadge, event);
        return;
      }

      const insertPoint = target.closest('.insert-point');
      if (insertPoint && dom.commentsList && dom.commentsList.contains(insertPoint)) {
        handleInsertPointClickTarget(insertPoint, event);
        return;
      }

      const card = target.closest('.comment-card');
      if (!card || !dom.commentsList || !dom.commentsList.contains(card)) return;

      const portal = target.closest('.link-subitem[role="button"], .link-target[role="button"]');
      if (portal) {
        handleLinkPortalTarget(portal, card, event);
      }
    }

    let highlightedInlineLinkNodes = [];
    function clearCardInlineLinkHighlights() {
      if (!highlightedInlineLinkNodes.length) return;
      highlightedInlineLinkNodes.forEach((node) => {
        if (node && node.classList) {
          node.classList.remove('is-linked-highlight');
        }
      });
      highlightedInlineLinkNodes = [];
    }

    function syncCardInlineLinkHighlight(event) {
      const target = event && event.target;
      if (!target || typeof target.closest !== 'function') {
        clearCardInlineLinkHighlights();
        return;
      }
      const card = target.closest('.comment-card');
      if (!card || !dom.commentsList || !dom.commentsList.contains(card)) {
        clearCardInlineLinkHighlights();
        return;
      }

      const subitem = target.closest('.link-subitem');
      const inlineLink = subitem ? null : target.closest('.mn-link, .external-link');
      if (!subitem && !inlineLink) {
        clearCardInlineLinkHighlights();
        return;
      }

      clearCardInlineLinkHighlights();
      const previewLinks = Array.from(card.querySelectorAll('.comment-preview .mn-link, .comment-preview .external-link'));
      const subitems = Array.from(card.querySelectorAll('.link-subitem'));
      if (!previewLinks.length || !subitems.length) return;

      const toHighlight = [];
      if (subitem) {
        toHighlight.push(subitem);
        const linkIndex = parseInt(subitem.dataset.linkIndex || '-1', 10);
        const noteId = subitem.dataset.noteId || '';
        if (linkIndex >= 0 && previewLinks[linkIndex]) {
          toHighlight.push(previewLinks[linkIndex]);
        } else if (noteId) {
          previewLinks.forEach((anchor) => {
            if (anchor.dataset && anchor.dataset.noteId === noteId) {
              toHighlight.push(anchor);
            }
          });
        }
      } else if (inlineLink) {
        toHighlight.push(inlineLink);
        const anchorIndex = previewLinks.indexOf(inlineLink);
        const noteId = inlineLink.dataset ? (inlineLink.dataset.noteId || '') : '';
        if (anchorIndex >= 0 && subitems[anchorIndex]) {
          toHighlight.push(subitems[anchorIndex]);
        } else if (noteId) {
          subitems.forEach((row) => {
            if (row.dataset && row.dataset.noteId === noteId) {
              toHighlight.push(row);
            }
          });
        }
      }

      toHighlight.forEach((node) => {
        if (node && node.classList) {
          node.classList.add('is-linked-highlight');
          highlightedInlineLinkNodes.push(node);
        }
      });
    }

	    function handleCommentsListDoubleClick(event) {
	      const target = event.target;
	      if (target.closest('.proof-structure-open-btn')) return;
	      const fieldHeader = target.closest('.field-header');
	      if (!fieldHeader || !dom.commentsList.contains(fieldHeader)) return;
	      if (target.closest('.field-checkbox, .field-fold-btn, .field-count, label')) return;

	      const field = getFieldByHeaderElement(fieldHeader);
	      if (!field) return;
	      if (typeof field.index !== 'number' || field.index < 0) return;

	      clearFieldHeaderClickTimer();
	      event.preventDefault();
	      event.stopPropagation();
	      selectFieldComments(field);
	    }

    // ========================================
