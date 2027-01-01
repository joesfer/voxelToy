import type { Material } from "./editor.ts";

export type Kind = "matte" | "metal" | "glow";

export const kindOf = ({ metal, glow }: Material): Kind => glow > 0 ? "glow" : metal > 0 ? "metal" : "matte";

const kinds: Kind[] = ["matte", "metal", "glow"];

/** Sorts the entries of the palette to show them: matte, metal and then glowing, and each of them from grey to the colours of the rainbow. */
export function arrange(entries: number[], materialOf: (entry: number) => Material): number[] {
	const keys = new Map(entries.map(entry => {
		const material = materialOf(entry);
		return [entry, [kinds.indexOf(kindOf(material)), ...colourKey(material.colour), entry]];
	}));
	return [...entries].sort((a, b) => {
		const [first, second] = [keys.get(a)!, keys.get(b)!];
		const i = first.findIndex((value, i) => value !== second[i]);
		return i < 0 ? 0 : first[i] - second[i];
	});
}

/** The group of similar hues that a colour is in, 0 for the greys, and then how light it is. */
function colourKey([red, green, blue]: Material["colour"]): [group: number, lightness: number] {
	const high = Math.max(red, green, blue);
	const range = high - Math.min(red, green, blue);
	const lightness = 0.3 * red + 0.59 * green + 0.11 * blue;
	if (range < 0.12 * 255 || range < 0.15 * high) return [0, lightness];
	const sixth = high === red ? (green - blue) / range : high === green ? 2 + (blue - red) / range : 4 + (red - green) / range;
	return [1 + Math.floor((sixth * 2 + 12.5) % 12), lightness]; // the first group is centred on red
}
