import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyPlacement, createRig, loadModel, namedTargets, targetWorld, toolWorld} from '../rig.mjs';

const load = async name => loadModel(new Uint8Array(await readFile(
  new URL('./fixtures/' + name + '.glb', import.meta.url)
)).buffer);

test('calibration: rest, clamped revolute, local prismatic and translated target', async () => {
  const [arm, board] = await Promise.all([load('two-joint-arm'), load('asymmetric-board')]);
  const rig = createRig(arm);
  assert.ok(toolWorld(rig).distanceTo({x: 0.14, y: 0.05, z: 0}) < 1e-10);
  const shoulder = rig.joints.get('shoulder_joint');
  assert.equal(shoulder.set(Math.PI), Math.PI / 2);
  rig.joints.get('slide_joint').set(0.020);
  const target = namedTargets(board).get('J1.target');
  const place = x => applyPlacement(board.root, {position: [x, 0.0424, -0.146], rotation: [0, 0, 0, 1]});
  const distance = () => toolWorld(rig).distanceTo(targetWorld(board, target)) * 1000;
  place(-0.026);
  assert.ok(distance() < 1e-7);
  place(-0.016);
  assert.ok(Math.abs(distance() - 10) < 1e-7);
  console.log('Coincident target ~0 mm. X +10 mm gives', distance(), 'mm.');
});
