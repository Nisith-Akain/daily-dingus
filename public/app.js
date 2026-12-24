import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInAnonymously, signInWithEmailAndPassword, linkWithCredential,
  reauthenticateWithCredential, EmailAuthProvider, deleteUser, signOut,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, query, where,
  orderBy, limit, startAfter, onSnapshot, getDoc, getDocFromCache, getDocs, getDocsFromServer,
  collectionGroup, deleteDoc, writeBatch, runTransaction,
  serverTimestamp, increment, Bytes,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig, root } from './config.js';
import { hasSlur } from './clean.js';

const BUILT_IN = {
  memes: 'Memes', news: 'News', conspiracies: 'Conspiracy theories', facts: 'Fake facts', science: 'Bad science',
  history: 'Rewritten history', sightings: 'Sightings', advice: 'Terrible advice', random: 'Random',
};
const PAGE = 20;
const MAX_BYTES = 900000;      // Firestore documents stop at 1 MiB
const TARGET_BYTES = 130000;   // what photos are squeezed to
const MENU = 3;                // channels in the top menu, so it stays short
const POSTS_A_DAY = 10;        // per person in 24 hours
const DAY = 86400000;
const COMMENTS = 50;
const MAX_ADS = 12;
const KEEP_BYTES = 700000000;  // pictures kept before the oldest are cleared
const KEEP_POSTS = 10000;
const LINES = 15;
const COMMENT_LINES = 8;
const KINDS = {                // what the post window is making
  post: { title: 80, body: 500, lines: LINES, pics: 1, words: 60 },
  forum: { title: 120, body: 5000, lines: 100, pics: 3, words: 400 },
};
const REACTIONS = {
  moldy: ['\u{1F9C0}', 'Moldy', 'false'],
  aged: ['\u{1F95B}', 'Aged well', 'true'],
  sus: ['\u{1F928}', 'Sus', 'suspicious'],
};
const TAGS = { real: '100% real', trust: 'Source: trust me bro', fake: 'Definitely fake' };
const NO_SLURS = "That has a slur in it, and those aren't allowed here. Take it out and try again.";
const WIDE = matchMedia('(min-width: 1100px)');

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

const at = (...path) => doc(db, ...root, ...path);

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value));

let me = null;          // { uid, alias }
let made = new Map();   // channels people made: id -> { id, ref, data }
let crowd = { today: 0, before: 0 };   // how many people are active, see checkIn
let menu = stored('menu', []);   // channels in the top menu, after Everything
if (stored('menuSet', 1) < 3) {   // the starting channels changed, so everyone begins with the new ones
  menu = ['memes', 'news', 'conspiracies'];
  store('menu', menu);
  store('menuSet', 3);
}
let recent = new Map(); // latest activity across the site: id -> data
const remembered = new Map(); // other posts seen this visit, for the side panels: id -> data
let backfilled = false;
let ads = new Map();    // id -> { id, ref, data }
let adOrder = [];       // shuffled ids, so everyone's ad gets a turn
let adAt = 0;
let pending = null;     // a post to scroll to once its channel has loaded
let channel = null;     // null means every channel
let forums = false;     // on the page that lists forums
let forumId = null;     // the forum being read
let topic = null;       // its post, like the ones in posts
let unsubscribe = null;
let posts = new Map();  // id -> { id, ref, snap, data, node }
let sort = 'top';       // or 'new'
let oldest = null;
let unseen = 0;

/* ---------- small helpers ---------- */

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 4000);
}

function explain(e) {
  console.error(e);
  if (e.code === 'resource-exhausted') return 'Daily Dingus has used up its free allowance for today. Try again tomorrow.';
  if (e.code === 'unavailable' || e.code === 'auth/network-request-failed') return 'No connection. Check your internet and try again.';
  if (e.code === 'auth/too-many-requests') return 'Too many new aliases from this network. Try again in an hour.';
  return null;
}

function ask(title, text, yes) {
  $('askH').textContent = title;
  $('askText').textContent = text;
  $('askYes').textContent = yes;
  const dlg = $('askDlg');
  dlg.returnValue = 'no';
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener('close', () => done(dlg.returnValue === 'yes'), { once: true }));
}

function ago(date) {
  const mins = Math.floor((Date.now() - date) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)} hr ago`;
  if (mins < 10080) { const d = Math.floor(mins / 1440); return d === 1 ? 'yesterday' : `${d} days ago`; }
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
setInterval(() => document.querySelectorAll('time').forEach((t) => { t.textContent = ago(new Date(t.dateTime)); }), 60000);

/* ---------- who you are ---------- */

const authReady = new Promise((ready) => {
  onAuthStateChanged(auth, async (user) => {
    if (user && me?.uid !== user.uid) await loadMe(user);
    if (!user && me) { me = null; showMe(); }   // deleted, here or in another tab
    ready();
  });
});

async function loadMe(user) {
  me = { uid: user.uid, alias: null };
  try {
    const mine = (await getDoc(at('users', user.uid))).data();
    me.alias = mine?.alias ?? null;
    me.seenDay = mine?.seenDay ?? 0;
  } catch (e) { explain(e); }
  checkIn();
  showMe();
}

const channelName = (id) => BUILT_IN[id] ?? made.get(id)?.data.name ?? id.replaceAll('-', ' ');

function showMe() {
  $('aliasBtn').textContent = me?.alias ?? 'Pick an alias';
  $('aliasBtn').setAttribute('aria-label', me?.alias ? `Your alias is ${me.alias}. Change it` : 'Pick an alias');
  posts.forEach((p) => { refresh(p); p.comments?.forEach(refresh); });
  if (topic) { refresh(topic); topic.comments?.forEach(refresh); }
  showChannelInfo();
  drawSides();
  drawAds();
}

// Counts each person with an alias once a day (UTC). How many votes it takes to remove
// something depends on this, so it isn't a big deal if one check-in is missed.
async function checkIn() {
  const day = Math.floor(Date.now() / DAY);
  if (!me?.alias || me.seenDay >= day) return;
  const who = me;
  who.seenDay = day;
  try {
    await runTransaction(db, async (tx) => {
      const user = (await tx.get(at('users', who.uid))).data();
      const was = (await tx.get(at('room', 'crowd'))).data() ?? { day: 0, today: 0, before: 0 };
      if (!user || user.seenDay >= day) return;
      tx.update(at('users', who.uid), { seenDay: day });
      tx.set(at('room', 'crowd'), was.day === day
        ? { ...was, today: was.today + 1 }
        : { day, today: 1, before: was.day === day - 1 ? was.today : 0 });
    });
  } catch (e) { console.warn('check-in skipped', e.code); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIn(); });

function watchCrowd() {
  onSnapshot(at('room', 'crowd'), (snap) => {
    const before = need();
    crowd = snap.data() ?? { today: 0, before: 0 };
    if (need() !== before) showMe();   // every vote button says how many are needed
  }, (e) => { explain(e); setTimeout(watchCrowd, 60000); });
}

async function ensureUser() {
  await authReady;
  if (!auth.currentUser) await signInAnonymously(auth);
  if (me?.uid !== auth.currentUser.uid) await loadMe(auth.currentUser);
}

/* ---------- tokens: how an alias comes back after the browser forgets it ---------- */

// A token is 20 random characters. It works as a sign-in that nobody has to make up or remember.
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // no I, L, O or U, which are easy to misread
const newToken = () => [...crypto.getRandomValues(new Uint8Array(20))].map((n) => LETTERS[n % 32]).join('');
const showToken = (t) => `DINGUS-${t.match(/.{4}/g).join('-')}`;
function readToken(text) {
  const t = text.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^DINGUS/, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return t.length === 20 && [...t].every((c) => LETTERS.includes(c)) ? t : null;
}
async function tokenLogin(t) {
  const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
    .map((n) => n.toString(16).padStart(2, '0')).join('');
  return [`${(await hash(`name:${t}`)).slice(0, 40)}@dailydingus.invalid`, await hash(`pass:${t}`)];
}
const tokenFor = (uid) => { const kept = stored('token', null); return kept?.uid === uid ? kept : null; };

// Gives the person signed in here a token, or finds the one they have. It's written down before it's
// switched on, so a dropped connection can't leave a working token that nobody knows.
async function ensureToken() {
  const user = auth.currentUser;
  let kept = tokenFor(user.uid);
  if (kept?.on) return kept.token;
  if (!kept) {
    if (!user.isAnonymous) return null;   // has one, but this browser lost its copy
    kept = { uid: user.uid, token: newToken(), on: false };
    store('token', kept);
  }
  const login = await tokenLogin(kept.token);
  try {
    await linkWithCredential(user, EmailAuthProvider.credential(...login));
  } catch (e) {
    if (!['auth/email-already-in-use', 'auth/provider-already-linked', 'auth/credential-already-in-use'].includes(e.code)) throw e;
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(...login));   // it did get switched on last time
  }
  store('token', { ...kept, on: true });
  return kept.token;
}

async function drawToken() {
  const who = me.uid;
  $('tokenOut').value = 'Getting your token';
  $('copyBtn').disabled = true;
  $('tokenErr').textContent = '';
  try {
    const t = await ensureToken();
    if (me?.uid !== who) return;
    $('tokenOut').value = t ? showToken(t) : '';
    $('copyBtn').disabled = !t;
    if (!t) $('tokenErr').textContent = 'This browser lost its copy of your token. The one you saved still works.';
  } catch (e) {
    $('tokenOut').value = '';
    $('tokenErr').textContent = explain(e) ?? "Your token didn't load. Close this and try again.";
  }
}

$('tokenOut').addEventListener('focus', () => $('tokenOut').select());
$('copyBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('tokenOut').value);
    $('copyBtn').textContent = 'Copied';
    setTimeout(() => { $('copyBtn').textContent = 'Copy'; }, 2000);
  } catch { $('tokenOut').focus(); $('tokenErr').textContent = "It didn't copy. Select the token and copy it yourself."; }
});

/* ---------- the alias window ---------- */

let afterAlias = null;
function openAlias(then) {
  afterAlias = then ?? null;
  const mine = !!me?.alias;
  $('aliasH').textContent = mine ? 'Your alias' : 'Pick an alias';
  $('aliasIntro').hidden = mine;
  $('aliasForm').hidden = false;
  $('aliasIn').value = me?.alias ?? '';
  $('tokenIn').value = '';
  $('aliasErr').textContent = $('useErr').textContent = $('byeErr').textContent = '';
  $('tokenBox').hidden = $('byeBox').hidden = !mine;
  $('tokenRow').hidden = true;
  $('useBox').hidden = $('useBox').open = $('byeBox').open = false;
  $('useH').textContent = mine ? 'Switch to another alias with its token' : 'Already have an alias? Use its token';
  if (mine) drawToken();
  $('aliasDlg').showModal();
}

// Someone new sees their token once before carrying on, because it's no use if they never save it.
function showNewToken() {
  $('aliasH').textContent = `You're ${me.alias}`;
  $('aliasForm').hidden = $('useBox').hidden = $('byeBox').hidden = true;
  $('tokenBox').hidden = $('tokenRow').hidden = false;
  $('tokenDone').focus();
  drawToken();
}
$('tokenDone').addEventListener('click', () => { $('aliasDlg').close(); afterAlias?.(); });

async function saveAlias(alias) {
  await ensureUser();
  const key = alias.toLowerCase();
  await runTransaction(db, async (tx) => {
    const claimRef = at('aliases', key);
    const userRef = at('users', me.uid);
    const claim = await tx.get(claimRef);
    const user = await tx.get(userRef);
    if (claim.exists() && claim.data().uid !== me.uid) throw Object.assign(new Error('taken'), { code: 'taken' });
    if (!claim.exists()) tx.set(claimRef, { uid: me.uid });
    if (user.exists()) tx.update(userRef, { alias, aliasKey: key });
    else tx.set(userRef, { alias, aliasKey: key });
  });
}

