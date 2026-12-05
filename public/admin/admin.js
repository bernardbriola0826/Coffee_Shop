import { $, el, Api, config, loadConfig, loginCard, money, toast, modal, formModal, confirmModal, fmtDate, timeAgo, badge, statusBadge, debounce, centsToInput, toCents } from '/assets/shared/ui.js';

const api = new Api();
const app = $('#app');
const A = { user: null, perms: new Set(), cats: [], taxes: [], groups: [], cleanup: null };
const can = (p) => A.perms.has(p);
const ROLE_LABEL = { SUPER_ADMIN: 'Super admin', MANAGER: 'Manager', CASHIER: 'Cashier', KITCHEN_STAFF: 'Kitchen' };
const ROLES = Object.keys(ROLE_LABEL).map((value) => ({ value, label: ROLE_LABEL[value] }));
const table = (heads, rows, numCols = []) => el('div', { class: 'scroll-x' }, el('table', null, el('thead', null, el('tr', null, heads.map((h, i) => el('th', { class: numCols.includes(i) ? 'num' : '' }, h)))), el('tbody', null, rows)));
const td = (c, num) => el('td', { class: num ? 'num' : '' }, c);
const reload = (fn) => () => fn().catch((e) => toast(e.message, 'bad'));

// ───────────── auth + shell ─────────────
function setSession(d) { A.user = d.user; A.perms = new Set(d.permissions); api.csrf = d.csrfToken; }

function showLogin() {
  app.replaceChildren(loginCard({ title: config.storeName, subtitle: 'Staff & admin sign-in', onLogin: async (email, password) => { setSession(await api.post('/api/staff/auth/login', { email, password })); start(); } }));
}

const PAGES = [
  { id: 'dashboard', label: 'Dashboard', perm: 'report:view', render: dashboardPage },
  { id: 'orders', label: 'Orders', perm: 'order:read', render: ordersPage },
  { id: 'products', label: 'Products & stock', perm: 'product:read', render: productsPage },
  { id: 'setup', label: 'Catalog setup', perm: 'product:read', render: setupPage },
  { id: 'staff', label: 'Staff', perm: 'staff:manage', render: staffPage },
  { id: 'audit', label: 'Audit log', perm: 'audit:view', render: auditPage },
];

function start() {
  const pages = PAGES.filter((p) => can(p.perm));
  if (!pages.length) { app.replaceChildren(el('div', { class: 'login' }, el('div', { class: 'card' }, el('h2', null, 'No access'), el('p', null, 'Your role has no admin pages. Use the PoS terminal instead.'), el('a', { class: 'btn', href: '/pos' }, 'Open PoS')))); return; }
  const side = el('nav', { class: 'side' });
  const page = el('main', { class: 'page' });
  app.replaceChildren(
    el('div', { class: 'topbar' }, el('span', { class: 'brand' }, config.storeName + ' Admin'), el('span', { class: 'grow' }),
      can('order:create') ? el('a', { class: 'btn sm', href: '/pos' }, 'PoS terminal') : null, el('a', { class: 'btn sm', href: '/', target: '_blank', rel: 'noopener' }, 'Storefront'),
      el('span', { class: 'muted' }, A.user.name + ' · '), badge(ROLE_LABEL[A.user.role]),
      el('button', { class: 'sm', onclick: async () => { await api.post('/api/staff/auth/logout').catch(() => {}); api.csrf = null; A.cleanup?.(); showLogin(); } }, 'Sign out')),
    el('div', { class: 'admin-wrap' }, side, page));
  const go = async () => {
    A.cleanup?.(); A.cleanup = null;
    const id = location.hash.slice(2) || pages[0].id;
    const cur = pages.find((p) => p.id === id) ?? pages[0];
    side.replaceChildren(...pages.map((p) => el('a', { href: '#/' + p.id, class: p.id === cur.id ? 'on' : '' }, p.label)));
    page.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    try { A.cleanup = (await cur.render(page)) ?? null; } catch (e) { page.replaceChildren(el('p', { class: 'form-error' }, e.message)); }
  };
  window.onhashchange = go;
  go();
}

async function loadRefs() {
  [A.cats, A.taxes, A.groups] = await Promise.all([api.get('/api/admin/categories'), api.get('/api/admin/tax-rules'), api.get('/api/admin/modifier-groups')]);
}

