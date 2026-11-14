    // 事件监听
    // ========================================
    function addClickHandler(node, handler) {
      if (!node) return;
      node.addEventListener('click', handler);
    }

    function closeDeleteConfirmPopover(options = {}) {
      const { restoreFocus = false } = options;
      if (!dom.deleteConfirmPopover || dom.deleteConfirmPopover.hidden) return false;
      dom.deleteConfirmPopover.hidden = true;
      if (dom.deleteBtn) {
        dom.deleteBtn.setAttribute('aria-expanded', 'false');
        if (restoreFocus && typeof dom.deleteBtn.focus === 'function') {
          dom.deleteBtn.focus({ preventScroll: true });
        }
      }
      return true;
    }

    function openDeleteConfirmPopover() {
      if (!dom.deleteConfirmPopover) {
        handleNormalDelete();
        return false;
      }
      const sorted = getUniqueSortedIndices(state.selectedIndices);
      if (sorted.length === 0) {
        showToast('请先选择评论');
        return false;
      }
      const { linkIndices } = typeof classifyDeleteIndices === 'function'
        ? classifyDeleteIndices(sorted)
        : { linkIndices: [] };
      if (dom.deletePopoverTitle) {
        dom.deletePopoverTitle.textContent = `移除已选 ${sorted.length} 条评论`;
      }
      if (dom.deleteBidirectionalHint) {
        dom.deleteBidirectionalHint.textContent = linkIndices.length > 0
          ? `含 ${linkIndices.length} 条链接评论，同步清理目标卡片反向链接`
          : '当前选择不含双向链接评论，效果等同仅移除';
      }
      dom.deleteConfirmPopover.hidden = false;
      if (dom.deleteBtn) {
        dom.deleteBtn.setAttribute('aria-expanded', 'true');
      }
      if (dom.deleteNormalOptionBtn && typeof dom.deleteNormalOptionBtn.focus === 'function') {
        requestAnimationFrame(() => {
          if (dom.deleteConfirmPopover && !dom.deleteConfirmPopover.hidden) {
            dom.deleteNormalOptionBtn.focus({ preventScroll: true });
          }
        });
      }
      return true;
    }

    function toggleDeleteConfirmPopover(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (!dom.deleteConfirmPopover) {
        handleNormalDelete();
        return;
      }
      if (!dom.deleteConfirmPopover.hidden) {
        closeDeleteConfirmPopover({ restoreFocus: true });
        return;
      }
      openDeleteConfirmPopover();
    }

    function attachDeleteButtonGestureHandlers() {
      if (!dom.deleteBtn) return;
      dom.deleteBtn.addEventListener('click', toggleDeleteConfirmPopover);
      if (dom.deleteNormalOptionBtn) {
        dom.deleteNormalOptionBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closeDeleteConfirmPopover({ restoreFocus: false });
          handleNormalDelete();
        });
      }
      if (dom.deleteBidirectionalOptionBtn) {
        dom.deleteBidirectionalOptionBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          closeDeleteConfirmPopover({ restoreFocus: false });
          handleBidirectionalDelete();
        });
      }
    }

    function getCommentManagerClickBindings() {
      return [
        [dom.manualSelectBtn, () => setSelectionMode('manual')],
        [dom.rangeSelectBtn, () => setSelectionMode('range')],
        [dom.autoNewBtn, selectAutoNewContent],
        [dom.last1Btn, () => selectLastN(1)],
        [dom.last2Btn, () => selectLastN(2)],
        [dom.rangeConfirmBtn, confirmRangeSelect],
        [dom.rangeCancelBtn, cancelRangeSelect],
        [dom.selectAllBtn, selectAll],
        [dom.invertBtn, invertSelection],
        [dom.clearBtn, clearSelection],
        [dom.refreshCurrentNoteBtn, requestCurrentNoteRefresh],
        [dom.moveBtn, () => handleAction('move')],
        [dom.extractBtn, () => handleAction('extract')],
        [dom.moveTopBtn, movePresetTop],
        [dom.moveBottomBtn, movePresetBottom],
        [dom.moveExcerptBottomBtn, movePresetExcerptBottom],
        [dom.moveProofTopBtn, () => movePresetProofBoundary('top')],
        [dom.moveProofBottomBtn, () => movePresetProofBoundary('bottom')],
        [dom.moveUpBtn, () => moveSelectionBySteps('up', 1)],
        [dom.moveDownBtn, () => moveSelectionBySteps('down', 1)],
        [dom.customMoveBtn, () => handleAction('move')],
        [dom.closeBtn, closeWindow],
        [dom.copyDisplayTextBtn, () => copyEditLinkFieldValue('displayText')],
        [dom.pasteDisplayTextBtn, () => pasteClipboardToEditLinkField('displayText')],
        [dom.useSelectionBtn, applyCurrentSelectionToEditDisplayText],
        [dom.copyLinkUrlBtn, () => copyEditLinkFieldValue('url')],
        [dom.pasteLinkUrlBtn, () => pasteClipboardToEditLinkField('url')],
        [dom.pasteReplacementMarkdownBtn, () => pasteClipboardToEditLinkField('replacementMarkdown')],
        [dom.editLinkCancelBtn, closeEditLinkModal],
        [dom.editLinkConfirmBtn, confirmEditLink],
        [dom.updateLinkBtn, handleUpdateLink],
        [dom.convertLinksToInlineBtn, convertSelectedLinksToInline],
        [dom.mergeInlineLinksBtn, openInlineMergeModal],
        [dom.mergeTextCommentsBtn, openTextMergeModal],
        [dom.batchDeleteBtn, openBatchDeleteModal],
        [dom.mergeInsertTextBtn, insertMergeBuilderText],
        [dom.mergeInsertInlineLinkBtn, insertMergeBuilderInlineLink],
        [dom.mergeClearBuilderBtn, clearMergeBuilder],
        [dom.mergeClearCookingBtn, clearMergeCookingText],
        [dom.mergeInlineCancelBtn, closeInlineMergeModal],
        [dom.mergeInlineConfirmBtn, confirmInlineMerge],
        [dom.textMergeLoadBtn, loadTextMergeMaterialsInOrder],
        [dom.textMergeRebuildBtn, rebuildTextMergeCookingText],
        [dom.textMergeClearBtn, clearTextMergeCookingText],
        [dom.mergeTextCancelBtn, closeTextMergeModal],
        [dom.mergeTextConfirmBtn, confirmTextMerge],
        [dom.batchDeleteCancelBtn, closeBatchDeleteModal],
        [dom.batchDeleteConfirmBtn, confirmBatchDelete],
        [dom.confirmModalCancelBtn, () => closeConfirmModal({ invokeCancel: true })],
        [dom.confirmModalConfirmBtn, handleConfirmModalConfirm],
        [dom.currentFieldChip, () => {
          state.fieldMoveMode = false;
          if (typeof refreshFieldMoveList === 'function') refreshFieldMoveList();
          openCompactToolsPanel('fields');
        }],
        [dom.ctxMergeTextBtn, openTextMergeModal],
        [dom.ctxMergeInlineBtn, openInlineMergeModal],
        [dom.ctxConvertInlineBtn, convertSelectedLinksToInline],
        [dom.ctxUpdateLinkBtn, handleUpdateLink],
        [dom.mergeAutoPairBtn, autoPairInlineMergeMaterials],
        [dom.mediaPreviewCloseBtn, () => { if (typeof closeMediaPreviewModal === 'function') closeMediaPreviewModal(); }],
        [dom.mediaPreviewPrevBtn, () => { if (typeof stepMediaPreview === 'function') stepMediaPreview(-1); }],
        [dom.mediaPreviewNextBtn, () => { if (typeof stepMediaPreview === 'function') stepMediaPreview(1); }],
        [dom.mediaPreviewZoomBtn, () => { if (typeof toggleMediaPreviewZoom === 'function') toggleMediaPreviewZoom(); }],
        [dom.mediaPreviewSelectBtn, () => { if (typeof toggleMediaPreviewCommentSelection === 'function') toggleMediaPreviewCommentSelection(); }],
        [dom.mediaPreviewLocateBtn, () => { if (typeof locateMediaPreviewComment === 'function') locateMediaPreviewComment(); }],
        [dom.mediaPreviewProofBtn, () => { if (typeof openMediaPreviewProofWorkbench === 'function') openMediaPreviewProofWorkbench(); }],
      ];
    }

    const MODAL_TRIGGER_BUTTON_IDS = new Set([
      'mergeInlineLinksBtn',
      'mergeTextCommentsBtn',
      'batchDeleteBtn',
    ]);

    function bindCommentManagerClickActions() {
      getCommentManagerClickBindings().forEach(([node, handler]) => addClickHandler(node, handler));
      addClickHandler(dom.mediaPreviewStage, (event) => {
        if (!event || (event.target !== dom.mediaPreviewImg && event.target !== dom.mediaPreviewStage)) return;
        if (typeof toggleMediaPreviewZoom === 'function') toggleMediaPreviewZoom();
      });
      addClickHandler(dom.cancelMoveBtn, () => {
        if (state.moveMode) {
          exitMoveMode();
        }
      });
      dom.compactToolTabs.forEach((button) => {
        addClickHandler(button, () => openCompactToolsPanel(button.dataset.compactPanel));
      });
      dom.compactPanelCloseButtons.forEach((button) => {
        addClickHandler(button, () => closeCompactToolsPanel());
      });
      addClickHandler(dom.compactPanelBackdrop, () => closeCompactToolsPanel());

      [dom.selectionToolsPanel, dom.organizeToolsPanel].forEach((panel) => {
        if (!panel) return;
        panel.addEventListener('click', (event) => {
          const actionButton = event.target && event.target.closest ? event.target.closest('.tool-btn') : null;
          if (!actionButton || actionButton.disabled) return;
          if (MODAL_TRIGGER_BUTTON_IDS.has(actionButton.id)) return;
          if (getVisibleManagedModals().length === 0) closeCompactToolsPanel({ restoreFocus: false });
        });
      });
    }

    function bindCommentManagerModalClosers() {
      if (dom.mediaPreviewModal) {
        dom.mediaPreviewModal.addEventListener('click', (event) => {
          if (event.target === dom.mediaPreviewModal && typeof closeMediaPreviewModal === 'function') {
            closeMediaPreviewModal();
          }
        });
      }
      if (dom.editLinkModal) {
        dom.editLinkModal.addEventListener('click', (event) => {
          if (event.target === dom.editLinkModal) closeEditLinkModal();
        });
      }
      if (dom.confirmModal) {
        dom.confirmModal.addEventListener('click', (event) => {
          if (event.target === dom.confirmModal) closeConfirmModal({ invokeCancel: true });
        });
      }
      if (dom.mergeInlineModal) {
        dom.mergeInlineModal.addEventListener('click', (event) => {
          if (event.target === dom.mergeInlineModal) closeInlineMergeModal();
        });
      }
      if (dom.mergeTextModal) {
        dom.mergeTextModal.addEventListener('click', (event) => {
          if (event.target === dom.mergeTextModal) closeTextMergeModal();
        });
      }
      if (dom.batchDeleteModal) {
        dom.batchDeleteModal.addEventListener('click', (event) => {
          if (event.target === dom.batchDeleteModal) closeBatchDeleteModal();
        });
      }
    }

    function bindCommentManagerEditInputs() {
      if (dom.editDisplayText) {
        dom.editDisplayText.addEventListener('keydown', handleEditLinkKeydown);
        dom.editDisplayText.addEventListener('input', updateEditLinkModalState);
      }
      if (dom.editLinkUrl) {
        dom.editLinkUrl.addEventListener('keydown', handleEditLinkKeydown);
        dom.editLinkUrl.addEventListener('input', updateEditLinkModalState);
      }
      if (dom.editReplacementMarkdown) {
        dom.editReplacementMarkdown.addEventListener('keydown', handleEditLinkKeydown);
        dom.editReplacementMarkdown.addEventListener('input', updateEditLinkModalState);
      }
      if (dom.mergeCookingText) {
        dom.mergeCookingText.addEventListener('input', updateMergeConfirmState);
        dom.mergeCookingText.addEventListener('keydown', (event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            if (dom.mergeInlineConfirmBtn && !dom.mergeInlineConfirmBtn.disabled) {
              event.preventDefault();
              confirmInlineMerge();
            }
          }
        });
      }
      if (dom.textMergeCookingText) {
        dom.textMergeCookingText.addEventListener('input', updateTextMergeConfirmState);
        dom.textMergeCookingText.addEventListener('keydown', (event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            if (dom.mergeTextConfirmBtn && !dom.mergeTextConfirmBtn.disabled) {
              event.preventDefault();
              confirmTextMerge();
            }
          }
        });
      }
      if (dom.textMergeCustomSeparator) {
        dom.textMergeCustomSeparator.addEventListener('input', handleTextMergeCustomSeparatorInput);
      }
      if (dom.batchDeleteTypeList) {
        dom.batchDeleteTypeList.addEventListener('change', updateBatchDeleteModalState);
      }
      if (dom.mergeInlinePreviewDetails) {
        dom.mergeInlinePreviewDetails.addEventListener('toggle', () => {
          if (dom.mergeInlinePreviewDetails.open) updateMergeConfirmState();
        });
      }
      if (dom.mergeTextPreviewDetails) {
        dom.mergeTextPreviewDetails.addEventListener('toggle', () => {
          if (dom.mergeTextPreviewDetails.open) updateTextMergeConfirmState();
        });
      }
    }

    function bindCommentManagerListListeners() {
      if (dom.commentsSection) {
        dom.commentsSection.addEventListener('scroll', handleCommentsScroll);
      }
      if (dom.commentsList) {
        dom.commentsList.addEventListener('click', handleCommentsListClick);
        dom.commentsList.addEventListener('dblclick', handleCommentsListDoubleClick);
        dom.commentsList.addEventListener('keydown', handleCommentsListKeydown);
        dom.commentsList.addEventListener('mouseover', syncCardInlineLinkHighlight);
        dom.commentsList.addEventListener('focusin', syncCardInlineLinkHighlight);
        dom.commentsList.addEventListener('mouseout', clearCardInlineLinkHighlights);
        dom.commentsList.addEventListener('focusout', clearCardInlineLinkHighlights);
        dom.commentsList.addEventListener('change', handleCommentsListChange);
        dom.commentsList.addEventListener('load', handleCommentMediaLoad, true);
        dom.commentsList.addEventListener('error', handleCommentMediaError, true);
        dom.commentsList.addEventListener('contextmenu', cancelFieldHeaderContextMenu);
        dom.commentsList.addEventListener('contextmenu', cancelHtmlMDGroupContextMenu);
        dom.commentsList.addEventListener('contextmenu', cancelQuickMoveContextMenu);
        dom.commentsList.addEventListener('contextmenu', cancelLinkLocateContextMenu);
        dom.commentsList.addEventListener('selectstart', cancelFieldHeaderContextMenu);
        dom.commentsList.addEventListener('dragstart', cancelFieldHeaderContextMenu);
        dom.commentsList.addEventListener('selectstart', cancelHtmlMDGroupContextMenu);
        dom.commentsList.addEventListener('dragstart', cancelHtmlMDGroupContextMenu);
        dom.commentsList.addEventListener('selectstart', cancelPressControlSelection);
        dom.commentsList.addEventListener('dragstart', cancelPressControlSelection);
        if (window.PointerEvent) {
          dom.commentsList.addEventListener('pointerdown', startFieldHeaderLongPress);
          dom.commentsList.addEventListener('pointerdown', startHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('pointerdown', startQuickMoveLongPress);
          dom.commentsList.addEventListener('pointerdown', startLinkLocateLongPress);
          dom.commentsList.addEventListener('pointermove', moveFieldHeaderLongPress);
          dom.commentsList.addEventListener('pointermove', moveHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('pointermove', moveQuickMoveLongPress);
          dom.commentsList.addEventListener('pointermove', moveLinkLocateLongPress);
          dom.commentsList.addEventListener('pointerup', endFieldHeaderLongPress);
          dom.commentsList.addEventListener('pointerup', endHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('pointerup', endQuickMoveLongPress);
          dom.commentsList.addEventListener('pointerup', endLinkLocateLongPress);
          dom.commentsList.addEventListener('pointercancel', () => {
            resetFieldHeaderLongPressState();
            resetHtmlMDGroupLongPressState();
            resetQuickMoveLongPress();
            resetLinkLocateLongPress();
          });
        } else {
          dom.commentsList.addEventListener('mousedown', startFieldHeaderLongPress);
          dom.commentsList.addEventListener('mousedown', startHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('mousedown', startQuickMoveLongPress);
          dom.commentsList.addEventListener('mousedown', startLinkLocateLongPress);
          dom.commentsList.addEventListener('mousemove', moveFieldHeaderLongPress);
          dom.commentsList.addEventListener('mousemove', moveHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('mousemove', moveQuickMoveLongPress);
          dom.commentsList.addEventListener('mousemove', moveLinkLocateLongPress);
          dom.commentsList.addEventListener('mouseup', endFieldHeaderLongPress);
          dom.commentsList.addEventListener('mouseup', endHtmlMDGroupLongPress);
          dom.commentsList.addEventListener('mouseup', endQuickMoveLongPress);
          dom.commentsList.addEventListener('mouseup', endLinkLocateLongPress);
          dom.commentsList.addEventListener('mouseleave', () => {
            resetFieldHeaderLongPressState();
            resetHtmlMDGroupLongPressState();
            resetQuickMoveLongPress();
            resetLinkLocateLongPress();
          });
          dom.commentsList.addEventListener('touchstart', startFieldHeaderLongPress, { passive: true });
          dom.commentsList.addEventListener('touchstart', startHtmlMDGroupLongPress, { passive: true });
          dom.commentsList.addEventListener('touchstart', startQuickMoveLongPress, { passive: false });
          dom.commentsList.addEventListener('touchstart', startLinkLocateLongPress, { passive: false });
          dom.commentsList.addEventListener('touchmove', moveFieldHeaderLongPress, { passive: true });
          dom.commentsList.addEventListener('touchmove', moveHtmlMDGroupLongPress, { passive: true });
          dom.commentsList.addEventListener('touchmove', moveQuickMoveLongPress, { passive: false });
          dom.commentsList.addEventListener('touchmove', moveLinkLocateLongPress, { passive: false });
          dom.commentsList.addEventListener('touchend', endFieldHeaderLongPress, { passive: true });
          dom.commentsList.addEventListener('touchend', endHtmlMDGroupLongPress, { passive: true });
          dom.commentsList.addEventListener('touchend', endQuickMoveLongPress, { passive: false });
          dom.commentsList.addEventListener('touchend', endLinkLocateLongPress, { passive: false });
          dom.commentsList.addEventListener('touchcancel', () => {
            resetFieldHeaderLongPressState();
            resetHtmlMDGroupLongPressState();
            resetQuickMoveLongPress();
            resetLinkLocateLongPress();
          }, { passive: true });
        }
      }
      if (dom.fieldNavList) {
        dom.fieldNavList.addEventListener('click', handleFieldNavClick);
      }
      if (dom.outlineRailList && typeof handleOutlineRailClick === 'function') {
        dom.outlineRailList.addEventListener('click', handleOutlineRailClick);
      }
      if (dom.mergeMaterialList) {
        dom.mergeMaterialList.addEventListener('click', handleMergeMaterialClick);
        dom.mergeMaterialList.addEventListener('dblclick', handleMergeMaterialDoubleClick);
        dom.mergeMaterialList.addEventListener('contextmenu', cancelMergeMaterialPressDefault);
        dom.mergeMaterialList.addEventListener('selectstart', cancelMergeMaterialPressDefault);
        dom.mergeMaterialList.addEventListener('dragstart', cancelMergeMaterialPressDefault);
        if (window.PointerEvent) {
          dom.mergeMaterialList.addEventListener('pointerdown', startMergeMaterialLongPress);
          dom.mergeMaterialList.addEventListener('pointerup', endMergeMaterialLongPress);
          dom.mergeMaterialList.addEventListener('pointercancel', endMergeMaterialLongPress);
        } else {
          dom.mergeMaterialList.addEventListener('mousedown', startMergeMaterialLongPress);
          dom.mergeMaterialList.addEventListener('mouseup', endMergeMaterialLongPress);
          dom.mergeMaterialList.addEventListener('mouseleave', endMergeMaterialLongPress);
          dom.mergeMaterialList.addEventListener('touchstart', startMergeMaterialLongPress, { passive: false });
          dom.mergeMaterialList.addEventListener('touchend', endMergeMaterialLongPress, { passive: false });
          dom.mergeMaterialList.addEventListener('touchcancel', endMergeMaterialLongPress, { passive: true });
        }
      }
      if (dom.textMergeMaterialList) {
        dom.textMergeMaterialList.addEventListener('click', handleTextMergeMaterialClick);
      }
      if (dom.textMergeSeparatorGroup) {
        dom.textMergeSeparatorGroup.addEventListener('click', handleTextMergeSeparatorClick);
      }
    }

    function bindCommentManagerWindowListeners() {
      window.addEventListener('resize', scheduleFieldHeaderPositionRefresh, { passive: true });
      window.addEventListener('resize', handleCompactLayoutResize, { passive: true });
      window.addEventListener('keydown', handleGlobalKeydown);
    }

    function attachEventListeners() {
      bindCommentManagerClickActions();
      attachDeleteButtonGestureHandlers();
      bindCommentManagerModalClosers();
      bindCommentManagerEditInputs();
      bindCommentManagerListListeners();
      bindCommentManagerWindowListeners();
    }
