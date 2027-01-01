/** Lets the pointer and the keyboard move the camera. */
export function controlCamera(canvas, camera, onMove, onTap, brush) {
    const pointers = new Map();
    const tapDistance = 6;
    const pinchDelay = 250; // milliseconds
    const brushStep = 3; // pixels
    let travelled = 0;
    let drawingSince;
    let last = [0, 0];
    const positionOf = (event) => {
        const box = canvas.getBoundingClientRect();
        return [2 * (event.clientX - box.left) / box.width - 1, 1 - 2 * (event.clientY - box.top) / box.height];
    };
    /** The middle of the pointers, and how far apart they are. */
    const gesture = () => {
        const points = [...pointers.values()];
        const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
        const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
        return { x, y, spread: points.length > 1 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0 };
    };
    canvas.addEventListener("pointerdown", event => {
        canvas.setPointerCapture(event.pointerId);
        if (pointers.size === 0)
            travelled = 0;
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        brush.hover(undefined);
        if (drawingSince !== undefined) {
            // A second finger. If it comes right after the first one, they were meant for the camera.
            if (performance.now() - drawingSince < pinchDelay)
                brush.cancel();
            else
                brush.end();
            drawingSince = undefined;
            travelled = tapDistance;
        }
        else if (pointers.size === 1 && event.button === 0 && !event.shiftKey && brush.begin(...positionOf(event))) {
            drawingSince = performance.now();
            last = [event.clientX, event.clientY];
        }
    });
    canvas.addEventListener("pointerleave", () => brush.hover(undefined));
    canvas.addEventListener("pointermove", event => {
        if (pointers.size === 0 && event.pointerType === "mouse")
            brush.hover(positionOf(event));
        if (!pointers.has(event.pointerId))
            return;
        if (drawingSince !== undefined) {
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            // A fast pointer jumps over voxels, so fill in the way.
            const [dx, dy] = [event.clientX - last[0], event.clientY - last[1]];
            const box = canvas.getBoundingClientRect();
            const [x, y] = positionOf(event);
            for (let steps = Math.ceil(Math.hypot(dx, dy) / brushStep), i = 1; i <= steps; i++) {
                const left = 1 - i / steps;
                brush.draw(x - left * 2 * dx / box.width, y + left * 2 * dy / box.height);
            }
            last = [event.clientX, event.clientY];
            return;
        }
        const before = gesture();
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const after = gesture();
        const [dx, dy] = [after.x - before.x, after.y - before.y];
        travelled += Math.hypot(dx, dy) + Math.abs(after.spread - before.spread);
        if (travelled < tapDistance)
            return;
        if (pointers.size > 1 || (event.buttons & ~1) !== 0) {
            if (before.spread > 0 && after.spread > 0)
                camera.zoom(before.spread / after.spread);
            if (brush.active)
                camera.turn(-dx * 0.008, dy * 0.008);
            else
                camera.move(-dx * 0.72 / canvas.clientWidth, dy * 0.72 / canvas.clientWidth, 0);
        }
        else if (event.shiftKey) {
            camera.look(-dx * 0.003, dy * 0.003);
        }
        else {
            camera.turn(-dx * 0.008, dy * 0.008);
        }
        onMove();
    });
    const release = (event) => {
        if (drawingSince !== undefined && pointers.delete(event.pointerId)) {
            drawingSince = undefined;
            if (event.type === "pointerup")
                brush.end();
            else
                brush.cancel();
            return;
        }
        if (!pointers.delete(event.pointerId) || pointers.size > 0 || travelled >= tapDistance || event.type !== "pointerup")
            return;
        onTap(...positionOf(event));
    };
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("contextmenu", event => event.preventDefault());
    // The wheel scrolls the page until the canvas is clicked.
    canvas.addEventListener("wheel", event => {
        if (document.activeElement !== canvas && !event.ctrlKey)
            return;
        event.preventDefault();
        camera.zoom(Math.exp(event.deltaY * (event.ctrlKey ? 0.01 : 0.001)));
        onMove();
    }, { passive: false });
    const keys = {
        arrowleft: () => camera.turn(0.08, 0),
        arrowright: () => camera.turn(-0.08, 0),
        arrowup: () => camera.turn(0, 0.08),
        arrowdown: () => camera.turn(0, -0.08),
        w: () => camera.move(0, 0, 0.04),
        s: () => camera.move(0, 0, -0.04),
        a: () => camera.move(-0.04, 0, 0),
        d: () => camera.move(0.04, 0, 0),
        "+": () => camera.zoom(0.9),
        "-": () => camera.zoom(1.1),
    };
    canvas.addEventListener("keydown", event => {
        const action = keys[event.key.toLowerCase()];
        if (!action || event.ctrlKey || event.metaKey || event.altKey)
            return;
        event.preventDefault();
        action();
        onMove();
    });
}