$('aliasForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const alias = $('aliasIn').value.trim();
  const err = $('aliasErr');
  err.textContent = '';
  if (!/^[A-Za-z0-9āēīōūĀĒĪŌŪ][A-Za-z0-9āēīōūĀĒĪŌŪ_-]{1,19}$/.test(alias)) {
    err.textContent = 'Use 2 to 20 letters, numbers, dashes or underscores, starting with a letter or number.';
    return;
  }
  if (hasSlur(alias)) { err.textContent = "That alias has a slur in it. Pick another one."; return; }
  const btn = ev.submitter ?? $('aliasForm').querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const first = !me?.alias;
    try { await saveAlias(alias); } catch (e) {
      if (e.code !== 'permission-denied' || !first) throw e;
      await forgetMe();   // this sign-in was deleted on another device, so start with a new one
      await saveAlias(alias);
    }
    me.alias = alias;
    showMe();
    checkIn();
    if (first) { showNewToken(); return; }
    $('aliasDlg').close();
    toast(`You're posting as ${alias}`);
    afterAlias?.();
  } catch (e) {
    err.textContent = e.code === 'taken' ? `${alias} is taken. Try another one.` : explain(e) ?? "That alias didn't save. Try again.";
  } finally { btn.disabled = false; }
});

$('useForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('useErr');
  err.textContent = '';
  const token = readToken($('tokenIn').value);
  if (!token) { err.textContent = "That isn't a whole token. It's DINGUS and five groups of four letters and numbers."; return; }
  if (me?.alias && tokenFor(me.uid)?.token === token) { err.textContent = `That's the token for ${me.alias}, which you're using now.`; return; }
  if (me?.alias && !await ask('Switch alias?', `Save the token for ${me.alias} first, or you won't be able to come back to it.`, 'Switch')) return;
  const btn = $('useForm').querySelector('[type=submit]');
  btn.disabled = true;
  try {
    await authReady;
    const { user } = await signInWithEmailAndPassword(auth, ...await tokenLogin(token));
    store('token', { uid: user.uid, token, on: true });
    forgetPicks();
    if (!(await getDoc(at('users', user.uid))).exists()) {
      await forgetMe();
      err.textContent = 'That alias was deleted.';
      return;
    }
    await loadMe(user);
    $('aliasDlg').close();
    toast(`Welcome back, ${me.alias}`);
    afterAlias?.();
  } catch (e) {
    err.textContent = ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password'].includes(e.code) ? 'No alias has that token. Check it for typos.'
      : e.code === 'auth/too-many-requests' ? 'Too many tries. Wait a few minutes and try again.'
      : explain(e) ?? "The token didn't go through. Try again.";
  } finally { btn.disabled = false; }
});

/* ---------- deleting an alias ---------- */

// Signs this browser out and forgets everything it kept for that person.
async function forgetMe() {
  localStorage.removeItem('token');
  forgetPicks();
  await signOut(auth);
  me = null;
  showMe();
}

// Everything they wrote, voted out or not, 20 at a time until there's none left.
async function eachOfMine(from, each) {
  const uid = me.uid;
  for (;;) {
    const snap = await getDocsFromServer(query(from, where('uid', '==', uid), limit(20)));
    for (const d of snap.docs) await each(d);
    if (snap.size < 20) return;
  }
}

async function deleteMyWords() {
  await eachOfMine(collection(db, ...root, 'posts'), async (d) => {
    const from = await forumOf(d.data());
    await runTransaction(db, (tx) => takeDown(tx, d.id, () => true, d.data(), from));
    drop(d.id);
    recent.delete(d.id);
  });
  await eachOfMine(collectionGroup(db, 'comments'), async (d) => {
    try {
      if (d.data().hidden) throw Object.assign(new Error('not counted'), { code: 'not-found' });
      const post = d.ref.parent.parent;
      await uncomment(d.ref, d.data(), post, (await getDoc(post)).data());
    } catch (e) {
      if (!['not-found', 'permission-denied'].includes(e.code)) throw e;
      await deleteDoc(d.ref);   // the post it was on is gone, so there's no count to change
    }
  });
  await eachOfMine(collection(db, ...root, 'ads'), (d) => deleteDoc(d.ref));
}

async function sayGoodbye(all) {
  const { alias, uid } = me;
  if (!await ask(`Delete ${alias} for good?`, all
    ? 'Your alias, posts, comments and ads will all be gone, and your token will stop working. Channels you made stay, because other people post in them.'
    : `Your token will stop working. Your posts, comments and ads stay up as ${alias}, and you won't be able to delete them later.`,
  all ? 'Delete everything' : 'Delete alias')) return;
  const err = $('byeErr');
  const btn = $(all ? 'byeAll' : 'byeAlias');
  const label = btn.textContent;
  const buttons = $('aliasDlg').querySelectorAll('button[type=submit], #byeAll, #byeAlias');
  err.textContent = '';
  buttons.forEach((b) => { b.disabled = true; });
  btn.textContent = 'Deleting, keep this open';
  try {
    if (all) await deleteMyWords();
    const batch = writeBatch(db);
    batch.delete(at('users', uid));
    batch.set(at('gone', uid), {});
    await batch.commit();
    // The alias is gone from here on. What's left is tidying up, so a hiccup isn't worth stopping for.
    if (all) await eachOfMine(collection(db, ...root, 'aliases'), (d) => deleteDoc(d.ref)).catch((e) => console.warn('name kept', e));
    try {
      const kept = tokenFor(uid);
      if (kept?.on) await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(...await tokenLogin(kept.token)));
      await deleteUser(auth.currentUser);
    } catch (e) { console.warn('sign-in kept', e.code); }
    await forgetMe();
    $('picks').replaceChildren();
    draw();
    drawSides();
    $('aliasDlg').close();
    toast(all ? `${alias} and everything they wrote is gone` : `${alias} is gone. The posts are still up`);
  } catch (e) {
    err.textContent = explain(e) ?? "It didn't all delete. Press the button again to finish.";
    draw();
    drawSides();
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
    btn.textContent = label;
  }
}
$('byeAlias').addEventListener('click', () => sayGoodbye(false));
$('byeAll').addEventListener('click', () => sayGoodbye(true));

/* ---------- images ---------- */

const toBlob = (canvas, type, q) => new Promise((r) => canvas.toBlob(r, type, q));

// A GIF with one frame is only a photo, and shrinks like one.
async function isStill(file) {
  if (!('ImageDecoder' in window)) return false;
  const dec = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type });
  try { await dec.tracks.ready; await dec.completed; return dec.tracks.selectedTrack.frameCount === 1; }
  catch { return false; }
  finally { dec.close(); }
}

async function prepareImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); }
  catch { throw new Error("That file can't be read as an image. Use a JPG, PNG, WebP or GIF."); }
  const { width, height } = bmp;
  if (file.type === 'image/gif' && !await isStill(file)) {
    // Redrawing a GIF would freeze it, so it goes up untouched.
    if (file.size > MAX_BYTES) throw new Error(`That GIF is ${(file.size / 1e6).toFixed(1)} MB. GIFs can be up to 0.9 MB.`);
    return { blob: file, w: Math.min(width, 10000), h: Math.min(height, 10000) };
  }
  let blob, w, h;
  // Posts show pictures up to 1000 wide and 640 tall. At these settings the loss doesn't show side by side.
  for (const side of [1200, 1000, 760, 560]) {
    const k = Math.min(1, side / width, 1.07 * side / height);
    w = Math.max(1, Math.round(width * k));
    h = Math.max(1, Math.round(height * k));
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    for (const q of [0.65, 0.55]) {
      blob = await toBlob(canvas, 'image/webp', q);
      if (blob?.type !== 'image/webp') {   // Safari can't write WebP
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        blob = await toBlob(canvas, 'image/jpeg', q + 0.1);   // JPEG shows its losses sooner
      }
      if (blob.size <= TARGET_BYTES) return { blob, w, h };
    }
  }
  if (blob.size <= MAX_BYTES) return { blob, w, h };
  throw new Error("That image won't shrink enough to post. Try a smaller one.");
}

// The check runs in this browser, so pictures aren't sent anywhere to be looked at.
// It's about 5 MB, so it only loads once someone picks a picture.
let checker = null;
let checks = 0;
const waiting = new Map();   // id -> { resolve, reject }
function stopChecker(e) {
  checker?.terminate();
  checker = null;
  waiting.forEach((w) => w.reject(e));
  waiting.clear();
}
function scorePicture(bitmap) {
  if (!checker) {
    checker = new Worker('./vendor/nsfw-1/check.js', { type: 'module' });
    checker.onerror = (e) => stopChecker(e);
    checker.onmessage = ({ data }) => {
      if (data.error) { stopChecker(new Error(data.error)); return; }
      waiting.get(data.id)?.resolve(data.scores);
      waiting.delete(data.id);
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++checks;
    waiting.set(id, { resolve, reject });
    checker.postMessage({ id, bitmap }, [bitmap]);
    setTimeout(() => { if (waiting.has(id)) stopChecker(new Error('check timed out')); }, 90000);
  });
}
async function gifFrames(blob) {
  if (!('ImageDecoder' in window)) return [];   // then only the first frame gets checked
  const frames = [];
  const dec = new ImageDecoder({ data: await blob.arrayBuffer(), type: blob.type });
  try {
    await dec.tracks.ready;
    const count = dec.tracks.selectedTrack.frameCount;
    const some = Math.min(count, 8);
    for (let i = 0; i < some; i++) {
      const { image } = await dec.decode({ frameIndex: Math.floor(i * count / some) });
      frames.push(await createImageBitmap(image));
      image.close();
    }
  } finally { dec.close(); }
  return frames;
}
const EXPLICIT = 0.5;     // how sure the check must be, from 0 to 1
const SUGGESTIVE = 0.9;
async function isExplicit(blob) {
  const views = [await createImageBitmap(blob), ...(blob.type === 'image/gif' ? await gifFrames(blob).catch(() => []) : [])];
  for (const view of views) {
    let s;
    try { s = await scorePicture(view); }
    catch (e) { console.error(e); throw new Error("The picture check didn't work, so this picture can't be added. Check your internet and try again."); }
    if (s.porn + s.hentai >= EXPLICIT || s.porn + s.hentai + s.sexy >= SUGGESTIVE) return true;
  }
  return false;
}

let picked = [];       // { blob, w, h, url }
let checking = false;
async function pick(files) {
  if (checking || !files.length) return;
  const { pics } = KINDS[making];
  if (pics === 1) dropImages();   // a new picture takes the place of the old one
  const err = $('postErr');
  err.textContent = '';
  checking = $('postBtn').disabled = $('fileIn').disabled = true;
  try {
    for (const file of files) {
      if (picked.length >= pics) { err.textContent = pics === 1 ? 'A post can have one picture, so only the first was added.' : `A forum can have ${pics} pictures, so the rest were left out.`; break; }
      $('postBtn').textContent = 'Checking picture';
      const ready = await prepareImage(file);
      if (await isExplicit(ready.blob)) throw new Error('That picture looks too explicit for Daily Dingus. Try a different one.');
      picked.push({ ...ready, url: URL.createObjectURL(ready.blob) });
      drawPicked();
    }
  } catch (e) {
    $('fileIn').value = '';
    err.textContent = e.message;
  } finally {
    checking = $('postBtn').disabled = $('fileIn').disabled = false;
    if (pics > 1) $('fileIn').value = '';   // the pictures below it say what's been added
    nameButton();
  }
}
function drawPicked() {
  $('preview').hidden = !picked.length;
  $('preview').replaceChildren(...picked.map((pic, i) => {
    const box = el('div');
    const img = el('img');
    img.src = pic.url;
    img.alt = picked.length > 1 ? `Your picture ${i + 1}` : 'Your picture';
    const b = el('button', 'btn plain', 'Remove');
    b.type = 'button';
    b.setAttribute('aria-label', `Remove ${img.alt.toLowerCase()}`);
    b.addEventListener('click', () => { URL.revokeObjectURL(pic.url); picked = picked.filter((x) => x !== pic); $('fileIn').value = ''; drawPicked(); $('fileIn').focus(); });
    box.append(img, b);
    return box;
  }));
}
function dropImages(keep = 0) {
  picked.splice(keep).forEach((pic) => URL.revokeObjectURL(pic.url));
  drawPicked();
}
$('fileIn').addEventListener('change', () => pick([...$('fileIn').files]));
$('postDlg').addEventListener('paste', (ev) => {
  const files = [...ev.clipboardData.files].filter((f) => f.type.startsWith('image/'));
  if (files.length) { ev.preventDefault(); $('fileIn').value = ''; pick(files); }
});

