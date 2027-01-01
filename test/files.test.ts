import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildLightTable, gradientSky, parseHdr } from "../src/environment.ts";
import { findGlowingFaces } from "../src/glow.ts";
import { Volume } from "../src/volume.ts";
import { spheres } from "../src/spheres.ts";
import { defaultPalette, parseVox, writeVox } from "../src/vox.ts";
import { Camera } from "../src/camera.ts";

const read = (path: string): ArrayBuffer => new Uint8Array(readFileSync(new URL(`../docs/${path}`, import.meta.url))).buffer;

test("reads a .vox file", () => {
	const volume = parseVox(read("models/autumn.vox"));
	assert.deepEqual(volume.size, [126, 20, 126]);
	assert.equal(volume.voxels.filter(v => v !== 0).length, 29197);
});

test("rejects files that aren't .vox", () => {
	assert.throws(() => parseVox(new ArrayBuffer(10)), /isn't a .vox/);
	assert.throws(() => parseVox(read("models/autumn.vox").slice(0, 5000)), /damaged/);
});

test("the default palette is the one in the description of the format", () => {
	const palette = defaultPalette();
	const colour = (i: number) => [...palette.subarray(4 * i, 4 * i + 3)];
	assert.deepEqual(colour(1), [255, 255, 255]);
	assert.deepEqual(colour(2), [255, 255, 0xcc]);
	assert.deepEqual(colour(215), [0, 0, 0x33]);
	assert.deepEqual(colour(216), [0xee, 0, 0]);
	assert.deepEqual(colour(255), [0x11, 0x11, 0x11]);
});

test("keeps count of the voxels in each block", () => {
	const volume = spheres(40, 20);
	const sum = () => volume.blocks.reduce((a, b) => a + b);
	const filled = volume.voxels.filter(v => v !== 0).length;
	assert.equal(sum(), filled);
	const index = volume.voxels.findIndex(v => v !== 0);
	const place = [index % 40, Math.floor(index / 40) % 40, Math.floor(index / 1600)] as const;
	volume.set(...place, 3);
	assert.equal(sum(), filled);
	volume.set(...place, 0);
	assert.equal(sum(), filled - 1);
});

test("reads an .hdr picture", () => {
	const { width, height, pixels } = parseHdr(read("lights/quarry.hdr"));
	assert.deepEqual([width, height], [1024, 512]);
	assert.ok(pixels.every(value => Number.isFinite(value) && value >= 0));
	assert.ok(pixels.reduce((a, b) => Math.max(a, b)) > 50_000, "the sun is there");
});

test("the light table picks directions in proportion to their light", () => {
	const even = buildLightTable(gradientSky([1, 1, 1], [1, 1, 1]));
	const { width, height, values } = even;
	// With the same light everywhere, the rows are chosen by the area of the sphere that they cover.
	for (const y of [0, 64, 128, 256]) assert.ok(Math.abs(values[y] - (1 - Math.cos(Math.PI * y / height)) / 2) < 1e-4);
	assert.ok(Math.abs(values[height + 1 + width / 2] - 0.5) < 1e-6);

	const sun = gradientSky([0, 0, 0], [0, 0, 0]);
	sun.pixels.fill(1, 4 * (10 + 64 * 30), 4 * (11 + 64 * 30));
	const only = buildLightTable(sun).values;
	assert.deepEqual([only[30], only[31]], [0, 1]);
	assert.deepEqual([only[257 + 30 * 65 + 10], only[257 + 30 * 65 + 11]], [0, 1]);
});

test("the camera sees the whole box", () => {
	for (const aspect of [0.6, 1, 1.8]) {
		const camera = new Camera();
		const size = [126, 20, 126] as const;
		camera.frame(size, aspect);
		const { eye, right, up, forward } = camera.view(aspect);
		const along = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
		let widest = 0;
		for (let corner = 0; corner < 8; corner++) {
			const p = size.map((side, axis) => (corner >> axis & 1) * side - eye[axis]);
			const depth = along(p, forward);
			widest = Math.max(widest, Math.abs(along(p, right)) / along(right, right) / depth, Math.abs(along(p, up)) / along(up, up) / depth);
		}
		assert.ok(widest < 1 && widest > 0.75, `${widest}`);
	}
});

test("reads which colours glow", () => {
	const bytes: number[] = [];
	const number = (value: number) => bytes.push(...new Uint8Array(new Int32Array([value]).buffer));
	const letters = (text: string) => bytes.push(...new TextEncoder().encode(text));
	const chunk = (name: string, content: () => void) => {
		letters(name);
		const start = bytes.length;
		number(0);
		number(0);
		content();
		bytes.splice(start, 4, ...new Uint8Array(new Int32Array([bytes.length - start - 8]).buffer));
	};
	letters("VOX ");
	number(150);
	chunk("MAIN", () => {});
	chunk("SIZE", () => [2, 1, 1].forEach(number));
	chunk("XYZI", () => { number(1); bytes.push(1, 0, 0, 7); });
	const material = (id: number, pairs: string[]) => chunk("MATL", () => {
		number(id);
		number(pairs.length / 2);
		for (const text of pairs) { number(text.length); letters(text); }
	});
	material(7, ["_type", "_emit", "_emit", "0.5", "_flux", "1"]);
	material(8, ["_type", "_diffuse", "_emit", "0.5"]);
	const volume = parseVox(Uint8Array.from(bytes).buffer);
	assert.equal(volume.get(1, 0, 0), 7);
	assert.deepEqual([volume.glow[7], volume.glow[8]], [5, 0]);
});

test("lists the uncovered faces of the voxels that glow", () => {
	const volume = new Volume([4, 4, 4], defaultPalette());
	volume.glow[1] = 1;
	volume.glow[2] = 3;
	volume.set(1, 1, 1, 1);
	volume.set(2, 1, 1, 2); // covers one face of the other, and the other way round
	volume.set(0, 0, 0, 9); // doesn't glow
	const { count, sums, chances } = findGlowingFaces(volume);
	assert.equal(count, 10);
	assert.equal(sums.length, 11);
	assert.ok(Math.abs(sums[10] - 1) < 1e-6);
	assert.ok(Math.abs(5 * chances[1] + 5 * chances[2] - 1) < 1e-6);
	assert.equal(chances[9], 0);
});

test("saves a model and reads it back", () => {
	const volume = parseVox(read("models/shop.vox"));
	volume.glow[45] = 60;
	volume.glow[37] = 0.5;
	volume.metal[8] = 200;
	const [width, height, depth] = volume.size;
	const roomy = volume.resized([width + 32, height + 16, depth + 32], [16, 0, 16]); // as the editor does
	const again = parseVox(writeVox(roomy).buffer);
	const box = volume.filledBox()!;
	assert.deepEqual(again.size, [box.high[0] - box.low[0] + 1, box.high[1] + 1, box.high[2] - box.low[2] + 1]);
	assert.deepEqual(again.voxels, volume.resized(again.size, [-box.low[0], 0, -box.low[2]]).voxels);
	assert.deepEqual(again.palette.subarray(4), volume.palette.subarray(4));
	assert.ok(Math.abs(again.glow[45] - 60) < 1e-4 && Math.abs(again.glow[37] - 0.5) < 1e-6);
	assert.ok(Math.abs(again.metal[8] - 200) < 1e-2 && again.metal[45] === 0);
	assert.throws(() => writeVox(new Volume([4, 4, 4], defaultPalette())), /nothing to save/);
});
