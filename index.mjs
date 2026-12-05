import {
  AmbientLight, Box3, Color, DirectionalLight, GridHelper, Mesh, MeshBasicMaterial,
  PerspectiveCamera, Raycaster, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {
  applyPlacement, createRig, disposeModel, finiteVector, loadModel, namedTargets,
  placementOf, targetWorld, toolWorld,
} from './rig.mjs';

const defaultRobot = Object.freeze({
  kind: 'built-in', name: 'SO-ARM102',
  revision: '89daf169ecc8ccefdc22c2bb44b78a7e37ae9bc9',
  sha256: '44f748e6f4df70d06572a7ef129808e29be9d350b96aa1fad567617a7f324d69',
});
const bytesToHash = async buffer => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', buffer)
), x => x.toString(16).padStart(2, '0')).join('');
const node = (tag, text) => Object.assign(document.createElement(tag), text ? {textContent: text} : {});
const projectSuffix = '.robotbench';
const toDegrees = 180 / Math.PI;

const styles = `
.robotbench { container-type:inline-size; width:100%; height:100%; min-height:0; font:14px system-ui; color:#dce7ec; background:#121a21; }
.robotbench * { box-sizing:border-box; }
.robotbench-layout { height:100%; display:grid; grid-template-rows:auto minmax(0,1fr) auto; }
.robotbench-bar { display:flex; flex-wrap:wrap; gap:6px; padding:9px; background:#18242d; }
.robotbench button, .robotbench input, .robotbench select { color:inherit; background:#233540; border:1px solid #456171; border-radius:4px; padding:5px 8px; font:inherit; }
.robotbench button:disabled { opacity:.5; }
.robotbench button:not(:disabled) { cursor:pointer; }
.robotbench-main { min-height:0; display:grid; grid-template-columns:minmax(0,1fr) minmax(224px, 290px); }
.robotbench-view { position:relative; min-height:0; min-width:0; }
.robotbench canvas { width:100%; height:100%; display:block; touch-action:none; }
.robotbench-panel { overflow:auto; padding:12px; background:#17232b; }
.robotbench-panel h2 { margin:0 0 6px; font-size:15px; }
.robotbench-panel fieldset { border:0; margin:0 0 14px; padding:0; display:grid; gap:6px; }
.robotbench-panel legend { font-weight:650; padding:0; margin-bottom:6px; }
.robotbench-control { display:grid; grid-template-columns:minmax(0,1fr) 90px; align-items:center; gap:6px; }
.robotbench-control input { width:100%; }
.robotbench-panel output { display:block; margin-bottom:12px; color:#77e2d1; font-size:17px; font-variant-numeric:tabular-nums; }
.robotbench-status { min-height:28px; max-height:70px; overflow:auto; padding:5px 9px; background:#18242d; }
@container (max-width: 560px) {
  .robotbench-main { grid-template-columns:1fr; grid-template-rows:minmax(100px,1fr) minmax(105px,.85fr); }
  .robotbench-panel { border-top:1px solid #456171; }
}
`;

