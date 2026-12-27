# My card collection

Pokémon and One Piece cards with daily TCGplayer market prices, on phone and desktop.

## 1. Put the app online
1. Create a free account at github.com, or sign in.
2. Click **+ > New repository**. Name it `cards`, choose **Public**, and create it. It holds only the app, never your collection.
3. Click **uploading an existing file**. Drag in every file from this folder, then click **Commit changes**.
4. Open **Settings > Pages**. Under **Source**, choose **GitHub Actions**.
5. Go back to **Code** and click **Add file > Create new file**. For the name, type exactly `.github/workflows/update.yml`. Paste in everything from `daily-update.txt`, then commit.
6. Open the **Actions** tab. When "Update prices" has a green check, your app is at `https://YOUR-NAME.github.io/cards/`. The first run takes several minutes.

## 2. Make a private place for your collection
1. Create another repository named `card-data`. Choose **Private**.
2. Click your photo, then **Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token**.
3. Set an expiration date. Under **Repository access**, choose **Only select repositories** and pick `card-data`.
4. Under **Permissions**, add **Contents** and set it to **Read and write**.
5. Generate the token and keep it in your password manager. Anyone who has it can read and change your collection, so don't share it.

## 3. Connect your devices
1. On your phone, open the app's address. On iPhone, use Safari and tap **Share > Add to Home Screen**. On Android, use Chrome and tap **menu > Add to Home screen**.
2. Open the app **from its new icon**, go to **Settings**, enter `YOUR-NAME/card-data` and the token, then tap **Connect**.
3. On your desktop, open the same address and connect the same way.

## Good to know
- Prices update once a day. They don't change with condition or grade.
- If you edit the same card on two devices at once, the latest edit wins.
- When the token expires, create a new one and connect again. Your cards stay put.
- To add another game, such as Japanese Pokémon, edit `GAMES` in `fetch_prices.py`.

Prices come from [TCGCSV](https://tcgcsv.com), a free community copy of TCGplayer's data.
