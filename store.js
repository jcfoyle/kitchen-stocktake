// Data layer. Two backends with the same shape:
//  - FirebaseStore: Google sign-in + Firestore, shared live between phones.
//  - LocalStore: demo mode on one device (used until Firebase settings are filled in).
//
// Data model (room left for later steps):
//  households/{hid}            { name, members: [uid], memberNames: {uid: name}, inviteCode, createdAt }
//  households/{hid}/locations  { name, emoji, order }
//  households/{hid}/items      { name, locationId, qty, unit, minQty, status, note, createdAt, updatedAt, updatedBy }
//      status: 'ok' | 'low' | 'out'   (step 2: one-tap low/out)
//      minQty: number | null          (step 3: "keep at least" for the shopping list)
//  users/{uid}                 { householdId }
//  invites/{code}              { householdId }

import { firebaseConfig } from './firebase-config.js';

export const DEFAULT_LOCATIONS = [
  { name: 'Fridge', emoji: '🧊' },
  { name: 'Freezer', emoji: '❄️' },
  { name: 'Pantry', emoji: '🥫' },
];


function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function newItemFields(data, user) {
  const now = Date.now();
  return {
    name: data.name.trim(),
    locationId: data.locationId,
    qty: Number(data.qty) || 0,
    unit: (data.unit || '').trim(),
    minQty: data.minQty === '' || data.minQty == null ? null : Number(data.minQty),
    status: data.status || 'ok',
    note: (data.note || '').trim(),
    createdAt: now,
    updatedAt: now,
    updatedBy: user?.name || '',
  };
}

export const isDemo = !firebaseConfig.apiKey;

// ---------------------------------------------------------------- Firebase
class FirebaseStore {
  async init(onUser) {
    const fb = await import('./vendor/firebase.js');
    const auth = fb, fs = fb, { initializeApp } = fb;
    this.a = auth;
    this.f = fs;
    const app = initializeApp(firebaseConfig);
    this.auth = auth.getAuth(app);
    // Keeps a copy on the phone so the app still works with poor signal.
    this.db = fs.initializeFirestore(app, {
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
    });
    auth.getRedirectResult(this.auth).catch(() => {});
    auth.onAuthStateChanged(this.auth, u => {
      this.user = u ? { uid: u.uid, name: u.displayName || u.email, email: u.email, photo: u.photoURL } : null;
      onUser(this.user);
    });
  }

  async signIn() {
    const provider = new this.a.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await this.a.signInWithPopup(this.auth, provider);
    } catch (e) {
      if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) {
        await this.a.signInWithRedirect(this.auth, provider);
      } else if (e.code !== 'auth/popup-closed-by-user') throw e;
    }
  }

  signOut() { return this.a.signOut(this.auth); }

  async getHouseholdId() {
    const { doc, getDoc } = this.f;
    const snap = await getDoc(doc(this.db, 'users', this.user.uid));
    const hid = snap.exists() ? snap.data().householdId : null;
    if (!hid) return null;
    // Make sure we are still a member.
    try {
      const h = await getDoc(doc(this.db, 'households', hid));
      if (h.exists() && h.data().members.includes(this.user.uid)) return hid;
    } catch {}
    return null;
  }

  async createHousehold(name) {
    const { doc, collection, writeBatch } = this.f;
    const hRef = doc(collection(this.db, 'households'));
    const code = makeCode();
    const b1 = writeBatch(this.db);
    b1.set(hRef, {
      name: name || 'Our kitchen',
      members: [this.user.uid],
      memberNames: { [this.user.uid]: this.user.name },
      inviteCode: code,
      createdAt: Date.now(),
    });
    b1.set(doc(this.db, 'users', this.user.uid), { householdId: hRef.id });
    await b1.commit();
    // Second batch: rules for these need the household to exist first.
    const b2 = writeBatch(this.db);
    b2.set(doc(this.db, 'invites', code), { householdId: hRef.id });
    DEFAULT_LOCATIONS.forEach((l, i) => b2.set(doc(collection(hRef, 'locations')), { ...l, order: i }));
    await b2.commit();
    return hRef.id;
  }

  async joinHousehold(code) {
    const { doc, getDoc, updateDoc, setDoc, arrayUnion } = this.f;
    code = code.trim().toUpperCase();
    const inv = await getDoc(doc(this.db, 'invites', code));
    if (!inv.exists()) throw new Error("That code didn't match a kitchen. Check it and try again.");
    const hid = inv.data().householdId;
    const hRef = doc(this.db, 'households', hid);
    const h = await getDoc(hRef);
    if (!h.data().members.includes(this.user.uid)) {
      await updateDoc(hRef, { members: arrayUnion(this.user.uid), [`memberNames.${this.user.uid}`]: this.user.name });
    }
    await setDoc(doc(this.db, 'users', this.user.uid), { householdId: hid });
    return hid;
  }

  async leaveHousehold() {
    const { doc, setDoc } = this.f;
    await setDoc(doc(this.db, 'users', this.user.uid), { householdId: null });
  }

  subscribe(hid, cb) {
    const { doc, collection, onSnapshot } = this.f;
    this.hid = hid;
    const state = { household: null, locations: [], items: [] };
    const emit = () => cb({ ...state });
    const hRef = doc(this.db, 'households', hid);
    const unsubs = [
      onSnapshot(hRef, s => { state.household = { id: s.id, ...s.data() }; emit(); }),
      onSnapshot(collection(hRef, 'locations'), s => {
        state.locations = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.order - b.order);
        emit();
      }),
      onSnapshot(collection(hRef, 'items'), s => {
        state.items = s.docs.map(d => ({ id: d.id, ...d.data() }));
        emit();
      }),
    ];
    return () => unsubs.forEach(u => u());
  }

  updateHouseholdName(name) { return this.f.updateDoc(this.f.doc(this.db, 'households', this.hid), { name }); }

  _col(name) { return this.f.collection(this.db, 'households', this.hid, name); }
  _doc(name, id) { return this.f.doc(this.db, 'households', this.hid, name, id); }

  addItem(data) { return this.f.addDoc(this._col('items'), newItemFields(data, this.user)); }
  updateItem(id, patch) {
    return this.f.updateDoc(this._doc('items', id), { ...patch, updatedAt: Date.now(), updatedBy: this.user.name });
  }
  deleteItem(id) { return this.f.deleteDoc(this._doc('items', id)); }
  addLocation(data) { return this.f.addDoc(this._col('locations'), data); }
  updateLocation(id, patch) { return this.f.updateDoc(this._doc('locations', id), patch); }
  async deleteLocation(id, moveItemsTo) {
    const { writeBatch, getDocs, query, where } = this.f;
    const b = writeBatch(this.db);
    const snap = await getDocs(query(this._col('items'), where('locationId', '==', id)));
    snap.forEach(d => moveItemsTo ? b.update(d.ref, { locationId: moveItemsTo }) : b.delete(d.ref));
    b.delete(this._doc('locations', id));
    await b.commit();
  }
}

