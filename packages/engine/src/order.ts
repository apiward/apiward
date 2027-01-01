/** By character codes, as `sort()` does without a comparison: the same order on every computer, whatever its language. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
