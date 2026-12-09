import * as THREE from '../vendor/three.module.min.js';

const LOTS = [
  [-10.8, 3.0, '#8ee9bb', 3.8],
  [-4.1, 6.4, '#8cd4ee', 4.8],
  [3.4, 6.8, '#b88967', 3.1],
  [10.1, 3.9, '#b48acb', 3.7],
  [10.1, -3.3, '#a49580', 3.2],
  [4.1, -6.9, '#ac7967', 3.4],
  [-3.6, -7.0, '#7fb0bf', 4.3],
  [-10.5, -4.0, '#b2ad95', 3.4],
];

function createDistrict(scene, stores) {
  const cube = new THREE.BoxGeometry();
  const metal = new THREE.MeshStandardMaterial({ color: '#303e43', roughness: .67, metalness: .21 });
  const stone = new THREE.MeshStandardMaterial({ color: '#586262', roughness: .93 });
  const shadow = new THREE.MeshStandardMaterial({ color: '#263336', roughness: 1 });
  const floor = new THREE.MeshStandardMaterial({ color: '#364548', roughness: .94 });
  const stripe = new THREE.MeshBasicMaterial({ color: '#89958a' });
  function box(parent, x, y, z, w, h, d, material) {
    const part = new THREE.Mesh(cube, material);
    part.scale.set(w, h, d);
    part.position.set(x, y, z);
    parent.add(part);
    return part;
  }

  box(scene, 0, -.73, 0, 29, 1.2, 22, shadow);
  box(scene, 0, -.13, 0, 28.7, .23, 21.7, floor);
  const grid = new THREE.GridHelper(28, 28, '#687672', '#495958');
  grid.scale.z = 21 / 28;
  grid.position.y = .004;
  scene.add(grid);
  for (const x of [-14, 14]) box(scene, x, .06, 0, .10, .12, 21.3, stone);
  for (const z of [-10.5, 10.5]) box(scene, 0, .06, z, 28.1, .12, .10, stone);

  const ring = new THREE.Mesh(new THREE.RingGeometry(2.5, 2.59, 72), stripe);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = .035;
  scene.add(ring);
  const core = new THREE.Group();
  scene.add(core);
  box(core, 0, .22, 0, 3.15, .44, 3.15, stone);
  box(core, 0, .53, 0, 1.5, .22, 1.5, shadow);
  const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(.79), new THREE.MeshStandardMaterial({
    color: '#acd9cb', emissive: '#50967d', emissiveIntensity: .8, metalness: .34, roughness: .29,
  }));
  beacon.position.y = 1.67;
  beacon.rotation.z = .18;
  core.add(beacon);

  const lane = new THREE.MeshBasicMaterial({ color: '#6cb6a0' });
  for (let i = 0; i < 8; i++) {
    const f = .34 + i * .054;
    const segment = box(scene, -10.8 * f, .04, 3 * f, .31, .015, .12, lane);
    segment.rotation.y = Math.atan2(3, 10.8);
    const other = box(scene, -4.1 * f, .04, 6.4 * f, .12, .015, .3, lane);
    other.rotation.y = -Math.atan2(4.1, 6.4);
  }
  for (const [x, z] of [[-13, -8], [-13, 8], [13, -8], [13, 8], [0, -9.7], [0, 9.7]]) {
    box(scene, x, .12, z, .4, .24, .40, stone);
    box(scene, x, 1.0, z, .11, 2.0, .11, metal);
    box(scene, x, 2.02, z, .28, .15, .28, new THREE.MeshBasicMaterial({ color: '#c4d1ae' }));
  }

  return stores.map((store, index) => {
    const [x, z, color, height] = LOTS[index];
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = Math.atan2(-x, -z);
    scene.add(group);
    const trim = new THREE.MeshStandardMaterial({ color, roughness: .65, metalness: .3 });
    const light = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: store.status === 'live' ? .68 : .12 });
    const w = index % 2 ? 3.7 : 4.2;
    const d = index > 5 ? 3.6 : 3.05;
    box(group, 0, .08, 0, w + .50, .16, d + .7, stone);
    box(group, 0, .23, 0, w + .21, .16, d + .22, shadow);
    box(group, 0, height / 2 + .25, 0, w, height, d, metal);
    box(group, 0, height + .30, 0, w + .11, .24, d + .16, stone);
    box(group, 0, height + .48, 0, w * .77, .16, d * .7, trim);
    box(group, 0, height * .62, d / 2 + .03, w * .91, .13, .08, light);
    box(group, 0, 1.03, d / 2 + .02, w * .33, 1.66, .12, shadow);
    box(group, 0, 1.97, d / 2 + .20, w * .43, .15, .58, trim);
    box(group, 0, 1.90, d / 2 + .42, w * .35, .04, .08, light);
    for (const side of [-1, 1]) {
      box(group, side * (w / 2 - .11), height * .47, d / 2 + .045, .12, height * .86, .11, trim);
      for (let i = 0; i < 3; i++) {
        box(group, side * (w / 2 + .027), .9 + i * .61, -.38, .08, .10, d * .6, i === 2 ? light : stone);
      }
      box(group, side * .82, .16, d / 2 + .55, .32, .34, .37, trim);
    }
    if (index === 0 || index === 1 || index === 6) {
      const mast = index === 1 ? .99 : .66;
      box(group, .9, height + .55 + mast / 2, -.55, .12, mast, .12, trim);
      box(group, .9, height + .53 + mast, -.55, .31, .15, .31, light);
    } else if (index === 3 || index === 7) {
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(.55, .9, .65, 6), trim);
      fin.position.set(0, height + .7, -.1);
      group.add(fin);
    } else {
      box(group, -.45, height + .61, -.43, w * .31, .32, d * .34, trim);
    }
    const marker = box(group, 0, .22, d / 2 + .48, w * .53, .04, .09, light);
    return { light, marker, anchor: new THREE.Vector3(x, height + .94, z), live: store.status === 'live' };
  });
}

