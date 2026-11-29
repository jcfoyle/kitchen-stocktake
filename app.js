import { store, isDemo } from './store.js';

const $app = document.getElementById('app');
const $sheet = document.getElementById('sheet');
const $backdrop = document.getElementById('sheet-backdrop');
const $toast = document.getElementById('toast');

const S = {
  user: null,
  hid: null,
  household: null,
  locations: [],
  items: [],
  tab: localStorage.getItem('kitchen-tab') || 'all',
  unsub: null,
};

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (Math.round(n * 100) / 100).toString();

function toast(msg, ms = 2200) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), ms);
}
async function safely(fn) {
  try { return await fn(); } catch (e) { console.error(e); toast(e.message || 'Something went wrong'); }
}

// ------------------------------------------------------------------ Boot
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

const pendingJoin = new URLSearchParams(location.search).get('join');
if (pendingJoin) sessionStorage.setItem('kitchen-join', pendingJoin.toUpperCase());

store.init(async user => {
  S.user = user;
  if (S.unsub) { S.unsub(); S.unsub = null; }
  S.hid = null;
  if (!user) return renderWelcome();
  $app.innerHTML = '<div class="center muted">Loading your kitchen…</div>';
  await safely(async () => {
    const join = sessionStorage.getItem('kitchen-join');
    if (join) {
      sessionStorage.removeItem('kitchen-join');
      history.replaceState(null, '', location.pathname);
      S.hid = await store.joinHousehold(join);
      toast("You've joined the kitchen");
    } else {
      S.hid = await store.getHouseholdId();
    }
  });
  if (S.hid) startHousehold(); else renderSetup();
}).catch(e => {
  console.error(e);
  $app.innerHTML = `<div class="center">Couldn't start the app. Check your connection and reopen it.<br><small class="muted">${esc(e.message)}</small></div>`;
});

function startHousehold() {
  S.unsub = store.subscribe(S.hid, data => {
    Object.assign(S, data);
    if (S.tab !== 'all' && !S.locations.some(l => l.id === S.tab)) S.tab = 'all';
    renderMain();
    if ($sheet.dataset.kind === 'settings') renderSettings();
  });
}

// ------------------------------------------------------------------ Welcome / setup
function renderWelcome() {
  $app.innerHTML = `
    ${isDemo ? '<div class="demo-banner">Demo mode: data stays on this device only.</div>' : ''}
    <div class="welcome">
      <div class="logo">🥕</div>
      <h1>Kitchen Stocktake</h1>
      <p>See what's in the fridge, freezer and pantry from anywhere, shared between you both.</p>
      <button class="btn" id="signin">${isDemo ? 'Try the demo' : 'Sign in with Google'}</button>
    </div>`;
  document.getElementById('signin').onclick = e => {
    e.target.disabled = true;
    safely(() => store.signIn()).finally(() => (e.target.disabled = false));
  };
}

function renderSetup() {
  $app.innerHTML = `
    <div class="welcome">
      <div class="logo">🏠</div>
      <h1>Hi ${esc(S.user.name?.split(' ')[0] || 'there')}</h1>
      <p>Set up your kitchen, or join the one your partner already made.</p>
      <button class="btn" id="create">Set up our kitchen</button>
      <div class="or">or join with a code</div>
      <label class="field"><input type="text" id="code" placeholder="6-letter code" maxlength="6" autocapitalize="characters" autocomplete="off" style="text-align:center;letter-spacing:.2em;text-transform:uppercase"></label>
      <button class="btn secondary" id="join">Join kitchen</button>
      <div class="or"></div>
      <button class="btn ghost" id="out">Sign out</button>
    </div>`;
  document.getElementById('create').onclick = () => safely(async () => {
    S.hid = await store.createHousehold('Our kitchen');
    startHousehold();
  });
  document.getElementById('join').onclick = () => safely(async () => {
    const code = document.getElementById('code').value;
    if (code.trim().length < 6) return toast('Enter the 6-letter code');
    S.hid = await store.joinHousehold(code);
    startHousehold();
  });
  document.getElementById('out').onclick = () => store.signOut();
}

