// Reads the updates folder straight from the repo, so a commit is all it takes to post news.
const REPO = 'Nisith-Akain/daily-dingus';
const LIST = `https://api.github.com/repos/${REPO}/contents/updates?ref=main`;
const RAW = `https://raw.githubusercontent.com/${REPO}/main/updates/`;
const MOST = 30;
const box = document.getElementById('updates');

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

// GitHub lists the folder 60 times an hour for each internet connection. Past that, use the last
// list this browser saw, together with the names known when the page was built.
async function listFiles() {
  try {
    const r = await fetch(LIST, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`GitHub said ${r.status}`);
    const files = (await r.json()).filter((f) => f.type === 'file').map(({ name, sha }) => ({ name, sha }));
    try { localStorage.setItem('updates', JSON.stringify(files)); } catch { /* private window */ }
    return files;
  } catch (e) {
    console.warn('using the saved list', e.message);
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem('updates')) ?? []; } catch { /* none saved */ }
    const names = new Set(JSON.parse(document.getElementById('built').textContent).filter(Boolean));
    const built = [...names].map((name) => ({ name }));
    return [...saved, ...built.filter((b) => !saved.some((s) => s.name === b.name))];
  }
}

// "2026-12-24-new-cheese.md" and "24-12-2026-new-cheese" both give a date and "New cheese".
function readName(file) {
  const plain = file.name.replace(/\.(md|markdown|txt)$/i, '');
  const a = plain.match(/^(\d{4})[-_. ](\d{1,2})[-_. ](\d{1,2})(?!\d)/);
  const b = plain.match(/^(\d{1,2})[-_. ](\d{1,2})[-_. ](\d{4})(?!\d)/);
  const [y, m, d] = a ? a.slice(1) : b ? [b[3], b[2], b[1]] : [];
  const date = y ? new Date(+y, m - 1, +d) : null;
  const ok = date && date.getMonth() === m - 1 && date.getDate() === +d;
  const rest = (ok ? plain.slice((a ?? b)[0].length) : plain).replace(/[-_]+/g, ' ').trim();
  return { ...file, date: ok ? date : null, label: rest ? rest[0].toUpperCase() + rest.slice(1) : 'Update', text: /\.txt$/i.test(file.name) };
}

async function show(file, marked) {
  const r = await fetch(`${RAW}${encodeURIComponent(file.name)}${file.sha ? `?v=${file.sha}` : ''}`);
  if (!r.ok) throw new Error(`${file.name}: ${r.status}`);
  let body = (await r.text()).replace(/^\uFEFF/, '').replace(/\r/g, '').trim();
  let title = file.label;
  const words = el('div', 'words');
  if (file.text || !marked) {
    words.classList.add('text');
    words.textContent = body;
  } else {
    body = body.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
    const head = body.match(/^#{1,3} +(.+?)#*(?:\n|$)/);
    if (head) { title = head[1].trim(); body = body.slice(head[0].length); }
    words.innerHTML = marked.parse(body, { gfm: true, breaks: true });
    words.querySelectorAll('script, style, iframe').forEach((n) => n.remove());
    // Pictures kept next to an update live in the repo, not on this page.
    words.querySelectorAll('img').forEach((n) => { n.src = new URL(n.getAttribute('src'), RAW).href; n.loading = 'lazy'; });
  }
  const card = el('article', 'update');
  card.append(el('h3', '', title));
  if (file.date) card.append(el('time', '', file.date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })));
  card.append(words);
  return card;
}

try {
  // Without the formatter, updates still show as plain writing.
  const formatter = import('https://cdn.jsdelivr.net/npm/marked@18.4.4/lib/marked.esm.js').then((m) => m.marked).catch(() => null);
  const files = (await listFiles())
    .filter((f) => /\.(md|markdown|txt)$/i.test(f.name) || !f.name.includes('.'))
    .map(readName)
    .sort((a, b) => (b.date ?? Infinity) - (a.date ?? Infinity) || a.label.localeCompare(b.label))
    .slice(0, MOST);
  const marked = await formatter;
  const cards = (await Promise.allSettled(files.map((f) => show(f, marked)))).flatMap((r) => {
    if (r.status === 'fulfilled') return [r.value];
    console.warn('skipped', r.reason);   // deleted since the list was saved, usually
    return [];
  });
  if (files.length && !cards.length) throw new Error('nothing loaded');
  box.replaceChildren(...(cards.length ? cards : [el('p', '', 'Nothing new yet.')]));
} catch (e) {
  console.error(e);
  const p = el('p', '', "The updates didn't load. Refresh to try again, or ");
  const a = el('a', '', 'read them on GitHub');
  a.href = `https://github.com/${REPO}/tree/main/updates`;
  p.append(a, '.');
  box.replaceChildren(p);
}
