const KEYS = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
};

export class Input {
  constructor(canvas, stick) {
    this.look = { x: 0, y: 0 };
    this.zoom = 0;
    this.stick = { x: 0, y: 0 };
    this.down = new Set();
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code in KEYS) e.preventDefault();
      this.down.add(e.code);
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());

    const pointers = new Map();
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    canvas.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const before = pointers.size === 2 ? spread() : 0;
      if (pointers.size === 1) {
        this.look.x += e.clientX - last.x;
        this.look.y += e.clientY - last.y;
      }
      last.x = e.clientX;
      last.y = e.clientY;
      if (pointers.size === 2) this.zoom -= (spread() - before) * 3;
    });
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, (e) => pointers.delete(e.pointerId));
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom += e.deltaY;
    }, { passive: false });

    const knob = stick.firstElementChild;
    const move = (e) => {
      const r = stick.getBoundingClientRect();
      let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
      let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
      const l = Math.max(1, Math.hypot(x, y));
      x /= l;
      y /= l;
      this.stick = { x, y: -y };
      knob.style.translate = `${x * 32}px ${y * 32}px`;
    };
    stick.addEventListener('pointerdown', (e) => {
      stick.setPointerCapture(e.pointerId);
      move(e);
    });
    stick.addEventListener('pointermove', (e) => stick.hasPointerCapture(e.pointerId) && move(e));
    for (const type of ['pointerup', 'pointercancel']) {
      stick.addEventListener(type, () => {
        this.stick = { x: 0, y: 0 };
        knob.style.translate = '';
      });
    }
  }

  /** Movement wanted in camera space, length 0..1, and whether to run. */
  move() {
    let { x, y } = this.stick;
    const pushed = Math.hypot(x, y);
    for (const code of this.down) {
      const k = KEYS[code];
      if (k) {
        x += k[0];
        y += k[1];
      }
    }
    const l = Math.hypot(x, y);
    if (l < 0.12) return { x: 0, y: 0, run: false };
    const scale = l > 1 ? 1 / l : 1;
    return { x: x * scale, y: y * scale, run: this.down.has('ShiftLeft') || this.down.has('ShiftRight') || pushed > 0.97 };
  }

  takeLook() {
    const look = { ...this.look, zoom: this.zoom };
    this.look.x = this.look.y = this.zoom = 0;
    return look;
  }
}
