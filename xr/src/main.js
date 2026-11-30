// The Press theme's two views of the library, the pile ("stack") and the grid, with the books as real
// three-dimensional objects. Built with the Immersive Web SDK (https://iwsdk.dev): mouse, wheel, touch
// and keyboard in any browser, controllers in an immersive VR session (browsers require HTTPS for that).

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
  Euler,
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
const viewButtons = Array.from(document.querySelectorAll('[data-view]'));

const SERIF = 'Newsreader, "Iowan Old Style", Palatino, Georgia, serif';
const SANS = '-apple-system, "Helvetica Neue", Arial, sans-serif';
const PAPER = 0xe9e2d0;
const EYE = 1.5;             // height of the browser camera, metres
const BOOK_H = 0.215;
const BOOK_D = 0.15;         // width of a cover
const UP = new Vector3(0, 1, 0);

// orientations of a book whose box is: x thickness (+x front cover), y height, z cover width (+z spine)
const LYING = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);   // spine to the viewer, cover up
const yawQ = (angle) => new Quaternion().setFromAxisAngle(UP, angle);
const STANDING = (turn, tilt = 0) =>                                                  // cover to the viewer, spine left
  yawQ(turn - Math.PI / 2).multiply(new Quaternion().setFromEuler(new Euler(0, 0, -tilt)));

const state = {
  world: null,
  books: [],
  view: 'stack',
  active: 0,          // stack: the book that stands
  scroll: 0,          // grid: first visible row (fractional while moving)
  scrollTarget: 0,
  cols: 6,
  selected: null,     // a book taken off the grid in VR
  pointer: { x: 0, y: 0 },
};

function say(text) {
  statusEl.textContent = text;
  statusEl.classList.remove('is-quiet');
  window.clearTimeout(say.timer);
  say.timer = window.setTimeout(() => statusEl.classList.add('is-quiet'), 4500);
}

const immersive = () => !!(state.world && state.world.session);

/* ------------------------------------------------------------------ books */

function fit(ctx, text, width) {
  let shown = text;
  while (shown.length > 3 && ctx.measureText(shown).width > width) {
    shown = shown.slice(0, -2).trimEnd() + '…';
  }
  return shown;
}

