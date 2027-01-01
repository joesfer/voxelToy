import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseMtl, parseObj } from "../src/mesh.ts";
import { voxelize } from "../src/voxelizer.ts";
import type { Volume } from "../src/volume.ts";

const count = (volume: Volume) => volume.voxels.filter(v => v !== 0).length;
const options = { size: 10, fill: true, zUp: false };
const cube = (low: number, high: number, first: number, faces = ["1 2 3 4", "5 6 7 8", "1 2 6 5", "2 3 7 6", "3 4 8 7", "4 1 5 8"]) => {
	const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
	const place = (corner: number[]) => corner.map(c => low + (high - low) * c).join(" ");
	return [...corners.map(corner => `v ${place(corner)}`), ...faces.map(face => `f ${face.split(" ").map(i => Number(i) + first).join(" ")}`)].join("\n");
};

test("a cube fills the whole grid, or only its sides", () => {
	const mesh = parseObj(cube(-3, 4, 0));
	assert.equal(count(voxelize(mesh, options)), 1000);
	assert.equal(count(voxelize(mesh, { ...options, fill: false })), 1000 - 512);
});

test("parts that go through each other are filled", () => {
	const mesh = parseObj(`${cube(0, 7, 0)}\n${cube(3.2, 10, 8)}`);
	assert.equal(count(voxelize(mesh, options)), 2 * 7 ** 3 - 4 ** 3);
});

test("a mesh with a large hole stays hollow, and doesn't spill", () => {
	const mesh = parseObj(cube(0, 1, 0, ["1 2 3 4", "5 6 7 8", "1 2 6 5", "2 3 7 6", "3 4 8 7"]));
	const filled = count(voxelize(mesh, options));
	assert.equal(filled, count(voxelize(mesh, { ...options, fill: false })));
	assert.ok(filled > 400 && filled < 500);
});

test("the voxels have the volume of the mesh", () => {
	const mesh = parseObj(readFileSync(new URL("../docs/models/cow.obj", import.meta.url), "utf8"));
	const { positions: p, triangles: t } = mesh;
	let volume = 0;
	const range = [0, 1, 2].map(axis => {
		const values = [...p.filter((_, i) => i % 3 === axis)];
		return Math.max(...values) - Math.min(...values);
	});
	for (let i = 0; i < t.length; i += 3) {
		const [a, b, c] = [0, 1, 2].map(k => [...p.subarray(3 * t[i + k], 3 * t[i + k] + 3)]);
		volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
	}
	const size = 128;
	const expected = Math.abs(volume) * (size / Math.max(...range)) ** 3;
	const solid = voxelize(mesh, { ...options, size });
	const shell = voxelize(mesh, { ...options, size, fill: false });
	// Each voxel of the surface is between all in and all out.
	assert.ok(count(solid) > expected && count(solid) - count(shell) < expected, `${count(solid)} ${expected} ${count(shell)}`);
	assert.ok(count(solid) < 1.1 * expected, `${count(solid) / expected}`);
	// It has to be closed: one voxel thick, but with its inside out of reach.
	assert.ok(count(shell) < 0.3 * count(solid));
});

test("turns the z axis up", () => {
	const mesh = parseObj("v 0 0 0\nv 1 0 0\nv 0 2 0\nv 0 0 4\nf 1 2 3\nf 1 2 4\nf 1 3 4\nf 2 3 4");
	assert.deepEqual(voxelize(mesh, { ...options, size: 8 }).size, [2, 4, 8]);
	assert.deepEqual(voxelize(mesh, { ...options, size: 8, zUp: true }).size, [2, 8, 4]);
});

test("reads the colours of the materials", () => {
	const mesh = parseObj("mtllib a b.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 2 0 0\nv 2 1 0\nusemtl red\nf -6/1/1 -5/2/1 \\\n -4 -3\nusemtl blue one\nf 2 5 6 3");
	assert.deepEqual(mesh.libraries, ["a b.mtl"]);
	mesh.colours = parseMtl("newmtl red\r\nKd 1 0 0\r\n\r\nnewmtl blue one\r\n\tKd 0 0 1\r\n");
	const volume = voxelize(mesh, options);
	assert.deepEqual(volume.size, [10, 5, 1]);
	const colour = (x: number) => [...volume.palette.subarray(4 * volume.get(x, 2, 0), 4 * volume.get(x, 2, 0) + 3)];
	assert.deepEqual([colour(1), colour(8)], [[255, 0, 0], [0, 0, 255]]);
});

test("rejects files without a mesh", () => {
	assert.throws(() => parseObj("hello"), /no faces/);
	assert.throws(() => parseObj("v 0 0 0\nf 1 2 3"), /damaged/);
	assert.throws(() => voxelize(parseObj("v 0 0 0\nf 1 1 1"), options), /no size/);
});
