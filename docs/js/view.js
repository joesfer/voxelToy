/** Lets the pointer and the keyboard move the camera. */
export function controlCamera(canvas, camera, onMove, onTap) {
    const pointers = new Map();
    const tapDistance = 6;
    let travelled = 0;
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
    });
    canvas.addEventListener("pointermove", event => {
        if (!pointers.has(event.pointerId))
            return;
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
        if (!pointers.delete(event.pointerId) || pointers.size > 0 || travelled >= tapDistance || event.type !== "pointerup")
            return;
        const box = canvas.getBoundingClientRect();
        onTap(2 * (event.clientX - box.left) / box.width - 1, 1 - 2 * (event.clientY - box.top) / box.height);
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
