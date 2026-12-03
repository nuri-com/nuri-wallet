// lib/ui/appScale.ts
// The whole app one notch larger: every text and every button (Lennard, 23
// Nov 2026, after testers called the type and buttons "too small and fiddly").
// The vendored design system has no size setting, and its files are not ours
// to edit, but it reads its type scale and its baked button geometry at render
// time from two shared objects. This module raises those values once, before
// the first screen draws, so every screen and every DS component (lists,
// fields, buttons, sheets) grows together. Imported first in index.js.
//
// Text: xs 13 -> 14.5, sm 14.5 -> 16, md 17 -> 19, lg 22 -> 24, xl 30 -> 32;
// the amount figure (3xl, 57) stays, the keypad screens are measured on it.
// Buttons: icon buttons 48 -> 56 with a 28 glyph; small buttons 36 -> 44.
// The top bar grows by the same 8 (72 -> 80), or a 56 button overhangs it
// onto the field below (the Send search, 23 Nov 2026).
// To go back: remove the import in index.js.
import { typeScale } from "../../ds/nuri/internal/rn/contract";
import { recipes } from "../../ds/nuri/internal/rn/generated/data/recipes";

export const APP_TYPE_SIZES = { xs: 14.5, sm: 16, md: 19, lg: 24, xl: 32 } as const;
export const APP_ICON_BUTTON = 56;
export const APP_ICON_BUTTON_GLYPH = 28;
export const APP_BUTTON_SM = 44;
export const APP_TOPBAR = 80;

type Mutable = Record<string, any>;

let applied = false;

export function applyAppScale(): void {
  if (applied) return;
  applied = true;

  const scale = typeScale as unknown as Record<string, { fontSize: number }>;
  for (const [step, fontSize] of Object.entries(APP_TYPE_SIZES)) {
    if (scale[step]) scale[step].fontSize = fontSize;
  }

  const all = recipes as unknown as Record<string, Mutable>;
  const iconButton = all["icon-button"];
  if (iconButton) {
    const base = iconButton.root?.geometry?.base;
    if (base) {
      base.minHeight = APP_ICON_BUTTON;
      base.minWidth = APP_ICON_BUTTON;
    }
    const glyph = iconButton.icon?.geometry?.base;
    if (glyph) {
      glyph.width = APP_ICON_BUTTON_GLYPH;
      glyph.height = APP_ICON_BUTTON_GLYPH;
    }
  }
  const topbar = all.topbar?.root?.geometry?.base;
  if (topbar) topbar.height = APP_TOPBAR;
  const smallButton = all.button?.root?.geometry?.variants?.size?.sm;
  if (smallButton) smallButton.minHeight = APP_BUTTON_SM;
}

applyAppScale();