// ------------------------------------------------------------------ Main list
function itemsFor(locId) {
  return S.items.filter(i => i.locationId === locId).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

function rowHtml(it) {
  const unit = it.unit ? esc(it.unit) : '';
  const sub = [];
  if (S.tab === 'all') { /* grouped already */ }
  if (it.note) sub.push(esc(it.note));
  return `
    <div class="row ${it.qty <= 0 ? 'zero' : ''}" data-id="${it.id}">
      <button class="info" data-act="edit">
        <div class="name">${esc(it.name)}</div>
        ${sub.length ? `<div class="sub">${sub.join(' · ')}</div>` : ''}
      </button>
      <div class="qty">
        <button data-act="dec" aria-label="One less">−</button>
        <div class="n">${fmt(it.qty)}${unit ? `<small>${unit}</small>` : ''}</div>
        <button data-act="inc" aria-label="One more">+</button>
      </div>
    </div>`;
}

function renderMain() {
  const tabs = [{ id: 'all', name: 'All', emoji: '' }, ...S.locations];
  const count = id => (id === 'all' ? S.items.length : S.items.filter(i => i.locationId === id).length);
  const shown = S.tab === 'all' ? S.locations : S.locations.filter(l => l.id === S.tab);

  let body = '';
  if (!S.locations.length) {
    body = `<div class="empty"><div class="big">📦</div>No places yet. Add one in settings ⚙️</div>`;
  } else if (!S.items.length) {
    body = `<div class="empty"><div class="big">🛒</div>Nothing here yet.<br>Tap <b>Add item</b> to start your stocktake.</div>`;
  } else {
    for (const loc of shown) {
      const its = itemsFor(loc.id);
      if (S.tab === 'all' && !its.length) continue;
      body += `<div class="group-title">${esc(loc.emoji)} ${esc(loc.name)}</div>`;
      body += its.length
        ? `<div class="list">${its.map(rowHtml).join('')}</div>`
        : `<div class="empty">Nothing in the ${esc(loc.name.toLowerCase())} yet.</div>`;
    }
  }

  $app.innerHTML = `
    ${isDemo ? '<div class="demo-banner">Demo mode: data stays on this device only.</div>' : ''}
    <header>
      <div class="topbar">
        <h1>${esc(S.household?.name || 'Kitchen')}</h1>
        <button class="icon-btn" id="settings" aria-label="Settings">⚙️</button>
      </div>
      <nav class="tabs">
        ${tabs.map(t => `<button class="tab ${S.tab === t.id ? 'active' : ''}" data-tab="${t.id}">${esc(t.emoji)} ${esc(t.name)}<span class="count">${count(t.id)}</span></button>`).join('')}
      </nav>
    </header>
    <main>${body}</main>
    <button class="fab" id="add">＋ Add item</button>`;

  $app.querySelector('.tabs').onclick = e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    S.tab = b.dataset.tab;
    localStorage.setItem('kitchen-tab', S.tab);
    renderMain();
  };
  // Keep the active tab in view
  $app.querySelector('.tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  document.getElementById('settings').onclick = openSettings;
  document.getElementById('add').onclick = () => openItem(null);
  $app.querySelector('main').onclick = e => {
    const btn = e.target.closest('[data-act]');
    const row = e.target.closest('.row');
    if (!btn || !row) return;
    const it = S.items.find(i => i.id === row.dataset.id);
    if (!it) return;
    if (btn.dataset.act === 'edit') return openItem(it);
    const delta = btn.dataset.act === 'inc' ? 1 : -1;
    const qty = Math.max(0, Math.round((it.qty + delta) * 100) / 100);
    if (qty === it.qty) return;
    const patch = { qty };
    if (qty > 0 && it.status === 'out') patch.status = 'ok';
    safely(() => store.updateItem(it.id, patch));
  };
}

// ------------------------------------------------------------------ Sheets
function openSheet(kind, html) {
  $sheet.dataset.kind = kind;
  $sheet.innerHTML = `<div class="sheet-handle"></div>${html}`;
  $sheet.hidden = false;
  $backdrop.hidden = false;
}
function closeSheet() {
  $sheet.hidden = true;
  $backdrop.hidden = true;
  $sheet.dataset.kind = '';
  $sheet.innerHTML = '';
}
$backdrop.onclick = closeSheet;
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$sheet.hidden) closeSheet(); });

