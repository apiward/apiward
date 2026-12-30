/** `apiward:agents`: rules for APIs whose operations become the tools of AI agents. */
import type { Rule } from "@apiward/engine";
import type { Family } from "../types.ts";
import { operationIdIsToolName, createIsRepeatable, bodyRefusesUnknown, argumentHasSimpleName } from "./requests.ts";
import { listHasLimit, pageSaysMore, listCanBeNarrowed } from "./lists.ts";
import { moneyHasCurrency, moneyIsExact, quantityHasUnit } from "./values.ts";
import { errorHasCode, acceptedSaysNext, busySaysWhen, descriptionTellsApart } from "./answers.ts";

const ALL = [operationIdIsToolName, createIsRepeatable, errorHasCode, listHasLimit, pageSaysMore, listCanBeNarrowed, bodyRefusesUnknown, argumentHasSimpleName, moneyHasCurrency, moneyIsExact, quantityHasUnit, acceptedSaysNext, busySaysWhen, descriptionTellsApart];
const rulesOf = (family: Family): readonly Rule[] => ALL.map((make) => make(family));
const RULES: Record<Family, readonly Rule[]> = { "2.0": rulesOf("2.0"), "3.0": rulesOf("3.0"), "3.1": rulesOf("3.1"), "3.2": rulesOf("3.2") };

export const agentRules = (family: Family): readonly Rule[] => RULES[family];
