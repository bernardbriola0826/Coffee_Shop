import { $, el, Api, config, loadConfig, money, toast, modal, fmtDate, uid, store, badge, statusBadge, centsToInput } from '/assets/shared/ui.js';

const api = new Api();
const app = $('#app');
const S = {
  catalog: null, cat: 'all', q: '', me: null,
  cart: store.get('cart', []),
  pending: null, // an order created but not yet paid
  co: { fulfillment: 'PICKUP', when: 'ASAP', scheduled: '', tipPct: 0, name: '', phone: '', email: '', line1: '', city: '', notes: '', key: uid(18), token: uid(32) },
  timers: [],
};
const saveCart = () => store.set('cart', S.cart);
const clearTimers = () => { S.timers.forEach(clearInterval); S.timers = []; };
const cartCount = () => S.cart.reduce((a, l) => a + l.qty, 0);
const lineUnit = (l) => l.baseCents + l.modifiers.reduce((a, m) => a + m.priceDeltaCents, 0);
const cartEstimate = () => S.cart.reduce((a, l) => a + lineUnit(l) * l.qty, 0);
const product = (id) => S.catalog?.products.find((p) => p.id === id);

async function refreshMe() {
  try { const d = await api.get('/api/storefront/auth/me'); S.me = d.user; api.csrf = d.csrfToken; } catch { S.me = null; api.csrf = null; }
}
async function loadCatalog() {
  S.catalog = await api.get('/api/storefront/catalog');
  // Drop cart lines whose product disappeared.
  const before = S.cart.length;
  S.cart = S.cart.filter((l) => product(l.productId));
  if (S.cart.length !== before) { saveCart(); toast('Some items in your cart are no longer available', 'bad'); }
}

// ───────────── shell ─────────────
function shell(content) {
  clearTimers();
  const count = cartCount();
  app.replaceChildren(
    el('div', { class: 'topbar' },
      el('a', { class: 'brand', href: '#/' }, config.storeName),
      el('span', { class: 'grow' }),
      el('button', { class: 'sm', onclick: askTrack }, 'Track order'),
      S.me ? el('button', { class: 'sm', onclick: () => (location.hash = '#/orders') }, 'My orders') : null,
      el('button', { class: 'sm', onclick: accountModal }, S.me ? `Hi, ${S.me.name.split(' ')[0]}` : 'Sign in'),
      el('button', { class: 'primary sm', onclick: cartModal }, `Cart (${count})${count ? ' · ' + money(cartEstimate()) : ''}`)),
    el('main', { class: 'store-main' }, content));
}

// ───────────── menu ─────────────
function menuView() {
  const grid = el('div', { class: 'pgrid' });
  const draw = () => {
    const q = S.q.toLowerCase();
    const items = S.catalog.products.filter((p) => (S.cat === 'all' || p.categoryId === S.cat) && (!q || p.name.toLowerCase().includes(q)));
    grid.replaceChildren(...(items.length ? items.map(productCard) : [el('p', { class: 'muted' }, 'Nothing matches your search.')]));
  };
  const chips = el('div', { class: 'chips' }, [{ id: 'all', name: 'All' }, ...S.catalog.categories].map((c) =>
    el('button', { class: 'chip' + (S.cat === c.id ? ' on' : ''), onclick: () => { S.cat = c.id; menuView(); } }, c.name)));
  const search = el('input', { type: 'search', placeholder: 'Search the menu…', value: S.q, 'aria-label': 'Search menu', oninput: (e) => { S.q = e.target.value; draw(); } });
  const hero = el('section', { class: 'store-hero' },
    el('div', { class: 'hero-copy' },
      el('span', { class: 'eyebrow' }, 'YOUR DAILY LITTLE LUXURY'),
      el('h1', null, 'Good days start with', el('br'), 'great coffee.'),
      el('p', null, 'Small-batch coffee, fresh bakes, and feel-good moments — made just for you.'),
      el('span', { class: 'hero-note' }, '✦ Freshly brewed · Lovingly made')),
    el('div', { class: 'hero-art' }, el('span', { class: 'hero-sticker' }, 'BREW', el('br'), 'HAPPY')));
  shell([hero, el('div', { class: 'menu-heading' }, el('div', null, el('span', { class: 'eyebrow' }, 'THE GOOD STUFF'), el('h2', null, 'Find your new favorite'))),
    el('div', { class: 'row mb menu-tools' }, el('div', { class: 'grow' }, chips), el('div', { class: 'search-box' }, search)), grid]);
  draw();
  // Live availability: re-sync stock every 15s while browsing the menu.
  S.timers.push(setInterval(async () => { try { await loadCatalog(); draw(); } catch { /* offline */ } }, 15000));
}

