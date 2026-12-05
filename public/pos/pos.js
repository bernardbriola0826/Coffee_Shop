import { $, el, Api, config, loadConfig, loginCard, money, toast, modal, formModal, confirmModal, fmtDate, uid, debounce, badge, centsToInput, toCents } from '/assets/shared/ui.js';

const api = new Api();
const app = $('#app');
const P = { user: null, perms: new Set(), shift: null, catalog: null, cat: 'all', q: '', cart: [], discount: null, fulfillment: 'TAKEAWAY', notes: '', quote: null, quoteErr: '', heldCount: 0, saleKey: uid(18) };
const can = (p) => P.perms.has(p);
let ui = {}; // live DOM refs for the main screen

function setSession(d) { P.user = d.user; P.perms = new Set(d.permissions); api.csrf = d.csrfToken; }
const showLogin = () => { P.user = null; app.replaceChildren(loginCard({ title: config.storeName, subtitle: 'PoS terminal sign-in', onLogin: async (email, password) => { setSession(await api.post('/api/staff/auth/login', { email, password })); await init(); } })); };

async function signOut() { await api.post('/api/staff/auth/logout').catch(() => {}); api.csrf = null; Object.assign(P, { shift: null, cart: [], discount: null, quote: null }); showLogin(); }

// ───────────── start-up gates ─────────────
async function init() {
  if (!can('order:create')) { app.replaceChildren(el('div', { class: 'login' }, el('div', { class: 'card' }, el('h2', null, 'Not available for your role'), el('p', null, 'This account cannot use the sales terminal.'), el('div', { class: 'row' }, el('a', { class: 'btn', href: '/admin' }, 'Open admin'), el('button', { onclick: signOut }, 'Sign out'))))); return; }
  try { P.shift = await api.get('/api/pos/shift/current'); } catch (e) { toast(e.message, 'bad'); P.shift = null; }
  if (!P.shift) return openShiftScreen();
  if (!P.catalog) P.catalog = await api.get('/api/pos/catalog');
  await refreshHeld();
  mainScreen();
}
async function refreshHeld() { try { P.heldCount = (await api.get('/api/pos/orders/held')).length; } catch { /* ignore */ } }

async function openShiftScreen() {
  const regs = await api.get('/api/pos/registers').catch(() => []);
  const err = el('div', { class: 'form-error' });
  const reg = el('select', { id: 'reg' }, regs.map((r) => el('option', { value: r.id }, r.name)));
  const flt = el('input', { id: 'flt', value: '0.00', inputMode: 'decimal' });
  app.replaceChildren(topbar(false), el('div', { class: 'login' }, el('div', { class: 'card' }, el('h1', null, 'Open shift'), el('p', { class: 'muted' }, `Welcome, ${P.user.name}. Count the cash in the drawer to start.`),
    el('label', { for: 'reg' }, 'Register'), reg, el('label', { for: 'flt' }, 'Opening cash float'), flt, err,
    el('div', { class: 'mt' }, el('button', { class: 'primary lg', disabled: !regs.length, onclick: async (e) => {
      const cents = toCents(flt.value); if (!(cents >= 0)) { err.textContent = 'Enter a valid amount'; return; }
      e.target.disabled = true; err.textContent = '';
      try { await api.post('/api/pos/shift/open', { registerId: reg.value, openingFloatCents: cents }); await init(); } catch (ex) { err.textContent = ex.message; e.target.disabled = false; }
    } }, 'Open shift')), !regs.length ? el('p', { class: 'form-error' }, 'No registers exist. Ask a manager.') : null)));
}

// ───────────── top bar ─────────────
function topbar(full = true) {
  return el('div', { class: 'topbar' }, el('span', { class: 'brand' }, config.storeName), P.shift ? el('span', { class: 'muted' }, P.shift.shift.register) : null, el('span', { class: 'grow' }),
    full ? el('button', { class: 'sm', onclick: heldModal }, `Held (${P.heldCount})`) : null, full ? el('button', { class: 'sm', onclick: shiftModal }, 'Shift') : null,
    el('button', { class: 'sm', onclick: switchModal }, 'Switch user'),
    can('order:read') && (can('report:view') || can('product:read')) ? el('a', { class: 'btn sm', href: '/admin' }, 'Admin') : null,
    el('span', { class: 'muted' }, P.user.name), el('button', { class: 'sm', onclick: signOut }, 'Sign out'));
}