function spineTexture(book, color, ink) {
  const canvas = document.createElement('canvas');
  // the texture has the proportions of the spine, so thin books get small type, not squashed type
  canvas.width = Math.max(20, Math.min(180, Math.round(512 * BOOK_D * (book.thickness || 0.2) / BOOK_H)));
  canvas.height = 512;
  const size = Math.min(36, canvas.width * 0.5);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const shade = ctx.createLinearGradient(0, 0, canvas.width, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.32)');
  shade.addColorStop(0.3, 'rgba(255,255,255,0.08)');
  shade.addColorStop(0.7, 'rgba(255,255,255,0.04)');
  shade.addColorStop(1, 'rgba(0,0,0,0.36)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // the title runs from the head of the book to its foot, like on the theme's CSS spines
  ctx.translate(canvas.width / 2, 0);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = ink;
  ctx.textBaseline = 'middle';
  ctx.font = `500 ${size}px ${SERIF}`;
  ctx.fillText(fit(ctx, book.title, 320), 28, 0);
  ctx.font = `600 ${Math.min(16, size * 0.55)}px ${SANS}`;
  ctx.globalAlpha = 0.72;
  const author = fit(ctx, (book.authors[0] || '').toUpperCase(), 118);
  ctx.fillText(author, canvas.height - 28 - ctx.measureText(author).width, 0);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/* title and author under a book of the grid */
function captionMesh(book) {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ece6da';
  ctx.font = `400 34px ${SERIF}`;
  const words = book.title.split(/\s+/);
  let line = '', y = 4, lines = 0;
  for (const word of words) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width > canvas.width - 8 && line) {
      lines += 1;
      if (lines === 2) {
        line = fit(ctx, line + ' ' + word, canvas.width - 8);
        break;
      }
      ctx.fillText(line, 0, y);
      y += 38;
      line = word;
    } else {
      line = next;
    }
  }
  ctx.fillText(fit(ctx, line, canvas.width - 8), 0, y);
  ctx.fillStyle = '#b9b2a5';
  ctx.font = `400 24px ${SANS}`;
  ctx.fillText(fit(ctx, book.authors.join(' & '), canvas.width - 8), 0, y + 44);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  const mesh = new Mesh(new PlaneGeometry(0.186, 0.062),
    new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
  mesh.visible = false;
  return mesh;
}

/* Covers are drawn into a small canvas: bounded GPU memory however large the stored image is,
   and the same pass yields the colour of the binding (the rule of the theme's CSS books). */
function loadCover(record) {
  const book = record.book;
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
    texture.anisotropy = 8;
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
    const color = new Color().setRGB(r / total / 255, g / total / 255, b / total / 255, SRGBColorSpace);
    const hsl = {};
    color.getHSL(hsl, SRGBColorSpace);
    hsl.s = Math.min(0.6, Math.max(0.06, hsl.s * 1.15));
    hsl.l = Math.min(0.6, Math.max(0.17, hsl.l));
    color.setHSL(hsl.h, hsl.s, hsl.l, SRGBColorSpace);
    record.color = color.clone();
    record.materials[1].color.copy(color);
    const old = record.materials[4].map;
    record.materials[4].map = spineTexture(book, '#' + color.getHexString(SRGBColorSpace), hsl.l > 0.54 ? '#17140f' : '#f1ebdd');
    record.materials[4].needsUpdate = true;
    if (old) {
      old.dispose();
    }
    if (state.books[state.active] === record) {
      glow(record);
    }
  };
  image.src = book.cover;
}

function makeBook(book, index) {
  const seed = (book.id * 7) % 17;
  // as thick as its page count makes it (cps/pagecount.py), in the proportions of the CSS volumes
  const thickness = BOOK_D * (book.thickness || 0.2);
  const base = `hsl(${(seed * 47) % 360} 16% 24%)`;
  const paper = new MeshStandardMaterial({ color: PAPER, roughness: 0.95 });
  // box faces: +x front cover, -x back cover, +y head, -y foot, +z spine, -z fore-edge
  const materials = [
    new MeshStandardMaterial({ color: new Color(base), roughness: 0.72 }),
    new MeshStandardMaterial({ color: new Color(base), roughness: 0.85 }),
    paper,
    paper,
    new MeshStandardMaterial({ map: spineTexture(book, base, '#f1ebdd'), roughness: 0.8 }),
    paper,
  ];
  const mesh = new Mesh(new BoxGeometry(thickness, BOOK_H, BOOK_D), materials);
  mesh.position.set(0, EYE - 0.6, -1.4);
  mesh.scale.setScalar(0.6);
  const record = {
    book, index, mesh, materials, thickness,
    caption: captionMesh(book),
    target: { position: new Vector3(), quaternion: new Quaternion(), scale: 1, shown: true },
    captionAt: new Vector3(),
    angle: 0,
    drift: ((book.id * 37) % 31 - 15) / 15,
    hover: 0,
    entity: null,
    color: null,
  };
  return record;
}

/* ------------------------------------------------------------ the layouts */

/* Where the views sit. A browser looks through a camera at eye height; in a headset the books are
   placed where hands are. */
function stage() {
  return immersive() ? { y: 1.22, stackZ: -0.72, stackX: 0.12, radius: 1.3 }
    : { y: EYE - 0.012, stackZ: -0.64, stackX: state.narrow ? 0 : 0.2, radius: 1.3 };
}