// ───────────── dashboard ─────────────
function rangeDates(r) {
  const s = new Date(); s.setHours(0, 0, 0, 0);
  const days = r === 'today' ? 1 : r === '7d' ? 7 : 30;
  const from = new Date(s); from.setDate(from.getDate() - (days - 1));
  const to = new Date(s); to.setDate(to.getDate() + 1);
  return { from, to };
}
async function dashboardPage(root) {
  let range = 'today';
  const out = el('div');
  const chips = el('div', { class: 'chips' });
  const load = async () => {
    const { from, to } = rangeDates(range);
    const d = await api.get(`/api/admin/reports/summary?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`);
    const kpi = (l, v, sub) => el('div', { class: 'card kpi' }, el('div', { class: 'l' }, l), el('div', { class: 'v' }, v), sub ? el('small', { class: 'muted' }, sub) : null);
    const max = Math.max(1, ...d.daily.map((x) => x.revenue));
    const bars = el('div', { class: 'bars' }, d.daily.map((x) => { const i = el('i', { title: `${x.day}: ${money(x.revenue)} (${x.orders} orders)` }); i.style.height = Math.max(2, Math.round((x.revenue / max) * 100)) + '%'; return el('div', { class: 'bar' }, i, el('small', null, x.day.slice(5))); }));
    out.replaceChildren(
      el('div', { class: 'grid cols-4 mb' }, kpi('Net revenue', money(d.netRevenueCents), `Gross ${money(d.grossRevenueCents)}`), kpi('Orders', String(d.orders), `${d.cancelledOrders} cancelled`), kpi('Average order', money(d.averageOrderCents)), kpi('Refunded', money(d.refundedCents))),
      el('div', { class: 'grid cols-4 mb' }, kpi('Tax included/collected', money(d.taxCents)), kpi('Discounts given', money(d.discountCents)), kpi('Tips', money(d.tipCents)),
        el('a', { class: 'card kpi', href: '#/products', style: undefined }, el('div', { class: 'l' }, 'Low-stock products'), el('div', { class: 'v' }, String(d.lowStockProducts)), el('small', { class: 'muted' }, 'Click to review'))),
      el('div', { class: 'card mb' }, el('h3', null, 'Revenue by day'), d.daily.length ? bars : el('p', { class: 'muted' }, 'No sales in this period yet.')),
      el('div', { class: 'grid cols-2' },
        el('div', { class: 'card' }, el('h3', null, 'Top items'), d.topItems.length ? table(['Item', 'Qty', 'Revenue'], d.topItems.map((t) => el('tr', null, td(t.name), td(t.quantity, 1), td(money(t.revenueCents), 1))), [1, 2]) : el('p', { class: 'muted' }, 'No data')),
        el('div', { class: 'card' }, el('h3', null, 'Payments by method'), d.paymentBreakdown.length ? table(['Method', 'Count', 'Amount'], d.paymentBreakdown.map((p) => el('tr', null, td(p.method), td(p.payments, 1), td(money(p.amountCents), 1))), [1, 2]) : el('p', { class: 'muted' }, 'No data'),
          el('h3', { class: 'mt' }, 'By channel'), table(['Channel', 'Orders', 'Revenue'], d.byChannel.map((c) => el('tr', null, td(c.channel === 'POS' ? 'In-store' : 'Online'), td(c.orders, 1), td(money(c.revenueCents), 1))), [1, 2]))));
  };
  const drawChips = () => chips.replaceChildren(...[['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days']].map(([k, l]) => el('button', { class: 'chip' + (range === k ? ' on' : ''), onclick: () => { range = k; drawChips(); reload(load)(); } }, l)));
  drawChips();
  root.replaceChildren(el('h1', null, 'Dashboard'), el('div', { class: 'mb' }, chips), out);
  await load();
  const t = setInterval(reload(load), 30000);
  return () => clearInterval(t);
}

