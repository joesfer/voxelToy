import type { Camera } from "./camera.ts";
import { buildLightTable, type Environment } from "./environment.ts";
import { findGlowingFaces, glowOf } from "./glow.ts";
import { displayShader, pathTracerShader } from "./shaders.ts";
import { toLinear, type Vector } from "./vector.ts";
import type { Volume } from "./volume.ts";

export type Strategy = "both" | "light" | "surface";

export interface RenderSettings {
	bounces: number;
	/** For all the voxels: 0 makes them matte, and the higher it is, the more polished the metal. Below 0, each voxel has its own. */
	metalExponent: number;
	edges: number;
	/** In turns. */
	lightRotation: number;
	strategy: Strategy;
	ground: boolean;
	exposure: number;
}

const settingsSize = 144;
const groundColour = 0.4;

/** Traces paths on the GPU, and adds up the samples of each pixel. */
export class Renderer {
	/** Samples in each pixel so far. */
	samples = 0;
	width = 0;
	height = 0;

	private readonly device: GPUDevice;
	private readonly tracer: GPUComputePipeline;
	private readonly presenter: GPURenderPipeline;
	private readonly colours: GPUBuffer;
	private readonly glows: GPUBuffer;
	private faces: GPUBuffer | undefined;
	private faceSums: GPUBuffer | undefined;
	private faceCount = 0;
	private facesChanged = false;
	private readonly displayScale: GPUBuffer;
	private readonly settings: GPUBuffer[] = [];
	private voxels: GPUBuffer | undefined;
	private blocks: GPUBuffer | undefined;
	private picture: GPUTexture | undefined;
	private table: GPUBuffer | undefined;
	private sums: GPUBuffer | undefined;
	private volume: Volume | undefined;
	private tableSize = [0, 0];

