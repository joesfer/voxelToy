import { blockSize } from "./volume.ts";

/** The settings of a frame. The renderer fills them in this same order. */
export const settingsShader = /* wgsl */ `
struct Settings {
  eye: vec3f,
  lensRadius: f32,
  forward: vec3f,
  focalDistance: f32,
  right: vec3f,
  metalExponent: f32, // for all the voxels: 0 makes them matte, and below 0 each has its own
  up: vec3f,
  edges: f32,         // how dark the edges of the voxels are drawn, from 0 to 1
  gridSize: vec3i,
  bounces: i32,
  blockCounts: vec3i,
  sampleIndex: u32,
  pictureSize: vec2u,
  tableSize: vec2i,
  lightRotation: f32, // in turns
  strategy: u32,      // 0: sample the light and the surface, 1: only the light, 2: only the surface
  ground: u32,
  exposure: f32,
  faceCount: i32,     // how many faces glow
}
@group(0) @binding(0) var<uniform> settings: Settings;
`;

/** Finds the first voxel along a ray. */
export const traversalShader = /* wgsl */ `
@group(0) @binding(1) var<storage, read> voxels: array<u32>; // four voxels in each value
@group(0) @binding(2) var<storage, read> blocks: array<u32>;

struct Hit {
  distance: f32,      // negative if there is nothing along the ray
  normal: vec3f,
  material: u32,
}

fn voxelAt(voxel: vec3i) -> u32 {
  let index = voxel.x + settings.gridSize.x * (voxel.y + settings.gridSize.y * voxel.z);
  return (voxels[index >> 2] >> (8 * u32(index & 3))) & 0xff;
}

fn blockIsEmpty(block: vec3i) -> bool {
  return blocks[block.x + settings.blockCounts.x * (block.y + settings.blockCounts.y * block.z)] == 0;
}

fn trace(origin: vec3f, rayDirection: vec3f) -> Hit {
  // A direction of exactly 0 along an axis would divide by zero.
  let direction = select(rayDirection, vec3f(1e-6), abs(rayDirection) < vec3f(1e-6));
  let inverse = 1 / direction;
  let step = vec3i(sign(direction));
  let forwards = vec3f(max(step, vec3i(0)));

  var hit = Hit(-1, vec3f(0), 0);
  if (settings.ground != 0 && direction.y < 0 && origin.y > 0) {
    hit = Hit(-origin.y * inverse.y, vec3f(0, 1, 0), 0);
  }

  let toStart = -origin * inverse;
  let toEnd = (vec3f(settings.gridSize) - origin) * inverse;
  let near = min(toStart, toEnd);
  let far = max(toStart, toEnd);
  var distance = max(0, max(near.x, max(near.y, near.z)));
  if (distance >= min(far.x, min(far.y, far.z))) { return hit; }

  var axis = vec3f(0);
  if (distance > 0) { axis = oneAxis(near == vec3f(distance)); }
  var voxel = clamp(vec3i(floor(origin + distance * direction)), vec3i(0), settings.gridSize - 1);

  loop {
    if (any(voxel < vec3i(0)) || any(voxel >= settings.gridSize)) { return hit; }

    let block = voxel / ${blockSize};
    if (blockIsEmpty(block)) {
      // Jump to the first voxel after the block.
      let first = block * ${blockSize};
      let last = first + ${blockSize - 1};
      let exits = (vec3f(first) + forwards * ${blockSize} - origin) * inverse;
      distance = min(exits.x, min(exits.y, exits.z));
      axis = oneAxis(exits == vec3f(distance));
      let inside = clamp(vec3i(floor(origin + distance * direction)), first, last);
      voxel = select(inside, select(first - 1, last + 1, step > vec3i(0)), axis > vec3f(0));
      continue;
    }

    // Walk through the block, one voxel at a time.
    var next = (vec3f(voxel) + forwards - origin) * inverse;
    loop {
      let material = voxelAt(voxel);
      if (material != 0) { return Hit(distance, -axis * vec3f(step), material); }
      distance = min(next.x, min(next.y, next.z));
      axis = oneAxis(next == vec3f(distance));
      voxel += vec3i(axis) * step;
      next += axis * abs(inverse);
      if (any(voxel < vec3i(0)) || any(voxel >= settings.gridSize) || any(voxel / ${blockSize} != block)) { break; }
    }
  }
}

// The ray can leave through an edge, but it moves along one axis at a time.
fn oneAxis(candidates: vec3<bool>) -> vec3f {
  if (candidates.x) { return vec3f(1, 0, 0); }
  if (candidates.y) { return vec3f(0, 1, 0); }
  return vec3f(0, 0, 1);
}
`;

