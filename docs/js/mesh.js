/** Reads the vertices, the faces and the names of the materials of an .obj file. Polygons are split into triangles. */
export function parseObj(text) {
    const positions = [];
    const triangles = [];
    const materials = [];
    const names = new Map();
    const libraries = [];
    let material = -1;
    const useMaterial = (name) => {
        if (!names.has(name))
            names.set(name, names.size);
        material = names.get(name);
    };
    // A backslash at the end of a line continues it in the next one.
    for (const line of text.replace(/\\\r?\n/g, " ").split("\n")) {
        const [type, ...fields] = line.trim().split(/\s+/);
        if (type === "v") {
            positions.push(Number(fields[0]), Number(fields[1]), Number(fields[2]));
        }
        else if (type === "f") {
            if (material < 0)
                useMaterial("");
            const corners = fields.map(field => {
                const index = parseInt(field, 10);
                return index < 0 ? positions.length / 3 + index : index - 1;
            });
            for (let i = 2; i < corners.length; i++) {
                triangles.push(corners[0], corners[i - 1], corners[i]);
                materials.push(material);
            }
        }
        else if (type === "usemtl") {
            useMaterial(fields.join(" "));
        }
        else if (type === "mtllib") {
            libraries.push(fields.join(" "));
        }
    }
    if (triangles.length === 0)
        throw new Error("There are no faces in this .obj file.");
    const vertexCount = positions.length / 3;
    if (!positions.every(Number.isFinite) || !triangles.every(v => v >= 0 && v < vertexCount))
        throw new Error("This .obj file is damaged.");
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
export function parseMtl(text) {
    const colours = new Map();
    let name;
    for (const line of text.split("\n")) {
        const [type, ...fields] = line.trim().split(/\s+/);
        if (type === "newmtl") {
            name = fields.join(" ");
        }
        else if (type === "Kd" && name !== undefined) {
            // The format doesn't say if the colours are linear. We take them as they would be on a screen.
            const colour = [0, 1, 2].map(i => Math.round(255 * Math.max(0, Math.min(1, Number(fields[i] ?? fields[0])))));
            if (colour.every(Number.isFinite))
                colours.set(name, colour);
        }
    }
    return colours;
}
