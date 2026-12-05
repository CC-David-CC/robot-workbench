# Robot Workbench

Pose the SO-ARM102 in a Three.js viewport, import a board GLB, choose a named
target or pick a point on the surface, and adjust the robot base and board
placements. Joint values appear in degrees or millimetres. Orbit with the
pointer and zoom with the wheel or touch gesture.

`npm ci && npm test && npm run build` creates the WebOS entry at
`dist/index.mjs`. The source entry is `index.mjs`. Both export synchronous
`mount(host)` with a disposable per-window lifecycle.

Version 1 of `.robotbench` stores the source identity and SHA-256 of each
asset, base and board positions in metres, unit-quaternion rotation in XYZW
order, and joint values in radians or metres keyed by original pivot names.
The tool uses a named robot node and a node-local offset in metres. The target
uses a board-local point in metres. Workspace references retain their owner,
canonical path and SHA-256. Use Relink if a file was moved or replaced. The
standalone preview can import local GLBs and embed them in its project state.

## Bundled asset

SO-ARM102 is by Robonine, Apache-2.0. The simulation tool point is set at the
closed-jaw center in the wrist link. Its local placement is an application
definition; the asset provides the wrist and jaw hierarchy but no named tool
point.

- CodePawl dataset: `codepawl/open-robots-glb` revision `89daf169ecc8ccefdc22c2bb44b78a7e37ae9bc9`
- Source: `roboninecom/SO-ARM-102` revision `b7f1f9749f2bc988b558ddee7e83e35a5f25a468`
- `objects/so_arm_102/so_arm_102.glb`: SHA-256 `44f748e6f4df70d06572a7ef129808e29be9d350b96aa1fad567617a7f324d69`
- `joints/so_arm_102/so_arm_102.json`: SHA-256 `3be4ef2acd3c1b2419b582e46fc6a88a242766db8a752a20f9e7263db5cae0b9`
- `licenses/so_arm_102.txt`: SHA-256 `3ddf9be5c28fe27dad143a5dc76eea25222ad1dd68934a047064e56ed2fa40c5`

The two calibration GLBs under `tests/fixtures/` are synthetic geometry from
the WebOS 3D handoff. The test verifies the clamped shoulder position,
prismatic extension and a 0 mm / 10 mm pair of target distances.