// ───────────── main screen ─────────────
function mainScreen() {
  ui.search = el('input', { type: 'search', placeholder: 'Scan barcode or search name / SKU…', 'aria-label': 'Search products', autofocus: true,
    oninput: (e) => { P.q = e.target.value; drawTiles(); },
    onkeydown: (e) => { if (e.key !== 'Enter') return; scan(e.target.value.trim()); } });
  ui.chips = el('div', { class: 'chips mt' });
  ui.tiles = el('div', { class: 'tiles' });
  ui.cartBox = el('div', { class: 'cart' });
  ui.foot = el('div', { class: 'pos-foot' });
  ui.type = el('div', { class: 'chips', style: undefined });
  app.replaceChildren(topbar(), el('div', { class: 'pos' }, el('section', { class: 'pos-left' }, ui.search, ui.chips, ui.tiles),
    el('aside', { class: 'pos-right' }, el('div', { class: 'row', 'data-role': 'type' }, el('div', { style: undefined }, ui.type)), ui.cartBox, ui.foot)));
  drawChips(); drawTiles(); drawType(); drawCart(); ui.search.focus();
}

function drawChips() {
  ui.chips.replaceChildren(...[{ id: 'all', name: 'All' }, ...P.catalog.categories].map((c) => el('button', { class: 'chip' + (P.cat === c.id ? ' on' : ''), onclick: () => { P.cat = c.id; drawChips(); drawTiles(); } }, c.name)));
}
function filtered() {
  const q = P.q.trim().toLowerCase();
  return P.catalog.products.filter((p) => (P.cat === 'all' || p.categoryId === P.cat) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '') === P.q.trim()));
}
function drawTiles() {
  const list = filtered();
  ui.tiles.replaceChildren(...(list.length ? list.map((p) => {
    const out = p.stockQty !== null && p.stockQty <= 0;
    return el('button', { class: 'tile card' + (out ? ' out' : ''), onclick: () => addProduct(p) }, el('b', null, p.name), el('div', { class: 'row' }, el('span', { class: 'grow' }, money(p.priceCents)), p.stockQty !== null ? badge(out ? 'out' : String(p.stockQty), out ? 'bad' : p.lowStock ? 'warn' : 'gray') : null));
  }) : [el('p', { class: 'muted' }, 'No products match.')]));
}
function scan(v) {
  if (!v) return;
  const l = v.toLowerCase();
  let hit = P.catalog.products.find((p) => p.barcode === v || p.sku.toLowerCase() === l);
  if (!hit) { const f = filtered(); if (f.length === 1) hit = f[0]; }
  if (!hit) { toast('No product found for “' + v + '”', 'bad'); return; }
  P.q = ''; ui.search.value = ''; drawTiles(); addProduct(hit);
}
function drawType() {
  ui.type.replaceChildren(...[['TAKEAWAY', 'Takeaway'], ['DINE_IN', 'Dine-in']].map(([v, l]) => el('button', { class: 'chip' + (P.fulfillment === v ? ' on' : ''), onclick: () => { P.fulfillment = v; drawType(); } }, l)));
}

// ───────────── cart ─────────────
const cartItems = () => P.cart.map((l) => ({ productId: l.product.id, quantity: l.qty, modifierIds: l.modifiers.map((m) => m.id), ...(l.notes ? { notes: l.notes } : {}), ...(l.override !== undefined ? { unitPriceOverrideCents: l.override } : {}) }));

function addProduct(p) {
  if (p.stockQty !== null && p.stockQty <= 0) { toast(p.name + ' is out of stock', 'bad'); return; }
  if (p.modifierGroups.length) return optionsModal(p);
  addLine(p, [], '');
}
function addLine(p, modifiers, notes) {
  const key = [p.id, ...modifiers.map((m) => m.id).sort(), notes].join('|');
  const ex = P.cart.find((l) => l.key === key && l.override === undefined);
  if (ex) ex.qty++; else P.cart.push({ key, id: uid(6), product: p, qty: 1, modifiers, notes });
  changed(); ui.search?.focus();
}
function changed() { drawCart(); requote(); }

