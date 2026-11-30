// The Calibre-Web library as a walk-in bookcase.
// Built with the Immersive Web SDK (https://iwsdk.dev): works with mouse or touch in any browser and as an
// immersive VR session on a headset (WebXR needs the site to be served over HTTPS).

import {
  DistanceGrabbable,
  Grabbed,
  Hovered,
  MovementMode,
  RayInteractable,
  SessionMode,
  World,
  createSystem,
} from '@iwsdk/core';
import {
  AmbientLight,
  BackSide,
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Fog,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  SphereGeometry,
  Vector3,
} from 'three';

const container = document.getElementById('scene');
const statusEl = document.getElementById('status');
const card = document.getElementById('card');
const vrButton = document.getElementById('enter-vr');

const INK = '#ece6da';
const PAPER = 0xe9e2d0;
const EYE = 1.5;            // eye height of a seated or standing browser visitor, metres
const RADIUS = 1.75;        // distance of the shelves from the visitor
const BOOK_H = 0.215;
const BOOK_D = 0.15;
const SHELF_GAP = 0.29;
const SHELF_BOTTOM = 0.78;

const state = {
  world: null,
  books: [],
  selected: null,
  yaw: 0,
  pitch: -0.1,
};

function say(text, quiet) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-quiet', !!quiet);
}

/* ------------------------------------------------------------------ books */

function hashHue(id) {
  return (id * 47) % 360;
}

