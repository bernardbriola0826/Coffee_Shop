// Shared helpers. All dynamic content is inserted via textContent/append (never innerHTML) to prevent XSS.
export const $ = (sel, root = document) => root.querySelector(sel);

export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k in n && k !== 'list') n[k] = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
}

export const config = { storeName: 'Store', currency: 'USD', locale: 'en-US', minLeadMinutes: 15, deliveryFeeCents: 0 };
let nf = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export async function loadConfig() {
  try {
    const j = await (await fetch('/api/public/config')).json();
    Object.assign(config, j.data);
    nf = new Intl.NumberFormat(config.locale, { style: 'currency', currency: config.currency });
  } catch { /* defaults */ }
  return config;
}
export const money = (c) => nf.format((c ?? 0) / 100);
export const centsToInput = (c) => ((c ?? 0) / 100).toFixed(2);
export const toCents = (v) => { const n = Number(String(v).replace(/,/g, '').trim()); return Number.isFinite(n) && String(v).trim() !== '' ? Math.round(n * 100) : NaN; };
export const fmtDate = (d) => new Date(d).toLocaleString(config.locale, { dateStyle: 'medium', timeStyle: 'short' });
export const timeAgo = (d) => { const m = Math.floor((Date.now() - new Date(d).getTime()) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago'; };
export const uid = (bytes = 18) => { const a = new Uint8Array(bytes); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ───── API client (cookie session + CSRF header) ─────
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
function friendly(e) {
  if (!e) return 'Something went wrong';
  if (e.code === 'VALIDATION_ERROR' && e.details?.fieldErrors) {
    const [k, v] = Object.entries(e.details.fieldErrors)[0] ?? [];
    if (k) return `${k}: ${v?.[0] ?? 'invalid'}`;
  }
  if (e.code === 'LOGIN_LOCKED') return `Too many attempts. Try again in ${Math.ceil((e.details?.retryAfterSeconds ?? 60) / 60)} min.`;
  return e.message || 'Something went wrong';
}
export class Api {
  constructor() { this.csrf = null; }
  async call(method, path, body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    let res;
    try { res = await fetch(path, { method, headers, credentials: 'same-origin', body: body !== undefined ? JSON.stringify(body) : undefined }); }
    catch { throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection.'); }
    if (res.status === 204) return null;
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? 'ERROR', friendly(json?.error), json?.error?.details);
    return json?.data ?? json;
  }
  get(p) { return this.call('GET', p); }
  post(p, b) { return this.call('POST', p, b ?? {}); }
  patch(p, b) { return this.call('PATCH', p, b ?? {}); }
  put(p, b) { return this.call('PUT', p, b ?? {}); }
  del(p) { return this.call('DELETE', p); }
}

// ───── UI atoms ─────
export function toast(msg, kind = '') {
  const t = el('div', { class: 'toast ' + kind, role: 'status' }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 6000 : 3200);
}
export const badge = (text, kind = '') => el('span', { class: 'badge ' + kind }, text);
const STATUS = { HELD: ['Held', 'gray'], PENDING_PAYMENT: ['Awaiting payment', 'warn'], PENDING: ['New', ''], PREPARING: ['Preparing', 'warn'], READY: ['Ready', 'ok'], COMPLETED: ['Completed', 'ok'], CANCELLED: ['Cancelled', 'bad'] };
export const statusBadge = (s) => badge(...(STATUS[s] ?? [s, 'gray']));

export function modal(title, content, { wide = false, onClose } = {}) {
  const bg = el('div', { class: 'modal-bg' });
  const onKey = (e) => { if (e.key === 'Escape' && bg === [...document.querySelectorAll('.modal-bg')].pop()) close(); };
  const close = () => { bg.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  const body = el('div', { class: 'modal-body' }, content);
  bg.append(el('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' },
    el('header', null, el('h3', null, title), el('button', { class: 'sm', type: 'button', 'aria-label': 'Close', onclick: close }, '✕')), body));
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(bg);
  return { close, body, el: bg };
}

export function confirmModal(message, { confirmLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const m = modal('Please confirm', el('p', null, message), { onClose: () => finish(false) });
    m.body.append(el('div', { class: 'row mt', style: undefined },
      el('button', { type: 'button', onclick: () => { finish(false); m.close(); } }, 'Cancel'),
      el('button', { type: 'button', class: danger ? 'danger solid' : 'primary', onclick: () => { finish(true); m.close(); } }, confirmLabel)));
  });
}

/** Generic form dialog. field types: text, email, password, number, money (cents), select, checkbox, multicheck, textarea. */
export function formModal({ title, fields, submitLabel = 'Save', onSubmit, wide = false, intro }) {
  const err = el('div', { class: 'form-error', role: 'alert' });
  const inputs = {};
  const rows = fields.map((f) => {
    const id = 'f_' + f.name;
    let input;
    if (f.type === 'select') input = el('select', { id }, f.options.map((o) => el('option', { value: o.value, selected: String(o.value) === String(f.value ?? '') }, o.label)));
    else if (f.type === 'textarea') input = el('textarea', { id, rows: 5, value: f.value ?? '' });
    else if (f.type === 'checkbox') input = el('input', { id, type: 'checkbox', checked: !!f.value });
    else if (f.type === 'multicheck') input = el('div', null, f.options.map((o) => el('label', { class: 'inline' }, el('input', { type: 'checkbox', value: o.value, checked: (f.value ?? []).includes(o.value) }), o.label)));
    else input = el('input', { id, type: f.type === 'money' ? 'text' : f.type ?? 'text', value: f.type === 'money' && f.value != null ? centsToInput(f.value) : f.value ?? '', required: !!f.required, ...(f.attrs ?? {}) });
    inputs[f.name] = input;
    return f.type === 'checkbox'
      ? el('label', { class: 'inline', for: id }, input, f.label)
      : el('div', null, el('label', { for: id }, f.label), input, f.hint ? el('div', { class: 'hint' }, f.hint) : null);
  });
  const read = (f) => {
    const i = inputs[f.name];
    switch (f.type) {
      case 'checkbox': return i.checked;
      case 'multicheck': return [...i.querySelectorAll('input')].filter((x) => x.checked).map((x) => x.value);
      case 'money': return toCents(i.value);
      case 'number': return i.value === '' ? undefined : Number(i.value);
      default: return i.value;
    }
  };
  const submit = el('button', { class: 'primary', type: 'submit' }, submitLabel);
  const form = el('form', { novalidate: false }, intro ? el('p', { class: 'hint' }, intro) : null, rows, err,
    el('div', { class: 'row mt' }, submit, el('button', { type: 'button', onclick: () => m.close() }, 'Cancel')));
  const m = modal(title, form, { wide });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true; err.textContent = '';
    try {
      const vals = {};
      fields.forEach((f) => { vals[f.name] = read(f); });
      await onSubmit(vals);
      m.close();
    } catch (ex) { err.textContent = ex.message || 'Failed'; }
    finally { submit.disabled = false; }
  });
  setTimeout(() => form.querySelector('input,select,textarea')?.focus(), 0);
  return m;
}

export function loginCard({ title, subtitle, onLogin }) {
  const err = el('div', { class: 'form-error', role: 'alert' });
  const email = el('input', { type: 'email', id: 'li_email', autocomplete: 'username', required: true });
  const pass = el('input', { type: 'password', id: 'li_pass', autocomplete: 'current-password', required: true });
  const btn = el('button', { class: 'primary lg', type: 'submit' }, 'Sign in');
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.textContent = '';
    try { await onLogin(email.value.trim(), pass.value); } catch (ex) { err.textContent = ex.message; pass.value = ''; } finally { btn.disabled = false; }
  } }, el('label', { for: 'li_email' }, 'Email'), email, el('label', { for: 'li_pass' }, 'Password'), pass, err, el('div', { class: 'mt' }, btn));
  return el('div', { class: 'login' }, el('div', { class: 'card' }, el('h1', null, title), el('p', { class: 'muted' }, subtitle), form));
}