const requote = debounce(async () => {
  P.quoteErr = '';
  if (!P.cart.length) { P.quote = null; return drawCart(); }
  try { P.quote = await api.post('/api/pos/quote', { items: cartItems(), ...(P.discount ? { discount: P.discount } : {}) }); }
  catch (e) { P.quote = null; P.quoteErr = e.message; if (e.code === 'DISCOUNT_DENIED') P.discount = null; }
  drawCart();
}, 120);

function drawCart() {
  const q = P.quote?.priced;
  ui.cartBox.replaceChildren(...(P.cart.length ? P.cart.map((l, i) => el('div', { class: 'cart-line' },
    el('div', null, el('b', null, l.product.name), l.override !== undefined ? badge('price override', 'warn') : null, l.modifiers.length ? el('div', { class: 'hint' }, l.modifiers.map((m) => m.name).join(', ')) : null, l.notes ? el('div', { class: 'hint' }, '“' + l.notes + '”') : null),
    el('div', { class: 'right' }, el('b', null, q?.lines[i] ? money(q.lines[i].totalCents) : '…')),
    el('div', { class: 'stepper' }, el('button', { class: 'sm', onclick: () => { l.qty--; if (l.qty <= 0) P.cart.splice(i, 1); changed(); } }, '−'), el('b', null, l.qty), el('button', { class: 'sm', onclick: () => { l.qty++; changed(); } }, '+')),
    el('div', { class: 'right row', style: undefined }, can('price:override') ? el('button', { class: 'sm', title: 'Override price', onclick: () => overrideModal(l) }, '✎') : null, el('button', { class: 'sm danger', title: 'Remove', onclick: () => { P.cart.splice(i, 1); changed(); } }, '✕'))))
    : [el('p', { class: 'muted' }, 'Cart is empty. Tap a product or scan a barcode.')]));
  const un = P.quote?.unavailable ?? [];
  ui.foot.replaceChildren(
    P.quoteErr ? el('p', { class: 'form-error' }, P.quoteErr) : null,
    un.length ? el('p', { class: 'form-error' }, 'Not enough stock: ' + un.map((u) => `${u.name} (${u.available} left)`).join(', ')) : null,
    q ? el('div', null, el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Subtotal'), el('span', null, money(q.subtotalCents))), q.discountCents ? el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Discount'), el('span', null, '−' + money(q.discountCents))) : null, el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Tax'), el('span', null, money(q.taxCents))), el('div', { class: 'kv total' }, el('span', null, 'Total'), el('span', null, money(q.totalCents)))) : null,
    el('div', { class: 'row mt' },
      can('price:override') ? el('button', { class: 'sm', disabled: !P.cart.length, onclick: P.discount ? () => { P.discount = null; changed(); } : discountModal }, P.discount ? 'Remove discount' : 'Discount') : null,
      el('button', { class: 'sm', disabled: !P.cart.length, onclick: holdCart }, 'Hold'), el('button', { class: 'sm danger', disabled: !P.cart.length, onclick: async () => { if (await confirmModal('Clear the whole cart?', { danger: true, confirmLabel: 'Clear' })) clearCart(); } }, 'Clear')),
    el('button', { class: 'primary lg mt', style: undefined, disabled: !P.cart.length || !P.quote || un.length > 0 || !can('payment:take'), onclick: payModal }, q ? `Pay ${money(q.totalCents)}` : 'Pay'));
}
function clearCart() { Object.assign(P, { cart: [], discount: null, quote: null, notes: '' }); drawCart(); ui.search?.focus(); }

