/* ==========================================================================
   DPWEB IMAGE & BRAND STUDIO
   Client-side HTML5 Canvas Crop, Rotate, Flip, Filters & Export Tool
   ========================================================================== */

const ImageStudioEngine = (() => {
  const DEFAULT_ADJUSTMENTS = {
    brightness: 100,
    contrast: 100,
    saturation: 100,
    grayscale: 0,
    sepia: 0,
    blur: 0
  };

  const FILTER_PRESETS = {
    original: { label: 'Original', brightness: 100, contrast: 100, saturation: 100, grayscale: 0, sepia: 0, blur: 0 },
    vivid: { label: 'Vivid', brightness: 106, contrast: 118, saturation: 145, grayscale: 0, sepia: 0, blur: 0 },
    cool: { label: 'Cobalt Cool', brightness: 102, contrast: 110, saturation: 115, grayscale: 0, sepia: 0, blur: 0 },
    warm: { label: 'Warm', brightness: 104, contrast: 105, saturation: 120, grayscale: 0, sepia: 25, blur: 0 },
    noir: { label: 'Noir B&W', brightness: 102, contrast: 128, saturation: 0, grayscale: 100, sepia: 0, blur: 0 },
    vintage: { label: 'Vintage', brightness: 98, contrast: 92, saturation: 85, grayscale: 10, sepia: 45, blur: 0 }
  };

  let sourceImage = null;       // Original loaded Image object
  let workingCanvas = null;     // Offscreen canvas holding current cropped/rotated/flipped pixels
  let previewCanvas = null;
  let previewCtx = null;

  let adjustments = { ...DEFAULT_ADJUSTMENTS };
  let activePreset = 'original';
  let cropActive = false;
  let cropAspect = 'free';      // 'free' | '1:1' | '16:9' | '4:3'
  // Normalized crop rectangle [0..1] relative to preview canvas
  let cropRect = { x: 0.12, y: 0.12, w: 0.76, h: 0.76 };
  let dragState = null;

  function init() {
    previewCanvas = document.getElementById('studio-preview-canvas');
    if (!previewCanvas) return;
    previewCtx = previewCanvas.getContext('2d');

    workingCanvas = document.createElement('canvas');

    bindEvents();
    loadSampleImage('assets/images/hero_datacenter.jpg', 'Datacenter Hero');
  }

  function bindEvents() {
    const fileInput = document.getElementById('studio-file-input');
    const dropStage = document.getElementById('studio-canvas-stage');

    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) loadLocalFile(file);
      });
    }

    if (dropStage) {
      dropStage.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropStage.classList.add('drag-over');
      });
      dropStage.addEventListener('dragleave', () => {
        dropStage.classList.remove('drag-over');
      });
      dropStage.addEventListener('drop', (e) => {
        e.preventDefault();
        dropStage.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type.startsWith('image/')) {
          loadLocalFile(file);
        } else {
          CartEngine.showToast('Please drop a valid image file (PNG, JPG, WebP).', 'warning');
        }
      });
    }

    // Sample buttons
    document.querySelectorAll('.studio-sample-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const src = btn.getAttribute('data-src');
        const label = btn.textContent.trim();
        if (src) loadSampleImage(src, label);
      });
    });

    // Transform buttons
    document.getElementById('studio-rotate-left')?.addEventListener('click', () => rotateWorking(-90));
    document.getElementById('studio-rotate-right')?.addEventListener('click', () => rotateWorking(90));
    document.getElementById('studio-flip-h')?.addEventListener('click', () => flipWorking(true, false));
    document.getElementById('studio-flip-v')?.addEventListener('click', () => flipWorking(false, true));

    // Crop controls
    const toggleCropBtn = document.getElementById('studio-toggle-crop');
    const applyCropBtn = document.getElementById('studio-apply-crop');
    const aspectSelect = document.getElementById('studio-crop-aspect');

    toggleCropBtn?.addEventListener('click', () => {
      setCropMode(!cropActive);
    });

    applyCropBtn?.addEventListener('click', applyCrop);

    aspectSelect?.addEventListener('change', (e) => {
      cropAspect = e.target.value;
      if (!cropActive) setCropMode(true);
      enforceAspectRatio();
      syncCropBoxDOM();
    });

    // Filter presets
    document.querySelectorAll('.studio-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-preset');
        applyPreset(key);
      });
    });

    // Adjustment sliders
    ['brightness', 'contrast', 'saturation', 'grayscale', 'sepia', 'blur'].forEach((prop) => {
      const slider = document.getElementById(`studio-range-${prop}`);
      if (slider) {
        slider.addEventListener('input', (e) => {
          adjustments[prop] = parseFloat(e.target.value);
          activePreset = 'custom';
          updateSliderLabels();
          updatePresetButtonsUI();
          renderPreview();
        });
      }
    });

    // Reset & Export
    document.getElementById('studio-reset-btn')?.addEventListener('click', resetAll);
    document.getElementById('studio-download-btn')?.addEventListener('click', downloadImage);
    document.getElementById('studio-apply-logo-btn')?.addEventListener('click', applyAsPreviewLogo);

    // Interactive Crop Box Pointer Events
    bindCropPointerEvents();
  }

  function loadLocalFile(file) {
    const reader = new FileReader();
    reader.onload = (ev) => {
      loadSampleImage(ev.target.result, file.name);
    };
    reader.readAsDataURL(file);
  }

  function loadSampleImage(src, label) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      sourceImage = img;
      resetWorkingFromSource();
      CartEngine.showToast(`Loaded "${label}" into Image Studio`, 'info');
    };
    img.onerror = () => {
      CartEngine.showToast('Unable to load image into studio.', 'error');
    };
    img.src = src;
  }

  function resetWorkingFromSource() {
    if (!sourceImage) return;
    // Cap working size reasonably at 1600px max side for snappy editing
    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(sourceImage.naturalWidth, sourceImage.naturalHeight));
    const w = Math.max(1, Math.round(sourceImage.naturalWidth * scale));
    const h = Math.max(1, Math.round(sourceImage.naturalHeight * scale));

    workingCanvas.width = w;
    workingCanvas.height = h;
    const wCtx = workingCanvas.getContext('2d');
    wCtx.clearRect(0, 0, w, h);
    wCtx.drawImage(sourceImage, 0, 0, w, h);

    adjustments = { ...DEFAULT_ADJUSTMENTS };
    activePreset = 'original';
    setCropMode(false);
    cropRect = { x: 0.12, y: 0.12, w: 0.76, h: 0.76 };
    syncSlidersFromState();
    updatePresetButtonsUI();
    renderPreview();
  }

  function resetAll() {
    resetWorkingFromSource();
    // Restore original navbar logo if user previewed a custom logo
    const navLogoImg = document.querySelector('#brand-logo .logo-icon-wrapper img');
    if (navLogoImg) navLogoImg.src = 'assets/images/dpweb-mark.png';
    CartEngine.showToast('Image Studio reset to original', 'info');
  }

  function buildCssFilterString() {
    return [
      `brightness(${adjustments.brightness}%)`,
      `contrast(${adjustments.contrast}%)`,
      `saturate(${adjustments.saturation}%)`,
      `grayscale(${adjustments.grayscale}%)`,
      `sepia(${adjustments.sepia}%)`,
      `blur(${adjustments.blur}px)`
    ].join(' ');
  }

  function renderPreview() {
    if (!previewCanvas || !previewCtx || !workingCanvas || !workingCanvas.width) return;

    previewCanvas.width = workingCanvas.width;
    previewCanvas.height = workingCanvas.height;

    previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    previewCtx.save();
    previewCtx.filter = buildCssFilterString();
    previewCtx.drawImage(workingCanvas, 0, 0);
    previewCtx.restore();

    const dimsEl = document.getElementById('studio-dimensions-badge');
    if (dimsEl) {
      dimsEl.textContent = `${workingCanvas.width} × ${workingCanvas.height} px`;
    }

    if (cropActive) {
      syncCropBoxDOM();
    }
  }

  function rotateWorking(deg) {
    if (!workingCanvas.width) return;
    const rad = (deg * Math.PI) / 180;
    const temp = document.createElement('canvas');
    temp.width = workingCanvas.height;
    temp.height = workingCanvas.width;
    const tCtx = temp.getContext('2d');
    tCtx.translate(temp.width / 2, temp.height / 2);
    tCtx.rotate(rad);
    tCtx.drawImage(workingCanvas, -workingCanvas.width / 2, -workingCanvas.height / 2);

    workingCanvas.width = temp.width;
    workingCanvas.height = temp.height;
    workingCanvas.getContext('2d').drawImage(temp, 0, 0);
    renderPreview();
  }

  function flipWorking(horizontal, vertical) {
    if (!workingCanvas.width) return;
    const temp = document.createElement('canvas');
    temp.width = workingCanvas.width;
    temp.height = workingCanvas.height;
    const tCtx = temp.getContext('2d');
    tCtx.translate(horizontal ? temp.width : 0, vertical ? temp.height : 0);
    tCtx.scale(horizontal ? -1 : 1, vertical ? -1 : 1);
    tCtx.drawImage(workingCanvas, 0, 0);

    const wCtx = workingCanvas.getContext('2d');
    wCtx.clearRect(0, 0, workingCanvas.width, workingCanvas.height);
    wCtx.drawImage(temp, 0, 0);
    renderPreview();
  }

  function setCropMode(enabled) {
    cropActive = enabled;
    const overlay = document.getElementById('studio-crop-overlay');
    const toggleBtn = document.getElementById('studio-toggle-crop');
    const applyBtn = document.getElementById('studio-apply-crop');

    if (overlay) overlay.style.display = enabled ? 'block' : 'none';
    if (toggleBtn) {
      toggleBtn.classList.toggle('btn-primary', enabled);
      toggleBtn.classList.toggle('btn-secondary', !enabled);
      toggleBtn.textContent = enabled ? 'Cancel Crop' : '✂️ Crop';
    }
    if (applyBtn) {
      applyBtn.style.display = enabled ? 'inline-flex' : 'none';
    }

    if (enabled) {
      enforceAspectRatio();
      syncCropBoxDOM();
    }
  }

  function getTargetAspectValue() {
    if (cropAspect === '1:1') return 1;
    if (cropAspect === '16:9') return 16 / 9;
    if (cropAspect === '4:3') return 4 / 3;
    return null;
  }

  function enforceAspectRatio() {
    const targetRatio = getTargetAspectValue();
    if (!targetRatio || !workingCanvas.width) return;

    const canvasRatio = workingCanvas.width / workingCanvas.height;
    let w = cropRect.w;
    let h = (w * canvasRatio) / targetRatio;

    if (h > 0.9) {
      h = 0.8;
      w = (h * targetRatio) / canvasRatio;
    }
    if (w > 0.9) {
      w = 0.8;
      h = (w * canvasRatio) / targetRatio;
    }

    cropRect.w = Math.max(0.1, Math.min(1 - cropRect.x, w));
    cropRect.h = Math.max(0.1, Math.min(1 - cropRect.y, h));
    if (cropRect.x + cropRect.w > 1) cropRect.x = 1 - cropRect.w;
    if (cropRect.y + cropRect.h > 1) cropRect.y = 1 - cropRect.h;
  }

  function syncCropBoxDOM() {
    const box = document.getElementById('studio-crop-box');
    const overlay = document.getElementById('studio-crop-overlay');
    if (!box || !overlay || !previewCanvas) return;

    const rect = previewCanvas.getBoundingClientRect();
    const stageRect = previewCanvas.parentElement.getBoundingClientRect();
    const offsetLeft = rect.left - stageRect.left;
    const offsetTop = rect.top - stageRect.top;

    overlay.style.left = `${offsetLeft}px`;
    overlay.style.top = `${offsetTop}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;

    box.style.left = `${cropRect.x * 100}%`;
    box.style.top = `${cropRect.y * 100}%`;
    box.style.width = `${cropRect.w * 100}%`;
    box.style.height = `${cropRect.h * 100}%`;
  }

  function bindCropPointerEvents() {
    const box = document.getElementById('studio-crop-box');
    const overlay = document.getElementById('studio-crop-overlay');
    if (!box || !overlay) return;

    const startDrag = (e) => {
      if (!cropActive) return;
      const target = e.target;
      const mode = target.getAttribute('data-handle') || 'move';
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;

      e.preventDefault();
      dragState = {
        mode,
        startX: clientX,
        startY: clientY,
        startRect: { ...cropRect },
        overlayRect: overlay.getBoundingClientRect()
      };
    };

    const onMove = (e) => {
      if (!dragState) return;
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      const dx = (clientX - dragState.startX) / Math.max(1, dragState.overlayRect.width);
      const dy = (clientY - dragState.startY) / Math.max(1, dragState.overlayRect.height);
      const sr = dragState.startRect;
      const minSize = 0.08;

      if (dragState.mode === 'move') {
        cropRect.x = Math.max(0, Math.min(1 - sr.w, sr.x + dx));
        cropRect.y = Math.max(0, Math.min(1 - sr.h, sr.y + dy));
      } else {
        let nx = sr.x;
        let ny = sr.y;
        let nw = sr.w;
        let nh = sr.h;

        if (dragState.mode.includes('e')) {
          nw = Math.max(minSize, Math.min(1 - sr.x, sr.w + dx));
        }
        if (dragState.mode.includes('s')) {
          nh = Math.max(minSize, Math.min(1 - sr.y, sr.h + dy));
        }
        if (dragState.mode.includes('w')) {
          const maxShift = sr.w - minSize;
          const shift = Math.max(-sr.x, Math.min(maxShift, dx));
          nx = sr.x + shift;
          nw = sr.w - shift;
        }
        if (dragState.mode.includes('n')) {
          const maxShift = sr.h - minSize;
          const shift = Math.max(-sr.y, Math.min(maxShift, dy));
          ny = sr.y + shift;
          nh = sr.h - shift;
        }

        const targetRatio = getTargetAspectValue();
        if (targetRatio && workingCanvas.width) {
          const canvasRatio = workingCanvas.width / workingCanvas.height;
          nh = (nw * canvasRatio) / targetRatio;
          if (ny + nh > 1) {
            nh = 1 - ny;
            nw = (nh * targetRatio) / canvasRatio;
          }
        }

        cropRect = { x: nx, y: ny, w: nw, h: nh };
      }

      syncCropBoxDOM();
    };

    const endDrag = () => {
      dragState = null;
    };

    box.addEventListener('mousedown', startDrag);
    box.addEventListener('touchstart', startDrag, { passive: false });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('touchend', endDrag);
    window.addEventListener('resize', () => {
      if (cropActive) syncCropBoxDOM();
    });
  }

  function applyCrop() {
    if (!workingCanvas.width) return;
    const sx = Math.round(cropRect.x * workingCanvas.width);
    const sy = Math.round(cropRect.y * workingCanvas.height);
    const sw = Math.max(16, Math.round(cropRect.w * workingCanvas.width));
    const sh = Math.max(16, Math.round(cropRect.h * workingCanvas.height));

    const temp = document.createElement('canvas');
    temp.width = sw;
    temp.height = sh;
    temp.getContext('2d').drawImage(workingCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    workingCanvas.width = sw;
    workingCanvas.height = sh;
    workingCanvas.getContext('2d').drawImage(temp, 0, 0);

    cropRect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    setCropMode(false);
    renderPreview();
    CartEngine.showToast(`Cropped to ${sw} × ${sh} px`, 'success');
  }

  function applyPreset(key) {
    const preset = FILTER_PRESETS[key];
    if (!preset) return;
    activePreset = key;
    adjustments = {
      brightness: preset.brightness,
      contrast: preset.contrast,
      saturation: preset.saturation,
      grayscale: preset.grayscale,
      sepia: preset.sepia,
      blur: preset.blur
    };
    syncSlidersFromState();
    updatePresetButtonsUI();
    renderPreview();
  }

  function syncSlidersFromState() {
    Object.keys(DEFAULT_ADJUSTMENTS).forEach((prop) => {
      const slider = document.getElementById(`studio-range-${prop}`);
      if (slider) slider.value = adjustments[prop];
    });
    updateSliderLabels();
  }

  function updateSliderLabels() {
    const units = {
      brightness: '%',
      contrast: '%',
      saturation: '%',
      grayscale: '%',
      sepia: '%',
      blur: 'px'
    };
    Object.keys(DEFAULT_ADJUSTMENTS).forEach((prop) => {
      const valEl = document.getElementById(`studio-val-${prop}`);
      if (valEl) valEl.textContent = `${adjustments[prop]}${units[prop]}`;
    });
  }

  function updatePresetButtonsUI() {
    document.querySelectorAll('.studio-preset-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-preset') === activePreset);
    });
  }

  function exportDataUrl() {
    if (!previewCanvas || !previewCanvas.width) return null;
    const formatSelect = document.getElementById('studio-export-format');
    const mime = formatSelect ? formatSelect.value : 'image/png';
    return previewCanvas.toDataURL(mime, 0.92);
  }

  function downloadImage() {
    const dataUrl = exportDataUrl();
    if (!dataUrl) return;
    const formatSelect = document.getElementById('studio-export-format');
    const mime = formatSelect ? formatSelect.value : 'image/png';
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `dpweb-edited-${Date.now()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    CartEngine.showToast(`Exported edited ${ext.toUpperCase()} image!`, 'success');
  }

  function applyAsPreviewLogo() {
    const dataUrl = exportDataUrl();
    if (!dataUrl) return;
    const navLogoImg = document.querySelector('#brand-logo .logo-icon-wrapper img');
    if (navLogoImg) {
      navLogoImg.src = dataUrl;
      CartEngine.showToast('Applied edited image to navbar logo preview!', 'success');
    }
  }

  return { init, resetAll };
})();