function addToCart(p, qty, mods, notes) {
  const key = [p.id, ...mods.map((x) => x.id).sort(), notes].join('|');
  const ex = S.cart.find((l) => l.key === key);
  if (ex) ex.qty = Math.min(99, ex.qty + qty);
  else S.cart.push({ key, productId: p.id, name: p.name, baseCents: p.priceCents, qty, modifiers: mods.map(({ id, name, priceDeltaCents }) => ({ id, name, priceDeltaCents })), notes });
  saveCart(); toast(`${p.name} added`, 'ok'); route();
}

const productArt = {
  'Ember Latte': 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?auto=format&fit=crop&w=900&q=85',
  'Midnight Bloom Americano': 'https://images.unsplash.com/photo-1510707577719-ae7c14805e3a?auto=format&fit=crop&w=900&q=85',
  'Honeycloud Croissant': 'https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=900&q=85',
  'Blueberry Orbit Muffin': 'https://images.unsplash.com/photo-1607958996333-41aef7caefaa?auto=format&fit=crop&w=900&q=85',
};
const fallbackArt = 'https://images.unsplash.com/photo-1442512595331-e89e73853f31?auto=format&fit=crop&w=900&q=85';
function productCard(p) {
  const art = productArt[p.name] || fallbackArt;
  return el('div', { class: 'card pcard' + (p.available ? '' : ' out') },
    el('div', { class: 'product-photo' }, el('img', { src: art, alt: p.name, loading: 'lazy' }), el('span', { class: 'photo-tag' }, p.categoryName || 'HOUSE FAVORITE')),
    el('div', { class: 'product-copy' }, el('b', null, p.name), p.description ? el('small', { class: 'muted' }, p.description) : null),
    el('div', { class: 'row' }, el('span', { class: 'price grow' }, money(p.priceCents)),
      !p.available ? badge('Out of stock', 'bad') : p.lowStock ? badge('Few left', 'warn') : null),
    el('button', { class: 'primary', disabled: !p.available, onclick: () => (p.modifierGroups.length ? productModal(p) : addToCart(p, 1, [], '')) }, p.modifierGroups.length ? 'Choose options' : 'Add to cart'));
}

function productModal(p) {
  const picks = new Map(p.modifierGroups.map((g) => [g.id, new Set()]));
  let qty = 1; let notes = '';
  const total = el('b');
  const err = el('div', { class: 'form-error' });
  const calc = () => { const mods = p.modifierGroups.flatMap((g) => g.modifiers.filter((m) => picks.get(g.id).has(m.id))); total.textContent = money((p.priceCents + mods.reduce((a, m) => a + m.priceDeltaCents, 0)) * qty); return mods; };
  const groups = p.modifierGroups.map((g) => {
    const single = g.maxSelect === 1;
    return el('fieldset', { class: 'card mb' }, el('legend', null, `${g.name} `, el('small', { class: 'muted' }, g.minSelect ? `(choose ${g.minSelect === g.maxSelect ? g.minSelect : g.minSelect + '–' + g.maxSelect})` : `(optional, up to ${g.maxSelect})`)),
      g.modifiers.map((m) => el('label', { class: 'inline' },
        el('input', { type: single ? 'radio' : 'checkbox', name: 'g_' + g.id, onchange: (e) => {
          const set = picks.get(g.id);
          if (single) { set.clear(); set.add(m.id); }
          else if (e.target.checked) { if (set.size >= g.maxSelect) { e.target.checked = false; return; } set.add(m.id); } else set.delete(m.id);
          calc();
        } }), `${m.name}${m.priceDeltaCents ? ' (+' + money(m.priceDeltaCents) + ')' : ''}`)));
  });
  const qtyEl = el('span', null, '1');
  const m = modal(p.name, el('div', null, p.description ? el('p', { class: 'muted' }, p.description) : null, groups,
    el('label', { for: 'pn' }, 'Notes (optional)'), el('input', { id: 'pn', maxLength: 200, oninput: (e) => { notes = e.target.value; } }),
    el('div', { class: 'row mt' },
      el('div', { class: 'stepper' }, el('button', { type: 'button', onclick: () => { qty = Math.max(1, qty - 1); qtyEl.textContent = qty; calc(); } }, '−'), qtyEl, el('button', { type: 'button', onclick: () => { qty = Math.min(99, qty + 1); qtyEl.textContent = qty; calc(); } }, '+')),
      el('span', { class: 'grow right' }, total)), err,
    el('div', { class: 'mt' }, el('button', { class: 'primary lg', onclick: () => {
      for (const g of p.modifierGroups) { const n = picks.get(g.id).size; if (n < g.minSelect) { err.textContent = `Please choose ${g.minSelect} option(s) for "${g.name}"`; return; } }
      const mods = calc();
      m.close(); addToCart(p, qty, mods, notes);
    } }, 'Add to cart'))));
  calc();
}