function optionsModal(p) {
  const picks = new Map(p.modifierGroups.map((g) => [g.id, new Set()]));
  const err = el('div', { class: 'form-error' });
  let notes = '';
  const groups = p.modifierGroups.map((g) => {
    const single = g.maxSelect === 1;
    return el('fieldset', { class: 'card mb' }, el('legend', null, g.name, el('small', { class: 'muted' }, g.minSelect ? ` (required: ${g.minSelect === g.maxSelect ? g.minSelect : g.minSelect + '–' + g.maxSelect})` : ` (optional, up to ${g.maxSelect})`)),
      g.modifiers.map((m) => el('label', { class: 'inline' }, el('input', { type: single ? 'radio' : 'checkbox', name: 'g_' + g.id, onchange: (e) => {
        const s = picks.get(g.id);
        if (single) { s.clear(); s.add(m.id); } else if (e.target.checked) { if (s.size >= g.maxSelect) { e.target.checked = false; return; } s.add(m.id); } else s.delete(m.id);
      } }), `${m.name}${m.priceDeltaCents ? ' (' + (m.priceDeltaCents > 0 ? '+' : '') + money(m.priceDeltaCents) + ')' : ''}`)));
  });
  const m = modal(p.name + ' · ' + money(p.priceCents), el('div', null, groups, el('label', { for: 'on' }, 'Note for kitchen (optional)'), el('input', { id: 'on', maxLength: 200, oninput: (e) => { notes = e.target.value; } }), err,
    el('div', { class: 'mt' }, el('button', { class: 'primary lg', onclick: () => {
      for (const g of p.modifierGroups) if (picks.get(g.id).size < g.minSelect) { err.textContent = `Choose ${g.minSelect} option(s) for "${g.name}"`; return; }
      addLine(p, p.modifierGroups.flatMap((g) => g.modifiers.filter((x) => picks.get(g.id).has(x.id))), notes.trim()); m.close();
    } }, 'Add to order'))));
}

const overrideModal = (l) => formModal({ title: 'Override price · ' + l.product.name, intro: 'Manager action. Recorded in the audit log.', fields: [{ name: 'price', label: 'New unit price (before options)', type: 'money', value: l.override ?? l.product.priceCents, required: true }],
  onSubmit: async (v) => { if (!(v.price >= 0)) throw new Error('Enter a valid price'); l.override = v.price === l.product.priceCents ? undefined : v.price; changed(); } });
const discountModal = () => formModal({ title: 'Apply discount', intro: 'Manager action. Recorded in the audit log.', fields: [{ name: 'type', label: 'Type', type: 'select', value: 'PERCENT', options: [{ value: 'PERCENT', label: 'Percent (%)' }, { value: 'FIXED', label: 'Fixed amount' }] }, { name: 'value', label: 'Value', required: true, attrs: { inputmode: 'decimal' } }],
  onSubmit: async (v) => { const n = Number(v.value); if (!(n > 0)) throw new Error('Enter a positive value'); if (v.type === 'PERCENT') { if (n > 100) throw new Error('Max 100%'); P.discount = { type: 'PERCENT', bps: Math.round(n * 100) }; } else P.discount = { type: 'FIXED', cents: Math.round(n * 100) }; changed(); } });

// ───────────── hold / resume ─────────────
async function holdCart() {
  try { const o = await api.post('/api/pos/orders', { items: cartItems(), fulfillment: P.fulfillment, hold: true, ...(P.discount ? { discount: P.discount } : {}) }); toast(`Held as #${o.orderNumber}`, 'ok'); clearCart(); await refreshHeld(); mainScreen(); }
  catch (e) { toast(e.message, 'bad'); }
}
async function heldModal() {
  const list = await api.get('/api/pos/orders/held').catch((e) => { toast(e.message, 'bad'); return []; });
  const body = el('div');
  const m = modal('Held orders', body);
  const draw = (rows) => body.replaceChildren(...(rows.length ? rows.map((o) => el('div', { class: 'card mb' }, el('div', { class: 'row' }, el('b', { class: 'grow' }, '#' + o.orderNumber), el('small', { class: 'muted' }, fmtDate(o.createdAt)), el('b', null, money(o.totalCents))),
    el('div', { class: 'hint' }, o.items.map((i) => `${i.quantity}× ${i.nameSnapshot}`).join(', ')),
    el('div', { class: 'row mt' }, el('button', { class: 'primary sm', onclick: () => resume(o, m) }, 'Resume'), el('button', { class: 'danger sm', onclick: async () => { await api.del('/api/pos/orders/' + o.id); await refreshHeld(); draw(rows.filter((x) => x.id !== o.id)); mainScreen(); } }, 'Discard')))) : [el('p', { class: 'muted' }, 'No held orders.')]));
  draw(list);
}
async function resume(o, m) {
  if (P.cart.length && !(await confirmModal('Replace the current cart with this held order?', { confirmLabel: 'Replace' }))) return;
  const missing = [];
  P.cart = o.items.flatMap((i) => {
    const product = P.catalog.products.find((p) => p.id === i.productId);
    if (!product) { missing.push(i.nameSnapshot); return []; }
    const modifiers = i.modifiers.filter((x) => x.modifierId).map((x) => ({ id: x.modifierId, name: x.nameSnapshot, priceDeltaCents: x.priceDeltaCents }));
    return [{ key: [product.id, ...modifiers.map((x) => x.id).sort(), i.notes ?? ''].join('|'), id: uid(6), product, qty: i.quantity, modifiers, notes: i.notes ?? '' }];
  });
  P.fulfillment = o.fulfillment === 'DINE_IN' ? 'DINE_IN' : 'TAKEAWAY';
  await api.del('/api/pos/orders/' + o.id).catch(() => {});
  await refreshHeld(); m.close(); mainScreen(); requote();
  if (missing.length) toast('No longer available: ' + missing.join(', '), 'bad');
}

