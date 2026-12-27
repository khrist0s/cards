# Card portfolio

Pokémon and One Piece cards and sealed products, with daily TCGplayer market prices, on phone and desktop.

The app opens on a welcome page that leads to News, with upcoming releases, and to the Portfolio page with the charts. From there, Inventory is for adding and editing items, and Gallery is for viewing them.

## How it fits together
- **This repository (public)** holds the app. It never holds the collection.
- **`card-data` (private)** holds the collection in `collection.json`, and sends the email alerts.
- Each device connects once under **Settings**, with a GitHub token that can read and write `card-data` only.

| File | What it does |
|---|---|
| `index.html`, `style.css`, `app.js` | The app |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Home screen icon, and opening without a connection |
| `fetch_prices.py` | Gets prices and price history once a day |
| `releases.json` | Upcoming sets and their English and Japanese dates, kept by hand |
| `check_alerts.py` | Sends alerts; run from `card-data` twice a day |
| `.github/workflows/update.yml` | Runs the daily price update and publishes the app |

## Good to know
- Prices update once a day. They don't change with condition.
- Market prices are for ungraded cards, so graded cards use the value entered for each one.
- An item counts as sealed when its condition is set to Sealed.
- If the same card is edited on two devices at once, the latest edit wins.
- When the token expires, create a new one and connect again under Settings.
- To add another game, such as Japanese Pokémon, edit `GAMES` in `fetch_prices.py`.
- To add an upcoming set, copy a line in `releases.json` and change it. Dates are year-month-day, and sets disappear by themselves after release.
- If prices stop updating, open the **Actions** tab and run **Update prices**.

Prices come from [TCGCSV](https://tcgcsv.com), a free community copy of TCGplayer's data.
