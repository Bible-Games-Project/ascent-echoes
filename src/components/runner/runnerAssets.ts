// Art of the pastoral David map: one pixel-art atlas (1 atlas px = 1 game px),
// two small DOM icons and the bundled pixel font.

import atlasUrl from "@/assets/runner/pasture/atlas.png";
import portraitUrl from "@/assets/runner/pasture/portrait.png";
import mannaUrl from "@/assets/runner/pasture/manna.png";
import latin500 from "@/assets/fonts/pixelify/pixelify-sans-latin-500-normal.woff2";
import latin700 from "@/assets/fonts/pixelify/pixelify-sans-latin-700-normal.woff2";
import latinExt500 from "@/assets/fonts/pixelify/pixelify-sans-latin-ext-500-normal.woff2";
import latinExt700 from "@/assets/fonts/pixelify/pixelify-sans-latin-ext-700-normal.woff2";
import cyrillic500 from "@/assets/fonts/pixelify/pixelify-sans-cyrillic-500-normal.woff2";
import cyrillic700 from "@/assets/fonts/pixelify/pixelify-sans-cyrillic-700-normal.woff2";

export const MANNA_ICON_URL = mannaUrl;
export const PORTRAIT_URL = portraitUrl;

/**
 * Pixelify Sans (SIL OFL, see src/assets/fonts/pixelify/OFL.txt) covers Latin
 * and Cyrillic. Japanese, Korean, Arabic and any missing glyph fall back to
 * readable system fonts through the rest of the stack.
 */
export const PIXEL_FONT_FAMILY = "Runner Pixel";
export const PIXEL_FONT_STACK = `"${PIXEL_FONT_FAMILY}", "Noto Sans", "Segoe UI", system-ui, -apple-system, "Hiragino Sans", "Apple SD Gothic Neo", "Noto Sans CJK JP", "Noto Sans Arabic", sans-serif`;

const LATIN =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT =
  "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF";
const CYRILLIC = "U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116";

let fontPromise: Promise<void> | null = null;

/** Registers the pixel font once (FontFace API, so canvas text can use it too). */
export function loadPixelFont(): Promise<void> {
  if (fontPromise) return fontPromise;
  fontPromise = (async () => {
    if (typeof document === "undefined" || typeof FontFace === "undefined") return;
    const faces: [string, string, string][] = [
      [latin500, "500", LATIN],
      [latin700, "700", LATIN],
      [latinExt500, "500", LATIN_EXT],
      [latinExt700, "700", LATIN_EXT],
      [cyrillic500, "500", CYRILLIC],
      [cyrillic700, "700", CYRILLIC],
    ];
    await Promise.all(
      faces.map(async ([url, weight, range]) => {
        try {
          const f = new FontFace(PIXEL_FONT_FAMILY, `url(${url}) format("woff2")`, {
            weight,
            unicodeRange: range,
            display: "swap",
          });
          document.fonts.add(f);
          await f.load();
        } catch {
          /* the system fallback stays readable */
        }
      }),
    );
  })();
  return fontPromise;
}

export interface RunnerImages {
  atlas: HTMLImageElement;
}

let cache: Promise<RunnerImages> | null = null;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

/** Loads the atlas and the font (cached; a failure can be retried). */
export function loadRunnerImages(): Promise<RunnerImages> {
  if (!cache) {
    cache = Promise.all([loadImage(atlasUrl), loadPixelFont()])
      .then(([atlas]) => ({ atlas }))
      .catch((err) => {
        cache = null;
        throw err;
      });
  }
  return cache;
}
