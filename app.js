"use strict";
const $ = id => document.getElementById(id);
const money = n => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const PAGE = 60;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("cards." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("cards." + k, JSON.stringify(v)); return true; } catch { return false; } }
};

// entries: id -> {g game, p product id, n name, no number, s set, v printing, c condition, q quantity, paid, hi/lo alert prices, a added, u updated}
//          quantity 0 is a card being watched, not owned
//          a removed card is {d: 1, u}, so that the removal syncs too
//          graded cards also have {gc company, gr grade, ce cert, gv your value, gh: day -> value you set}
// history: day -> total value
// rules: {pct: alert on moves this big, u}
let state = store.get("state", { entries: {}, history: {} });
let conf = store.get("sync", null);
let games = [], catalog = {}, priced = "", loaded = false;
let view = "collection", shown = { mine: PAGE, find: PAGE }, editing = null;

/* ---------- prices ---------- */
const pastFiles = {}; // price history files already loaded
const pricedAt = () => Date.parse(priced.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")); // Safari needs the colon in +00:00
let checked = 0;
async function loadCatalog() {
  checked = Date.now();
  try {
    const meta = await (await fetch("data/meta.json", { cache: "no-cache" })).json();
    if (loaded && meta.updated === priced) return false; // nothing new
    await Promise.all(meta.games.map(async g => {
      const d = await (await fetch(`data/${g.id}.json`, { cache: "no-cache" })).json();
      const cards = d.cards.map(([id, name, no, rarity, s, prices]) =>
        ({ g: g.id, id, name, no, rarity, set: d.sets[s], prices, text: `${name} ${no} ${d.sets[s]} ${rarity}`.toLowerCase() }));
      catalog[g.id] = { cards, byId: new Map(cards.map(c => [c.id, c])) };
    }));
    games = meta.games; priced = meta.updated; loaded = true;
    for (const file in pastFiles) delete pastFiles[file];
    for (const s of ["game", "findgame"]) {
      const was = $(s).value;
      $(s).replaceChildren(new Option("All games", ""), ...games.map(g => new Option(g.name, g.id))); $(s).value = was;
    }
    notice("");
    const age = (Date.now() - pricedAt()) / 864e5;
    if (age > 3) notice(`Prices haven't updated for ${Math.floor(age)} days. Open the Actions tab of your GitHub app repository and run "Update prices".`);
    return true;
  } catch {
    if (!loaded) notice("Prices couldn't be loaded. Check your connection, then reopen the app. Your collection is safe.");
    return false;
  }
}
async function refresh() { // the app can stay open in the background for days
  if (Date.now() - checked < 10 * 6e4 || !await loadCatalog()) return;
  recordValue(); store.set("state", state); draw(); queueSync(); loadReleases();
}
const notice = t => { for (const id of ["notice", "wnotice"]) { $(id).textContent = t; $(id).hidden = !t; } };
const cardOf = e => catalog[e.g]?.byId.get(e.p);
const isGraded = e => e.c === "Graded"; // market prices are for ungraded cards, so graded ones use your own value
const marketOf = e => cardOf(e)?.prices[e.v]?.[0] ?? null;
const priceOf = e => isGraded(e) ? e.gv ?? null : marketOf(e);
const beforeOf = e => isGraded(e) ? null : cardOf(e)?.prices[e.v]?.[1] ?? null;
const endsOf = e => { if (isGraded(e)) return null; const p = cardOf(e)?.prices[e.v]; return p?.[2] != null ? { hi: p[2], lo: p[3] } : null; };
const moveOf = e => { const p = priceOf(e), b = beforeOf(e); return p == null || b == null ? 0 : p - b; };
const kindOf = e => isGraded(e) ? "graded" : e.c === "Sealed" ? "sealed" : "card";
const stateOf = e => isGraded(e) && e.gr ? `${e.gc === "Other" ? "Graded" : e.gc} ${e.gr}` : e.c;
const localDay = (t = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
const wasMove = e => { const p = priceOf(e), b = beforeOf(e), pct = state.rules?.pct; return pct && p != null && b && Math.abs(p - b) >= 1 && Math.abs(p - b) / b * 100 >= pct; };
function alertsOf(e) { // keep in step with check_alerts.py
  const p = priceOf(e), out = [];
  if (p == null || isGraded(e)) return out;
  if (e.hi != null && p >= e.hi) out.push(`Reached your ${money(e.hi)} alert`);
  if (e.lo != null && p <= e.lo) out.push(`Dropped to your ${money(e.lo)} alert`);
  if (wasMove(e)) out.push(`${p > beforeOf(e) ? "Up" : "Down"} ${Math.round(Math.abs(p - beforeOf(e)) / beforeOf(e) * 100)}% since the last update`);
  return out;
}
const mine = () => Object.entries(state.entries).filter(([, e]) => !e.d).map(([id, e]) => ({ id, ...e }));
const picture = id => `https://tcgplayer-cdn.tcgplayer.com/product/${Number(id)}_200w.jpg`;

/* ---------- drawing ---------- */
function el(tag, cls, text) { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
function make(tag, attrs, text) { const e = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; return e; }
const path = pts => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");
const day = (d, year) => new Date(d + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year });
function tile(pid, name, lines, price, move, onclick) {
  const b = el("button", "card"); b.type = "button"; b.onclick = onclick;
  const i = el("img"); i.loading = "lazy"; i.alt = ""; i.src = picture(pid);
  b.append(i, el("b", "", name), el("span", "price", price));
  if (move) b.append(el("span", "move " + (move > 0 ? "up" : "down"), signed(move)));
  for (const l of lines) if (l) b.append(el("span", "", l));
  return b;
}
const signed = n => (n > 0 ? "▲\u00a0" : "▼\u00a0") + money(Math.abs(n));

function drawHeader() {
  const all = mine();
  let total = 0, move = 0, paid = 0, paidWorth = 0, none = 0;
  const kinds = { card: { n: 0, worth: 0 }, sealed: { n: 0, worth: 0 }, graded: { n: 0, worth: 0 } };
  for (const e of all) {
    const p = priceOf(e), kind = kinds[kindOf(e)]; kind.n += e.q;
    if (p == null) { none += e.q; continue; }
    total += p * e.q; kind.worth += p * e.q; move += moveOf(e) * e.q;
    if (e.paid != null) { paid += e.paid * e.q; paidWorth += p * e.q; }
  }
  $("total").textContent = loaded ? money(total) : "…";
  const several = loaded && Object.values(kinds).filter(k => k.n).length > 1, worth = k => several ? ` (${money(k.worth)})` : "";
  const bits = [];
  if (kinds.card.n || !kinds.sealed.n && !kinds.graded.n) bits.push(`${kinds.card.n} card${kinds.card.n === 1 ? "" : "s"}${worth(kinds.card)}`);
  for (const k of ["sealed", "graded"]) if (kinds[k].n) bits.push(`${kinds[k].n} ${k}${worth(kinds[k])}`);
  if (loaded) {
    if (Math.abs(move) >= .005) bits.push(`${signed(move)} since the last update`);
    if (paid) bits.push(Math.abs(paidWorth - paid) < .005 ? "even with what you paid" : `${signed(paidWorth - paid)} vs. what you paid`);
    if (none) bits.push(`${none} without a price`);
  }
  $("sub").textContent = bits.join(" · ");
  drawChart();
  drawWelcomeChart();
}
function drawChart() {
  const pts = Object.entries(state.history).sort(([a], [b]) => a < b ? -1 : 1);
  const svg = $("chart"); svg.toggleAttribute("hidden", pts.length < 2);
  if (pts.length < 2) return;
  const w = svg.clientWidth || 300, h = 70, v = pts.map(p => p[1]);
  const t = pts.map(p => Date.parse(p[0])), lo = Math.min(...v), hi = Math.max(...v);
  const x = i => (t[i] - t[0]) / (t.at(-1) - t[0]) * w, y = n => hi === lo ? h / 2 : 6 + (hi - n) / (hi - lo) * (h - 12);
  svg.replaceChildren(make("path", { d: path(v.map((n, i) => [x(i), y(n)])) }),
    make("text", { x: 0, y: 92 }, `${day(pts[0][0])}, ${money(v[0])}`), make("text", { x: w, y: 92, "text-anchor": "end" }, day(pts.at(-1)[0])));
}
function boughtAndNow(game, kind) { // only what has both a price paid and a market price, so the two can be compared
  const r = { paid: 0, worth: 0, n: 0, skipped: 0, unpaid: 0, all: 0, count: 0 };
  for (const e of mine()) {
    if (!e.q || e.g !== game || kindOf(e) !== kind) continue;
    const p = priceOf(e); r.all += (p ?? 0) * e.q;
    r.count += e.q;
    if (e.paid == null) r.unpaid += e.q;
    if (e.paid == null || p == null) { r.skipped += e.q; continue; }
    r.n += e.q; r.paid += e.paid * e.q; r.worth += p * e.q;
  }
  return r;
}
const chartKeys = () => [...games].reverse().flatMap(g => [["sealed", "sealed"], ["card", "single cards"], ["graded", "graded"]].filter(([kind]) => kind !== "graded" || mine().some(e => e.q && e.g === g.id && isGraded(e))).map(([kind, label]) => ({ game: g.id, kind, title: `${g.name} ${label}` })));
function drawStats() {
  if (!loaded) return;
  let change = 0, was = 0, worth = 0, invested = 0, paidFor = 0, count = 0, a = 0, b = 0;
  for (const e of mine()) {
    const p = priceOf(e), old = beforeOf(e); count += e.q;
    if (p != null) { worth += p * e.q; if (old != null) { change += (p - old) * e.q; was += old * e.q; } }
    if (e.paid != null) { invested += e.paid * e.q; paidFor += e.q; if (p != null) { a += e.paid * e.q; b += p * e.q; } }
  }
  const pl = n => (n < 0 ? "-" : n > 0 ? "+" : "") + money(Math.abs(n)), pct = (n, of) => of ? ` (${pl(n / of * 100).replace("$", "")}%)` : "";
  const tone = (id, n, base) => { $(id).className = `${base} ${n < -.005 ? "down" : n > .005 ? "up" : ""}`; };
  $("wday").textContent = pl(change); tone("wday", change, "");
  $("wdaypct").textContent = was ? `${pct(change, was).slice(2, -1)} since the last update` : "Starts with the next price update";
  const at = pricedAt();
  $("wtime").textContent = at ? `Prices last updated ${new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  $("wpaid").textContent = money(invested);
  $("wpaidnote").textContent = paidFor < count ? `${paidFor} of ${count} items have a price paid` : "";
  $("wtotal").textContent = money(worth);
  $("wall").textContent = a ? `${pl(b - a)}${pct(b - a, a)} overall` : ""; tone("wall", b - a, "small");
}
const RANGES = { "1Y": [366, "past year"], "6M": [183, "past 6 months"], "3M": [92, "past 3 months"], "1M": [31, "past month"] };
let range = store.get("range", "1Y");
if (!RANGES[range]) range = "1Y";
const loadPast = e => { // the small history file that holds this item
  const file = `data/history/${e.g}-${e.p % 100}.json`;
  return pastFiles[file] ??= fetch(file, { cache: "no-cache" }).then(r => { if (!r.ok) throw r.status; return r.json(); }).catch(x => { delete pastFiles[file]; throw x; });
};
// What the items owned now were worth on each day: {points: [[day, dollars]], held: items with no price yet when the graph starts}
async function pastWorth(items) {
  const graded = isGraded(items[0]), sums = {}, today = graded ? localDay() : priced.slice(0, 10);
  const files = graded ? [{ dates: [...new Set([...items.flatMap(e => Object.keys(e.gh || {})), today])].sort() }] : await Promise.all(items.map(loadPast));
  const start = new Date(Date.parse(today) - RANGES[range][0] * 864e5).toISOString().slice(0, 10);
  const days = files[0].dates.filter(d => d >= start && d <= today);
  let held = 0;
  items.forEach((e, i) => {
    const row = graded ? [] : files[i].items[`${e.p}|${e.v}`]?.[1] ?? [], price = graded ? { ...e.gh } : Object.fromEntries(files[i].dates.map((d, n) => [d, row[n]]).filter(p => p[1] != null));
    if (graded) for (const d in price) price[d] *= 100;
    const known = Object.keys(price).sort(), now = priceOf(e) * 100;
    let last = price[known.filter(d => d <= days[0]).at(-1)];
    if (last == null) { held += e.q; last = known.length ? price[known[0]] : now; } // not out yet: held at its first price, so its release isn't mistaken for a gain
    for (const d of days) { last = d === today ? now : price[d] ?? last; sums[d] = (sums[d] || 0) + last * e.q / 100; }
  });
  return { points: days.map(d => [d, sums[d]]), held };
}
function drawWelcomeChart() {
  drawStats();
  const list = chartKeys(), holder = $("charts");
  for (const b of $("range").children) b.setAttribute("aria-pressed", b.textContent === range);
  const names = list.map(c => c.title).join();
  if (holder.dataset.names !== names) holder.replaceChildren(...list.map(c => {
    const box = el("section"), svg = make("svg", { role: "img", "aria-label": `${c.title}, value over time` });
    box.append(el("h2", "", c.title), el("p", "now"), el("p", "gain"), svg, el("p", "span"), el("p", "move"), el("p", "note")); return box;
  }));
  holder.dataset.names = names;
  if (loaded) [...holder.children].forEach((box, i) => drawGroup(box, list[i]));
}
async function drawGroup(box, { game, kind }) {
  const r = boughtAndNow(game, kind), [now, gain, svg, ends, move, note] = ["now", "gain", "svg", "span", "move", "note"].map(q => box.querySelector(q === "svg" ? q : "." + q));
  const diff = r.worth - r.paid, turn = box.turn = {}; // turn: a newer drawing of this graph replaces an older one still loading
  now.textContent = money(r.all);
  gain.className = "gain " + (diff < 0 ? "down" : "up");
  gain.textContent = r.n ? `${Math.abs(diff) < .005 ? "Even with" : signed(diff) + (r.paid ? ` (${Math.round(Math.abs(diff) / r.paid * 100)}%)` : "") + " vs."} what you paid` : "";
  const items = mine().filter(e => e.q && e.g === game && kindOf(e) === kind && priceOf(e) != null);
  svg.toggleAttribute("hidden", !items.length);
  if (!items.length) { ends.replaceChildren(); move.textContent = ""; note.textContent = r.count ? "Open an item and enter what it's worth now." : "Nothing here yet."; return; }
  if (!svg.clientWidth) return;
  let past;
  try { past = await pastWorth(items); } catch { if (box.turn === turn) note.textContent = "The price history couldn't be loaded. Check your connection."; return; }
  if (box.turn !== turn) return;
  const { points, held } = past, paid = r.n && !r.skipped ? r.paid : null; // the bought-in line only fits when every item has a price paid
  const notes = [];
  if (r.unpaid) notes.push(`Add what you paid for ${r.unpaid} more to see your bought in @ line.`);
  if (held && kind !== "graded") notes.push(`${held} ${held === 1 ? "item is" : "items are"} newer than this graph, so ${held === 1 ? "it counts" : "they count"} at the first known price until release.`);
  note.textContent = notes.join(" ");
  if (points.length < 2) { svg.replaceChildren(); svg.toggleAttribute("hidden", true); ends.replaceChildren(); move.className = "move"; move.textContent = kind === "graded" ? "The graph grows each time you update a value." : "Not enough price history yet."; return; }
  const v = points.map(p => p[1]), t = points.map(p => Date.parse(p[0])), change = v.at(-1) - v[0], down = change < -.005;
  const w = svg.clientWidth, H = svg.clientHeight, all = paid == null ? v : [...v, paid], lo = Math.min(...all), hi = Math.max(...all), bottom = H - 8;
  const x = i => (t[i] - t[0]) / (t.at(-1) - t[0]) * (w - 6), y = n => hi === lo ? H / 2 : bottom - (n - lo) / (hi - lo) * (bottom - 16);
  const line = path(v.map((n, i) => [x(i), y(n)]));
  svg.style.color = `var(--${down ? "down" : "up"})`;
  const dot = make("circle", { class: "dot", cx: x(v.length - 1), cy: y(v.at(-1)), r: 5 }), mark = make("path", { class: "mark" });
  svg.replaceChildren(make("path", { class: "fill", d: `${line}L${x(v.length - 1)} ${H}L0 ${H}Z` }), mark, make("path", { class: "line", d: line }), dot);
  if (paid != null) svg.append(make("path", { class: "paid", d: `M0 ${y(paid)}H${w}` }), make("text", { x: 0, y: y(paid) - 6 }, `Bought in @ ${money(paid)}`));
  const rest = () => {
    ends.replaceChildren(el("span", "", `${day(points[0][0], "numeric")}: ${money(v[0])}`), el("span", "", `${kind === "graded" ? "Your value" : "Market price"} ${money(v.at(-1))}`));
    mark.setAttribute("d", ""); dot.setAttribute("cx", x(v.length - 1)); dot.setAttribute("cy", y(v.at(-1)));
  };
  svg.onpointermove = svg.onpointerdown = ev => { // slide along the graph to read any day
    const at = ev.clientX - svg.getBoundingClientRect().left, i = t.reduce((best, _, n) => Math.abs(x(n) - at) < Math.abs(x(best) - at) ? n : best, 0);
    ends.replaceChildren(el("span", "", day(points[i][0], "numeric")), el("span", "", money(v[i])));
    mark.setAttribute("d", `M${x(i)} 0V${H}`); dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(v[i]));
  };
  svg.onpointerleave = svg.onpointercancel = rest;
  rest();
  move.className = "move " + (down ? "down" : change > .005 ? "up" : "");
  move.textContent = Math.abs(change) < .005 ? `No change over the ${RANGES[range][1]}` : `${signed(change)}${v[0] ? ` (${Math.round(Math.abs(change) / v[0] * 100)}%)` : ""} over the ${RANGES[range][1]}`;
}
const matches = (text, q) => q.toLowerCase().split(/\s+/).every(w => text.includes(w));

function drawAlerts() {
  const hit = mine().flatMap(e => alertsOf(e).map(text => ({ e, text })));
  $("alerts").hidden = !hit.length;
  $("hits").replaceChildren(...hit.map(({ e, text }) => {
    const b = el("button"); b.type = "button"; b.onclick = () => openEdit(e, e.id);
    b.append(el("b", "", `${e.n}, ${money(priceOf(e))}`), el("span", "", text)); return b;
  }));
}
const setOn = e => Object.keys(e.gh || {}).sort().at(-1);
const gradedNote = e => { const d = setOn(e); return d && `Value set ${day(d, "numeric")}${Date.now() - Date.parse(d) > 90 * 864e5 ? ", time for a new look" : ""}`; };
function drawMine() {
  drawAlerts();
  const q = $("filter").value.trim(), g = $("game").value, k = $("kind").value, all = mine();
  const list = all.filter(e => (!g || e.g === g) && (!k || kindOf(e) === k) && matches(`${e.n} ${e.no} ${e.s} ${e.v} ${e.c} ${stateOf(e)} ${e.ce || ""}`.toLowerCase(), q));
  const worth = e => (priceOf(e) ?? -1) * e.q, by = {
    value: (a, b) => worth(b) - worth(a), up: (a, b) => moveOf(b) * b.q - moveOf(a) * a.q, down: (a, b) => moveOf(a) * a.q - moveOf(b) * b.q,
    recent: (a, b) => b.a - a.a, name: (a, b) => a.n.localeCompare(b.n)
  };
  list.sort(by[$("sort").value]);
  const box = $("mine");
  if (!list.length) {
    const d = el("div", "empty", all.length ? "Nothing in your inventory matches that." : "Your inventory is empty.");
    if (!all.length) { const b = el("button", "", "Add your first product"); b.type = "button"; b.onclick = () => go("add"); d.append(el("br"), b); }
    box.replaceChildren(d);
  } else box.replaceChildren(...list.slice(0, shown.mine).map(e => {
    const p = priceOf(e);
    return tile(e.p, e.n, [[e.s, e.no].filter(Boolean).join(" · "), `${e.v}, ${stateOf(e)}`, isGraded(e) && gradedNote(e), e.q > 1 && `${e.q} copies${p == null ? "" : `, ${money(p)} each`}`, !e.q && "Watching",
      endsOf(e) && `High ${money(endsOf(e).hi)}`, endsOf(e) && `Low ${money(endsOf(e).lo)}`,
      (e.hi != null || e.lo != null) && `Alert at ${[e.hi, e.lo].filter(x => x != null).map(money).join(" or ")}`],
      p == null ? (isGraded(e) ? "Add value" : loaded ? "No price" : "…") : money(p * (e.q || 1)), Math.round(moveOf(e) * (e.q || 1) * 100) / 100, () => openEdit(e, e.id));
  }));
  $("more1").hidden = list.length <= shown.mine;
}
function drawFind() {
  const q = $("find").value.trim(), g = $("findgame").value;
  const box = $("results");
  if (!loaded || q.length < 2) {
    box.replaceChildren(); $("more2").hidden = true;
    $("found").textContent = loaded ? "Type at least two letters or numbers." : "Loading the card list…"; return;
  }
  const low = q.toLowerCase();
  const list = games.filter(x => !g || x.id === g).flatMap(x => catalog[x.id].cards.filter(c => matches(c.text, q)));
  const words = low.split(/\s+/), rank = c => { // the card itself first, then cards that only mention it, like "Shura (Luffy Deck)"
    const name = c.name.toLowerCase();
    return name.startsWith(low) || c.no.toLowerCase() === low ? 0 : words.some(w => name.replace(/\(.*?\)/g, "").includes(w)) ? 1 : 2;
  };
  list.sort((a, b) => rank(a) - rank(b));
  $("found").textContent = list.length ? `${list.length.toLocaleString()} found, newest sets first` : "Nothing found. Try fewer words, or just the card number.";
  const have = {};
  for (const e of mine()) have[e.g + e.p] = (have[e.g + e.p] || 0) + e.q;
  box.replaceChildren(...list.slice(0, shown.find).map(c => {
    const ps = Object.values(c.prices).map(p => p[0]).filter(p => p != null).sort((a, b) => a - b);
    const price = !ps.length ? "No price" : ps[0] === ps.at(-1) ? money(ps[0]) : `${money(ps[0])}+`;
    return tile(c.id, c.name, [[c.set, c.no].filter(Boolean).join(" · "), c.rarity, have[c.g + c.id] && `You have ${have[c.g + c.id]}`], price, 0,
      () => openEdit({ g: c.g, p: c.id, n: c.name, no: c.no, s: c.set, v: Object.keys(c.prices)[0] || "Normal", c: c.no ? "Near Mint" : "Sealed", q: 1 }));
  }));
  $("more2").hidden = list.length <= shown.find;
}

/* ---------- gallery: for looking only, nothing here can change the collection ---------- */
let gkind = "", gshown = [], gat = 0;
function photo(img, pid, size) { // the big picture, or the small one if there isn't a big one
  img.onerror = () => { img.onerror = null; img.src = picture(pid); };
  img.src = picture(pid).replace("_200w", size);
}
const worthNow = e => priceOf(e) == null ? (isGraded(e) ? "No value yet" : "No price") : money(priceOf(e));
function drawGallery() {
  if (page() !== "gallery") return;
  const kinds = [["", "All"], ...chartKeys().map(k => [`${k.game}|${k.kind}`, k.title])], keyFor = e => `${e.g}|${kindOf(e)}`, all = mine().filter(e => e.q);
  $("gkinds").replaceChildren(...kinds.filter(([k]) => !k || all.some(e => keyFor(e) === k)).map(([k, name]) => {
    const b = el("button", "", name); b.type = "button"; b.setAttribute("aria-pressed", k === gkind); b.onclick = () => { gkind = k; drawGallery(); }; return b;
  }));
  gshown = all.filter(e => !gkind || keyFor(e) === gkind).sort((a, b) => (priceOf(b) ?? -1) - (priceOf(a) ?? -1));
  $("gitems").replaceChildren(...gshown.map((e, i) => {
    const b = el("button"), img = el("img"); b.type = "button"; b.onclick = () => { gat = i; $("viewer").showModal(); drawViewer(); };
    img.loading = "lazy"; img.alt = ""; photo(img, e.p, "_400w");
    if (isGraded(e)) b.append(el("i", "badge", stateOf(e)));
    b.append(img, el("b", "", e.n), el("span", "", worthNow(e) + (e.q > 1 ? ` × ${e.q}` : ""))); return b;
  }));
  if (!gshown.length) $("gitems").replaceChildren(el("p", "", loaded ? "Nothing here yet." : "Loading…"));
}
function drawViewer() {
  const e = gshown[gat];
  photo($("vimg"), e.p, "_in_1000x1000"); $("vname").textContent = e.n; $("vprice").textContent = worthNow(e);
  $("vmore").textContent = [e.s, e.no, stateOf(e), e.q > 1 && `${e.q} copies`].filter(Boolean).join(" · ");
  $("vprev").disabled = !gat; $("vnext").disabled = gat === gshown.length - 1;
}
const turnTo = by => { if (gshown[gat + by]) { gat += by; drawViewer(); } };
$("vprev").onclick = () => turnTo(-1);
$("vnext").onclick = () => turnTo(1);
$("vclose").onclick = () => $("viewer").close();
$("viewer").onclick = ev => { if (ev.target === $("viewer")) $("viewer").close(); };
$("viewer").onkeydown = ev => { if (ev.key === "ArrowLeft") turnTo(-1); if (ev.key === "ArrowRight") turnTo(1); };
let swipe = 0;
$("vimg").ontouchstart = ev => swipe = ev.touches[0].clientX;
$("vimg").ontouchend = ev => { const by = ev.changedTouches[0].clientX - swipe; if (Math.abs(by) > 50) turnTo(by < 0 ? 1 : -1); };

/* ---------- news: upcoming releases ---------- */
let releases = null, sgame = "";
const loadReleases = async () => { try { releases = await (await fetch("data/upcoming.json", { cache: "no-cache" })).json(); } catch { } drawNews(); };
const daysTo = d => { const n = new Date(), [y, m, day] = d.split("-"); return Math.round((Date.UTC(y, m - 1, day) - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5); };
function drawNews() {
  if (page() !== "news") return;
  if (!releases) { $("slist").replaceChildren(el("p", "from", loaded ? "Release dates couldn't be loaded. Check your connection." : "Loading…")); return; }
  const next = releases.filter(r => daysTo(r.english) >= 0), had = games.filter(g => next.some(r => r.game === g.id));
  $("skinds").replaceChildren(...(had.length > 1 ? [["", "All"], ...had.map(g => [g.id, g.name])] : []).map(([id, name]) => {
    const b = el("button", "", name); b.type = "button"; b.setAttribute("aria-pressed", id === sgame); b.onclick = () => { sgame = id; drawNews(); }; return b;
  }));
  $("slist").replaceChildren(...next.filter(r => !sgame || r.game === sgame).map(r => {
    const box = el("article"), n = daysTo(r.english), when = el("p", "when"), info = el("div"), dates = [["English", r.english], ["Japan", r.japan], ["Pre-release", r.prerelease]];
    when.append(el("b", "", n ? n : "Out"), el("span", "", n ? (n === 1 ? "day" : "days") : "today"));
    info.append(el("h3", "", [r.code, r.name].filter(Boolean).join(" ")), el("p", "from", games.find(g => g.id === r.game)?.name || ""));
    for (const [label, d] of dates) if (d) info.append(el("p", "", `${label}: ${day(d, "numeric")}`));
    // sealed products with a price, boxes first
    const rank = c => { const i = [/booster box$/i, /booster box/i, /elite trainer box/i, /booster bundle/i, /display|case/i].findIndex(x => x.test(c.name)); return i < 0 ? 9 : i; };
    const boxes = (catalog[r.game]?.cards || []).filter(c => !c.no && r.sets?.includes(c.set) && Object.values(c.prices).some(p => p[0] != null)).sort((a, b) => rank(a) - rank(b)).slice(0, 3);
    for (const c of boxes) {
      const v = Object.keys(c.prices).find(k => c.prices[k][0] != null), row = el("p", "pre"), b = el("button", "plain", "Watch"); b.type = "button";
      b.onclick = () => openEdit({ g: c.g, p: c.id, n: c.name, no: c.no, s: c.set, v, c: "Sealed", q: 0 });
      row.append(el("span", "", c.name), el("b", "", money(c.prices[v][0])), b); info.append(row);
    }
    if (!boxes.length) info.append(el("p", "from", "No preorder prices yet"));
    box.append(when, info); return box;
  }));
  if (!next.length) $("slist").replaceChildren(el("p", "from", "No release dates announced yet."));
}

function draw() {
  drawHeader();
  if (!$("viewer").open) drawGallery();
  drawNews();
  for (const s of ["collection", "add", "settings"]) $(s).hidden = s !== view;
  document.querySelectorAll("nav button").forEach(b => b.dataset.view === view ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  if (view === "collection") drawMine();
  if (view === "add") drawFind();
  $("pct").value = state.rules?.pct || 0;
  $("about").textContent = `These are TCGplayer market prices, copied once a day by TCGCSV${priced ? ` and last updated ${priced.slice(0, 10)}` : ""}. They don't change with condition. Graded cards use the value you enter instead.`;
}
function go(v) { view = v; draw(); scrollTo(0, 0); if (v === "add") $("find").focus(); }

/* ---------- changing the collection ---------- */
function commit() {
  recordValue();
  if (!store.set("state", state)) notice("This browser couldn't save your change. Free up space or turn off private browsing.");
  draw(); queueSync();
}
function recordValue() {
  if (!loaded || !Object.keys(state.entries).length) return;
  const today = priced.slice(0, 10), total = Math.round(mine().reduce((s, e) => s + (priceOf(e) ?? 0) * e.q, 0) * 100) / 100;
  if (!/^\d{4}-\d\d-\d\d$/.test(today)) return;
  state.history[today] = total;
}
const keyOf = e => [e.g, e.p, e.v, e.c, ...(isGraded(e) ? [e.gc, e.gr, e.ce] : [])].join("|"); // each grade and cert is its own item
$("ggrade").replaceChildren(...["10 Black Label", "10 Pristine", ...Array.from({ length: 19 }, (_, i) => String(10 - i / 2)), "Authentic"].map(x => new Option(x, x)));
function openEdit(e, id = null) {
  editing = { e, id };
  const c = cardOf(e), prints = [...new Set([e.v, ...Object.keys(c?.prices || {})])];
  $("eimg").src = picture(e.p); $("ename").textContent = e.n;
  $("eset").textContent = [e.s, e.no].filter(Boolean).join(" · ");
  $("elink").href = `https://www.tcgplayer.com/product/${Number(e.p)}`;
  $("eprint").replaceChildren(...prints.map(p => new Option(p, p))); $("eprint").value = e.v;
  $("econd").value = e.c; $("eqty").value = e.q; $("epaid").value = e.paid ?? ""; $("ehi").value = e.hi ?? ""; $("elo").value = e.lo ?? "";
  $("gcomp").value = e.gc || "PSA"; $("ggrade").value = e.gr || "10"; $("gcert").value = e.ce || ""; $("gworth").value = e.gv ?? "";
  $("gset").textContent = isGraded(e) && setOn(e) ? `Last updated ${day(setOn(e), "numeric")}.` : "Market prices are for ungraded cards, so graded ones use the value you enter.";
  $("edel").hidden = !id; $("esave").textContent = id ? "Save" : e.q ? "Add to inventory" : "Watch this";
  $("edit").showModal(); editPrice();
}
function editPrice() {
  const p = marketOf({ ...editing.e, v: $("eprint").value }), graded = $("econd").value === "Graded";
  $("eprice").textContent = p == null ? "No market price" : `${graded ? "Ungraded market" : "Market"} price ${money(p)}`;
  $("grading").hidden = !graded; $("ealerts").hidden = graded;
  gradingLinks();
  drawPast();
}
function gradingLinks() {
  const e = editing.e, who = $("gcomp").value, cert = $("gcert").value.trim();
  const name = e.n.replace(/\(.*?\)/g, "").replace(e.no || "\0", "").replace(/\s-\s*$|\s-\s(?=\s)/g, " "); // many names already hold the number
  const words = [name, e.no, who === "Other" ? "graded" : who, $("ggrade").value].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  // Card Ladder and Alt have no link to a search, so copy what to paste there
  const copy = text => () => navigator.clipboard?.writeText(text).then(() => { $("gcopy").hidden = false; $("gcopy").textContent = `Copied "${text}". Paste it in their search box.`; }, () => { });
  $("gladder").onclick = copy(words); $("galt").onclick = copy(cert && ["PSA", "BGS"].includes(who) ? cert : words); $("gcopy").hidden = true;
  $("gsales").href = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(words)}&LH_Sold=1&LH_Complete=1`;
  $("gcheck").hidden = who !== "PSA" || !/^\d+$/.test(cert); $("gcheck").href = `https://www.psacard.com/cert/${encodeURIComponent(cert)}`;
}
$("econd").onchange = editPrice;
$("gcomp").onchange = $("ggrade").onchange = $("gcert").oninput = gradingLinks;
async function drawPast() {
  const now = editing, e = { ...now.e, v: $("eprint").value }, box = $("past");
  box.hidden = true;
  let d;
  try { d = await loadPast(e); } catch { return; }
  const item = d.items[`${e.p}|${e.v}`];
  if (!item || editing !== now || $("eprint").value !== e.v) return; // another item was opened meanwhile
  box.hidden = false;
  const [[hi, hiDay, lo, loDay], row] = item, full = d => day(d, "numeric");
  const pts = row.map((c, i) => [d.dates[i], c]).filter(p => p[1] != null);
  for (const p of [[hiDay, hi], [loDay, lo]]) if (!pts.some(q => q[0] === p[0])) pts.push(p); // a high or low between the weekly points
  pts.sort((a, b) => a[0] < b[0] ? -1 : 1);
  $("ehigh").textContent = money(hi / 100); $("ehighd").textContent = full(hiDay);
  $("elow").textContent = money(lo / 100); $("elowd").textContent = full(loDay);
  const p = marketOf(e), at = p == null || hi === lo ? null : Math.round((p * 100 - lo) / (hi - lo) * 100);
  $("enow").textContent = `Since ${full(pts[0][0])}.` + (at == null ? "" : at >= 100 ? " It's at its high now." : at <= 0 ? " It's at its low now." : ` Now ${Math.round((1 - p * 100 / hi) * 100)}% below its high.`);
  const svg = $("epast"); svg.toggleAttribute("hidden", pts.length < 2);
  if (pts.length < 2) return;
  const w = svg.clientWidth, H = svg.clientHeight, t = pts.map(q => Date.parse(q[0])), bottom = H - 24;
  const x = q => 5 + (Date.parse(q[0]) - t[0]) / (t.at(-1) - t[0]) * (w - 10), y = q => hi === lo ? bottom / 2 : bottom - (q[1] - lo) / (hi - lo) * (bottom - 8);
  svg.replaceChildren(make("path", { d: path(pts.map(q => [x(q), y(q)])) }),
    make("circle", { class: "hi", cx: x([hiDay]), cy: y([hiDay, hi]), r: 5 }), make("circle", { class: "lo", cx: x([loDay]), cy: y([loDay, lo]), r: 5 }),
    make("text", { x: 0, y: H - 4 }, full(pts[0][0])), make("text", { x: w, y: H - 4, "text-anchor": "end" }, full(pts.at(-1)[0])));
}
$("eprint").onchange = editPrice;
$("ecancel").onclick = () => $("edit").close();
$("editform").onsubmit = ev => {
  ev.preventDefault();
  const { e, id } = editing, now = Date.now(), before = structuredClone(state.entries);
  const num = id => $(id).value === "" ? null : Number($(id).value), paid = num("epaid");
  const next = { g: e.g, p: e.p, n: e.n, no: e.no, s: e.s, v: $("eprint").value, c: $("econd").value, q: Number($("eqty").value), paid, hi: num("ehi"), lo: num("elo"), a: e.a || now, u: now };
  if (isGraded(next)) {
    Object.assign(next, { gc: $("gcomp").value, gr: $("ggrade").value, ce: $("gcert").value.trim(), gv: num("gworth"), gh: { ...e.gh }, hi: null, lo: null });
    if (next.gv != null && next.gv !== e.gv) next.gh[localDay()] = next.gv;
  }
  const key = keyOf(next), same = state.entries[key];
  if (key !== id && same && !same.d) { // already have this exact card: combine
    if (same.paid != null && paid != null && same.q + next.q) next.paid = Math.round((same.paid * same.q + paid * next.q) / (same.q + next.q) * 100) / 100;
    else next.paid = same.paid ?? paid;
    next.q += same.q; next.a = same.a; next.hi ??= same.hi ?? null; next.lo ??= same.lo ?? null;
    if (isGraded(next)) { next.gv ??= same.gv ?? null; next.gh = { ...same.gh, ...next.gh }; }
  }
  if (id && id !== key) state.entries[id] = { d: 1, u: now };
  state.entries[key] = next;
  $("edit").close(); commit(); toast(id ? "Saved" : `${next.q ? "Added" : "Watching"} ${e.n}`, before);
};
$("edel").onclick = () => {
  const before = structuredClone(state.entries);
  state.entries[editing.id] = { d: 1, u: Date.now() };
  $("edit").close(); commit(); toast(`Removed ${editing.e.n}`, before);
};
let toastTimer;
function toast(text, before) {
  const t = $("toast"); t.hidden = false; t.firstElementChild.textContent = text;
  const after = structuredClone(state.entries);
  t.lastElementChild.onclick = () => {
    const now = Date.now();
    for (const k of Object.keys(after)) if (JSON.stringify(after[k]) !== JSON.stringify(before[k]))
      state.entries[k] = before[k] ? { ...before[k], u: now } : { d: 1, u: now };
    t.hidden = true; commit();
  };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 6000);
}

