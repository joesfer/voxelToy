import { Volume } from "./volume.js";
const maxSize = 256;
const margin = 16; // free space to build in, around the model
/**
 * Changes the voxels one stroke at a time, and the materials of the palette, and remembers the changes to undo them.
 * A voxel only stores an entry of the palette, so changing an entry changes all the voxels that have it.
 */
export class Editor {
    volume;
    tool = "look";
    /** The entry of the palette to build or paint with. */
    entry;
    /** Whether the palette changed since the last call to takeChanges. */
    materialsChanged = false;
    ground = true;
    /** The changes since the last call to takeChanges. */
    pending = [];
    /** The entries of the palette that have a material. The rest are free, whatever the file says. */
    filled;
    paletteChange;
    stroke;
    done = [];
    undone = [];
    constructor(volume) {
        this.volume = volume;
        this.entry = mostUsed(volume);
        this.filled = new Set(volume.voxels).add(this.entry);
        this.filled.delete(0);
    }
    /** The entries of the palette that have a material. */
    get entries() { return [...this.filled]; }
    /** The material of an entry of the palette. */
    materialOf(entry) {
        const { palette, metal, glow } = this.volume;
        return { colour: [palette[4 * entry], palette[4 * entry + 1], palette[4 * entry + 2]], metal: metal[entry], glow: glow[entry] };
    }
    get canUndo() { return this.done.length > 0; }
    get canRedo() { return this.undone.length > 0; }
    /** Finds the voxel that the tool would change along a ray. */
    aim(origin, direction) {
        // A stroke acts on the voxels as they were when it began. If not, adding would
        // build a tower towards the camera, and removing would dig a hole away from it.
        const stroke = this.stroke;
        const hit = this.volume.trace(origin, direction, stroke && ((x, y, z) => stroke.get(`${x},${y},${z}`)?.before ?? this.volume.get(x, y, z)));
        if (hit) {
            const { voxel, normal } = hit;
            if (this.tool !== "add")
                return { voxel, face: { voxel, normal } };
            const next = [voxel[0] + normal[0], voxel[1] + normal[1], voxel[2] + normal[2]];
            return this.volume.contains(...next) && normal.some(n => n !== 0) ? { voxel: next, face: { voxel, normal } } : undefined;
        }
        if (this.tool !== "add" || !this.ground || direction[1] >= 0 || origin[1] <= 0)
            return undefined;
        const distance = -origin[1] / direction[1];
        const voxel = [Math.floor(origin[0] + distance * direction[0]), 0, Math.floor(origin[2] + distance * direction[2])];
        return this.volume.contains(...voxel) ? { voxel, face: { voxel: [voxel[0], -1, voxel[2]], normal: [0, 1, 0] } } : undefined;
    }
    begin() {
        this.endMaterial();
        this.stroke = new Map();
    }
    /** Uses the tool on a voxel. */
    apply(voxel) {
        const before = this.volume.get(...voxel);
        if (this.tool === "pick") {
            if (before !== 0)
                this.entry = before;
            return;
        }
        const key = voxel.join();
        if (!this.stroke || this.stroke.has(key))
            return;
        const after = this.tool === "remove" ? 0 : this.entry;
        if (after === before)
            return;
        const change = { voxel, before, after };
        this.stroke.set(key, change);
        this.write(change);
    }
    /** Finishes the stroke. */
    end() {
        if (this.stroke && this.stroke.size > 0) {
            this.record([...this.stroke.values()]);
        }
        this.stroke = undefined;
    }
    /** Leaves everything as it was before the stroke. */
    cancel() {
        for (const change of this.stroke?.values() ?? [])
            this.write(reverse(change));
        this.stroke = undefined;
    }
    undo() {
        this.endMaterial();
        this.step(this.done, this.undone, true);
    }
    redo() {
        this.endMaterial();
        this.step(this.undone, this.done, false);
    }
    /** Takes a free entry for a new material, which starts as a copy of the current one. */
    addMaterial() {
        this.endMaterial();
        const material = this.materialOf(this.entry);
        for (let entry = 1; entry < 256; entry++) {
            if (this.filled.has(entry))
                continue;
            this.writeMaterial(entry, material);
            this.record({ entry, before: undefined, after: material });
            this.entry = entry;
            return;
        }
        throw new Error("All 255 slots are taken. Remove one that no voxel uses to make room.");
    }
    /** Changes the current material. Everything until endMaterial is undone at once. */
    changeMaterial(material) {
        this.paletteChange ??= { entry: this.entry, before: this.materialOf(this.entry), after: undefined };
        this.paletteChange.after = material;
        this.writeMaterial(this.entry, material);
    }
    endMaterial() {
        const change = this.paletteChange;
        this.paletteChange = undefined;
        if (change)
            this.record(change);
    }
    /** Frees the current entry. Only if no voxel has it, and if it isn't the last one. */
    removeMaterial() {
        this.endMaterial();
        const { entry } = this;
        if (this.filled.size < 2 || this.volume.voxels.includes(entry))
            return;
        this.record({ entry, before: this.materialOf(entry), after: undefined });
        this.writeMaterial(entry, undefined);
        this.chooseFilled();
    }
    takeChanges() {
        const changes = this.pending;
        this.pending = [];
        this.materialsChanged = false;
        return changes;
    }
    /**
     * Makes the grid larger where the model is close to its sides, except below. Everything moves
     * if it grows towards 0, and the result is by how much. It is undefined if nothing grew.
     */
    makeRoom() {
        const { size } = this.volume;
        const box = this.volume.filledBox() ?? { low: [size[0] >> 1, 0, size[2] >> 1], high: [size[0] >> 1, 0, size[2] >> 1] };
        const before = [0, 0, 0];
        const larger = [...size];
        for (let axis = 0; axis < 3; axis++) {
            const room = () => maxSize - larger[axis];
            if (size[axis] - 1 - box.high[axis] < margin / 2)
                larger[axis] += Math.min(margin, axis === 1 ? room() : Math.ceil(room() / 2));
            if (axis !== 1 && box.low[axis] < margin / 2) {
                before[axis] = Math.min(margin, room());
                larger[axis] += before[axis];
            }
        }
        if (larger.every((side, axis) => side === size[axis]))
            return undefined;
        this.volume = this.volume.resized(larger, before);
        const move = (change) => { change.voxel = [change.voxel[0] + before[0], change.voxel[1], change.voxel[2] + before[2]]; };
        for (const step of [...this.done, ...this.undone])
            if (Array.isArray(step))
                step.forEach(move);
        this.pending = [];
        return before;
    }
    record(step) {
        this.done.push(step);
        this.undone = [];
    }
    step(from, to, back) {
        if (this.stroke)
            return;
        const step = from.pop();
        if (!step)
            return;
        to.push(step);
        if (Array.isArray(step)) {
            for (const change of step)
                this.write(back ? reverse(change) : change);
        }
        else {
            this.writeMaterial(step.entry, back ? step.before : step.after);
            this.entry = step.entry;
            this.chooseFilled();
        }
    }
    /** Chooses another entry if the current one is free. */
    chooseFilled() {
        if (this.filled.has(this.entry))
            return;
        const entry = mostUsed(this.volume);
        this.entry = this.filled.has(entry) ? entry : this.entries[0];
    }
    writeMaterial(entry, material) {
        const { palette, metal, glow } = this.volume;
        if (material) {
            this.filled.add(entry);
            palette.set([...material.colour, 255], 4 * entry);
        }
        else {
            this.filled.delete(entry);
        }
        metal[entry] = material?.metal ?? 0;
        glow[entry] = material?.glow ?? 0;
        this.materialsChanged = true;
    }
    write(change) {
        this.volume.set(...change.voxel, change.after);
        this.pending.push(change);
    }
}
function mostUsed(volume) {
    const counts = new Uint32Array(256);
    for (const entry of volume.voxels)
        counts[entry]++;
    counts[0] = 0;
    return Math.max(1, counts.indexOf(Math.max(...counts)));
}
const reverse = ({ voxel, before, after }) => ({ voxel, before: after, after: before });