function cartModal() {
  const body = el('div');
  const m = modal('Your cart', body);
  const draw = () => {
    body.replaceChildren();
    if (!S.cart.length) { body.append(el('p', { class: 'muted' }, 'Your cart is empty.')); return; }
    S.cart.forEach((l) => body.append(el('div', { class: 'cart-line' },
      el('div', null, el('b', null, l.name), l.modifiers.length ? el('div', { class: 'hint' }, l.modifiers.map((x) => x.name).join(', ')) : null, l.notes ? el('div', { class: 'hint' }, '“' + l.notes + '”') : null,
        el('div', { class: 'stepper mt' },
          el('button', { class: 'sm', onclick: () => { l.qty--; if (l.qty <= 0) S.cart = S.cart.filter((x) => x !== l); saveCart(); draw(); route(true); } }, '−'), l.qty,
          el('button', { class: 'sm', onclick: () => { l.qty = Math.min(99, l.qty + 1); saveCart(); draw(); route(true); } }, '+'),
          el('button', { class: 'sm link', onclick: () => { S.cart = S.cart.filter((x) => x !== l); saveCart(); draw(); route(true); } }, 'Remove'))),
      el('div', { class: 'right' }, money(lineUnit(l) * l.qty)))));
    body.append(el('div', { class: 'kv total' }, el('span', null, 'Estimated total'), el('span', null, money(cartEstimate()))), el('p', { class: 'hint' }, 'Final price and tax are confirmed at checkout.'),
      el('button', { class: 'primary lg mt', onclick: () => { m.close(); location.hash = '#/checkout'; } }, 'Go to checkout'));
  };
  draw();
}

// ───────────── account ─────────────
function accountModal() {
  if (S.me) {
    const m = modal('Your account', el('div', null, el('p', null, S.me.email),
      el('button', { onclick: async () => { await api.post('/api/storefront/auth/logout'); S.me = null; api.csrf = null; m.close(); toast('Signed out'); route(); } }, 'Sign out')));
    return;
  }
  let mode = 'login';
  const err = el('div', { class: 'form-error' });
  const f = { name: el('input', { id: 'a_n', autocomplete: 'name' }), email: el('input', { id: 'a_e', type: 'email', autocomplete: 'username', required: true }), pass: el('input', { id: 'a_p', type: 'password', autocomplete: 'current-password', required: true, minLength: 10 }) };
  const nameRow = el('div', { hidden: true }, el('label', { for: 'a_n' }, 'Full name'), f.name);
  const submit = el('button', { class: 'primary', type: 'submit' }, 'Sign in');
  const tabs = el('div', { class: 'tabs' });
  const setMode = (x) => {
    mode = x; nameRow.hidden = x === 'login'; submit.textContent = x === 'login' ? 'Sign in' : 'Create account';
    f.pass.autocomplete = x === 'login' ? 'current-password' : 'new-password';
    tabs.replaceChildren(...['login', 'register'].map((t) => el('button', { type: 'button', class: mode === t ? 'on' : '', onclick: () => setMode(t) }, t === 'login' ? 'Sign in' : 'Register')));
  };
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; submit.disabled = true;
    try {
      const d = mode === 'login' ? await api.post('/api/storefront/auth/login', { email: f.email.value, password: f.pass.value }) : await api.post('/api/storefront/auth/register', { email: f.email.value, name: f.name.value, password: f.pass.value });
      S.me = d.user; api.csrf = d.csrfToken; m.close(); toast('Welcome, ' + d.user.name, 'ok'); route();
    } catch (ex) { err.textContent = ex.message; } finally { submit.disabled = false; }
  } }, nameRow, el('label', { for: 'a_e' }, 'Email'), f.email, el('label', { for: 'a_p' }, 'Password (10+ characters)'), f.pass, err, el('div', { class: 'mt' }, submit));
  const m = modal('Account', el('div', null, tabs, form));
  setMode('login');
}