function spineTexture(book, color, ink) {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const shade = ctx.createLinearGradient(0, 0, canvas.width, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.35)');
  shade.addColorStop(0.3, 'rgba(255,255,255,0.08)');
  shade.addColorStop(0.7, 'rgba(255,255,255,0.04)');
  shade.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // the title runs from the head of the book to its foot
  ctx.translate(canvas.width / 2, 0);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.textBaseline = 'middle';
  ctx.font = '500 34px Newsreader, "Iowan Old Style", Palatino, Georgia, serif';
  let title = book.title;
  while (title.length > 4 && ctx.measureText(title).width > 330) {
    title = title.slice(0, -2).trimEnd() + '…';
  }
  ctx.fillText(title, 26, 0);
  const author = (book.authors[0] || '').toUpperCase();
  ctx.font = '600 17px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.globalAlpha = 0.75;
  let shown = author;
  while (shown.length > 3 && ctx.measureText(shown).width > 120) {
    shown = shown.slice(0, -2).trimEnd() + '…';
  }
  ctx.fillText(shown, canvas.height - 26 - ctx.measureText(shown).width, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/* Covers are drawn into a small canvas: bounded GPU memory however large the stored image is,
   and the same pass yields the colour of the binding. */
function loadCover(book, record) {
  const image = new Image();
  image.decoding = 'async';
  image.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 384;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
    record.materials[0].map = texture;
    record.materials[0].color.set(0xffffff);
    record.materials[0].needsUpdate = true;

    const px = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let r = 0, g = 0, b = 0, total = 0;
    for (let i = 0; i < px.length; i += 4 * 97) {
      const max = Math.max(px[i], px[i + 1], px[i + 2]);
      const min = Math.min(px[i], px[i + 1], px[i + 2]);
      const weight = 0.12 + (max - min) / 255;
      r += px[i] * weight; g += px[i + 1] * weight; b += px[i + 2] * weight; total += weight;
    }
    const color = new Color(r / total / 255, g / total / 255, b / total / 255);
    const hsl = {};
    color.getHSL(hsl, SRGBColorSpace);
    hsl.s = Math.min(0.6, Math.max(0.06, hsl.s * 1.15));
    hsl.l = Math.min(0.58, Math.max(0.17, hsl.l));
    color.setHSL(hsl.h, hsl.s, hsl.l, SRGBColorSpace);
    const css = '#' + color.getHexString(SRGBColorSpace);
    record.materials[1].color.copy(color);
    const old = record.materials[4].map;
    record.materials[4].map = spineTexture(book, css, hsl.l > 0.54 ? '#17140f' : '#f1ebdd');
    record.materials[4].needsUpdate = true;
    if (old) {
      old.dispose();
    }
  };
  image.src = book.cover;
}

function makeBook(book) {
  const seed = (book.id * 7) % 17;
  const thickness = 0.022 + seed * 0.0016;
  const height = BOOK_H - ((book.id * 13) % 5) * 0.006;
  const base = `hsl(${hashHue(book.id)} 16% 26%)`;
  const paper = new MeshStandardMaterial({ color: PAPER, roughness: 0.95 });
  // box faces: +x front cover, -x back cover, +y head, -y foot, +z spine, -z fore-edge
  const materials = [
    new MeshStandardMaterial({ color: new Color(base), roughness: 0.78 }),
    new MeshStandardMaterial({ color: new Color(base), roughness: 0.85 }),
    paper,
    paper,
    new MeshStandardMaterial({ map: spineTexture(book, base, '#f1ebdd'), roughness: 0.8 }),
    paper,
  ];
  const mesh = new Mesh(new BoxGeometry(thickness, height, BOOK_D), materials);
  const record = {
    book, mesh, materials, thickness, height,
    home: { position: new Vector3(), quaternion: new Quaternion() },
    target: { position: new Vector3(), quaternion: new Quaternion(), scale: 1 },
    hover: 0,
    entity: null,
  };
  mesh.userData.record = record;
  return record;
}

/* Books stand spine out on shelves that curve around the visitor. */
function shelve(records, scene) {
  const gap = 0.004;
  const total = records.reduce((sum, r) => sum + r.thickness + gap, 0);
  let rows = Math.max(1, Math.min(6, Math.round(Math.sqrt(total / 0.55))));
  const maxArc = RADIUS * Math.PI * 1.5;
  while (rows < 6 && total / rows > maxArc) {
    rows += 1;
  }
  const perRow = Math.ceil(records.length / rows);
  const wood = new MeshStandardMaterial({ color: 0x241d17, roughness: 0.9 });
  const up = new Vector3(0, 1, 0);

  for (let row = 0; row < rows; row++) {
    const slice = records.slice(row * perRow, (row + 1) * perRow);
    if (!slice.length) {
      continue;
    }
    const width = slice.reduce((sum, r) => sum + r.thickness + gap, 0);
    const span = width / RADIUS;
    const y = SHELF_BOTTOM + (rows - 1 - row) * SHELF_GAP;
    let cursor = -span / 2;
    slice.forEach((record) => {
      const step = (record.thickness + gap) / RADIUS;
      const angle = cursor + step / 2;
      cursor += step;
      record.home.position.set(Math.sin(angle) * RADIUS, y + record.height / 2, -Math.cos(angle) * RADIUS);
      record.home.quaternion.setFromAxisAngle(up, -angle);
      record.angle = angle;
      record.mesh.position.copy(record.home.position);
      record.mesh.quaternion.copy(record.home.quaternion);
      record.target.position.copy(record.home.position);
      record.target.quaternion.copy(record.home.quaternion);
    });
    // the board the row stands on, as short straight segments along the curve
    const segments = Math.max(2, Math.ceil(span / 0.12));
    const pad = 0.05 / RADIUS;
    for (let i = 0; i < segments; i++) {
      const a0 = -span / 2 - pad + ((span + 2 * pad) * i) / segments;
      const a1 = -span / 2 - pad + ((span + 2 * pad) * (i + 1)) / segments;
      const mid = (a0 + a1) / 2;
      const r = RADIUS + 0.01;
      const board = new Mesh(new BoxGeometry((a1 - a0) * r * 1.04, 0.018, BOOK_D + 0.05), wood);
      board.position.set(Math.sin(mid) * r, y - 0.009, -Math.cos(mid) * r);
      board.rotation.y = -mid;
      scene.add(board);
    }
  }
}

/* ------------------------------------------------------------- the room */

function buildRoom(world) {
  const scene = world.scene;
  scene.background = new Color(0x121110);
  scene.fog = new Fog(0x121110, 4, 14);
  scene.add(new AmbientLight(0xfff1dc, 0.95));
  const key = new DirectionalLight(0xfff4e2, 1.5);
  key.position.set(0.6, 3.2, 1.6);
  scene.add(key);
  const fill = new DirectionalLight(0xbfd0ff, 0.35);
  fill.position.set(-2, 1.5, 2);
  scene.add(fill);

  const floor = new Mesh(new PlaneGeometry(40, 40), new MeshStandardMaterial({ color: 0x191715, roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  // a click into the room, past the books, puts the open book back
  const backdrop = new Mesh(new SphereGeometry(12, 24, 16), new MeshBasicMaterial({ color: 0x121110, side: BackSide, fog: false }));
  backdrop.position.y = EYE;
  world.createTransformEntity(backdrop).addComponent(RayInteractable);
  backdrop.addEventListener('click', () => select(null));
}

/* ----------------------------------------------------------- selection */

const scratch = { position: new Vector3(), forward: new Vector3(), right: new Vector3(), quaternion: new Quaternion() };
const FACE_VIEWER = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.PI / 2);

function viewer() {
  const camera = state.world.camera;
  camera.getWorldPosition(scratch.position);
  camera.getWorldDirection(scratch.forward);
  scratch.forward.y = 0;
  if (scratch.forward.lengthSq() < 1e-6) {
    scratch.forward.set(0, 0, -1);
  }
  scratch.forward.normalize();
  return scratch;
}

function select(record) {
  const previous = state.selected;
  if (previous && previous !== record) {
    previous.target.position.copy(previous.home.position);
    previous.target.quaternion.copy(previous.home.quaternion);
    previous.target.scale = 1;
    try {
      previous.entity.removeComponent(DistanceGrabbable);
    } catch (e) { /* was not grabbable */ }
  }
  state.selected = record;
  if (!record) {
    card.hidden = true;
    hidePanel();
    return;
  }
  // the book comes to the visitor and turns its front cover towards them
  const v = viewer();
  const immersive = !!state.world.session;
  const distance = immersive ? 0.55 : 0.62;
  record.target.position.copy(v.position).addScaledVector(v.forward, distance);
  record.target.position.y = v.position.y - (immersive ? 0.12 : 0.02);
  const yaw = Math.atan2(-v.forward.x, -v.forward.z);
  record.target.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), yaw + 0.42).multiply(FACE_VIEWER);
  record.target.scale = immersive ? 1.35 : 1.7;
  try {
    record.entity.addComponent(DistanceGrabbable, {
      movementMode: MovementMode.MoveAtSource, translate: true, rotate: true, scale: false,
    });
  } catch (e) { /* grabbing is a bonus */ }

  document.getElementById('card-title').textContent = record.book.title;
  document.getElementById('card-author').textContent = record.book.authors.join(' & ');
  document.getElementById('card-series').textContent = record.book.series;
  document.getElementById('card-open').href = record.book.url;
  card.hidden = immersive;
  showPanel(record, v, yaw, immersive);
}

function openBook(record) {
  const go = () => { window.location.href = record.book.url; };
  if (state.world.session) {
    state.world.session.addEventListener('end', go, { once: true });
    state.world.exitXR();
  } else {
    go();
  }
}

/* In the headset there is no page around the canvas: title and actions float below the book. */
let panel = null;

function panelTexture(record) {
  const canvas = panel.canvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = 'rgba(18,17,16,0.86)';
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, canvas.height, 36);
  ctx.fill();
  ctx.fillStyle = '#b9b2a5';
  ctx.font = '600 24px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(record.book.authors.join(' & ').toUpperCase().slice(0, 48), 44, 62);
  ctx.fillStyle = INK;
  ctx.font = '400 54px Newsreader, "Iowan Old Style", Palatino, Georgia, serif';
  const words = record.book.title.split(/\s+/);
  let line = '', y = 128, lines = 0;
  for (const word of words) {
    if (ctx.measureText(line + ' ' + word).width > canvas.width - 88 && line) {
      ctx.fillText(line, 44, y);
      line = word; y += 60; lines += 1;
      if (lines === 2) { line = ''; break; }
    } else {
      line = line ? line + ' ' + word : word;
    }
  }
  if (line) {
    ctx.fillText(line, 44, y);
  }
  ctx.fillStyle = '#e3b66f';
  ctx.font = '500 26px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.fillText(container.dataset.open + '  →   point at the book and pull the trigger again', 44, canvas.height - 40);
  panel.texture.needsUpdate = true;
}

