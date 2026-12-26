/** Names of a key that makes a request safe to repeat: `Idempotency-Key`, `Repeatability-Request-ID`, `clientToken`. */
export const isRepeatKey = (name: string): boolean => /idempoten|repeatabilityrequestid|^client(?:request)?token$/.test(name.slice(0, 100).toLowerCase().replace(/[^a-z\d]/g, ""));
