import type { Vector } from "./vector.ts";

/** A surface made of triangles. */
export interface Mesh {
	/** x, y, z for each vertex. */
	positions: Float64Array;
	/** Three vertices for each triangle. */
	triangles: Uint32Array;
	/** For each triangle, the index of its material. */
	materials: Uint16Array;
	materialNames: string[];
	/** The colours of the materials that we know, as in an image file (sRGB). */
	colours: Map<string, Vector>;
	/** The names of the files with the colours. */
	libraries: string[];
}

/** Reads the vertices, the faces and the names of the materials of an .obj file. Polygons are split into triangles. */
export function parseObj(text: string): Mesh {
	const positions: number[] = [];
	const triangles: number[] = [];
	const materials: number[] = [];
	const names = new Map<string, number>();
	const libraries: string[] = [];
	let material = -1;
	const useMaterial = (name: string) => {
		if (!names.has(name)) names.set(name, names.size);
		material = names.get(name)!;
	};
	// A backslash at the end of a line continues it in the next one.
	for (const line of text.replace(/\\\r?\n/g, " ").split("\n")) {
		const [type, ...fields] = line.trim().split(/\s+/);
		if (type === "v") {
			positions.push(Number(fields[0]), Number(fields[1]), Number(fields[2]));
		} else if (type === "f") {
			if (material < 0) useMaterial("");
			const corners = fields.map(field => {
				const index = parseInt(field, 10);
				return index < 0 ? positions.length / 3 + index : index - 1;
			});
			for (let i = 2; i < corners.length; i++) {
				triangles.push(corners[0], corners[i - 1], corners[i]);
				materials.push(material);
			}
		} else if (type === "usemtl") {
			useMaterial(fields.join(" "));
		} else if (type === "mtllib") {
			libraries.push(fields.join(" "));
		}
	}
	if (triangles.length === 0) throw new Error("There are no faces in this .obj file.");
	const vertexCount = positions.length / 3;
	if (!positions.every(Number.isFinite) || !triangles.every(v => v >= 0 && v < vertexCount)) throw new Error("This .obj file is damaged.");
	return {
		positions: new Float64Array(positions),
		triangles: new Uint32Array(triangles),
		materials: new Uint16Array(materials),
		materialNames: [...names.keys()],
		colours: new Map(),
		libraries,
	};
}

/** Reads the colour of each material of an .mtl file. */
export function parseMtl(text: string): Map<string, Vector> {
	const colours = new Map<string, Vector>();
	let name: string | undefined;
	for (const line of text.split("\n")) {
		const [type, ...fields] = line.trim().split(/\s+/);
		if (type === "newmtl") {
			name = fields.join(" ");
		} else if (type === "Kd" && name !== undefined) {
			// The format doesn't say if the colours are linear. We take them as they would be on a screen.
			const colour = [0, 1, 2].map(i => Math.round(255 * Math.max(0, Math.min(1, Number(fields[i] ?? fields[0])))));
			if (colour.every(Number.isFinite)) colours.set(name, colour as unknown as Vector);
		}
	}
	return colours;
}