const imageUrls = new Map();
async function loadImage(id) {
  if (!imageUrls.has(id)) {
    const ref = at('images', id);
    const snap = await getDocFromCache(ref).catch(() => getDoc(ref));
    if (!snap.exists()) return null;   // cleared to make room
    const { type, data } = snap.data();
    imageUrls.set(id, URL.createObjectURL(new Blob([data.toUint8Array()], { type })));
  }
  return imageUrls.get(id);
}
const nearScreen = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    nearScreen.unobserve(target);
    loadImage(target.dataset.id).then((url) => {
      if (!url) {
        target.removeAttribute('style');
        target.replaceChildren(el('p', '', 'This old picture was cleared to make room for new ones.'));
        return;
      }
      const img = el('img');
      img.alt = target.dataset.alt;
      img.src = url;
      target.replaceChildren(img);
    }).catch((e) => target.replaceChildren(el('p', '', explain(e) ?? "This image didn't load. Refresh to try again.")));
  }
}, { rootMargin: '600px' });

/* ---------- posting ---------- */

let making = 'post';   // or 'forum'
let adding = false;    // the post goes in a forum
const choices = new Map();   // forums it could go in: id -> data
const nameButton = () => { $('postBtn').textContent = making === 'forum' ? 'Start forum' : 'Post'; };

// what: 'post', 'into' for a post in a forum, or 'forum' for a new one
function setKind(what) {
  making = what === 'forum' ? 'forum' : 'post';
  adding = what === 'into';
  const kind = KINDS[making];
  const big = making === 'forum';
  $('postForm').elements.kind.value = what;
  $('postH').textContent = big ? 'Start a forum' : 'New post';
  $('chanBox').hidden = adding;   // it goes wherever the forum is
  $('intoBox').hidden = !adding;
  $('titleL').textContent = big ? 'Topic' : 'Title';
  $('titleIn').maxLength = kind.title;
  $('bodyL').textContent = big ? 'Text' : 'Text (optional)';
  $('bodyIn').maxLength = kind.body;
  $('bodyIn').rows = big ? 9 : 4;
  $('fileL').textContent = big ? `Pictures (optional, up to ${kind.pics})` : 'Picture (optional)';
  $('fileIn').multiple = big;
  if (!checking) nameButton();
  $('postErr').textContent = '';
  showLeft();
  if (adding) listForums();
}

function drawChoices(loading) {
  const was = $('intoIn').value;
  $('intoIn').replaceChildren(...[...choices].sort((a, b) => millis(b[1].createdAt) - millis(a[1].createdAt)).map(([id, d]) => new Option(d.title, id)));
  if (choices.has(was)) $('intoIn').value = was;
  $('intoIn').hidden = !choices.size;
  $('intoNote').hidden = choices.size > 0;
  $('intoNote').textContent = loading ? 'Loading forums' : 'There are no forums yet. Pick "New forum" to start one.';
}
async function listForums() {
  known().forEach(({ id, d }) => { if (d.kind === 'forum') choices.set(id, d); });
  drawChoices(true);
  try {
    const snap = await getDocs(query(collection(db, ...root, 'posts'), where('hidden', '==', false), where('kind', '==', 'forum'), orderBy('createdAt', 'desc'), limit(PAGE)));
    const keep = topic && [topic.id, topic.data];   // it may be older than the ones in the list
    choices.clear();
    snap.forEach((d) => choices.set(d.id, d.data()));
    if (keep) choices.set(...keep);
    drawChoices(false);
  } catch (e) { explain(e); drawChoices(false); }
}

// Starts on whatever fits the page: a new forum on Forums, a post in the forum being read, or an ordinary post.
async function openPost() {
  await authReady;
  if (!me?.alias) { openAlias(openPost); return; }
  if (forumId && !topic) return;   // still loading
  if (topic) choices.set(topic.id, topic.data);
  $('chanIn').value = channel ?? 'memes';
  setKind(topic ? 'into' : forums ? 'forum' : 'post');
  if (topic) $('intoIn').value = topic.id;
  $('postDlg').showModal();
  $('titleIn').focus();
}
for (const [value, label] of [['post', 'Post'], ['into', 'Post in a forum'], ['forum', 'New forum']]) {
  const wrap = el('label', 'choice');
  const input = Object.assign(el('input'), { type: 'radio', name: 'kind', value, defaultChecked: value === 'post' });
  input.addEventListener('change', () => setKind(value));
  wrap.append(input, el('span', '', label));
  $('kindIn').append(wrap);
}
$('newBtn').addEventListener('click', openPost);
$('aliasBtn').addEventListener('click', () => openAlias());

// Trims the ends and squeezes stacks of blank lines.
const tidyText = (text) => text.trim().replace(/\r/g, '').replace(/\n\s*\n\s*\n+/g, '\n\n');
function showLeft() {
  const left = $('bodyIn').maxLength - $('bodyIn').value.length;
  const n = Math.abs(left);
  $('bodyLeft').textContent = $('bodyIn').value ? `${n} character${n === 1 ? '' : 's'} ${left < 0 ? 'too many' : 'left'}.` : `Up to ${$('bodyIn').maxLength} characters.`;
}
$('bodyIn').addEventListener('input', showLeft);
$('postForm').addEventListener('reset', () => setTimeout(showLeft));

let lastPosted = 0;
$('postForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('postErr');
  const title = $('titleIn').value.trim();
  err.textContent = '';
  const text = tidyText($('bodyIn').value);
  const kind = KINDS[making];
  const big = making === 'forum';
  const what = big ? 'Forums' : 'Posts';
  if (!title) { err.textContent = big ? 'Add a topic first.' : 'Add a title first.'; $('titleIn').focus(); return; }
  if (big && !text) { err.textContent = 'Write something about your topic first.'; $('bodyIn').focus(); return; }
  if (title.length > kind.title) { err.textContent = `Titles can be up to ${kind.title} characters. Shorten it a bit.`; $('titleIn').focus(); return; }
  if (text.length > kind.body) { err.textContent = `${what} can be up to ${kind.body} characters. Take some out.`; $('bodyIn').focus(); return; }
  if (text.split('\n').length > kind.lines) { err.textContent = `${what} can be up to ${kind.lines} lines. Take a few out.`; $('bodyIn').focus(); return; }
  if (picked.length > kind.pics) { err.textContent = 'A post can have one picture. Remove the others, or make it a new forum.'; return; }
  const into = adding ? { id: $('intoIn').value, data: choices.get($('intoIn').value) } : null;
  if (into && !into.data) { err.textContent = 'Pick a forum for it first.'; return; }
  if (hasSlur(`${title} ${text}`)) { err.textContent = NO_SLURS; return; }
  const wait = Math.ceil((lastPosted + 16000 - Date.now()) / 1000);
  if (wait > 0) { err.textContent = `You just posted. Wait ${wait} seconds, then post again.`; return; }
  if (!navigator.onLine) { err.textContent = 'No connection. Check your internet and try again.'; return; }

  const btn = $('postBtn');
  btn.disabled = true;
  btn.textContent = 'Posting';
  try {
    const ref = doc(collection(db, ...root, 'posts'));
    const tag = new FormData($('postForm')).get('tag');
    const to = into ? into.data.channel : $('chanIn').value;
    const [first, ...more] = picked;
    const post = {
      ...(tag ? { tag } : {}),
      ...(big ? { kind: 'forum' } : {}),
      ...(more.length ? { more: more.map(({ w, h }) => ({ w, h })) } : {}),
      ...(into ? { forum: into.id, forumTitle: into.data.title } : {}),
      uid: me.uid, alias: me.alias, channel: to, title, body: text,
      hasImage: !!first, imgW: first?.w ?? 0, imgH: first?.h ?? 0,
      createdAt: serverTimestamp(), activeAt: serverTimestamp(), hidden: false, removeVotes: 0, keepVotes: 0, commentCount: 0,
      words: words(`${title} ${me.alias} ${channelName(to)} ${text}`, kind.words),
    };
    const images = await Promise.all(picked.map(async ({ blob }) => ({ type: blob.type, data: Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer())) })));
    const names = imageNames(ref.id, post);
    const size = picked.reduce((n, { blob }) => n + blob.size, 0);
    await runTransaction(db, async (tx) => {
      const was = (await tx.get(ROOM)).data() ?? { bytes: 0, sent: 0, posts: 0, made: 0 };
      const mine = (await tx.get(at('users', me.uid))).data();
      const left = mine?.dayStart ? mine.dayStart.toMillis() + DAY - Date.now() : 0;
      if (left > 0 && mine.dayCount >= POSTS_A_DAY) throw Object.assign(new Error('day'), { code: 'day', left });
      const n = was.made + 1;
      tx.set(ref, post);
      images.forEach((image, i) => tx.set(at('images', names[i]), image));
      tx.set(at('shelf', ref.id), size ? { n, at: was.sent, size } : { n });
      tx.set(ROOM, { bytes: was.bytes + size, sent: was.sent + size, posts: was.posts + 1, made: n, last: ref.id });
      if (into) tx.update(at('posts', into.id), { postCount: increment(1), lastPost: ref.id });
      tx.update(at('users', me.uid), left > 0
        ? { lastPostAt: serverTimestamp(), dayCount: mine.dayCount + 1 }
        : { lastPostAt: serverTimestamp(), dayStart: serverTimestamp(), dayCount: 1 });
    });
    lastPosted = Date.now();
    $('postForm').reset();
    dropImages();
    $('postDlg').close();
    if (big) location.hash = `#/forum/${ref.id}`;
    else if (into) { if (forumId !== into.id) location.hash = `#/forum/${into.id}`; }
    else if (channel && channel !== to) location.hash = `#/${to}`;
    if (!into || forumId !== into.id) scrollTo({ top: 0 });
    toast(big ? 'Your forum is up' : 'Posted');
    makeRoom();
  } catch (e) {
    if (e.code === 'day') {
      const hours = Math.ceil(e.left / 3600000);
      err.textContent = `That's ${POSTS_A_DAY} posts in a day, which is the most one person can make. You can post again in ${hours === 1 ? 'an hour' : `${hours} hours`}.`;
      return;
    }
    err.textContent = explain(e) ?? (e.code === 'permission-denied'
      ? `That was refused. If you posted a moment ago, wait 15 seconds and try again.${into ? ' The forum may also have been removed.' : ''}`
      : "Your post didn't go up. Try again.");
  } finally { btn.disabled = false; nameButton(); }
});

/* ---------- making room: the oldest pictures go first, and whole posts only past KEEP_POSTS ---------- */

const ROOM = at('room', 'now');
const imageOver = (room, item) => room.bytes > KEEP_BYTES && item.size > 0 && room.sent - item.at > KEEP_BYTES;
const postOver = (room, item) => room.posts > KEEP_POSTS && room.made - item.n >= KEEP_POSTS;

// Where a post's pictures are kept. Without the post to look at, that's everywhere they could be.
const imageNames = (id, d) => [id, ...(d ? d.more ?? [] : [1, 2]).map((_, i) => `${id}_${i + 1}`)];

// The forum a post was added to, if it's still up.
async function forumOf(d) {
  if (!d.forum) return null;
  const ref = at('posts', d.forum);
  try { return (await getDoc(ref)).exists() ? ref : null; } catch (e) {
    if (e.code === 'permission-denied') return null;
    throw e;
  }
}

// Deletes a post and its pictures, and gives back the space. Posts from before shelves have nothing to give back.
// d is the post, and from the forum to take it out of, when they're known.
async function takeDown(tx, id, when, d, from) {
  const [room, item] = [(await tx.get(ROOM)).data(), (await tx.get(at('shelf', id))).data()];
  if (!when(room, item)) return;
  if (item ? item.size : d?.hasImage) imageNames(id, d).forEach((name) => tx.delete(at('images', name)));
  tx.delete(at('posts', id));
  if (from) tx.update(from, { postCount: increment(-1), lastPost: id });
  if (!item) return;
  tx.delete(at('shelf', id));
  tx.set(ROOM, { ...room, bytes: room.bytes - (item.size ?? 0), posts: room.posts - 1, last: id });
}

async function clearImage(tx, id) {
  const [room, item] = [(await tx.get(ROOM)).data(), (await tx.get(at('shelf', id))).data()];
  if (!item || !imageOver(room, item)) return;   // someone else got to it first
  imageNames(id).forEach((name) => tx.delete(at('images', name)));
  tx.set(at('shelf', id), { n: item.n });
  tx.set(ROOM, { ...room, bytes: room.bytes - item.size, last: id });
}

