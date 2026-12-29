import { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  size: number;
  /** 0 is far away, 1 is close: near flakes are bigger, faster and brighter. */
  depth: number;
  phase: number;
  spin: number;
  crystal: boolean;
}

const SPRITE = 64;

function sprite(draw: (context: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SPRITE;
  const context = canvas.getContext('2d');
  if (context) {
    context.translate(SPRITE / 2, SPRITE / 2);
    draw(context);
  }
  return canvas;
}

function crystalSprite(): HTMLCanvasElement {
  return sprite((context) => {
    context.strokeStyle = '#fff';
    context.lineWidth = 3.4;
    context.lineCap = 'round';
    for (let arm = 0; arm < 6; arm++) {
      context.rotate(Math.PI / 3);
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(0, -28);
      for (const [at, reach] of [
        [-12, 7],
        [-20, 6],
      ] as const) {
        context.moveTo(-reach, at - reach);
        context.lineTo(0, at);
        context.lineTo(reach, at - reach);
      }
      context.stroke();
    }
  });
}

function dotSprite(): HTMLCanvasElement {
  return sprite((context) => {
    const glow = context.createRadialGradient(0, 0, 0, 0, 0, SPRITE / 2);
    glow.addColorStop(0, '#fff');
    glow.addColorStop(0.45, 'rgb(255 255 255 / 0.85)');
    glow.addColorStop(1, 'rgb(255 255 255 / 0)');
    context.fillStyle = glow;
    context.fillRect(-SPRITE / 2, -SPRITE / 2, SPRITE, SPRITE);
  });
}

function newFlake(width: number, height: number): Flake {
  const depth = Math.random() ** 2;
  const crystal = Math.random() < 0.34;
  return {
    x: Math.random() * width,
    y: Math.random() * height,
    size: crystal ? 9 + depth * 13 : 3 + depth * 5,
    depth,
    phase: Math.random() * Math.PI * 2,
    spin: (Math.random() - 0.5) * 0.9,
    crystal,
  };
}

/**
 * Snowfall behind the content. It answers to scrolling, so the flakes seem to hang in the air of the shop.
 * `soft` thins it out for the screens where people read and pay.
 */
export function Snow({ soft }: { soft: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const isSoft = useRef(soft);
  useEffect(() => {
    isSoft.current = soft;
  }, [soft]);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const sprites = { crystal: crystalSprite(), dot: dotSprite() };
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    const resize = () => {
      if (width === window.innerWidth && height === window.innerHeight) return;
      // The keyboard only changes the height: keep the flakes where they are.
      const refill = width !== window.innerWidth;
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * scale;
      canvas.height = height * scale;
      if (refill) {
        const count = Math.min(120, Math.round((width * height) / 6400));
        flakes = Array.from({ length: count }, () => newFlake(width, height));
      }
    };
    resize();

    let frame = 0;
    let previous = 0;
    let scrolled = window.scrollY;
    const draw = (now: number) => {
      const seconds = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      const shift = window.scrollY - scrolled;
      scrolled = window.scrollY;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      for (const [index, flake] of flakes.entries()) {
        const { size, depth } = flake;
        flake.y += (16 + depth * 42) * seconds - shift * (0.12 + depth * 0.45);
        flake.x += Math.sin(now / 1900 + flake.phase) * (5 + depth * 11) * seconds;
        const span = height + size * 2;
        flake.y = ((((flake.y + size) % span) + span) % span) - size;
        if (flake.x < -size) flake.x = width + size;
        else if (flake.x > width + size) flake.x = -size;
        if (isSoft.current && index % 2) continue;
        const strength = isSoft.current ? 0.45 : 1;
        context.globalAlpha = strength * (flake.crystal ? 0.16 + depth * 0.62 : 0.14 + depth * 0.6);
        if (flake.crystal) {
          const angle = flake.phase + (now / 1000) * flake.spin;
          const cos = Math.cos(angle) * scale;
          const sin = Math.sin(angle) * scale;
          context.setTransform(cos, sin, -sin, cos, flake.x * scale, flake.y * scale);
          context.drawImage(sprites.crystal, -size / 2, -size / 2, size, size);
          context.setTransform(scale, 0, 0, scale, 0, 0);
        } else context.drawImage(sprites.dot, flake.x - size / 2, flake.y - size / 2, size, size);
      }
      frame = requestAnimationFrame(draw);
    };
    // Browsers stop animation frames in the background by themselves; the clamp above hides the pause.
    frame = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-0 size-full" />;
}
