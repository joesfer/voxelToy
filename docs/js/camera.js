import { add, dot, length, normalize, scale, subtract } from "./vector.js";
const focalLength = 50;
const filmSize = 36; // the longest side, in millimetres like the focal length
/** A camera that turns around a point. */
export class Camera {
    target = [0, 0, 0];
    distance = 100;
    yaw = 0.6;
    pitch = 0.35;
    /** The lens. With a radius of 0 everything is sharp. */
    lensRadius = 0;
    focalDistance = 100;
    get forward() {
        return [-Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch)];
    }
    get eye() {
        return subtract(this.target, scale(this.forward, this.distance));
    }
    view(aspect) {
        const half = filmSize / 2 / focalLength;
        const right = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
        const forward = this.forward;
        const up = [forward[1] * right[2], forward[2] * right[0] - forward[0] * right[2], -forward[1] * right[0]];
        return { eye: this.eye, forward, right: scale(right, half * Math.min(1, aspect)), up: scale(up, -half * Math.min(1, 1 / aspect)) };
    }
    /** The direction through a point of the picture. The centre is (0, 0), and the top right corner (1, 1). */
    direction(x, y, aspect) {
        const { forward, right, up } = this.view(aspect);
        return normalize(add(forward, add(scale(right, x), scale(up, y))));
    }
    /** The opposite of direction: where a point falls on the picture. Undefined if it's behind the camera. */
    project(point, aspect) {
        const { eye, forward, right, up } = this.view(aspect);
        const offset = subtract(point, eye);
        const depth = dot(offset, forward);
        return depth > 0 ? [dot(offset, right) / dot(right, right) / depth, dot(offset, up) / dot(up, up) / depth] : undefined;
    }
    /** Looks at a box from the nearest place where all of it can be seen. */
    frame(size, aspect) {
        const margin = 1.12;
        const view = this.view(aspect);
        const [halfWidth, halfHeight] = [length(view.right), length(view.up)];
        this.target = scale(size, 0.5);
        this.distance = 0;
        for (let corner = 0; corner < 8; corner++) {
            const offset = size.map((side, axis) => (corner >> axis & 1 ? 0.5 : -0.5) * side);
            const across = Math.max(Math.abs(dot(offset, view.right)) / halfWidth ** 2, Math.abs(dot(offset, view.up)) / halfHeight ** 2);
            this.distance = Math.max(this.distance, margin * across - dot(offset, view.forward));
        }
        this.focalDistance = this.distance;
    }
    turn(yaw, pitch) {
        this.yaw += yaw;
        this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + pitch));
    }
    /** Turns the head instead of moving around the target. */
    look(yaw, pitch) {
        const eye = this.eye;
        this.turn(yaw, pitch);
        this.target = add(eye, scale(this.forward, this.distance));
    }
    /** Moves the camera and its target. The distances are a fraction of the distance between the two. */
    move(right, up, forward) {
        const view = this.view(1);
        const step = add(scale(normalize(view.right), right), add(scale(normalize(view.up), up), scale(view.forward, forward)));
        this.target = add(this.target, scale(step, this.distance));
    }
    zoom(factor) {
        this.distance = Math.max(2, Math.min(5000, this.distance * factor));
    }
}