	constructor(device: GPUDevice, format: GPUTextureFormat) {
		this.device = device;
		const tracing = device.createShaderModule({ code: pathTracerShader });
		const display = device.createShaderModule({ code: displayShader });
		this.tracer = device.createComputePipeline({ layout: "auto", compute: { module: tracing } });
		this.presenter = device.createRenderPipeline({
			layout: "auto",
			vertex: { module: display },
			fragment: { module: display, targets: [{ format }] },
		});
		this.colours = device.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.glows = device.createBuffer({ size: 256 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.displayScale = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	}

	setVolume(volume: Volume): void {
		this.volume = volume;
		this.voxels?.destroy();
		this.blocks?.destroy();
		const padded = new Uint8Array(Math.ceil(volume.voxels.length / 4) * 4);
		padded.set(volume.voxels);
		this.voxels = this.upload(padded, GPUBufferUsage.STORAGE);
		this.blocks = this.upload(volume.blocks, GPUBufferUsage.STORAGE);

		this.updateMaterials();
		this.listGlowingFaces(volume);
		this.restart();
	}

	/** Sends the palette again, after a change in the volume. */
	updateMaterials(): void {
		const { volume } = this;
		if (!volume) return;
		const colours = new Float32Array(4 * 256);
		colours.set([groundColour, groundColour, groundColour, 0]);
		for (let i = 4; i < colours.length; i++) colours[i] = i % 4 === 3 ? volume.metal[i >> 2] : toLinear(volume.palette[i] / 255);
		this.device.queue.writeBuffer(this.colours, 0, colours);
		this.facesChanged = true;
		this.restart();
	}

	/** Sends the voxels that changed, after they have been written to the volume. */
	updateVoxels(changed: Iterable<Vector>): void {
		const { volume, voxels, blocks } = this;
		if (!volume || !voxels || !blocks) return;
		const words = new Set<number>();
		const blockIndices = new Set<number>();
		for (const voxel of changed) {
			words.add(volume.indexOf(...voxel) >> 2);
			blockIndices.add(volume.blockOf(...voxel));
		}
		for (const word of words) {
			const bytes = new Uint8Array(4);
			bytes.set(volume.voxels.subarray(4 * word, 4 * word + 4));
			this.device.queue.writeBuffer(voxels, 4 * word, bytes);
		}
		for (const block of blockIndices) this.device.queue.writeBuffer(blocks, 4 * block, volume.blocks.slice(block, block + 1) as Uint32Array<ArrayBuffer>);
		this.facesChanged ||= volume.glow.some(glow => glow > 0);
		this.restart();
	}

	private listGlowingFaces(volume: Volume): void {
		const glowing = findGlowingFaces(volume);
		const glows = new Float32Array(4 * 256);
		for (let i = 1; i < 256; i++) glows.set([...glowOf(volume, i), glowing.chances[i]], 4 * i);
		this.device.queue.writeBuffer(this.glows, 0, glows);
		this.faces?.destroy();
		this.faceSums?.destroy();
		this.faces = this.upload(glowing.count > 0 ? glowing.faces : new Uint32Array(1), GPUBufferUsage.STORAGE);
		this.faceSums = this.upload(glowing.sums, GPUBufferUsage.STORAGE);
		this.faceCount = glowing.count;
		this.facesChanged = false;
	}

	setEnvironment(environment: Environment): void {
		const { width, height, pixels } = environment;
		this.picture?.destroy();
		this.picture = this.device.createTexture({ size: [width, height], format: "rgba32float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		this.device.queue.writeTexture({ texture: this.picture }, pixels as Float32Array<ArrayBuffer>, { bytesPerRow: 16 * width }, [width, height]);

		const table = buildLightTable(environment);
		this.table?.destroy();
		this.table = this.upload(table.values, GPUBufferUsage.STORAGE);
		this.tableSize = [table.width, table.height];
		this.restart();
	}

	/** Forgets the samples so far. */
	restart(): void {
		this.samples = 0;
	}

	/** Adds samples to every pixel of a picture. A different size starts a new picture. */
	trace(camera: Camera, render: RenderSettings, width: number, height: number, count: number): void {
		const { volume, voxels, blocks, picture, table } = this;
		if (!volume || !voxels || !blocks || !picture || !table) return;
		if (width !== this.width || height !== this.height || !this.sums) {
			this.sums?.destroy();
			this.sums = this.device.createBuffer({ size: 16 * width * height, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
			this.width = width;
			this.height = height;
			this.restart();
		}

		if (this.facesChanged) this.listGlowingFaces(volume);

		const encoder = this.device.createCommandEncoder();
		for (let i = 0; i < count; i++) {
			this.writeSettings(i, camera, render, volume);
			const pass = encoder.beginComputePass();
			pass.setPipeline(this.tracer);
			pass.setBindGroup(0, this.device.createBindGroup({
				layout: this.tracer.getBindGroupLayout(0),
				entries: [
					{ binding: 0, resource: { buffer: this.settings[i] } },
					{ binding: 1, resource: { buffer: voxels } },
					{ binding: 2, resource: { buffer: blocks } },
					{ binding: 3, resource: picture.createView() },
					{ binding: 4, resource: { buffer: table } },
					{ binding: 5, resource: { buffer: this.colours } },
					{ binding: 6, resource: { buffer: this.sums } },
					{ binding: 7, resource: { buffer: this.glows } },
					{ binding: 8, resource: { buffer: this.faces! } },
					{ binding: 9, resource: { buffer: this.faceSums! } },
				],
			}));
			pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
			pass.end();
			this.samples++;
		}
		this.device.queue.submit([encoder.finish()]);
	}

	/** Draws the average of the samples. */
	show(target: GPUTexture, camera: Camera, render: RenderSettings): void {
		if (!this.sums || !this.volume) return;
		this.writeSettings(0, camera, render, this.volume);
		this.device.queue.writeBuffer(this.displayScale, 0, new Float32Array([this.width / target.width, this.height / target.height, 0, 0]));
		const encoder = this.device.createCommandEncoder();
		const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: "clear", storeOp: "store" }] });
		pass.setPipeline(this.presenter);
		pass.setBindGroup(0, this.device.createBindGroup({
			layout: this.presenter.getBindGroupLayout(0),
			entries: [{ binding: 0, resource: { buffer: this.settings[0] } }, { binding: 6, resource: { buffer: this.sums } }],
		}));
		pass.setBindGroup(1, this.device.createBindGroup({
			layout: this.presenter.getBindGroupLayout(1),
			entries: [{ binding: 0, resource: { buffer: this.displayScale } }],
		}));
		pass.draw(3);
		pass.end();
		this.device.queue.submit([encoder.finish()]);
	}

	/** The sums of the samples: linear red, green and blue, and how many there are. */
	async read(): Promise<Float32Array> {
		const size = 16 * this.width * this.height;
		const copy = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
		const encoder = this.device.createCommandEncoder();
		encoder.copyBufferToBuffer(this.sums!, 0, copy, 0, size);
		this.device.queue.submit([encoder.finish()]);
		await copy.mapAsync(GPUMapMode.READ);
		const result = new Float32Array(copy.getMappedRange()).slice();
		copy.destroy();
		return result;
	}

	private writeSettings(slot: number, camera: Camera, render: RenderSettings, volume: Volume): void {
		const data = new ArrayBuffer(settingsSize);
		const floats = new Float32Array(data);
		const integers = new Int32Array(data);
		const view = camera.view(this.width / this.height);
		floats.set([...view.eye, camera.lensRadius], 0);
		floats.set([...view.forward, camera.focalDistance], 4);
		floats.set([...view.right, render.metalExponent], 8);
		floats.set([...view.up, render.edges], 12);
		integers.set([...volume.size, render.bounces], 16);
		integers.set([...volume.blockCounts, this.samples], 20);
		integers.set([this.width, this.height, ...this.tableSize], 24);
		floats[28] = render.lightRotation;
		integers[29] = { both: 0, light: 1, surface: 2 }[render.strategy];
		integers[30] = Number(render.ground);
		floats[31] = render.exposure;
		integers[32] = this.faceCount;
		this.settings[slot] ??= this.device.createBuffer({ size: settingsSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.device.queue.writeBuffer(this.settings[slot], 0, data);
	}

	private upload(data: Uint8Array | Uint32Array | Float32Array, usage: GPUBufferUsageFlags): GPUBuffer {
		const buffer = this.device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
		this.device.queue.writeBuffer(buffer, 0, data as Uint8Array<ArrayBuffer>);
		return buffer;
	}
}