// ───────────── live orders ─────────────
async function ordersPage(root) {
  let channel = '';
  let seen = null;
  const board = el('div', { class: 'board' });
  const wait = el('div');
  const recent = el('div');
  const colEls = { PENDING: el('div'), PREPARING: el('div'), READY: el('div') };

  const setStatus = (o, status) => api.patch(`/api/admin/orders/${o.id}/status`, { status }).then(load).catch((e) => toast(e.message, 'bad'));
  const cancel = (o) => formModal({ title: `Cancel order #${o.orderNumber}`, intro: o.paidCents ? `This order was paid (${money(o.paidCents)}). It will be refunded automatically and stock returned.` : 'Stock will be returned.', fields: [{ name: 'reason', label: 'Reason', required: true, attrs: { minlength: 3, maxlength: 200 } }], submitLabel: 'Cancel order',
    onSubmit: async (v) => { await api.post(`/api/admin/orders/${o.id}/cancel`, { reason: v.reason }); toast('Order cancelled', 'ok'); await load(); } });
  const refund = (o) => formModal({ title: `Refund order #${o.orderNumber}`, intro: `Refundable: ${money(o.refundableCents)}`, fields: [{ name: 'amount', label: 'Amount', type: 'money', value: o.refundableCents, required: true }, { name: 'reason', label: 'Reason', required: true, attrs: { minlength: 3, maxlength: 200 } }], submitLabel: 'Refund',
    onSubmit: async (v) => { if (!(v.amount > 0)) throw new Error('Enter a valid amount'); await api.post(`/api/admin/orders/${o.id}/refund`, { amountCents: v.amount, reason: v.reason }); toast('Refund recorded', 'ok'); await load(); } });

  const card = (o, isNew) => {
    const acts = [];
    if (o.status === 'PENDING' && can('order:update_status')) acts.push(el('button', { class: 'primary sm', onclick: () => setStatus(o, 'PREPARING') }, 'Start preparing'));
    if (o.status === 'PREPARING' && can('order:update_status')) acts.push(el('button', { class: 'primary sm', onclick: () => setStatus(o, 'READY') }, 'Mark ready'));
    if (o.status === 'READY' && can('order:update_status')) acts.push(el('button', { class: 'primary sm', onclick: () => setStatus(o, 'COMPLETED') }, 'Complete'));
    if (can('order:void')) acts.push(el('button', { class: 'danger sm', onclick: () => cancel(o) }, 'Cancel'));
    return el('div', { class: 'ocard' + (isNew ? ' new' : '') },
      el('div', { class: 'row' }, el('b', { class: 'grow' }, '#' + o.orderNumber), badge(o.channel === 'POS' ? 'In-store' : 'Online', o.channel === 'POS' ? 'gray' : ''), badge({ DINE_IN: 'Dine-in', TAKEAWAY: 'Takeaway', PICKUP: 'Pickup', DELIVERY: 'Delivery' }[o.fulfillment], 'gray')),
      el('small', { class: 'muted' }, timeAgo(o.createdAt) + (o.scheduledFor ? ' · for ' + fmtDate(o.scheduledFor) : '') + (o.guestName ? ' · ' + o.guestName + (o.guestPhone ? ' ' + o.guestPhone : '') : '')),
      el('ul', null, o.items.map((i) => el('li', null, `${i.quantity}× ${i.nameSnapshot}`, i.modifiers.length ? el('small', { class: 'muted' }, ' (' + i.modifiers.map((m) => m.nameSnapshot).join(', ') + ')') : null, i.notes ? el('small', { class: 'muted' }, ' “' + i.notes + '”') : null))),
      o.notes ? el('div', { class: 'hint' }, 'Note: ' + o.notes) : null,
      o.deliveryAddress ? el('div', { class: 'hint' }, 'Deliver to: ' + o.deliveryAddress.line1 + ', ' + o.deliveryAddress.city) : null,
      el('div', { class: 'row' }, el('b', { class: 'grow' }, money(o.totalCents)), o.paidCents >= o.totalCents ? badge('Paid', 'ok') : badge('Unpaid', 'warn')),
      el('div', { class: 'acts' }, acts));
  };

  async function load() {
    const q = channel ? '&channel=' + channel : '';
    const [active, done] = await Promise.all([api.get('/api/admin/orders?status=active&limit=150' + q), api.get('/api/admin/orders?status=COMPLETED,CANCELLED&limit=25' + q)]);
    const ids = new Set(active.map((o) => o.id));
    const fresh = seen ? active.filter((o) => !seen.has(o.id) && o.status === 'PENDING') : [];
    fresh.forEach((o) => toast(`New order #${o.orderNumber}`, 'ok'));
    seen = ids;
    const freshIds = new Set(fresh.map((o) => o.id));
    for (const s of ['PENDING', 'PREPARING', 'READY']) {
      const list = active.filter((o) => o.status === s).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      colEls[s].replaceChildren(...(list.length ? list.map((o) => card(o, freshIds.has(o.id))) : [el('p', { class: 'muted' }, 'Nothing here')]));
      colEls[s].previousSibling.lastChild.textContent = String(list.length);
    }
    const unpaid = active.filter((o) => o.status === 'PENDING_PAYMENT');
    wait.replaceChildren(unpaid.length ? el('div', { class: 'card mb' }, el('h3', null, `Awaiting online payment (${unpaid.length})`), unpaid.map((o) => el('div', { class: 'row' }, el('span', { class: 'grow' }, `#${o.orderNumber} · ${money(o.totalCents)} · ${timeAgo(o.createdAt)}`), can('order:void') ? el('button', { class: 'danger sm', onclick: () => cancel(o) }, 'Cancel') : null))) : '');
    recent.replaceChildren(el('div', { class: 'card' }, el('h3', null, 'Recently completed / cancelled'), done.length ? table(['#', 'Time', 'Channel', 'Total', 'Refunded', 'Status', ''], done.map((o) => el('tr', null, td('#' + o.orderNumber), td(timeAgo(o.createdAt)), td(o.channel === 'POS' ? 'In-store' : 'Online'), td(money(o.totalCents), 1), td(o.refundedCents ? money(o.refundedCents) : '–', 1),
      td([statusBadge(o.status), o.status === 'CANCELLED' && o.refundableCents > 0 ? badge('Needs refund', 'bad') : null]), td(can('order:refund') && o.refundableCents > 0 ? el('button', { class: 'sm', onclick: () => refund(o) }, 'Refund') : ''))), [3, 4]) : el('p', { class: 'muted' }, 'Nothing yet.')));
  }

  const sel = el('select', { 'aria-label': 'Channel filter', onchange: (e) => { channel = e.target.value; reload(load)(); } }, [['', 'All channels'], ['POS', 'In-store'], ['ONLINE', 'Online']].map(([v, l]) => el('option', { value: v }, l)));
  for (const [s, l] of [['PENDING', 'New'], ['PREPARING', 'Preparing'], ['READY', 'Ready']]) board.append(el('div', { class: 'col' }, el('h3', null, el('span', null, l), el('span', { class: 'muted' }, '0')), colEls[s]));
  root.replaceChildren(el('div', { class: 'row mb' }, el('h1', { class: 'grow' }, 'Live orders'), el('span', { class: 'hint' }, 'Updates every 5 seconds'), el('div', null, sel)), wait, board, el('div', { class: 'mt' }, recent));
  await load();
  const t = setInterval(reload(load), 5000);
  return () => clearInterval(t);
}

