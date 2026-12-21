import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

const MAX_SCALE = 5;
const ZOOM_SENSITIVITY = 0.0015;

interface View {
  s: number; // échelle
  x: number; // translation horizontale (px)
  y: number; // translation verticale (px)
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// Zoom à la molette (centré sur le curseur) et déplacement au glisser une fois zoomé
export default function ZoomPan({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const viewRef = useRef(view);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  // Garde l'image couverte par la case : pas de bord vide à l'intérieur
  const apply = (next: View) => {
    const el = ref.current;
    const w = el?.clientWidth ?? 0;
    const h = el?.clientHeight ?? 0;
    const s = clamp(next.s, 1, MAX_SCALE);
    const v: View =
      s <= 1
        ? { s: 1, x: 0, y: 0 }
        : { s, x: clamp(next.x, w * (1 - s), 0), y: clamp(next.y, h * (1 - s), 0) };
    viewRef.current = v;
    setView(v);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const cur = viewRef.current;
      const s = clamp(cur.s * Math.exp(-e.deltaY * ZOOM_SENSITIVITY), 1, MAX_SCALE);
      const k = s / cur.s;
      apply({ s, x: px - (px - cur.x) * k, y: py - (py - cur.y) * k });
    };
    // passive: false pour pouvoir bloquer le défilement de la page
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (viewRef.current.s <= 1 || e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const cur = viewRef.current;
    apply({ ...cur, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y });
  };

  const endDrag = () => {
    drag.current = null;
  };

  return (
    <div
      ref={ref}
      className="absolute inset-0 overflow-hidden"
      style={{ cursor: view.s > 1 ? 'grab' : undefined, touchAction: view.s > 1 ? 'none' : undefined }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div
        className="h-full w-full origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
      >
        {children}
      </div>
    </div>
  );
}
