/** A picture of the whole sphere of directions, which lights the scene. The top row looks up. */
export interface Environment {
	width: number;
	height: number;
	/** Linear red, green, blue and an unused value for each pixel. */
	pixels: Float32Array;
}

/** A table to pick directions in proportion to how much light comes from them. */
export interface LightTable {
	width: number;
	height: number;
	/** The cumulative distribution of the rows (height + 1 values), and then one along each row (width + 1 values each). */
	values: Float32Array;
}

/** The relative brightness that the eye sees in a linear colour. */
export const luminance = (red: number, green: number, blue: number): number => 0.2126 * red + 0.7152 * green + 0.0722 * blue;

export function gradientSky(top: readonly number[], bottom: readonly number[]): Environment {
	const [width, height] = [64, 256];
	const pixels = new Float32Array(4 * width * height);
	for (let y = 0; y < height; y++) {
		const up = Math.max(0, Math.cos(Math.PI * (y + 0.5) / height));
		const colour = [0, 1, 2].map(i => bottom[i] + (top[i] - bottom[i]) * up);
		for (let x = 0; x < width; x++) pixels.set(colour, 4 * (x + width * y));
	}
	return { width, height, pixels };
}

/**
 * The method of Physically Based Rendering (2nd edition, section 14.6.5). First the rows are
 * weighed against each other, and then the pixels within each row.
 */
export function buildLightTable({ width, height, pixels }: Environment): LightTable {
	const weights = new Float64Array(width * height);
	for (let y = 0; y < height; y++) {
		// The rows near the poles cover less of the sphere.
		const area = Math.sin(Math.PI * (y + 0.5) / height);
		for (let x = 0; x < width; x++) {
			const i = x + width * y;
			weights[i] = area * luminance(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);
		}
	}

	const values = new Float32Array(height + 1 + height * (width + 1));
	const rows = new Float64Array(height);
	for (let y = 0; y < height; y++) {
		rows[y] = accumulate(weights.subarray(y * width, (y + 1) * width), values.subarray(height + 1 + y * (width + 1)));
	}
	accumulate(rows, values);
	return { width, height, values };
}

/** Writes the running sum of the weights, scaled so that it ends in 1, and returns the total. */
function accumulate(weights: Float64Array, result: Float32Array): number {
	const total = weights.reduce((sum, weight) => sum + weight, 0);
	let sum = 0;
	result[0] = 0;
	for (let i = 0; i < weights.length; i++) {
		sum += weights[i];
		// If everything is black, all the choices are as good.
		result[i + 1] = total > 0 ? sum / total : (i + 1) / weights.length;
	}
	result[weights.length] = 1;
	return total;
}

/** Reads a Radiance .hdr picture. */
export function parseHdr(file: ArrayBuffer): Environment {
	const bytes = new Uint8Array(file);
	let offset = 0;
	const readLine = () => {
		const start = offset;
		while (offset < bytes.length && bytes[offset] !== 10) offset++;
		return String.fromCharCode(...bytes.subarray(start, offset++));
	};
	if (!readLine().startsWith("#?")) throw new Error("This isn't an .hdr picture.");
	while (offset < bytes.length && readLine() !== "");
	const resolution = /^-Y (\d+) \+X (\d+)$/.exec(readLine());
	if (!resolution) throw new Error("The .hdr picture has an unexpected orientation.");
	const [height, width] = [Number(resolution[1]), Number(resolution[2])];

	// Each pixel is red, green, blue and an exponent that the three share.
	const row = new Uint8Array(4 * width);
	const pixels = new Float32Array(4 * width * height);
	for (let y = 0; y < height; y++) {
		if (width >= 8 && width < 32768 && bytes[offset] === 2 && bytes[offset + 1] === 2) {
			offset += 4;
			for (let channel = 0; channel < 4; channel++) {
				for (let x = 0; x < width;) {
					const count = bytes[offset++];
					if (count === undefined) throw new Error("The .hdr picture is damaged.");
					if (count > 128) {
						const value = bytes[offset++];
						for (let i = 0; i < count - 128; i++) row[4 * x++ + channel] = value;
					} else {
						for (let i = 0; i < count; i++) row[4 * x++ + channel] = bytes[offset++];
					}
				}
			}
		} else {
			row.set(bytes.subarray(offset, offset += 4 * width));
		}
		for (let x = 0; x < width; x++) {
			const scale = row[4 * x + 3] === 0 ? 0 : 2 ** (row[4 * x + 3] - 136);
			for (let i = 0; i < 3; i++) pixels[4 * (x + width * y) + i] = row[4 * x + i] * scale;
		}
	}
	return { width, height, pixels };
}