// ───────────── products & stock ─────────────
async function productsPage(root) {
  await loadRefs();
  const f = { q: '', categoryId: '', low: false };
  const list = el('div');
  const canW = can('product:write');

  const load = async () => {
    const qs = new URLSearchParams({ ...(f.q ? { q: f.q } : {}), ...(f.categoryId ? { categoryId: f.categoryId } : {}), ...(f.low ? { lowStock: 'true' } : {}) });
    const rows = await api.get('/api/admin/products?' + qs);
    list.replaceChildren(table(['SKU', 'Product', 'Category', 'Price', 'Stock', 'Online', 'Active', ''], rows.map((p) => {
      const low = p.trackInventory && p.stockQty <= p.lowStockThreshold;
      return el('tr', null, td(p.sku), td([el('b', null, p.name), p.barcode ? el('div', { class: 'hint' }, p.barcode) : null]), td(p.category.name), td(money(p.priceCents), 1),
        td(p.trackInventory ? badge(String(p.stockQty), p.stockQty === 0 ? 'bad' : low ? 'warn' : 'ok') : badge('untracked', 'gray'), 1), td(p.isOnlineVisible ? '✓' : '–'), td(p.isActive ? '✓' : badge('inactive', 'gray')),
        td(el('div', { class: 'row' }, canW ? el('button', { class: 'sm', onclick: () => productForm(p) }, 'Edit') : null, can('inventory:adjust') && p.trackInventory ? el('button', { class: 'sm', onclick: () => stockForm(p) }, 'Stock') : null, el('button', { class: 'sm', onclick: () => history(p) }, 'History'))));
    }), [3, 4]));
    if (!rows.length) list.append(el('p', { class: 'muted' }, 'No products found.'));
  };

  function productForm(p) {
    const isNew = !p;
    const fields = [
      { name: 'sku', label: 'SKU', value: p?.sku, required: true, attrs: { maxlength: 64 } },
      { name: 'barcode', label: 'Barcode (optional)', value: p?.barcode ?? '', attrs: { maxlength: 64 } },
      { name: 'name', label: 'Name', value: p?.name, required: true, attrs: { maxlength: 120 } },
      { name: 'description', label: 'Description', value: p?.description ?? '' },
      { name: 'categoryId', label: 'Category', type: 'select', value: p?.categoryId, options: A.cats.filter((c) => c.isActive || c.id === p?.categoryId).map((c) => ({ value: c.id, label: c.name })) },
      { name: 'taxRuleId', label: 'Tax rule', type: 'select', value: p?.taxRuleId, options: A.taxes.map((t) => ({ value: t.id, label: `${t.name} (${t.rateBps / 100}% ${t.inclusive ? 'incl.' : 'excl.'})` })) },
      { name: 'priceCents', label: 'Price', type: 'money', value: p?.priceCents ?? 0, required: true },
      { name: 'trackInventory', label: 'Track inventory', type: 'checkbox', value: p?.trackInventory ?? true },
      ...(isNew ? [{ name: 'stockQty', label: 'Opening stock', type: 'number', value: 0, attrs: { min: 0, step: 1 } }] : []),
      { name: 'lowStockThreshold', label: 'Low-stock alert at', type: 'number', value: p?.lowStockThreshold ?? 5, attrs: { min: 0, step: 1 } },
      { name: 'isOnlineVisible', label: 'Show on online store', type: 'checkbox', value: p?.isOnlineVisible ?? true },
      { name: 'isActive', label: 'Active', type: 'checkbox', value: p?.isActive ?? true },
      { name: 'modifierGroupIds', label: 'Option groups', type: 'multicheck', value: p?.modifierGroupIds ?? [], options: A.groups.map((g) => ({ value: g.id, label: g.name })) },
    ];
    formModal({ title: isNew ? 'New product' : 'Edit ' + p.name, fields, wide: true, onSubmit: async (v) => {
      if (!(v.priceCents >= 0)) throw new Error('Enter a valid price');
      const body = { ...v, lowStockThreshold: v.lowStockThreshold ?? 5, ...(isNew ? { stockQty: v.stockQty ?? 0 } : {}) };
      if (isNew) await api.post('/api/admin/products', body); else await api.patch('/api/admin/products/' + p.id, body);
      toast('Product saved', 'ok'); await load();
    } });
  }
  const stockForm = (p) => formModal({ title: `Adjust stock · ${p.name}`, intro: `Current stock: ${p.stockQty}. Use a positive number to add and a negative number to remove.`,
    fields: [{ name: 'delta', label: 'Change (+/−)', type: 'number', required: true, attrs: { step: 1 } }, { name: 'reason', label: 'Reason', type: 'select', value: 'RESTOCK', options: [{ value: 'RESTOCK', label: 'Restock (adds)' }, { value: 'WASTE', label: 'Waste / spoilage (removes)' }, { value: 'ADJUSTMENT', label: 'Count correction (+/−)' }] }, { name: 'note', label: 'Note (optional)', attrs: { maxlength: 200 } }],
    onSubmit: async (v) => { if (!v.delta) throw new Error('Enter a non-zero change'); await api.post(`/api/admin/products/${p.id}/stock`, { delta: v.delta, reason: v.reason, ...(v.note ? { note: v.note } : {}) }); toast('Stock updated', 'ok'); await load(); } });
  const history = async (p) => {
    const rows = await api.get(`/api/admin/products/${p.id}/movements`).catch((e) => { toast(e.message, 'bad'); return []; });
    modal('Stock history · ' + p.name, rows.length ? table(['When', 'Change', 'Reason', 'By'], rows.map((r) => el('tr', null, td(fmtDate(r.createdAt)), td((r.delta > 0 ? '+' : '') + r.delta, 1), td(r.reason.replace('_', ' ').toLowerCase()), td(r.staff?.name ?? 'system'))), [1]) : el('p', { class: 'muted' }, 'No movements yet.'), { wide: true });
  };

  const search = el('input', { type: 'search', placeholder: 'Search name, SKU or barcode…', 'aria-label': 'Search products', oninput: debounce((e) => { f.q = e.target.value.trim(); reload(load)(); }, 250) });
  const cat = el('select', { 'aria-label': 'Category', onchange: (e) => { f.categoryId = e.target.value; reload(load)(); } }, el('option', { value: '' }, 'All categories'), A.cats.map((c) => el('option', { value: c.id }, c.name)));
  const low = el('label', { class: 'inline' }, el('input', { type: 'checkbox', onchange: (e) => { f.low = e.target.checked; reload(load)(); } }), 'Low stock only');
  root.replaceChildren(el('div', { class: 'row mb' }, el('h1', { class: 'grow' }, 'Products & stock'), canW ? el('button', { class: 'primary', onclick: () => productForm(null) }, '+ New product') : null),
    el('div', { class: 'row mb' }, el('div', { class: 'grow' }, search), cat, low), el('div', { class: 'card' }, list));
  if (location.hash.includes('low')) { f.low = true; low.firstChild.checked = true; }
  await load();
}