async function clearComments(id) {
  for (;;) {
    const snap = await getDocs(query(collection(db, ...root, 'posts', id, 'comments'), where('hidden', '==', false), limit(10)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

async function makeRoom() {
  try {
    const room = (await getDoc(ROOM)).data();
    const shelf = collection(db, ...root, 'shelf');
    if (room.bytes > KEEP_BYTES) {
      const old = await getDocs(query(shelf, where('at', '<', room.sent - KEEP_BYTES), orderBy('at'), limit(20)));
      for (const d of old.docs) await runTransaction(db, (tx) => clearImage(tx, d.id));
    }
    if (room.posts > KEEP_POSTS) {
      const old = await getDocs(query(shelf, where('n', '<=', room.made - KEEP_POSTS), orderBy('n'), limit(20)));
      for (const d of old.docs) {
        await clearComments(d.id).catch(() => {});   // a voted-out post won't list its comments
        await runTransaction(db, (tx) => takeDown(tx, d.id, (now, item) => item && postOver(now, item)));
      }
    }
  } catch (e) { console.error(e); }   // the next post tries again
}

async function removePost(p) {
  const { id } = p;
  const what = whatIs(p.data);
  if (!await ask(`Delete this ${what}?`, `"${p.data.title}" will be gone for good.${what === 'forum' ? ' Posts people added to it stay up in the channel.' : ''}`, `Delete ${what}`)) return;
  try {
    const from = await forumOf(p.data);
    await runTransaction(db, (tx) => takeDown(tx, id, () => true, p.data, from));
    recent.delete(id);
    leaveTopic(id);
    drop(id);
    $('picks').replaceChildren();   // it may be one of the random picks
    draw();
    drawSides();
    toast(what === 'forum' ? 'Forum deleted' : 'Post deleted');
  } catch (e) { toast(explain(e) ?? `The ${what} wasn't deleted. Try again.`); }
}

/* ---------- voting things out ---------- */

// 3 votes when it's quiet, 4 from 10 active people, 5 from 30.
function need(c = crowd) {
  const active = Math.max(c.today, c.before);
  return active >= 30 ? 5 : active >= 10 ? 4 : 3;
}
const lead = (d) => Math.max(0, (d.removeVotes ?? 0) - (d.keepVotes ?? 0));

const whatIs = (d) => (d.kind === 'forum' ? 'forum' : d.title ? 'post' : d.name ? 'channel' : d.headline ? 'ad' : 'comment');

function askVote(d) {
  const dlg = $('voteDlg');
  $('voteH').textContent = `Should this ${whatIs(d)} go?`;
  $('voteWhat').textContent = `"${d.title ?? d.name ?? d.headline ?? d.body}"`;
  $('voteTally').textContent = `${d.removeVotes ?? 0} to remove, ${d.keepVotes ?? 0} to keep. It goes when "remove" is ${need()} votes ahead.`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener('close', () => done(dlg.returnValue), { once: true }));
}

// item is a post or forum, a channel, an ad, or a comment (which also has item.post)
async function voteOn(item) {
  const choice = await askVote(item.data);
  if (choice !== 'remove' && choice !== 'keep') return;
  try {
    await ensureUser();
    const mine = doc(item.ref, 'votes', me.uid);
    const from = await forumOf(item.data);
    const result = await runTransaction(db, async (tx) => {
      const now = (await tx.get(item.ref)).data();
      const was = (await tx.get(mine)).data()?.vote;
      const busy = (await tx.get(at('room', 'crowd'))).data();
      if (!now) throw Object.assign(new Error('gone'), { code: 'gone' });
      if (now.uid === me.uid) throw Object.assign(new Error('own'), { code: 'own' });
      if (was === choice) throw Object.assign(new Error('same'), { code: 'same' });
      const count = (kind) => (now[`${kind}Votes`] ?? 0) + (choice === kind) - (was === kind);
      const tally = { removeVotes: count('remove'), keepVotes: count('keep') };
      tally.hidden = tally.removeVotes - tally.keepVotes >= need(busy);
      tx.update(item.ref, tally);
      tx.set(mine, { vote: choice });
      if (tally.hidden && item.post) tx.update(item.post.ref, { commentCount: increment(-1), lastComment: item.id });
      if (tally.hidden && from) tx.update(from, { postCount: increment(-1), lastPost: item.id });
      return tally;
    });
    Object.assign(item.data, result);
    if (result.hidden) {
      if (item.data.title) { leaveTopic(item.id); drop(item.id); recent.delete(item.id); $('picks').replaceChildren(); draw(); drawSides(); }
      if (item.data.name) location.hash = '#/';
      if (item.data.headline) { ads.delete(item.id); drawAds(); }
      const what = whatIs(item.data);
      toast(`${what[0].toUpperCase()}${what.slice(1)} voted out`);
    } else {
      refresh(item);
      toast(choice === 'keep' ? 'You voted to keep it' : `You voted to remove it. ${lead(result)} of ${need()} so far.`);
    }
  } catch (e) {
    toast({
      same: `You already voted to ${choice} this.`,
      own: "You can't vote on your own. Delete it instead.",
      gone: 'That has already been removed.',
      'permission-denied': 'That has already been removed.',
    }[e.code] ?? explain(e) ?? "Your vote didn't count. Try again.");
  }
}

function link(parent, fn) {
  const b = el('button', 'link');
  b.type = 'button';
  b.addEventListener('click', fn);
  parent.append(b);
  return b;
}
function addControls(item, parent, remove) {
  item.note = el('span', 'note');
  parent.append(item.note);
  item.voteBtn = link(parent, () => voteOn(item));
  item.delBtn = link(parent, () => remove(item));
  item.delBtn.textContent = 'Delete';
  item.delBtn.classList.add('del');
}

// Bring the counts and buttons on a post or comment up to date.
function refresh(item) {
  const d = item.data;
  if (item.sum) { item.sum.textContent = summary(d); return; }   // a small card in the feed
  const name = d.title ? `${whatIs(d)} "${d.title}"` : d.name ? `channel ${d.name}` : d.headline ? `ad "${d.headline}"` : `comment by ${d.alias}`;
  const mine = me?.uid === d.uid;
  const n = lead(d);
  item.voteBtn.hidden = mine;
  item.voteBtn.textContent = n ? `Vote to remove (${n} of ${need()})` : 'Vote to remove';
  item.voteBtn.setAttribute('aria-label', `${item.voteBtn.textContent}: ${name}`);
  item.note.hidden = !(mine && n);
  item.note.textContent = `${n} of ${need()} votes to remove`;
  item.delBtn.hidden = !mine || !!d.name;   // channels belong to everyone in them
  item.delBtn.setAttribute('aria-label', `Delete ${name}`);
  item.likeBtns?.forEach((b, kind) => {
    const count = Math.max(0, d[kind] ?? 0);
    b.replaceChildren(el('span', '', kind === 'up' ? '\u{1F44D}' : '\u{1F44E}'), el('b', '', count));
    b.setAttribute('aria-pressed', liked[item.id] === kind);
    b.setAttribute('aria-label', `${kind === 'up' ? 'Like' : 'Dislike'}, ${count} so far: ${name}`);
  });
  item.reactBtns?.forEach((b, kind) => {
    const [icon, label, meaning] = REACTIONS[kind];
    const count = d[kind] ?? 0;
    b.replaceChildren(el('span', '', icon), el('span', 'word', label), ...(count > 0 ? [el('b', '', count)] : []));
    b.setAttribute('aria-pressed', reacted[item.id] === kind);
    b.setAttribute('aria-label', `${label} (${meaning}), ${count} so far: ${name}`);
  });
  if (item.talkBtn) {
    const c = d.commentCount ?? 0;
    item.talkBtn.textContent = c === 0 ? 'Comment' : c === 1 ? '1 comment' : `${c} comments`;
    item.talkBtn.setAttribute('aria-label', `${item.talkBtn.textContent} on ${name}`);
  }
}

/* ---------- reactions ---------- */

// Which reaction this browser picked on each post, so showing it costs no reads.
let reacted = stored('reacted', {});

async function react(p, kind) {
  if (p.reacting) return;
  p.reacting = true;
  try {
    await ensureUser();
    const next = reacted[p.id] === kind ? '' : kind;   // pressing it again takes it back
    const mine = doc(p.ref, 'reacts', me.uid);
    const tally = await runTransaction(db, async (tx) => {
      const now = (await tx.get(p.ref)).data();
      const was = (await tx.get(mine)).data()?.kind ?? '';
      if (!now) throw Object.assign(new Error('gone'), { code: 'gone' });
      const counts = {};
      for (const k of Object.keys(REACTIONS)) counts[k] = (now[k] ?? 0) + (next === k) - (was === k);
      if (was === next) return counts;
      tx.update(p.ref, counts);
      if (next) tx.set(mine, { kind: next }); else tx.delete(mine);
      return counts;
    });
    delete reacted[p.id];
    if (next) reacted[p.id] = next;
    reacted = Object.fromEntries(Object.entries(reacted).slice(-500));
    store('reacted', reacted);
    Object.assign(p.data, tally);
    refresh(p);
  } catch (e) {
    toast(e.code === 'gone' || e.code === 'permission-denied' ? 'That post has been removed.' : explain(e) ?? "Your reaction didn't count. Try again.");
  } finally { p.reacting = false; }
}

/* ---------- likes ---------- */

let liked = stored('liked', {});   // which way this browser went on each post

async function like(p, kind) {
  if (p.liking) return;
  p.liking = true;
  try {
    await ensureUser();
    const next = liked[p.id] === kind ? '' : kind;   // pressing it again takes it back
    const mine = doc(p.ref, 'likes', me.uid);
    const tally = await runTransaction(db, async (tx) => {
      const now = (await tx.get(p.ref)).data();
      const was = (await tx.get(mine)).data()?.kind ?? '';
      if (!now) throw Object.assign(new Error('gone'), { code: 'gone' });
      const counts = {};
      for (const k of ['up', 'down']) counts[k] = (now[k] ?? 0) + (next === k) - (was === k);
      if (was === next) return counts;
      tx.update(p.ref, counts);
      if (next) tx.set(mine, { kind: next }); else tx.delete(mine);
      return counts;
    });
    delete liked[p.id];
    if (next) liked[p.id] = next;
    liked = Object.fromEntries(Object.entries(liked).slice(-500));
    store('liked', liked);
    Object.assign(p.data, tally);
    refresh(p);
  } catch (e) {
    toast(e.code === 'gone' || e.code === 'permission-denied' ? 'That post has been removed.' : explain(e) ?? "Your like didn't count. Try again.");
  } finally { p.liking = false; }
}

// Forgets which posts this browser liked and reacted to, because someone else is using it now.
function forgetPicks() {
  reacted = {};
  liked = {};
  store('reacted', reacted);
  store('liked', liked);
}

/* ---------- comments ---------- */

function toggleComments(p) {
  if (p.stopComments) { closeComments(p); return; }
  if (!p.panel) buildPanel(p);
  p.panel.hidden = false;
  if (p !== topic) p.talkBtn.setAttribute('aria-expanded', 'true');
  p.stopComments = onSnapshot(
    query(collection(p.ref, 'comments'), where('hidden', '==', false), orderBy('createdAt', 'desc'), limit(COMMENTS)),
    (snap) => {
      const before = p.comments;
      p.comments = new Map();
      for (const c of [...snap.docs].reverse()) {
        const data = c.data({ serverTimestamps: 'estimate' });
        const item = before.get(c.id) ?? renderComment({ id: c.id, ref: c.ref, post: p, data });
        item.data = data;
        refresh(item);
        p.comments.set(c.id, item);
      }
      const nodes = [...p.comments.values()].map((c) => c.node);
      [...p.list.children].forEach((n) => { if (!nodes.includes(n)) n.remove(); });
      nodes.forEach((n, i) => { if (p.list.children[i] !== n) p.list.insertBefore(n, p.list.children[i] ?? null); });
      p.panelNote.hidden = snap.size < COMMENTS;
      p.panelNote.textContent = `Showing the latest ${COMMENTS} comments.`;
      if (!snap.metadata.fromCache && snap.size < COMMENTS) { p.data.commentCount = snap.size; refresh(p); }
      if (p === topic) countTabs();
    },
    (e) => {
      p.stopComments = null;
      p.panelNote.hidden = false;
      p.panelNote.textContent = explain(e) ?? "The comments didn't load. Close them and try again.";
    },
  );
}
function closeComments(p) {
  p.stopComments?.();
  p.stopComments = null;
  if (p.panel) p.panel.hidden = true;
  p.talkBtn.setAttribute('aria-expanded', 'false');
}

function buildPanel(p) {
  p.comments = new Map();
  p.panel = el('section', 'comments');
  p.panel.setAttribute('aria-label', `Comments on ${p.data.title}`);
  p.panelNote = el('p', 'hint');
  p.list = el('ol');
  const form = el('form');
  const box = el('textarea');
  box.rows = 2;
  box.maxLength = 300;
  box.placeholder = 'Say something';
  box.setAttribute('aria-label', 'Your comment');
  const err = el('p', 'err');
  err.setAttribute('role', 'alert');
  const send = el('button', 'btn cheese', 'Comment');
  form.append(box, send, err);
  form.addEventListener('submit', (ev) => { ev.preventDefault(); sendComment(p, box, send, err); });
  p.panel.append(p.panelNote, p.list, form);
  (p === topic ? $('talk') : p.node).append(p.panel);   // a forum's comments sit beside it
}

function renderComment(item) {
  const { data } = item;
  item.node = el('li');
  const meta = el('div', 'meta');
  const time = el('time', '', ago(data.createdAt.toDate()));
  time.dateTime = data.createdAt.toDate().toISOString();
  meta.append(el('b', '', data.alias), time);
  const tools = el('span', 'tools');
  addControls(item, tools, removeComment);
  meta.append(tools);
  item.node.append(meta, el('p', 'body', data.body));
  return item;
}

let lastCommented = 0;
async function sendComment(p, box, send, err) {
  const body = tidyText(box.value);
  err.textContent = '';
  if (!body) { err.textContent = 'Write something first.'; box.focus(); return; }
  if (body.split('\n').length > COMMENT_LINES) { err.textContent = `Comments can be up to ${COMMENT_LINES} lines. Take a few out.`; box.focus(); return; }
  if (hasSlur(body)) { err.textContent = NO_SLURS; return; }
  await authReady;
  if (!me?.alias) { openAlias(() => sendComment(p, box, send, err)); return; }
  const wait = Math.ceil((lastCommented + 6000 - Date.now()) / 1000);
  if (wait > 0) { err.textContent = `You just commented. Wait ${wait} seconds, then try again.`; return; }
  if (!navigator.onLine) { err.textContent = 'No connection. Check your internet and try again.'; return; }
  send.disabled = true;
  try {
    const ref = doc(collection(p.ref, 'comments'));
    const batch = writeBatch(db);
    batch.set(ref, { uid: me.uid, alias: me.alias, body, createdAt: serverTimestamp(), hidden: false, removeVotes: 0, keepVotes: 0 });
    batch.update(p.ref, { commentCount: increment(1), lastComment: ref.id, activeAt: serverTimestamp(), lastBy: me.alias });
    batch.update(at('users', me.uid), { lastCommentAt: serverTimestamp() });
    await batch.commit();
    lastCommented = Date.now();
    box.value = '';
  } catch (e) {
    err.textContent = explain(e) ?? "Your comment didn't go up. Wait a few seconds and try again.";
  } finally { send.disabled = false; }
}

// The post stops naming them as the last to comment, too.
async function uncomment(ref, d, postRef, post) {
  const batch = writeBatch(db);
  batch.delete(ref);
  batch.update(postRef, { commentCount: increment(-1), lastComment: ref.id, ...(post?.lastBy === d.alias ? { lastBy: '' } : {}) });
  await batch.commit();
}

async function removeComment(item) {
  if (!await ask('Delete this comment?', `"${item.data.body}" will be gone for good.`, 'Delete comment')) return;
  try {
    await uncomment(item.ref, item.data, item.post.ref, item.post.data);
    toast('Comment deleted');
  } catch (e) { toast(explain(e) ?? "The comment wasn't deleted. Try again."); }
}

/* ---------- the feed ---------- */

function footer(p) {
  const foot = el('div', 'foot');
  p.talkBtn = link(foot, () => (p === topic ? writeComment() : toggleComments(p)));
  p.talkBtn.classList.add('talk');
  if (p !== topic) p.talkBtn.setAttribute('aria-expanded', 'false');
  const thumbs = el('div', 'likes');
  p.likeBtns = new Map(['up', 'down'].map((kind) => {
    const b = el('button', 'react');
    b.type = 'button';
    b.title = kind === 'up' ? 'Like' : 'Dislike';
    b.addEventListener('click', () => like(p, kind));
    thumbs.append(b);
    return [kind, b];
  }));
  foot.append(thumbs);
  const row = el('div', 'reacts');
  p.reactBtns = new Map(Object.entries(REACTIONS).map(([kind, [, , meaning]]) => {
    const b = el('button', 'react');
    b.type = 'button';
    b.title = `As in ${meaning}`;
    b.addEventListener('click', () => react(p, kind));
    row.append(b);
    return [kind, b];
  }));
  foot.append(row);
  addControls(p, foot, removePost);
  refresh(p);
  return foot;
}

// One picture sits in the post. Two or three sit side by side in a strip that shows one at a time.
function pictures(p) {
  const d = p.data;
  const all = [{ w: d.imgW, h: d.imgH }, ...(d.more ?? [])];
  const slides = all.map((_, i) => {
    const pic = el('div', 'pic');
    pic.dataset.id = i ? `${p.id}_${i}` : p.id;
    pic.dataset.alt = all.length > 1 ? `${d.title}, picture ${i + 1} of ${all.length}` : d.title;
    nearScreen.observe(pic);
    return pic;
  });
  // Hold the space so the feed doesn't jump. A strip is as tall as its tallest picture, up to a square,
  // so one tall picture doesn't leave the wide ones floating in a gap.
  const hold = (node, sizes) => {
    if (!sizes.every(({ w, h }) => w && h)) return;
    const { w, h } = sizes.reduce((a, b) => (b.h / b.w > a.h / a.w ? b : a));
    node.style.aspectRatio = sizes.length > 1 && h > w ? '1' : `${w} / ${h}`;
    node.style.maxHeight = `${Math.min(640, Math.max(...sizes.map((s) => s.h)))}px`;
  };
  if (all.length === 1) { hold(slides[0], all); return slides[0]; }
  const box = el('div', 'pics');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `${all.length} pictures`);
  const track = el('div', 'track');
  hold(track, all);
  track.append(...slides);
  const count = el('span', 'count', `1 of ${all.length}`);
  count.setAttribute('role', 'status');
  const at = () => Math.round(track.scrollLeft / track.clientWidth) || 0;
  track.addEventListener('scroll', () => {
    const text = `${at() + 1} of ${all.length}`;
    if (count.textContent !== text) count.textContent = text;
  }, { passive: true });
  const turn = (by, sign, label) => {
    const b = el('button', 'turn', sign);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      const next = at() + by;
      const to = (next + all.length) % all.length;   // round and round
      const calm = to !== next || matchMedia('(prefers-reduced-motion: reduce)').matches;
      track.scrollTo({ left: to * track.clientWidth, behavior: calm ? 'instant' : 'smooth' });
    });
    return b;
  };
  const bar = el('div', 'turns');
  bar.append(turn(-1, '\u2039', 'Previous picture'), count, turn(1, '\u203A', 'Next picture'));
  box.append(track, bar);
  return box;
}

