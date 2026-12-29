/** The prefixes of rule IDs that are for built-in rules, those of planned formats too. */
const RESERVED = /^(?:oas\d(?:\.\d)?|swagger2|asyncapi\d|graphql|arazzo\d|proto|apiward|json|yaml|diff)$/;
/** These came later, so projects can have rules with them: a warning until a later minor version. */
const RESERVED_SOON: ReadonlySet<string> = new Set(["kong", "agents", "secrets", "traffic"]);

/** Whether rules of a project must not have this prefix, or shouldn't. */
export const reservedPrefix = (prefix: string): "error" | "warn" | undefined => (RESERVED.test(prefix) ? "error" : RESERVED_SOON.has(prefix) ? "warn" : undefined);

/** For a rule of a project with this ID. */
export function reservedProblem(id: string): { readonly level: "error" | "warn"; readonly message: string } | undefined {
  const [prefix = "", name = ""] = id.split("/");
  const level = reservedPrefix(prefix);
  if (level === undefined) return undefined;
  if (level === "error") return { level, message: `the "${prefix}/" namespace is reserved for built-in rules; use your own (e.g. "acme/${name}")` };
  return { level, message: `${id}: the prefix "${prefix}/" is for built-in rules, and a later version won't accept it for yours. Use your own, such as "acme/${name}", also in waivers and the gate, and record a baseline again. A Spectral ruleset gets its prefix from the name of its file` };
}