function showPanel(record, v, yaw, immersive) {
  if (!immersive) {
    hidePanel();
    return;
  }
  if (!panel) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 320;
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    const mesh = new Mesh(new PlaneGeometry(0.5, 0.156), new MeshBasicMaterial({ map: texture, transparent: true, fog: false }));
    state.world.scene.add(mesh);
    panel = { canvas, texture, mesh };
  }
  panelTexture(record);
  panel.mesh.visible = true;
  panel.mesh.position.copy(record.target.position);
  panel.mesh.position.y -= 0.3;
  panel.mesh.rotation.set(-0.3, yaw, 0, 'YXZ');
}

function hidePanel() {
  if (panel) {
    panel.mesh.visible = false;
  }
}

/* ------------------------------------------------------- per-frame motion */

const pulled = new Vector3();

class BookMotion extends createSystem({ books: { required: [RayInteractable] } }) {
  update(delta) {
    const ease = 1 - Math.exp(-delta * 9);
    let pointing = false;
    for (const record of state.books) {
      const entity = record.entity;
      const hovered = entity.hasComponent(Hovered);
      pointing = pointing || hovered;
      if (entity.hasComponent(Grabbed)) {
        continue;       // in the visitor's hand
      }
      const selected = record === state.selected;
      record.hover += ((hovered && !selected ? 1 : 0) - record.hover) * ease;
      const mesh = record.mesh;
      pulled.copy(record.target.position);
      if (!selected && record.hover > 0.001) {
        // a book that is pointed at slides out of its row
        pulled.x -= Math.sin(record.angle) * 0.055 * record.hover;
        pulled.z += Math.cos(record.angle) * 0.055 * record.hover;
      }
      if (mesh.position.distanceToSquared(pulled) > 1e-8) {
        mesh.position.lerp(pulled, ease);
      }
      if (mesh.quaternion.angleTo(record.target.quaternion) > 1e-4) {
        mesh.quaternion.slerp(record.target.quaternion, ease);
      }
      const scale = mesh.scale.x + (record.target.scale - mesh.scale.x) * ease;
      mesh.scale.setScalar(scale);
    }
    container.classList.toggle('is-pointing', pointing);
  }
}