const environmentShader = /* wgsl */ `
@group(0) @binding(3) var environmentPicture: texture_2d<f32>;
@group(0) @binding(4) var<storage, read> lightTable: array<f32>; // see environment.ts

fn directionToPicture(direction: vec3f) -> vec2f {
  let turns = atan2(direction.z, direction.x) / (2 * pi) + 0.5 - settings.lightRotation;
  return vec2f(fract(turns), acos(clamp(direction.y, -1, 1)) / pi);
}

fn pictureToDirection(position: vec2f) -> vec3f {
  let around = (position.x - 0.5 + settings.lightRotation) * 2 * pi;
  let down = position.y * pi;
  return vec3f(sin(down) * cos(around), cos(down), sin(down) * sin(around));
}

/** The light from the pixel in this direction. */
fn environmentRadiance(direction: vec3f) -> vec3f {
  let size = vec2i(textureDimensions(environmentPicture));
  let pixel = min(vec2i(directionToPicture(direction) * vec2f(size)), size - 1);
  return textureLoad(environmentPicture, pixel, 0).rgb;
}

/** The same, with smooth pixels, to look at it directly. */
fn backgroundRadiance(direction: vec3f) -> vec3f {
  let size = vec2i(textureDimensions(environmentPicture));
  let position = directionToPicture(direction) * vec2f(size) - 0.5;
  let first = vec2i(floor(position));
  var radiance = vec3f(0);
  for (var i = 0; i < 4; i++) {
    let offset = vec2i(i & 1, i >> 1);
    let pixel = first + offset;
    let weight = 1 - abs(vec2f(pixel) - position);
    radiance += weight.x * weight.y * textureLoad(environmentPicture, vec2i((pixel.x + size.x) % size.x, clamp(pixel.y, 0, size.y - 1)), 0).rgb;
  }
  return radiance;
}

/** Finds the interval of a cumulative distribution where a number between 0 and 1 falls. */
fn search(start: i32, count: i32, value: f32) -> i32 {
  var low = 0;
  var high = count;
  while (high - low > 1) {
    let middle = (low + high) / 2;
    if (lightTable[start + middle] <= value) { low = middle; } else { high = middle; }
  }
  return low;
}

fn rowStart(row: i32) -> i32 { return settings.tableSize.y + 1 + row * (settings.tableSize.x + 1); }

struct LightSample {
  direction: vec3f,
  radiance: vec3f,
  pdf: f32, // the probability density of picking this direction, per unit of solid angle
}

/** Picks a direction, more often where more light comes from. */
fn sampleEnvironment(random: vec2f) -> LightSample {
  let row = search(0, settings.tableSize.y, random.y);
  let column = search(rowStart(row), settings.tableSize.x, random.x);
  let start = vec2f(lightTable[rowStart(row) + column], lightTable[row]);
  let end = vec2f(lightTable[rowStart(row) + column + 1], lightTable[row + 1]);
  let position = (vec2f(vec2i(column, row)) + clamp((random - start) / max(end - start, vec2f(1e-9)), vec2f(0), vec2f(1))) / vec2f(settings.tableSize);
  // The pixel is known here. Finding it again from the direction could give the one next to it,
  // because of the rounding, and next to the sun that is a large error.
  return LightSample(pictureToDirection(position), textureLoad(environmentPicture, vec2i(column, row), 0).rgb, cellPdf(vec2i(column, row), sin(position.y * pi)));
}

/** The density of the function above for a given direction. */
fn environmentPdf(direction: vec3f) -> f32 {
  let cell = min(vec2i(directionToPicture(direction) * vec2f(settings.tableSize)), settings.tableSize - 1);
  return cellPdf(cell, sqrt(max(0, 1 - direction.y * direction.y)));
}

fn cellPdf(cell: vec2i, sine: f32) -> f32 {
  let start = rowStart(cell.y) + cell.x;
  let chance = (lightTable[start + 1] - lightTable[start]) * (lightTable[cell.y + 1] - lightTable[cell.y]);
  return chance * f32(settings.tableSize.x * settings.tableSize.y) / max(2 * pi * pi * sine, 1e-6);
}
`;