function openItem(it) {
  const isNew = !it;
  const locId = it?.locationId || (S.tab !== 'all' ? S.tab : S.locations[0]?.id);
  if (!locId) return toast('Add a place first in settings ⚙️');
  openSheet('item', `
    <div class="sheet-head"><h2>${isNew ? 'Add item' : 'Edit item'}</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <form id="item-form" autocomplete="off">
      <label class="field"><span>What is it?</span>
        <input type="text" name="name" required maxlength="80" placeholder="e.g. Milk" value="${esc(it?.name)}" enterkeyhint="done">
      </label>
      <div class="field"><span class="muted" style="display:block;font-size:13px;font-weight:600;margin-bottom:6px">Where is it?</span>
        <div class="chips" id="loc-chips">
          ${S.locations.map(l => `<button type="button" class="chip ${l.id === locId ? 'on' : ''}" data-loc="${l.id}">${esc(l.emoji)} ${esc(l.name)}</button>`).join('')}
        </div>
      </div>
      <div class="two">
        <label class="field"><span>How many?</span>
          <div class="stepper">
            <button type="button" data-step="-1">−</button>
            <input type="number" name="qty" inputmode="decimal" min="0" step="any" value="${it ? fmt(it.qty) : 1}">
            <button type="button" data-step="1">+</button>
          </div>
        </label>
        <label class="field"><span>Unit (optional)</span>
          <input type="text" name="unit" maxlength="20" placeholder="e.g. L, kg, packs" value="${esc(it?.unit)}" list="units">
          <datalist id="units"><option value="packs"><option value="bottles"><option value="cans"><option value="jars"><option value="L"><option value="kg"><option value="g"><option value="bags"></datalist>
        </label>
      </div>
      <label class="field"><span>Note (optional)</span>
        <input type="text" name="note" maxlength="120" placeholder="e.g. brand, best before" value="${esc(it?.note)}">
      </label>
      <button class="btn" type="submit">${isNew ? 'Add' : 'Save'}</button>
      ${isNew ? '<button class="btn secondary" type="button" id="add-another">Add and add another</button>' : '<button class="btn danger" type="button" id="del">Remove item</button>'}
      ${!isNew && it.updatedBy ? `<p class="muted" style="font-size:13px;text-align:center;margin:14px 0 0">Last changed by ${esc(it.updatedBy)}, ${new Date(it.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>` : ''}
    </form>`);

  const form = document.getElementById('item-form');
  let chosen = locId;
  if (isNew) setTimeout(() => form.name.focus(), 50);
  $sheet.querySelector('[data-close]').onclick = closeSheet;
  document.getElementById('loc-chips').onclick = e => {
    const c = e.target.closest('[data-loc]');
    if (!c) return;
    chosen = c.dataset.loc;
    [...e.currentTarget.children].forEach(x => x.classList.toggle('on', x === c));
  };
  form.querySelectorAll('[data-step]').forEach(b => (b.onclick = () => {
    form.qty.value = fmt(Math.max(0, (Number(form.qty.value) || 0) + Number(b.dataset.step)));
  }));

  const read = () => ({
    name: form.name.value.trim(),
    locationId: chosen,
    qty: Math.max(0, Number(form.qty.value) || 0),
    unit: form.unit.value.trim(),
    note: form.note.value.trim(),
  });
  const save = async again => {
    const d = read();
    if (!d.name) { form.name.focus(); return toast('Give it a name'); }
    if (isNew) {
      const dupe = S.items.find(i => i.name.toLowerCase() === d.name.toLowerCase() && i.locationId === d.locationId);
      if (dupe) return toast(`${dupe.name} is already there. Tap it in the list to change it.`, 3200);
      await safely(() => store.addItem(d));
      toast(`Added ${d.name}`);
      if (again) {
        form.name.value = ''; form.qty.value = 1; form.unit.value = ''; form.note.value = '';
        form.name.focus();
        return;
      }
    } else {
      if (d.qty > 0 && it.status === 'out') d.status = 'ok';
      await safely(() => store.updateItem(it.id, d));
    }
    closeSheet();
  };
  form.onsubmit = e => { e.preventDefault(); save(false); };
  document.getElementById('add-another')?.addEventListener('click', () => save(true));
  document.getElementById('del')?.addEventListener('click', async () => {
    if (!confirm(`Remove ${it.name}?`)) return;
    await safely(() => store.deleteItem(it.id));
    closeSheet();
    toast(`Removed ${it.name}`);
  });
}

// ------------------------------------------------------------------ Settings
function openSettings() {
  openSheet('settings', '');
  renderSettings();
}

function renderSettings() {
  const h = S.household || {};
  const members = Object.values(h.memberNames || {});
  const link = `${location.origin}${location.pathname}?join=${h.inviteCode}`;
  const scroll = $sheet.scrollTop;
  $sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div class="sheet-head"><h2>Settings</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>

    <div class="card">
      <h3>Kitchen name</h3>
      <input type="text" id="hname" maxlength="40" value="${esc(h.name)}">
    </div>

    <div class="card">
      <h3>Places</h3>
      <div id="locs">
        ${S.locations.map((l, i) => `
          <div class="loc-row" data-id="${l.id}">
            <input type="text" class="emoji" maxlength="4" value="${esc(l.emoji)}" aria-label="Icon">
            <input type="text" class="grow lname" maxlength="30" value="${esc(l.name)}" aria-label="Name">
            <button class="icon-btn" data-move="-1" ${i === 0 ? 'disabled style="opacity:.3"' : ''} aria-label="Move up">↑</button>
            <button class="icon-btn" data-del aria-label="Delete">🗑️</button>
          </div>`).join('')}
      </div>
      <div class="loc-row" style="border-top:1px solid var(--line);margin-top:6px;padding-top:12px">
        <input type="text" class="emoji" id="new-emoji" maxlength="4" placeholder="🧺">
        <input type="text" class="grow" id="new-loc" maxlength="30" placeholder="Add a place, e.g. Spice rack">
        <button class="icon-btn" id="add-loc" aria-label="Add place" style="background:var(--brand-soft);color:var(--brand)">＋</button>
      </div>
    </div>

    <div class="card">
      <h3>Share with your partner</h3>
      <p class="muted" style="margin:0">${members.length > 1 ? `Shared by ${members.map(esc).join(' and ')}.` : 'Only you are in this kitchen so far.'} To add someone, send them the link, or have them sign in and enter this code:</p>
      <div class="code">${esc(h.inviteCode || '—')}</div>
      <button class="btn secondary" id="share">Send invite link</button>
    </div>

    <div class="card">
      <h3>Account</h3>
      <p class="muted" style="margin:0 0 12px">Signed in as ${esc(S.user.name)}${S.user.email ? ` (${esc(S.user.email)})` : ''}</p>
      <button class="btn ghost" id="signout">Sign out</button>
    </div>`;
  $sheet.scrollTop = scroll;

  $sheet.querySelector('[data-close]').onclick = closeSheet;
  const hname = document.getElementById('hname');
  hname.onchange = () => hname.value.trim() && safely(() => store.updateHouseholdName(hname.value.trim()));

  $sheet.querySelectorAll('#locs .loc-row').forEach(row => {
    const id = row.dataset.id;
    const loc = S.locations.find(l => l.id === id);
    row.querySelector('.emoji').onchange = e => safely(() => store.updateLocation(id, { emoji: e.target.value.trim() }));
    row.querySelector('.lname').onchange = e => e.target.value.trim() && safely(() => store.updateLocation(id, { name: e.target.value.trim() }));
    row.querySelector('[data-move]').onclick = () => {
      const i = S.locations.findIndex(l => l.id === id);
      if (i <= 0) return;
      const prev = S.locations[i - 1];
      safely(() => Promise.all([store.updateLocation(id, { order: prev.order }), store.updateLocation(prev.id, { order: loc.order })]));
    };
    row.querySelector('[data-del]').onclick = async () => {
      const n = S.items.filter(i => i.locationId === id).length;
      const others = S.locations.filter(l => l.id !== id);
      const moveTo = n && others.length ? others[0] : null;
      const msg = !n ? `Delete ${loc.name}?`
        : moveTo ? `Delete ${loc.name}? Its ${n} item${n > 1 ? 's' : ''} will move to ${moveTo.name}.`
        : `Delete ${loc.name} and its ${n} item${n > 1 ? 's' : ''}?`;
      if (!confirm(msg)) return;
      await safely(() => store.deleteLocation(id, moveTo?.id));
    };
  });

  const addLoc = () => {
    const name = document.getElementById('new-loc').value.trim();
    if (!name) return document.getElementById('new-loc').focus();
    const emoji = document.getElementById('new-emoji').value.trim() || '📦';
    const order = Math.max(-1, ...S.locations.map(l => l.order)) + 1;
    safely(() => store.addLocation({ name, emoji, order }));
  };
  document.getElementById('add-loc').onclick = addLoc;
  document.getElementById('new-loc').onkeydown = e => e.key === 'Enter' && addLoc();

  document.getElementById('share').onclick = async () => {
    const text = `Join our kitchen stocktake: ${link} (code ${h.inviteCode})`;
    if (navigator.share) {
      try { await navigator.share({ title: 'Kitchen Stocktake', text: 'Join our kitchen stocktake', url: link }); } catch {}
    } else {
      await navigator.clipboard?.writeText(text);
      toast('Invite link copied');
    }
  };
  document.getElementById('signout').onclick = async () => { closeSheet(); await store.signOut(); };
}