// ───────────── payment ─────────────
function payModal() {
  const total = P.quote.priced.totalCents;
  const pays = []; // {method, amountCents (applied), tenderedCents?}
  let method = 'CASH';
  const paid = () => pays.reduce((a, p) => a + p.amountCents, 0);
  const remaining = () => total - paid();
  const change = () => pays.reduce((a, p) => a + (p.tenderedCents ? p.tenderedCents - p.amountCents : 0), 0);
  const err = el('div', { class: 'form-error', role: 'alert' });
  const sum = el('div'); const entry = el('div'); const list = el('div'); const done = el('div');
  const amount = el('input', { id: 'pay_amt', inputMode: 'decimal', 'aria-label': 'Amount' });
  const m = modal('Take payment', el('div', null, sum, list, entry, err, done), { wide: true });

  const drawSum = () => {
    const r = remaining();
    sum.replaceChildren(el('div', { class: 'kv total' }, el('span', null, 'Total due'), el('span', null, money(total))), el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Paid'), el('span', null, money(paid()))),
      r > 0 ? el('div', { class: 'kv' }, el('b', null, 'Remaining'), el('b', null, money(r))) : el('div', { class: 'kv' }, el('b', null, change() > 0 ? 'Change to give' : 'Fully paid'), el('b', null, change() > 0 ? money(change()) : '✓')));
    list.replaceChildren(...pays.map((p, i) => el('div', { class: 'row' }, el('span', { class: 'grow' }, p.method + (p.tenderedCents ? ` (tendered ${money(p.tenderedCents)})` : '')), el('b', null, money(p.amountCents)), el('button', { class: 'sm danger', onclick: () => { pays.splice(i, 1); redraw(); } }, '✕'))));
  };
  const add = (cents) => {
    err.textContent = '';
    if (!(cents > 0)) { err.textContent = 'Enter a valid amount'; return; }
    const r = remaining(); if (r <= 0) return;
    if (method === 'CASH') pays.push({ method, amountCents: Math.min(cents, r), tenderedCents: cents });
    else { if (cents > r) { err.textContent = 'That is more than the amount remaining'; return; } pays.push({ method, amountCents: cents }); }
    redraw();
  };
  const drawEntry = () => {
    const r = remaining();
    if (r <= 0) { entry.replaceChildren(); return; }
    amount.value = centsToInput(r);
    const quick = method === 'CASH' ? [...new Set([r, ...[50, 100, 500, 1000].map((d) => Math.ceil(r / (d * 100)) * d * 100)])].filter((x) => x >= r).slice(0, 5) : [];
    entry.replaceChildren(el('div', { class: 'chips mt' }, ['CASH', 'CARD', 'WALLET'].map((x) => el('button', { class: 'chip' + (method === x ? ' on' : ''), onclick: () => { method = x; drawEntry(); } }, x[0] + x.slice(1).toLowerCase()))),
      el('label', { for: 'pay_amt' }, method === 'CASH' ? 'Cash received' : 'Amount charged on the card terminal / wallet'), amount,
      quick.length ? el('div', { class: 'chips mt' }, quick.map((c) => el('button', { class: 'chip', onclick: () => add(c) }, c === r ? 'Exact ' + money(c) : money(c)))) : null,
      el('div', { class: 'mt' }, el('button', { class: 'primary', onclick: () => add(toCents(amount.value)) }, method === 'CASH' ? 'Add cash' : 'Add payment')),
      method !== 'CASH' ? el('p', { class: 'hint' }, 'Charge the customer on your card terminal first, then record it here.') : null);
    amount.focus(); amount.select();
  };
  const drawDone = () => {
    done.replaceChildren(el('div', { class: 'mt' }, el('button', { class: 'primary lg', id: 'complete', disabled: remaining() > 0, onclick: complete }, 'Complete sale')));
  };
  const redraw = () => { drawSum(); drawEntry(); drawDone(); };
  async function complete(e) {
    e.target.disabled = true; err.textContent = '';
    try {
      const order = await api.post('/api/pos/orders', { items: cartItems(), fulfillment: P.fulfillment, payments: pays.map((p) => ({ method: p.method, amountCents: p.amountCents, ...(p.tenderedCents ? { tenderedCents: p.tenderedCents } : {}) })), idempotencyKey: P.saleKey, ...(P.discount ? { discount: P.discount } : {}), ...(P.notes ? { notes: P.notes } : {}) });
      P.saleKey = uid(18); m.close(); clearCart(); await refreshCatalog(); receiptModal(order); mainScreen();
    } catch (ex) { err.textContent = ex.message; e.target.disabled = false; if (ex.status === 409 || ex.status === 400) requote(); }
  }
  amount.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(toCents(amount.value)); } });
  redraw();
}
async function refreshCatalog() { try { P.catalog = await api.get('/api/pos/catalog'); } catch { /* keep old */ } }