// ───────────── catalog setup ─────────────
async function setupPage(root) {
  await loadRefs();
  const draw = () => {
    const catForm = (c) => formModal({ title: c ? 'Edit category' : 'New category', fields: [{ name: 'name', label: 'Name', value: c?.name, required: true, attrs: { maxlength: 80 } }, { name: 'sortOrder', label: 'Sort order', type: 'number', value: c?.sortOrder ?? 0, attrs: { min: 0 } }, { name: 'isActive', label: 'Active', type: 'checkbox', value: c?.isActive ?? true }],
      onSubmit: async (v) => { const b = { name: v.name, sortOrder: v.sortOrder ?? 0, isActive: v.isActive }; if (c) await api.patch('/api/admin/categories/' + c.id, b); else await api.post('/api/admin/categories', b); await refresh(); } });
    const taxForm = (t) => formModal({ title: t ? 'Edit tax rule' : 'New tax rule', intro: t ? 'Changes apply to all future orders. Past orders keep the tax they were charged. This change is recorded in the audit log.' : undefined,
      fields: [{ name: 'name', label: 'Name', value: t?.name, required: true }, { name: 'rate', label: 'Rate (%)', type: 'number', value: t ? t.rateBps / 100 : 12, attrs: { step: 0.01, min: 0, max: 100 }, required: true }, { name: 'inclusive', label: 'Prices already include this tax', type: 'checkbox', value: t?.inclusive ?? true }, { name: 'isActive', label: 'Active', type: 'checkbox', value: t?.isActive ?? true }],
      onSubmit: async (v) => { const b = { name: v.name, rateBps: Math.round(v.rate * 100), inclusive: v.inclusive, isActive: v.isActive }; if (t) await api.patch('/api/admin/tax-rules/' + t.id, b); else await api.post('/api/admin/tax-rules', b); await refresh(); } });
    const groupForm = (g) => {
      const existing = g?.modifiers ?? [];
      formModal({ title: g ? 'Edit option group' : 'New option group', wide: true, intro: 'One option per line as “Name | price change”, e.g. “Large | 20.00”. Leave the price off for free options.',
        fields: [{ name: 'name', label: 'Group name (e.g. Size)', value: g?.name, required: true }, { name: 'minSelect', label: 'Minimum choices (0 = optional)', type: 'number', value: g?.minSelect ?? 0, attrs: { min: 0, max: 20 } }, { name: 'maxSelect', label: 'Maximum choices', type: 'number', value: g?.maxSelect ?? 1, attrs: { min: 1, max: 20 } },
          { name: 'options', label: 'Options', type: 'textarea', value: existing.filter((m) => m.isActive).map((m) => `${m.name} | ${centsToInput(m.priceDeltaCents)}`).join('\n') }],
        onSubmit: async (v) => {
          const mods = v.options.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
            const [name, price = '0'] = line.split('|').map((s) => s.trim());
            const cents = toCents(price || '0');
            if (!name || Number.isNaN(cents)) throw new Error(`Cannot read option: "${line}"`);
            const old = existing.find((m) => m.name.toLowerCase() === name.toLowerCase());
            return { ...(old ? { id: old.id } : {}), name, priceDeltaCents: cents, isActive: true };
          });
          if (!mods.length) throw new Error('Add at least one option');
          const b = { name: v.name, minSelect: v.minSelect ?? 0, maxSelect: v.maxSelect ?? 1, modifiers: mods };
          if (g) await api.put('/api/admin/modifier-groups/' + g.id, b); else await api.post('/api/admin/modifier-groups', b);
          await refresh();
        } });
    };
    root.replaceChildren(el('h1', null, 'Catalog setup'), el('div', { class: 'grid cols-2' },
      el('div', { class: 'card' }, el('div', { class: 'row mb' }, el('h2', { class: 'grow' }, 'Categories'), can('category:write') ? el('button', { class: 'sm primary', onclick: () => catForm(null) }, '+ Add') : null),
        table(['Name', 'Products', 'Active', ''], A.cats.map((c) => el('tr', null, td(c.name), td(c._count.products, 1), td(c.isActive ? '✓' : '–'), td(can('category:write') ? el('button', { class: 'sm', onclick: () => catForm(c) }, 'Edit') : ''))), [1])),
      el('div', { class: 'card' }, el('div', { class: 'row mb' }, el('h2', { class: 'grow' }, 'Tax rules'), can('tax:write') ? el('button', { class: 'sm primary', onclick: () => taxForm(null) }, '+ Add') : null),
        table(['Name', 'Rate', 'Mode', 'Active', ''], A.taxes.map((t) => el('tr', null, td(t.name), td(t.rateBps / 100 + '%', 1), td(t.inclusive ? 'Included' : 'Added on top'), td(t.isActive ? '✓' : '–'), td(can('tax:write') ? el('button', { class: 'sm', onclick: () => taxForm(t) }, 'Edit') : ''))), [1])),
      el('div', { class: 'card', id: 'groups' }, el('div', { class: 'row mb' }, el('h2', { class: 'grow' }, 'Option groups (sizes, add-ons…)'), can('product:write') ? el('button', { class: 'sm primary', onclick: () => groupForm(null) }, '+ Add') : null),
        table(['Group', 'Choices', 'Options', ''], A.groups.map((g) => el('tr', null, td(el('b', null, g.name)), td(`${g.minSelect}–${g.maxSelect}`), td(g.modifiers.filter((m) => m.isActive).map((m) => m.name + (m.priceDeltaCents ? ` (${m.priceDeltaCents > 0 ? '+' : ''}${money(m.priceDeltaCents)})` : '')).join(', ')), td(can('product:write') ? el('button', { class: 'sm', onclick: () => groupForm(g) }, 'Edit') : ''))))))); 
  };
  const refresh = async () => { await loadRefs(); draw(); toast('Saved', 'ok'); };
  draw();
}

