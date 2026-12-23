import { CANVAS_THEMES, type ThemeName } from "@spex/canvas";
import { describe, expect, it } from "vitest";

import { COLORS_1D, DEFAULT_COLORS_1D, x11Color } from "../state/display";
import { color, type ColorName, PALETTE, themeVars } from "./tokens";

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio of two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const hex = (rgba: readonly number[]) => `#${rgba.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;

describe.each<ThemeName>(["dark", "light"])("the %s theme", (theme) => {
  const c = PALETTE[theme];

  it("sets every colour the styles use", () => {
    const vars = themeVars(theme) as Record<string, string>;
    expect(vars.colorScheme).toBe(theme);
    for (const [name, use] of Object.entries(color)) {
      const variable = /^var\((--spex-\w+), (.+)\)$/.exec(use)!;
      expect(vars[variable[1]!]).toBe(c[name as ColorName]);
      expect(variable[2]).toBe(PALETTE.dark[name as ColorName]);
    }
  });

  it("can be read: text has a contrast of 4.5 on its background", () => {
    const onPanels: ColorName[] = ["text", "textMuted", "accent", "warning", "danger", "success", "code", "infoText", "stderr"];
    const pairs: [ColorName, ColorName][] = [
      ...onPanels.flatMap((name) => (["bg", "chrome", "surface", "inset"] as const).map((on): [ColorName, ColorName] => [name, on])),
      ["text", "hover"],
      ["onAccent", "accent"],
      ["onWarning", "warningBg"],
      ["onDanger", "dangerBg"],
      ["onBadge", "badgeBg"],
    ];
    const poor = pairs.filter(([text, on]) => contrast(c[text], c[on]) < 4.5).map(([text, on]) => `${text} on ${on}: ${contrast(c[text], c[on]).toFixed(2)}`);
    expect(poor).toEqual([]);
  });

  it("draws lines and labels that stand out from the plot (a contrast of 3)", () => {
    const t = CANVAS_THEMES[theme];
    const drawn: Record<string, string> = {
      text: t.text,
      muted: t.muted,
      strong: t.strong,
      dots: hex(t.dots.positive),
      negativeDots: hex(t.dots.negative),
      projection: hex(t.projection),
      trial: hex(t.trial),
      ...Object.fromEntries(Object.entries(t.peaks).map(([k, v]) => [k, hex(v)])),
      ...Object.fromEntries(COLORS_1D.filter((k) => k !== "zeroLine" && k !== "gridLine" && k !== "erase").map((k) => [k, x11Color(DEFAULT_COLORS_1D[k], theme)])),
    };
    const poor = Object.entries(drawn).filter(([, v]) => contrast(v, hex(t.background)) < 3);
    expect(poor).toEqual([]);
  });
});