/* ---------- sync through a private GitHub repository ---------- */
const b64 = s => { let r = ""; for (const b of new TextEncoder().encode(s)) r += String.fromCharCode(b); return btoa(r); };
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0)));
const tidy = s => JSON.stringify({ entries: sorted(s.entries), history: sorted(s.history), rules: s.rules }, null, 1);
const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1));
function merge(a, b) { // a: this device, b: GitHub. The newest change to each card wins; past daily values come from GitHub
  const entries = { ...a.entries };
  for (const [k, e] of Object.entries(b.entries || {})) if (!entries[k] || e.u > entries[k].u) entries[k] = e;
  const rules = (b.rules?.u || 0) > (a.rules?.u || 0) ? b.rules : a.rules;
  return { entries, history: { ...a.history, ...b.history }, rules };
}
const github = (method, body, path = "contents/collection.json") => fetch(`https://api.github.com/repos/${conf.repo}${path && "/" + path}`, {
  method, cache: "no-store", body: body && JSON.stringify(body),
  headers: { Authorization: `Bearer ${conf.token}`, Accept: "application/vnd.github+json" }
});
let syncing = false, again = false, timer;
function queueSync() { if (conf) { clearTimeout(timer); timer = setTimeout(sync, 1200); } }
function status(short, long = "") { $("sync").textContent = short; $("syncmsg").textContent = long; }
async function sync() {
  if (!conf) return status("Sync off");
  if (syncing) { again = true; return; }
  syncing = true; status("Syncing…");
  try {
    for (let n = 0; ; n++) {
      const res = await github("GET");
      let sha, remote = "";
      if (res.ok) {
        let f = await res.json(); sha = f.sha;
        if (f.encoding === "none") { // over 1 MB, GitHub sends the content separately
          const blob = await github("GET", null, `git/blobs/${sha}`);
          if (!blob.ok) throw blob.status;
          f = await blob.json();
        }
        remote = unb64(f.content);
      }
      else if (res.status !== 404) throw res.status;
      else {
        const repo = await github("GET", null, "");
        if (!repo.ok) throw repo.status;
        if (!(await repo.json()).private) throw "public";
      }
      state = merge(state, remote ? JSON.parse(remote) : { entries: {}, history: {} });
      recordValue(); store.set("state", state); draw();
      const text = tidy(state);
      if (text === remote) break;
      const put = await github("PUT", { message: "Update collection", content: b64(text), sha });
      if (put.ok) break;
      if (put.status !== 409 && put.status !== 422 || n > 3) throw put.status; // changed elsewhere meanwhile: merge again
    }
    if ($("notice").textContent.startsWith("Sync problem")) notice("");
    status("Synced", `Connected to ${conf.repo}. Last synced at ${new Date().toLocaleTimeString()}.`);
  } catch (e) {
    const why = e === "public" ? "That repository is public. Make it private, then connect again."
      : e === 401 ? "GitHub didn't accept the token. It may have expired, so create a new one."
      : e === 404 ? "GitHub can't find that repository. Check the name, and that the token can access it."
      : e === 403 ? "The token can't save to that repository. It needs Contents: Read and write."
      : "Couldn't reach GitHub. Your changes are saved on this device and will sync later.";
    const problem = typeof e === "number" || e === "public";
    status(problem ? "Sync problem" : "Offline", why);
    if (problem) notice(`Sync problem: ${why}`);
  }
  syncing = false;
  if (again) { again = false; queueSync(); }
}
$("sync").onclick = () => { if (conf && $("sync").textContent === "Synced") sync(); else go("settings"); };
$("syncform").onsubmit = ev => {
  ev.preventDefault();
  const repo = $("repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return status("Sync off", "The repository should look like your-name/card-data.");
  conf = { repo, token: $("token").value.trim() }; store.set("sync", conf); sync();
};
$("disconnect").onclick = () => {
  conf = null; try { localStorage.removeItem("cards.sync"); } catch { }
  $("token").value = ""; notice(""); status("Sync off", "Disconnected. Your cards are still on this device.");
};

$("pct").onchange = () => { state.rules = { pct: Number($("pct").value), u: Date.now() }; commit(); };

/* ---------- backup ---------- */
function download(name, type, text) {
  const a = el("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
}
$("json").onclick = () => download("card-collection-backup.json", "application/json", tidy(state));
$("csv").onclick = () => {
  const cell = v => { v = String(v ?? ""); if (/^[=+\-@]/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
  const rows = mine().map(e => { const p = priceOf(e); return [games.find(g => g.id === e.g)?.name || e.g, e.n, e.no, e.s, e.v, e.c, isGraded(e) ? stateOf(e) : "", e.ce, e.q, e.paid, p, p == null ? "" : (p * e.q).toFixed(2), e.hi, e.lo]; });
  download("card-collection.csv", "text/csv", "\ufeff" + [["Game", "Name", "Number", "Set", "Printing", "Condition", "Grade", "Cert", "Quantity", "Paid each", "Price each", "Value", "Alert above", "Alert below"], ...rows].map(r => r.map(cell).join(",")).join("\r\n"));
};
$("restore").onclick = () => $("file").click();
$("file").onchange = async () => {
  try {
    const d = JSON.parse(await $("file").files[0].text());
    if (!d.entries || typeof d.entries !== "object") throw 0;
    const before = structuredClone(state.entries), now = Date.now();
    for (const [k, e] of Object.entries(d.entries)) if (!e.d) state.entries[k] = { ...e, u: now };
    state.history = { ...d.history, ...state.history };
    if (d.rules) state.rules = { ...d.rules, u: now };
    commit(); toast("Backup restored", before);
  } catch { notice("That file isn't a backup from this app."); }
  $("file").value = "";
};

/* ---------- pages: opening page, then #portfolio (charts) or #news, then #cards (collection) or #gallery (pictures only) ---------- */
const page = () => ({ "#portfolio": "welcome", "#cards": "cards", "#gallery": "gallery", "#news": "news" })[location.hash] || "open";
function showPage() {
  const now = page(), over = now !== "cards";
  for (const id of ["open", "welcome", "gallery", "news"]) $(id).hidden = id !== now;
  document.body.classList.toggle("over", over);
  document.querySelector("header").inert = document.querySelector("main").inert = over;
  if (over) $(now).scrollTop = 0; else scrollTo(0, 0);
  for (const id of ["edit", "viewer"]) if ($(id).open) $(id).close();
  drawChart(); drawWelcomeChart(); drawGallery(); drawNews();
}
addEventListener("hashchange", showPage);

/* ---------- falling code ---------- */
for (const cv of document.querySelectorAll(".rain")) {
  const cx = cv.getContext("2d"), cell = 16, still = matchMedia("(prefers-reduced-motion: reduce)");
  const glyphs = "アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789$#+";
  let drops = [], w = 0, h = 0;
  const size = () => {
    if (cv.clientWidth === w && cv.clientHeight === h) return;
    w = cv.width = cv.clientWidth; h = cv.height = cv.clientHeight;
    drops = Array.from({ length: Math.ceil(w / cell) }, (_, i) => drops[i] ?? Math.floor(Math.random() * h / cell));
    if (still.matches) for (let n = 0; n < 40; n++) step();
  };
  const step = () => {
    cx.fillStyle = "#00000026"; cx.fillRect(0, 0, w, h);
    cx.font = `${cell - 2}px monospace`; cx.fillStyle = "#00ff5a";
    drops.forEach((y, i) => {
      cx.fillText(glyphs[Math.floor(Math.random() * glyphs.length)], i * cell, y * cell);
      drops[i] = y * cell > h && Math.random() > .96 ? 0 : y + 1;
    });
  };
  new ResizeObserver(size).observe(cv);
  setInterval(() => { if (!document.hidden && !still.matches && (cv.closest("section")?.id || "cards") === page()) step(); }, 90);
}

/* ---------- start ---------- */
document.querySelectorAll("nav button").forEach(b => b.onclick = () => go(b.dataset.view));
for (const b of $("range").children) b.onclick = () => { range = b.textContent; store.set("range", range); drawWelcomeChart(); };
let typing;
$("filter").oninput = () => { shown.mine = PAGE; drawMine(); };
$("game").onchange = $("kind").onchange = $("sort").onchange = () => { shown.mine = PAGE; drawMine(); };
$("find").oninput = $("findgame").onchange = () => { clearTimeout(typing); typing = setTimeout(() => { shown.find = PAGE; drawFind(); }, 150); };
$("more1").onclick = () => { shown.mine += PAGE; drawMine(); };
$("more2").onclick = () => { shown.find += PAGE; drawFind(); };
addEventListener("resize", () => { drawChart(); drawWelcomeChart(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) { sync(); refresh(); } });
if (conf) { $("repo").value = conf.repo; $("token").value = conf.token; }
showPage();
draw();
loadCatalog().then(() => { recordValue(); store.set("state", state); draw(); sync(); loadReleases(); });
navigator.serviceWorker?.register("sw.js").catch(() => { });
