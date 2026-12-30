/** Whether a text got longer than Node can have, about 512 MB. Few programs could read such a report, so it isn't written in parts. */
export const isTooLong = (err: unknown): boolean => err instanceof RangeError && err.message === "Invalid string length";