const lost = new Set();   // forums that have been removed. Their posts are shown in full, as there's nowhere else to read them
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const summary = (d) => (d.kind === 'forum'
  ? [plural(d.postCount ?? 0, 'post'), plural(d.commentCount ?? 0, 'comment'), plural(d.up ?? 0, 'like')]
  : [plural(d.commentCount ?? 0, 'comment'), plural(d.up ?? 0, 'like')]).join(', ');

// Forums and what's in them take up less of the feed than ordinary posts. The whole card opens the forum.
function renderSmall(p) {
  const d = p.data;
  const node = el('article', 'post small');
  node.tabIndex = -1;
  const text = el('div', 'small-text');
  const meta = el('div', 'meta');
  const time = el('time', '', ago(d.createdAt.toDate()));
  time.dateTime = d.createdAt.toDate().toISOString();
  meta.append(el('span', 'tag forum', d.kind === 'forum' ? 'Forum' : 'In a forum'), el('b', '', d.alias), time);
  const title = el('h2');
  const a = el('a', '', d.title);
  a.href = `#/forum/${d.kind === 'forum' ? p.id : d.forum}`;
  if (d.forum) a.addEventListener('click', (ev) => { ev.preventDefault(); jumpTo(p.id, d); });
  title.append(a);
  p.sum = el('p', 'sub', summary(d));
  text.append(meta, title);
  if (d.forum || d.body) text.append(el('p', 'snip', d.forum ? `Posted in "${d.forumTitle}"` : d.body));
  text.append(p.sum);
  if (d.hasImage) {
    const pic = el('div', 'pic');
    pic.dataset.id = p.id;
    pic.dataset.alt = '';
    nearScreen.observe(pic);
    node.append(pic);
  }
  node.append(text);
  return node;
}

// The topic on a forum's page folds down to its title, to leave room for what people said.
function foldable(p, inside) {
  const b = el('button', 'fold');
  b.type = 'button';
  const show = (open) => {
    inside.hidden = !open;
    b.replaceChildren(el('span', 'arrow', '\u203A'), el('span', '', open ? 'Collapse' : 'Expand'));
    b.setAttribute('aria-expanded', open);
    b.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} the topic`);
  };
  show(true);
  b.addEventListener('click', () => show(inside.hidden));
  return b;
}

function render(p) {
  const d = p.data;
  const isForum = p === topic;
  if (!isForum && (d.kind === 'forum' || (d.forum && d.forum !== forumId && !lost.has(d.forum)))) return renderSmall(p);
  delete p.sum;
  const node = el('article', 'post');
  const meta = el('div', 'meta');
  const time = el('time', '', ago(d.createdAt.toDate()));
  time.dateTime = d.createdAt.toDate().toISOString();
  const chan = el('a', 'chan', channelName(d.channel));
  chan.href = `#/${d.channel}`;
  meta.append(el('b', '', d.alias), chan, time);
  if (isForum) meta.prepend(el('span', 'tag forum', 'Forum'));
  if (d.tag in TAGS) meta.append(el('span', `tag ${d.tag}`, TAGS[d.tag]));
  node.tabIndex = -1;
  node.append(meta, el('h2', '', d.title));
  const text = d.body ? [el('p', 'body', d.body)] : [];
  const pics = d.hasImage ? [pictures(p)] : [];
  if (isForum) {
    const inside = el('div');
    inside.append(...pics, ...text);   // pictures first, because the text can be long enough to bury them
    meta.append(foldable(p, inside));
    node.append(inside);
  } else node.append(...text, ...pics);
  node.append(footer(p));
  return node;
}

// extra: fetched on its own to jump to, so it doesn't count when paging
function put(snap, extra = false) {
  const data = snap.data({ serverTimestamps: 'estimate' });
  const had = posts.get(snap.id);
  if (had) { had.snap = snap; had.data = data; had.extra = extra && had.extra; refresh(had); return; }
  const p = { id: snap.id, ref: snap.ref, snap, data, extra };
  p.node = render(p);
  posts.set(snap.id, p);
}
function drop(id) {
  posts.get(id)?.stopComments?.();
  remembered.delete(id);
  posts.get(id)?.node.remove();
  posts.delete(id);
}

// Popular keeps its order until it's asked for again, so posts don't jump about while people read.
function rank() {
  const top = [...posts.values()].sort((a, b) => love(b.data) - love(a.data) || millis(b.data.createdAt) - millis(a.data.createdAt));
  top.forEach((p, i) => { p.rank = i; });
}

