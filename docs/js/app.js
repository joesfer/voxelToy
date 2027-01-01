import { Camera } from "./camera.js";
import { Editor } from "./editor.js";
import { gradientSky, parseHdr } from "./environment.js";
import { parseMtl, parseObj } from "./mesh.js";
import { Renderer } from "./renderer.js";
import { arrange, kindOf } from "./slots.js";
import { spheres } from "./spheres.js";
import { controlCamera } from "./view.js";
import { parseVox, writeVox } from "./vox.js";
import { add } from "./vector.js";
import { voxelize } from "./voxelizer.js";
const maxSamples = 2000;
const stillFrameTime = 14; // milliseconds of GPU work in each frame
const movingFrameTime = 25;
const movingDelay = 200;
/** The colours of the palette that glow in our scenes, and how much. */
const glows = {
    shop: [[45, 60], [37, 2], [151, 6], [67, 6], [158, 1.5]], // street lamps, windows and signs
};
const element = (id) => document.getElementById(id);
const canvas = element("view");
const status = element("status");
const file = element("file");
const input = (id) => element(id);
const menu = (id) => element(id);
const number = (value) => value.toLocaleString("en-GB");
let keepStatusUntil = 0;
/** Shows a message for some seconds, in place of the number of samples. */
function showMessage(text, seconds) {
    status.textContent = text;
    keepStatusUntil = performance.now() + 1000 * seconds;
}
const showError = (error) => showMessage(error.message, 5);
async function load(path) {
    const response = await fetch(path);
    if (!response.ok)
        throw new Error(`A file didn't load (${response.status}).`);
    return response.arrayBuffer();
}
/** Turns a mesh into voxels, as the controls say. */
function voxelizeMesh(mesh) {
    const volume = voxelize(mesh, { size: Number(input("size").value), fill: input("fill").checked, zUp: input("zUp").checked });
    return { volume, mesh };
}
async function loadScene(name) {
    if (name === "spheres")
        return { volume: spheres(128, 90) };
    if (name === "cow")
        return voxelizeMesh(parseObj(new TextDecoder().decode(await load("models/cow.obj"))));
    const volume = parseVox(await load(`models/${name}.vox`));
    for (const [colour, glow] of glows[name] ?? [])
        volume.glow[colour] = glow;
    return { volume };
}
/** Opens a .vox file, or an .obj file with the .mtl files that have its colours. */
async function openScene(files) {
    const find = (extension) => files.filter(chosen => chosen.name.toLowerCase().endsWith(extension));
    const [obj] = find(".obj");
    if (!obj) {
        const [vox] = find(".vox");
        if (!vox)
            throw new Error("Choose a .vox or an .obj file.");
        return { volume: parseVox(await vox.arrayBuffer()) };
    }
    const mesh = parseObj(await obj.text());
    const libraries = find(".mtl");
    for (const library of libraries)
        for (const [name, colour] of parseMtl(await library.text()))
            mesh.colours.set(name, colour);
    if (mesh.libraries.length > 0 && libraries.length === 0)
        showMessage(`The colours are in ${mesh.libraries.join(" and ")}. To have them, choose both files together.`, 10);
    return voxelizeMesh(mesh);
}
async function loadLight(name) {
    if (name === "night")
        return gradientSky([0.01, 0.015, 0.03], [0.004, 0.005, 0.008]);
    return name === "sky" ? gradientSky([1.2, 1.47, 1.58], [0.3, 0.25, 0.2]) : parseHdr(await load(`lights/${name}.hdr`));
}
/** A menu whose last option opens a file. Without an extension, it can open several. */
function fileMenu(id, extension, load, parse, use) {
    const select = menu(id);
    let current = select.value;
    let request = 0;
    const attempt = async (name, work) => {
        const turn = ++request;
        keepStatusUntil = 0;
        try {
            const item = await work();
            if (turn !== request)
                return; // something else was chosen in the meantime
            use(item);
            current = name;
        }
        catch (error) {
            showError(error);
        }
        select.value = current;
    };
    select.addEventListener("change", () => {
        const name = select.value;
        if (name !== "open") {
            attempt(name, () => load(name));
            return;
        }
        select.value = current;
        file.accept = extension;
        file.multiple = extension === "";
        file.value = "";
        file.onchange = () => {
            const chosen = [...file.files ?? []];
            if (chosen.length === 0)
                return;
            attempt("file", async () => {
                const item = await parse(chosen);
                const option = select.querySelector('[value="file"]') ?? new Option("", "file");
                option.textContent = (chosen.find(({ name }) => !/\.mtl$/i.test(name)) ?? chosen[0]).name;
                select.add(option, select.options.length - 1);
                return item;
            });
        };
        file.click();
    });
    return (name) => attempt(name, () => load(name));
}
function download(content, name) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(content);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
/** The four corners of a face of a voxel. */
function faceCorners(voxel, normal) {
    const axis = normal.findIndex(n => n !== 0);
    if (axis < 0)
        return [];
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => {
        const corner = [...voxel];
        corner[axis] += normal[axis] > 0 ? 1 : 0;
        corner[(axis + 1) % 3] += a;
        corner[(axis + 2) % 3] += b;
        return corner;
    });
}
async function start() {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter)
        throw new Error("This demo needs WebGPU, and this browser doesn't offer it.");
    const device = await adapter.requestDevice();
    device.lost.then(() => showMessage("The browser stopped the GPU. Reload the page to start again.", Infinity));
    const context = canvas.getContext("webgpu");
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format });
    const renderer = new Renderer(device, format);
    const camera = new Camera();
    let editor;
    let settings;
    let lastMove = -Infinity;
    let changed = true;
    const aspect = () => canvas.clientWidth / canvas.clientHeight;
    const parameters = new URLSearchParams(location.search);
    for (const id of ["yaw", "pitch"])
        if (parameters.has(id))
            camera[id] = Number(parameters.get(id));
    for (const id of ["surface", "sampling", "rotation", "exposure", "bounces", "blur", "size"]) {
        const value = parameters.get(id);
        if (value !== null)
            element(id).value = value;
    }
    for (const id of ["edges", "ground", "fill"])
        if (parameters.has(id))
            input(id).checked = parameters.get(id) === "1";
    const readSettings = () => {
        settings = {
            bounces: Number(input("bounces").value),
            metalExponent: Number(menu("surface").value),
            edges: input("edges").checked ? 0.6 : 0,
            lightRotation: Number(input("rotation").value),
            strategy: menu("sampling").value,
            ground: input("ground").checked,
            exposure: 2 ** Number(input("exposure").value),
        };
        // In voxels, relative to the size of the picture so that it looks the same up close.
        camera.lensRadius = 0.03 * Number(input("blur").value) ** 2 * camera.distance;
        if (editor)
            editor.ground = settings.ground;
        changed = true;
    };
    const restart = () => {
        readSettings();
        renderer.restart();
    };
    readSettings();
    for (const id of ["settings", "render"]) {
        element(id).addEventListener("input", event => {
            if (event.target.id === "exposure")
                readSettings(); // the samples are still good
            else
                restart();
        });
    }
    for (const form of document.forms)
        form.addEventListener("submit", event => event.preventDefault());
    /** What the page shows below the picture. */
    let mode = "view";
    const showPanels = () => {
        element("settings").hidden = mode !== "view";
        // Making the voxels again would lose the changes.
        element("mesh").hidden = mode !== "view" || mesh === undefined || editor.canUndo;
        element("editor").hidden = mode !== "edit";
        element("render").hidden = mode !== "render";
        for (const id of ["edit", "render"])
            element(`${id}Button`).setAttribute("aria-expanded", String(mode === id));
    };
    let mesh;
    const showScene = (scene) => {
        mesh = scene.mesh;
        const loaded = scene.volume;
        editor = new Editor(loaded);
        showPanels();
        renderer.setVolume(loaded);
        camera.frame(loaded.size, aspect());
        restart();
        if (mode === "edit")
            startEditing();
    };
    // No extension, because phones may not let you choose the ones that they don't know.
    const useScene = fileMenu("scene", "", loadScene, openScene, showScene);
    const showSize = () => { element("sizeValue").textContent = input("size").value; };
    showSize();
    element("size").addEventListener("input", showSize);
    element("mesh").addEventListener("change", () => {
        if (!mesh)
            return;
        try {
            showScene(voxelizeMesh(mesh));
        }
        catch (error) {
            showError(error);
        }
    });
    const useLight = fileMenu("light", ".hdr", loadLight, async ([chosen]) => parseHdr(await chosen.arrayBuffer()), loaded => {
        renderer.setEnvironment(loaded);
        changed = true;
    });
    const polygon = document.querySelector("#outline polygon");
    const aim = (x, y) => editor?.aim(camera.eye, camera.direction(x, y, aspect()));
    /** Draws the face that the tool would act on. */
    const outline = (target) => {
        const corners = target ? faceCorners(target.face.voxel, target.face.normal).map(corner => camera.project(corner, aspect())) : [];
        const points = corners.every(corner => corner !== undefined) ? corners : [];
        polygon.setAttribute("points", points.map(([x, y]) => `${(x + 1) / 2 * canvas.clientWidth},${(1 - y) / 2 * canvas.clientHeight}`).join(" "));
    };
    /** Draws a slot as its material looks. */
    const drawSlot = (button, material) => {
        button.className = kindOf(material);
        button.style.setProperty("--colour", `rgb(${material.colour.join(" ")})`);
    };
    /** Shows all the entries of the palette: the ones with a material in order, and then the free ones. */
    const showSlots = (scroll) => {
        const current = editor;
        const grid = element("slots");
        const filled = arrange(current.entries, entry => current.materialOf(entry)).map(entry => {
            const button = document.createElement("button");
            const material = current.materialOf(entry);
            drawSlot(button, material);
            button.type = "button";
            button.setAttribute("role", "radio");
            button.setAttribute("aria-checked", String(entry === current.entry));
            button.setAttribute("aria-label", `${kindOf(material)}, ${material.colour.join(" ")}`);
            button.addEventListener("click", () => {
                current.endMaterial();
                current.entry = entry;
                if (current.tool !== "paint")
                    chooseTool("add");
                showSlots(false);
            });
            return button;
        });
        const free = Array.from({ length: 255 - filled.length }, (_, i) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "free";
            button.title = "Add a material";
            if (i === 0) {
                button.textContent = "+";
                button.setAttribute("aria-label", "Add a material");
            }
            else {
                button.tabIndex = -1; // they all do the same
                button.setAttribute("aria-hidden", "true");
            }
            button.addEventListener("click", () => {
                current.addMaterial();
                if (current.tool !== "paint")
                    chooseTool("add");
                refresh();
                showSlots(true);
            });
            return button;
        });
        const place = grid.scrollTop;
        grid.replaceChildren(...filled, ...free);
        grid.scrollTop = place;
        const chosen = grid.querySelector('[aria-checked="true"]');
        if (scroll && chosen) {
            const top = chosen.offsetTop - grid.offsetTop;
            if (top < grid.scrollTop || top + chosen.offsetHeight > grid.scrollTop + grid.clientHeight)
                grid.scrollTop = top - (grid.clientHeight - chosen.offsetHeight) / 2;
        }
        let uses = 0;
        for (const entry of current.volume.voxels)
            uses += Number(entry === current.entry);
        const voxels = uses === 0 ? "No voxel uses" : uses === 1 ? "1 voxel uses" : `${number(uses)} voxels use`;
        element("slotStatus").textContent = `${filled.length} of 255 slots filled. ${voxels} this one.`;
        element("removeMaterial").disabled = uses > 0 || filled.length < 2;
        showMaterial();
    };
    /** Makes the controls match the current material. */
    const showMaterial = () => {
        const material = editor.materialOf(editor.entry);
        const { colour, metal, glow } = material;
        const kind = kindOf(material);
        const chosen = document.querySelector('#slots [aria-checked="true"]');
        if (chosen)
            drawSlot(chosen, material);
        input("colour").value = `#${colour.map(value => value.toString(16).padStart(2, "0")).join("")}`;
        document.querySelector(`#materials [value="${kind}"]`).checked = true;
        element("strengthLabel").hidden = kind === "matte";
        element("strengthName").textContent = kind === "glow" ? "Strength" : "Polish";
        if (kind !== "matte")
            input("strength").value = String(kind === "glow" ? Math.log10(glow) / 2 : (Math.log10(metal) - 0.7) / 3);
    };
    /** Changes the current material as the controls say. */
    const readMaterial = (event) => {
        const current = editor;
        const material = current.materialOf(current.entry);
        const kind = document.querySelector("#materials :checked").value;
        const changed = event.target.id;
        const strength = Number(input("strength").value);
        current.changeMaterial(changed === "colour" ? {
            ...material,
            colour: [1, 3, 5].map(i => parseInt(input("colour").value.slice(i, i + 2), 16)),
        } : {
            colour: material.colour,
            metal: kind === "metal" ? 10 ** (0.7 + 3 * strength) : 0, // from 5 to 5,000
            glow: kind === "glow" ? 10 ** (2 * strength) : 0, // from 1 to 100
        });
        refresh();
        showMaterial();
    };
    const chooseTool = (tool) => {
        document.querySelector(`#tools [value="${tool}"]`).checked = true;
        editor.tool = tool;
        document.body.classList.toggle("editing", mode === "edit" && tool !== "look");
        outline(undefined);
    };
    /** Sends the changes to the GPU, and starts the picture again. */
    const refresh = () => {
        if (editor.materialsChanged)
            renderer.updateMaterials();
        const changes = editor.takeChanges();
        if (changes.length > 0) {
            renderer.updateVoxels(changes.map(change => change.voxel));
            changed = true;
        }
        element("undo").disabled = !editor.canUndo;
        element("redo").disabled = !editor.canRedo;
    };
    const makeRoom = () => {
        const move = editor.makeRoom();
        if (!move)
            return;
        camera.target = add(camera.target, move);
        renderer.setVolume(editor.volume);
        changed = true;
    };
    const startEditing = () => {
        makeRoom();
        chooseTool(document.querySelector("#tools :checked").value);
        showSlots(true);
        refresh();
    };
    const setMode = (next) => {
        if (!editor)
            return;
        if (mode === "edit")
            editor.endMaterial();
        mode = next;
        showPanels();
        if (mode === "edit")
            startEditing();
        else {
            editor.tool = "look";
            document.body.classList.remove("editing");
            outline(undefined);
        }
    };
    for (const id of ["edit", "render"])
        element(`${id}Button`).addEventListener("click", () => setMode(mode === id ? "view" : id));
    element("tools").addEventListener("change", event => chooseTool(event.target.value));
    element("materials").addEventListener("input", readMaterial);
    element("materials").addEventListener("change", () => {
        editor.endMaterial();
        refresh();
        showSlots(true);
    });
    element("removeMaterial").addEventListener("click", () => {
        editor.removeMaterial();
        refresh();
        showSlots(true);
    });
    const travel = (step) => {
        if (!editor)
            return;
        editor[step]();
        refresh();
        makeRoom();
        showSlots(true);
    };
    element("undo").addEventListener("click", () => travel("undo"));
    element("redo").addEventListener("click", () => travel("redo"));
    document.addEventListener("keydown", event => {
        if (mode !== "edit" || !(event.ctrlKey || event.metaKey) || event.altKey)
            return;
        const key = event.key.toLowerCase();
        if (key !== "z" && key !== "y")
            return;
        event.preventDefault();
        travel(key === "y" || event.shiftKey ? "redo" : "undo");
    });
    const draw = (x, y) => {
        const target = aim(x, y);
        if (!target)
            return false;
        editor.apply(target.voxel);
        refresh();
        return true;
    };
    const finish = () => {
        const current = editor;
        current.end();
        refresh();
        makeRoom();
        if (current.tool === "pick")
            chooseTool("paint");
        showSlots(true);
    };
    controlCamera(canvas, camera, () => {
        outline(undefined);
        lastMove = performance.now();
        restart();
    }, (x, y) => {
        const direction = camera.direction(x, y, aspect());
        const hit = editor?.volume.trace(camera.eye, direction);
        if (!hit)
            return;
        // The lens focuses on a plane, so only the distance along the view direction counts.
        const forward = camera.forward;
        camera.focalDistance = hit.distance * (direction[0] * forward[0] + direction[1] * forward[1] + direction[2] * forward[2]);
        restart();
    }, {
        get active() { return mode === "edit" && editor?.tool !== "look"; },
        begin(x, y) {
            if (!this.active || !aim(x, y))
                return false;
            editor.begin();
            return draw(x, y);
        },
        draw,
        end: finish,
        cancel() {
            editor.cancel();
            refresh();
        },
        hover(position) { outline(position && this.active ? aim(...position) : undefined); },
    });
    element("saveModel").addEventListener("click", () => {
        if (!editor)
            return;
        try {
            const name = menu("scene").selectedOptions[0].text.trim().replace(/\.(vox|obj)$/i, "").toLowerCase();
            download(new Blob([writeVox(editor.volume)], { type: "application/octet-stream" }), `${name}.vox`);
        }
        catch (error) {
            showError(error);
        }
    });
    let saving = false;
    element("save").addEventListener("click", () => { saving = true; });
    let visible = true;
    new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(canvas);
    new ResizeObserver(() => {
        const scale = Math.min(devicePixelRatio, 2);
        canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
        canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
        changed = true;
    }).observe(canvas);
    const wanted = (id, fallback) => {
        const name = parameters.get(id) ?? fallback;
        return [...menu(id).options].some(option => option.value === name && name !== "open") ? name : fallback;
    };
    await Promise.all([useScene(wanted("scene", "autumn")), useLight(wanted("light", "quarry"))]);
    if (!editor)
        return;
    for (const name of ["edit", "render"])
        if (parameters.get(name) === "1")
            setMode(name);
    if (parameters.has("zoom"))
        camera.zoom(1 / Number(parameters.get("zoom")));
    restart();
    Object.assign(window, { demo: { renderer, camera, restart, get editor() { return editor; } } }); // for the tests and the figures
    let sampleTime = 5; // milliseconds for one sample of the whole canvas, measured below
    let busy = false;
    const frame = () => {
        requestAnimationFrame(frame);
        if (!visible || busy)
            return;
        const limit = Number(parameters.get("samples") ?? maxSamples);
        const moving = performance.now() - lastMove < movingDelay;
        // While the camera moves, a slow GPU draws fewer and larger pixels.
        const coarseness = moving ? Math.min(4, Math.ceil(Math.sqrt(sampleTime / movingFrameTime))) : 1;
        const width = Math.ceil(canvas.width / coarseness);
        const height = Math.ceil(canvas.height / coarseness);
        const resized = width !== renderer.width || height !== renderer.height;
        const tracing = resized || renderer.samples < limit;
        if (!tracing && !changed && !saving)
            return;
        if (tracing) {
            const count = Math.max(1, Math.min(16, Math.floor(stillFrameTime * coarseness ** 2 / sampleTime), limit - (resized ? 0 : renderer.samples)));
            const begin = performance.now();
            busy = true;
            renderer.trace(camera, settings, width, height, count);
            device.queue.onSubmittedWorkDone().then(() => {
                busy = false;
                const measured = (performance.now() - begin) * coarseness ** 2 / count;
                sampleTime += 0.2 * (measured - sampleTime);
            });
        }
        renderer.show(context.getCurrentTexture(), camera, settings);
        changed = false;
        if (performance.now() > keepStatusUntil)
            status.textContent = `${number(renderer.samples)} of ${number(limit)} samples, ${sampleTime.toFixed(1)} ms each`;
        if (saving) {
            saving = false;
            canvas.toBlob(blob => {
                if (blob)
                    download(blob, "voxeltoy.png");
            });
        }
    };
    requestAnimationFrame(frame);
}
start().catch((error) => {
    showError(error);
    document.body.classList.add("failed");
});
