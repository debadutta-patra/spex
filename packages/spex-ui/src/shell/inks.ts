/**
 * A pixel of a map of two spectra, or of the two signs of one, in the light
 * theme: red and blue ink (0 to 1 each) on white paper, violet where they
 * overlap. The dark theme's maps add light to black instead.
 */
export function inks(red: number, blue: number): [number, number, number] {
  const paper = (r: number, b: number) => Math.round(255 * (1 - r * red) * (1 - b * blue));
  return [paper(0.05, 0.9), paper(0.85, 0.65), paper(0.8, 0.1)];
}