/* -------------------------------------------- looking around without XR */

function browserLook(world) {
  let dragging = false, moved = 0, lastX = 0, lastY = 0;
  const apply = () => {
    if (!world.session) {
      world.camera.rotation.set(state.pitch, state.yaw, 0, 'YXZ');
    }
  };
  container.addEventListener('pointerdown', (e) => {
    dragging = true; moved = 0; lastX = e.clientX; lastY = e.clientY;
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragging || world.session) {
      return;
    }
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    moved += Math.abs(dx) + Math.abs(dy);
    lastX = e.clientX; lastY = e.clientY;
    state.yaw += dx * 0.0032;
    state.pitch = Math.max(-0.7, Math.min(0.7, state.pitch + dy * 0.0026));
    apply();
  });
  window.addEventListener('pointerup', () => { dragging = false; });
  container.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.yaw -= (e.deltaX || e.deltaY) * 0.0012;
    apply();
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { state.yaw += 0.12; apply(); }
    if (e.key === 'ArrowRight') { state.yaw -= 0.12; apply(); }
    if (e.key === 'Escape') { select(null); }
  });
  // a drag is not a click on a book
  return () => moved > 8;
}

/* ------------------------------------------------------------------ start */

async function start() {
  say('…');
  const [world, payload] = await Promise.all([
    World.create(container, {
      xr: { sessionMode: SessionMode.ImmersiveVR, offer: 'none', features: { handTracking: true } },
      render: { fov: 55, near: 0.05, far: 60, camera: { position: [0, EYE, 0] } },
      features: { grabbing: true, locomotion: false, physics: false, spatialUI: false },
    }),
    fetch(container.dataset.books, { credentials: 'same-origin' }).then((response) => {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      return response.json();
    }),
  ]);
  state.world = world;
  buildRoom(world);
  const wasDrag = browserLook(world);
  world.camera.rotation.set(state.pitch, state.yaw, 0, 'YXZ');

  const records = payload.books.map(makeBook);
  shelve(records, world.scene);
  records.forEach((record) => {
    record.entity = world.createTransformEntity(record.mesh).addComponent(RayInteractable);
    record.mesh.addEventListener('click', () => {
      if (wasDrag()) {
        return;
      }
      if (state.selected === record) {
        openBook(record);
      } else {
        select(record);
      }
    });
    loadCover(record.book, record);
  });
  state.books = records;
  world.registerSystem(BookMotion);

  document.getElementById('card-close').addEventListener('click', () => select(null));
  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((supported) => {
      vrButton.hidden = !supported;
    }).catch(() => {});
  }
  vrButton.addEventListener('click', () => {
    select(null);
    world.launchXR();
  });
  say(records.length + ' · ' + document.title.split('|')[0].trim(), false);
  window.setTimeout(() => statusEl.classList.add('is-quiet'), 4000);
  window.__library3d = state;
}

start().catch((error) => {
  console.error(error);
  say('3D: ' + error.message);
});