function receiptModal(o) {
  const line = (l, r, b) => el('div', { class: 'kv' }, el('span', null, l), el('span', null, b ? el('b', null, r) : r));
  const rc = el('div', { class: 'receipt' }, el('div', { class: 'right' }), el('h3', { class: 'right' }, config.storeName), el('div', { class: 'right' }, fmtDate(o.createdAt)), el('div', { class: 'right' }, `Order #${o.orderNumber} · ${o.fulfillment === 'DINE_IN' ? 'Dine-in' : 'Takeaway'}`), el('div', { class: 'right' }, 'Cashier: ' + P.user.name), el('hr'),
    ...o.items.flatMap((i) => [line(`${i.quantity} × ${i.nameSnapshot}`, money(i.lineTotalCents)), ...i.modifiers.map((x) => el('div', { class: 'hint' }, '  + ' + x.nameSnapshot))]), el('hr'),
    line('Subtotal', money(o.subtotalCents)), o.discountCents ? line('Discount', '−' + money(o.discountCents)) : null, line('Tax', money(o.taxCents)), line('TOTAL', money(o.totalCents), true), el('hr'),
    ...o.payments.flatMap((p) => [line(p.method, money(p.amountCents)), p.changeCents ? line('  Tendered / change', `${money(p.tenderedCents)} / ${money(p.changeCents)}`) : null]), el('hr'), el('div', { class: 'right' }, 'Thank you!'));
  const m = modal('Sale complete', el('div', null, rc, el('div', { class: 'row mt' }, el('button', { onclick: () => window.print() }, 'Print receipt'), el('button', { class: 'primary', onclick: () => m.close() }, 'New sale'))));
}