export function mountScene({ canvas, pins, controls, stores, onSelectStore }) {
  if (!canvas.getContext('webgl2')) throw new Error('WebGL 2 unavailable');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x101b23, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.21;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#d4e8f1', '#655548', 2.12));
  const sun = new THREE.DirectionalLight('#ffe2cb', 2.5);
  sun.position.set(-14, 23, 13);
  scene.add(sun);
  const camera = new THREE.PerspectiveCamera(37, 1, .1, 180);
  const defaultAngle = -.35;
  let angle = defaultAngle;
  let zoom = 1;
  let frame;
  let lost = false;
  let drag;
  let width = 0;
  let height = 0;
  const buildings = createDistrict(scene, stores);
  const labels = stores.map(store => {
    const pin = document.createElement('button');
    pin.className = 'map-pin';
    pin.type = 'button';
    pin.tabIndex = -1;
    pin.dataset.status = store.status;
    pin.textContent = store.mapLabel || store.name;
    pin.addEventListener('click', () => onSelectStore(store.id));
    pins.append(pin);
    return pin;
  });
  const target = new THREE.Vector3(0, 0, 0);
  const projected = new THREE.Vector3();

  function draw() {
    frame = undefined;
    if (lost || !canvas.clientWidth || !canvas.clientHeight) return;
    if (width !== canvas.clientWidth || height !== canvas.clientHeight) {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.6, Math.sqrt(1_450_000 / (width * height))));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    const framing = camera.aspect < 1 ? 1.22 : 1.40;
    const distance = 40 * Math.max(1, framing / camera.aspect) / zoom;
    camera.position.set(distance * Math.sin(angle), distance * .83, distance * Math.cos(angle));
    camera.lookAt(target);
    camera.setViewOffset(width, height, 0, -Math.min(height * .13, 78), width, height);
    renderer.render(scene, camera);
    for (let index = 0; index < labels.length; index++) {
      projected.copy(buildings[index].anchor).project(camera);
      const x = (projected.x + 1) * width / 2;
      const y = (1 - projected.y) * height / 2;
      const pin = labels[index];
      pin.hidden = x < 42 || x > width - 42 || y < 72 || y > height - 26;
      pin.style.left = `${x}px`;
      pin.style.top = `${y}px`;
    }
  }
  function requestDraw() {
    if (frame === undefined) frame = requestAnimationFrame(draw);
  }
  const resize = new ResizeObserver(requestDraw);
  resize.observe(canvas);
  controls.addEventListener('click', event => {
    switch (event.target.dataset.camera) {
      case 'left': angle -= Math.PI / 6; break;
      case 'right': angle += Math.PI / 6; break;
      case 'reset': angle = defaultAngle; zoom = 1; break;
      case 'in': zoom = Math.min(1.65, zoom + .16); break;
      case 'out': zoom = Math.max(.72, zoom - .16); break;
      default: return;
    }
    requestDraw();
  });
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = event.clientX;
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', event => {
    if (drag === undefined) return;
    angle -= (event.clientX - drag) * .008;
    drag = event.clientX;
    requestDraw();
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = undefined;
    canvas.classList.remove('dragging');
  });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    lost = true;
    pins.hidden = controls.hidden = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    lost = false;
    pins.hidden = controls.hidden = false;
    requestDraw();
  });
  controls.hidden = false;
  requestDraw();
  return {
    select(id) {
      for (let index = 0; index < stores.length; index++) {
        const active = stores[index].id === id;
        labels[index].classList.toggle('selected', active);
        buildings[index].marker.visible = active;
        buildings[index].light.emissiveIntensity = active ? 1.8 : buildings[index].live ? .68 : .12;
      }
      requestDraw();
    },
  };
}
