import { luminance } from "./environment.js";
import { toLinear } from "./vector.js";
/** The light of a colour of the palette: linear red, green and blue. */
export function glowOf(volume, colour) {
    const channel = (i) => volume.glow[colour] * toLinear(volume.palette[4 * colour + i] / 255);
    return [channel(0), channel(1), channel(2)];
}
/** Lists the faces that glow and aren't covered by another voxel, to pick the brightest more often. */
export function findGlowingFaces(volume) {
    const light = Float64Array.from({ length: 256 }, (_, colour) => colour === 0 ? 0 : luminance(...glowOf(volume, colour)));
    const [width, height, depth] = volume.size;
    const faces = [];
    const running = [0];
    let total = 0;
    if (light.some(value => value > 0)) {
        for (let index = 0, z = 0; z < depth; z++) {
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++, index++) {
                    const value = light[volume.voxels[index]];
                    if (value === 0)
                        continue;
                    for (let face = 0; face < 6; face++) {
                        const step = face % 2 * 2 - 1;
                        const neighbour = [x, y, z];
                        neighbour[face >> 1] += step;
                        if (volume.contains(...neighbour) && volume.get(...neighbour) !== 0)
                            continue;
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