// ───────────── shift ─────────────
async function shiftModal() {
  const s = await api.get('/api/pos/shift/current').catch((e) => { toast(e.message, 'bad'); return null; });
  if (!s) return;
  const sales = Object.entries(s.sales);
  const m = modal('Current shift', el('div', null, el('p', { class: 'muted' }, `${s.shift.register} · opened ${fmtDate(s.shift.openedAt)} by ${s.shift.openedBy}`),
    el('div', { class: 'kv' }, el('span', null, 'Orders'), el('b', null, String(s.orders))), ...sales.map(([k, v]) => el('div', { class: 'kv' }, el('span', null, k[0] + k.slice(1).toLowerCase() + ` (${v.count})`), el('span', null, money(v.amountCents)))), el('div', { class: 'kv total' }, el('span', null, 'Total sales'), el('span', null, money(s.totalSalesCents))),
    el('div', { class: 'kv mt' }, el('span', { class: 'muted' }, 'Opening float'), el('span', null, money(s.shift.openingFloatCents))), s.cashRefundsCents ? el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Cash refunds'), el('span', null, '−' + money(s.cashRefundsCents))) : null, el('div', { class: 'kv' }, el('b', null, 'Expected cash in drawer'), el('b', null, money(s.expectedCashCents))),
    el('div', { class: 'mt' }, el('button', { class: 'danger', onclick: () => { m.close(); closeShift(s); } }, 'Close shift…'))));
}
const closeShift = (s) => formModal({ title: 'Close shift', intro: `Expected cash: ${money(s.expectedCashCents)}. Count the drawer and enter the total.`, fields: [{ name: 'counted', label: 'Counted cash', type: 'money', required: true }, { name: 'notes', label: 'Notes (optional)', attrs: { maxlength: 300 } }],
  onSubmit: async (v) => {
    if (!(v.counted >= 0)) throw new Error('Enter the counted amount');
    if (P.cart.length && !(await confirmModal('The cart still has items. Close the shift anyway?'))) throw new Error('Cancelled');
    const r = await api.post('/api/pos/shift/close', { countedCashCents: v.counted, ...(v.notes ? { notes: v.notes } : {}) });
    const diff = r.varianceCents;
    modal('Shift closed', el('div', null, el('div', { class: 'kv' }, el('span', null, 'Expected'), el('span', null, money(r.expectedCashCents))), el('div', { class: 'kv' }, el('span', null, 'Counted'), el('span', null, money(v.counted))),
      el('div', { class: 'kv total' }, el('span', null, 'Variance'), el('span', null, diff === 0 ? 'Balanced ✓' : (diff > 0 ? 'Over ' : 'Short ') + money(Math.abs(diff)))), el('p', { class: 'muted mt' }, `${r.orders} orders · total sales ${money(r.totalSalesCents)}`)), { onClose: () => { clearCart(); init(); } });
  } });

// ───────────── quick user switch (PIN) ─────────────
async function switchModal() {
  const users = await api.get('/api/staff/auth/pin-users').catch((e) => { toast(e.message, 'bad'); return []; });
  const m = modal('Switch user', users.length ? el('div', { class: 'grid cols-2' }, users.map((u) => el('button', { class: 'lg', onclick: () => { m.close(); pinPad(u); } }, u.name, el('small', { class: 'muted' }, u.role === 'CASHIER' ? 'Cashier' : 'Kitchen')))) : el('p', { class: 'muted' }, 'No quick-switch PINs are set up yet. A SuperAdmin can set them in Admin → Staff.'));
}
function pinPad(u) {
  let pin = '';
  const dots = el('div', { class: 'right', 'aria-live': 'polite' });
  const err = el('div', { class: 'form-error', role: 'alert' });
  const show = () => { dots.textContent = pin ? '●'.repeat(pin.length) : 'Enter PIN'; };
  const go = async () => {
    if (pin.length < 4) return;
    try { setSession(await api.post('/api/staff/auth/pin-switch', { userId: u.id, pin })); m.close(); toast('Signed in as ' + u.name, 'ok'); P.shift = null; await init(); }
    catch (e) { err.textContent = e.message; pin = ''; show(); }
  };
  const key = (k) => el('button', { onclick: () => { if (k === '⌫') pin = pin.slice(0, -1); else if (k === 'OK') return go(); else if (pin.length < 6) pin += k; show(); } }, k);
  const m = modal('PIN for ' + u.name, el('div', null, el('h2', null, dots), err, el('div', { class: 'keypad' }, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'].map(key))));
  show();
}

// ───────────── boot ─────────────
(async () => {
  await loadConfig();
  document.title = config.storeName + ' PoS';
  try { setSession(await api.get('/api/staff/auth/me')); await init(); } catch { showLogin(); }
})();
