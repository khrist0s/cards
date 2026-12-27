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
const priceOf = e => cardOf(e)?.prices[e.v]?.[0] ?? null;
const beforeOf = e => cardOf(e)?.prices[e.v]?.[1] ?? null;
const endsOf = e => { const p = cardOf(e)?.prices[e.v]; return p?.[2] != null ? { hi: p[2], lo: p[3] } : null; };
const moveOf = e => { const p = priceOf(e), b = beforeOf(e); return p == null || b == null ? 0 : p - b; };
const kindOf = e => e.c === "Sealed" ? "sealed" : "card";
const wasMove = e => { const p = priceOf(e), b = beforeOf(e), pct = state.rules?.pct; return pct && p != null && b && Math.abs(p - b) >= 1 && Math.abs(p - b) / b * 100 >= pct; };
function alertsOf(e) { // keep in step with check_alerts.py
  const p = priceOf(e), out = [];
  if (p == null) return out;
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
  const kinds = { card: { n: 0, worth: 0 }, sealed: { n: 0, worth: 0 } };
  for (const e of all) {
    const p = priceOf(e), kind = kinds[kindOf(e)]; kind.n += e.q;
    if (p == null) { none += e.q; continue; }
    total += p * e.q; kind.worth += p * e.q; move += moveOf(e) * e.q;
    if (e.paid != null) { paid += e.paid * e.q; paidWorth += p * e.q; }
  }
  $("total").textContent = loaded ? money(total) : "…";
  const both = loaded && kinds.card.n && kinds.sealed.n, worth = k => both ? ` (${money(k.worth)})` : "";
  const bits = [], moves = [];
  if (kinds.card.n || !kinds.sealed.n) bits.push(`${kinds.card.n} card${kinds.card.n === 1 ? "" : "s"}${worth(kinds.card)}`);
  if (kinds.sealed.n) bits.push(`${kinds.sealed.n} sealed${worth(kinds.sealed)}`);
  if (loaded) {
    if (Math.abs(move) >= .005) moves.push([move, `${signed(move)} since the last update`]);
    if (paid) moves.push([paidWorth - paid, Math.abs(paidWorth - paid) < .005 ? "Even with what you paid" : `${signed(paidWorth - paid)} vs. what you paid`]);
    if (none) bits.push(`${none} without a price`);
  }
  $("sub").replaceChildren(el("span", "", bits.join(" · ")), ...moves.map(([n, text]) => el("span", Math.abs(n) < .005 ? "" : n < 0 ? "down" : "up", text)));
  drawChart();
  drawWelcomeChart();
}
// The one graph used everywhere: green above the base line, red below it. points: [[day, dollars]]
// base: {at: dollars, text}. slide(i) reports the day being pointed at, or null when it ends.
let plots = 0;
function plot(svg, points, base, slide) {
  const w = svg.clientWidth, H = svg.clientHeight, id = svg.dataset.plot ??= ++plots;
  const v = points.map(p => p[1]), t = points.map(p => Date.parse(p[0])), end = v.length - 1;
  const top = 24, bottom = H - 42, lo = Math.min(...v, base.at), hi = Math.max(...v, base.at);
  const x = i => 4 + (t[i] - t[0]) / (t[end] - t[0]) * (w - 14), y = n => hi === lo ? (top + bottom) / 2 : bottom - (n - lo) / (hi - lo) * (bottom - top);
  const by = y(base.at), tone = n => n < base.at - .005 ? "down" : "up";
  const line = v.map((n, i) => { // rounded steps that never swing past the real prices
    if (!i) return `M${x(0)} ${y(n)}`;
    const mid = (x(i - 1) + x(i)) / 2; return `C${mid} ${y(v[i - 1])} ${mid} ${y(n)} ${x(i)} ${y(n)}`;
  }).join("");
  const zone = (name, from, to, far) => {
    const g = make("g", { class: name, "clip-path": `url(#c${id}${name})` }), clip = make("clipPath", { id: `c${id}${name}` });
    clip.append(make("rect", { x: -12, y: from, width: w + 24, height: Math.max(0, to - from) }));
    const fade = make("linearGradient", { id: `g${id}${name}`, gradientUnits: "userSpaceOnUse", x1: 0, x2: 0, y1: far, y2: by === far ? by + 1 : by });
    fade.append(make("stop", { offset: 0, "stop-color": "currentColor", "stop-opacity": .5 }), make("stop", { offset: 1, "stop-color": "currentColor", "stop-opacity": .03 }));
    g.append(fade, make("path", { d: `${line}V${by}H${x(0)}Z`, fill: `url(#g${id}${name})` }), make("path", { class: "line", d: line }));
    return [clip, g];
  };
  const at = n => Math.max(...v) === Math.min(...v) ? -1 : v.indexOf(n), marks = [], boxes = [];
  for (const [i, word, dy] of [[at(Math.max(...v)), "High", -12], [at(Math.min(...v)), "Low", 21]]) {
    if (i < 0) continue;
    const text = `${word} ${money(v[i])}`, half = text.length * 3.8, cx = Math.min(w - half, Math.max(half, x(i))), cy = y(v[i]) + dy;
    boxes.push([cx - half, cy - 12, cx + half, cy + 3]);
    marks.push(make("circle", { class: "peak", cx: x(i), cy: y(v[i]), r: 3 }), make("text", { x: cx, y: cy, "text-anchor": "middle" }, text));
  }
  // put the base line's label wherever it covers the least
  const long = base.text.length * 7, spots = [[0, by - 6], [0, by + 15], [w - long, by - 6], [w - long, by + 15]].map(([a, b]) => {
    const hit = boxes.some(q => a < q[2] + 4 && a + long > q[0] - 4 && b - 12 < q[3] && b + 3 > q[1]) ? 1e3 : 0;
    return [hit + (b > H - 20 || b < 10 ? 1e3 : 0) + v.filter((n, i) => x(i) > a - 4 && x(i) < a + long + 4 && y(n) > b - 14 && y(n) < b + 5).length, a, b];
  }), [, lx, ly] = spots.reduce((m, q) => q[0] < m[0] ? q : m);
  const mark = make("path", { class: "at" }), dot = make("circle", { r: 4.5, class: "dot" }), ring = make("circle", { r: 8, class: "ring" });
  const put = i => { for (const c of [dot, ring]) { c.setAttribute("cx", x(i)); c.setAttribute("cy", y(v[i])); } ring.setAttribute("class", `ring ${tone(v[i])}`); };
  const middle = new Date((t[0] + t[end]) / 2).toISOString().slice(0, 10), axis = (a, anchor, text) => make("text", { class: "axis", x: a, y: H - 3, "text-anchor": anchor }, text);
  svg.replaceChildren(...zone("up", -12, by, y(hi)), ...zone("down", by, H, y(lo)), make("path", { class: "base", d: `M0 ${by}H${w}` }), mark, ...marks,
    make("text", { x: lx, y: ly }, base.text), ring, dot, axis(0, "start", day(points[0][0], "numeric")), axis(w, "end", day(points[end][0])));
  if (w > 260) svg.append(axis(w / 2 + 12, "middle", day(middle)));
  const rest = () => { put(end); mark.setAttribute("d", ""); slide(null); };
  svg.onpointermove = svg.onpointerdown = ev => { // slide along the graph to read any day
    const from = ev.clientX - svg.getBoundingClientRect().left, i = t.reduce((best, _, n) => Math.abs(x(n) - from) < Math.abs(x(best) - from) ? n : best, 0);
    put(i); mark.setAttribute("d", `M${x(i)} 8V${H - 18}`); slide(i);
  };
  svg.onpointerleave = svg.onpointercancel = rest;
  rest();
}
const baseLine = (paid, first) => paid == null ? { at: first, text: "Start" } : { at: paid, text: `Bought in @ ${money(paid)}` };
const overTime = (change, first, words) => Math.abs(change) < .005 ? `No change over the ${words}` : `${signed(change)}${first ? ` (${Math.round(Math.abs(change) / first * 100)}%)` : ""} over the ${words}`;
let chartTurn = 0;
async function drawChart() { // everything owned, over the past year
  const turn = ++chartTurn, box = $("chartbox"), items = loaded ? mine().filter(e => e.q && priceOf(e) != null) : [];
  if (page() !== "cards" || view !== "collection" || !items.length) { box.hidden = true; return; }
  let past;
  try { past = await pastWorth(items, "1Y"); } catch { if (turn === chartTurn) box.hidden = true; return; }
  if (turn !== chartTurn) return;
  const { points } = past; box.hidden = points.length < 2;
  if (box.hidden) return;
  const first = points[0][1], change = points.at(-1)[1] - first, paid = items.some(e => e.paid == null) ? null : items.reduce((n, e) => n + e.paid * e.q, 0);
  plot($("chart"), points, baseLine(paid, first), i => {
    $("chartsay").className = i != null || Math.abs(change) < .005 ? "" : change < 0 ? "down" : "up";
    $("chartsay").textContent = i == null ? overTime(change, first, RANGES["1Y"][1]) : `${day(points[i][0], "numeric")}: ${money(points[i][1])}`;
  });
}
function boughtAndNow(game, kind) { // only what has both a price paid and a market price, so the two can be compared
  const r = { paid: 0, worth: 0, n: 0, skipped: 0, unpaid: 0, all: 0 };
  for (const e of mine()) {
    if (!e.q || e.g !== game || kindOf(e) !== kind) continue;
    const p = priceOf(e); r.all += (p ?? 0) * e.q;
    if (e.paid == null) r.unpaid += e.q;
    if (e.paid == null || p == null) { r.skipped += e.q; continue; }
    r.n += e.q; r.paid += e.paid * e.q; r.worth += p * e.q;
  }
  return r;
}
const chartKeys = () => [...games].reverse().flatMap(g => [["sealed", "sealed"], ["card", "single cards"]].map(([kind, label]) => ({ game: g.id, kind, title: `${g.name} ${label}` })));
function drawStats() {
  if (!loaded) return;
  let change = 0, was = 0, worth = 0, invested = 0, paidFor = 0, count = 0, a = 0, b = 0;
  for (const e of mine()) {
    const p = priceOf(e), old = beforeOf(e); count += e.q;
    if (p != null) { worth += p * e.q; if (old != null) { change += (p - old) * e.q; was += old * e.q; } }
    if (e.paid != null) { invested += e.paid * e.q; paidFor += e.q; if (p != null) { a += e.paid * e.q; b += p * e.q; } }
  }
  const pl = n => Math.abs(n) < .005 ? money(0) : signed(n), pct = (n, of) => `${Math.abs(n / of * 100).toFixed(2)}%`;
  const tone = (id, n, base) => { $(id).className = `${base} ${n < -.005 ? "down" : n > .005 ? "up" : ""}`; };
  $("wday").textContent = pl(change); tone("wday", change, "");
  $("wdaypct").textContent = was ? `${pct(change, was)} since the last update` : "Starts with the next price update";
  const at = pricedAt();
  $("wtime").textContent = at ? `Updated ${new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  $("wpaid").textContent = money(invested);
  $("wpaidnote").textContent = paidFor < count ? `${paidFor} of ${count} items have a price paid` : "";
  $("wtotal").textContent = money(worth);
  $("wall").textContent = a ? `${pl(b - a)} (${pct(b - a, a)}) overall` : ""; tone("wall", b - a, "small");
}
const RANGES = { "1Y": [366, "past year"], "6M": [183, "past 6 months"], "3M": [92, "past 3 months"], "1M": [31, "past month"] };
let range = store.get("range", "1Y");
if (!RANGES[range]) range = "1Y";
const loadPast = e => { // the small history file that holds this item
  const file = `data/history/${e.g}-${e.p % 100}.json`;
  return pastFiles[file] ??= fetch(file, { cache: "no-cache" }).then(r => { if (!r.ok) throw r.status; return r.json(); }).catch(x => { delete pastFiles[file]; throw x; });
};
// What the items owned now were worth on each day: {points: [[day, dollars]], held: items with no price yet when the graph starts}
async function pastWorth(items, span = range) {
  const files = await Promise.all(items.map(loadPast)), sums = {};
  const today = priced.slice(0, 10), start = new Date(Date.parse(today) - RANGES[span][0] * 864e5).toISOString().slice(0, 10);
  const days = files[0].dates.filter(d => d >= start && d <= today);
  let held = 0;
  items.forEach((e, i) => {
    const row = files[i].items[`${e.p}|${e.v}`]?.[1] ?? [], price = Object.fromEntries(files[i].dates.map((d, n) => [d, row[n]]).filter(p => p[1] != null));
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
  if (holder.children.length !== list.length) holder.replaceChildren(...list.map(c => {
    const box = el("section"), svg = make("svg", { class: "plot", role: "img", "aria-label": `${c.title}, value over time` });
    box.append(el("h2", "", c.title), el("p", "now"), el("p", "gain"), svg, el("p", "span"), el("p", "move"), el("p", "note")); return box;
  }));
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
  if (!items.length) { ends.replaceChildren(); move.textContent = ""; note.textContent = "Nothing here yet."; return; }
  if (!svg.clientWidth) return;
  let past;
  try { past = await pastWorth(items); } catch { if (box.turn === turn) note.textContent = "The price history couldn't be loaded. Check your connection."; return; }
  if (box.turn !== turn) return;
  const { points, held } = past, paid = r.n && !r.skipped ? r.paid : null; // the bought-in line only fits when every item has a price paid
  const notes = [];
  if (paid == null) notes.push(`Green is above the starting value, red is below.${r.unpaid ? ` Add what you paid for ${r.unpaid} more to compare with that instead.` : ""}`);
  if (held) notes.push(`${held} ${held === 1 ? "item is" : "items are"} newer than this graph, so ${held === 1 ? "it counts" : "they count"} at the first known price until release.`);
  note.textContent = notes.join(" ");
  if (points.length < 2) { svg.replaceChildren(); ends.replaceChildren(); move.textContent = "Not enough price history yet."; return; }
  const first = points[0][1], last = points.at(-1)[1], change = last - first;
  plot(svg, points, baseLine(paid, first), i => ends.replaceChildren(...(i == null ? [`Started at ${money(first)}`, `Market price ${money(last)}`] : [day(points[i][0], "numeric"), money(points[i][1])]).map(text => el("span", "", text))));
  move.className = "move " + (change < -.005 ? "down" : change > .005 ? "up" : "");
  move.textContent = overTime(change, first, RANGES[range][1]);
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
function drawMine() {
  drawAlerts();
  const q = $("filter").value.trim(), g = $("game").value, k = $("kind").value, all = mine();
  const list = all.filter(e => (!g || e.g === g) && (!k || kindOf(e) === k) && matches(`${e.n} ${e.no} ${e.s} ${e.v} ${e.c}`.toLowerCase(), q));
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
    return tile(e.p, e.n, [[e.s, e.no].filter(Boolean).join(" · "), `${e.v}, ${e.c}`, e.q > 1 && `${e.q} copies${p == null ? "" : `, ${money(p)} each`}`, !e.q && "Watching",
      endsOf(e) && `High ${money(endsOf(e).hi)} · Low ${money(endsOf(e).lo)}`,
      (e.hi != null || e.lo != null) && `Alert at ${[e.hi, e.lo].filter(x => x != null).map(money).join(" or ")}`],
      p == null ? (loaded ? "No price" : "…") : money(p * (e.q || 1)), Math.round(moveOf(e) * (e.q || 1) * 100) / 100, () => openEdit(e, e.id));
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
const worthNow = e => priceOf(e) == null ? "No price" : money(priceOf(e));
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
    b.append(img, el("b", "", e.n), el("span", "", worthNow(e) + (e.q > 1 ? ` × ${e.q}` : ""))); return b;
  }));
  if (!gshown.length) $("gitems").replaceChildren(el("p", "", loaded ? "Nothing here yet." : "Loading…"));
}
function drawViewer() {
  const e = gshown[gat];
  photo($("vimg"), e.p, "_in_1000x1000"); $("vname").textContent = e.n; $("vprice").textContent = worthNow(e);
  $("vmore").textContent = [e.s, e.no, e.c, e.q > 1 && `${e.q} copies`].filter(Boolean).join(" · ");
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
  $("about").textContent = `These are TCGplayer market prices, copied once a day by TCGCSV${priced ? ` and last updated ${day(priced.slice(0, 10), "numeric")}` : ""}. They don't change with the condition or grade you choose.`;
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
const keyOf = e => [e.g, e.p, e.v, e.c].join("|");
function openEdit(e, id = null) {
  editing = { e, id };
  const c = cardOf(e), prints = [...new Set([e.v, ...Object.keys(c?.prices || {})])];
  $("eimg").src = picture(e.p); $("ename").textContent = e.n;
  $("eset").textContent = [e.s, e.no].filter(Boolean).join(" · ");
  $("elink").href = `https://www.tcgplayer.com/product/${Number(e.p)}`;
  $("eprint").replaceChildren(...prints.map(p => new Option(p, p))); $("eprint").value = e.v;
  $("econd").value = e.c; $("eqty").value = e.q; $("epaid").value = e.paid ?? ""; $("ehi").value = e.hi ?? ""; $("elo").value = e.lo ?? "";
  $("edel").hidden = !id; $("esave").textContent = id ? "Save" : e.q ? "Add to inventory" : "Watch this";
  editing.typed = typed(); $("eback").textContent = "← Back";
  $("edit").showModal(); editPrice();
}
function editPrice() {
  const p = priceOf({ ...editing.e, v: $("eprint").value });
  $("eprice").textContent = p == null ? "No market price" : `Market price ${money(p)}`;
  drawPast();
}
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
  const p = priceOf(e), at = p == null || hi === lo ? null : Math.round((p * 100 - lo) / (hi - lo) * 100);
  const about = `Since ${full(pts[0][0])}.` + (at == null ? "" : at >= 100 ? " It's at its high now." : at <= 0 ? " It's at its low now." : ` Now ${Math.round((1 - p * 100 / hi) * 100)}% below its high.`);
  $("enow").textContent = about;
  const svg = $("epast"); svg.toggleAttribute("hidden", pts.length < 2);
  if (pts.length < 2) return;
  const points = pts.map(q => [q[0], q[1] / 100]);
  plot(svg, points, baseLine(e.paid, points[0][1]), i => { $("enow").textContent = i == null ? about : `${full(points[i][0])}: ${money(points[i][1])}`; });
}
$("eprint").onchange = editPrice;
$("ecancel").onclick = () => $("edit").close();
const typed = () => [...$("editform").elements].filter(x => x.matches("input,select")).map(x => x.value).join("|");
$("eback").onclick = () => { // asks once before throwing away changes
  if (typed() === editing.typed || editing.asked) return $("edit").close();
  editing.asked = true; $("eback").textContent = "Leave without saving?";
};
$("editform").oninput = () => { editing.asked = false; $("eback").textContent = "← Back"; };
$("editform").onsubmit = ev => {
  ev.preventDefault();
  const { e, id } = editing, now = Date.now(), before = structuredClone(state.entries);
  const num = id => $(id).value === "" ? null : Number($(id).value), paid = num("epaid");
  const next = { g: e.g, p: e.p, n: e.n, no: e.no, s: e.s, v: $("eprint").value, c: $("econd").value, q: Number($("eqty").value), paid, hi: num("ehi"), lo: num("elo"), a: e.a || now, u: now };
  const key = keyOf(next), same = state.entries[key];
  if (key !== id && same && !same.d) { // already have this exact card: combine
    if (same.paid != null && paid != null && same.q + next.q) next.paid = Math.round((same.paid * same.q + paid * next.q) / (same.q + next.q) * 100) / 100;
    else next.paid = same.paid ?? paid;
    next.q += same.q; next.a = same.a; next.hi ??= same.hi ?? null; next.lo ??= same.lo ?? null;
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
function status(short, long = "") { $("sync").textContent = short; $("sync").className = `plain ${{ Synced: "ok", "Sync problem": "bad" }[short] || ""}`; $("syncmsg").textContent = long; }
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
  const rows = mine().map(e => { const p = priceOf(e); return [games.find(g => g.id === e.g)?.name || e.g, e.n, e.no, e.s, e.v, e.c, e.q, e.paid, p, p == null ? "" : (p * e.q).toFixed(2), e.hi, e.lo]; });
  download("card-collection.csv", "text/csv", "\ufeff" + [["Game", "Name", "Number", "Set", "Printing", "Condition", "Quantity", "Paid each", "Market price", "Value", "Alert above", "Alert below"], ...rows].map(r => r.map(cell).join(",")).join("\r\n"));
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
  const words = now === "open" ? $("hello") : (over ? $(now) : document).querySelector(over ? ".title" : "header .title");
  decode(words);
}
addEventListener("hashchange", showPage);

/* ---------- falling code ---------- */
const glyphs = "アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789$#+", glyph = () => glyphs[Math.floor(Math.random() * glyphs.length)];
const still = matchMedia("(prefers-reduced-motion: reduce)");
function decode(e) { // the words start as code and settle letter by letter
  const text = e.dataset.text ??= e.textContent, start = Date.now();
  clearInterval(e.timer); e.textContent = text;
  if (still.matches) return;
  e.setAttribute("aria-label", text);
  const tick = () => {
    const done = Math.floor((Date.now() - start) / 80) - 2;
    e.textContent = [...text].map((c, i) => i < done || c === " " ? c : i < done + 5 ? glyph() : "\u00a0").join("");
    if (done >= text.length) { clearInterval(e.timer); e.textContent = text; }
  };
  tick(); e.timer = setInterval(tick, 45);
}
for (const cv of document.querySelectorAll(".rain")) {
  const cx = cv.getContext("2d"), cell = 16;
  let drops = [], heads = [], w = 0, h = 0;
  const size = () => {
    if (cv.clientWidth === w && cv.clientHeight === h) return;
    w = cv.width = cv.clientWidth; h = cv.height = cv.clientHeight;
    drops = Array.from({ length: Math.ceil(w / cell) }, (_, i) => drops[i] ?? Math.floor(Math.random() * h / cell));
    if (still.matches) for (let n = 0; n < 40; n++) step();
  };
  const step = () => {
    cx.fillStyle = "#00000026"; cx.fillRect(0, 0, w, h);
    cx.font = `${cell - 2}px monospace`;
    drops.forEach((y, i) => { // a white leading letter that turns green once the next one falls
      if (heads[i]) { cx.fillStyle = "#000"; cx.fillRect(i * cell, (y - 2) * cell + 3, cell, cell); cx.fillStyle = "#00f060"; cx.fillText(heads[i], i * cell, (y - 1) * cell); }
      heads[i] = glyph(); cx.fillStyle = "#e9fff1"; cx.fillText(heads[i], i * cell, y * cell);
      if (y * cell > h && Math.random() > .96) { drops[i] = 0; heads[i] = ""; } else drops[i] = y + 1;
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
document.addEventListener("touchstart", () => { }, { passive: true }); // lets buttons light up when tapped on iPhone
showPage();
draw();
loadCatalog().then(() => { recordValue(); store.set("state", state); draw(); sync(); loadReleases(); });
navigator.serviceWorker?.register("sw.js").catch(() => { });