/* The pile: every book lies spine out, the one in focus stands up and shows its cover. */
function layoutStack() {
  const s = stage();
  const books = state.books;
  const a = state.active;
  const gap = 0.0035;
  const clear = BOOK_H / 2 + 0.022;
  const reach = 14;
  const centre = state.narrow && !immersive() ? s.y + 0.07 : s.y;

  const place = (record, y, distance) => {
    const t = record.target;
    t.shown = distance <= reach;
    t.scale = 1;
    // lying books are pushed back so that their spines share a plane with the standing book's middle
    t.position.set(s.stackX + record.drift * 0.011, y, s.stackZ - BOOK_D / 2);
    t.quaternion.copy(yawQ(record.drift * 0.03)).multiply(LYING);
  };
  let cursor = centre + clear;
  for (let i = a - 1; i >= 0; i--) {
    const record = books[i];
    place(record, cursor + record.thickness / 2, a - i);
    if (a - i <= reach) {
      cursor += record.thickness + gap;
    }
  }
  cursor = centre - clear;
  for (let i = a + 1; i < books.length; i++) {
    const record = books[i];
    place(record, cursor - record.thickness / 2, i - a);
    if (i - a <= reach) {
      cursor -= record.thickness + gap;
    }
  }
  const active = books[a];
  active.target.shown = true;
  active.target.scale = 1;
  active.target.position.set(s.stackX, centre, s.stackZ);
  active.target.quaternion.copy(STANDING(0.56, 0.07));
}

/* The grid: standing books, a little turned, on a wall that bends around the viewer. */
function layoutGrid() {
  const s = stage();
  const cols = state.cols;
  const pitchX = 0.25 / s.radius;         // angle between two columns
  const pitchY = 0.365;
  const top = s.y + (immersive() ? 0.42 : 0.3);
  const rowsShown = immersive() ? 3 : 3.4;
  state.books.forEach((record, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const angle = (col - (cols - 1) / 2) * pitchX;
    const y = top - (row - state.scroll) * pitchY;
    const t = record.target;
    record.angle = angle;
    t.shown = row - state.scroll > -1.4 && row - state.scroll < rowsShown + 0.6;
    t.scale = 1;
    t.position.set(Math.sin(angle) * s.radius, y, -Math.cos(angle) * s.radius);
    t.quaternion.copy(yawQ(-angle)).multiply(STANDING(0.46));
    record.captionAt.set(Math.sin(angle) * (s.radius - 0.004), y - BOOK_H / 2 - 0.048, -Math.cos(angle) * (s.radius - 0.004));
  });
  state.rows = Math.ceil(state.books.length / cols);
  state.maxScroll = Math.max(0, state.rows - Math.floor(rowsShown));
}

function layout() {
  if (state.view === 'stack') {
    layoutStack();
  } else {
    layoutGrid();
  }
  if (state.selected) {
    hold(state.selected);
  }
}

function columns() {
  const camera = state.world.camera;
  if (immersive()) {
    return 8;
  }
  const horizontal = 2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
  return Math.max(2, Math.min(9, Math.floor((horizontal * 0.96 * 1.3) / 0.25)));
}

/* ------------------------------------------------------------- moving on */

function describe() {
  const record = state.selected || (state.view === 'stack' ? state.books[state.active] : null);
  const show = !!record && !immersive();
  card.hidden = !show;
  card.classList.toggle('is-stack', state.view === 'stack');
  if (record) {
    document.getElementById('card-index').textContent = String(record.index + 1).padStart(2, '0');
    document.getElementById('card-total').textContent = '/ ' + state.books.length;
    document.getElementById('card-title').textContent = record.book.title;
    document.getElementById('card-author').textContent = record.book.authors.join(' & ');
    document.getElementById('card-series').textContent = record.book.series;
    document.getElementById('card-open').href = record.book.url;
    // restart the entrance of the text, as the theme does when the pile moves on
    card.classList.remove('is-fresh');
    void card.offsetWidth;
    card.classList.add('is-fresh');
  }
  panel(record);
}