function draw() {
  const feed = $('feed');
  const sorted = [...posts.values()].sort((a, b) => b.data.createdAt.toMillis() - a.data.createdAt.toMillis());
  oldest = sorted.findLast((p) => !p.extra)?.snap ?? null;
  if (sort === 'top') sorted.sort((a, b) => (a.rank ?? -1) - (b.rank ?? -1));
  // Newest runs in date order without gaps, so popular posts from further back wait for "older posts".
  // A busy forum shows one of its posts here, and keeps the rest to its own page.
  const shown = new Set();
  sorted.forEach((p) => {
    p.node.hidden = sort === 'new' && p.extra && !!p.popular;
    if (forumId || p.node.hidden || !p.data.forum) return;
    p.node.hidden = shown.has(p.data.forum);
    shown.add(p.data.forum);
  });
  sorted.forEach((p, i) => { if (feed.children[i] !== p.node) feed.insertBefore(p.node, feed.children[i] ?? null); });
  feed.setAttribute('aria-busy', 'false');
  $('empty').hidden = posts.size > 0;
  $('emptyText').textContent = forumId ? 'Nobody has added a post to this forum yet. Go first.'
    : forums ? 'No forums yet. Start one with a topic people can argue about.'
    : `No misinformation ${channel ? `in ${channelName(channel)}` : 'here'} yet. Be the first to lie.`;
  $('emptyBtn').textContent = forumId ? 'Add a post' : forums ? 'Start a forum' : channel ? `Post in ${channelName(channel)}` : 'Write the first post';
}

const onlyHere = () => (forumId ? [where('forum', '==', forumId)] : forums ? [where('kind', '==', 'forum')] : channel ? [where('channel', '==', channel)] : []);
const feedQuery = (...more) => query(collection(db, ...root, 'posts'), where('hidden', '==', false),
  ...onlyHere(), orderBy('createdAt', 'desc'), ...more, limit(PAGE));

// The feed loads the newest posts, so popular ones from further back are fetched on their own.
// A feed that fits on one page has them all already.
let popular = null;      // the list of posts they were last added to
async function findPopular() {
  const mine = posts;
  if (sort !== 'top' || popular === mine || mine.size < PAGE) return;
  popular = mine;
  const most = (field, n) => getDocs(query(collection(db, ...root, 'posts'), where('hidden', '==', false),
    ...onlyHere(), where(field, '>', 0), orderBy(field, 'desc'), limit(n)));
  try {
    const snaps = await Promise.all([most('commentCount', 10), most('up', 5), ...(forumId ? [] : [most('postCount', 5)]), ...Object.keys(REACTIONS).map((k) => most(k, 5))]);
    if (mine !== posts) return;
    snaps.flatMap((s) => s.docs).forEach((d) => {
      if (posts.has(d.id)) return;
      put(d, true);
      posts.get(d.id).popular = true;
    });
    rank();
    draw();
  } catch (e) { console.warn('popular posts', e); if (popular === mine) popular = null; }
}

function subscribe() {
  unsubscribe?.();
  posts.forEach((p) => { p.stopComments?.(); remembered.set(p.id, p.data); });
  posts = new Map();
  oldest = null;
  unseen = 0;
  $('feed').replaceChildren();
  $('feed').setAttribute('aria-busy', 'true');
  $('freshBtn').hidden = $('olderBtn').hidden = $('empty').hidden = $('notice').hidden = true;
  let first = true;
  let settled = false;     // the server has answered, not only this browser's own copy

  // Metadata changes too, or an empty channel would never hear that the server agrees it's empty.
  unsubscribe = onSnapshot(feedQuery(), { includeMetadataChanges: true }, (snap) => {
    if (!first && !snap.docChanges().length) {
      // The server agrees with this browser's own copy, so there's nothing to redraw.
      if (!settled && !snap.metadata.fromCache) { settled = true; findPopular(); }
      return;
    }
    if (first && snap.empty && snap.metadata.fromCache && navigator.onLine) return;  // wait for the server
    $('notice').hidden = true;
    // Back after a long gap: nothing overlaps, so start the list again instead of leaving a hole.
    if (!first && snap.size === PAGE && !snap.docs.some((d) => posts.has(d.id))) { [...posts.keys()].forEach(drop); popular = null; }

    const floor = snap.docs.at(-1)?.data({ serverTimestamps: 'estimate' }).createdAt.toMillis() ?? 0;
    for (const change of snap.docChanges()) {
      const { id } = change.doc;
      if (change.type === 'removed') {
        // Pushed off the first page by newer posts, or really gone?
        const p = posts.get(id);
        if (!(p && snap.size === PAGE && p.data.createdAt.toMillis() <= floor)) drop(id);
        continue;
      }
      const isNew = !first && !posts.has(id);
      put(change.doc);
      if (isNew) {
        const { node, data } = posts.get(id);
        node.classList.add('new');
        if (scrollY > 300 && data.uid !== me?.uid) unseen++;
      }
    }
    if (!settled) rank();
    settled ||= !snap.metadata.fromCache;
    draw();
    if (settled) findPopular();
    if (first) $('olderBtn').hidden = snap.size < PAGE;
    else if (snap.size === PAGE && posts.size > PAGE && $('olderBtn').dataset.done !== '1') $('olderBtn').hidden = false;
    first = false;
    showFresh();
    drawSides();
    if (goTo !== null) { const y = goTo; goTo = null; scrollTo({ top: y, behavior: 'instant' }); }
    if (pending) { const next = pending; pending = null; jumpTo(next.id, next); }
  }, (e) => {
    $('feed').setAttribute('aria-busy', 'false');
    $('notice').textContent = explain(e) ?? "The feed didn't load. Refresh the page to try again.";
    $('notice').hidden = false;
  });
}

function showFresh() {
  if (scrollY <= 300) unseen = 0;
  $('freshBtn').hidden = unseen === 0;
  $('freshBtn').textContent = unseen === 1 ? '1 new post' : `${unseen} new posts`;
}
addEventListener('scroll', () => { if (unseen) showFresh(); }, { passive: true });
$('freshBtn').addEventListener('click', () => scrollTo({ top: 0 }));

$('olderBtn').addEventListener('click', async () => {
  const btn = $('olderBtn');
  const mine = posts;
  btn.disabled = true;
  try {
    const snap = await getDocs(feedQuery(startAfter(oldest)));
    if (mine !== posts) return;
    snap.forEach((d) => put(d));
    rank();
    draw();
    if (snap.size < PAGE) { btn.hidden = true; btn.dataset.done = '1'; }
  } catch (e) { toast(explain(e) ?? "Older posts didn't load. Try again."); }
  finally { btn.disabled = false; }
});

function setSort(to) {
  sort = to;
  document.querySelectorAll('[data-sort]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.sort === sort));
  if ($('feed').getAttribute('aria-busy') === 'true') return;   // it sorts when it loads
  rank();
  draw();
  findPopular();
}
document.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => setSort(b.dataset.sort)));
$('emptyBtn').addEventListener('click', openPost);

/* ---------- the forum being read ---------- */

let stopTopic = null;
let cameFrom = null;   // where the reader was before opening a forum: { hash, y, exploring }
let goTo = null;       // how far down to scroll once that page is back
function openForum(id) {
  if (forumId === id) { explore(false); scrollTo({ top: 0 }); } else location.hash = `#/forum/${id}`;
}
$('backBtn').addEventListener('click', () => {
  if (!cameFrom) { location.hash = '#/'; return; }
  const { hash, y } = cameFrom;
  goTo = y;
  location.hash = hash || '#/';
});

