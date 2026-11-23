'use strict';

/*
 * A deliberately small DOM double for the app wiring tests. It implements
 * only the surface js/app.js actually uses: element creation, attributes,
 * text content, children, listeners, class lists, and a keyed local storage.
 * It is not a browser emulator; the assertions that depend on real layout
 * behavior live in the static markup tests instead.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

class FakeEl {
  constructor(tag = 'div', id = '') {
    this.tagName = String(tag).toUpperCase();
    this.id = id;
    this.className = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.tabIndex = 0;
    this.style = {};
    this._textContent = '';
    this.attrs = {};
    this.listeners = {};
    this.children = [];
    this.focused = false;
    this.classList = {
      _set: new Set(),
      add: (...names) => names.forEach((n) => this.classList._set.add(n)),
      remove: (...names) => names.forEach((n) => this.classList._set.delete(n)),
      contains: (n) => this.classList._set.has(n)
    };
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }

  set textContent(val) {
    this._textContent = String(val);
    this.children = [];
  }

  get offsetWidth() { return 100; }

  /* Helps the app preserve a selected department across re-renders. */
  get options() { return this.children.slice(); }

  appendChild(node) {
    this.children.push(node);
    return node;
  }

  removeChild(node) {
    const idx = this.children.indexOf(node);
    if (idx >= 0) this.children.splice(idx, 1);
    return node;
  }

  setAttribute(k, v) { this.attrs[k] = String(v); }

  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }

  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }

  addEventListener(type, fn) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }

  fire(type, extra = {}) {
    const event = Object.assign({
      target: this,
      preventDefault() { this.defaultPrevented = true; },
      defaultPrevented: false
    }, extra);
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  }

  focus() { this.focused = true; }
  click() { return this.fire('click'); }
  select() { this.selected = true; }

  /* Depth first search by id, used by tests to find dynamically built nodes. */
  findById(id) {
    if (this.id === id) return this;
    for (const child of this.children) {
      if (child && typeof child.findById === 'function') {
        const found = child.findById(id);
        if (found) return found;
      }
    }
    return null;
  }

  /* All descendant text, flattened. */
  allText() { return this.textContent; }
}

