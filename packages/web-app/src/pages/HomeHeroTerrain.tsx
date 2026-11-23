import { useEffect, useRef } from 'react';

const COLUMNS = 86;
const ROWS = 28;
const HILLS = [
  { x: .23, depth: .28, width: .093, height: .47 },
  { x: .40, depth: .13, width: .047, height: .17 },
  { x: .58, depth: .70, width: .119, height: .70 },
  { x: .82, depth: .28, width: .097, height: .45 },
];
const MARKERS = [[17, 10], [21, 15], [25, 21], [46, 19], [54, 23], [59, 26], [69, 13], [75, 17]];
const GRID = Array.from({ length: ROWS + 1 }, (_, row) => {
  const depth = row / ROWS;
  return Array.from({ length: COLUMNS + 1 }, (_, column) => {
    const x = column / COLUMNS;
    const elevation = HILLS.reduce((sum, hill) => {
      const across = (x - hill.x) / hill.width;
      const distance = (depth - hill.depth) / .26;
      return sum + hill.height * Math.exp(-(across ** 2 + distance ** 2));
    }, 0);
    return { x: x - .5, depth, elevation, phase: 10 * x - 4 * depth };
  });
});

function drawTerrain(context: CanvasRenderingContext2D, width: number, height: number, time: number) {
  context.clearRect(0, 0, width, height);
  const sway = Math.sin(time * .45) * .035;
  const grid = GRID.map(row => row.map(point => {
    const heightShift = time ? Math.sin(time * .8 + point.phase) * (.009 + .025 * point.elevation) : 0;
    const depth = Math.max(0, point.depth + sway * point.x);
    return {
      x: width * (.5 + point.x * (1.10 + .5 * depth)),
      y: height * (.42 + .98 * depth ** 1.7 - point.elevation + heightShift),
    };
  }));

  context.beginPath();
  for (const row of grid) {
    context.moveTo(row[0].x, row[0].y);
    for (let column = 1; column <= COLUMNS; column++) context.lineTo(row[column].x, row[column].y);
  }
  for (let column = 0; column <= COLUMNS; column += 2) {
    context.moveTo(grid[0][column].x, grid[0][column].y);
    for (let row = 1; row <= ROWS; row++) context.lineTo(grid[row][column].x, grid[row][column].y);
  }
  context.stroke();

  context.save();
  context.globalAlpha = .55;
  for (const [column, row] of MARKERS) {
    const point = grid[row][column];
    context.beginPath();
    context.arc(point.x, point.y, 1.05, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
}

export function HomeHeroTerrain() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let visible = false;
    let frame = 0;
    let lastDraw = 0;

    const tick = (now: number) => {
      if (width && height && now - lastDraw >= 1000 / 24) {
        drawTerrain(context, width, height, now / 1000);
        lastDraw = now;
      }
      frame = requestAnimationFrame(tick);
    };
    const syncMotion = () => {
      cancelAnimationFrame(frame);
      if (visible && !reduceMotion.matches) frame = requestAnimationFrame(tick);
      if (width && height && reduceMotion.matches) drawTerrain(context, width, height, 0);
    };
    const syncPalette = () => {
      if (!width || !height) return;
      const styles = getComputedStyle(canvas);
      const color = styles.getPropertyValue('--aglit-color-secondary').trim() || styles.color;
      const ink = context.createLinearGradient(0, 0, 0, height);
      ink.addColorStop(0, `color-mix(in srgb, ${color} 66%, transparent)`);
      ink.addColorStop(.55, `color-mix(in srgb, ${color} 29%, transparent)`);
      ink.addColorStop(1, `color-mix(in srgb, ${color} 17%, transparent)`);
      context.strokeStyle = ink;
      context.fillStyle = color;
      context.lineWidth = .65;
      drawTerrain(context, width, height, reduceMotion.matches ? 0 : lastDraw / 1000);
    };
    const paletteObserver = new MutationObserver(syncPalette);
    paletteObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    const systemAppearance = window.matchMedia('(prefers-color-scheme: dark)');
    systemAppearance.addEventListener('change', syncPalette);
    const resize = new ResizeObserver(([{ contentRect }]) => {
      ({ width, height } = contentRect);
      if (!width || !height) return;

      const density = Math.min(window.devicePixelRatio, 2);
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      context.scale(density, density);
      syncPalette();
    });
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      syncMotion();
    });

    resize.observe(canvas);
    intersection.observe(canvas);
    reduceMotion.addEventListener('change', syncMotion);
    return () => {
      cancelAnimationFrame(frame);
      reduceMotion.removeEventListener('change', syncMotion);
      intersection.disconnect();
      resize.disconnect();
      paletteObserver.disconnect();
      systemAppearance.removeEventListener('change', syncPalette);
    };
  }, []);

  return <canvas ref={canvasRef} className="home-hero-terrain" aria-hidden="true" />;
}