// ---------------------------------------------------------------- Local demo
class LocalStore {
  constructor() { this.key = 'kitchen-demo'; this.listeners = new Set(); }
  _load() { try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return {}; } }
  _save(d) { localStorage.setItem(this.key, JSON.stringify(d)); this.listeners.forEach(f => f()); }
  _id() { return Math.random().toString(36).slice(2, 12); }

  async init(onUser) {
    this.onUser = onUser;
    const d = this._load();
    this.user = d.user || null;
    onUser(this.user);
  }
  async signIn() {
    const d = this._load();
    d.user = this.user = { uid: 'demo', name: 'Demo user', email: '' };
    this._save(d);
    this.onUser(this.user);
  }
  async signOut() {
    const d = this._load();
    delete d.user;
    this.user = null;
    this._save(d);
    this.onUser(null);
  }
  async getHouseholdId() { return this._load().household ? 'demo' : null; }
  async createHousehold(name) {
    const d = this._load();
    d.household = { id: 'demo', name: name || 'Our kitchen', members: ['demo'], memberNames: { demo: 'Demo user' }, inviteCode: 'DEMO12' };
    d.locations = DEFAULT_LOCATIONS.map((l, i) => ({ id: this._id(), ...l, order: i }));
    d.items = [];
    this._save(d);
    return 'demo';
  }
  async joinHousehold() { throw new Error('Joining needs the shared (Firebase) version. Demo mode is one device only.'); }
  async updateHouseholdName(name) { this._mut(d => { d.household.name = name; }); }
  async leaveHousehold() { const d = this._load(); delete d.household; this._save(d); }
  subscribe(hid, cb) {
    const f = () => {
      const d = this._load();
      cb({ household: d.household, locations: [...(d.locations || [])].sort((a, b) => a.order - b.order), items: d.items || [] });
    };
    this.listeners.add(f);
    f();
    return () => this.listeners.delete(f);
  }
  _mut(fn) { const d = this._load(); fn(d); this._save(d); }
  async addItem(data) { this._mut(d => d.items.push({ id: this._id(), ...newItemFields(data, this.user) })); }
  async updateItem(id, patch) {
    this._mut(d => { const it = d.items.find(i => i.id === id); if (it) Object.assign(it, patch, { updatedAt: Date.now(), updatedBy: this.user.name }); });
  }
  async deleteItem(id) { this._mut(d => { d.items = d.items.filter(i => i.id !== id); }); }
  async addLocation(data) { this._mut(d => d.locations.push({ id: this._id(), ...data })); }
  async updateLocation(id, patch) { this._mut(d => Object.assign(d.locations.find(l => l.id === id), patch)); }
  async deleteLocation(id, moveTo) {
    this._mut(d => {
      d.items = moveTo ? d.items.map(i => i.locationId === id ? { ...i, locationId: moveTo } : i) : d.items.filter(i => i.locationId !== id);
      d.locations = d.locations.filter(l => l.id !== id);
    });
  }
}

export const store = isDemo ? new LocalStore() : new FirebaseStore();