/* the room takes on a glow in the colour of the book in focus */
function glow(record) {
  const color = record && record.color ? record.color : new Color(0x221e1a);
  const rgb = [color.r, color.g, color.b].map((v) => Math.round(Math.pow(v, 1 / 2.2) * 0.42 * 255));
  document.body.style.setProperty('--l3d-glow', rgb.join(', '));
}

function setActive(index) {
  index = Math.max(0, Math.min(state.books.length - 1, index));
  if (index === state.active) {
    return;
  }
  state.active = index;
  layout();
  describe();
  glow(state.books[index]);
}

function setScroll(rows) {
  state.scrollTarget = Math.max(0, Math.min(state.maxScroll || 0, rows));
}

function setView(view, remember) {
  state.view = view === 'grid' ? 'grid' : 'stack';
  viewButtons.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === state.view)));
  document.body.dataset.view = state.view;
  if (remember) {
    try {
      window.localStorage.setItem('press.view.3d', state.view);
    } catch (e) { /* private mode */ }
  }
  release();
  state.cols = columns();
  if (state.view === 'grid') {
    // open the grid on the row of the book that was in focus
    state.scroll = state.scrollTarget = Math.max(0, Math.floor(state.active / state.cols) - 1);
    layoutGrid();
    setScroll(state.scrollTarget);
    state.scroll = state.scrollTarget;
  }
  layout();
  describe();
  glow(state.view === 'stack' ? state.books[state.active] : null);
}

function openBook(record) {
  const go = () => { window.location.href = record.book.url; };
  if (immersive()) {
    state.world.session.addEventListener('end', go, { once: true });
    state.world.exitXR();
  } else {
    go();
  }
}

/* In a headset a book of the grid is first taken in hand: it comes to the visitor and can be grabbed. */
const scratch = { position: new Vector3(), forward: new Vector3() };

function hold(record) {
  const camera = state.world.camera;
  camera.getWorldPosition(scratch.position);
  camera.getWorldDirection(scratch.forward);
  scratch.forward.y = 0;
  if (scratch.forward.lengthSq() < 1e-6) {
    scratch.forward.set(0, 0, -1);
  }
  scratch.forward.normalize();
  const yaw = Math.atan2(-scratch.forward.x, -scratch.forward.z);
  record.target.shown = true;
  record.target.scale = 1.3;
  record.target.position.copy(scratch.position).addScaledVector(scratch.forward, 0.52);
  record.target.position.y = scratch.position.y - 0.14;
  record.target.quaternion.copy(yawQ(yaw)).multiply(STANDING(0.4, 0.05));
}

function take(record) {
  release();
  state.selected = record;
  try {
    record.entity.addComponent(DistanceGrabbable, {
      movementMode: MovementMode.MoveAtSource, translate: true, rotate: true, scale: false,
    });
  } catch (e) { /* grabbing is a bonus */ }
  layout();
  describe();
}

function release() {
  const record = state.selected;
  if (!record) {
    return;
  }
  state.selected = null;
  try {
    record.entity.removeComponent(DistanceGrabbable);
  } catch (e) { /* was not grabbable */ }
  layout();
  describe();
}

function clicked(record) {
  if (state.selected === record) {
    openBook(record);
  } else if (state.view === 'stack') {
    if (record.index === state.active) {
      openBook(record);
    } else {
      setActive(record.index);
    }
  } else if (immersive()) {
    take(record);
  } else {
    openBook(record);
  }
}

/* -------------------------------------- the text beside the book, in VR */

let board = null;

