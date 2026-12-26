/*
 * ============================================================================
 * WINTER ARC SCENE ENGINE (js/winter.js)
 * ============================================================================
 * Serene, festive, zero-dependency Canvas 2D winter night scene featuring:
 *   1. Deep pine-midnight winter sky gradient (offscreen cached)
 *   2. Colorful hanging LED icicle light curtain along the top edge inspired
 *      by Lexi Lighting solar icicle strings — sagging catenary wire, varying
 *      vertical drop strands, gentle wind/pointer sway, and warm-to-cool
 *      multi-color LED bulbs with pre-rendered radial glow halos (no Santa!)
 *   3. Subtle monospace ASCII falling snow (`*`, `+`, `·`, `.`) drifting with
 *      sinusoidal wind and depth-based opacity
 *   4. Thin, quiet frost horizon crest along the bottom edge reflecting the
 *      colorful icicle glow overhead
 *
 * PERFORMANCE & ACCESSIBILITY:
 *   - DPR capped at 1.5 (1.25 on narrow mobile screens)
 *   - Delta-time physics clamped to <= 0.05s
 *   - Zero `ctx.shadowBlur` calls inside per-frame loops
 *   - Pauses automatically on `visibilitychange` and cleans up on `stop()`
 *   - Renders one calm, rich static frame under `prefers-reduced-motion: reduce`
 * ============================================================================
 */

