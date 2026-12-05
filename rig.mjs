import {Group, LoadingManager, Quaternion, Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';

export const zeroPlacement = () => ({position: [0, 0, 0], rotation: [0, 0, 0, 1]});
export const finiteVector = (value, length = 3) =>
  Array.isArray(value) && value.length === length && value.every(Number.isFinite);

export async function loadModel(buffer) {
  if (buffer.byteLength < 20 || new DataView(buffer).getUint32(0, true) !== 0x46546c67) {
    throw Error('Choose a self-contained GLB.');
  }
  const header = new DataView(buffer);
  const jsonLength = header.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLength)));
  for (const resource of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (resource.uri && !resource.uri.startsWith('data:')) throw Error('The GLB requires an external resource.');
  }
  const manager = new LoadingManager();
  manager.setURLModifier(url => {
    if (/^(?:blob:|data:)/.test(url)) return url;
    throw Error('The GLB requires an external resource.');
  });
  const {scene, parser} = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer, '');
  const root = new Group();
  root.add(scene);
  const nodes = new Map();
  scene.traverse(node => {
    const index = parser.associations.get(node)?.nodes;
    const name = json.nodes?.[index]?.name;
    if (!name) return;
    // A duplicate source name is ambiguous and cannot serve as a durable binding.
    nodes.set(name, nodes.has(name) ? null : node);
  });
  return {root, nodes};
}

export function createRig(model) {
  const joints = new Map();
  for (const [id, node] of model.nodes) {
    const joint = node?.userData.robot_joint;
    if (!joint || !['revolute', 'continuous', 'prismatic'].includes(joint.type)) continue;
    const linear = joint.type === 'prismatic';
    if (!(linear ? ['metre', 'm'] : ['radian', 'rad']).includes(joint.unit) ||
        !finiteVector(joint.axis) || new Vector3(...joint.axis).lengthSq() === 0 ||
        (joint.type !== 'continuous' && (!Number.isFinite(joint.lower) ||
          !Number.isFinite(joint.upper) || joint.lower > joint.upper))) {
      throw Error('Invalid joint metadata for ' + id);
    }
    const {lower = -Infinity, upper = Infinity} = joint;
    const axis = new Vector3(...joint.axis).normalize();
    const restPosition = node.position.clone();
    const restRotation = node.quaternion.clone();
    const motion = new Quaternion();
    joints.set(id, {
      type: joint.type, linear, lower, upper, value: 0,
      set(value) {
        if (!Number.isFinite(value)) return this.value;
        this.value = this.type === 'continuous' ? value : Math.max(lower, Math.min(upper, value));
        if (linear) {
          node.position.copy(restPosition).addScaledVector(
            axis.clone().applyQuaternion(restRotation), this.value
          );
        } else {
          node.quaternion.copy(restRotation).multiply(motion.setFromAxisAngle(axis, this.value));
        }
        return this.value;
      },
    });
  }
  if (!joints.size) throw Error('The robot GLB contains no supported joint pivots.');
  for (const joint of joints.values()) joint.set(0);

  let tool = null;
  if (model.nodes.get('ToolPoint')) tool = {node: 'ToolPoint', position: [0, 0, 0]};
  if (model.nodes.get('so_arm_102')?.userData.open_robots?.id === 'so_arm_102' && model.nodes.get('link5_1')) {
    // Simulation TCP at the center of the two closed jaw tips in the wrist link.
    tool = {node: 'link5_1', position: [0.104, 0.0005, 0]};
  }
  return {...model, joints, tool};
}

export function applyPlacement(root, placement) {
  const {position, rotation} = placement ?? {};
  if (!finiteVector(position) || !finiteVector(rotation, 4) ||
      Math.abs(Math.hypot(...rotation) - 1) > 1e-6) throw Error('Invalid project placement.');
  root.position.fromArray(position);
  root.quaternion.fromArray(rotation);
}

export function placementOf(root) {
  return {position: root.position.toArray(), rotation: root.quaternion.toArray()};
}

export function toolWorld(rig, tool = rig?.tool) {
  const pivot = rig?.nodes.get(tool?.node);
  return pivot && pivot.localToWorld(new Vector3(...tool.position));
}

export function targetWorld(board, target) {
  return board && target && board.root.localToWorld(new Vector3(...target.position));
}

export function namedTargets(board) {
  const targets = new Map();
  for (const [name, node] of board.nodes) {
    if (!node || !name.endsWith('.target')) continue;
    const position = board.root.worldToLocal(node.getWorldPosition(new Vector3())).toArray();
    targets.set(name, {name, position});
  }
  return targets;
}

export function disposeModel(model) {
  const resources = new Set();
  model?.root.removeFromParent();
  model?.root.traverse(node => {
    if (node.geometry) resources.add(node.geometry);
    for (const material of (Array.isArray(node.material) ? node.material : [node.material])) {
      if (!material) continue;
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value?.isTexture) resources.add(value);
      }
    }
  });
  const images = new Set();
  for (const resource of resources) {
    if (resource.isTexture && resource.source?.data?.close) images.add(resource.source.data);
    resource.dispose();
  }
  for (const image of images) image.close();
}
