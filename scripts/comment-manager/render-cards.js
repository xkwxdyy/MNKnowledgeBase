    // 创建评论卡片
    // ========================================
    // 界面控件统一使用 24px 线条图标；评论内容自带的 HtmlMD 标记符号不在此列。
    const UI_ICON_PATHS = {
      text: '<path d="M6 6h12M12 6v13M9 19h6"/>',
      tag: '<path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16"/>',
      image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m20 16-4.5-4.5L7 19"/>',
      pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
      link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
      html: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
      audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
      blank: '<rect x="5" y="5" width="14" height="14" rx="2" stroke-dasharray="3 3"/>',
      unknown: '<circle cx="12" cy="12" r="8"/><path d="M9.8 9.5a2.3 2.3 0 0 1 4.4.8c0 1.6-2.2 2-2.2 3.5M12 16.5h.01"/>',
      comment: '<path d="M5 5h14v10H9l-4 4z"/>',
      copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>',
      pin: '<path d="M9 4h6l-1 5 3 3H7l3-3z"/><path d="M12 12v8"/>',
      locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
      refresh: '<path d="M19 12a7 7 0 1 1-2-4.9"/><path d="M19 4v4h-4"/>',
      replace: '<path d="M4 9h12l-3-3M20 15H8l3 3"/>',
      edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
      up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
      down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
      top: '<path d="M5 4h14M12 20V8M6 14l6-6 6 6"/>',
      bottom: '<path d="M5 20h14M12 4v12M6 10l6 6 6-6"/>',
      more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
      chevron: '<path d="m8 10 4 4 4-4"/>',
      field: '<path d="M4 6h16M4 12h10M4 18h7"/>',
      fieldIn: '<path d="M4 12h11M11 7l5 5-5 5M20 5v14"/>',
      move: '<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"/>',
      grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3"/>',
      search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
      close: '<path d="M6 6l12 12M18 6 6 18"/>',
      check: '<path d="m5 12 4.5 4.5L19 7"/>',
      range: '<path d="M8 4H5v16h3M16 4h3v16h-3"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      invert: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor"/>',
      merge: '<path d="M6 4v5a5 5 0 0 0 5 5h7M15 11l3 3-3 3M6 20v-3"/>',
      convert: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
      extract: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
      trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    };

    function uiIcon(name, size = 18) {
      const paths = UI_ICON_PATHS[name] || UI_ICON_PATHS.comment;
      return `<svg class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    }

    function hydrateUiIcons(root = document) {
      root.querySelectorAll('[data-icon]').forEach((node) => {
        if (node.querySelector('svg')) return;
        node.insertAdjacentHTML('afterbegin', uiIcon(node.dataset.icon, Number(node.dataset.iconSize) || 18));
      });
    }

    function supportsCopyButton(comment) {
      return !!comment && (comment.originalType === 'TextNote' || comment.originalType === 'HtmlNote');
    }

    function supportsPinButton(comment) {
      return !!comment && comment.originalType === 'TextNote';
    }

    function createCommentHeaderHTML(comment, options = {}) {
      const {
        icon = 'comment',
        label = '评论',
        includeIndex = true,
        allowCopy = false,
        allowPin = false,
      } = options;

      const actions = [];
      if (allowCopy && supportsCopyButton(comment)) {
        actions.push(`<button class="copy-comment-btn" data-index="${comment.index}" title="复制文本" aria-label="复制文本">${uiIcon('copy')}</button>`);
      }
      if (allowPin && supportsPinButton(comment)) {
        actions.push(`<button class="pin-comment-btn" data-index="${comment.index}" title="Pin 到 MNPinner（文本）" aria-label="Pin 到 MNPinner">${uiIcon('pin')}</button>`);
      }

      const safeIndex = escapeHtml(String(comment.index));
      const safeLabel = escapeHtml(label);

      return `
        <div class="comment-header">
          <input type="checkbox" class="comment-checkbox">
          <span class="comment-icon">${UI_ICON_PATHS[icon] ? uiIcon(icon, 16) : escapeHtml(icon)}</span>
          ${includeIndex ? `<span class="comment-index">${safeIndex}</span>` : ''}
          <span class="comment-type-label">${safeLabel}</span>
          ${actions.join('')}
        </div>
      `;
    }

    function shouldCollapseCommentPreview(text) {
      return String(text || '').length > COMMENT_PREVIEW_COLLAPSE_THRESHOLD;
    }

    function createPreviewBlockHTML(contentHtml, options = {}) {
      const {
        plainText = '',
        allowHtml = false,
        extraContent = '',
        previewClass = '',
        collapsible = true,
      } = options;

      const needExpand = collapsible && shouldCollapseCommentPreview(plainText);
      const previewClassName = previewClass ? ` ${previewClass}` : '';
      return `
        <div class="comment-content">
          <div class="comment-preview${previewClassName} ${needExpand ? 'collapsed' : ''}"${allowHtml ? ' data-allow-html="true"' : ''}>
            ${contentHtml}
          </div>
          ${needExpand ? '<button class="expand-btn">展开</button>' : ''}
          ${extraContent}
        </div>
      `;
    }

    function createImagePreviewHTML(imageSrc, options = {}) {
      const {
        alt = '图片评论',
        missingText = '图片数据缺失',
        errorText = '图片加载失败',
        extraClass = '',
      } = options;

      if (!imageSrc) {
        return `
          <div class="comment-content">
            <div class="comment-preview">${escapeHtml(missingText)}</div>
          </div>
        `;
      }

      const safeAlt = escapeHtml(alt);
      const safeErrorText = escapeHtml(errorText);
      const extraClassName = extraClass ? ` ${extraClass}` : '';

      return `
        <div class="comment-content">
          <div class="comment-preview">
            <img src="${imageSrc}" class="thumbnail${extraClassName}" alt="${safeAlt}" data-media-kind="image" data-media-index="0" tabindex="0" role="button" ${COMMENT_MEDIA_ERROR_ATTR}="${safeErrorText}">
          </div>
        </div>
      `;
    }

    function createMarkdownLinkSubitemsHTML(comment) {
      const links = Array.isArray(comment && comment.markdownLinks) ? comment.markdownLinks : [];
      if (links.length === 0) return '';

      const linkItems = links.map((link, idx) => {
        const subitemHint = link.noteId
          ? '单击：在主脑图显示；Alt+单击或长按：在浮动窗口显示'
          : '点击编辑链接';
        return `
        <div class="link-subitem"
             data-comment-index="${comment.index}"
             data-link-index="${idx}"
             data-note-id="${escapeHtml(link.noteId || '')}"
             data-linked-title="${escapeHtml(link.linkedNoteTitle || link.displayText || '')}"
             data-display-text="${encodeURIComponent(link.displayText || '')}"
             data-link-url="${encodeURIComponent(link.url || '')}"
             tabindex="0"
             role="button"
             title="${subitemHint}">
          <span class="link-index">${idx + 1}.</span>
          <span class="link-display-text">[${escapeHtml(link.displayText)}]</span>
          <span class="link-arrow">→</span>
          <span class="link-target-title">${escapeHtml(link.linkedNoteTitle)}</span>
          <span class="link-subitem-hint" aria-hidden="true">${link.noteId ? '定位' : '编辑'}</span>
          <div class="link-actions">
            ${link.noteId ? `<button class="link-locate-btn" data-note-id="${escapeHtml(link.noteId)}" title="单击：在主脑图显示；长按：在浮动窗口显示" aria-label="显示链接目标">${uiIcon('locate')}</button>` : ''}
            <button class="link-update-btn"
                    data-comment-index="${comment.index}"
                    data-link-index="${idx}"
                    title="读取剪贴板链接并更新当前链接"
                    aria-label="更新当前链接">${uiIcon('refresh')}</button>
            ${link.noteId ? `<button class="placeholder-replace-btn"
                    data-comment-index="${comment.index}"
                    data-link-index="${idx}"
                    title="占位替换：更新链接并删除旧目标卡片"
                    aria-label="占位替换并删除旧卡片">${uiIcon('replace')}</button>` : ''}
            <button class="link-edit-btn"
                    data-comment-index="${comment.index}"
                    data-link-index="${idx}"
                    data-display-text="${encodeURIComponent(link.displayText || '')}"
                    data-link-url="${encodeURIComponent(link.url || '')}"
                    title="编辑链接" aria-label="编辑链接">${uiIcon('edit')}</button>
          </div>
        </div>
      `;
      }).join('');

      return `
        <div class="link-subitems-container">
          <div class="link-subitems-header">链接子项 (${links.length})</div>
          <div class="link-subitems-list">${linkItems}</div>
        </div>
      `;
    }

    function normalizeMarkdownCommentRawText(text) {
      let cleanText = text || '';
      if (cleanText.startsWith('- ')) {
        cleanText = cleanText.slice(2);
      }
      return cleanText;
    }

    function resolveMarkdownCommentRenderer(comment) {
      const cleanText = normalizeMarkdownCommentRawText(comment && comment.text);
      if (cleanText.startsWith('<span')) {
        return createHtmlMarkdownCardContent;
      }
      return createMarkdownCardContent;
    }

    function normalizeImageSource(imageValue, fallbackMimeType = 'image/jpeg') {
      if (!imageValue) return '';
      const raw = String(imageValue).trim();
      if (!raw) return '';
      if (/^data:/i.test(raw)) return raw;
      return `data:${fallbackMimeType};base64,${raw}`;
    }

    function getCommentMediaSources(comment) {
      const sources = [];
      const imageSource = normalizeImageSource(
        comment && comment.imageBase64,
        (comment && comment.imageMimeType) || 'image/jpeg',
      );
      const drawingSource = comment && comment.drawingPreviewDataURI
        ? String(comment.drawingPreviewDataURI).trim()
        : '';
      if (imageSource) sources.push({ kind: 'image', src: imageSource });
      if (drawingSource && drawingSource !== imageSource) {
        sources.push({ kind: 'drawing', src: drawingSource });
      }
      return sources;
    }

    function createCommentMediaPreviewHTML(comment, options = {}) {
      const {
        alt = '评论媒体',
        missingText = '媒体数据缺失',
        errorText = '媒体加载失败',
        extraClass = '',
      } = options;
      const sources = getCommentMediaSources(comment);
      const drawingPending = comment && comment.drawingPreviewPending === true;
      const drawingError = comment && comment.drawingPreviewError
        ? String(comment.drawingPreviewError)
        : '';
      if (sources.length === 0) {
        const statusText = drawingPending
          ? '手写内容正在转换，完成后将自动刷新'
          : drawingError
            ? `手写内容加载失败：${drawingError}`
            : missingText;
        const statusClass = drawingPending ? ' media-converting' : (drawingError ? ' media-error' : '');
        return `
          <div class="comment-content">
            <div class="comment-preview${statusClass}">${escapeHtml(statusText)}</div>
          </div>
        `;
      }

      const safeErrorText = escapeHtml(errorText);
      const extraClassName = extraClass ? ` ${extraClass}` : '';
      const images = sources.map((media, mediaIndex) => {
        const mediaAlt = media.kind === 'drawing' ? `${alt}手写预览` : alt;
        return `<img src="${media.src}" class="thumbnail media-preview-${media.kind}${extraClassName}" alt="${escapeHtml(mediaAlt)}" data-media-kind="${media.kind}" data-media-index="${mediaIndex}" tabindex="0" role="button" title="点击放大检视" ${COMMENT_MEDIA_ERROR_ATTR}="${safeErrorText}" loading="lazy">`;
      }).join('');
      const restrictedStatus = comment && comment.drawingPreviewOnly && sources.some((media) => media.kind === 'drawing')
        ? '<div class="media-warning" role="status">' + ((comment.drawingPreviewDiagnostics || []).some(item => item.code === 'legacy-preview') ? '兼容显示；笔色和笔触样式可能与原始手写不同。' : '绘图格式尚未完全支持，仅供近似预览。') + '</div>'
        : '';
      const pendingStatus = drawingPending
        ? '<div class="media-converting">手写内容正在转换，完成后将自动刷新</div>'
        : '';

      return `
        <div class="comment-content">
          <div class="comment-preview media-preview-grid media-count-${sources.length}">
            ${images}
          </div>
          ${restrictedStatus}
          ${pendingStatus}
        </div>
      `;
    }

    const commentContentRenderers = {
      textComment: createTextCardContent,
      tagComment: createTextCardContent,
      markdownLinkComment: createMarkdownLinkCardContent,
      imageComment: createImageCardContent,
      imageCommentWithDrawing: createImageWithDrawingCardContent,
      linkComment: createLinkCardContent,
      linkToNote: createLinkCardContent,
      summaryComment: createLinkCardContent,
      mergedImageComment: createMergedCardContent,
      mergedImageCommentWithDrawing: createMergedCardContent,
      mergedTextComment: createMergedTextCardContent,
      mergedMarkdownComment: createMarkdownCardContent,
      blankTextComment: createBlankCardContent,
      blankImageComment: createBlankCardContent,
      drawingComment: createDrawingCardContent,
      HtmlComment: createHtmlCardContent,
      audioComment: createAudioCardContent,
      unknownComment: createUnknownCardContent,
    };

    function resolveCommentRenderer(comment) {
      if (!comment) return createTextCardContent;
      if (comment.type === 'markdownComment' || comment.type === 'mergedMarkdownComment') {
        return resolveMarkdownCommentRenderer(comment);
      }
      return commentContentRenderers[comment.type] || createTextCardContent;
    }

    function createCommentCard(comment) {
      const card = document.createElement('div');
      card.className = 'comment-card';
      card.dataset.index = comment.index;
      card.dataset.type = comment.type;

      const renderer = resolveCommentRenderer(comment);
      card.innerHTML = renderer(comment);
      appendQuickMoveControls(card, comment);
      if (typeof decorateCommentControls === 'function') decorateCommentControls(card);
      return card;
    }

    function appendQuickMoveControls(card, comment) {
      if (!card || !comment) return;

      const commentIndex = normalizeCommentIndex(comment.index);
      if (Number.isNaN(commentIndex)) return;

      const header = card.querySelector('.comment-header');
      if (!header) return;

      const controls = document.createElement('div');
      controls.className = 'comment-order-controls';

      const hasHeaderActionButtons = !!header.querySelector('.copy-comment-btn, .pin-comment-btn');
      if (!hasHeaderActionButtons) {
        controls.classList.add('push-right');
      }

      const position = getCommentPositionByIndex(commentIndex);
      const isFirst = position === 0;
      const isLast = position >= 0 && position === state.comments.length - 1;

      controls.innerHTML = `
        <button class="quick-move-btn${isFirst ? ' disabled' : ''}" data-index="${commentIndex}" data-direction="up" title="单击上移一位，长按置顶" aria-label="上移一位"${isFirst ? ' disabled aria-disabled="true"' : ''}>${uiIcon('up')}</button>
        <button class="quick-move-btn${isLast ? ' disabled' : ''}" data-index="${commentIndex}" data-direction="down" title="单击下移一位，长按置底" aria-label="下移一位"${isLast ? ' disabled aria-disabled="true"' : ''}>${uiIcon('down')}</button>
      `;

      header.appendChild(controls);
    }

    function getCommentPositionByIndex(commentIndex) {
      const normalized = normalizeCommentIndex(commentIndex);
      if (Number.isNaN(normalized)) return -1;

      if (commentPositionByIndex && commentPositionByIndex.has(normalized)) {
        return commentPositionByIndex.get(normalized);
      }

      const comments = Array.isArray(state.comments) ? state.comments : [];
      for (let i = 0; i < comments.length; i++) {
        const currentIndex = normalizeCommentIndex(comments[i] && comments[i].index);
        if (currentIndex === normalized) return i;
      }

      return -1;
    }

    // ========================================
    // 创建不同类型的卡片内容
    // ========================================
    function createTextCardContent(comment) {
      const typeInfo = getTypeInfo('textComment');
      const text = comment.text || '';

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
          allowCopy: true,
          allowPin: true,
        })}
        ${createPreviewBlockHTML(escapeHtml(text), {
          plainText: text,
        })}
      `;
    }

    function createHtmlMarkdownCardContent(comment) {
      const cleanText = normalizeMarkdownCommentRawText(comment.text);
      const typeMatch = cleanText.match(/<span\s*id="([^"]*)"/);
      const htmlMarkdownType = typeMatch && typeMatch[1] ? typeMatch[1].trim() : 'unknown';

      const contentMatch = cleanText.match(/<span[^>]*>([\s\S]*?)<\/span>/);
      let content = contentMatch && contentMatch[1] ? contentMatch[1].trim() : cleanText;
      if (typeof decodeHtmlEntities === 'function') {
        content = decodeHtmlEntities(content);
      }

      ['❗❗❗', '🚩', '▸', '▪', '•', '·', '🔑', '⚠️', '📝', '🎯', '❓', '💡', '✨', '🔍', '✏️', '📋', '👣']
        .forEach((emoji) => {
          content = content.replace(emoji, '').trim();
        });

      ['思路：', '方法：', 'CHECK: ', 'CHECK', 'SKETCH: ', 'SKETCH'].forEach((prefix) => {
        if (content.startsWith(prefix)) {
          content = content.slice(prefix.length).trim();
        }
      });

      const icon = 'html';
      const hasLinks = hasMarkdownLinks(content);
      const renderedContent = typeof renderMarkdownPreview === 'function'
        ? renderMarkdownPreview(content)
        : (hasLinks ? parseMarkdownLinks(content) : escapeHtml(content));

      return `
        ${createCommentHeaderHTML(comment, {
          icon,
          label: `HtmlMD: ${htmlMarkdownType}`,
          allowCopy: true,
          allowPin: true,
        })}
        ${createPreviewBlockHTML(renderedContent, {
          plainText: content,
          allowHtml: true,
          extraContent: createMarkdownLinkSubitemsHTML(comment),
          previewClass: 'markdown-rendered-content htmlmd-rendered-content',
        })}
      `;
    }

    function createMarkdownCardContent(comment) {
      const text = comment.text || '';
      const renderedContent = typeof renderMarkdownPreview === 'function'
        ? renderMarkdownPreview(text)
        : parseMarkdownLinks(text);

      return `
        ${createCommentHeaderHTML(comment, {
          icon: 'text',
          label: 'Markdown',
          allowCopy: true,
          allowPin: true,
        })}
        ${createPreviewBlockHTML(renderedContent, {
          plainText: text,
          allowHtml: true,
          extraContent: createMarkdownLinkSubitemsHTML(comment),
          previewClass: 'markdown-rendered-content markdown-link-content',
          collapsible: false,
        })}
      `;
    }

    function createMarkdownLinkCardContent(comment) {
      return createMarkdownCardContent(comment);
    }

    function createImageCardContent(comment) {
      const typeInfo = getTypeInfo('imageComment');
      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        ${createCommentMediaPreviewHTML(comment, {
          alt: '图片评论',
          missingText: '图片数据缺失',
          errorText: '图片加载失败',
        })}
      `;
    }

    function createImageWithDrawingCardContent(comment) {
      const typeInfo = getTypeInfo('imageCommentWithDrawing');

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        ${createCommentMediaPreviewHTML(comment, {
          alt: '图片和手写内容',
          missingText: '图片或手写数据缺失',
          errorText: '图片或手写内容加载失败',
        })}
      `;
    }

    function createLinkCardContent(comment) {
      const typeInfo = getTypeInfo(comment.type === 'summaryComment' ? 'summaryComment' : 'linkComment');
      const linkedNoteId = comment.linkedNoteId || extractMarginNoteNoteId(comment.linkedNoteUrl || comment.text || '');
      const linkTitle = linkedNoteId
        ? '单击：在主脑图显示；长按：在浮动窗口显示'
        : '未识别到目标卡片 ID';
      const linkButton = linkedNoteId
        ? `<button class="link-locate-btn" data-note-id="${escapeHtml(linkedNoteId)}" title="${linkTitle}" aria-label="显示链接目标">${uiIcon('locate')}</button>`
        : '';
      const updateButton = linkedNoteId
        ? `<button class="link-update-btn" data-comment-index="${comment.index}" title="读取剪贴板链接并更新当前链接" aria-label="更新当前链接">${uiIcon('refresh')}</button>`
        : '';
      const placeholderReplaceButton = linkedNoteId
        ? `<button class="placeholder-replace-btn" data-comment-index="${comment.index}" title="占位替换：更新链接并删除旧目标卡片" aria-label="占位替换并删除旧卡片">${uiIcon('replace')}</button>`
        : '';

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        <div class="comment-content">
          <div class="comment-preview">
            <div class="link-target"
                 data-note-id="${escapeHtml(linkedNoteId || '')}"
                 data-comment-index="${comment.index}"
                 data-linked-title="${escapeHtml(comment.linkedNoteTitle || '')}"
                 ${linkedNoteId ? 'tabindex="0" role="button"' : ''}
                 title="${linkTitle}">
              <span class="link-arrow">→</span>
              <span>${escapeHtml(comment.linkedNoteTitle || '未知卡片')}</span>
              ${linkedNoteId ? '<span class="link-target-hint" aria-hidden="true">定位</span>' : ''}
              <div class="link-actions">${linkButton}${updateButton}${placeholderReplaceButton}</div>
            </div>
          </div>
        </div>
      `;
    }

    function createDrawingCardContent(comment) {
      const typeInfo = getTypeInfo('drawingComment');

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        ${createCommentMediaPreviewHTML(comment, {
          alt: '手写内容',
          missingText: '手写数据缺失',
          errorText: '手写内容加载失败',
        })}
      `;
    }

    function createHtmlCardContent(comment) {
      const typeInfo = getTypeInfo('HtmlComment');
      const text = formatHtmlPreview(comment.htmlText || comment.text || '');

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
          allowCopy: true,
          allowPin: false,
        })}
        ${createPreviewBlockHTML(escapeHtml(text), {
          plainText: text,
        })}
      `;
    }

    function createMergedCardContent(comment) {
      const typeInfo = getTypeInfo(comment.type || 'mergedImageComment');
      const mediaSources = getCommentMediaSources(comment);
      let content = '';

      if (mediaSources.length > 0) {
        content = createCommentMediaPreviewHTML(comment, {
          alt: '合并内容',
          missingText: '图片数据缺失',
          errorText: '合并内容加载失败',
          extraClass: 'merged-thumbnail',
        });
      } else if (comment.text) {
        content = createPreviewBlockHTML(escapeHtml(comment.text), {
          plainText: comment.text,
        });
      } else {
        content = `
          <div class="comment-content">
            <div class="comment-preview">（空内容）</div>
          </div>
        `;
      }

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
          includeIndex: false,
        })}
        ${content}
      `;
    }

    function createMergedTextCardContent(comment) {
      const typeInfo = getTypeInfo('mergedTextComment');
      const text = comment.text || '';

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        ${createPreviewBlockHTML(escapeHtml(text || '（空合并文本）'), {
          plainText: text,
        })}
      `;
    }

    function createBlankCardContent(comment) {
      const typeInfo = getTypeInfo(comment.type || 'blankTextComment');

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        <div class="comment-content">
          <div class="comment-preview">（空内容）</div>
        </div>
      `;
    }

    function createAudioCardContent(comment) {
      const typeInfo = getTypeInfo('audioComment');

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: typeInfo.label,
        })}
        <div class="comment-content">
          <div class="comment-preview">
            ${escapeHtml(comment.text || '(音频评论)')}
          </div>
        </div>
      `;
    }

    function createUnknownCardContent(comment) {
      const typeInfo = getTypeInfo('unknownComment');
      const rawType = comment && comment.originalType ? ` / ${comment.originalType}` : '';
      const text = comment && comment.text ? comment.text : '';

      return `
        ${createCommentHeaderHTML(comment, {
          icon: typeInfo.icon,
          label: `${typeInfo.label}${rawType}`,
        })}
        ${createPreviewBlockHTML(escapeHtml(text || '无法识别的评论类型'), {
          plainText: text,
        })}
      `;
    }

    // ========================================
    // 辅助函数：获取类型信息
    // ========================================
    function getTypeInfo(type) {
      const typeMap = {
        'textComment': { icon: 'text', label: '文本' },
        'tagComment': { icon: 'tag', label: '标签' },
        'markdownComment': { icon: 'text', label: 'Markdown' },
        'markdownLinkComment': { icon: 'text', label: 'Markdown' },
        'mergedMarkdownComment': { icon: 'text', label: '合并 Markdown' },
        'imageComment': { icon: 'image', label: '图片' },
        'imageCommentWithDrawing': { icon: 'image', label: '图片+手写' },
        'linkComment': { icon: 'link', label: '双向链接' },
        'linkToNote': { icon: 'link', label: '链接笔记' },
        'summaryComment': { icon: 'link', label: '概要链接' },
        'mergedImageComment': { icon: 'image', label: '摘录' },  // 新增
        'mergedImageCommentWithDrawing': { icon: 'image', label: '摘录+手写' },
        'mergedTextComment': { icon: 'text', label: '合并文本摘录' },
        'drawingComment': { icon: 'pen', label: '手写' },
        'HtmlComment': { icon: 'html', label: 'HTML' },
        'audioComment': { icon: 'audio', label: '音频' },  // 新增
        'blankTextComment': { icon: 'blank', label: '空文本' },  // 新增
        'blankImageComment': { icon: 'blank', label: '空图片' },
        'unknownComment': { icon: 'unknown', label: '未知类型' }
      };

      return typeMap[type] || { icon: 'comment', label: '评论' };
    }

    // ========================================
