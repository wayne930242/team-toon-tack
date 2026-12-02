import { encode } from "@toon-format/toon";

/** TOON 2.1 mistakes brackets in a scalar for an array header. Quoting the field name selects its scalar-key parser. */
export function encodeRiskDocument(doc: Parameters<typeof encode>[0]): string {
	return encode(doc).replace(/^(\s*(?:- )?)risk:(?= "[^\n]*\[)/gm, '$1"risk":');
}