function panel(record) {
  if (!immersive() || !record) {
    if (board) {
      board.mesh.visible = false;
    }
    return;
  }
  if (!board) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    const mesh = new Mesh(new PlaneGeometry(0.46, 0.23), new MeshBasicMaterial({ map: texture, transparent: true }));
    state.world.scene.add(mesh);
    board = { canvas, texture, mesh };
  }
  const ctx = board.canvas.getContext('2d');
  const w = board.canvas.width;
  ctx.clearRect(0, 0, w, board.canvas.height);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#e3b66f';
  ctx.font = `600 26px ${SANS}`;
  ctx.fillText(String(record.index + 1).padStart(2, '0') + '  / ' + state.books.length, 0, 6);
  ctx.fillStyle = '#b9b2a5';
  ctx.fillText(fit(ctx, record.book.authors.join(' & ').toUpperCase(), w), 0, 74);
  ctx.fillStyle = '#ece6da';
  ctx.font = `400 78px ${SERIF}`;
  let line = '', y = 124, lines = 0;
  for (const word of record.book.title.split(/\s+/)) {
    const next = line ? line + ' ' + word : word;
    if (ctx.measureText(next).width > w && line) {
      ctx.fillText(line, 0, y);
      y += 84; lines += 1; line = word;
      if (lines === 2) {
        break;
      }
    } else {
      line = next;
    }
  }
  ctx.fillText(fit(ctx, line, w), 0, y);
  ctx.fillStyle = '#857f74';
  ctx.font = `400 28px ${SANS}`;
  ctx.fillText(container.dataset.open + ':  ' + container.dataset.hint, 0, board.canvas.height - 44);
  board.texture.needsUpdate = true;
  board.mesh.visible = true;
  if (state.selected) {
    board.mesh.position.copy(record.target.position);
    board.mesh.position.y -= 0.3;
    board.mesh.quaternion.copy(record.target.quaternion).multiply(yawQ(Math.PI / 2 - 0.4));
  } else {
    const s = stage();
    board.mesh.position.set(s.stackX - 0.47, s.y, s.stackZ + 0.02);
    board.mesh.quaternion.copy(yawQ(0.32));
  }
}

/* ------------------------------------------------------- per-frame motion */

const goal = new Vector3();
let stick = 0;

class BookMotion extends createSystem({ books: { required: [RayInteractable] } }) {
  update(delta) {
    const ease = 1 - Math.exp(-delta * 7.5);
    const quick = 1 - Math.exp(-delta * 12);
    const world = state.world;

    // entering or leaving the headset moves the views to where they belong
    if (!!world.session !== state.wasImmersive) {
      state.wasImmersive = !!world.session;
      state.onSession();
    }

    // thumbsticks page through the pile and scroll the grid
    if (world.session) {
      let y = 0;
      for (const source of world.session.inputSources) {
        const axes = source.gamepad ? source.gamepad.axes : null;
        if (axes && axes.length >= 4 && Math.abs(axes[3]) > Math.abs(y)) {
          y = axes[3];
        }
      }
      if (state.view === 'stack') {
        // one push, one book; holding the stick keeps going at a reading pace
        stick -= delta;
        if (Math.abs(y) > 0.6 && stick <= 0) {
          setActive(state.active + (y > 0 ? 1 : -1));
          stick = 0.5;
        } else if (Math.abs(y) < 0.3) {
          stick = 0;
        }
      } else if (Math.abs(y) > 0.15) {
        setScroll(state.scrollTarget + y * delta * 3.2);
      }
    } else {
      // the camera leans a little after the pointer: the books are objects, not pictures
      const camera = world.camera;
      camera.rotation.set(
        camera.rotation.x + (-state.pointer.y * 0.035 - camera.rotation.x) * quick,
        camera.rotation.y + (-state.pointer.x * 0.05 - camera.rotation.y) * quick, 0, 'YXZ');
    }

    if (state.view === 'grid' && Math.abs(state.scrollTarget - state.scroll) > 1e-4) {
      state.scroll += (state.scrollTarget - state.scroll) * quick;
      layoutGrid();
      if (state.selected) {
        hold(state.selected);
      }
    }

    let pointing = false;
    const grid = state.view === 'grid';
    for (const record of state.books) {
      const { mesh, target, entity, caption } = record;
      const held = record === state.selected;
      const hovered = entity.hasComponent(Hovered);
      if (target.shown !== mesh.visible) {
        if (target.shown) {
          // arrives from where it would have been, slightly small, and grows into place
          mesh.position.copy(target.position);
          mesh.position.y -= 0.06;
          mesh.quaternion.copy(target.quaternion);
          mesh.scale.setScalar(0.55);
        }
        mesh.visible = target.shown;
      }
      caption.visible = grid && target.shown && !held;
      if (caption.visible) {
        caption.position.copy(record.captionAt);
        caption.rotation.set(0, -record.angle, 0);
      }
      if (!mesh.visible || entity.hasComponent(Grabbed)) {
        continue;
      }
      pointing = pointing || hovered;
      const lift = hovered && !held && (grid || record.index !== state.active) ? 1 : 0;
      record.hover += (lift - record.hover) * quick;
      goal.copy(target.position);
      if (record.hover > 0.001) {
        if (grid) {
          // a book of the grid comes forward and turns its cover to the viewer
          goal.x -= Math.sin(record.angle) * 0.07 * record.hover;
          goal.z += Math.cos(record.angle) * 0.07 * record.hover;
          goal.y += 0.012 * record.hover;
        } else {
          goal.z += 0.03 * record.hover;      // a book of the pile slides out
        }
      }
      mesh.position.lerp(goal, ease);
      if (grid && record.hover > 0.001 && !held) {
        mesh.quaternion.slerp(yawQ(-record.angle).multiply(STANDING(0.46 - 0.3 * record.hover)), ease);
      } else {
        mesh.quaternion.slerp(target.quaternion, ease);
      }
      mesh.scale.setScalar(mesh.scale.x + (target.scale - mesh.scale.x) * ease);
    }
    container.classList.toggle('is-pointing', pointing);
  }
}

