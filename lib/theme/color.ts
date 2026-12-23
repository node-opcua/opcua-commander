/** Colour arithmetic for the themes: hex and xterm-256 colours, and WCAG contrast. */

export type Rgb = readonly [number, number, number];

export function parseHex(hex: string): Rgb {
  const h = hex.replace(/^#/, "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`not a colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
}

export const toHex = (rgb: Rgb): string => "#" + rgb.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("");

/** WCAG relative luminance, 0 (black) to 1 (white) */
export function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((n) => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 (same) to 21 (black on white); 4.5 is what normal text needs */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const isDark = (rgb: Rgb): boolean => contrast(rgb, [255, 255, 255]) >= contrast(rgb, [0, 0, 0]);

/** `amount` of b in a: 0 is a, 1 is b. Whole numbers, so that what is checked is what is shown */
export const mix = (a: Rgb, b: Rgb, amount: number): Rgb => a.map((n, i) => Math.round(n + (b[i] - n) * amount)) as unknown as Rgb;

/** an xterm-256 colour of the cube or the grey ramp (16 to 255): the first 16 depend on the terminal */
export function xtermRgb(index: number): Rgb {
  if (index >= 232) {
    const grey = 8 + (index - 232) * 10;
    return [grey, grey, grey];
  }
  const i = index - 16;
  const level = (n: number) => (n === 0 ? 0 : 55 + n * 40);
  return [level(Math.floor(i / 36)), level(Math.floor(i / 6) % 6), level(i % 6)];
}

export function nearestXterm(rgb: Rgb): number {
  let best = 16;
  let bestDistance = Infinity;
  for (let i = 16; i < 256; i++) {
    const c = xtermRgb(i);
    const distance = 2 * (c[0] - rgb[0]) ** 2 + 4 * (c[1] - rgb[1]) ** 2 + 3 * (c[2] - rgb[2]) ** 2;
    if (distance < bestDistance) [best, bestDistance] = [i, distance];
  }
  return best;
}

/**
 * The colour itself when it reads well on `background`, else the nearest shade
 * of it, towards white or black, that does. `quantize` is what the terminal can show.
 */
export function readableOn(color: Rgb, background: Rgb, minimum: number, quantize: (c: Rgb) => Rgb = (c) => c): Rgb {
  const pole: Rgb = isDark(background) ? [255, 255, 255] : [0, 0, 0];
  for (let amount = 0; amount < 1; amount += 0.05) {
    const candidate = quantize(mix(color, pole, amount));
    if (contrast(candidate, background) >= minimum) return candidate;
  }
  return quantize(pole);
}
