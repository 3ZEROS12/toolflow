import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

export function displayWidth(text: string): number {
  return visibleWidth(text);
}

export function stripAnsi(text: string): string {
  return stripTerminalSequences(text);
}

export function clampColumns(text: string, maxCols: number, ellipsis = "…"): string {
  if (maxCols <= 0) return "";
  return truncateToWidth(text, maxCols, ellipsis);
}

export function padColumns(text: string, width: number): string {
  const clamped = clampColumns(text, width);
  const gap = Math.max(0, width - displayWidth(clamped));
  return clamped + " ".repeat(gap);
}

export function wrapLines(text: string, maxCols: number): string[] {
  const safeCols = Math.max(12, maxCols);
  return wrapTextWithAnsi(text, safeCols);
}
