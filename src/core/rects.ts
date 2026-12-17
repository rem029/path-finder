/** Splits a boolean cell mask (mask[y][x]) into a few rectangles: row runs merged downwards. */
export function maskToRects(mask: boolean[][]): { x: number; y: number; w: number; h: number }[] {
  const H = mask.length, W = H ? mask[0].length : 0;
  const used = mask.map((row) => row.map(() => false));
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!mask[y][x] || used[y][x]) continue;
      let w = 1;
      while (x + w < W && mask[y][x + w] && !used[y][x + w]) w++;
      let h = 1;
      const rowFits = (yy: number) => {
        if (yy >= H) return false;
        for (let i = 0; i < w; i++) if (!mask[yy][x + i] || used[yy][x + i]) return false;
        return true;
      };
      while (rowFits(y + h)) h++;
      for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) used[yy][xx] = true;
      out.push({ x, y, w, h });
    }
  }
  return out;
}