// ───────────── staff ─────────────
async function staffPage(root) {
  const box = el('div', { class: 'card' });
  const load = async () => {
    const rows = await api.get('/api/admin/staff');
    box.replaceChildren(table(['Name', 'Email', 'Role', 'Status', 'Last sign-in', ''], rows.map((u) => {
      const me = u.id === A.user.id;
      return el('tr', null, td(el('b', null, u.name)), td(u.email), td(badge(ROLE_LABEL[u.role], 'gray')), td(u.isActive ? badge('Active', 'ok') : badge('Inactive', 'bad')), td(u.lastLoginAt ? fmtDate(u.lastLoginAt) : 'never'),
        td(me ? el('small', { class: 'muted' }, 'you') : el('div', { class: 'row' },
          el('button', { class: 'sm', onclick: () => formModal({ title: 'Change role · ' + u.name, intro: 'Takes effect immediately and is recorded in the audit log.', fields: [{ name: 'role', label: 'Role', type: 'select', value: u.role, options: ROLES }], onSubmit: async (v) => { await api.patch(`/api/admin/staff/${u.id}/role`, { role: v.role }); toast('Role updated', 'ok'); await load(); } }) }, 'Role'),
          ['CASHIER', 'KITCHEN_STAFF'].includes(u.role) ? el('button', { class: 'sm', onclick: () => formModal({ title: 'Set quick-switch PIN · ' + u.name, intro: 'A 4–6 digit PIN lets this person switch in at a signed-in terminal. Cashier and kitchen roles only.', fields: [{ name: 'pin', label: 'PIN', type: 'password', required: true, attrs: { inputmode: 'numeric', pattern: '[0-9]{4,6}', maxlength: 6, autocomplete: 'off' } }], onSubmit: async (v) => { await api.put(`/api/admin/staff/${u.id}/pin`, { pin: v.pin }); toast('PIN saved', 'ok'); } }) }, 'PIN') : null,
          el('button', { class: 'sm ' + (u.isActive ? 'danger' : ''), onclick: async () => { if (!u.isActive || await confirmModal(`Deactivate ${u.name}? They will be signed out immediately.`, { danger: true, confirmLabel: 'Deactivate' })) { await api.patch(`/api/admin/staff/${u.id}/active`, { isActive: !u.isActive }).then(load).catch((e) => toast(e.message, 'bad')); } } }, u.isActive ? 'Deactivate' : 'Activate'))));
    })));
  };
  const create = () => formModal({ title: 'New staff member', fields: [{ name: 'name', label: 'Full name', required: true }, { name: 'email', label: 'Email (used to sign in)', type: 'email', required: true }, { name: 'role', label: 'Role', type: 'select', value: 'CASHIER', options: ROLES }, { name: 'password', label: 'Temporary password (12+ characters)', type: 'password', required: true, attrs: { minlength: 12, autocomplete: 'new-password' } }],
    onSubmit: async (v) => { await api.post('/api/admin/staff', v); toast('Staff member created', 'ok'); await load(); } });
  root.replaceChildren(el('div', { class: 'row mb' }, el('h1', { class: 'grow' }, 'Staff'), el('button', { class: 'primary', onclick: create }, '+ New staff member')), box);
  await load();
}