function setTab(tab) {   // on small screens, where posts and comments take turns
  document.body.dataset.tab = tab;
  document.querySelectorAll('[data-tab-btn]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tabBtn === tab));
}
document.querySelectorAll('[data-tab-btn]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tabBtn)));
function countTabs() {
  const { postCount = 0, commentCount = 0 } = topic?.data ?? {};
  document.querySelector('[data-tab-btn=posts]').textContent = `Posts (${postCount})`;
  document.querySelector('[data-tab-btn=talk]').textContent = `Comments (${commentCount})`;
}
function writeComment() {
  setTab('talk');
  $('talk').querySelector('textarea')?.focus();
}

function showTopic() {
  stopTopic?.();
  topic?.stopComments?.();
  stopTopic = topic = null;
  $('topic').replaceChildren();
  $('talk').querySelector('.comments')?.remove();
  document.body.classList.toggle('reading', !!forumId);
  if (!forumId) return;
  setTab('posts');
  countTabs();
  const id = forumId;
  const gone = () => {
    lost.add(id);
    leaveTopic(id);
    drop(id);
    recent.delete(id);
    drawSides();
    toast('That forum has been removed.');
  };
  stopTopic = onSnapshot(at('posts', id), { includeMetadataChanges: true }, (snap) => {
    if (!snap.exists()) { if (!snap.metadata.fromCache) gone(); return; }
    const data = snap.data({ serverTimestamps: 'estimate' });
    if (data.kind !== 'forum') { gone(); return; }
    if (topic) { topic.data = data; refresh(topic); countTabs(); return; }
    topic = { id, ref: snap.ref, data };
    topic.node = render(topic);
    $('topic').replaceChildren(topic.node);
    toggleComments(topic);
    countTabs();
    showChannelInfo();
  }, (e) => {
    if (e.code === 'permission-denied') gone();
    else toast(explain(e) ?? "That forum didn't load. Refresh to try again.");
  });
}

// Its page has nothing to show once a forum is gone.
function leaveTopic(id) {
  if (id !== forumId) return;
  stopTopic?.();
  topic?.stopComments?.();
  stopTopic = topic = null;
  location.hash = '#/forums';
}

/* ---------- jumping to a post ---------- */

// from: { channel, forum, talk } where talk opens the comments as well
async function jumpTo(id, from) {
  explore(false);
  if (!posts.has(id) || (from.forum && from.forum !== forumId)) {
    // Its own forum is the best place to read it, if that's still up. Otherwise its channel is.
    let home = null;
    if (from.forum && from.forum !== forumId) { try { home = await forumOf(from); } catch { /* the channel will do */ } }
    if (home || (from.forum !== forumId && forumId) || forums || (channel && channel !== from.channel)) {
      pending = { id, channel: from.channel, talk: from.talk, ...(home ? { forum: from.forum } : {}) };
      location.hash = home ? `#/forum/${home.id}` : `#/${from.channel}`;
      return;
    }
    try {
      const snap = await getDoc(at('posts', id));
      if (!snap.exists()) throw Object.assign(new Error('gone'), { code: 'gone' });
      put(snap, true);
      draw();
    } catch (e) {
      recent.delete(id);
      remembered.delete(id);
      drawSides();
      toast(e.code === 'gone' || e.code === 'permission-denied' ? 'That post has been removed.' : explain(e) ?? "That post didn't load. Try again.");
      return;
    }
  }
  const p = posts.get(id);
  if (p.sum && from.forum) {
    lost.add(from.forum);
    const was = p.node;
    p.node = render(p);
    was.replaceWith(p.node);
  }
  p.popular = p.node.hidden = false;
  if (from.talk && p.talkBtn && !p.stopComments) toggleComments(p);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  p.node.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
  p.node.focus({ preventScroll: true });
  document.querySelector('.found')?.classList.remove('found');
  p.node.classList.add('found');
  setTimeout(() => p.node.classList.remove('found'), 2500);
}

/* ---------- side panels: trending, activity, red dots ---------- */

const millis = (t) => t?.toMillis?.() ?? 0;
const activeAt = (d) => Math.max(millis(d.activeAt), millis(d.createdAt));
const wasComment = (d) => !!d.lastBy && millis(d.activeAt) > millis(d.createdAt);

// Everything we already have in memory, so the panels cost no extra reads.
function known() {
  const all = new Map([...remembered, ...recent]);
  posts.forEach((p) => { if (!all.has(p.id)) all.set(p.id, p.data); });
  return [...all].map(([id, d]) => ({ id, d }));
}

function sideLink(id, d, talk, ...lines) {
  const li = el('li');
  const b = el('button', 'jump');
  b.type = 'button';
  b.append(...lines);
  b.addEventListener('click', () => (d.kind === 'forum' ? openForum(id) : jumpTo(id, { channel: d.channel, forum: d.forum, talk })));
  li.append(b);
  return li;
}
function line(cls, ...parts) { const n = el('span', cls); n.append(...parts); return n; }
function when(ms) { const t = el('time', '', ago(new Date(ms))); t.dateTime = new Date(ms).toISOString(); return t; }

const reactions = (d) => Object.keys(REACTIONS).reduce((n, k) => n + (d[k] ?? 0), 0);
// Everything people did with a post, for the Popular order. Dislikes pull it down.
const love = (d) => (d.commentCount ?? 0) + (d.postCount ?? 0) + reactions(d) + (d.up ?? 0) - (d.down ?? 0);
// For the Trending panel: comments count most, then reactions, and it all fades with age.
function heat(d) {
  const hours = Math.max(0, Date.now() - millis(d.createdAt)) / 3.6e6;
  return Math.max(0.1, 1 + 3 * ((d.commentCount ?? 0) + (d.postCount ?? 0)) + reactions(d) + (d.up ?? 0) - (d.down ?? 0)) / (hours + 2) ** 0.8;
}

function drawSides() {
  const all = known();
  const hot = [...all].sort((a, b) => heat(b.d) - heat(a.d)).slice(0, 5);
  $('trending').replaceChildren(...hot.map(({ id, d }) => {
    const c = d.commentCount ?? 0;
    const r = reactions(d);
    return sideLink(id, d, c > 0, line('what', d.title), line('sub', `${d.kind === 'forum' ? `Forum, ${plural(d.postCount ?? 0, 'post')}, ${plural(c, 'comment')}` : `${channelName(d.channel)}, ${c === 1 ? '1 comment' : `${c} comments`}`}${r ? `, ${r === 1 ? '1 reaction' : `${r} reactions`}` : ''}`));
  }));
  const fresh = [...all].sort((a, b) => activeAt(b.d) - activeAt(a.d)).slice(0, 8);
  $('activity').replaceChildren(...fresh.map(({ id, d }) => {
    const said = wasComment(d);
    return sideLink(id, d, said, line('what', el('b', '', said ? d.lastBy : d.alias), said ? ' commented on ' : d.kind === 'forum' ? ' started the forum ' : ' posted ', d.title), line('sub', when(said ? activeAt(d) : millis(d.createdAt))));
  }));
  $('trendingNone').hidden = $('activityNone').hidden = all.length > 0;
  if (!$('searchIn').value.trim() && !$('picks').childElementCount) drawPicks();
  drawExplore();
  drawDots(all);
}

// Red dots: something from someone else has happened in a channel since you last looked at it.
const seen = stored('seen', {});
const since = stored('since', null) ?? Date.now();
store('since', since);
function drawDots(all = known()) {
  const here = forums || forumId ? 'forums' : channel;
  if (here && document.visibilityState === 'visible') { seen[here] = Date.now(); store('seen', seen); }
  const newest = {};
  for (const { d } of all) {
    const mine = wasComment(d) ? d.lastBy === me?.alias : d.uid === me?.uid;
    if (mine) continue;
    for (const spot of d.forum || d.kind === 'forum' ? [d.channel, 'forums'] : [d.channel]) newest[spot] = Math.max(newest[spot] ?? 0, activeAt(d));
  }
  document.querySelectorAll('[data-dot]').forEach((n) => { n.hidden = !(newest[n.dataset.dot] > Math.max(seen[n.dataset.dot] ?? 0, since)); });
}
document.addEventListener('visibilitychange', () => drawDots());
function dot(id) {
  const n = el('span', 'dot');
  n.dataset.dot = id;
  n.hidden = true;
  n.append(el('span', 'sr', 'new'));
  return n;
}

function watchActivity() {
  onSnapshot(query(collection(db, ...root, 'posts'), where('hidden', '==', false), orderBy('activeAt', 'desc'), limit(PAGE)), { includeMetadataChanges: true }, (snap) => {
    recent = new Map(snap.docs.map((d) => [d.id, d.data({ serverTimestamps: 'estimate' })]));
    // Keep counts right on posts further down than the live first page.
    recent.forEach((data, id) => { const p = posts.get(id); if (p) { p.data = data; refresh(p); } });
    drawSides();
    // Posts from before activity was tracked aren't in that list, so fetch the newest ones once.
    if (!backfilled && !snap.metadata.fromCache && snap.size < PAGE) {
      backfilled = true;
      getDocs(query(collection(db, ...root, 'posts'), where('hidden', '==', false), orderBy('createdAt', 'desc'), limit(PAGE)))
        .then((older) => { older.forEach((d) => { if (!d.data().activeAt) remembered.set(d.id, d.data()); }); drawSides(); })
        .catch(explain);
    }
  }, (e) => { explain(e); setTimeout(watchActivity, 60000); });
}

/* ---------- ads ---------- */

const EMOJI = ['🧀', '🧦', '🐟', '🛻', '🪑', '🥝', '🦷', '🚽', '👻', '💩', '🧙', '🍕', '🐝', '🎺', '🧽', '🔥'];
const LOOKS = { cheese: 'Cheese', tomato: 'Tomato', pickle: 'Pickle', grape: 'Grape' };

function adBox(d) {
  const box = el('div', `ad ${d.look in LOOKS ? d.look : 'cheese'}`);
  const text = el('div', 'ad-text');
  text.append(el('strong', '', d.headline || 'Your headline'));
  if (d.body) text.append(el('span', '', d.body));
  let url = null;
  try { url = d.link ? new URL(d.link) : null; } catch { /* not a link yet */ }
  if (url?.protocol === 'https:') {
    // Say where it goes, since anyone can write these.
    const a = el('a', '', `Visit ${url.hostname}`);
    a.href = url.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer nofollow ugc';
    text.append(a);
  }
  const pic = el('span', 'ad-pic', d.emoji);
  pic.setAttribute('aria-hidden', 'true');
  box.append(pic, text);
  return box;
}

function drawAds() {
  const list = adOrder.filter((id) => ads.has(id));
  const show = list.length ? [ads.get(list[adAt % list.length])] : [];
  $('adList').replaceChildren(...show.map((item) => {
    const li = el('li');
    const foot = el('div', 'ad-foot');
    foot.append(el('span', '', `Ad by ${item.data.alias}`));
    addControls(item, foot, removeAd);
    refresh(item);
    li.append(adBox(item.data), foot);
    return li;
  }));
  $('adNone').hidden = list.length > 0;
  $('adNext').hidden = list.length < 2;
}

function watchAds() {
  onSnapshot(query(collection(db, ...root, 'ads'), where('hidden', '==', false), orderBy('createdAt', 'desc'), limit(MAX_ADS)), (snap) => {
    ads = new Map(snap.docs.map((d) => [d.id, { id: d.id, ref: d.ref, data: d.data({ serverTimestamps: 'estimate' }) }]));
    adOrder = adOrder.filter((id) => ads.has(id));
    const added = [...ads.keys()].filter((id) => !adOrder.includes(id));
    // First load is a shuffle. After that, a brand new ad goes on show next.
    if (adOrder.length) adOrder.splice(adAt % adOrder.length, 0, ...added);
    else adOrder = shuffled(added);
    drawAds();
  }, (e) => { explain(e); setTimeout(watchAds, 60000); });
}
$('adNext').addEventListener('click', () => { adAt = (adAt + 1) % adOrder.length; drawAds(); });

// On small screens the side panels are tucked away, so the ads move above the posts.
function placeAds() {
  if (WIDE.matches) $('trendCard').before($('adCard'));
  else $('feed').before($('adCard'));
  drawAds();
}
WIDE.addEventListener('change', placeAds);

for (const [name, options] of [['emoji', EMOJI.map((e) => [e, e])], ['look', Object.entries(LOOKS)]]) {
  options.forEach(([value, label], i) => {
    const wrap = el('label', `choice ${name === 'look' ? value : 'emo'}`);
    const input = Object.assign(el('input'), { type: 'radio', name, value, defaultChecked: i === 0 });
    wrap.append(input, el('span', '', label));
    $(`${name}In`).append(wrap);
  });
}
function draftAd() {
  const form = new FormData($('adForm'));
  let link = $('adLink').value.trim();
  if (link && !/^[a-z]+:/i.test(link)) link = `https://${link}`;
  return { headline: $('adHead').value.trim(), body: $('adBody').value.trim(), emoji: form.get('emoji'), look: form.get('look'), link };
}
const previewAd = () => $('adPreview').replaceChildren(adBox({ ...draftAd(), link: '' }));
$('adForm').addEventListener('input', previewAd);

async function openAd() {
  await authReady;
  if (!me?.alias) { openAlias(openAd); return; }
  $('adErr').textContent = '';
  previewAd();
  $('adDlg').showModal();
}
$('adBtn').addEventListener('click', openAd);
$('adForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const err = $('adErr');
  const draft = draftAd();
  err.textContent = '';
  if (!draft.headline) { err.textContent = 'Add a headline first.'; $('adHead').focus(); return; }
  if (hasSlur(`${draft.headline} ${draft.body} ${draft.emoji} ${draft.link}`)) { err.textContent = NO_SLURS; return; }
  if (draft.link) {
    let url = null;
    try { url = new URL(draft.link); } catch { /* handled below */ }
    if (url?.protocol !== 'https:' || url.username || url.port || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname)) {
      err.textContent = 'Use a full web link that starts with https://, or leave it empty.';
      $('adLink').focus();
      return;
    }
    draft.link = url.href;
    if (draft.link.length > 200) { err.textContent = 'That link is too long. Use one under 200 characters.'; return; }
  }
  if (!navigator.onLine) { err.textContent = 'No connection. Check your internet and try again.'; return; }
  $('adGo').disabled = true;
  try {
    const batch = writeBatch(db);
    batch.set(doc(collection(db, ...root, 'ads')), { ...draft, uid: me.uid, alias: me.alias, createdAt: serverTimestamp(), hidden: false, removeVotes: 0, keepVotes: 0 });
    batch.update(at('users', me.uid), { lastAdAt: serverTimestamp() });
    await batch.commit();
    $('adForm').reset();
    $('adDlg').close();
    toast('Your ad is up');
  } catch (e) {
    err.textContent = explain(e) ?? "Your ad didn't go up. You can post one every 10 minutes, so wait a bit and try again.";
  } finally { $('adGo').disabled = false; }
});

async function removeAd(item) {
  if (!await ask('Delete this ad?', `"${item.data.headline}" will be gone for good.`, 'Delete ad')) return;
  try {
    const batch = writeBatch(db);
    batch.delete(item.ref);
    await batch.commit();
    toast('Ad deleted');
  } catch (e) { toast(explain(e) ?? "The ad wasn't deleted. Try again."); }
}

/* ---------- search ---------- */

const tokens = (text) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
const words = (text, most = 60) => tokens(text).filter((w) => w.length <= 40).slice(0, most);