(function () {
  const canvas = document.getElementById("winter-canvas");
  if (!canvas) return;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;

  /* Optional foreground canvas drifting delicate crystalline snowflakes ABOVE content */
  const frontCanvas = document.getElementById("winter-snow-front");
  const fctx = frontCanvas ? frontCanvas.getContext("2d") : null;

  /*
   * --------------------------------------------------------------------------
   * TUNING CONSTANTS (Adjust icicle density, snow amount, and sway feel here)
   * --------------------------------------------------------------------------
   */
  const CONFIG = {
    DPR_CAP: 1.5,
    MAX_DT: 0.05,
    RESIZE_DEBOUNCE_MS: 140,

    /* Colorful LED icicle curtain */
    WIRE_TOP_Y: 6,
    WIRE_SAG_DESKTOP: 18,
    WIRE_SAG_MOBILE: 11,
    STRAND_SPACING_DESKTOP: 46,
    STRAND_SPACING_MOBILE: 38,
    SWAY_AMP: 3.5,

    /* Subtle ASCII snowfall (background) */
    SNOW_COUNT_DESKTOP: 82,
    SNOW_COUNT_MOBILE: 46,
    SNOW_GLYPHS: [".", "·", "+", "*"],
    SNOW_FONT: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "JetBrains Mono", monospace',

    /* Delicate crystalline foreground snowflakes drifting ABOVE the main page */
    FRONT_SNOW_DESKTOP: 22,
    FRONT_SNOW_MOBILE: 12
  };

  /* Multi-color LED icicle palette (warm amber-gold, ruby, emerald, ice cyan, magenta-violet) */
  const LED_COLORS = [
    { name: "gold",    rgb: [255, 196, 61]  },
    { name: "ruby",    rgb: [255, 64,  96]  },
    { name: "emerald", rgb: [34,  229, 139] },
    { name: "ice",     rgb: [56,  189, 248] },
    { name: "violet",  rgb: [217, 70,  239] }
  ];

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const finePointerQuery = window.matchMedia("(hover: hover) and (pointer: fine)");

  let active = false;
  let running = false;
  let listenersBound = false;
  let animationId = null;
  let resizeTimer = null;
  let lastTime = 0;
  let elapsed = 0;

  let width = 0;
  let height = 0;
  let dpr = 1;

  let pointerX = 0;
  let pointerY = 0;
  let pointerActive = false;
  let pointerVelX = 0;
  let lastRawPointerX = 0;

  /* Offscreen caches */
  let bgCanvas = null;
  let ledGlowSprites = [];

  /* Scene objects */
  let strands = [];
  let snowPool = [];
  let frontSnow = [];
  let flakeSprite = null;
  let wavePulse = -1; /* Traveling twinkle wave triggered on tab switch */

  /*
   * --------------------------------------------------------------------------
   * HELPERS & SPRITE CACHES
   * --------------------------------------------------------------------------
   */
  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function createOffscreen(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function rgbStr(rgb, a) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
  }

  /* Pre-render soft radial LED bulb glow halos once at init (zero per-frame blur) */
  function buildLedGlowSprites() {
    ledGlowSprites = LED_COLORS.map((col) => {
      const size = 64;
      const c = createOffscreen(size, size);
      const gctx = c.getContext("2d");
      const r = size * 0.5;
      const grad = gctx.createRadialGradient(r, r, 0, r, r, r);
      grad.addColorStop(0, "rgba(255, 255, 255, 0.96)");
      grad.addColorStop(0.14, rgbStr(col.rgb, 0.88));
      grad.addColorStop(0.38, rgbStr(col.rgb, 0.28));
      grad.addColorStop(0.72, rgbStr(col.rgb, 0.06));
      grad.addColorStop(1, rgbStr(col.rgb, 0));
      gctx.fillStyle = grad;
      gctx.fillRect(0, 0, size, size);
      return c;
    });

    /* Pre-render delicate 6-point crystalline snowflake sprite for foreground layer */
    const fs = 32;
    const fc = createOffscreen(fs, fs);
    const sctx = fc.getContext("2d");
    const m = fs * 0.5;
    sctx.translate(m, m);
    sctx.strokeStyle = "rgba(240, 249, 255, 0.92)";
    sctx.lineCap = "round";
    sctx.lineWidth = 1.3;
    for (let i = 0; i < 6; i++) {
      sctx.save();
      sctx.rotate((Math.PI / 3) * i);
      sctx.beginPath();
      sctx.moveTo(0, 0);
      sctx.lineTo(0, -11);
      /* Tiny crystal side branches */
      sctx.moveTo(0, -6.5);
      sctx.lineTo(-3, -9);
      sctx.moveTo(0, -6.5);
      sctx.lineTo(3, -9);
      sctx.stroke();
      sctx.restore();
    }
    flakeSprite = fc;
  }

  /* Deep serene winter night sky gradient + whisper-soft bottom frost bank */
  function buildBackgroundCache() {
    bgCanvas = createOffscreen(width, height);
    const bctx = bgCanvas.getContext("2d");

    const sky = bctx.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#050d1e");
    sky.addColorStop(0.28, "#040914");
    sky.addColorStop(0.76, "#030812");
    sky.addColorStop(1, "#081426");
    bctx.fillStyle = sky;
    bctx.fillRect(0, 0, width, height);

    /* Subtle festive ambient wash along very top roofline */
    const washColors = [
      { x: 0.14, idx: 0, a: 0.09 }, /* gold */
      { x: 0.34, idx: 1, a: 0.07 }, /* ruby */
      { x: 0.52, idx: 2, a: 0.07 }, /* emerald */
      { x: 0.72, idx: 3, a: 0.09 }, /* ice */
      { x: 0.89, idx: 4, a: 0.07 }  /* violet */
    ];
    washColors.forEach((wc) => {
      const r = Math.max(180, width * 0.22);
      const cx = width * wc.x;
      const g = bctx.createRadialGradient(cx, 0, 0, cx, 0, r);
      g.addColorStop(0, rgbStr(LED_COLORS[wc.idx].rgb, wc.a));
      g.addColorStop(1, rgbStr(LED_COLORS[wc.idx].rgb, 0));
      bctx.fillStyle = g;
      bctx.fillRect(cx - r, 0, r * 2, r);
    });

    /* Quiet curved frost crest along the very bottom edge */
    const frostH = width < 640 ? 22 : 30;
    const fg = bctx.createLinearGradient(0, height - frostH, 0, height);
    fg.addColorStop(0, "rgba(186, 224, 255, 0)");
    fg.addColorStop(0.65, "rgba(148, 197, 240, 0.08)");
    fg.addColorStop(1, "rgba(210, 234, 255, 0.14)");
    bctx.fillStyle = fg;
    bctx.beginPath();
    bctx.moveTo(0, height);
    for (let x = 0; x <= width; x += 24) {
      const wave = Math.sin(x * 0.014) * 5 + Math.cos(x * 0.031) * 2.5;
      bctx.lineTo(x, height - frostH * 0.55 + wave);
    }
    bctx.lineTo(width, height);
    bctx.closePath();
    bctx.fill();
  }

  /* Main catenary roofline curve height at x */
  function wireYAt(x) {
    const sag = width < 640 ? CONFIG.WIRE_SAG_MOBILE : CONFIG.WIRE_SAG_DESKTOP;
    const t = x / Math.max(1, width);
    return CONFIG.WIRE_TOP_Y + Math.sin(t * Math.PI) * sag;
  }

  /* Build hanging icicle drop strands with alternating natural lengths */
  function initStrands() {
    strands = [];
    const spacing = width < 640 ? CONFIG.STRAND_SPACING_MOBILE : CONFIG.STRAND_SPACING_DESKTOP;
    const count = Math.ceil(width / spacing) + 1;
    const pattern = [0.65, 1.15, 0.85, 1.38, 0.72, 1.02];

    for (let i = 0; i < count; i++) {
      const x = Math.round(i * spacing - 4);
      const topY = wireYAt(x);
      const isEdge = x < width * 0.16 || x > width * 0.84;
      const baseLen = width < 640 ? 44 : (isEdge ? 92 : 66);
      const length = Math.round(baseLen * pattern[i % pattern.length] * rand(0.86, 1.12));
      const bulbCount = Math.max(2, Math.round(length / (width < 640 ? 18 : 22)));
      const bulbs = [];

      for (let b = 0; b < bulbCount; b++) {
        const frac = (b + 0.85) / bulbCount;
        const colorIdx = (i * 2 + b) % LED_COLORS.length;
        bulbs.push({
          frac,
          colorIdx,
          phase: rand(0, Math.PI * 2),
          twinkleSpeed: rand(1.1, 2.4),
          size: b === bulbCount - 1 ? rand(24, 30) : rand(18, 25),
          coreR: b === bulbCount - 1 ? 2.1 : 1.75
        });
      }

      strands.push({
        x,
        topY,
        length,
        bulbs,
        swayPhase: rand(0, Math.PI * 2),
        swaySpeed: rand(0.7, 1.15),
        windOffset: 0
      });
    }
  }

  /* Initialize pre-allocated ASCII snowfall pool */
  function initSnow() {
    const count = width < 640 ? CONFIG.SNOW_COUNT_MOBILE : CONFIG.SNOW_COUNT_DESKTOP;
    snowPool = Array.from({ length: count }, () => {
      const depth = rand(0.32, 1.0);
      const glyphIdx = depth < 0.48 ? 0 : depth < 0.68 ? 1 : depth < 0.86 ? 2 : 3;
      return {
        x: rand(0, width),
        y: rand(0, height),
        depth,
        glyph: CONFIG.SNOW_GLYPHS[glyphIdx],
        fontSize: Math.round(9 + depth * 6),
        speedY: 16 + depth * 30,
        swayAmp: 8 + depth * 18,
        swaySpeed: rand(0.6, 1.5),
        swayPhase: rand(0, Math.PI * 2),
        baseAlpha: 0.18 + depth * 0.44,
        tint: Math.random() < 0.14 ? "#fde68a" : "#e2f1ff"
      };
    });
  }

  function initFrontSnow() {
    const count = width < 640 ? CONFIG.FRONT_SNOW_MOBILE : CONFIG.FRONT_SNOW_DESKTOP;
    frontSnow = Array.from({ length: count }, () => {
      const depth = rand(0.45, 1.0);
      return {
        x: rand(0, width),
        y: rand(0, height),
        depth,
        size: Math.round(9 + depth * 11),
        speedY: 14 + depth * 22,
        swayAmp: 10 + depth * 16,
        swaySpeed: rand(0.5, 1.1),
        swayPhase: rand(0, Math.PI * 2),
        rot: rand(0, Math.PI * 2),
        rotSpeed: rand(-0.45, 0.45),
        alpha: 0.2 + depth * 0.34,
        isCrystal: Math.random() < 0.62
      };
    });
  }

  function initScene() {
    width = window.innerWidth;
    height = window.innerHeight;
    const dprLimit = width < 640 ? 1.25 : CONFIG.DPR_CAP;
    dpr = Math.min(window.devicePixelRatio || 1, dprLimit);

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    if (frontCanvas) {
      frontCanvas.width = Math.round(width * dpr);
      frontCanvas.height = Math.round(height * dpr);
      frontCanvas.style.width = `${width}px`;
      frontCanvas.style.height = `${height}px`;
    }

    if (ledGlowSprites.length === 0) {
      buildLedGlowSprites();
    }
    buildBackgroundCache();
    initStrands();
    initSnow();
    initFrontSnow();
  }

  /*
   * --------------------------------------------------------------------------
   * PER-FRAME RENDERER
   * --------------------------------------------------------------------------
   */
  function drawFrame(dt, animate) {
    if (animate) {
      elapsed += dt;
      if (wavePulse >= 0) {
        wavePulse += dt * 1.45;
        if (wavePulse > 1.3) wavePulse = -1;
      }
      pointerVelX *= Math.exp(-dt * 5);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    /* 1. Deep winter sky & quiet bottom frost crest */
    ctx.drawImage(bgCanvas, 0, 0);

    /* 2. Falling monospace ASCII snow */
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    let lastFontSize = -1;
    for (let i = 0; i < snowPool.length; i++) {
      const s = snowPool[i];
      if (animate) {
        s.swayPhase += s.swaySpeed * dt;
        s.y += s.speedY * dt;
        s.x += (Math.sin(s.swayPhase) * s.swayAmp + (pointerActive ? pointerVelX * 0.08 * s.depth : 0)) * dt;

        if (s.y > height + 12) {
          s.y = -12;
          s.x = rand(0, width);
        }
        if (s.x < -12) s.x = width + 12;
        else if (s.x > width + 12) s.x = -12;
      }

      if (s.fontSize !== lastFontSize) {
        lastFontSize = s.fontSize;
        ctx.font = `${s.fontSize}px ${CONFIG.SNOW_FONT}`;
      }
      ctx.globalAlpha = s.baseAlpha;
      ctx.fillStyle = s.tint;
      ctx.fillText(s.glyph, s.x, s.y);
    }
    ctx.globalAlpha = 1;

    /* 3. Sagging roofline main wire */
    ctx.strokeStyle = "rgba(148, 178, 212, 0.34)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, wireYAt(0));
    for (let x = 16; x <= width; x += 16) {
      ctx.lineTo(x, wireYAt(x));
    }
    ctx.lineTo(width, wireYAt(width));
    ctx.stroke();

    /* 4. Hanging vertical icicle drop wires */
    ctx.strokeStyle = "rgba(162, 194, 228, 0.24)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < strands.length; i++) {
      const st = strands[i];
      if (animate) {
        /* Gentle pointer breeze deflection when cursor passes near top edge */
        if (pointerActive && pointerY < 190) {
          const dx = st.x - pointerX;
          if (Math.abs(dx) < 95) {
            const push = (1 - Math.abs(dx) / 95) * (pointerVelX * 0.14 + (dx >= 0 ? 12 : -12));
            st.windOffset += (push - st.windOffset) * Math.min(1, dt * 6);
          } else {
            st.windOffset *= Math.exp(-dt * 2.8);
          }
        } else {
          st.windOffset *= Math.exp(-dt * 2.8);
        }
      }

      const sway = animate
        ? Math.sin(elapsed * st.swaySpeed + st.swayPhase) * CONFIG.SWAY_AMP + st.windOffset
        : 0;
      const tipX = st.x + sway;
      const tipY = st.topY + st.length;
      const ctrlX = st.x + sway * 0.35;
      const ctrlY = st.topY + st.length * 0.52;

      ctx.moveTo(st.x, st.topY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      st._sway = sway;
    }
    ctx.stroke();

    /* 5. Colorful glowing LED icicle bulbs (additive pre-rendered sprite pass) */
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < strands.length; i++) {
      const st = strands[i];
      const sway = st._sway || 0;
      const normX = st.x / Math.max(1, width);

      for (let b = 0; b < st.bulbs.length; b++) {
        const bulb = st.bulbs[b];
        const f = bulb.frac;
        /* Point along quadratic curve */
        const bx = st.x + sway * (f * f * 0.65 + f * 0.35);
        const by = st.topY + st.length * f;

        let brightness = 0.85;
        if (animate) {
          const twinkle = 0.72 + Math.sin(elapsed * bulb.twinkleSpeed + bulb.phase) * 0.24;
          const wave = Math.sin(normX * 7 - elapsed * 0.85) * 0.1;
          let pulseBoost = 0;
          if (wavePulse >= 0) {
            const dist = Math.abs(normX - wavePulse);
            if (dist < 0.16) pulseBoost = (1 - dist / 0.16) * 0.35;
          }
          brightness = Math.min(1, Math.max(0.32, twinkle + wave + pulseBoost));
        }

        const sz = bulb.size * (0.9 + brightness * 0.18);
        ctx.globalAlpha = brightness * 0.92;
        ctx.drawImage(ledGlowSprites[bulb.colorIdx], bx - sz * 0.5, by - sz * 0.5, sz, sz);

        /* Crisp white-hot LED filament core */
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.72 + brightness * 0.28).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(bx, by, bulb.coreR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    /* 6. Foreground subtle crystalline snowflakes drifting ABOVE page content */
    if (fctx) {
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fctx.clearRect(0, 0, width, height);
      for (let i = 0; i < frontSnow.length; i++) {
        const f = frontSnow[i];
        if (animate) {
          f.swayPhase += f.swaySpeed * dt;
          f.rot += f.rotSpeed * dt;
          f.y += f.speedY * dt;
          f.x += (Math.sin(f.swayPhase) * f.swayAmp + (pointerActive ? pointerVelX * 0.05 * f.depth : 0)) * dt;

          if (f.y > height + 20) {
            f.y = -20;
            f.x = rand(0, width);
          }
          if (f.x < -20) f.x = width + 20;
          else if (f.x > width + 20) f.x = -20;
        }

        fctx.globalAlpha = f.alpha;
        if (f.isCrystal && flakeSprite) {
          fctx.save();
          fctx.translate(f.x, f.y);
          fctx.rotate(f.rot);
          fctx.drawImage(flakeSprite, -f.size * 0.5, -f.size * 0.5, f.size, f.size);
          fctx.restore();
        } else {
          fctx.fillStyle = "#eaf6ff";
          fctx.beginPath();
          fctx.arc(f.x, f.y, f.depth * 1.8 + 0.9, 0, Math.PI * 2);
          fctx.fill();
        }
      }
      fctx.globalAlpha = 1;
    }
  }

  /*
   * --------------------------------------------------------------------------
   * NATURAL PER-LETTER SNOW CAPS ON #profile-name ("Ali Hammad")
   * --------------------------------------------------------------------------
   * Measures each character's exact bounding box via Range.getClientRects()
   * and generates an organic SVG snow cap hugging that letter's top contour
   * (with puffy mounds, cool underside shading, and subtle snow drips).
   */
  const SVG_NS = "http://www.w3.org/2000/svg";

  function removeNameSnowCaps() {
    const h1 = document.getElementById("profile-name");
    if (!h1) return;
    const existing = h1.querySelector(".winter-snow-caps");
    if (existing) existing.remove();
  }

  function buildLetterCapPath(ch, x, w, h) {
    /* Vertical anchors relative to h1 line-height box (Inter 700, line-height 1.2) */
    const capY = h * 0.145; /* Top edge of capitals & ascenders (A, l, i, H, d-stem) */
    const xY = h * 0.315;   /* Top edge of lowercase x-height (a, m, d-bowl) */

    switch (ch) {
      case "A": {
        /* Peaked capital A: snow drapes over the apex and slopes down with a drip */
        const cx = x + w * 0.5;
        const l = x + w * 0.14;
        const r = x + w * 0.86;
        return [
          `M ${l.toFixed(1)} ${(capY + 4.5).toFixed(1)}`,
          `C ${(l + 1).toFixed(1)} ${(capY - 2).toFixed(1)}, ${(cx - 4).toFixed(1)} ${(capY - 5.2).toFixed(1)}, ${cx.toFixed(1)} ${(capY - 4.8).toFixed(1)}`,
          `C ${(cx + 4).toFixed(1)} ${(capY - 5.2).toFixed(1)}, ${(r - 1).toFixed(1)} ${(capY - 2).toFixed(1)}, ${r.toFixed(1)} ${(capY + 4.2).toFixed(1)}`,
          `C ${(r + 0.6).toFixed(1)} ${(capY + 6.8).toFixed(1)}, ${(r - 2.2).toFixed(1)} ${(capY + 6.5).toFixed(1)}, ${(r - 2.6).toFixed(1)} ${(capY + 3.2).toFixed(1)}`,
          `Q ${(cx + 2).toFixed(1)} ${(capY + 0.8).toFixed(1)}, ${cx.toFixed(1)} ${(capY + 1.4).toFixed(1)}`,
          `Q ${(cx - 2.5).toFixed(1)} ${(capY + 1).toFixed(1)}, ${(l + 2.4).toFixed(1)} ${(capY + 3.6).toFixed(1)}`,
          `C ${(l + 1.5).toFixed(1)} ${(capY + 6.8).toFixed(1)}, ${(l - 0.8).toFixed(1)} ${(capY + 6.5).toFixed(1)}, ${l.toFixed(1)} ${(capY + 4.5).toFixed(1)} Z`
        ].join(" ");
      }
      case "l":
      case "i": {
        /* Narrow tall stem / dot: cozy puffy snow tuft */
        const l = x - 0.8;
        const r = x + w + 0.8;
        const cx = x + w * 0.5;
        const top = ch === "i" ? capY - 0.5 : capY;
        return [
          `M ${l.toFixed(1)} ${(top + 1.8).toFixed(1)}`,
          `C ${l.toFixed(1)} ${(top - 3.8).toFixed(1)}, ${r.toFixed(1)} ${(top - 3.8).toFixed(1)}, ${r.toFixed(1)} ${(top + 1.8).toFixed(1)}`,
          `C ${(r + 0.3).toFixed(1)} ${(top + 4.2).toFixed(1)}, ${(r - 1.6).toFixed(1)} ${(top + 4.4).toFixed(1)}, ${(r - 2.0).toFixed(1)} ${(top + 2.2).toFixed(1)}`,
          `Q ${cx.toFixed(1)} ${(top + 1.6).toFixed(1)}, ${(l + 1.4).toFixed(1)} ${(top + 2.4).toFixed(1)}`,
          `C ${(l + 0.5).toFixed(1)} ${(top + 3.6).toFixed(1)}, ${l.toFixed(1)} ${(top + 3.2).toFixed(1)}, ${l.toFixed(1)} ${(top + 1.8).toFixed(1)} Z`
        ].join(" ");
      }
      case "H": {
        /* Two tall posts on left & right with a dip in the middle, like reference H */
        const l1 = x + w * 0.04;
        const r1 = x + w * 0.38;
        const l2 = x + w * 0.62;
        const r2 = x + w * 0.96;
        const p1 = [
          `M ${l1.toFixed(1)} ${(capY + 1.6).toFixed(1)}`,
          `C ${l1.toFixed(1)} ${(capY - 4.2).toFixed(1)}, ${r1.toFixed(1)} ${(capY - 4.4).toFixed(1)}, ${r1.toFixed(1)} ${(capY + 1.4).toFixed(1)}`,
          `C ${r1.toFixed(1)} ${(capY + 4.6).toFixed(1)}, ${(r1 - 2.2).toFixed(1)} ${(capY + 4.8).toFixed(1)}, ${(r1 - 2.6).toFixed(1)} ${(capY + 2.0).toFixed(1)}`,
          `Q ${((l1 + r1) / 2).toFixed(1)} ${(capY + 1.4).toFixed(1)}, ${(l1 + 2.0).toFixed(1)} ${(capY + 2.2).toFixed(1)}`,
          `C ${(l1 + 0.8).toFixed(1)} ${(capY + 4.2).toFixed(1)}, ${l1.toFixed(1)} ${(capY + 3.8).toFixed(1)}, ${l1.toFixed(1)} ${(capY + 1.6).toFixed(1)} Z`
        ].join(" ");
        const p2 = [
          `M ${l2.toFixed(1)} ${(capY + 1.4).toFixed(1)}`,
          `C ${l2.toFixed(1)} ${(capY - 4.0).toFixed(1)}, ${r2.toFixed(1)} ${(capY - 4.2).toFixed(1)}, ${r2.toFixed(1)} ${(capY + 1.6).toFixed(1)}`,
          `C ${(r2 + 0.4).toFixed(1)} ${(capY + 4.4).toFixed(1)}, ${(r2 - 1.8).toFixed(1)} ${(capY + 4.6).toFixed(1)}, ${(r2 - 2.2).toFixed(1)} ${(capY + 2.0).toFixed(1)}`,
          `Q ${((l2 + r2) / 2).toFixed(1)} ${(capY + 1.2).toFixed(1)}, ${(l2 + 1.8).toFixed(1)} ${(capY + 2.0).toFixed(1)}`,
          `C ${(l2 + 0.6).toFixed(1)} ${(capY + 3.6).toFixed(1)}, ${l2.toFixed(1)} ${(capY + 3.2).toFixed(1)}, ${l2.toFixed(1)} ${(capY + 1.4).toFixed(1)} Z`
        ].join(" ");
        return `${p1} ${p2}`;
      }
      case "d": {
        /* Lower bowl on left (xY), tall ascender on right (capY) */
        const bl = x + w * 0.06;
        const br = x + w * 0.62;
        const sl = x + w * 0.60;
        const sr = x + w * 0.96;
        const bowl = [
          `M ${bl.toFixed(1)} ${(xY + 2.4).toFixed(1)}`,
          `C ${(bl + 0.5).toFixed(1)} ${(xY - 3.6).toFixed(1)}, ${(br - 0.5).toFixed(1)} ${(xY - 3.8).toFixed(1)}, ${br.toFixed(1)} ${(xY + 1.6).toFixed(1)}`,
          `Q ${((bl + br) / 2).toFixed(1)} ${(xY + 1.0).toFixed(1)}, ${(bl + 2.2).toFixed(1)} ${(xY + 2.8).toFixed(1)}`,
          `C ${(bl + 1.2).toFixed(1)} ${(xY + 5.2).toFixed(1)}, ${bl.toFixed(1)} ${(xY + 4.8).toFixed(1)}, ${bl.toFixed(1)} ${(xY + 2.4).toFixed(1)} Z`
        ].join(" ");
        const stem = [
          `M ${sl.toFixed(1)} ${(capY + 1.5).toFixed(1)}`,
          `C ${sl.toFixed(1)} ${(capY - 4.0).toFixed(1)}, ${sr.toFixed(1)} ${(capY - 4.2).toFixed(1)}, ${sr.toFixed(1)} ${(capY + 1.6).toFixed(1)}`,
          `C ${(sr + 0.4).toFixed(1)} ${(capY + 4.6).toFixed(1)}, ${(sr - 1.6).toFixed(1)} ${(capY + 4.8).toFixed(1)}, ${(sr - 2.0).toFixed(1)} ${(capY + 2.0).toFixed(1)}`,
          `Q ${((sl + sr) / 2).toFixed(1)} ${(capY + 1.2).toFixed(1)}, ${sl.toFixed(1)} ${(capY + 1.5).toFixed(1)} Z`
        ].join(" ");
        return `${bowl} ${stem}`;
      }
      case "m": {
        /* Two rounded arches at x-height with a gentle dip and a side drip */
        const l = x + w * 0.04;
        const mid = x + w * 0.52;
        const r = x + w * 0.97;
        return [
          `M ${l.toFixed(1)} ${(xY + 1.8).toFixed(1)}`,
          `C ${(l + 1).toFixed(1)} ${(xY - 4.2).toFixed(1)}, ${(mid - 2).toFixed(1)} ${(xY - 4.4).toFixed(1)}, ${mid.toFixed(1)} ${(xY - 1.6).toFixed(1)}`,
          `C ${(mid + 2).toFixed(1)} ${(xY - 4.5).toFixed(1)}, ${(r - 1).toFixed(1)} ${(xY - 4.0).toFixed(1)}, ${r.toFixed(1)} ${(xY + 2.0).toFixed(1)}`,
          `C ${(r + 0.4).toFixed(1)} ${(xY + 5.2).toFixed(1)}, ${(r - 1.8).toFixed(1)} ${(xY + 5.4).toFixed(1)}, ${(r - 2.3).toFixed(1)} ${(xY + 2.2).toFixed(1)}`,
          `Q ${(mid + 3).toFixed(1)} ${(xY + 0.6).toFixed(1)}, ${mid.toFixed(1)} ${(xY + 1.6).toFixed(1)}`,
          `Q ${(l + 4).toFixed(1)} ${(xY + 0.8).toFixed(1)}, ${(l + 2.0).toFixed(1)} ${(xY + 2.4).toFixed(1)}`,
          `C ${(l + 0.8).toFixed(1)} ${(xY + 4.4).toFixed(1)}, ${l.toFixed(1)} ${(xY + 3.8).toFixed(1)}, ${l.toFixed(1)} ${(xY + 1.8).toFixed(1)} Z`
        ].join(" ");
      }
      default: {
        /* Rounded x-height letters like 'a' */
        const l = x + w * 0.06;
        const r = x + w * 0.94;
        const cx = x + w * 0.5;
        return [
          `M ${l.toFixed(1)} ${(xY + 2.2).toFixed(1)}`,
          `C ${(l + 1).toFixed(1)} ${(xY - 4.0).toFixed(1)}, ${(r - 1).toFixed(1)} ${(xY - 4.2).toFixed(1)}, ${r.toFixed(1)} ${(xY + 2.0).toFixed(1)}`,
          `C ${(r + 0.3).toFixed(1)} ${(xY + 4.8).toFixed(1)}, ${(r - 1.8).toFixed(1)} ${(xY + 5.0).toFixed(1)}, ${(r - 2.2).toFixed(1)} ${(xY + 2.2).toFixed(1)}`,
          `Q ${cx.toFixed(1)} ${(xY + 0.8).toFixed(1)}, ${(l + 2.0).toFixed(1)} ${(xY + 2.6).toFixed(1)}`,
          `C ${(l + 0.8).toFixed(1)} ${(xY + 4.6).toFixed(1)}, ${l.toFixed(1)} ${(xY + 4.2).toFixed(1)}, ${l.toFixed(1)} ${(xY + 2.2).toFixed(1)} Z`
        ].join(" ");
      }
    }
  }

  function buildNameSnowCaps() {
    if (!active) return;
    const h1 = document.getElementById("profile-name");
    if (!h1) return;

    removeNameSnowCaps();

    const textNode = Array.from(h1.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim().length > 0
    );
    if (!textNode) return;

    const h1Rect = h1.getBoundingClientRect();
    if (!h1Rect.width || !h1Rect.height) return;

    const text = textNode.textContent;
    const range = document.createRange();
    const paths = [];

    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (/\s/.test(ch)) continue;
      range.setStart(textNode, i);
      range.setEnd(textNode, i + 1);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const relX = rect.left - h1Rect.left;
      const d = buildLetterCapPath(ch, relX, rect.width, h1Rect.height);
      if (d) paths.push(d);
    }

    if (!paths.length) return;

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "winter-snow-caps");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", `0 0 ${h1Rect.width.toFixed(1)} ${h1Rect.height.toFixed(1)}`);

    const defs = document.createElementNS(SVG_NS, "defs");
    const grad = document.createElementNS(SVG_NS, "linearGradient");
    grad.setAttribute("id", "winter-snow-cap-grad");
    grad.setAttribute("x1", "0");
    grad.setAttribute("y1", "0");
    grad.setAttribute("x2", "0");
    grad.setAttribute("y2", "1");

    const stops = [
      ["0%", "#ffffff"],
      ["58%", "#eef8ff"],
      ["88%", "#c9e6fa"],
      ["100%", "#9fd0f2"]
    ];
    stops.forEach(([offset, color]) => {
      const stop = document.createElementNS(SVG_NS, "stop");
      stop.setAttribute("offset", offset);
      stop.setAttribute("stop-color", color);
      grad.appendChild(stop);
    });
    defs.appendChild(grad);
    svg.appendChild(defs);

    paths.forEach((d) => {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "url(#winter-snow-cap-grad)");
      svg.appendChild(path);
    });

    h1.appendChild(svg);
  }

  /*
   * --------------------------------------------------------------------------
   * LOOP & LIFECYCLE MANAGEMENT
   * --------------------------------------------------------------------------
   */
  function loop(now) {
    if (!running) return;
    const rawDt = (now - lastTime) / 1000;
    lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0), CONFIG.MAX_DT);

    drawFrame(dt, true);
    animationId = window.requestAnimationFrame(loop);
  }

  function startLoop() {
    if (!active || running || reducedMotionQuery.matches || document.hidden) return;
    running = true;
    lastTime = performance.now();
    animationId = window.requestAnimationFrame(loop);
  }

  function stopLoop() {
    running = false;
    if (animationId !== null) {
      window.cancelAnimationFrame(animationId);
      animationId = null;
    }
  }

  function onResize() {
    if (!active) return;
    const nextW = window.innerWidth;
    const nextH = window.innerHeight;
    if (!finePointerQuery.matches && nextW === width && Math.abs(nextH - height) < 110) {
      return;
    }
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!active) return;
      initScene();
      buildNameSnowCaps();
      if (reducedMotionQuery.matches || !running) {
        drawFrame(0, false);
      }
    }, CONFIG.RESIZE_DEBOUNCE_MS);
  }

  function onPointerMove(e) {
    if (!active || !finePointerQuery.matches) return;
    if (e.pointerType && e.pointerType !== "mouse") return;
    pointerActive = true;
    pointerVelX = Math.max(-180, Math.min(180, (e.clientX - lastRawPointerX) * 8));
    lastRawPointerX = e.clientX;
    pointerX = e.clientX;
    pointerY = e.clientY;
  }

  function onPointerLeave() {
    pointerActive = false;
    pointerVelX = 0;
  }

  function onVisibilityChange() {
    if (!active) return;
    if (document.hidden) {
      stopLoop();
    } else if (!reducedMotionQuery.matches) {
      startLoop();
    }
  }

  function onReducedMotionChange() {
    if (!active) return;
    if (reducedMotionQuery.matches) {
      stopLoop();
      drawFrame(0, false);
    } else {
      startLoop();
    }
  }

  function bindListeners() {
    if (listenersBound) return;
    listenersBound = true;
    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("mouseleave", onPointerLeave, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (reducedMotionQuery.addEventListener) {
      reducedMotionQuery.addEventListener("change", onReducedMotionChange);
    }
  }

  function unbindListeners() {
    if (!listenersBound) return;
    listenersBound = false;
    window.removeEventListener("resize", onResize);
    window.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("mouseleave", onPointerLeave);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (reducedMotionQuery.removeEventListener) {
      reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
    }
  }

  /*
   * Public Controller API (Exposed to js/app.js)
   */
  window.WinterController = {
    start() {
      if (active) return;
      active = true;
      pointerActive = false;
      wavePulse = -1;
      initScene();
      buildNameSnowCaps();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (active) buildNameSnowCaps();
        });
      }
      bindListeners();
      drawFrame(0, false);
      if (!reducedMotionQuery.matches && !document.hidden) {
        startLoop();
      }
    },
    pulse() {
      if (!active || reducedMotionQuery.matches) return;
      wavePulse = 0;
    },
    stop() {
      active = false;
      stopLoop();
      clearTimeout(resizeTimer);
      resizeTimer = null;
      unbindListeners();
      removeNameSnowCaps();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (fctx && frontCanvas) {
        fctx.setTransform(1, 0, 0, 1, 0, 0);
        fctx.clearRect(0, 0, frontCanvas.width, frontCanvas.height);
      }
    },
    destroy() {
      this.stop();
      bgCanvas = null;
      flakeSprite = null;
      strands = [];
      snowPool = [];
      frontSnow = [];
    }
  };
})();
