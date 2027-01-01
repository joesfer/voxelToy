import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/camera.ts";
import { Editor } from "../src/editor.ts";
import { arrange } from "../src/slots.ts";
import type { Vector } from "../src/vector.ts";
import { Volume } from "../src/volume.ts";
import { defaultPalette } from "../src/vox.ts";

/** A floor of 4 x 1 x 4 voxels in the middle of an empty grid. */
function floor(): Editor {
	const volume = new Volume([40, 20, 40], defaultPalette());
	for (let z = 18; z < 22; z++) for (let x = 18; x < 22; x++) volume.set(x, 0, z, 5);
	return new Editor(volume);
}
const down: Vector = [0, -1, 0];
const above = (x: number, z: number): Vector => [x + 0.5, 15, z + 0.5];
const use = (editor: Editor, origin: Vector, direction: Vector) => {
	const target = editor.aim(origin, direction);
	if (target) editor.apply(target.voxel);
	return target?.voxel;
};

test("adds on top of the face that the ray hits, once for each stroke", () => {
	const editor = floor();
	editor.tool = "add";
	editor.entry = 9;
	editor.begin();
	assert.deepEqual(use(editor, above(19, 19), down), [19, 1, 19]);
	assert.deepEqual(use(editor, above(19, 19), down), [19, 1, 19]); // doesn't build a tower
	editor.end();
	assert.equal(editor.volume.get(19, 1, 19), 9);
	assert.equal(editor.volume.get(19, 2, 19), 0);
	assert.deepEqual(editor.takeChanges().length, 1);
	editor.begin();
	assert.deepEqual(use(editor, above(19, 19), down), [19, 2, 19]);
	editor.end();
	assert.deepEqual(editor.aim([30, 0.5, 19.5], [-1, 0, 0])?.voxel, [22, 0, 19]);
});

test("adds on the ground, if it's there", () => {
	const editor = floor();
	editor.tool = "add";
	assert.deepEqual(editor.aim(above(3, 4), down)?.voxel, [3, 0, 4]);
	assert.equal(editor.aim([100, 15, 4], down), undefined);
	editor.ground = false;
	assert.equal(editor.aim(above(3, 4), down), undefined);
});

test("removes one layer for each stroke", () => {
	const editor = floor();
	editor.volume.set(19, 1, 19, 7);
	editor.tool = "remove";
	editor.begin();
	use(editor, above(19, 19), down);
	use(editor, above(19, 19), down);
	editor.end();
	assert.deepEqual([editor.volume.get(19, 1, 19), editor.volume.get(19, 0, 19)], [0, 5]);
});

test("undoes, redoes and cancels strokes", () => {
	const editor = floor();
	const original = editor.volume.voxels.slice();
	editor.tool = "paint";
	editor.entry = 9;
	editor.begin();
	for (const x of [18, 19, 20]) use(editor, above(x, 20), down);
	editor.end();
	const painted = editor.volume.voxels.slice();
	assert.equal(painted.filter(v => v === 9).length, 3);
	editor.undo();
	assert.deepEqual(editor.volume.voxels, original);
	assert.ok(!editor.canUndo && editor.canRedo);
	editor.redo();
	assert.deepEqual(editor.volume.voxels, painted);
	editor.begin();
	use(editor, above(18, 18), down);
	editor.cancel();
	assert.deepEqual(editor.volume.voxels, painted);
	editor.undo();
	editor.begin();
	use(editor, above(18, 18), down);
	editor.end();
	assert.ok(!editor.canRedo);
});

test("makes room around the model, and the strokes move with it", () => {
	const volume = new Volume([4, 4, 250], defaultPalette());
	volume.set(0, 0, 0, 5);
	volume.set(3, 3, 249, 6);
	const editor = new Editor(volume);
	editor.tool = "paint";
	editor.entry = 9;
	editor.begin();
	editor.apply([0, 0, 0]);
	editor.end();
	const move = editor.makeRoom()!;
	assert.deepEqual(editor.volume.size, [36, 20, 256]);
	assert.deepEqual([move[0], move[1]], [16, 0]);
	assert.equal(editor.volume.get(...move), 9);
	editor.undo();
	assert.equal(editor.volume.get(...move), 5);
	assert.equal(editor.volume.get(3 + move[0], 3, 249 + move[2]), 6);
	assert.equal(editor.makeRoom(), undefined);
});

test("knows where a point falls on the picture", () => {
	const camera = new Camera();
	camera.frame([20, 10, 30], 1.5);
	const { eye } = camera;
	const direction = camera.direction(0.3, -0.6, 1.5);
	const [x, y] = camera.project([eye[0] + 7 * direction[0], eye[1] + 7 * direction[1], eye[2] + 7 * direction[2]], 1.5)!;
	assert.ok(Math.abs(x - 0.3) < 1e-9 && Math.abs(y + 0.6) < 1e-9);
	assert.equal(camera.project([eye[0] - direction[0], eye[1] - direction[1], eye[2] - direction[2]], 1.5), undefined);
});

const gold = { colour: [200, 150, 10], metal: 50, glow: 0 } as const;

test("changes the materials of the palette, and undoes it in order with the strokes", () => {
	const editor = floor();
	assert.deepEqual([editor.entries, editor.entry], [[5], 5]);
	const plain = editor.materialOf(5);
	editor.addMaterial();
	assert.deepEqual([editor.entries, editor.entry], [[5, 1], 1]);
	assert.deepEqual(editor.materialOf(1), plain);
	editor.changeMaterial({ ...gold, metal: 10 });
	editor.changeMaterial(gold); // part of the same step
	editor.endMaterial();
	editor.tool = "paint";
	editor.begin();
	use(editor, above(18, 18), down);
	editor.end();
	editor.removeMaterial(); // it's in use
	assert.deepEqual(editor.entries, [5, 1]);
	editor.undo();
	editor.removeMaterial();
	assert.deepEqual([editor.entries, editor.entry], [[5], 5]);
	editor.undo();
	assert.deepEqual(editor.materialOf(1), gold);
	editor.undo();
	assert.deepEqual([editor.materialOf(1), editor.entry], [plain, 1]);
	editor.undo();
	assert.deepEqual([editor.entries, editor.entry, editor.canUndo], [[5], 5, false]);
	editor.redo();
	editor.redo();
	assert.deepEqual([editor.materialOf(1), editor.entry], [gold, 1]);
	assert.ok(editor.materialsChanged);
});

test("picks the material of a voxel", () => {
	const editor = floor();
	editor.addMaterial();
	editor.tool = "pick";
	editor.begin();
	editor.apply([19, 0, 18]);
	editor.end();
	assert.equal(editor.entry, 5);
});

test("says so when there is no room for another material", () => {
	const volume = new Volume([16, 16, 1], defaultPalette());
	for (let i = 1; i < 256; i++) volume.set(i % 16, i >> 4, 0, i);
	assert.throws(() => new Editor(volume).addMaterial(), /255 slots/);
});

test("shows the materials by kind, and then by colour", () => {
	const matte = (...colour: [number, number, number]) => ({ colour, metal: 0, glow: 0 });
	const materials = [gold, matte(0, 0, 200), { ...gold, metal: 0, glow: 3 }, matte(200, 0, 0), matte(90, 90, 90), matte(200, 0, 10), matte(20, 20, 20)];
	assert.deepEqual(arrange([0, 1, 2, 3, 4, 5, 6], entry => materials[entry]), [6, 4, 3, 5, 1, 0, 2]);
});
