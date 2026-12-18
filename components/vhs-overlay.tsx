'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

interface VhsOverlayProps {
  onMidpoint?: () => void;
  onComplete: () => void;
  duration?: number;
  // Covers its nearest positioned ancestor, with that ancestor's corner
  // radius, instead of the whole window.
  contained?: boolean;
}

export function VhsOverlay({ onMidpoint, onComplete, duration = 900, contained = false }: VhsOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number | undefined>(undefined);
  const startTimeRef = useRef<number>(0);
  const midpointFiredRef = useRef(false);

  useEffect(() => {
    midpointFiredRef.current = false;

    const canvas = canvasRef.current;
    if (!canvas) return;

    // Low resolution for VHS feel + performance. A contained overlay takes
    // its share of the window's, so its grain is as coarse.
    const box = contained ? canvas.getBoundingClientRect() : null;
    const W = box ? Math.max(1, Math.round((480 * box.width) / window.innerWidth)) : 480;
    const H = box ? Math.max(1, Math.round((270 * box.height) / window.innerHeight)) : 270;
    canvas.width = W;
    canvas.height = H;

    const ctx = canvas.getContext('2d');
    // Nothing to draw on: what the overlay accompanies still happens, and
    // the caller is not left waiting for an end that would never come.
    if (!ctx) {
      onMidpoint?.();
      onComplete();
      return;
    }
    startTimeRef.current = performance.now();

    const animate = (now: number) => {
      const elapsed = now - startTimeRef.current;
      const progress = Math.min(elapsed / duration, 1);

      if (progress >= 0.5 && !midpointFiredRef.current) {
        midpointFiredRef.current = true;
        onMidpoint?.();
      }

      // Intensity: ramp up → peak → ramp down
      const intensity =
        progress < 0.2
          ? progress / 0.2
          : progress < 0.75
            ? 1
            : 1 - (progress - 0.75) / 0.25;

      ctx.clearRect(0, 0, W, H);

      // --- Noise ---
      const imageData = ctx.createImageData(W, H);
      const d = imageData.data;
      for (let i = 0; i < d.length; i += 4) {
        const v = Math.random() * 255;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = Math.floor(intensity * 90);
      }
      ctx.putImageData(imageData, 0, 0);

      // --- VHS tracking line (bright band that scrolls down) ---
      const trackY = progress * (H + 20) - 10;
      ctx.save();
      ctx.globalAlpha = intensity * 0.3;
      const grad = ctx.createLinearGradient(0, trackY - 4, 0, trackY + 12);
      grad.addColorStop(0, 'transparent');
      grad.addColorStop(0.4, 'rgba(255,255,255,0.9)');
      grad.addColorStop(0.6, 'rgba(255,255,255,0.9)');
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.fillRect(0, trackY - 4, W, 16);
      ctx.restore();


      if (progress < 1) {
        animRef.current = requestAnimationFrame(animate);
      } else {
        onComplete();
      }
    };

    animRef.current = requestAnimationFrame(animate);

    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
    // One-shot on purpose: the rAF loop owns its progress, and re-running on
    // prop changes would restart it mid-frame. Props captured at mount suffice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overlay = (
    <div
      style={
        contained
          ? { position: 'absolute', inset: 0, borderRadius: 'inherit', overflow: 'hidden', pointerEvents: 'none' }
          : { position: 'fixed', inset: 0, zIndex: 99999, pointerEvents: 'none' }
      }
    >
      <canvas
        ref={canvasRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          imageRendering: 'pixelated',
        }}
      />
      {/* Scan lines */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage:
            'repeating-linear-gradient(0deg, transparent, transparent 3px, rgba(0,0,0,0.1) 3px, rgba(0,0,0,0.1) 4px)',
        }}
      />
    </div>
  );

  return contained ? overlay : createPortal(overlay, document.body);
}
