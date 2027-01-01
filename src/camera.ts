import { add, dot, length, normalize, scale, subtract, type Vector } from "./vector.ts";

const focalLength = 50;
const filmSize = 36; // the longest side, in millimetres like the focal length

export interface View {
	eye: Vector;
	/** From the centre of the picture to its right and top edges, at a distance of 1. */
	right: Vector;
	up: Vector;
	forward: Vector;
}

/** A camera that turns around a point. */
export class Camera {
	target: Vector = [0, 0, 0];
	distance = 100;
	yaw = 0.6;
	pitch = 0.35;
	/** The lens. With a radius of 0 everything is sharp. */
	lensRadius = 0;
	focalDistance = 100;

	get forward(): Vector {
		return [-Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch)];
	}

	get eye(): Vector {
		return subtract(this.target, scale(this.forward, this.distance));
	}

	view(aspect: number): View {
		const half = filmSize / 2 / focalLength;
		const right: Vector = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
		const forward = this.forward;
		const up: Vector = [forward[1] * right[2], forward[2] * right[0] - forward[0] * right[2], -forward[1] * right[0]];
		return { eye: this.eye, forward, right: scale(right, half * Math.min(1, aspect)), up: scale(up, -half * Math.min(1, 1 / aspect)) };
	}

	/** The direction through a point of the picture. The centre is (0, 0), and the top right corner (1, 1). */
	direction(x: number, y: number, aspect: number): Vector {
		const { forward, right, up } = this.view(aspect);
		return normalize(add(forward, add(scale(right, x), scale(up, y))));
	}

	/** The opposite of direction: where a point falls on the picture. Undefined if it's behind the camera. */
	project(point: Vector, aspect: number): [x: number, y: number] | undefined {
		const { eye, forward, right, up } = this.view(aspect);
		const offset = subtract(point, eye);
		const depth = dot(offset, forward);
		return depth > 0 ? [dot(offset, right) / dot(right, right) / depth, dot(offset, up) / dot(up, up) / depth] : undefined;
	}

	/** Looks at a box from the nearest place where all of it can be seen. */
	frame(size: Vector, aspect: number): void {
		const margin = 1.12;
		const view = this.view(aspect);
		const [halfWidth, halfHeight] = [length(view.right), length(view.up)];
		this.target = scale(size, 0.5);
		this.distance = 0;
		for (let corner = 0; corner < 8; corner++) {
			const offset = size.map((side, axis) => (corner >> axis & 1 ? 0.5 : -0.5) * side) as [number, number, number];
			const across = Math.max(Math.abs(dot(offset, view.right)) / halfWidth ** 2, Math.abs(dot(offset, view.up)) / halfHeight ** 2);
			this.distance = Math.max(this.distance, margin * across - dot(offset, view.forward));
		}
		this.focalDistance = this.distance;
	}

	turn(yaw: number, pitch: number): void {
		this.yaw += yaw;
		this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + pitch));
	}

	/** Turns the head instead of moving around the target. */
	look(yaw: number, pitch: number): void {
		const eye = this.eye;
		this.turn(yaw, pitch);
		this.target = add(eye, scale(this.forward, this.distance));
	}

	/** Moves the camera and its target. The distances are a fraction of the distance between the two. */
	move(right: number, up: number, forward: number): void {
		const view = this.view(1);
		const step = add(scale(normalize(view.right), right), add(scale(normalize(view.up), up), scale(view.forward, forward)));
		this.target = add(this.target, scale(step, this.distance));
	}

	zoom(factor: number): void {
		this.distance = Math.max(2, Math.min(5000, this.distance * factor));
	}
}
