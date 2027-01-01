export const blockSize = 8;
/**
 * A grid of voxels, one byte each: 0 is empty, and anything else is a colour of the palette.
 * A voxel is a cube of side 1, and the grid starts at the origin.
 */
export class Volume {
    size;
    voxels;
    /** 256 colours: red, green, blue and alpha, as stored in an image file (sRGB). */
    palette;
    /** How many times brighter than its own colour each colour of the palette glows. 0 for the ones that don't. */
    glow = new Float32Array(256);
    /** How sharp the reflections of each colour are, if it is a metal. 0 for the matte ones. */
    metal = new Float32Array(256);
    /** How many voxels are filled in each block of 8 x 8 x 8. Rays skip the empty blocks. */
    blocks;
    blockCounts;
    constructor(size, palette) {
        this.size = size;
        this.palette = palette;
        this.voxels = new Uint8Array(size[0] * size[1] * size[2]);
        this.blockCounts = [Math.ceil(size[0] / blockSize), Math.ceil(size[1] / blockSize), Math.ceil(size[2] / blockSize)];
        this.blocks = new Uint32Array(this.blockCounts[0] * this.blockCounts[1] * this.blockCounts[2]);
    }
    contains(x, y, z) {
        return x >= 0 && y >= 0 && z >= 0 && x < this.size[0] && y < this.size[1] && z < this.size[2];
    }
    indexOf(x, y, z) {
        return x + this.size[0] * (y + this.size[1] * z);
    }
    /** The index of the block that a voxel is in. */
    blockOf(x, y, z) {
        return Math.floor(x / blockSize) + this.blockCounts[0] * (Math.floor(y / blockSize) + this.blockCounts[1] * Math.floor(z / blockSize));
    }
    get(x, y, z) {
        return this.voxels[this.indexOf(x, y, z)];
    }
    set(x, y, z, colour) {
        const index = this.indexOf(x, y, z);
        const block = this.blockOf(x, y, z);
        this.blocks[block] += Number(colour !== 0) - Number(this.voxels[index] !== 0);
        this.voxels[index] = colour;
    }
    /** The smallest box with all the voxels that aren't empty. */
    filledBox() {
        const low = [Infinity, Infinity, Infinity];
        const high = [-1, -1, -1];
        for (let index = 0, z = 0; z < this.size[2]; z++) {
            for (let y = 0; y < this.size[1]; y++) {
                for (let x = 0; x < this.size[0]; x++, index++) {
                    if (this.voxels[index] === 0)
                        continue;
                    low[0] = Math.min(low[0], x);
                    low[1] = Math.min(low[1], y);
                    low[2] = Math.min(low[2], z);
                    high[0] = Math.max(high[0], x);
                    high[1] = Math.max(high[1], y);
                    high[2] = Math.max(high[2], z);
                }
            }
        }
        return high[0] < 0 ? undefined : { low, high };
    }
    /** A copy in a grid of another size, with the voxels moved. */
    resized(size, move) {
        const result = new Volume(size, this.palette);
        result.glow.set(this.glow);
        result.metal.set(this.metal);
        for (let index = 0, z = 0; z < this.size[2]; z++) {
            for (let y = 0; y < this.size[1]; y++) {
                for (let x = 0; x < this.size[0]; x++, index++) {
                    const colour = this.voxels[index];
                    if (colour !== 0 && result.contains(x + move[0], y + move[1], z + move[2]))
                        result.set(x + move[0], y + move[1], z + move[2], colour);
                }
            }
        }
        return result;
    }
    /**
     * Finds the first voxel along a ray, one voxel at a time. The shader does the same, but it also skips empty blocks.
     * It can look at other voxels than the ones in the grid, if something else reads them.
     */
    trace(origin, direction, read = (x, y, z) => this.get(x, y, z)) {
        const inverse = direction.map(d => 1 / (Math.abs(d) < 1e-9 ? 1e-9 : d));
        let [enter, leave] = [0, Infinity];
        let normal = [0, 0, 0];
        for (let axis = 0; axis < 3; axis++) {
            const a = -origin[axis] * inverse[axis];
            const b = (this.size[axis] - origin[axis]) * inverse[axis];
            if (Math.min(a, b) > enter) {
                enter = Math.min(a, b);
                normal = [0, 0, 0];
                normal[axis] = -Math.sign(inverse[axis]);
            }
            leave = Math.min(leave, Math.max(a, b));
        }
        if (enter >= leave)
            return undefined;
        const voxel = origin.map((o, axis) => Math.max(0, Math.min(this.size[axis] - 1, Math.floor(o + direction[axis] * enter))));
        // The distance at which the ray leaves the voxel along each axis.
        const next = voxel.map((v, axis) => (v + (inverse[axis] > 0 ? 1 : 0) - origin[axis]) * inverse[axis]);
        let distance = enter;
        while (this.contains(...voxel)) {
            if (read(...voxel) !== 0)
                return { distance, voxel, normal };
            const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
            distance = next[axis];
            voxel[axis] += Math.sign(inverse[axis]);
            normal = [0, 0, 0];
            normal[axis] = -Math.sign(inverse[axis]);
            next[axis] += Math.abs(inverse[axis]);
        }
        return undefined;
    }
}