function result(id, d) {
  return sideLink(id, d, false, line('what', d.title), line('sub', `${d.kind === 'forum' ? 'Forum by ' : ''}${d.alias} in ${channelName(d.channel)}`));
}
function channelResult(id) {
  const li = el('li');
  const a = el('a', 'jump', channelName(id));
  a.href = `#/${id}`;
  a.append(line('sub', 'Channel'));
  li.append(a);
  return li;
}
const allChannels = () => [...Object.keys(BUILT_IN), ...made.keys()];
const shuffled = (list) => list.map((x) => [Math.random(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);

function drawPicks() {
  const some = shuffled(known()).slice(0, 3).map(({ id, d }) => result(id, d));
  const chans = shuffled(allChannels().filter((c) => c !== channel)).slice(0, 2).map(channelResult);
  $('picks').replaceChildren(...some, ...chans);
}

let searchRun = 0;
let searchTimer;
async function search() {
  const text = $('searchIn').value.trim();
  const run = ++searchRun;
  $('randomBox').hidden = !!text;
  $('resultBox').hidden = !text;
  if (!text) return;
  const want = tokens(text);
  const has = (d) => {
    const hay = `${d.title} ${d.body} ${d.alias} ${channelName(d.channel)}`.toLowerCase();
    return want.length ? want.every((w) => hay.includes(w)) : hay.includes(text.toLowerCase());
  };
  const found = new Map(known().filter(({ d }) => has(d)).map(({ id, d }) => [id, d]));
  const chans = allChannels().filter((c) => channelName(c).toLowerCase().includes(text.toLowerCase())).slice(0, 4);
  const show = (done) => {
    const list = [...found].sort((a, b) => millis(b[1].createdAt) - millis(a[1].createdAt)).slice(0, exploring() ? 30 : 12);
    $('results').replaceChildren(...chans.map(channelResult), ...list.map(([id, d]) => result(id, d)));
    const n = chans.length + list.length;
    $('resultNote').textContent = n ? (n === 1 ? '1 result' : `${n} results`) : done ? `Nothing found for "${text}". Older posts match whole words only.` : 'Searching';
  };
  show(!want.length);
  if (!want.length) return;
  // Then look further back than what's loaded, by the most specific word.
  await new Promise((go) => { clearTimeout(searchTimer); searchTimer = setTimeout(go, 400); });
  if (run !== searchRun) return;
  try {
    const key = want.reduce((a, b) => (b.length > a.length ? b : a));
    const snap = await getDocs(query(collection(db, ...root, 'posts'), where('hidden', '==', false), where('words', 'array-contains', key), orderBy('createdAt', 'desc'), limit(PAGE)));
    if (run !== searchRun) return;
    snap.forEach((d) => { if (has(d.data())) found.set(d.id, d.data()); });
    show(true);
  } catch (e) { if (run === searchRun) $('resultNote').textContent = explain(e) ?? "Search didn't finish. Try again."; }
}
$('searchIn').addEventListener('input', search);
$('searchForm').addEventListener('submit', (ev) => { ev.preventDefault(); $('results').querySelector('.jump')?.click(); });
$('shuffleBtn').addEventListener('click', drawPicks);

/* ---------- channels ---------- */

function setMenu(id, on) {
  menu = on ? [...new Set([...menu, id])] : menu.filter((c) => c !== id);
  store('menu', menu);
  drawChannels();
}

function menuToggle(id, label, ...more) {
  const on = menu.includes(id);
  const b = el('button', 'pin');
  b.type = 'button';
  b.dataset.toggle = id;
  b.setAttribute('aria-pressed', on);
  b.append(el('span', 'sign', on ? '\u2713' : '+'), el('span', '', label), ...more);
  b.addEventListener('click', () => {
    if (!on && menu.filter((c) => c in BUILT_IN || made.has(c)).length >= MENU) { toast(`Your top menu holds ${MENU} channels. Take one off first.`); return; }
    setMenu(id, !on);
    toast(on ? `${channelName(id)} taken off your top menu` : `${channelName(id)} added to your top menu`);
  });
  return b;
}

function drawChannels() {
  const exists = (id) => id in BUILT_IN || made.has(id);
  const top = menu.filter(exists).slice(0, MENU);   // only what this person added; the heading says where they are
  $('channels').replaceChildren(...['', ...top].map((id) => {
    const a = el('a', '', id ? channelName(id) : 'Everything');
    a.href = `#/${id}`;
    if (id) a.append(dot(id));
    if (!forums && !forumId && id === (channel ?? '')) a.setAttribute('aria-current', 'page');
    return a;
  }));
  const here = $('channels').querySelector('[aria-current]');
  if (here && $('channels').scrollWidth > $('channels').clientWidth) $('channels').scrollLeft = here.offsetLeft - 60;

  const focused = $('allChannels').contains(document.activeElement) && document.activeElement.dataset.toggle;
  $('allChannels').replaceChildren(...allChannels().map((id) => {
    const li = el('li');
    li.append(menuToggle(id, channelName(id), dot(id)));
    return li;
  }));
  if (focused) $('allChannels').querySelector(`[data-toggle="${CSS.escape(focused)}"]`)?.focus();

  const picked = $('chanIn').value;
  $('chanIn').replaceChildren(...allChannels().map((id) => new Option(channelName(id), id)));
  if (picked && exists(picked)) $('chanIn').value = picked;
  drawExplore();
  [...posts.values(), ...(topic ? [topic] : [])].forEach((p) => { const a = p.node.querySelector('.chan'); if (a) a.textContent = channelName(p.data.channel); });
  drawDots();
}

function showChannelInfo() {
  const item = made.get(channel);
  $('feedTitle').textContent = exploring() ? 'Explore' : forumId ? 'Posts' : forums ? 'Forums' : channel ? channelName(channel) : 'Everything';
  const page = forumId ? topic?.data.title : forums ? 'Forums' : channel && channelName(channel);
  document.title = page ? `${page} on Daily Dingus` : 'Daily Dingus';
  $('newBtn').textContent = forumId ? 'Add a post to this forum' : forums ? 'Start a forum' : 'Create your own post';
  $('channelInfo').replaceChildren();
  $('channelInfo').hidden = !item && !forums;
  if (forums) $('channelInfo').textContent = 'Longer topics with their own page, where people comment and add posts.';
  if (!item) return;
  $('channelInfo').append(el('span', '', `Channel made by ${item.data.alias}`));
  addControls(item, $('channelInfo'), () => {});
  refresh(item);
}

let madeLoaded = false;
function leaveMissing() {
  if (!madeLoaded || !channel || channel in BUILT_IN || made.has(channel)) return false;
  toast("That channel isn't here any more.");
  location.hash = '#/';
  return true;
}

function watchChannels() {
  onSnapshot(query(collection(db, ...root, 'channels'), where('hidden', '==', false), orderBy('createdAt', 'desc'), limit(100)), { includeMetadataChanges: true }, (snap) => {
    made = new Map(snap.docs.map((d) => [d.id, { id: d.id, ref: d.ref, data: d.data({ serverTimestamps: 'estimate' }) }]));
    if (!madeLoaded) $('picks').replaceChildren();   // redraw these with proper channel names
    if (!snap.metadata.fromCache) madeLoaded = true;
    leaveMissing();
    drawChannels();
    showChannelInfo();
    drawSides();
  }, (e) => { explain(e); setTimeout(watchChannels, 60000); });
}

async function openMake() {
  await authReady;
  if (!me?.alias) { openAlias(openMake); return; }
  $('makeErr').textContent = '';
  $('makeDlg').showModal();
}
$('makeBtn').addEventListener('click', openMake);
$('makeBtn2').addEventListener('click', openMake);
$('makeForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = $('makeIn').value.trim().replace(/\s+/g, ' ');
  const id = name.toLowerCase().replaceAll(' ', '-');
  const err = $('makeErr');
  err.textContent = '';
  if (name.length < 2 || !/^[A-Za-z0-9āēīōūĀĒĪŌŪ ]+$/.test(name)) { err.textContent = 'Use 2 to 24 letters, numbers or spaces.'; return; }
  if (hasSlur(name)) { err.textContent = "That name has a slur in it. Pick another one."; return; }
  if (id in BUILT_IN || made.has(id) || ['everything', 'forums'].includes(id)) { err.textContent = `There's already something called ${{ everything: 'Everything', forums: 'Forums' }[id] ?? channelName(id)}.`; return; }
  if (!navigator.onLine) { err.textContent = 'No connection. Check your internet and try again.'; return; }
  $('makeGo').disabled = true;
  try {
    const batch = writeBatch(db);
    batch.set(at('channels', id), { name, uid: me.uid, alias: me.alias, createdAt: serverTimestamp(), hidden: false, removeVotes: 0, keepVotes: 0 });
    batch.update(at('users', me.uid), { lastChannelAt: serverTimestamp() });
    await batch.commit();
    $('makeForm').reset();
    $('makeDlg').close();
    if (!WIDE.matches) explore(true);
    drawChannels();
    const chip = $(exploring() ? 'exploreList' : 'allChannels').querySelector(`[data-toggle="${CSS.escape(id)}"]`);
    chip?.focus({ preventScroll: true });
    chip?.scrollIntoView({ block: 'center' });   // clear of the big button on phones
    toast(`${name} is in Explore now. Press it to add it to your top menu.`);
  } catch (e) {
    err.textContent = explain(e) ?? "That channel wasn't made. The name may have been voted out before, or you made one in the last 10 minutes.";
  } finally { $('makeGo').disabled = false; }
});

function route() {
  let wanted = '';
  try { wanted = decodeURIComponent(location.hash.replace(/^#\/?/, '')); } catch { /* a broken link means Everything */ }
  forums = wanted === 'forums';
  forumId = /^forum\/([A-Za-z0-9]{10,40})$/.exec(wanted)?.[1] ?? null;
  channel = wanted in BUILT_IN || /^[a-z0-9āēīōū-]{2,24}$/.test(wanted) ? wanted : null;
  if (channel === 'everything' || forums) channel = null;
  if (leaveMissing()) return;
  delete $('olderBtn').dataset.done;
  scrollTo({ top: 0 });
  showTopic();
  drawChannels();
  showChannelInfo();
  subscribe();
}

/* ---------- explore: every channel in the middle column ---------- */

const BLURBS = {
  memes: 'Pictures with words on them', news: 'Breaking, and mostly broken', conspiracies: 'They don\u2019t want you to read this',
  facts: 'Look it up. Actually, don\u2019t', science: 'Peer reviewed by a goose', history: 'It happened exactly like this',
  sightings: 'Blurry photos of something', advice: 'Do not try this anywhere', random: 'Everything else',
};
let wasExploring = false;   // Explore closed a moment ago, because something in it was opened
const exploring = () => document.body.classList.contains('exploring');
let exploredAt = stored('exploredAt', null) ?? Date.now();
store('exploredAt', exploredAt);

function drawExplore() {
  const newest = Math.max(0, ...[...made.values()].filter((c) => c.data.uid !== me?.uid).map((c) => millis(c.data.createdAt)));
  if (exploring()) { exploredAt = Math.max(Date.now(), newest); store('exploredAt', exploredAt); }
  $('exploreDot').hidden = newest <= exploredAt;
  if (!exploring()) return;
  const all = known();
  const focused = $('exploreList').contains(document.activeElement) && document.activeElement.dataset.toggle;
  const forumCard = el('li', 'forums');
  const about = el('div');
  const open = el('a', '', 'Forums');
  open.href = '#/forums';
  about.append(open, dot('forums'), el('span', 'sub', 'Longer topics with their own comments and posts'));
  const go = el('a', 'pin', 'See all');
  go.href = '#/forums';
  go.setAttribute('aria-label', 'See all forums');
  forumCard.append(about, go);
  $('exploreList').replaceChildren(forumCard, ...[...made.keys(), ...Object.keys(BUILT_IN)].map((id) => {
    const li = el('li');
    const text = el('div');
    const a = el('a', '', channelName(id));
    a.href = `#/${id}`;
    const last = all.filter(({ d }) => d.channel === id).sort((x, y) => millis(y.d.createdAt) - millis(x.d.createdAt))[0];
    text.append(a, dot(id), el('span', 'sub', BLURBS[id] ?? `Made by ${made.get(id).data.alias}`));
    if (last) text.append(el('span', 'sub', `Latest: ${last.d.title}`));
    const b = menuToggle(id, menu.includes(id) ? 'On your menu' : 'Add to menu');
    b.setAttribute('aria-label', `${channelName(id)} on your top menu`);
    li.append(text, b);
    return li;
  }));
  if (focused) $('exploreList').querySelector(`[data-toggle="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function explore(open) {
  if (open === exploring()) return;
  if (!open) wasExploring = true;
  setTimeout(() => { wasExploring = false; }, 500);
  document.body.classList.toggle('exploring', open);
  $('exploreBtn').setAttribute('aria-expanded', open);
  if (open) scrollTo({ top: 0 });
  placeSearch();
  showChannelInfo();
  drawExplore();
  drawDots();
  if (open && WIDE.matches) $('searchIn').focus({ preventScroll: true });
}
// There's one search. It moves to the top of Explore while that's open.
function placeSearch() {
  if (exploring()) $('explore').prepend($('searchCard'));
  else document.querySelector('.right').prepend($('searchCard'));
  search();
}
$('exploreBtn').addEventListener('click', () => explore(!exploring()));
// Pressing the channel you're already in doesn't change the address, so it needs its own way back.
document.addEventListener('click', (ev) => { if (ev.target.closest('a[href^="#/"]')) explore(false); });

$('aboutBtn').addEventListener('click', () => $('aboutDlg').showModal());
for (const [value, label] of [['', 'No tag'], ...Object.entries(TAGS)]) {
  const wrap = el('label', `choice ${value && `tag ${value}`}`);
  wrap.append(Object.assign(el('input'), { type: 'radio', name: 'tag', value, defaultChecked: !value }), el('span', '', label));
  $('tagIn').append(wrap);
}

const sides = new ResizeObserver((all) => all.forEach(({ target }) => target.style.setProperty('--tall', `${target.offsetHeight}px`)));
document.querySelectorAll('.side').forEach((side) => sides.observe(side));

document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
addEventListener('hashchange', () => {
  // Remember the page a forum was opened from, so Back can return to the same spot.
  if (location.hash.startsWith('#/forum/') && !forumId) cameFrom = { hash: `#/${forums ? 'forums' : channel ?? ''}`, y: scrollY, exploring: wasExploring || exploring() };
  const again = goTo !== null && cameFrom?.exploring;
  explore(false);
  route();
  if (again) { goTo = null; explore(true); }
  wasExploring = false;
});
setSort('top');
route();
watchChannels();
watchActivity();
placeAds();
watchAds();
watchCrowd();
