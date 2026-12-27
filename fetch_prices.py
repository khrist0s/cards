"""Builds data/*.json (cards + TCGplayer market prices) from tcgcsv.com.

Run by GitHub once a day. To add a game, add a line to GAMES:
  file name: (label in the app, the game's name on TCGplayer)
"""
import json, os, sys, time, urllib.error, urllib.request

GAMES = {
    "pokemon": ("Pokémon", "Pokemon"),
    "onepiece": ("One Piece", "One Piece Card Game"),
    # "pokemon-jp": ("Pokémon Japan", "Pokemon Japan"),
}

FEED = os.environ.get("FEED_URL", "https://tcgcsv.com").rstrip("/")
SITE = os.environ.get("SITE_URL", "").rstrip("/")  # the live app, for yesterday's prices
OUT = os.environ.get("OUT_DIR", "data")
PAUSE = 0.15


def get(url, tries=4):
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "MyCardCollection/1.0.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read().decode("utf-8-sig")
            time.sleep(PAUSE)
            return body
        except urllib.error.HTTPError as e:
            if e.code == 404 or n == tries - 1:
                raise
        except OSError:
            if n == tries - 1:
                raise
        time.sleep(5 * (n + 1))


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
    except (OSError, ValueError, KeyError):
        return None


def save(name, value):
    os.makedirs(OUT, exist_ok=True)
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


def main():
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
        categories = results("categories")
        data = {}
        for key, (_, wanted) in GAMES.items():
            data[key] = build(find_category(categories, wanted), old[1].get(key) if old else None)
            print(f"{key}: {len(data[key]['cards'])} products in {len(data[key]['sets'])} sets")
        meta = {"updated": updated, "games": games}
    for key, value in data.items():
        save(key, value)
    save("meta", meta)


if __name__ == "__main__":
    main()
