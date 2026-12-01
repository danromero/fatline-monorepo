import qrcode from "qrcode-generator";

/**
 * A link as a QR code: its dark squares, row by row. Loaded only by the sign-in screen. Medium error
 * correction, which a phone's camera reads easily off a screen.
 */
export function qrMatrix(text: string): boolean[][] {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, column) => code.isDark(row, column)));
}

/** The code's dark squares as one SVG path, a unit square each. */
export function qrPath(matrix: boolean[][]): string {
  return matrix.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
}
