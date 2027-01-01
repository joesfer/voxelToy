import type { Vector } from "./vector.ts";
import { Volume } from "./volume.ts";

export type Tool = "look" | "add" | "remove" | "paint" | "pick";

export interface Change {
	voxel: Vector;
	before: number;
	after: number;
}

/** Where a tool would act. */
export interface Target {
	/** The voxel that would change. */
	voxel: Vector;
	/** The voxel the ray hit and the direction its face looks to. On the ground, the voxel is the one below. */
	face: { voxel: Vector; normal: Vector };
}

const maxSize = 256;
const margin = 16; // free space to build in, around the model

/** Changes the voxels one stroke at a time, and remembers the strokes to undo them. */
export class Editor {
	volume: Volume;
	tool: Tool = "look";
	colour = 1;
	ground = true;
	/** The changes since the last call to takeChanges. */
	private pending: Change[] = [];
	private stroke: Map<string, Change> | undefined;
	private done: Change[][] = [];
	private undone: Change[][] = [];

	constructor(volume: Volume) {
		this.volume = volume;
	}

	get canUndo(): boolean { return this.done.length > 0; }
	get canRedo(): boolean { return this.undone.length > 0; }

	/** Finds the voxel that the tool would change along a ray. */
	aim(origin: Vector, direction: Vector): Target | undefined {
		// A stroke acts on the voxels as they were when it began. If not, adding would
		// build a tower towards the camera, and removing would dig a hole away from it.
		const stroke = this.stroke;
		const hit = this.volume.trace(origin, direction, stroke && ((x, y, z) => stroke.get(`${x},${y},${z}`)?.before ?? this.volume.get(x, y, z)));
		if (hit) {
			const { voxel, normal } = hit;
			if (this.tool !== "add") return { voxel, face: { voxel, normal } };
			const next: Vector = [voxel[0] + normal[0], voxel[1] + normal[1], voxel[2] + normal[2]];
			return this.volume.contains(...next) && normal.some(n => n !== 0) ? { voxel: next, face: { voxel, normal } } : undefined;
		}
		if (this.tool !== "add" || !this.ground || direction[1] >= 0 || origin[1] <= 0) return undefined;
		const distance = -origin[1] / direction[1];
		const voxel: Vector = [Math.floor(origin[0] + distance * direction[0]), 0, Math.floor(origin[2] + distance * direction[2])];
		return this.volume.contains(...voxel) ? { voxel, face: { voxel: [voxel[0], -1, voxel[2]], normal: [0, 1, 0] } } : undefined;
	}

	begin(): void {
		this.stroke = new Map();
	}

	/** Uses the tool on a voxel. */
	apply(voxel: Vector): void {
		const before = this.volume.get(...voxel);
		if (this.tool === "pick") {
			if (before !== 0) this.colour = before;
			return;
		}
		const key = voxel.join();
		if (!this.stroke || this.stroke.has(key)) return;
		const after = this.tool === "remove" ? 0 : this.colour;
		if (after === before) return;
		const change = { voxel, before, after };
		this.stroke.set(key, change);
		this.write(change);
	}

	/** Finishes the stroke. */
	end(): void {
		if (this.stroke && this.stroke.size > 0) {
			this.done.push([...this.stroke.values()]);
			this.undone = [];
		}
		this.stroke = undefined;
	}

	/** Leaves everything as it was before the stroke. */
	cancel(): void {
		for (const change of this.stroke?.values() ?? []) this.write(reverse(change));
		this.stroke = undefined;
	}

	undo(): void {
		this.step(this.done, this.undone, reverse);
	}

	redo(): void {
		this.step(this.undone, this.done, change => change);
	}

	takeChanges(): Change[] {
		const changes = this.pending;
		this.pending = [];
		return changes;
	}

	/**
	 * Makes the grid larger where the model is close to its sides, except below. Everything moves
	 * if it grows towards 0, and the result is by how much. It is undefined if nothing grew.
	 */
	makeRoom(): Vector | undefined {
		const { size } = this.volume;
		const box = this.volume.filledBox() ?? { low: [size[0] >> 1, 0, size[2] >> 1], high: [size[0] >> 1, 0, size[2] >> 1] };
		const before: [number, number, number] = [0, 0, 0];
		const larger = [...size] as [number, number, number];
		for (let axis = 0; axis < 3; axis++) {
			const room = () => maxSize - larger[axis];
			if (size[axis] - 1 - box.high[axis] < margin / 2) larger[axis] += Math.min(margin, axis === 1 ? room() : Math.ceil(room() / 2));
			if (axis !== 1 && box.low[axis] < margin / 2) {
				before[axis] = Math.min(margin, room());
				larger[axis] += before[axis];
			}
		}
		if (larger.every((side, axis) => side === size[axis])) return undefined;

		this.volume = this.volume.resized(larger, before);
		const move = (change: Change) => { change.voxel = [change.voxel[0] + before[0], change.voxel[1], change.voxel[2] + before[2]]; };
		for (const strokes of [this.done, this.undone]) strokes.forEach(stroke => stroke.forEach(move));
		this.pending = [];
		return before;
	}

	private step(from: Change[][], to: Change[][], direction: (change: Change) => Change): void {
		if (this.stroke) return;
		const stroke = from.pop();
		if (!stroke) return;
		for (const change of stroke) this.write(direction(change));
		to.push(stroke);
	}

	private write(change: Change): void {
		this.volume.set(...change.voxel, change.after);
		this.pending.push(change);
	}
}

const reverse = ({ voxel, before, after }: Change): Change => ({ voxel, before: after, after: before });
