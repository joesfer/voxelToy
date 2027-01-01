import { Volume } from "./volume.js";
import { defaultPalette } from "./vox.js";
const plainColour = [200, 200, 200];
/** Turns a mesh into voxels. It can have holes, or parts that go through each other. */
export function voxelize(mesh, { size, fill, zUp }) {
    const { points, sides } = place(mesh, size, zUp);
    const { palette, entries } = makePalette(mesh);
    const volume = new Volume(sides, palette);
    markSurface(volume, points, mesh, entries);
    if (fill)
        fillInside(volume);
    return volume;
}
/** Scales and moves the vertices, so that the mesh just fits in the grid. */
function place(mesh, size, zUp) {
    const points = Float64Array.from(mesh.positions);
    if (zUp) {
        for (let i = 0; i < points.length; i += 3)
            [points[i + 1], points[i + 2]] = [points[i + 2], -points[i + 1]];
    }
    // Only the vertices of some face count: files can have others far away.
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const vertex of mesh.triangles) {
        for (let axis = 0; axis < 3; axis++) {
            low[axis] = Math.min(low[axis], points[3 * vertex + axis]);
            high[axis] = Math.max(high[axis], points[3 * vertex + axis]);
        }
    }
    const longest = Math.max(...high.map((h, axis) => h - low[axis]));
    if (!(longest > 0))
        throw new Error("This mesh has no size.");
    const scale = size / longest;
    const sides = high.map((h, axis) => Math.max(1, Math.min(size, Math.ceil((h - low[axis]) * scale - 1e-4))));
    for (let i = 0; i < points.length; i++)
        points[i] = (points[i] - low[i % 3]) * scale;
    return { points, sides };
}
/** Gives an entry of the palette to each colour. If there are too many, the rest get the nearest one. */
function makePalette(mesh) {
    const palette = defaultPalette();
    const used = [];
    const entries = mesh.materialNames.map(name => {
        const colour = mesh.colours.get(name) ?? plainColour;
        const distance = (other) => (other[0] - colour[0]) ** 2 + (other[1] - colour[1]) ** 2 + (other[2] - colour[2]) ** 2;
        let nearest = 0;
        for (let i = 1; i < used.length; i++)
            if (distance(used[i]) < distance(used[nearest]))
                nearest = i;
        if (used.length > 0 && (used.length === 255 || distance(used[nearest]) === 0))
            return nearest + 1;
        used.push(colour);
        palette.set(colour, 4 * used.length);
        return used.length;
    });
    return { palette, entries };
}
/**
 * Marks the voxels on the surface. We shoot rays through the centres of the voxels, along the three axes,
 * and mark the voxels where they cross a triangle. This leaves no gaps: between the centres of two voxels
 * that share a face, the surface can't pass without crossing the ray that joins them.
 */
function markSurface(volume, points, mesh, entries) {
    const { size } = volume;
    const { triangles, materials } = mesh;
    const voxel = [0, 0, 0];
    for (let i = 0; i < triangles.length; i += 3) {
        const [a, b, c] = [3 * triangles[i], 3 * triangles[i + 1], 3 * triangles[i + 2]];
        const entry = entries[materials[i / 3]];
        for (let axis = 0; axis < 3; axis++) {
            const u = (axis + 1) % 3;
            const v = (axis + 2) % 3;
            const [au, av, bu, bv, cu, cv] = [points[a + u], points[a + v], points[b + u], points[b + v], points[c + u], points[c + v]];
            const area = (bu - au) * (cv - av) - (bv - av) * (cu - au);
            if (Math.abs(area) < 1e-12)
                continue; // the rays go along the triangle
            const firstU = Math.max(0, Math.ceil(Math.min(au, bu, cu) - 0.5 - tolerance));
            const lastU = Math.min(size[u] - 1, Math.floor(Math.max(au, bu, cu) - 0.5 + tolerance));
            const firstV = Math.max(0, Math.ceil(Math.min(av, bv, cv) - 0.5 - tolerance));
            const lastV = Math.min(size[v] - 1, Math.floor(Math.max(av, bv, cv) - 0.5 + tolerance));
            for (let j = firstU; j <= lastU; j++) {
                for (let k = firstV; k <= lastV; k++) {
                    const [pu, pv] = [j + 0.5, k + 0.5];
                    const weightB = ((pu - au) * (cv - av) - (pv - av) * (cu - au)) / area;
                    const weightC = ((bu - au) * (pv - av) - (bv - av) * (pu - au)) / area;
                    const weightA = 1 - weightB - weightC;
                    if (Math.min(weightA, weightB, weightC) < -tolerance)
                        continue;
                    const depth = weightA * points[a + axis] + weightB * points[b + axis] + weightC * points[c + axis];
                    voxel[axis] = Math.max(0, Math.min(size[axis] - 1, Math.floor(depth - 1e-6)));
                    voxel[u] = j;
                    voxel[v] = k;
                    if (volume.get(voxel[0], voxel[1], voxel[2]) === 0)
                        volume.set(voxel[0], voxel[1], voxel[2], entry);
                }
            }
        }
    }
}
// A ray that goes exactly through an edge has to hit at least one of its triangles.
const tolerance = 1e-9;
/**
 * Fills what can't be reached from outside. If a mesh has a hole larger than a voxel, its inside can be reached, and stays empty.
 * The voxels inside take the colour of the nearest part of the surface.
 */
function fillInside(volume) {
    const [width, height, depth] = volume.size;
    const { voxels } = volume;
    const seen = new Uint8Array(voxels.length);
    const queue = new Uint32Array(voxels.length);
    let [next, end] = [0, 0];
    const push = (index) => {
        seen[index] = 1;
        queue[end++] = index;
    };
    /** Goes through the queue, and looks at the six neighbours of each voxel. */
    const spread = (visit) => {
        while (next < end) {
            const index = queue[next++];
            const x = index % width;
            const y = Math.floor(index / width) % height;
            const z = Math.floor(index / (width * height));
            if (x > 0)
                visit(index - 1, index, x - 1, y, z);
            if (x < width - 1)
                visit(index + 1, index, x + 1, y, z);
            if (y > 0)
                visit(index - width, index, x, y - 1, z);
            if (y < height - 1)
                visit(index + width, index, x, y + 1, z);
            if (z > 0)
                visit(index - width * height, index, x, y, z - 1);
            if (z < depth - 1)
                visit(index + width * height, index, x, y, z + 1);
        }
    };
    // From the sides of the grid, through the empty voxels.
    for (let index = 0, z = 0; z < depth; z++) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++, index++) {
                const side = x === 0 || y === 0 || z === 0 || x === width - 1 || y === height - 1 || z === depth - 1;
                if (side && voxels[index] === 0)
                    push(index);
            }
        }
    }
    spread(neighbour => {
        if (seen[neighbour] === 0 && voxels[neighbour] === 0)
            push(neighbour);
    });
    // From the surface, through the empty voxels that we haven't seen.
    [next, end] = [0, 0];
    voxels.forEach((colour, index) => {
        if (colour !== 0)
            push(index);
    });
    spread((neighbour, from, x, y, z) => {
        if (seen[neighbour] !== 0)
            return;
        volume.set(x, y, z, voxels[from]);
        push(neighbour);
    });
}
