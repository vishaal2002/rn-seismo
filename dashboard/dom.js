// DOM helpers. Text is always set as text nodes, never as HTML, because
// component names and URLs come from the app under test.
import {animate} from '/vendor/anime.js';

const SVG = 'http://www.w3.org/2000/svg';

function build(node, props, children) {
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}
export const el = (tag, props = {}, ...children) => build(document.createElement(tag), props, children);
export const svg = (tag, props = {}, ...children) => build(document.createElementNS(SVG, tag), props, children);

/** Replaces everything inside `node`, skipping absent children. */
export const fill = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter(child => child != null && child !== false));

/** A Phosphor icon from the vendored sprite. */
export const icon = name => svg('svg', {class: 'icon', 'aria-hidden': 'true'}, svg('use', {href: `/vendor/icons.svg#${name}`}));

/** Milliseconds as a developer would say them: no false decimals. */
export function ms(value) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  const abs = Math.abs(value);
  if (abs < 0.05) return '0 ms';
  const sign = value < 0 ? '-' : '';
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} s`;
  return `${sign}${abs >= 10 ? Math.round(abs) : abs.toFixed(1)} ms`;
}

export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A time set large: the number, then its unit smaller. */
export function figure(value) {
  const [number, unit] = ms(value).split(' ');
  return [number, el('small', {}, ` ${unit}`)];
}

/** Counts a number from one value to another, so a change is seen as a change. */
export function countTo(node, from, to, format = ms) {
  const write = value => fill(node, format(value));
  if (still() || Math.abs(from - to) < 0.5) {
    write(to);
    return;
  }
  const state = {value: from};
  animate(state, {value: to, duration: 620, ease: 'outExpo', onUpdate: () => write(state.value), onComplete: () => write(to)});
}

/** A choice between a few views, all of them visible. `choices` is [value, label] pairs. */
export const segmented = (label, choices, current, onPick) => el('div', {class: 'segmented', role: 'group', 'aria-label': label},
  choices.map(([value, text]) => el('button', {type: 'button', 'aria-pressed': String(value === current), onclick: () => value !== current && onPick(value)}, text)));

const tip = document.getElementById('tip');

/** Shows `content()` beside the pointer, or beside the element when it is reached by keyboard. */
export function hint(node, content) {
  const place = (x, y) => {
    const {offsetWidth: width, offsetHeight: height} = tip;
    tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - width - 8))}px`;
    tip.style.top = `${y + 18 + height > innerHeight ? Math.max(8, y - height - 12) : y + 18}px`;
  };
  const show = (x, y) => {
    fill(tip, content());
    tip.hidden = false;
    place(x, y);
  };
  const hide = () => { tip.hidden = true; };
  // Browsers put SVG elements with a focus listener in the tab order. Only those meant to be there should be.
  if (node instanceof SVGElement && !node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
  node.addEventListener('pointerenter', event => show(event.clientX, event.clientY));
  node.addEventListener('pointermove', event => place(event.clientX, event.clientY));
  node.addEventListener('pointerleave', hide);
  node.addEventListener('focus', () => {
    if (!node.matches(':focus-visible')) return;
    const box = node.getBoundingClientRect();
    show(box.left, box.bottom - 12);
  });
  node.addEventListener('blur', hide);
  node.addEventListener('click', hide);
  return node;
}

let toastTimer;
export function toast(text) {
  const node = document.getElementById('toast');
  node.textContent = text;
  node.dataset.open = '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { delete node.dataset.open; }, 3200);
}
