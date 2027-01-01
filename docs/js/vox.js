import { Volume } from "./volume.js";
// Reads the .vox files of MagicaVoxel. The format is described in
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
    return volume;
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