const surfaceShader = /* wgsl */ `
@group(0) @binding(5) var<uniform> colours: array<vec4f, 256>; // and the exponent of the metals

struct Surface {
  normal: vec3f,
  colour: vec3f,
  exponent: f32, // 0 for matte surfaces. The higher it is, the more polished the metal.
}

struct Reflection {
  colour: vec3f, // the fraction of the light that is reflected, including the cosine
  pdf: f32,      // the density of sampleSurface for this direction, per unit of solid angle
}

/** Light going from one direction to the other. Both point away from the surface. */
fn reflected(surface: Surface, toEye: vec3f, toLight: vec3f) -> Reflection {
  let cosLight = dot(surface.normal, toLight);
  let cosEye = dot(surface.normal, toEye);
  if (cosLight <= 0 || cosEye <= 0) { return Reflection(vec3f(0), 0); }
  if (surface.exponent == 0) { return Reflection(surface.colour * cosLight / pi, cosLight / pi); }

  // Torrance-Sparrow: tiny mirrors, whose normals follow Blinn's distribution.
  let halfway = normalize(toEye + toLight);
  let cosHalfway = dot(surface.normal, halfway);
  let cosMirror = dot(toEye, halfway);
  let peak = pow(cosHalfway, surface.exponent);
  let mirrors = (surface.exponent + 2) / (2 * pi) * peak;
  let shadowing = min(1, 2 * cosHalfway * min(cosEye, cosLight) / cosMirror);
  let fresnel = surface.colour + (1 - surface.colour) * pow(1 - cosMirror, 5);
  return Reflection(
    fresnel * mirrors * shadowing / (4 * cosEye),
    (surface.exponent + 1) / (2 * pi) * peak / (4 * cosMirror));
}

/** Picks a direction for the light, more often the ones that reflect more. */
fn sampleSurface(surface: Surface, toEye: vec3f, random: vec2f) -> vec3f {
  let around = 2 * pi * random.y;
  if (surface.exponent == 0) {
    return aroundNormal(surface.normal, sqrt(1 - random.x), around);
  }
  let halfway = aroundNormal(surface.normal, pow(1 - random.x, 1 / (surface.exponent + 1)), around);
  return reflect(-toEye, halfway);
}

fn aroundNormal(normal: vec3f, cosine: f32, around: f32) -> vec3f {
  let tangent = normal.zxy; // perpendicular, because the faces of the voxels are axis-aligned
  let sine = sqrt(max(0, 1 - cosine * cosine));
  return cosine * normal + sine * (cos(around) * tangent + sin(around) * cross(normal, tangent));
}
`;

const glowShader = /* wgsl */ `
@group(0) @binding(7) var<uniform> glows: array<vec4f, 256>; // light, and the chance of picking one of its faces
@group(0) @binding(8) var<storage, read> faces: array<u32>; // see glow.ts
@group(0) @binding(9) var<storage, read> faceSums: array<f32>;

/** How many faces to compare at each bounce. Reading the list is cheap next to sending a ray. */
const faceCandidates = 8;

struct FaceSample {
  position: vec3f,
  normal: vec3f,
  material: u32,
}

/** Picks a point on a glowing face, more often on the brighter ones. */
fn sampleFace(random: vec3f) -> FaceSample {
  var low = 0;
  var high = settings.faceCount;
  while (high - low > 1) {
    let middle = (low + high) / 2;
    if (faceSums[middle] <= random.z) { low = middle; } else { high = middle; }
  }
  let face = faces[low];
  let index = i32(face >> 3);
  let voxel = vec3i(index, index / settings.gridSize.x, index / (settings.gridSize.x * settings.gridSize.y)) % settings.gridSize;
  let axis = (face >> 1) & 3;
  let side = f32(face & 1);
  var offset = vec3f(side);
  offset[(axis + 1) % 3] = random.x;
  offset[(axis + 2) % 3] = random.y;
  var normal = vec3f(0);
  normal[axis] = 2 * side - 1;
  return FaceSample(vec3f(voxel) + offset, normal, voxelAt(voxel));
}

/** The density of picking a point on a glowing face, per unit of solid angle as seen from a distance. A face has an area of 1. */
fn facePdf(material: u32, distance: f32, cosine: f32) -> f32 {
  return glows[material].w * distance * distance / max(cosine, 1e-6);
}
`;

