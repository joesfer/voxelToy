import { Volume } from "./volume.js";
import { defaultPalette } from "./vox.js";
/** A pile of spheres of random sizes and colours. */
export function spheres(side, count) {
    const volume = new Volume([side, side, side], defaultPalette());
    let state = 5;
    const random = () => (state = state * 48271 % 2147483647) / 2147483647;
    for (let i = 0; i < count; i++) {
        const radius = side * (0.05 + 0.13 * random() ** 2);
        const [x, y, z] = [0, 1, 2].map(() => radius + (side - 2 * radius) * random());
        const colour = 1 + Math.floor(215 * random());
        for (let k = Math.floor(z - radius); k <= z + radius; k++) {
            for (let j = Math.floor(y - radius); j <= y + radius; j++) {
                for (let i = Math.floor(x - radius); i <= x + radius; i++) {
                    const inside = (i + 0.5 - x) ** 2 + (j + 0.5 - y) ** 2 + (k + 0.5 - z) ** 2 < radius * radius;
                    if (inside && volume.contains(i, j, k))
                        volume.set(i, j, k, colour);
                }
            }
        }
    }
    return volume;
}
