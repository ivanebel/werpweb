'use strict';

(function () {
  const canvas = document.getElementById('cuneiform-background');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = motionQuery.matches;
  let animationId = null;
  let lastFrame = 0;

  // Stylized cuneiform glyphs built from wedge strokes in normalized
  // coordinates. Drawing them procedurally avoids depending on ancient-script
  // fonts being installed on the visitor's device.
  const GLYPHS = [
    [
      [-0.38, -0.32, 0.38, -0.32],
      [-0.32, -0.32, -0.32, 0.34],
      [0.04, -0.32, 0.04, 0.34],
      [-0.38, 0.33, 0.38, 0.33],
    ],
    [
      [-0.38, -0.2, 0.38, -0.2],
      [0, -0.38, 0, 0.38],
      [-0.3, 0.3, 0.3, 0.3],
    ],
    [
      [-0.36, -0.34, 0.36, -0.34],
      [-0.36, -0.34, -0.36, 0.34],
      [-0.36, 0.34, 0.36, 0.34],
      [0.36, -0.34, 0.36, 0.34],
    ],
    [
      [-0.38, 0, 0.38, 0],
      [-0.2, -0.34, 0.2, -0.34],
      [-0.2, 0.34, 0.2, 0.34],
    ],
    [
      [-0.32, -0.36, -0.32, 0.36],
      [0, -0.36, 0, 0.36],
      [0.32, -0.36, 0.32, 0.36],
      [-0.38, 0, 0.38, 0],
    ],
    [
      [-0.38, -0.3, 0.25, -0.3],
      [0.25, -0.3, 0.25, 0.3],
      [-0.38, 0.3, 0.25, 0.3],
      [-0.34, -0.05, -0.08, -0.05],
    ],
    [
      [-0.36, -0.3, 0.36, -0.3],
      [-0.36, -0.05, 0.36, -0.05],
      [-0.36, 0.2, 0.36, 0.2],
      [-0.2, -0.3, -0.2, 0.2],
    ],
    [
      [-0.36, 0, 0.46, 0],
      [-0.22, -0.3, -0.22, 0.3],
      [0.14, -0.24, 0.14, 0.24],
    ],
    [
      [-0.36, -0.3, 0.22, 0.02],
      [0.34, -0.26, -0.16, 0.28],
      [-0.34, 0.3, 0.34, 0.3],
    ],
    [
      [-0.34, -0.34, 0.34, -0.34],
      [0.2, -0.34, 0.2, 0.34],
      [-0.34, 0.34, 0.34, 0.34],
      [-0.12, -0.1, -0.12, 0.2],
    ],
    [
      [-0.28, -0.36, 0.28, -0.36],
      [-0.28, -0.12, 0.28, -0.12],
      [-0.28, 0.12, 0.28, 0.12],
      [-0.28, 0.36, 0.28, 0.36],
    ],
    [
      [-0.36, -0.22, 0.02, -0.22],
      [0.02, -0.36, 0.02, 0.3],
      [-0.32, 0.3, 0.36, 0.3],
      [0.24, 0.06, 0.36, 0.06],
    ],
  ];

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const smoothstep = (t) => t * t * (3 - 2 * t);

  let width = 0;
  let height = 0;
  let radius = 180;
  let glyphs = [];

  const pointer = {
    x: typeof window !== 'undefined' ? window.innerWidth * 0.5 : 0,
    y: typeof window !== 'undefined' ? window.innerHeight * 0.42 : 0,
    targetX: 0,
    targetY: 0,
    active: false,
  };
  pointer.targetX = pointer.x;
  pointer.targetY = pointer.y;

  function drawWedge(stroke, color, glow) {
    const [x1, y1, x2, y2] = stroke;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (length < 0.001) return;
    const ux = dx / length;
    const uy = dy / length;
    const nx = -uy;
    const ny = ux;

    const headLength = Math.min(length * 0.42, 0.2);
    const headHalf = 0.062;
    const tailHalf = 0.011;

    ctx.fillStyle = color;
    ctx.shadowColor = glow > 0.015 ? `rgba(236, 193, 112, ${0.72 * glow})` : 'transparent';
    ctx.shadowBlur = glow > 0.015 ? 16 * glow : 0;

    // Wedge head: pointed start opening into a triangular base.
    ctx.beginPath();
    ctx.moveTo(x1 - ux * 0.035, y1 - uy * 0.035);
    ctx.lineTo(x1 + ux * headLength + nx * headHalf, y1 + uy * headLength + ny * headHalf);
    ctx.lineTo(x1 + ux * headLength - nx * headHalf, y1 + uy * headLength - ny * headHalf);
    ctx.closePath();
    ctx.fill();

    // Thin tapered tail continuing from the wedge head.
    const tailStart = x1 + ux * headLength * 0.72;
    const tailStartY = y1 + uy * headLength * 0.72;
    ctx.beginPath();
    ctx.moveTo(tailStart + nx * headHalf * 0.27, tailStartY + ny * headHalf * 0.27);
    ctx.lineTo(x2 + nx * tailHalf, y2 + ny * tailHalf);
    ctx.lineTo(x2 - nx * tailHalf, y2 - ny * tailHalf);
    ctx.lineTo(tailStart - nx * headHalf * 0.27, tailStartY - ny * headHalf * 0.27);
    ctx.closePath();
    ctx.fill();
  }

  function drawGlyph(glyph, time) {
    let influence = 0;
    if (pointer.active) {
      const distance = Math.hypot(glyph.x - pointer.x, glyph.y - pointer.y);
      if (distance < radius) {
        influence = smoothstep(1 - distance / radius);
      }
    }

    const pulse = 0.88 + 0.12 * Math.sin(time * 0.00035 + glyph.phase);
    const alpha = clamp(glyph.alpha * pulse + influence * 0.8, 0, 0.96);
    const red = Math.round(176 + (247 - 176) * influence);
    const green = Math.round(139 + (214 - 139) * influence);
    const blue = Math.round(79 + (154 - 79) * influence);
    const color = `rgba(${red}, ${green}, ${blue}, ${alpha})`;

    ctx.save();
    ctx.translate(glyph.x, glyph.y);
    ctx.rotate(glyph.rotation);
    const scale = glyph.size * (1 + influence * 0.08);
    ctx.scale(scale, scale);
    for (const stroke of glyph.pattern) {
      drawWedge(stroke, color, influence);
    }
    ctx.restore();
  }

  function renderFrame(time) {
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);

    if (pointer.active) {
      const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, radius * 1.15);
      glow.addColorStop(0, 'rgba(231, 188, 106, 0.085)');
      glow.addColorStop(0.5, 'rgba(231, 188, 106, 0.025)');
      glow.addColorStop(1, 'rgba(231, 188, 106, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(pointer.x - radius * 1.15, pointer.y - radius * 1.15, radius * 2.3, radius * 2.3);
    }

    for (const glyph of glyphs) {
      drawGlyph(glyph, time);
    }
  }

  function makeGlyphs() {
    const area = width * height;
    const count = clamp(Math.round(area / 23000), 16, 72);
    glyphs = [];
    for (let i = 0; i < count; i += 1) {
      glyphs.push({
        x: Math.random() * width,
        y: Math.random() * height,
        size: 22 + Math.random() * 34,
        rotation: (Math.random() - 0.5) * 0.9,
        pattern: GLYPHS[Math.floor(Math.random() * GLYPHS.length)],
        alpha: 0.075 + Math.random() * 0.105,
        phase: Math.random() * Math.PI * 2,
        vx: (Math.random() - 0.5) * 0.008,
        vy: (Math.random() - 0.5) * 0.006,
      });
    }
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    radius = clamp(Math.min(width, height) * 0.24, 135, 215);
    makeGlyphs();
    if (reduceMotion) renderFrame(0);
  }

  function tick(time) {
    if (reduceMotion) {
      animationId = null;
      return;
    }
    if (!lastFrame) lastFrame = time;
    const delta = Math.min(32, time - lastFrame);
    lastFrame = time;

    if (pointer.active) {
      const easing = Math.min(1, delta * 0.012);
      pointer.x += (pointer.targetX - pointer.x) * easing;
      pointer.y += (pointer.targetY - pointer.y) * easing;
    }

    const margin = 90;
    for (const glyph of glyphs) {
      glyph.x += glyph.vx * delta;
      glyph.y += glyph.vy * delta;
      if (glyph.x < -margin) glyph.x = width + margin;
      else if (glyph.x > width + margin) glyph.x = -margin;
      if (glyph.y < -margin) glyph.y = height + margin;
      else if (glyph.y > height + margin) glyph.y = -margin;
    }

    renderFrame(time);
    animationId = window.requestAnimationFrame(tick);
  }

  function start() {
    if (animationId !== null || reduceMotion) return;
    lastFrame = 0;
    animationId = window.requestAnimationFrame(tick);
  }

  function stop() {
    if (animationId !== null) {
      window.cancelAnimationFrame(animationId);
      animationId = null;
    }
  }

  let touchTimer = null;
  function onPointerMove(event) {
    pointer.targetX = event.clientX;
    pointer.targetY = event.clientY;
    pointer.active = true;
    if (reduceMotion) {
      pointer.x = pointer.targetX;
      pointer.y = pointer.targetY;
      renderFrame(0);
    }
    if (event.pointerType === 'touch') {
      window.clearTimeout(touchTimer);
      touchTimer = window.setTimeout(() => {
        pointer.active = false;
        if (reduceMotion) renderFrame(0);
      }, 1600);
    }
  }

  function deactivatePointer() {
    pointer.active = false;
    if (reduceMotion) renderFrame(0);
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerMove, { passive: true });
  document.documentElement.addEventListener('mouseleave', deactivatePointer);
  window.addEventListener('blur', deactivatePointer);

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resize();
      if (!reduceMotion) start();
    }, 120);
  });

  const onMotionPreferenceChange = (event) => {
    reduceMotion = event.matches;
    if (reduceMotion) {
      stop();
      renderFrame(0);
    } else {
      start();
    }
  };
  if (typeof motionQuery.addEventListener === 'function') {
    motionQuery.addEventListener('change', onMotionPreferenceChange);
  }

  resize();
  if (reduceMotion) {
    renderFrame(0);
  } else {
    start();
  }
})();