// ───────────── audit log ─────────────
async function auditPage(root) {
  let rows = []; let filter = '';
  const box = el('div', { class: 'card' });
  const verifyOut = el('div');
  const draw = (more) => box.replaceChildren(table(['Time', 'Action', 'By', 'Entity', 'Details', 'Hash'], rows.map((r) => el('tr', null, td(fmtDate(r.createdAt)), td(el('code', null, r.action)), td(r.actor ?? r.actorType.toLowerCase()), td(r.entityType ? `${r.entityType} ${String(r.entityId ?? '').slice(0, 8)}` : ''), td(el('small', { class: 'muted' }, r.metadata ? JSON.stringify(r.metadata).slice(0, 110) : '')), td(el('small', { class: 'muted' }, r.hash))))), rows.length === 0 ? el('p', { class: 'muted' }, 'No entries.') : null, more ? el('button', { class: 'mt', onclick: () => reload(() => load(true))() }, 'Load more') : null);
  const load = async (append) => {
    const qs = new URLSearchParams({ limit: '50', ...(filter ? { action: filter } : {}), ...(append && rows.length ? { before: rows[rows.length - 1].id } : {}) });
    const page = await api.get('/api/admin/audit?' + qs);
    rows = append ? rows.concat(page) : page;
    draw(page.length === 50);
  };
  const verify = async () => {
    verifyOut.replaceChildren(el('p', { class: 'muted' }, 'Verifying…'));
    const r = await api.get('/api/admin/audit/verify');
    verifyOut.replaceChildren(r.ok ? el('p', null, badge('Chain intact', 'ok'), ` ${r.checked} entries verified. No record has been altered, removed or reordered.`) : el('p', null, badge('Chain BROKEN', 'bad'), ` at entry ${r.brokenAtId} after ${r.checked} valid entries. Investigate immediately.`));
  };
  root.replaceChildren(el('div', { class: 'row mb' }, el('h1', { class: 'grow' }, 'Audit log'), el('input', { placeholder: 'Filter by action (e.g. order.)', 'aria-label': 'Filter by action', oninput: debounce((e) => { filter = e.target.value.trim(); reload(() => load(false))(); }, 300) }), el('button', { onclick: reload(verify) }, 'Verify integrity')), verifyOut, box);
  await load(false);
}

// ───────────── boot ─────────────
(async () => {
  await loadConfig();
  document.title = config.storeName + ' Admin';
  try { setSession(await api.get('/api/staff/auth/me')); start(); } catch { showLogin(); }
})();
