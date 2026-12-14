/** The field a value path ends in: `call:0.rows.3.delay` gives `delay`. */
export function fieldOf(path: string): string {
  return path.slice(path.lastIndexOf(".") + 1);
}
