import { Volume } from "./volume.js";
// Reads and writes the .vox files of MagicaVoxel. The format is described in
// https://github.com/ephtracy/voxel-model/blob/master/MagicaVoxel-file-format-vox.txt
/** Loads the first model in the file. */
export function parseVox(file) {
    const data = new DataView(file);
    const name = (offset) => String.fromCharCode(...new Uint8Array(file, offset, 4));
    const headerSize = 8;
    const chunkHeaderSize = 12;
    if (file.byteLength < headerSize + chunkHeaderSize || name(0) !== "VOX ")
        throw new Error("This isn't a .vox file.");
    let size;
    let voxels;
    let palette = defaultPalette();
    const materials = [];
    // All the chunks are children of the first one, which has no content of its own.
    for (let offset = headerSize + chunkHeaderSize; offset + chunkHeaderSize <= file.byteLength;) {
        const contentSize = data.getInt32(offset + 4, true);
        const childrenSize = data.getInt32(offset + 8, true);
        const content = offset + chunkHeaderSize;
        if (contentSize < 0 || childrenSize < 0 || content + contentSize > file.byteLength)
            throw new Error("The .vox file is damaged.");
        switch (name(offset)) {
            case "SIZE":
                size ??= [data.getInt32(content, true), data.getInt32(content + 4, true), data.getInt32(content + 8, true)];
                break;
            case "XYZI":
                voxels ??= new Uint8Array(file, content + 4, 4 * data.getInt32(content, true));
                break;
            case "RGBA":
                // The first colour in the file is number 1, since 0 means empty.
                palette = new Uint8Array(4 * 256);
                palette.set(new Uint8Array(file, content, 4 * 255), 4);
                break;
            case "MATL":
                materials.push([data.getInt32(content, true) & 255, readDictionary(data, content + 4, content + contentSize)]);
                break;
        }
        offset = content + contentSize + childrenSize;
    }
    if (!size || !voxels)
        throw new Error("There is no model in the .vox file.");
    if (size.some(side => side < 1 || side > 256))
        throw new Error("The model has an unexpected size.");
    // In the file z points up. Here it's y.
    const volume = new Volume([size[0], size[2], size[1]], palette);
    for (let i = 0; i < voxels.length; i += 4) {
        const [x, y, z, colour] = [voxels[i], voxels[i + 2], size[1] - 1 - voxels[i + 1], voxels[i + 3]];
        if (volume.contains(x, y, z))
            volume.set(x, y, z, colour);
    }
    for (const [colour, properties] of materials) {
        volume.glow[colour] = readGlow(properties);
        volume.metal[colour] = readMetal(properties);
    }
    return volume;
}
/** Pairs of names and values, all of them text. */
function readDictionary(data, offset, end) {
    const number = () => {
        if (offset + 4 > end)
            throw new Error("The .vox file is damaged.");
        offset += 4;
        return data.getInt32(offset - 4, true);
    };
    const text = () => {
        const length = number();
        if (length < 0 || offset + length > end)
            throw new Error("The .vox file is damaged.");
        offset += length;
        return new TextDecoder().decode(new Uint8Array(data.buffer, offset - length, length));
    };
    const result = new Map();
    for (let count = number(); count > 0; count--) {
        const name = text();
        result.set(name, text());
    }
    return result;
}
/** The format doesn't say how bright these numbers are. Here each step of the flux, from 0 to 4, is 10 times brighter. */
function readGlow(material) {
    if (material.get("_type") !== "_emit")
        return 0;
    const glow = Number(material.get("_emit") ?? material.get("_weight") ?? 1) * 10 ** Number(material.get("_flux") ?? 0);
    return Number.isFinite(glow) ? Math.max(0, glow) : 0;
}
/** The roughness goes from 0 to 1. This is the usual way to turn it into the exponent of Blinn's distribution. */
function readMetal(material) {
    if (material.get("_type") !== "_metal")
        return 0;
    const roughness = Number(material.get("_rough") ?? 0.1);
    return Number.isFinite(roughness) ? Math.max(1, Math.min(10_000, 2 / Math.max(roughness, 0.01) ** 4 - 2)) : 1000;
}
/** The opposite of parseVox. The free space around the model stays out, except for the space below it. */
export function writeVox(volume) {
    const box = volume.filledBox();
    if (!box)
        throw new Error("There is nothing to save.");
    const { low, high } = box;
    const [width, height, depth] = [high[0] - low[0] + 1, high[1] + 1, high[2] - low[2] + 1];
    const voxels = [];
    for (let z = 0; z < depth; z++) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const colour = volume.get(x + low[0], y, z + low[2]);
                if (colour !== 0)
                    voxels.push(x, depth - 1 - z, y, colour);
            }
        }
    }
    const palette = new Uint8Array(4 * 256);
    palette.set(volume.palette.subarray(4));
    const materials = [...volume.glow.entries()].filter(([, glow]) => glow > 0).map(([colour, glow]) => {
        // The opposite of readGlow. The strength has to be between 0 and 1, so the flux does the rest.
        const flux = Math.max(0, Math.min(4, Math.ceil(Math.log10(glow))));
        return chunk("MATL", join([integers(colour), dictionary({ _type: "_emit", _emit: String(glow / 10 ** flux), _flux: String(flux) })]));
    });
    for (const [colour, metal] of volume.metal.entries()) {
        if (metal > 0)
            materials.push(chunk("MATL", join([integers(colour), dictionary({ _type: "_metal", _weight: "1", _rough: String((2 / (metal + 2)) ** 0.25) })])));
    }
    const children = join([
        chunk("SIZE", integers(width, depth, height)),
        chunk("XYZI", join([integers(voxels.length / 4), Uint8Array.from(voxels)])),
        chunk("RGBA", palette),
        ...materials,
    ]);
    return join([text("VOX "), integers(150), text("MAIN"), integers(0, children.length), children]);
}
const text = (value) => new TextEncoder().encode(value);
const integers = (...values) => {
    const data = new DataView(new ArrayBuffer(4 * values.length));
    values.forEach((value, i) => data.setInt32(4 * i, value, true));
    return new Uint8Array(data.buffer);
};
const chunk = (name, content) => join([text(name), integers(content.length, 0), content]);
const dictionary = (pairs) => join([
    integers(Object.keys(pairs).length),
    ...Object.entries(pairs).flat().flatMap(value => [integers(text(value).length), text(value)]),
]);
function join(parts) {
    const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}
/** The colours of the files that don't bring their own: a cube of 6 x 6 x 6 colours, and then ramps of red, green, blue and grey. */
export function defaultPalette() {
    const palette = new Uint8Array(4 * 256);
    let index = 1;
    const push = (red, green, blue) => palette.set([red, green, blue, 255], 4 * index++);
    for (let red = 255; red >= 0; red -= 51) {
        for (let green = 255; green >= 0; green -= 51) {
            for (let blue = 255; blue >= 0; blue -= 51) {
                if (red + green + blue > 0)
                    push(red, green, blue);
            }
        }
    }
    const ramp = [0xee, 0xdd, 0xbb, 0xaa, 0x88, 0x77, 0x55, 0x44, 0x22, 0x11];
    for (const value of ramp)
        push(value, 0, 0);
    for (const value of ramp)
        push(0, value, 0);
    for (const value of ramp)
        push(0, 0, value);
    for (const value of ramp)
        push(value, value, value);
    return palette;
}
