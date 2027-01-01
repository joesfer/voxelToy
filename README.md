# VoxelToy

A path tracer for voxels that runs in the browser, on WebGPU: [try it here](https://joesfer.github.io/voxelToy/).

It opens the `.vox` files of [MagicaVoxel](https://ephtracy.github.io/), or turns `.obj` meshes into voxels. It lights them with a sky or an `.hdr` picture, and simulates how the light bounces around. The image starts out noisy, and gets cleaner while you watch. How it works is explained in [VoxelToy](https://publish.obsidian.md/joesfer/voxeltoy).

- Drag to turn around the model, and pinch or use the wheel to get closer. Click the picture first to use the wheel.
- The pencil opens the tools to add, remove and paint, and the sliders open the settings of the render. One finger, or the left button, uses the tool, and two fingers turn the camera. Ctrl+Z (or Cmd+Z) undoes, and with Shift it redoes.
- A model has 255 slots for materials, each with a colour that is matte, metal or glowing. Changing a slot changes all the voxels that use it, and the plus adds a new one.
- To open a mesh, choose its `.obj` file. To have its colours too, choose the `.mtl` file with it. Textures aren't read. You can set how many voxels the longest side takes, and if it's solid or hollow, until you edit the voxels.
- The camera saves the picture, and the arrow saves the model as `.vox`.
- Tap a voxel to focus on it. *Blur* opens the lens.
- Two fingers, or the right button, move the camera sideways. Shift and drag looks around, and W, A, S and D walk.

## Running it

`npm install`, `npm run build`, then `npm start` and open http://localhost:8000. It needs a browser with WebGPU.

The voxels and the light, which don't depend on the browser:

- `src/volume.ts`: the grid, one byte for each voxel, and a ray through it.
- `src/vox.ts`: reads and writes `.vox` files.
- `src/mesh.ts`: reads `.obj` and `.mtl` files.
- `src/voxelizer.ts`: turns a mesh into voxels. It marks the surface, and then fills what can't be reached from outside.
- `src/environment.ts`: reads `.hdr` pictures, and builds the table to pick directions where the light is.
- `src/glow.ts`: lists the faces of the voxels that glow.
- `src/editor.ts`: the tools, the palette, and the changes to undo.
- `src/slots.ts`: the order to show the palette in.
- `src/camera.ts`, `src/spheres.ts`, `src/vector.ts`: the camera, the pile of spheres, and the vectors.

The GPU and the page:

- `src/shaders.ts`: the path tracer. Traversal, light, surfaces and paths, in that order.
- `src/renderer.ts`: buffers, pipelines and passes.
- `src/view.ts`, `src/app.ts`: the controls and the page.

`npm test` checks the files, the voxels made from meshes, the tables, the camera and the editor. `node test/render.mjs` checks the shaders in headless Chrome: a white cube under a white sky has to disappear, three ways to sample the light have to agree, and the rays have to hit the same voxels as on the CPU.

## Embedding it

```html
<iframe src="https://joesfer.github.io/voxelToy/?scene=graveyard" width="100%" height="780"
	sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"></iframe>
```

Parameters:

- `scene=autumn|graveyard|shop|monument|spheres|cow` and `light=quarry|sky|night`.
- `surface=-1` for the material of each voxel, `0` to make them all matte, or the sharpness of the reflections of a metal, `20` or `1000`.
- `sampling=both|light|surface`.
- `rotation=0..1`, `exposure=-3..3`, `bounces=1..8` and `blur=0..1`, as the sliders.
- `edges=0|1` and `ground=0|1`.
- `size=16..256` and `fill=0|1`: the voxels of the longest side and if it's solid, for `scene=cow`.
- `edit=1` to start with the tools open, or `render=1` with the settings of the render.
- `yaw` and `pitch` in radians, and `zoom`, where 2 is twice as close.
- `samples`: how many to take for each pixel before it stops. The default is 2,000.

## License

[MIT](LICENSE.txt). Copyright (c) 2015, Jose Esteve.

The files in `docs/models/` and `docs/lights/` have their own terms:

- `autumn.vox`, `graveyard.vox` and `shop.vox` are `scene_fall`, `scene_grave` and `scene_store2` from [Mini Mike's Metro Minis](https://github.com/mikelovesrobots/mmmm), by Mike Judge, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- `monument.vox` is `monu10` from [voxel-model](https://github.com/ephtracy/voxel-model), by ephtracy, under the [MIT license](docs/models/monument-LICENSE.txt).
- `cow.obj` is [Spot](https://www.cs.cmu.edu/~kmcrane/Projects/ModelRepository/), by Keenan Crane, in the public domain (CC0).
- `quarry.hdr` is [Quarry 01](https://polyhaven.com/a/quarry_01), by Sergej Majboroda, in the public domain (CC0).