// ───────────── checkout ─────────────
async function checkoutView() {
  if (!S.cart.length && !S.pending) { location.hash = '#/'; return; }
  const co = S.co;
  if (S.me) { co.name ||= S.me.name; co.email ||= S.me.email; }
  const summary = el('div', { class: 'card' });
  const errBox = el('div', { class: 'form-error', role: 'alert' });
  const payBtn = el('button', { class: 'primary lg', type: 'submit' }, 'Place order & pay');
  let quote = null;

  const items = () => S.cart.map((l) => ({ productId: l.productId, quantity: l.qty, modifierIds: l.modifiers.map((m) => m.id), ...(l.notes ? { notes: l.notes } : {}) }));
  const requote = async () => {
    try {
      let tip = 0;
      if (co.tipPct > 0) { const base = await api.post('/api/storefront/quote', { items: items(), fulfillment: co.fulfillment, tipCents: 0 }); tip = Math.round(((base.priced.subtotalCents + base.priced.taxCents) * co.tipPct) / 100); }
      quote = await api.post('/api/storefront/quote', { items: items(), fulfillment: co.fulfillment, tipCents: tip });
      drawSummary();
    } catch (ex) { errBox.textContent = ex.message; }
  };
  const drawSummary = () => {
    const p = quote.priced;
    summary.replaceChildren(el('h3', null, 'Order summary'),
      ...S.cart.map((l, i) => el('div', { class: 'kv' }, el('span', null, `${l.qty} × ${l.name}`), el('span', null, money(p.lines[i]?.totalCents ?? 0)))),
      el('div', { class: 'kv mt' }, el('span', { class: 'muted' }, 'Subtotal'), el('span', null, money(p.subtotalCents))),
      el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Tax'), el('span', null, money(p.taxCents))),
      p.deliveryFeeCents ? el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Delivery'), el('span', null, money(p.deliveryFeeCents))) : null,
      p.tipCents ? el('div', { class: 'kv' }, el('span', { class: 'muted' }, 'Tip'), el('span', null, money(p.tipCents))) : null,
      el('div', { class: 'kv total' }, el('span', null, 'Total'), el('span', null, money(p.totalCents))),
      quote.unavailable.length ? el('p', { class: 'form-error' }, 'Not enough stock: ' + quote.unavailable.map((u) => `${u.name} (${u.available} left)`).join(', ')) : null);
    payBtn.disabled = quote.unavailable.length > 0;
  };

  const field = (id, label, props = {}) => [el('label', { for: id }, label), el('input', { id, value: co[props.k ?? id] ?? '', oninput: (e) => { co[props.k ?? id] = e.target.value; }, ...props.attrs })];
  const radio = (name, val, label, cur, set) => el('label', { class: 'inline' }, el('input', { type: 'radio', name, checked: cur === val, onchange: () => set(val) }), label);
  const addrBox = el('div', { hidden: co.fulfillment !== 'DELIVERY' }, el('h3', { class: 'mt' }, 'Delivery address'), ...field('line1', 'Street address', { attrs: { autocomplete: 'street-address' } }), ...field('city', 'City', { attrs: { autocomplete: 'address-level2' } }));
  const timeBox = el('div', { hidden: co.when !== 'LATER' });
  const dt = el('input', { type: 'datetime-local', id: 'sched', value: co.scheduled, oninput: (e) => { co.scheduled = e.target.value; } });
  const minDate = new Date(Date.now() + (config.minLeadMinutes + 1) * 60000); minDate.setSeconds(0, 0);
  dt.min = new Date(minDate.getTime() - minDate.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  timeBox.append(el('label', { for: 'sched' }, 'Choose date & time'), dt);

  const form = el('form', { onsubmit: async (e) => { e.preventDefault(); await place(); } },
    el('h3', null, 'How would you like your order?'),
    el('div', null, radio('ful', 'PICKUP', 'Pickup', co.fulfillment, (v) => { co.fulfillment = v; addrBox.hidden = true; requote(); }), radio('ful', 'DELIVERY', `Delivery (+${money(config.deliveryFeeCents)})`, co.fulfillment, (v) => { co.fulfillment = v; addrBox.hidden = false; requote(); })),
    el('div', { class: 'mt' }, radio('when', 'ASAP', 'As soon as possible', co.when, (v) => { co.when = v; timeBox.hidden = true; }), radio('when', 'LATER', 'Schedule for later', co.when, (v) => { co.when = v; timeBox.hidden = false; })), timeBox,
    el('h3', { class: 'mt' }, 'Your details'), ...field('name', 'Name', { attrs: { autocomplete: 'name', required: true } }), ...field('phone', 'Phone', { attrs: { autocomplete: 'tel', required: true, inputMode: 'tel' } }), ...field('email', 'Email (optional)', { attrs: { type: 'email', autocomplete: 'email' } }), addrBox,
    el('h3', { class: 'mt' }, 'Tip'), el('div', { class: 'chips' }, [0, 5, 10, 15].map((p) => el('button', { type: 'button', class: 'chip' + (co.tipPct === p ? ' on' : ''), onclick: (e) => { co.tipPct = p; [...e.target.parentNode.children].forEach((b) => b.classList.remove('on')); e.target.classList.add('on'); requote(); } }, p ? p + '%' : 'No tip'))),
    el('label', { for: 'notes' }, 'Order notes (optional)'), el('input', { id: 'notes', maxLength: 300, value: co.notes, oninput: (e) => { co.notes = e.target.value; } }), errBox, el('div', { class: 'mt' }, payBtn));

  const pendingBanner = S.pending ? el('div', { class: 'card mb' }, `Order #${S.pending.orderNumber} is reserved for you. `, el('button', { class: 'primary sm', onclick: () => payModal(S.pending) }, 'Pay now')) : null;
  shell([el('h1', null, 'Checkout'), pendingBanner, el('div', { class: 'co-grid' }, el('div', { class: 'card' }, form), summary)]);
  if (S.cart.length) await requote();

  async function place() {
    errBox.textContent = '';
    if (!S.me && (!co.name.trim() || !co.phone.trim())) { errBox.textContent = 'Please enter your name and phone number'; return; }
    if (!/^[0-9+()\-\s]{7,20}$/.test(co.phone.trim()) && !S.me) { errBox.textContent = 'Please enter a valid phone number'; return; }
    if (co.when === 'LATER' && !co.scheduled) { errBox.textContent = 'Please choose a time'; return; }
    payBtn.disabled = true;
    try {
      const body = {
        items: items(), fulfillment: co.fulfillment, tipCents: quote?.priced.tipCents ?? 0, idempotencyKey: co.key, trackingToken: co.token,
        ...(co.when === 'LATER' ? { scheduledFor: new Date(co.scheduled).toISOString() } : {}),
        ...(co.phone.trim() ? { guest: { name: co.name.trim() || S.me?.name, phone: co.phone.trim(), ...(co.email.trim() ? { email: co.email.trim() } : {}) } } : {}),
        ...(co.fulfillment === 'DELIVERY' ? { deliveryAddress: { line1: co.line1, city: co.city } } : {}),
        ...(co.notes.trim() ? { notes: co.notes.trim() } : {}),
      };
      const r = await api.post('/api/storefront/checkout', body);
      S.pending = { ...r, token: co.token };
      if (!r.payment) return paid(S.pending);
      payModal(S.pending);
    } catch (ex) { errBox.textContent = ex.message; if (ex.code === 'OUT_OF_STOCK') requote(); } finally { payBtn.disabled = false; }
  }
}

function paid(o) {
  const recent = store.get('recent', []).filter((r) => r.token !== o.token);
  recent.unshift({ token: o.token, orderNumber: o.orderNumber });
  store.set('recent', recent.slice(0, 10));
  S.cart = []; saveCart(); S.pending = null;
  Object.assign(S.co, { key: uid(18), token: uid(32), notes: '' });
  location.hash = '#/track/' + o.token;
}

function payModal(o) {
  const err = el('div', { class: 'form-error' });
  const run = async (token) => {
    err.textContent = '';
    try {
      const r = await api.post('/api/storefront/payments/confirm', { providerRef: o.payment.providerRef, token });
      m.close();
      if (r.status === 'SUCCEEDED') { toast('Payment received. Thank you!', 'ok'); paid(o); }
      else { S.pending = null; Object.assign(S.co, { key: uid(18), token: uid(32) }); toast('Payment was declined. Your order was cancelled; nothing was charged.', 'bad'); route(); }
    } catch (ex) { err.textContent = ex.message; }
  };
  const m = modal('Payment', el('div', null, el('p', null, `Order #${o.orderNumber}`), el('div', { class: 'kv total' }, el('span', null, 'Amount due'), el('span', null, money(o.totalCents))),
    el('p', { class: 'hint mt' }, 'Test mode: no real card is used. In production this step is the payment provider’s secure card form, so card numbers never touch this server.'),
    el('div', { class: 'row mt' }, el('button', { class: 'primary', onclick: () => run('tok_success') }, 'Pay with test card (approved)'), el('button', { class: 'danger', onclick: () => run('tok_declined') }, 'Test card (declined)')), err,
    el('p', { class: 'hint mt' }, 'Your items are held for a few minutes while you pay.')), { onClose: () => route() });
}

// ───────────── tracking & history ─────────────
const STEPS = [['PENDING', 'Received'], ['PREPARING', 'Preparing'], ['READY', 'Ready'], ['COMPLETED', 'Completed']];
function orderDetail(o) {
  const idx = STEPS.findIndex(([s]) => s === o.status);
  return el('div', null,
    o.status === 'CANCELLED' ? el('p', null, badge('Cancelled', 'bad')) : o.status === 'PENDING_PAYMENT' ? el('p', null, badge('Awaiting payment', 'warn')) :
      el('div', { class: 'steps' }, STEPS.map(([s, label], i) => el('span', { class: i < idx ? 'done' : i === idx ? 'cur' : '' }, label))),
    el('p', { class: 'muted' }, `${o.fulfillment === 'DELIVERY' ? 'Delivery' : 'Pickup'}${o.scheduledFor ? ' · scheduled ' + fmtDate(o.scheduledFor) : ''} · placed ${fmtDate(o.createdAt)}`),
    ...o.items.map((i) => el('div', { class: 'kv' }, el('span', null, `${i.quantity} × ${i.name}${i.modifiers.length ? ' (' + i.modifiers.join(', ') + ')' : ''}`), el('span', null, money(i.totalCents)))),
    el('div', { class: 'kv total' }, el('span', null, 'Total'), el('span', null, money(o.totalCents))), el('p', { class: 'hint' }, 'Payment: ' + o.paymentStatus.toLowerCase().replace('_', ' ')));
}

async function trackView(token) {
  const box = el('div', { class: 'card' }, 'Loading…');
  shell([el('h1', null, 'Order status'), box]);
  const load = async () => {
    try { const o = await api.post('/api/storefront/orders/track', { token }); box.replaceChildren(el('h2', null, `Order #${o.orderNumber} `, statusBadge(o.status)), orderDetail(o), el('p', { class: 'hint' }, 'Bookmark this page to check back. It updates automatically.')); }
    catch (ex) { box.replaceChildren(el('p', { class: 'form-error' }, ex.status === 404 ? 'We could not find that order.' : ex.message)); }
  };
  await load();
  S.timers.push(setInterval(load, 5000));
}

function askTrack() {
  const recent = store.get('recent', []);
  modal('Track an order', recent.length ? el('div', null, el('p', { class: 'muted' }, 'Recent orders on this device:'), recent.map((r) => el('div', { class: 'row mb' }, el('span', { class: 'grow' }, '#' + r.orderNumber), el('a', { class: 'btn sm', href: '#/track/' + r.token, onclick: () => document.querySelector('.modal-bg')?.remove() }, 'View')))) : el('p', { class: 'muted' }, 'Orders you place on this device appear here. Sign in to see your full history.'));
}

async function ordersView() {
  if (!S.me) { location.hash = '#/'; return; }
  const box = el('div');
  shell([el('h1', null, 'My orders'), box]);
  const load = async () => {
    const list = await api.get('/api/storefront/orders');
    box.replaceChildren(...(list.length ? list.map((o) => el('div', { class: 'card mb' }, el('h3', null, `#${o.orderNumber} `, statusBadge(o.status)), orderDetail(o))) : [el('p', { class: 'muted' }, 'No orders yet.')]));
  };
  await load();
  S.timers.push(setInterval(() => load().catch(() => {}), 8000));
}

// ───────────── router ─────────────
async function route(soft) {
  const h = location.hash || '#/';
  try {
    if (h.startsWith('#/track/')) return await trackView(h.slice(8));
    if (h === '#/checkout') { if (soft && !S.cart.length) location.hash = '#/'; return await checkoutView(); }
    if (h === '#/orders') return await ordersView();
    if (!S.catalog) await loadCatalog();
    S.cat = S.cat === 'all' || S.catalog.categories.some((c) => c.id === S.cat) ? S.cat : 'all';
    menuView();
  } catch (ex) { shell(el('div', { class: 'card' }, el('p', { class: 'form-error' }, ex.message), el('button', { onclick: () => route() }, 'Retry'))); }
}
window.addEventListener('hashchange', () => route());

(async () => {
  await loadConfig();
  document.title = config.storeName;
  await refreshMe();
  await route();
})();