/** Adds one sample to every pixel. */
export const pathTracerShader = /* wgsl */ `
const pi = 3.14159265;
${settingsShader}
${traversalShader}
${environmentShader}
${surfaceShader}
${glowShader}

@group(0) @binding(6) var<storage, read_write> sums: array<vec4f>;

var<private> randomState: u32;

/** A number from 0 up to, but not including, 1. This is the generator PCG-RXS-M-XS. */
fn random() -> f32 {
  randomState = randomState * 747796405 + 2891336453;
  let word = ((randomState >> ((randomState >> 28) + 4)) ^ randomState) * 277803737;
  return f32(((word >> 22) ^ word) >> 8) / 16777216;
}
fn random2() -> vec2f { let x = random(); return vec2f(x, random()); }

/** How much to trust a sample, when the same light could also have been found in another way. */
fn powerHeuristic(pdf: f32, otherPdf: f32) -> f32 {
  return pdf * pdf / max(pdf * pdf + otherPdf * otherPdf, 1e-20);
}

fn surfaceAt(hit: Hit, position: vec3f) -> Surface {
  var colour = colours[hit.material].rgb;
  if (settings.edges > 0 && hit.material != 0) {
    let toEdge = abs(fract(position) - 0.5) * (1 - abs(hit.normal));
    if (max(toEdge.x, max(toEdge.y, toEdge.z)) > 0.46) { colour *= 1 - settings.edges; }
  }
  var exponent = colours[hit.material].w;
  if (settings.metalExponent >= 0 && hit.material != 0) { exponent = settings.metalExponent; }
  return Surface(hit.normal, colour, exponent);
}

fn radianceAlong(firstOrigin: vec3f, firstDirection: vec3f) -> vec3f {
  var origin = firstOrigin;
  var direction = firstDirection;
  var radiance = vec3f(0);
  var throughput = vec3f(1); // what is left of the light after the bounces so far
  var surfacePdf = 0f;

  for (var bounce = 0; ; bounce++) {
    let hit = trace(origin, direction);
    if (hit.distance < 0) {
      // The ray found the light. Directly after a bounce, directLight could have found it too.
      if (bounce == 0) { return backgroundRadiance(direction); }
      var weight = 1f;
      if (settings.strategy == 0) { weight = powerHeuristic(surfacePdf, environmentPdf(direction)); }
      if (settings.strategy == 1) { weight = 0; }
      return radiance + weight * throughput * environmentRadiance(direction);
    }
    let position = origin + hit.distance * direction;
    let surface = surfaceAt(hit, position);
    let toEye = -direction;

    // The voxel may glow. Directly after a bounce, glowingLight could have found it too.
    let glow = glows[hit.material];
    if (glow.w > 0) {
      var weight = 1f;
      if (bounce > 0 && settings.strategy == 0) {
        weight = powerHeuristic(surfacePdf, f32(faceCandidates) * facePdf(hit.material, hit.distance, dot(toEye, hit.normal)));
      }
      if (bounce > 0 && settings.strategy == 1) { weight = 0; }
      radiance += weight * throughput * glow.rgb;
    }
    if (bounce == settings.bounces) { return radiance; }
    origin = position + 1e-3 * hit.normal; // so that the next ray doesn't hit the same voxel

    if (settings.strategy != 2) {
      radiance += throughput * directLight(surface, origin, toEye);
      if (settings.faceCount > 0) { radiance += throughput * glowingLight(surface, origin, toEye); }
    }

    direction = sampleSurface(surface, toEye, random2());
    let reflection = reflected(surface, toEye, direction);
    if (reflection.pdf <= 0) { return radiance; }
    throughput *= reflection.colour / reflection.pdf;
    surfacePdf = reflection.pdf;
  }
}

/** The light that gets to a point straight from the environment, estimated with one ray. */
fn directLight(surface: Surface, position: vec3f, toEye: vec3f) -> vec3f {
  let light = sampleEnvironment(random2());
  let reflection = reflected(surface, toEye, light.direction);
  if (reflection.pdf <= 0 || light.pdf <= 0 || trace(position, light.direction).distance >= 0) { return vec3f(0); }
  let weight = select(1, powerHeuristic(light.pdf, reflection.pdf), settings.strategy == 0);
  return weight * reflection.colour * light.radiance / light.pdf;
}

/**
 * The light that gets to a point straight from the glowing voxels. It compares several faces without looking for
 * obstacles, picks one in proportion to what it would add, and sends a ray only to that one.
 */
fn glowingLight(surface: Surface, position: vec3f, toEye: vec3f) -> vec3f {
  var total = 0f;
  var chosen = vec3f(0);
  var chosenValue = 0f;
  var chosenDirection = vec3f(0);
  var chosenDistance = 0f;
  for (var i = 0; i < faceCandidates; i++) {
    let face = sampleFace(vec3f(random2(), random()));
    let toFace = face.position - position;
    let distance = length(toFace);
    let direction = toFace / distance;
    let cosine = -dot(direction, face.normal);
    if (cosine <= 0) { continue; }
    let reflection = reflected(surface, toEye, direction);
    if (reflection.pdf <= 0) { continue; }
    let pdf = facePdf(face.material, distance, cosine);
    let weight = select(1, powerHeuristic(f32(faceCandidates) * pdf, reflection.pdf), settings.strategy == 0);
    let light = weight * reflection.colour * glows[face.material].rgb / pdf;
    let value = light.x + light.y + light.z;
    total += value;
    if (random() * total < value) {
      chosen = light;
      chosenValue = value;
      chosenDirection = direction;
      chosenDistance = distance;
    }
  }
  if (chosenValue <= 0) { return vec3f(0); }
  let hit = trace(position, chosenDirection);
  if (hit.distance >= 0 && hit.distance < chosenDistance - 1e-2) { return vec3f(0); }
  return chosen / chosenValue * total / f32(faceCandidates);
}

@compute @workgroup_size(8, 8)
fn addSample(@builtin(global_invocation_id) pixel: vec3u) {
  if (any(pixel.xy >= settings.pictureSize)) { return; }
  let index = pixel.x + settings.pictureSize.x * pixel.y;
  randomState = index;
  _ = random();
  randomState ^= settings.sampleIndex * 2654435769;
  _ = random();

  // A thin lens: rays from anywhere on it to the same pixel meet at the focal distance.
  let screen = 2 * (vec2f(pixel.xy) + random2()) / vec2f(settings.pictureSize) - 1;
  let toFocus = settings.focalDistance * (settings.forward + screen.x * settings.right - screen.y * settings.up);
  let radius = settings.lensRadius * sqrt(random());
  let around = 2 * pi * random();
  let onLens = radius * (cos(around) * normalize(settings.right) + sin(around) * normalize(settings.up));
  let radiance = radianceAlong(settings.eye + onLens, normalize(toFocus - onLens));

  let previous = select(sums[index], vec4f(0), settings.sampleIndex == 0);
  sums[index] = previous + vec4f(radiance, 1);
}
`;

/** Shows the average of the samples. */
export const displayShader = /* wgsl */ `
${settingsShader}
@group(0) @binding(6) var<storage, read> sums: array<vec4f>;

@vertex fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32(index & 1) * 4 - 1, f32(index >> 1) * 4 - 1, 0, 1);
}

@group(1) @binding(0) var<uniform> scale: vec4f; // pixels of the picture for each pixel of the canvas

@fragment fn display(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let pixel = min(vec2u(position.xy * scale.xy), settings.pictureSize - 1);
  let sum = sums[pixel.x + settings.pictureSize.x * pixel.y];
  let linear = clamp(settings.exposure * sum.rgb / max(sum.a, 1), vec3f(0), vec3f(1));
  // Averages are only right in linear light, so the sRGB curve comes last.
  return vec4f(select(1.055 * pow(linear, vec3f(1 / 2.4)) - 0.055, 12.92 * linear, linear <= vec3f(0.0031308)), 1);
}
`;
