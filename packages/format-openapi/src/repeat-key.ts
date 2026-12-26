const simple = (name: string) => name.slice(0, 100).toLowerCase().replace(/[^a-z\d]/g, "");

/** Names of a key that makes a request safe to repeat: `Idempotency-Key`, `Repeatability-Request-ID`, `clientToken`. */
export const isRepeatKey = (name: string): boolean => /idempoten|repeatabilityrequestid|^client(?:request)?token$/.test(simple(name));

/** The key itself, and not something about it, such as `Idempotency-Key-TTL` or a flag `idempotent`. */
export const isKeyItself = (name: string): boolean => /(?:idempoten(?:cy|t)(?:key|id|token)|idempotency|repeatabilityrequestid|^client(?:request)?token)$/.test(simple(name));