/* ------------------------------------------------- wheel, touch and keys */

function controls() {
  let wheel = 0, wheelAt = 0;
  container.addEventListener('wheel', (e) => {
    e.preventDefault();
    const amount = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    if (state.view === 'grid') {
      setScroll(state.scrollTarget + amount * 0.0034);
      return;
    }
    // one notch, or one flick on a trackpad, is one book
    const now = performance.now();
    if (now - wheelAt > 220) {
      wheel = 0;
    }
    wheelAt = now;
    wheel += amount;
    if (Math.abs(wheel) > 48) {
      setActive(state.active + (wheel > 0 ? 1 : -1));
      wheel = -Math.sign(wheel) * 160;      // the rest of the gesture's momentum is swallowed
    }
  }, { passive: false });

  let touch = null;
  container.addEventListener('touchstart', (e) => {
    touch = e.touches.length === 1 ? { y: e.touches[0].clientY, last: e.touches[0].clientY, moved: 0 } : null;
  }, { passive: true });
  container.addEventListener('touchmove', (e) => {
    if (!touch) {
      return;
    }
    const y = e.touches[0].clientY;
    touch.moved += Math.abs(y - touch.last);
    if (state.view === 'grid') {
      setScroll(state.scrollTarget - (y - touch.last) * 0.0052);
      state.scroll = state.scrollTarget;
      layoutGrid();
    }
    touch.last = y;
    e.preventDefault();
  }, { passive: false });
  container.addEventListener('touchend', (e) => {
    if (touch && state.view === 'stack') {
      const dy = e.changedTouches[0].clientY - touch.y;
      if (Math.abs(dy) > 24) {
        setActive(state.active + (dy < 0 ? 1 : -1));    // one swipe, one book
      }
    }
    state.dragged = !!touch && touch.moved > 10;
    touch = null;
  });

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') {
      state.pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      state.pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const step = { ArrowDown: 1, j: 1, PageDown: state.view === 'grid' ? 3 : 5, ArrowUp: -1, k: -1, PageUp: state.view === 'grid' ? -3 : -5 }[e.key];
    if (step) {
      e.preventDefault();
      if (state.view === 'grid') {
        setScroll(Math.round(state.scrollTarget) + step);
      } else {
        setActive(state.active + step);
      }
    } else if (e.key === 'Enter' && state.view === 'stack') {
      openBook(state.books[state.active]);
    } else if (e.key === 'Escape') {
      release();
    }
  });
  window.addEventListener('resize', () => {
    state.narrow = window.innerWidth < 760;
    const cols = columns();
    if (cols !== state.cols) {
      state.cols = cols;
    }
    layout();
  });
}

