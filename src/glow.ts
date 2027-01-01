import { luminance } from "./environment.ts";
import { toLinear } from "./vector.ts";
import type { Volume } from "./volume.ts";

export interface GlowingFaces {
	count: number;
	/** For each face, the index of its voxel times 8, plus the number of the face: 0 and 1 look along -x and +x, 2 and 3 along y, and 4 and 5 along z. */
	faces: Uint32Array;
	/** The running sum of the light of the faces, divided by the total. Starts with 0. */
	sums: Float32Array;
	/** The chance of picking a face, for each colour of the palette. */
	chances: Float32Array;
}

/** The light of a colour of the palette: linear red, green and blue. */
export function glowOf(volume: Volume, colour: number): [number, number, number] {
	const channel = (i: number) => volume.glow[colour] * toLinear(volume.palette[4 * colour + i] / 255);
	return [channel(0), channel(1), channel(2)];
}

/** Lists the faces that glow and aren't covered by another voxel, to pick the brightest more often. */
export function findGlowingFaces(volume: Volume): GlowingFaces {
	const light = Float64Array.from({ length: 256 }, (_, colour) => colour === 0 ? 0 : luminance(...glowOf(volume, colour)));
	const [width, height, depth] = volume.size;
	const faces: number[] = [];
	const running = [0];
	let total = 0;
	if (light.some(value => value > 0)) {
		for (let index = 0, z = 0; z < depth; z++) {
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++, index++) {
					const value = light[volume.voxels[index]];
					if (value === 0) continue;
					for (let face = 0; face < 6; face++) {
						const step = face % 2 * 2 - 1;
						const neighbour = [x, y, z] as [number, number, number];
						neighbour[face >> 1] += step;
						if (volume.contains(...neighbour) && volume.get(...neighbour) !== 0) continue;
						faces.push(8 * index + face);
						running.push(total += value);
					}
				}
			}
		}
	}
	return {
		count: faces.length,
		faces: Uint32Array.from(faces),
		sums: Float32Array.from(running, sum => sum / (total || 1)),
		chances: Float32Array.from(light, value => value / (total || 1)),
	};
}
