// Checks the shaders in headless Chrome, with a software GPU: node test/render.mjs
// It needs playwright (npm install --no-save playwright) and Chrome.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? "playwright");
const docs = new URL("../docs/", import.meta.url);
const types = { js: "text/javascript", html: "text/html", css: "text/css" };
const server = createServer(async (request, response) => {
	const path = new URL(request.url, "http://localhost").pathname.slice(1);
	try {
		const body = path === "blank" ? "" : await readFile(new URL(path, docs));
		response.writeHead(200, { "content-type": types[path.split(".").pop()] ?? "text/html" }).end(body);
	} catch {
		response.writeHead(404).end();
	}
}).listen(0);
const address = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
	executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
	args: ["--no-sandbox", "--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader"],
});
const page = await browser.newPage();
page.on("console", message => console.log("browser:", message.text()));
page.on("pageerror", error => console.log("browser:", error.message));
await page.goto(`${address}/blank`);
const results = await page.evaluate(async () => {
	const [{ Renderer }, { Volume }, { Camera }, { gradientSky }, { parseVox }, shaders] = await Promise.all(
		["renderer", "volume", "camera", "environment", "vox", "shaders"].map(name => import(`./js/${name}.js`)));
	const device = await (await navigator.gpu.requestAdapter()).requestDevice();
	device.onuncapturederror = event => console.log(event.error.message);
	const renderer = new Renderer(device, "rgba8unorm");
	const load = async path => (await fetch(path)).arrayBuffer();
	const results = [];
	const check = (name, passed, detail) => results.push({ name, passed, detail });
	const normal = { bounces: 3, metalExponent: 0, edges: 0, lightRotation: 0, strategy: "both", ground: true, exposure: 1 };

	const render = async (volume, environment, settings, samples, [width, height] = [64, 48]) => {
		const camera = new Camera();
		camera.frame(volume.size, width / height);
		renderer.setVolume(volume);
		renderer.setEnvironment(environment);
		renderer.restart();
		for (let i = 0; i < samples; i += 16) renderer.trace(camera, { ...normal, ...settings }, width, height, 16);
		const sums = await renderer.read();
		return Array.from({ length: width * height }, (_, i) => [0, 1, 2].map(c => sums[4 * i + c] / sums[4 * i + 3]));
	};
	const mean = picture => picture.flat().reduce((a, b) => a + b) / (3 * picture.length);

	// A white cube under a white sky reflects all of the light, so it can't be seen.
	const white = new Volume([4, 4, 4], new Uint8Array(1024).fill(255));
	for (let i = 0; i < 64; i++) white.set(i % 4, (i >> 2) % 4, i >> 4, 1);
	const whiteSky = gradientSky([1, 1, 1], [1, 1, 1]);
	for (const strategy of ["both", "light", "surface"]) {
		const picture = await render(white, whiteSky, { strategy, ground: false }, 256);
		const middle = picture[32 + 64 * 24];
		check(`white cube, ${strategy}`, Math.abs(mean(picture) - 1) < 0.005 && Math.abs(middle[0] - 1) < 0.1, `mean ${mean(picture).toFixed(4)}`);
	}
	const metal = mean(await render(white, whiteSky, { metalExponent: 50, ground: false }, 256));
	check("white metal cube doesn't add light", metal < 1.001 && metal > 0.8, `mean ${metal.toFixed(4)}`);

	// The three ways to find the light have to agree.
	const autumn = parseVox(await load("models/autumn.vox"));
	const graveyard = parseVox(await load("models/graveyard.vox"));
	const sky = gradientSky([1.2, 1.47, 1.58], [0.3, 0.25, 0.2]);
	// A small sun, 200 times as bright as the sky.
	const sunny = gradientSky([1.2, 1.47, 1.58], [0.3, 0.25, 0.2]);
	for (let y = 50; y < 70; y++) for (let x = 50; x < 55; x++) sunny.pixels.fill(200, 4 * (x + sunny.width * y), 4 * (x + sunny.width * y) + 3);
	for (const [name, volume, light, settings, samples] of [
		["autumn, sky", autumn, sky, {}, 256],
		["graveyard, sun", graveyard, sunny, { lightRotation: 0.3 }, 1024],
		["graveyard, sun, metal", graveyard, sunny, { metalExponent: 30 }, 1024],
	]) {
		const means = [];
		for (const strategy of ["both", "light", "surface"]) means.push(mean(await render(volume, light, { ...settings, strategy }, samples)));
		check(name, Math.max(...means) / Math.min(...means) < 1.005, means.map(m => m.toFixed(4)).join(" "));
	}

	// The same for voxels that glow, at night.
	const night = gradientSky([0.01, 0.015, 0.03], [0.004, 0.005, 0.008]);
	const shop = parseVox(await load("models/shop.vox"));
	shop.glow[37] = 2;
	shop.glow[45] = 60;
	const lamp = new Volume([9, 9, 9], new Uint8Array(1024).fill(255));
	lamp.glow[1] = 10;
	lamp.set(4, 6, 4, 1);
	for (const [name, volume, settings, samples] of [["one lamp", lamp, {}, [256, 256, 2048]], ["shop at night", shop, {}, [256, 256, 1024]], ["shop at night, metal", shop, { metalExponent: 30 }, [256, 256, 1024]]]) {
		const means = [];
		for (const [i, strategy] of ["both", "light", "surface"].entries()) means.push(mean(await render(volume, night, { ...settings, strategy }, samples[i])));
		// With only the light, the corners next to a lamp are rarely found and very bright, so the average takes long to settle.
		const [both, light, surface] = means;
		check(name, Math.abs(both / surface - 1) < 0.01 && Math.abs(light / surface - 1) < 0.04, means.map(m => m.toFixed(4)).join(" "));
	}

	// The GPU has to find the same voxels as the plain traversal on the CPU.
	const count = 20000;
	const rays = new Float32Array(8 * count);
	const expected = [];
	for (let i = 0; i < count; i++) {
		const around = () => Math.random() * 2 - 1;
		const origin = autumn.size.map(s => s / 2 + around() * s);
		const direction = [around(), around(), around()];
		if (i % 10 === 0) direction[i % 3] = 0;
		const length = Math.hypot(...direction);
		rays.set(origin, 8 * i);
		rays.set(direction.map(d => d / length), 8 * i + 4);
		expected.push(autumn.trace([...rays.subarray(8 * i, 8 * i + 3)], [...rays.subarray(8 * i + 4, 8 * i + 7)]));
	}
	const buffer = (data, usage) => {
		const result = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
		device.queue.writeBuffer(result, 0, data);
		return result;
	};
	const settings = new Int32Array(36);
	settings.set(autumn.size, 16);
	settings.set(autumn.blockCounts, 20);
	const pipeline = device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code: `
		${shaders.settingsShader} ${shaders.traversalShader}
		struct Ray { origin: vec3f, direction: vec3f }
		@group(0) @binding(8) var<storage, read> rays: array<Ray>;
		@group(0) @binding(9) var<storage, read_write> hits: array<vec2f>;
		@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
			if (id.x >= arrayLength(&rays)) { return; }
			let hit = trace(rays[id.x].origin, rays[id.x].direction);
			hits[id.x] = vec2f(hit.distance, f32(hit.material));
		}` }) } });
	const padded = new Uint8Array(Math.ceil(autumn.voxels.length / 4) * 4);
	padded.set(autumn.voxels);
	const { STORAGE, UNIFORM, MAP_READ, COPY_DST } = GPUBufferUsage;
	const hits = buffer(new Float32Array(2 * count), STORAGE);
	const entries = [[0, buffer(settings, UNIFORM)], [1, buffer(padded, STORAGE)], [2, buffer(autumn.blocks, STORAGE)], [8, buffer(rays, STORAGE)], [9, hits]];
	const encoder = device.createCommandEncoder();
	const pass = encoder.beginComputePass();
	pass.setPipeline(pipeline);
	pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })) }));
	pass.dispatchWorkgroups(Math.ceil(count / 64));
	pass.end();
	const copy = device.createBuffer({ size: 8 * count, usage: MAP_READ | COPY_DST });
	encoder.copyBufferToBuffer(hits, 0, copy, 0, 8 * count);
	device.queue.submit([encoder.finish()]);
	await copy.mapAsync(GPUMapMode.READ);
	const found = new Float32Array(copy.getMappedRange());
	let [different, hitCount] = [0, 0];
	expected.forEach((hit, i) => {
		if (hit) hitCount++;
		const same = hit ? found[2 * i + 1] === autumn.get(...hit.voxel) && Math.abs(found[2 * i] - hit.distance) < 0.01 : found[2 * i] < 0;
		if (!same) different++;
	});
	check("rays match the CPU", different <= 5, `${different} of ${count} differ, ${hitCount} hit a voxel`);
	return results;
});
for (const { name, passed, detail } of results) console.log(passed ? "ok  " : "FAIL", name, "|", detail);
await browser.close();
server.close();
process.exitCode = results.every(result => result.passed) ? 0 : 1;
