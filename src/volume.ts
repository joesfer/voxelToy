import type { Vector } from "./vector.ts";

export const blockSize = 8;

export interface Hit {
	distance: number;
	/** The voxel that the ray hit. */
	voxel: Vector;
}

/**
 * A grid of voxels, one byte each: 0 is empty, and anything else is a colour of the palette.
 * A voxel is a cube of side 1, and the grid starts at the origin.
 */
export class Volume {
	readonly size: Vector;
	readonly voxels: Uint8Array;
	/** 256 colours: red, green, blue and alpha, as stored in an image file (sRGB). */
	readonly palette: Uint8Array;
	/** How many times brighter than its own colour each colour of the palette glows. 0 for the ones that don't. */
	readonly glow = new Float32Array(256);
	/** How many voxels are filled in each block of 8 x 8 x 8. Rays skip the empty blocks. */
	readonly blocks: Uint32Array;
	readonly blockCounts: Vector;

	constructor(size: Vector, palette: Uint8Array) {
		this.size = size;
		this.palette = palette;
		this.voxels = new Uint8Array(size[0] * size[1] * size[2]);
		this.blockCounts = [Math.ceil(size[0] / blockSize), Math.ceil(size[1] / blockSize), Math.ceil(size[2] / blockSize)];
		this.blocks = new Uint32Array(this.blockCounts[0] * this.blockCounts[1] * this.blockCounts[2]);
	}

	contains(x: number, y: number, z: number): boolean {
		return x >= 0 && y >= 0 && z >= 0 && x < this.size[0] && y < this.size[1] && z < this.size[2];
	}

	get(x: number, y: number, z: number): number {
		return this.voxels[x + this.size[0] * (y + this.size[1] * z)];
	}

	set(x: number, y: number, z: number, colour: number): void {
		const index = x + this.size[0] * (y + this.size[1] * z);
		const block = Math.floor(x / blockSize) + this.blockCounts[0] * (Math.floor(y / blockSize) + this.blockCounts[1] * Math.floor(z / blockSize));
		this.blocks[block] += Number(colour !== 0) - Number(this.voxels[index] !== 0);
		this.voxels[index] = colour;
	}

	/** Finds the first voxel along a ray, one voxel at a time. The shader does the same, but it also skips empty blocks. */
	trace(origin: Vector, direction: Vector): Hit | undefined {
		const inverse = direction.map(d => 1 / (Math.abs(d) < 1e-9 ? 1e-9 : d));
		let [enter, leave] = [0, Infinity];
		for (let axis = 0; axis < 3; axis++) {
			const a = -origin[axis] * inverse[axis];
			const b = (this.size[axis] - origin[axis]) * inverse[axis];
			enter = Math.max(enter, Math.min(a, b));
			leave = Math.min(leave, Math.max(a, b));
		}
		if (enter >= leave) return undefined;

		const voxel = origin.map((o, axis) => Math.max(0, Math.min(this.size[axis] - 1, Math.floor(o + direction[axis] * enter)))) as [number, number, number];
		// The distance at which the ray leaves the voxel along each axis.
		const next = voxel.map((v, axis) => (v + (inverse[axis] > 0 ? 1 : 0) - origin[axis]) * inverse[axis]);
		let distance = enter;
		while (this.contains(...voxel)) {
			if (this.get(...voxel) !== 0) return { distance, voxel };
			const axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
			distance = next[axis];
			voxel[axis] += Math.sign(inverse[axis]);
			next[axis] += Math.abs(inverse[axis]);
		}
		return undefined;
	}
}
