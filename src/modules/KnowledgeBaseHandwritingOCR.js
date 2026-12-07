var KnowledgeBaseHandwritingOCR = (function () {
  "use strict"

  var MAX_RASTER_DATA_URI_LENGTH = 24 * 1024 * 1024
  var RASTER_TARGET_LONG_EDGE = 2048
  var RASTER_MAX_PIXELS = 4 * 1024 * 1024
  var RASTER_JPEG_QUALITY = 0.9
  var RASTER_CACHE_LIMIT = 6
  var RASTER_TIMEOUT_MS = 15000
  var rasterQueue = Promise.resolve()
  var pendingRasters = new Map()
  var rasterCache = Object.create(null)
  var rasterCacheOrder = []

  function createError(code, message) {
    var error = new Error(message || code)
    error.code = code
    return error
  }

  function logPerformance(detail) {
    try {
      console.log("[MNKB Handwriting OCR Performance] " + JSON.stringify(detail))
    } catch (_) {}
  }

  function getCachedRaster(mediaId) {
    var key = String(mediaId || "")
    if (!key || !Object.prototype.hasOwnProperty.call(rasterCache, key)) return null
    var index = rasterCacheOrder.indexOf(key)
    if (index >= 0) rasterCacheOrder.splice(index, 1)
    rasterCacheOrder.push(key)
    return rasterCache[key]
  }

  function setCachedRaster(mediaId, value) {
    var key = String(mediaId || "")
    if (!key || !value || !value.data) return
    var index = rasterCacheOrder.indexOf(key)
    if (index >= 0) rasterCacheOrder.splice(index, 1)
    rasterCache[key] = value
    rasterCacheOrder.push(key)
    while (rasterCacheOrder.length > RASTER_CACHE_LIMIT) {
      delete rasterCache[rasterCacheOrder.shift()]
    }
  }

  function encodeBase64(value) {
    var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", output = "";
    for (var i = 0; i < value.length; i += 3) {
      var second = i + 1 < value.length, third = i + 2 < value.length;
      var bits = (value.charCodeAt(i) << 16) | ((second ? value.charCodeAt(i + 1) : 0) << 8) | (third ? value.charCodeAt(i + 2) : 0);
      output += alphabet[(bits >> 18) & 63] + alphabet[(bits >> 12) & 63] + (second ? alphabet[(bits >> 6) & 63] : "=") + (third ? alphabet[bits & 63] : "=");
    }
    return output;
  }

  function renderDrawingDataURI(base64, options) {
    var purpose = options && options.purpose || "preview";
    var rendered = purpose === "ocr"
      ? KnowledgeBaseHandwritingDecoder.renderManualOCRBase64(base64)
      : KnowledgeBaseHandwritingDecoder.renderBase64(base64, purpose);
    rendered.dataURI = "data:image/svg+xml;base64," + encodeBase64(rendered.svg);
    delete rendered.svg;
    return rendered;
  }

  function arrayFromNative(value) {
    if (!value) return []
    if (Array.isArray(value)) return value
    try {
      var count = typeof value.count === "function" ? Number(value.count()) : Number(value.count)
      if (!Number.isFinite(count) || count <= 0) return []
      var result = []
      for (var index = 0; index < count; index += 1) {
        if (typeof value.objectAtIndex === "function") result.push(value.objectAtIndex(index))
        else result.push(value[index])
      }
      return result
    } catch (_) {
      return []
    }
  }

  function safeValue(object, key) {
    if (!object) return null
    try {
      var value = object[key]
      return value === undefined || value === null ? null : value
    } catch (_) {
      return null
    }
  }

  function getNativeNote(note) {
    return safeValue(note, "note") || note
  }

  function selectManualInput(note) {
    if (!note) return null
    var nativeNote = getNativeNote(note)
    var excerptPic = safeValue(note, "excerptPic") || safeValue(nativeNote, "excerptPic")
    var excerptPaint = safeValue(excerptPic, "paint")
    if (excerptPaint) {
      return { kind: "paint", mediaId: String(excerptPaint), source: "excerpt" }
    }

    var comments = arrayFromNative(safeValue(note, "comments"))
    if (comments.length === 0 && nativeNote !== note) {
      comments = arrayFromNative(safeValue(nativeNote, "comments"))
    }
    var firstComment = comments[0]
    if (!firstComment) return null

    var paint = safeValue(firstComment, "paint")
    var nestedPicture = safeValue(firstComment, "q_hpic")
    if (!paint && nestedPicture) paint = safeValue(nestedPicture, "paint")
    if (paint) {
      return { kind: "paint", mediaId: String(paint), source: "firstComment" }
    }

    var drawing = safeValue(firstComment, "drawing")
    if (!drawing && nestedPicture) drawing = safeValue(nestedPicture, "drawing")
    if (drawing) {
      return { kind: "drawing", mediaId: String(drawing), source: "firstComment" }
    }
    return null
  }

  function getMediaData(mediaId) {
    var data = null
    try {
      if (typeof MNUtil !== "undefined" && MNUtil && typeof MNUtil.getMediaByHash === "function") {
        data = MNUtil.getMediaByHash(mediaId)
      }
    } catch (_) {
      data = null
    }
    if (!data) {
      try {
        if (typeof Database !== "undefined" && Database && typeof Database.sharedInstance === "function") {
          data = Database.sharedInstance().getMediaByHash(mediaId)
        }
      } catch (_) {
        data = null
      }
    }
    return data
  }

  function getMediaBase64(mediaId) {
    var data = getMediaData(mediaId)
    if (!data) throw createError("drawing-media-missing", "找不到第一条评论的手写数据")
    var base64 = ""
    try {
      base64 = typeof data.base64Encoding === "function"
        ? data.base64Encoding()
        : data.base64Encoding
    } catch (_) {
      base64 = ""
    }
    if (!base64) throw createError("drawing-base64-missing", "无法读取第一条评论的手写数据")
    return String(base64)
  }

  function getRasterHostView() {
    try {
      if (typeof MNUtil !== "undefined" && MNUtil && MNUtil.studyView) return MNUtil.studyView
    } catch (_) {}
    try {
      var app = Application.sharedInstance()
      var controller = app.studyController(MNUtil.currentWindow)
      return controller && controller.view ? controller.view : null
    } catch (_) {
      return null
    }
  }

  function rasterHTML() {
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
      '<body style="margin:0;background:#fff"><canvas id="canvas"></canvas><script>' +
      '(function(){' +
      'window.__MNKBInkStatus="ready";window.__MNKBInkResult="";window.__MNKBInkError="";window.__MNKBInkWidth=0;window.__MNKBInkHeight=0;' +
      'window.__MNKBInkRasterize=function(source,targetLongEdge,maxPixels,jpegQuality){' +
      'window.__MNKBInkStatus="working";var image=new Image();' +
      'image.onload=function(){try{' +
      'var sourceWidth=Math.max(1,Number(image.naturalWidth||image.width||1));' +
      'var sourceHeight=Math.max(1,Number(image.naturalHeight||image.height||1));' +
      'var longEdge=Math.max(sourceWidth,sourceHeight);var scale=Math.min(4,targetLongEdge/longEdge);' +
      'if(!isFinite(scale)||scale<=0)throw new Error("invalid-scale");' +
      'var pixelScale=Math.sqrt(maxPixels/(sourceWidth*sourceHeight));if(isFinite(pixelScale))scale=Math.min(scale,pixelScale);' +
      'var width=Math.max(1,Math.round(sourceWidth*scale));var height=Math.max(1,Math.round(sourceHeight*scale));' +
      'var canvas=document.getElementById("canvas");canvas.width=width;canvas.height=height;' +
      'var context=canvas.getContext("2d");context.fillStyle="#fff";context.fillRect(0,0,width,height);context.drawImage(image,0,0,width,height);' +
      'window.__MNKBInkWidth=width;window.__MNKBInkHeight=height;window.__MNKBInkResult=canvas.toDataURL("image/jpeg",jpegQuality);window.__MNKBInkStatus="done";' +
      '}catch(error){window.__MNKBInkError=String(error&&error.message||error);window.__MNKBInkStatus="error";}};' +
      'image.onerror=function(){window.__MNKBInkError="svg-image-load-failed";window.__MNKBInkStatus="error";};image.src=source;};' +
      '})();</script></body></html>'
  }

  function dataURIToNSData(dataURI) {
    var match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(dataURI || ""))
    if (!match || dataURI.length > MAX_RASTER_DATA_URI_LENGTH) {
      throw createError("jpeg-result-invalid", "手写光栅图结果无效或过大")
    }
    var url = NSURL.URLWithString(dataURI)
    var data = url ? NSData.dataWithContentsOfURL(url) : null
    if (!data) throw createError("jpeg-decode-failed", "无法还原手写光栅图")
    var padding = match[1].endsWith("==") ? 2 : (match[1].endsWith("=") ? 1 : 0)
    return {
      data: data,
      base64Length: match[1].length,
      byteLength: Math.max(0, Math.floor(match[1].length * 3 / 4) - padding),
    }
  }

  function rasterizeDrawingDataURI(svgDataURI) {
    return new Promise(function (resolve, reject) {
      var hostView = getRasterHostView()
      if (!hostView || typeof hostView.addSubview !== "function") {
        reject(createError("raster-host-unavailable", "当前窗口无法创建手写渲染环境"))
        return
      }

      var webView = null
      var timer = null
      var startedAt = Date.now()
      var rasterStarted = false
      var evaluating = false
      var settled = false

      function cleanup() {
        try { if (timer && timer.isValid) timer.invalidate() } catch (_) {}
        timer = null
        try { if (webView && typeof webView.stopLoading === "function") webView.stopLoading() } catch (_) {}
        try { if (webView && typeof webView.removeFromSuperview === "function") webView.removeFromSuperview() } catch (_) {}
        webView = null
      }

      function finish(error, data) {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve(data)
      }

      try {
        webView = new UIWebView({ x: -4, y: -4, width: 2, height: 2 })
        webView.userInteractionEnabled = false
        try { webView.alpha = 0.01 } catch (_) {}
        hostView.addSubview(webView)
        webView.loadHTMLStringBaseURL(rasterHTML(), NSURL.URLWithString("about:blank"))
        timer = NSTimer.scheduledTimerWithTimeInterval(0.1, true, function () {
          if (settled) return
          if (Date.now() - startedAt > RASTER_TIMEOUT_MS) {
            finish(createError("raster-timeout", "手写转图片超时"))
            return
          }
          if (evaluating) return
          evaluating = true
          var statusScript = 'JSON.stringify({status:window.__MNKBInkStatus||"",error:window.__MNKBInkError||"",result:window.__MNKBInkResult||"",width:window.__MNKBInkWidth||0,height:window.__MNKBInkHeight||0})'
          try {
            webView.evaluateJavaScript(statusScript, function (rawState) {
              evaluating = false
              if (settled || !rawState) return
              var state = null
              try { state = JSON.parse(String(rawState)) } catch (_) { return }
              if (state.status === "ready" && !rasterStarted) {
                rasterStarted = true
                var startScript = "window.__MNKBInkRasterize(" + JSON.stringify(svgDataURI) + "," + RASTER_TARGET_LONG_EDGE + "," + RASTER_MAX_PIXELS + "," + RASTER_JPEG_QUALITY + ");true"
                try {
                  webView.evaluateJavaScript(startScript, function () {})
                } catch (error) {
                  finish(createError("raster-start-failed", "无法启动手写转图片：" + (error.message || error)))
                }
                return
              }
              if (state.status === "error") {
                finish(createError("raster-failed", "手写转图片失败：" + (state.error || "unknown")))
                return
              }
              if (state.status === "done") {
                try {
                  var rasterResult = dataURIToNSData(String(state.result || ""))
                  rasterResult.width = Number(state.width) || 0
                  rasterResult.height = Number(state.height) || 0
                  finish(null, rasterResult)
                } catch (error) {
                  finish(error)
                }
              }
            })
          } catch (_) {
            evaluating = false
          }
        })
      } catch (error) {
        finish(createError("raster-init-failed", "无法初始化手写转图片：" + (error.message || error)))
      }
    })
  }

  function enqueueRasterization(svgDataURI) {
    var task = rasterQueue.then(function () {
      return rasterizeDrawingDataURI(svgDataURI)
    }, function () {
      return rasterizeDrawingDataURI(svgDataURI)
    })
    rasterQueue = task.then(function () {}, function () {})
    return task
  }

  async function resolveManualImageInput(note) {
    var totalStartedAt = Date.now()
    var selected = selectManualInput(note)
    if (!selected) return null
    if (selected.kind === "paint") {
      var paintData = getMediaData(selected.mediaId)
      if (!paintData) throw createError("paint-media-missing", "找不到要识别的摘录或第一条图片评论")
      return {
        data: paintData,
        source: selected.source,
        mediaId: selected.mediaId,
        isHandwriting: false,
        mimeType: "image",
      }
    }

    var cached = getCachedRaster(selected.mediaId)
    var raster = cached
    if (!raster) {
      var pending = pendingRasters.get(selected.mediaId)
      if (!pending) {
        pending = createRaster(selected.mediaId)
        pendingRasters.set(selected.mediaId, pending)
      }
      try {
        raster = await pending
      } finally {
        if (pendingRasters.get(selected.mediaId) === pending) pendingRasters.delete(selected.mediaId)
      }
    } else {
      logPerformance({ mediaId: selected.mediaId, cacheHit: true, parseMs: 0, rasterMs: 0,
        totalMs: Date.now() - totalStartedAt, imageBytes: raster.byteLength, width: raster.width, height: raster.height })
    }
    return {
      data: raster.data, source: selected.source, mediaId: selected.mediaId, isHandwriting: true,
      mimeType: "image/jpeg", approximate: raster.approximate === true, previewOnly: false,
      diagnostics: raster.diagnostics, cacheHit: Boolean(cached), imageBytes: raster.byteLength || 0,
      width: raster.width || 0, height: raster.height || 0,
      strokeCount: raster.strokeCount, pointCount: raster.pointCount, bounds: raster.bounds,
    }
  }

  async function createRaster(mediaId) {
    var parseStartedAt = Date.now()
    var rendered = renderDrawingDataURI(getMediaBase64(mediaId), { purpose: "ocr" })
    var parseMs = Date.now() - parseStartedAt
    var rasterStartedAt = Date.now()
    var rasterized = await enqueueRasterization(rendered.dataURI)
    var rasterMs = Date.now() - rasterStartedAt
    rasterized.approximate = rendered.approximate
    rasterized.previewOnly = rendered.previewOnly
    rasterized.diagnostics = rendered.diagnostics
    rasterized.strokeCount = rendered.strokeCount
    rasterized.pointCount = rendered.pointCount
    rasterized.bounds = rendered.bounds
    setCachedRaster(mediaId, rasterized)
    logPerformance({
      mediaId: mediaId,
      cacheHit: false,
      parseMs: parseMs,
      rasterMs: rasterMs,
      totalMs: Date.now() - parseStartedAt,
      imageBytes: rasterized.byteLength || 0,
      width: rasterized.width || 0,
      height: rasterized.height || 0,
      strokeCount: rendered.strokeCount,
      pointCount: rendered.pointCount,
    })
    return rasterized
  }

  return {
    renderDrawingDataURI: renderDrawingDataURI,
    selectManualInput: selectManualInput,
    resolveManualImageInput: resolveManualImageInput,
  }
})()
