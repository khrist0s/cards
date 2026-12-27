"""Builds data/*.json (cards + TCGplayer market prices) from tcgcsv.com.

Run by GitHub once a day. To add a game, add a line to GAMES:
  file name: (label in the app, the game's name on TCGplayer)
"""
import datetime, gzip, json, os, shutil, subprocess, sys, tempfile, time, urllib.error, urllib.request

GAMES = {
    "pokemon": ("Pokémon", "Pokemon"),
    "onepiece": ("One Piece", "One Piece Card Game"),
    # "pokemon-jp": ("Pokémon Japan", "Pokemon Japan"),
}

FEED = os.environ.get("FEED_URL", "https://tcgcsv.com").rstrip("/")
SITE = os.environ.get("SITE_URL", "").rstrip("/")  # the live app, for yesterday's prices
OUT = os.environ.get("OUT_DIR", "data")
PAUSE = 0.15
WEEKS = 52  # how far back to fill in price history, one price a week
DAILY = 14  # recent days kept day by day; older ones are thinned to one a week
SHARDS = 100  # history is split into small files, so the app loads only the item you open


def fetch(url, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "MyCardCollection/1.0.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read()
            time.sleep(PAUSE)
            return body
        except urllib.error.HTTPError as e:
            if e.code == 404 or n == tries - 1:
                raise
        except OSError:
            if n == tries - 1:
                raise
        time.sleep(5 * (n + 1))


def get(url, tries=4):
    return fetch(url, tries).decode("utf-8-sig")


def results(path):
    return json.loads(get(f"{FEED}/tcgplayer/{path}"))["results"]


def previous():
    """What the live app serves now, or None on the first run."""
    if not SITE:
        return None
    try:
        # The query string avoids a cached copy
        stamp = int(time.time())
        meta = json.loads(get(f"{SITE}/data/meta.json?{stamp}", 2))
        return meta, {g["id"]: json.loads(get(f"{SITE}/data/{g['id']}.json?{stamp}", 2)) for g in meta["games"]}
    except urllib.error.HTTPError as e:
        if e.code == 404:  # first run
            return None
        raise  # a passing fault: stop and keep the live app, rather than lose yesterday's prices
    except (ValueError, KeyError):
        return None


def save(name, value):
    os.makedirs(os.path.dirname(os.path.join(OUT, name)), exist_ok=True)
    with open(os.path.join(OUT, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False, separators=(",", ":"))


def find_category(categories, wanted):
    names = lambda c: {str(c.get("name", "")).lower(), str(c.get("displayName", "")).lower()}
    for c in categories:
        if wanted.lower() in names(c):
            return c["categoryId"]
    for c in categories:
        if any(wanted.lower() in n for n in names(c)):
            return c["categoryId"]
    sys.exit(f"TCGplayer has no game called {wanted!r}. Check GAMES in fetch_prices.py.")


def build(category, old):
    was = {c[0]: c[5] for c in old["cards"]} if old else {}
    groups = sorted(results(f"{category}/groups"), key=lambda g: g.get("publishedOn") or "", reverse=True)
    sets, cards = [], []
    for g in groups:
        try:
            products = results(f"{category}/{g['groupId']}/products")
            prices = results(f"{category}/{g['groupId']}/prices")
        except urllib.error.HTTPError as e:
            if e.code == 404:  # an announced set with nothing in it yet
                continue
            raise
        by_id = {}
        for p in prices:
            market = p.get("marketPrice")
            before = was.get(p["productId"], {}).get(p["subTypeName"], [None])[0]
            by_id.setdefault(p["productId"], {})[p["subTypeName"]] = [market, before]
        for p in products:
            extra = {x["name"]: x["value"] for x in p.get("extendedData") or []}
            cards.append([p["productId"], p["name"], extra.get("Number", ""), extra.get("Rarity", ""),
                          len(sets), by_id.get(p["productId"], {})])
        sets.append(g["name"])
    if not cards:
        sys.exit("The price feed returned no cards, so the live app was left as it is.")
    return {"sets": sets, "cards": cards}


# ---------- price history ----------
# {"dates": [...], "tried": [...], "rows": {game: {"id|printing": [cents, one per date]}},
#  "ends": {game: {"id|printing": [highest, its date, lowest, its date]}}}

def load_history():
    empty = {"dates": [], "tried": [], "rows": {g: {} for g in GAMES}, "ends": {g: {} for g in GAMES}}
    if not SITE:
        return empty
    try:
        h = json.loads(gzip.decompress(fetch(f"{SITE}/data/history.json.gz?{int(time.time())}")))
    except urllib.error.HTTPError as e:
        if e.code == 404:  # first run
            return empty
        raise  # anything else: stop, rather than lose the history or download it all again
    for g in GAMES:
        h["rows"].setdefault(g, {})
        h["ends"].setdefault(g, {})
    return h


def add_day(h, date, prices):
    """prices: {game: {key: cents}}"""
    if date in h["dates"]:
        at = h["dates"].index(date)
    else:
        at = sum(d < date for d in h["dates"])
        h["dates"].insert(at, date)
        for rows in h["rows"].values():
            for row in rows.values():
                row.insert(at, None)
    for g, items in prices.items():
        rows, ends = h["rows"][g], h["ends"][g]
        for key, cents in items.items():
            if key not in rows:
                rows[key] = [None] * len(h["dates"])
            rows[key][at] = cents
            e = ends.setdefault(key, [cents, date, cents, date])
            if cents > e[0]:
                e[0], e[1] = cents, date
            if cents < e[2]:
                e[2], e[3] = cents, date


def thin(h, today):
    recent = str(datetime.date.fromisoformat(today) - datetime.timedelta(days=DAILY))
    weeks, keep = set(), []
    for i, d in enumerate(h["dates"]):
        week = datetime.date.fromisoformat(d).isocalendar()[:2]
        if d >= recent or week not in weeks:
            keep.append(i)
        weeks.add(week)
    if len(keep) < len(h["dates"]):
        h["dates"] = [h["dates"][i] for i in keep]
        for rows in h["rows"].values():
            for key, row in rows.items():
                rows[key] = [row[i] for i in keep]


def backfill(h, today, categories):
    """Each past day is downloaded once, ever, and remembered in "tried"."""
    seven = shutil.which("7z") or shutil.which("7zz") or shutil.which("7za")
    if not seven:
        return print("No 7z here, so past prices were skipped.")
    stop = time.time() + 15 * 60
    start, failed = datetime.date.fromisoformat(today), 0
    for n in range(1, WEEKS + 1):
        date = str(start - datetime.timedelta(weeks=n))
        if len(h["tried"]) >= WEEKS or time.time() > stop or failed == 3:  # after 3 failures in a row, wait for the next run
            break
        if date in h["tried"]:
            continue
        h["tried"].append(date)
        with tempfile.TemporaryDirectory() as tmp:
            try:
                file = os.path.join(tmp, "prices.7z")
                with open(file, "wb") as f:
                    f.write(fetch(f"{FEED}/archive/tcgplayer/prices-{date}.ppmd.7z", 2))
                subprocess.run([seven, "x", "-y", f"-o{tmp}", file] + [f"{date}/{c}" for c in categories.values()],
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
                day = {}
                for g, c in categories.items():
                    day[g] = {}
                    for folder, _, files in os.walk(os.path.join(tmp, date, str(c))):
                        if "prices" in files:
                            with open(os.path.join(folder, "prices"), encoding="utf-8-sig") as f:
                                for p in json.load(f)["results"]:
                                    if p.get("marketPrice") is not None:
                                        day[g][f"{p['productId']}|{p['subTypeName']}"] = round(p["marketPrice"] * 100)
                add_day(h, date, day)
                failed = 0
                print(f"history {date}: {sum(map(len, day.values()))} prices")
            except (OSError, ValueError, KeyError, subprocess.SubprocessError) as e:
                failed += 1
                print(f"history {date} skipped: {e}")
        time.sleep(1)


def update_history(data, updated, categories):
    today = updated[:10]
    h = load_history()
    if len(h["tried"]) < WEEKS:
        backfill(h, today, categories or category_ids())
    add_day(h, today, {g: {f"{c[0]}|{v}": round(p[0] * 100) for c in d["cards"] for v, p in c[5].items() if p[0] is not None}
                       for g, d in data.items()})
    thin(h, today)
    for g, d in data.items():
        shards = [{} for _ in range(SHARDS)]
        for c in d["cards"]:
            for v, p in c[5].items():
                key = f"{c[0]}|{v}"
                e = h["ends"][g].get(key)
                p[2:] = [e[0] / 100, e[2] / 100] if e else [None, None]
                if e:
                    shards[c[0] % SHARDS][key] = [e, h["rows"][g][key]]
        for n, items in enumerate(shards):
            save(f"history/{g}-{n}", {"dates": h["dates"], "items": items})
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "history.json.gz"), "wb") as f:
        f.write(gzip.compress(json.dumps(h, separators=(",", ":")).encode(), 6))


# ---------- upcoming releases ----------
def upcoming(categories):
    """releases.json (kept by hand, has the Japanese dates) plus any other future sets the price feed lists."""
    today = datetime.date.today()
    last = str(today + datetime.timedelta(days=400))
    plain = lambda s: "".join(ch for ch in s.lower() if ch.isalnum())
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "releases.json"), encoding="utf-8") as f:
        found = [dict(r) for r in json.load(f) if r["game"] in GAMES]
    try:
        for game, category in (categories or category_ids()).items():
            for g in results(f"{category}/groups"):
                date, name = str(g.get("publishedOn") or "")[:10], plain(g["name"])
                known = [r for r in found if r["game"] == game and (plain(r["name"]) in name or r.get("code") and plain(r["code"]) in name)]
                if known:
                    known[0].setdefault("sets", []).append(g["name"])  # where its preorder prices are
                elif len(date) == 10 and str(today) < date <= last:
                    found.append({"game": game, "code": "", "name": g["name"], "english": date, "sets": [g["name"]], "listed": True})
    except (OSError, ValueError, KeyError) as e:
        print(f"Upcoming sets came from releases.json only: {e}")
    return sorted((r for r in found if r["english"] >= str(today)), key=lambda r: r["english"])


def category_ids():
    listed = results("categories")
    return {key: find_category(listed, wanted) for key, (_, wanted) in GAMES.items()}


def main():
    categories = None
    old = previous()
    games = [{"id": k, "name": v[0]} for k, v in GAMES.items()]
    try:
        updated = get(f"{FEED}/last-updated.txt").strip()
    except OSError:
        if not old:
            raise
        updated = old[0]["updated"]  # feed is down: keep the prices we have
    if old and old[0]["updated"] == updated and old[0]["games"] == games:
        print("Prices are already up to date.")
        meta, data = old
    else:
        categories = category_ids()
        data = {}
        for key in GAMES:
            data[key] = build(categories[key], old[1].get(key) if old else None)
            print(f"{key}: {len(data[key]['cards'])} products in {len(data[key]['sets'])} sets")
        meta = {"updated": updated, "games": games}
    update_history(data, updated, categories)
    save("upcoming", upcoming(categories))
    for key, value in data.items():
        save(key, value)
    save("meta", meta)


if __name__ == "__main__":
    main()