function readProject(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

/*
 * Mounts js/app.js against the fake DOM. Options:
 *   stored: an object written into local storage before the app boots.
 *   confirmResult: what window.confirm returns (default true).
 *   now: an optional fixed Date used for todayLocal().
 */
function mountApp(options = {}) {
  const HTML = readProject('index.html');
  const APP_JS = readProject('js/app.js');
  const engine = require('../../js/forecast-engine.js');
  const policy = require('../../js/policy-tracker.js');
  const department = require('../../js/department.js');
  const fixtures = require('../../data/fixtures.js');
  const thermalLab = options.noLab ? null : require('../../js/thermal-lab.js');

  const els = {};
  const getEl = (id) => {
    if (!els[id]) els[id] = new FakeEl('div', id);
    return els[id];
  };

  /*
   * Seed each element with the attributes present in the real markup, so
   * assertions about ARIA wiring reflect index.html rather than an empty
   * double. Only the id bearing opening tag is parsed; nested tags are
   * irrelevant to the app's getElementById usage.
   */
  for (const match of HTML.matchAll(/<([a-zA-Z][\w-]*)\s([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const el = getEl(match[3]);
    el.tagName = match[1].toUpperCase();
    for (const attr of match[2].matchAll(/([\w:-]+)="([^"]*)"/g)) {
      const [, name, value] = attr;
      if (name === 'class') el.className = value;
      else if (name === 'id') continue;
      else el.setAttribute(name, value);
      if (name === 'hidden') el.hidden = true;
      if (name === 'checked') el.checked = true;
      if (name === 'selected') el.selected = true;
      if (name === 'value') el.value = value;
      if (name === 'tabindex') el.tabIndex = parseInt(value, 10);
    }
  }

  const radioSummer = new FakeEl('input', 'radio-summer');
  radioSummer.value = 'summer';
  radioSummer.checked = true;
  const radioWinter = new FakeEl('input', 'radio-winter');
  radioWinter.value = 'winter';
  radioWinter.checked = false;
  const radios = [radioSummer, radioWinter];

  const store = Object.assign({}, options.stored || {});
  const downloads = [];
  const liveMessages = [];

  /*
   * Observe live region writes before the app boots, so the initial forecast
   * announcement is captured as well as later user triggered messages.
   */
  const liveNode = getEl('live-status');
  const rawSet = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'textContent').set;
  Object.defineProperty(liveNode, 'textContent', {
    get() { return this._textContent; },
    set(val) {
      rawSet.call(this, val);
      if (String(val)) liveMessages.push(String(val));
    },
    configurable: true
  });

  const document = {
    body: new FakeEl('body'),
    getElementById: (id) => getEl(id),
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (ns, tag) => new FakeEl(tag),
    createTextNode: (str) => ({ textContent: String(str) }),
    querySelector: (sel) => {
      if (sel === 'input[name="fixture"]:checked') {
        return radios.find((r) => r.checked) || radioSummer;
      }
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === 'input[name="fixture"]') return radios;
      return [];
    }
  };

  const blobUrls = [];
  const clipboardWrites = [];
  const window = {
    document,
    StemergentForecast: engine,
    StemergentPolicy: policy,
    StemergentDepartment: department,
    StemergentFixtures: fixtures,
    location: { hash: typeof options.hash === 'string' ? options.hash : '', href: 'http://localhost/' },
    navigator: {
      clipboard: {
        writeText: (text) => {
          clipboardWrites.push(String(text));
          return { then: (fn) => { fn(); return { catch: () => ({}) }; }, catch: () => ({}) };
        }
      }
    },
    localStorage: options.noStorage ? undefined : {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    setTimeout: (fn) => { fn(); return 1; },
    confirm: () => options.confirmResult !== false,
    Blob: class Blob {
      constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
    },
    URL: {
      createObjectURL: (blob) => {
        const url = 'blob:mock' + blobUrls.length;
        blobUrls.push({ url, blob });
        return url;
      },
      revokeObjectURL: (url) => {
        blobUrls.forEach((b) => { if (b.url === url) b.revoked = true; });
      }
    }
  };
  if (thermalLab) {
    window.StemergentThermalLab = thermalLab;
  }
  window.history = {
    replaceState: (s, t, url) => {
      const u = String(url);
      const idx = u.indexOf('#');
      window.location.hash = idx === -1 ? '' : u.slice(idx);
    }
  };
  window.window = window;

  const context = vm.createContext({
    window,
    document,
    Blob: window.Blob,
    URL: window.URL,
    Date: options.now ? class FixedDate extends Date {
      constructor(...args) { super(...(args.length ? args : [options.now.getTime()])); }
      static now() { return options.now.getTime(); }
    } : Date,
    Math,
    JSON,
    parseFloat,
    parseInt,
    isFinite,
    String,
    Number,
    Array,
    Object,
    Set
  });
  vm.runInContext(APP_JS, context);

  /* Capture file downloads by watching anchors added to the body. */
  const originalAppend = document.body.appendChild.bind(document.body);
  document.body.appendChild = (node) => {
    if (node.tagName === 'A' && node.getAttribute('download')) {
      const blobUrl = blobUrls.find((b) => b.url === node.getAttribute('href'));
      downloads.push({
        name: node.getAttribute('download'),
        content: blobUrl ? String(blobUrl.blob.parts[0]) : '',
        mime: blobUrl ? blobUrl.blob.type : ''
      });
      node.click();
      return node;
    }
    return originalAppend(node);
  };

  return {
    HTML,
    APP_JS,
    CSS: readProject('css/styles.css'),
    getEl,
    radios,
    store,
    downloads,
    blobUrls,
    liveMessages,
    app: window.StemergentApp,
    engine,
    policy,
    department,
    fixtures,
    lab: thermalLab,
    clipboardWrites,
    location: window.location
  };
}

module.exports = { mountApp, readProject, FakeEl, ROOT };