/* ------------------------------------------------------------------ start */

function buildRoom(world) {
  const scene = world.scene;
  scene.background = null;                         // the page behind the canvas supplies colour and glow
  scene.add(new AmbientLight(0xfff1dc, 1.05));
  const key = new DirectionalLight(0xfff4e2, 1.7);
  key.position.set(0.8, 2.6, 2.2);
  scene.add(key);
  const fill = new DirectionalLight(0xbfd0ff, 0.4);
  fill.position.set(-2, 1.2, 1.5);
  scene.add(fill);
  // in the headset there is no page behind the canvas: a dark room, and a place to point at to let go
  const backdrop = new Mesh(new SphereGeometry(9, 24, 16),
    new MeshBasicMaterial({ color: 0x121110, side: BackSide, transparent: true, opacity: 0 }));
  backdrop.position.y = EYE;
  world.createTransformEntity(backdrop).addComponent(RayInteractable);
  backdrop.addEventListener('click', () => release());
  state.backdrop = backdrop;
}

async function start() {
  const [world, payload] = await Promise.all([
    World.create(container, {
      xr: { sessionMode: SessionMode.ImmersiveVR, offer: 'none', features: { handTracking: true } },
      render: { fov: 50, near: 0.05, far: 40, camera: { position: [0, EYE, 0] } },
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
  state.narrow = window.innerWidth < 760;
  world.renderer.setClearColor(0x000000, 0);
  buildRoom(world);
  controls();

  state.books = payload.books.map(makeBook);
  if (!state.books.length) {
    say(container.dataset.empty);
    return;
  }
  state.books.forEach((record) => {
    record.entity = world.createTransformEntity(record.mesh).addComponent(RayInteractable);
    record.mesh.visible = false;
    world.scene.add(record.caption);
    record.mesh.addEventListener('click', () => {
      if (state.dragged) {
        state.dragged = false;
        return;
      }
      clicked(record);
    });
    loadCover(record);
  });
  world.registerSystem(BookMotion);

  const wanted = new URLSearchParams(window.location.search).get('view') ||
    (() => { try { return window.localStorage.getItem('press.view.3d'); } catch (e) { return null; } })();
  setView(wanted || 'stack', false);
  viewButtons.forEach((button) => button.addEventListener('click', () => setView(button.dataset.view, true)));
  document.getElementById('card-open').addEventListener('click', (e) => {
    const record = state.selected || state.books[state.active];
    if (record) {
      e.preventDefault();
      openBook(record);
    }
  });

  if (navigator.xr && navigator.xr.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((supported) => {
      vrButton.hidden = !supported;
    }).catch(() => {});
  }
  vrButton.addEventListener('click', () => world.launchXR());
  state.wasImmersive = false;
  state.onSession = () => {
    // the page text gives way to the board beside the book, and the room closes around the visitor
    state.backdrop.material.opacity = immersive() ? 1 : 0;
    release();
    state.cols = columns();
    if (state.view === 'grid') {
      setView('grid', false);
    }
    layout();
    describe();
  };

  say(container.dataset.help);
  window.__library3d = state;
}

start().catch((error) => {
  console.error(error);
  statusEl.textContent = '3D: ' + error.message;
  statusEl.classList.remove('is-quiet');
});