function safePath(candidate, suffix) {
  const path = String(candidate).replace(/^\//, '');
  if (!path.toLowerCase().endsWith(suffix) ||
      path.split('/').some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) {
    throw Error('Choose a supported file in your workspace.');
  }
  return path;
}

function makeInterface() {
  const element = node('section');
  element.className = 'window-content robotbench';
  const style = node('style', styles);
  const layout = node('div');
  layout.className = 'robotbench-layout';
  const bar = node('div');
  bar.className = 'robotbench-bar';
  const main = node('div');
  main.className = 'robotbench-main';
  const viewport = node('div');
  viewport.className = 'robotbench-view';
  const panel = node('aside');
  panel.className = 'robotbench-panel';
  const status = node('div');
  status.className = 'robotbench-status';
  status.setAttribute('role', 'status');
  main.append(viewport, panel);
  layout.append(bar, main, status);
  element.append(style, layout);
  return {element, bar, viewport, panel, status};
}

export function mount(host) {
  const {element, bar, viewport, panel, status} = makeInterface();
  const controller = new AbortController();
  const {signal} = controller;
  const scene = new Scene();
  scene.background = new Color('#101b23');
  const camera = new PerspectiveCamera(42, 1, 0.001, 100);
  const workspace = typeof host.storage.workspaceFileContext === 'function';
  let renderer, controls, observer, frame;
  let rig, board, robotRef, boardRef, tool, target;
  let generation = 0;
  let edit = 0;
  let savedEdit = 0;
  let binding;
  let waitingProject;
  let selectionMode = false;
  let writing = false;

  const markerGeometry = new SphereGeometry(0.003, 12, 8);
  const makeMarker = color => {
    const marker = new Mesh(markerGeometry, new MeshBasicMaterial({color, depthTest: false}));
    marker.visible = false;
    marker.renderOrder = 10;
    scene.add(marker);
    return marker;
  };
  const toolMarker = makeMarker('#3ffbd4');
  const targetMarker = makeMarker('#ffab4a');
  const grid = new GridHelper(1, 20, '#587486', '#344d5b');
  scene.add(grid, new AmbientLight(0xffffff, 1.6));
  const key = new DirectionalLight(0xffffff, 2.6);
  key.position.set(1, 3, 2);
  scene.add(key);
  const fill = new DirectionalLight(0xa9ccff, 1);
  fill.position.set(-2, 1, -2);
  scene.add(fill);

  const notify = message => { status.textContent = message; };
  const failed = error => {
    if (signal.aborted || error?.name === 'AbortError') return;
    notify(error?.status === 409 ? 'Files contains a different revision. Your edits are open. Use Save as.' :
      error?.message || String(error));
  };
  const run = action => Promise.resolve().then(action).catch(failed);
  const button = (label, action) => {
    const control = node('button', label);
    control.type = 'button';
    control.addEventListener('click', () => run(action), {signal});
    bar.append(control);
    return control;
  };
  let distance;
  const markEdited = () => { edit++; refresh(); };
  const syncBinding = () => host.desktop?.updateAccountFileBinding?.(host.w, {
    owner: binding?.owner ?? host.storage.workspaceOwner?.(),
    path: binding?.path ?? null,
    sha256: binding?.sha256 ?? null,
    acceptedRevision: binding?.acceptedRevision ?? null,
  });

  function requestRender() {
    if (renderer && !frame && !signal.aborted) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        renderer?.render(scene, camera);
      });
    }
  }

  function refresh() {
    const a = toolWorld(rig, tool);
    const b = targetWorld(board, target);
    toolMarker.visible = Boolean(a);
    targetMarker.visible = Boolean(b);
    if (a) toolMarker.position.copy(a);
    if (b) targetMarker.position.copy(b);
    if (distance) {
      distance.value = a && b ? (a.distanceTo(b) * 1000).toFixed(3) + ' mm' : 'Choose a board target';
    }
    requestRender();
  }

  function fit() {
    if (!controls || !rig) return;
    const box = new Box3().setFromObject(rig.root);
    if (board) box.expandByObject(board.root);
    const center = box.getCenter(new Vector3());
    const size = Math.max(0.1, box.getSize(new Vector3()).length());
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(new Vector3(1, .72, 1.4), size);
    controls.update();
    requestRender();
  }

  function numeric(group, label, value, step, set, min, max) {
    const row = node('label');
    row.className = 'robotbench-control';
    const input = node('input');
    Object.assign(input, {type: 'number', value, step});
    if (Number.isFinite(min)) input.min = min;
    if (Number.isFinite(max)) input.max = max;
    input.addEventListener('change', () => {
      if (Number.isFinite(input.valueAsNumber)) input.value = set(input.valueAsNumber);
      else input.value = value;
      value = Number(input.value);
    }, {signal});
    row.append(node('span', label), input);
    group.append(row);
  }

  function controlsPanel() {
    panel.replaceChildren();
    const robotHeading = node('h2', robotRef?.name ?? 'Robot');
    distance = node('output');
    distance.setAttribute('aria-label', 'Tool to target distance');
    panel.append(robotHeading, distance);
    if (!rig) return;
    const group = title => {
      const fieldset = node('fieldset');
      fieldset.append(node('legend', title));
      panel.append(fieldset);
      return fieldset;
    };
    const joints = group('Joints');
    for (const [id, joint] of rig.joints) {
      const factor = joint.linear ? 1000 : toDegrees;
      const label = id + (joint.linear ? ' (mm)' : ' (°)');
      numeric(joints, label, joint.value * factor, joint.linear ? '0.1' : '1', value => {
        const accepted = joint.set(value / factor) * factor;
        markEdited();
        if (Math.abs(accepted - value) > 1e-8) notify(id + ' clamped at ' + accepted.toFixed(3));
        return accepted;
      }, joint.lower * factor, joint.upper * factor);
    }
    const placement = (title, object) => {
      const fields = group(title);
      for (const axis of ['x', 'y', 'z']) {
        numeric(fields, axis.toUpperCase() + ' (mm)', object.position[axis] * 1000, '.1', value => {
          object.position[axis] = value / 1000;
          markEdited();
          return value;
        });
      }
      for (const axis of ['x', 'y', 'z']) {
        numeric(fields, 'Rotate ' + axis.toUpperCase() + ' (°)', object.rotation[axis] * toDegrees, '1', value => {
          object.rotation[axis] = value / toDegrees;
          markEdited();
          return value;
        });
      }
    };
    if (board) {
      const targets = group(boardRef.name);
      const select = node('select');
      select.setAttribute('aria-label', 'Board target');
      const targetsByName = namedTargets(board);
      const add = (value, text = value) => select.append(Object.assign(node('option', text), {value}));
      add('', target?.name === 'Picked point' ? 'Picked point' : 'Choose named target');
      for (const name of targetsByName.keys()) add(name);
      select.value = targetsByName.has(target?.name) ? target.name : '';
      select.addEventListener('change', () => {
        target = targetsByName.get(select.value) ?? null;
        markEdited();
      }, {signal});
      const pick = node('button', 'Pick surface target');
      pick.type = 'button';
      pick.addEventListener('click', () => {
        selectionMode = true;
        notify('Click a point on the board or a component.');
      }, {signal});
      targets.append(select, pick);
      placement('Board placement', board.root);
    }
    placement('Robot base', rig.root);
    refresh();
  }

  function authorizedContext(context) {
    signal.throwIfAborted();
    if (!context?.valid()) throw Error('The Files workspace ended.');
    return context;
  }

  async function context() {
    return authorizedContext(await host.storage.workspaceFileContext());
  }

  async function read(path, expected, expectedRevision, ctx = null) {
    ctx ??= await context();
    const file = await ctx.files.read(path, {signal});
    authorizedContext(ctx);
    if ((expected && file.sha256 !== expected) ||
        (expectedRevision && file.acceptedRevision !== expectedRevision)) {
      throw Error(path.split('/').at(-1) + ' has changed in Files.');
    }
    return {...file, owner: ctx.owner};
  }

  function chooseLocal(suffix) {
    const input = node('input');
    Object.assign(input, {type: 'file', accept: suffix});
    return new Promise(resolve => {
      const finish = file => {
        signal.removeEventListener('abort', cancel);
        resolve(file);
      };
      const cancel = () => finish(null);
      input.addEventListener('change', () => finish(input.files[0]), {once: true});
      input.addEventListener('cancel', cancel, {once: true});
      signal.addEventListener('abort', cancel, {once: true});
      input.click();
    });
  }

  async function pick(suffix) {
    if (workspace) {
      const ctx = await context();
      const chosen = await host.storage.pickWorkspaceFile({extensions: [suffix], signal});
      if (!chosen) return null;
      const path = safePath(chosen, suffix);
      const file = await read(path, null, null, ctx);
      return {file, ref: {kind: 'workspace', path, owner: ctx.owner, sha256: file.sha256, name: path.split('/').at(-1)}};
    }
    const chosen = await chooseLocal(suffix);
    if (!chosen) return null;
    const data = new Uint8Array(await chosen.arrayBuffer());
    return {file: {data}, ref: {kind: 'embedded', name: chosen.name, sha256: await bytesToHash(data),
      bytes: data.toBase64()}};
  }

  async function fetchRobot() {
    const response = await fetch(new URL('./assets/so_arm_102.glb', import.meta.url), {signal});
    if (!response.ok) throw Error('Could not load the SO-ARM102 model.');
    const buffer = await response.arrayBuffer();
    if (await bytesToHash(buffer) !== defaultRobot.sha256) throw Error('The built-in robot identity did not match.');
    return parseRig(buffer);
  }

  async function parseRig(buffer) {
    const model = await loadModel(buffer);
    try { return createRig(model); }
    catch (error) { disposeModel(model); throw error; }
  }

  function commitRobot(next, ref) {
    disposeModel(rig);
    rig = next;
    robotRef = ref;
    tool = next.tool;
    scene.add(rig.root);
  }

  function commitBoard(next, ref) {
    disposeModel(board);
    board = next;
    boardRef = ref;
    target = namedTargets(board).values().next().value ?? null;
    scene.add(board.root);
  }

  async function replaceBoard(ref, data, {relink = false, ticket = ++generation} = {}) {
    const next = await loadModel(new Uint8Array(data).buffer);
    if (ticket !== generation || signal.aborted) { disposeModel(next); return; }
    const previous = board && {placement: placementOf(board.root), target};
    commitBoard(next, ref);
    if (relink && previous) {
      applyPlacement(board.root, previous.placement);
      target = namedTargets(board).get(previous.target?.name) ??
        (previous.target?.name === 'Picked point' ? previous.target : target);
    }
    markEdited();
    controlsPanel();
    fit();
    notify('Board loaded · ' + ref.name);
  }

  async function restoreAsset(ref, isRobot) {
    if (ref?.kind === 'built-in' && isRobot && ref.sha256 === defaultRobot.sha256 && ref.revision === defaultRobot.revision) {
      return fetchRobot();
    }
    let bytes;
    if (ref?.kind === 'workspace') {
      const ctx = await context();
      if (ctx.owner !== ref.owner) throw Error('Asset belongs to another Files workspace.');
      bytes = new Uint8Array((await read(safePath(ref.path, '.glb'), ref.sha256, null, ctx)).data);
    } else if (ref?.kind === 'embedded' && typeof ref.bytes === 'string') {
      bytes = Uint8Array.fromBase64(ref.bytes);
    } else {
      throw Error('Asset reference is unavailable.');
    }
    if (await bytesToHash(bytes) !== ref.sha256) throw Error('Asset identity did not match.');
    return isRobot ? parseRig(bytes.buffer) : loadModel(bytes.buffer);
  }

  function snapshot() {
    return {
      version: 1, robot: robotRef, board: boardRef ?? null,
      basePlacement: placementOf(rig.root), boardPlacement: board ? placementOf(board.root) : null,
      joints: Object.fromEntries(Array.from(rig.joints, ([id, joint]) => [id, joint.value])),
      tool, target: target ?? null,
    };
  }

  async function restore(document, nextBinding, ticket = ++generation, relinked = false) {
    if (document?.version !== 1 || !document.robot || !document.joints ||
        (document.tool && (!finiteVector(document.tool.position) || typeof document.tool.node !== 'string')) ||
        (document.target && (!finiteVector(document.target.position) || typeof document.target.name !== 'string'))) {
      throw Error('Invalid Robot Workbench project.');
    }
    let nextRobot, nextBoard;
    try {
      nextRobot = await restoreAsset(document.robot, true);
      if (document.board) nextBoard = await restoreAsset(document.board, false);
      if (ticket !== generation || signal.aborted) return;
      applyPlacement(nextRobot.root, document.basePlacement);
      if (nextBoard) applyPlacement(nextBoard.root, document.boardPlacement);
      if (document.tool && !nextRobot.nodes.get(document.tool.node)) throw Error('The tool pivot is missing.');
      if (Object.keys(document.joints).length !== nextRobot.joints.size) throw Error('The project has different joint bindings.');
      for (const [id, joint] of nextRobot.joints) {
        if (!Number.isFinite(document.joints[id])) throw Error('Missing joint value for ' + id);
        joint.set(document.joints[id]);
      }
      commitRobot(nextRobot, document.robot);
      nextRobot = null;
      if (nextBoard) {
        commitBoard(nextBoard, document.board);
        nextBoard = null;
      } else {
        disposeModel(board);
        board = boardRef = null;
      }
      tool = document.tool;
      target = document.target;
      binding = nextBinding;
      waitingProject = null;
      syncBinding();
      edit++;
      savedEdit = relinked ? edit - 1 : edit;
      controlsPanel();
      fit();
      notify(relinked ? 'Asset relinked · Save to update the project.' :
        'Pose restored' + (binding ? ' · ' + binding.path.split('/').at(-1) : ''));
    } catch (error) {
      if (ticket !== generation || signal.aborted) return;
      waitingProject = {document, binding: nextBinding};
      throw Error('Could not restore pose. ' + error.message + ' Use Relink board or Relink robot to choose the correct asset.');
    } finally {
      disposeModel(nextRobot);
      disposeModel(nextBoard);
    }
  }

  async function readProject(data, nextBinding, ticket) {
    await restore(JSON.parse(new TextDecoder().decode(data)), nextBinding, ticket);
  }

  async function canDiscard() {
    return edit === savedEdit || !host.ui?.confirm ||
      await host.ui.confirm('Open another pose and discard unsaved changes?', {confirmLabel: 'Open', signal});
  }

  async function importBoard(relink = false) {
    const ticket = ++generation;
    const picked = await pick('.glb');
    if (!picked || ticket !== generation || signal.aborted) return;
    if (relink && waitingProject) {
      const {document, binding: pendingBinding} = waitingProject;
      await restore({...document, board: picked.ref}, pendingBinding, ticket, true);
    } else {
      await replaceBoard(picked.ref, picked.file.data, {relink, ticket});
    }
  }

  async function importRobot(relink = false) {
    const ticket = ++generation;
    const picked = await pick('.glb');
    if (!picked || ticket !== generation || signal.aborted) return;
    if (relink && waitingProject) {
      const {document, binding: pendingBinding} = waitingProject;
      await restore({...document, robot: picked.ref}, pendingBinding, ticket, true);
      return;
    }
    const next = await parseRig(new Uint8Array(picked.file.data).buffer);
    if (ticket !== generation || signal.aborted) { disposeModel(next); return; }
    commitRobot(next, picked.ref);
    markEdited();
    controlsPanel();
    fit();
    notify('Robot loaded · ' + picked.ref.name);
  }

  async function openProject() {
    if (!await canDiscard()) return;
    const ticket = ++generation;
    const picked = await pick(projectSuffix);
    if (!picked || ticket !== generation || signal.aborted) return;
    const {owner, sha256, acceptedRevision} = picked.file;
    await readProject(picked.file.data, workspace ? {owner, sha256, acceptedRevision, path: picked.ref.path} : null, ticket);
  }

  async function save(saveAs = false) {
    if (writing || !rig) return;
    writing = true;
    const ticket = generation;
    try {
      const previous = saveAs ? null : binding;
      let path = previous?.path;
      const ctx = await (workspace ? context() : host.storage.mirrorFileContext());
      if (!path) {
        const folder = workspace ? await host.storage.pickWorkspaceFile({foldersOnly: true, signal}) :
          await host.storage.pickFolder();
        if (!folder || ticket !== generation || signal.aborted) return;
        const name = host.ui.prompt ? await host.ui.prompt('File name', {
          title: 'Save robot pose', value: 'robot-pose.robotbench', confirmLabel: 'Save', signal,
        }) : 'robot-pose.robotbench';
        if (name == null || ticket !== generation || signal.aborted) return;
        const value = name.trim();
        if (!value || /[/\\\x00-\x1f]/.test(value)) throw Error('Enter one project file name.');
        path = safePath((folder === '/' ? '' : folder + '/') + (value.toLowerCase().endsWith(projectSuffix) ?
          value : value + projectSuffix), projectSuffix);
      }
      if (!ctx?.valid() || (previous && previous.owner !== ctx.owner)) throw Error('The Files workspace ended.');
      const revision = edit;
      const bytes = new TextEncoder().encode(JSON.stringify(snapshot()) + '\n');
      const written = await ctx.files.write(workspace ? path : ctx.path(path),
        workspace ? new Blob([bytes], {type: 'application/json'}) : bytes,
        previous?.sha256 ?? null, {signal, previousRevision: previous?.acceptedRevision ?? null});
      if (signal.aborted || ticket !== generation || !ctx.valid()) return;
      const sha256 = await bytesToHash(bytes);
      if (workspace && (written.sha256 !== sha256 || written.bytes !== bytes.byteLength ||
          (written.acceptedRevision != null && (typeof written.acceptedRevision !== 'string' || !written.acceptedRevision)))) {
        throw Error('Files could not confirm the saved revision. Your edits remain open.');
      }
      if (signal.aborted || ticket !== generation || !ctx.valid()) return;
      binding = {path, owner: ctx.owner, sha256, acceptedRevision: written.acceptedRevision};
      syncBinding();
      savedEdit = revision;
      notify('Saved ' + path.split('/').at(-1) + (revision === edit ? '' : ' · New edits are unsaved'));
    } finally {
      writing = false;
    }
  }

  const boardButton = button('Import board', () => importBoard());
  const robotButton = button('Import robot', () => importRobot());
  button('Open pose', openProject);
  button('Save', () => save());
  button('Save as', () => save(true));
  button('Relink board', () => importBoard(true));
  button('Relink robot', () => importRobot(true));
  button('Fit view', fit);

  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    if (frame) cancelAnimationFrame(frame);
    observer?.disconnect();
    controls?.dispose();
    disposeModel(rig);
    disposeModel(board);
    grid.geometry.dispose();
    grid.material.dispose();
    markerGeometry.dispose();
    toolMarker.material.dispose();
    targetMarker.material.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    host.signal?.removeEventListener('abort', dispose);
  }
  host.signal?.addEventListener('abort', dispose, {once: true});
  if (host.signal?.aborted) dispose();
  else {
    try {
      renderer = new WebGLRenderer({antialias: true});
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.domElement.setAttribute('aria-label', 'Robot and board 3D viewport');
      viewport.append(renderer.domElement);
      controls = new OrbitControls(camera, renderer.domElement);
      controls.addEventListener('change', requestRender);
      observer = new ResizeObserver(() => {
        const {clientWidth: width, clientHeight: height} = viewport;
        if (!width || !height || signal.aborted) return;
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
        requestRender();
      });
      observer.observe(viewport);
      renderer.domElement.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        if (!signal.aborted) notify('Graphics device lost. Reopen Workbench to restart 3D rendering.');
      }, {signal});
      renderer.domElement.addEventListener('click', event => {
        if (!board || !selectionMode) return;
        const rect = renderer.domElement.getBoundingClientRect();
        const cursor = new Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
          1 - (event.clientY - rect.top) / rect.height * 2);
        const ray = new Raycaster();
        ray.setFromCamera(cursor, camera);
        const hit = ray.intersectObject(board.root, true)[0];
        if (!hit) return;
        target = {name: 'Picked point', position: board.root.worldToLocal(hit.point).toArray()};
        selectionMode = false;
        markEdited();
        controlsPanel();
        notify('Board surface target set.');
      }, {signal});
    } catch {
      viewport.append(node('p', '3D view requires WebGL 2. Enable hardware acceleration or open in a WebGL 2 browser.'));
    }
    const initial = host.w?.launchContext;
    const ticket = generation;
    boardButton.disabled = robotButton.disabled = true;
    notify('Loading SO-ARM102…');
    run(async () => {
      try {
        const startingPose = initial?.path?.toLowerCase().endsWith(projectSuffix);
        if (!startingPose) {
          const next = await fetchRobot();
          if (signal.aborted || ticket !== generation) { disposeModel(next); return; }
          commitRobot(next, defaultRobot);
          controlsPanel();
          fit();
          notify('Ready · Import a board to choose a target.');
        }
        if (initial?.path) {
          const ctx = await context();
          if (ctx.owner !== initial.owner || initial.storage !== 'account') throw Error('The file is outside this Files workspace.');
          const path = safePath(initial.path, startingPose ? projectSuffix : '.glb');
          const file = await read(path, initial.sha256, initial.acceptedRevision, ctx);
          if (startingPose) await readProject(file.data, {path, owner: file.owner, sha256: file.sha256, acceptedRevision: file.acceptedRevision}, ticket);
          else await replaceBoard({
            kind: 'workspace', path, owner: ctx.owner, sha256: file.sha256, name: path.split('/').at(-1),
          }, file.data, {ticket});
        }
      } finally {
        boardButton.disabled = robotButton.disabled = false;
      }
    });
  }
  return {element, dispose};
}
