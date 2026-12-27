"""Emails you about price alerts, by opening an issue that mentions you.

Runs from the private card-data repository, so your collection stays private.
Each price alert is sent once, then again only if the price leaves and returns.
"""
import json, os, re, subprocess, sys, time, urllib.request

SITE, REPO, OWNER = os.environ["SITE_URL"].rstrip("/"), os.environ["REPO"], os.environ["OWNER"]
FOLDER = sys.argv[1]
SENT = os.path.join(FOLDER, "alerts-sent.json")
money = "${:,.2f}".format
plain = lambda s: re.sub(r"[\[\]<>@`*_|\\]", "", str(s))


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def site(name):
    with urllib.request.urlopen(f"{SITE}/data/{name}.json?{int(time.time())}", timeout=60) as r:
        return json.load(r)


def notify(title, body):
    data = {"title": title[:200], "body": f"@{OWNER}\n\n{body}\n\n[Open your collection]({SITE}/)", "assignees": [OWNER]}
    subprocess.run(["gh", "api", f"repos/{REPO}/issues", "--input", "-", "--silent"],
                   input=json.dumps(data), text=True, check=True)


def main():
    if os.environ.get("TEST") == "true":
        return notify("Test price alert", "Email alerts from your card collection are working.")
    state = load(os.path.join(FOLDER, "collection.json"), {"entries": {}})
    old = load(SENT, {"targets": [], "moves": ""})
    entries = {k: e for k, e in state["entries"].items() if not e.get("d") and e.get("c") != "Graded"}  # graded cards have your own value, not a market price
    pct = (state.get("rules") or {}).get("pct") or 0
    meta = site("meta")
    prices = {g: {c[0]: c[5] for c in site(g)["cards"]} for g in {e["g"] for e in entries.values()}
              if g in {x["id"] for x in meta["games"]}}
    met, lines = [], []
    for key, e in sorted(entries.items()):
        now, before = prices.get(e["g"], {}).get(e["p"], {}).get(e["v"], [None, None])[:2]
        if now is None:  # no price today: remember what was sent
            met += [t for t in old["targets"] if t.startswith(key + "|")]
            continue
        found = []
        for kind, hit, word in (("hi", lambda t: now >= t, "reached"), ("lo", lambda t: now <= t, "dropped to")):
            target = e.get(kind)
            if target is not None and hit(target):
                tag = f"{key}|{kind}|{target}"
                met.append(tag)
                if tag not in old["targets"]:
                    found.append(f"{word} your {money(target)} alert")
        if pct and before and meta["updated"] != old["moves"] and abs(now - before) >= 1 and abs(now - before) / before * 100 >= pct:
            found.append(f"{'up' if now > before else 'down'} {abs(now - before) / before * 100:.0f}% from {money(before)}")
        if found:
            lines.append((plain(e["n"]), now, f"- **{plain(e['n'])}** ({plain(e['s'])}, {plain(e['v'])}) is {money(now)}: {', '.join(found)}"))
    if lines:
        title = f"{lines[0][0]} is {money(lines[0][1])}" + (f", and {len(lines) - 1} more" if len(lines) > 1 else "")
        notify("Price alert: " + title, "\n".join(x[2] for x in lines[:100]))
    new = {"targets": met, "moves": meta["updated"]}
    if new != old:
        with open(SENT, "w", encoding="utf-8") as f:
            json.dump(new, f, ensure_ascii=False, indent=1)
    print(f"{len(lines)} new alerts")


if __name__ == "__main__":
    main()
