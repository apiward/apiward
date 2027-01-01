import { byText } from "./order.ts";
/** Which types contradict each other, and which names are the same in another spelling. */

/** `customer_id` and `customerId` are the same name, but `p99_9` isn't `p999`. */
export const plainName = (name: string): string => name.replace(/(?<!\d)[_\-. ]|[_\-. ](?!\d)/g, "").toLowerCase() || name;

/** Formats of texts that exclude each other. Others can overlap, such as `uri` and `url`, or are known only to the team. */
const FORMATS = ["date", "date-time", "time", "duration", "uuid", "ipv4", "ipv6", "email", "uri"].map((format) => `string (${format})`);
/** Each type has a bit, so that many can be compared. */
const TYPES = ["string", "integer", "number", "boolean", "object", "array", ...FORMATS];
/** Without a format that can't contradict another one. */
const plainType = (type: string) => (type.startsWith("string (") && !FORMATS.includes(type) ? "string" : type);
export const plainTypes = (types: readonly string[] = []): string[] => [...new Set(types.map(plainType))].sort(byText);
/** Of types as `plainTypes` has them. */
export const bitsOf = (types: readonly string[]): number => types.reduce((all, type) => all | (1 << TYPES.indexOf(type)), 0);
const [STRING, TEXTS, NUMBERS] = [bitsOf(["string"]), bitsOf(["string", ...FORMATS]), bitsOf(["integer", "number"])];
/** All types that fit these. Without a format, a text can have any. */
export const fittingBits = (bits: number): number => bits | ((bits & STRING) !== 0 ? TEXTS : (bits & TEXTS) !== 0 ? STRING : 0) | ((bits & NUMBERS) !== 0 ? NUMBERS : 0);
