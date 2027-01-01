import { Camera } from "./camera.js";
import { Editor } from "./editor.js";
import { gradientSky, parseHdr } from "./environment.js";
import { Renderer } from "./renderer.js";
import { spheres } from "./spheres.js";
import { controlCamera } from "./view.js";
import { parseVox, writeVox } from "./vox.js";
import { add } from "./vector.js";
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
async function loadScene(name) {
    if (name === "spheres")
        return spheres(128, 90);
    const volume = parseVox(await load(`models/${name}.vox`));
    for (const [colour, glow] of glows[name] ?? [])
        volume.glow[colour] = glow;
    return volume;
}
async function loadLight(name) {
    if (name === "night")
        return gradientSky([0.01, 0.015, 0.03], [0.004, 0.005, 0.008]);
    return name === "sky" ? gradientSky([1.2, 1.47, 1.58], [0.3, 0.25, 0.2]) : parseHdr(await load(`lights/${name}.hdr`));
}
/** A menu whose last option opens a file. */
function fileMenu(id, extension, load, parse, use) {
    const select = menu(id);
    let current = select.value;
    let request = 0;
    const attempt = async (name, work) => {
        const turn = ++request;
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
        file.value = "";
        file.onchange = () => {
            const chosen = file.files?.[0];
            if (!chosen)
                return;
            attempt("file", async () => {
                const item = parse(await chosen.arrayBuffer());
                const option = select.querySelector('[value="file"]') ?? new Option("", "file");
                option.textContent = chosen.name;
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
    for (const id of ["surface", "sampling", "rotation", "exposure", "bounces", "blur"]) {
        const value = parameters.get(id);
        if (value !== null)
            element(id).value = value;
    }
    for (const id of ["edges", "ground"])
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
    element("settings").addEventListener("input", event => {
        if (event.target.id === "exposure")
            readSettings(); // the samples are still good
        else
            restart();
    });
    element("settings").addEventListener("submit", event => event.preventDefault());
    const useScene = fileMenu("scene", ".vox", loadScene, parseVox, loaded => {
        editor = new Editor(loaded);
        allColours = Array.from({ length: 255 }, (_, i) => editor.materialOf(i + 1).colour);
        renderer.setVolume(loaded);
        camera.frame(loaded.size, aspect());
        restart();
        if (editing)
            startEditing();
    });
    const useLight = fileMenu("light", ".hdr", loadLight, parseHdr, loaded => {
        renderer.setEnvironment(loaded);
        changed = true;
    });
    let editing = false;
    const polygon = document.querySelector("#outline polygon");
    const aim = (x, y) => editor?.aim(camera.eye, camera.direction(x, y, aspect()));
    /** Draws the face that the tool would act on. */
    const outline = (target) => {
        const corners = target ? faceCorners(target.face.voxel, target.face.normal).map(corner => camera.project(corner, aspect())) : [];
        const points = corners.every(corner => corner !== undefined) ? corners : [];
        polygon.setAttribute("points", points.map(([x, y]) => `${(x + 1) / 2 * canvas.clientWidth},${(1 - y) / 2 * canvas.clientHeight}`).join(" "));
    };
    let allColours = []; // the palette as it was loaded, since new materials take entries from it
    const showColours = () => {
        const { volume, material } = editor;
        const counts = new Uint32Array(256);
        for (const entry of volume.voxels)
            counts[entry]++;
        const used = [...counts.keys()].filter(entry => entry > 0 && counts[entry] > 0).sort((a, b) => counts[b] - counts[a]).map(entry => editor.materialOf(entry).colour);
        const shown = new Map((input("allColours").checked ? [...allColours, ...used] : [material.colour, ...used]).map(colour => [colour.join(", "), colour]));
        element("colours").replaceChildren(...[...shown].map(([name, colour]) => {
            const button = document.createElement("button");
            button.type = "button";
            button.style.background = `rgb(${name})`;
            button.setAttribute("role", "radio");
            button.setAttribute("aria-label", `Colour ${name}`);
            button.dataset.colour = name;
            button.addEventListener("click", () => {
                editor.material = { ...editor.material, colour };
                if (editor.tool !== "paint")
                    chooseTool("add");
                showMaterial();
            });
            return button;
        }));
        showMaterial();
    };
    /** Makes the controls match the current material. */
    const showMaterial = () => {
        const { colour, metal, glow } = editor.material;
        for (const button of element("colours").children)
            button.setAttribute("aria-checked", String(button.dataset.colour === colour.join(", ")));
        const kind = glow > 0 ? "glow" : metal > 0 ? "metal" : "matte";
        document.querySelector(`#materials [value="${kind}"]`).checked = true;
        element("strengthLabel").hidden = kind === "matte";
        element("strengthName").textContent = kind === "glow" ? "Strength" : "Polish";
        if (kind !== "matte")
            input("strength").value = String(kind === "glow" ? Math.log10(glow) / 2 : (Math.log10(metal) - 0.7) / 3);
    };
    /** Reads the material from the controls. */
    const readMaterial = () => {
        const kind = document.querySelector("#materials :checked").value;
        const strength = Number(input("strength").value);
        editor.material = {
            colour: editor.material.colour,
            metal: kind === "metal" ? 10 ** (0.7 + 3 * strength) : 0, // from 5 to 5,000
            glow: kind === "glow" ? 10 ** (2 * strength) : 0, // from 1 to 100
        };
        if (editor.tool !== "paint")
            chooseTool("add");
        showMaterial();
    };
    const chooseTool = (tool) => {
        document.querySelector(`#tools [value="${tool}"]`).checked = true;
        editor.tool = tool;
        document.body.classList.toggle("editing", editing && tool !== "look");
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
        showColours();
        refresh();
    };
    const setEditing = (on) => {
        if (!editor)
            return;
        editing = on;
        element("editor").hidden = !on;
        element("edit").setAttribute("aria-expanded", String(on));
        if (on)
            startEditing();
        else {
            editor.tool = "look";
            document.body.classList.remove("editing");
            outline(undefined);
        }
    };
    element("edit").addEventListener("click", () => setEditing(!editing));
    element("editor").addEventListener("submit", event => event.preventDefault());
    element("tools").addEventListener("change", event => chooseTool(event.target.value));
    element("allColours").addEventListener("change", showColours);
    element("materials").addEventListener("change", readMaterial);
    element("strength").addEventListener("input", readMaterial);
    const travel = (step) => {
        if (!editor)
            return;
        editor[step]();
        refresh();
        makeRoom();
    };
    element("undo").addEventListener("click", () => travel("undo"));
    element("redo").addEventListener("click", () => travel("redo"));
    document.addEventListener("keydown", event => {
        if (!editing || !(event.ctrlKey || event.metaKey) || event.altKey)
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
        if (current.tool === "pick") {
            chooseTool("paint");
            showColours();
        }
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
        get active() { return editing && editor?.tool !== "look"; },
        begin(x, y) {
            if (!this.active || !aim(x, y))
                return false;
            try {
                editor.begin();
            }
            catch (error) {
                showError(error);
                return false;
            }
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
            const name = menu("scene").selectedOptions[0].text.trim().replace(/\.vox$/i, "").toLowerCase();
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
    if (parameters.get("edit") === "1")
        setEditing(true);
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
