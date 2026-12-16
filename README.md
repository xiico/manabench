# ManaBench

ManaBench is a Vue and Express starter for building Magic: The Gathering decks with Scryfall card search. User accounts and deck lists are stored in MongoDB. It includes a manual playtest board for local and online games.

## Requirements

- Node.js 22 or newer
- MongoDB (local or hosted)

## Run locally

1. Install dependencies from the project root:

   ```sh
   npm install
   ```

2. Start MongoDB locally. In development, the server defaults to `mongodb://127.0.0.1:27017/manabench`; to use a different connection string, copy `.env.example` to `.env` and update `MONGODB_URI`. Local development uses a built-in JWT signing secret if `JWT_SECRET` is unset.
3. Start the API and Vue development server:

   ```sh
   npm run dev
   ```

   The Vue app runs on `http://localhost:5173` and proxies `/api` requests to the Express server on port 3000.

If startup reports an invalid MongoDB URI, check that `MONGODB_URI` is either unset (to use the local default) or starts with `mongodb://` or `mongodb+srv://`. Do not share a connection string containing credentials.

## Import a decklist

In the deck builder, select **Import** and paste one card per line in `card name, count` format, for example `Lightning Bolt, 4`. Matching Scryfall cards are added to a new draft deck; unmatched names are reported. Imports are limited to five requests per minute per IP address. Sign in and select **Save deck** to store the imported deck.

## Deploy to Heroku

1. Create a Heroku app and provision or connect a MongoDB database. Set `MONGODB_URI` in the app's Config Vars.
2. Set `JWT_SECRET` to a unique, random secret of at least 32 characters in Config Vars.
3. Set `NPM_CONFIG_PRODUCTION=false` in Config Vars so the client build dependencies are available during deployment.
4. Deploy this repository. Heroku runs the `heroku-postbuild` script to build the client, then uses the `Procfile` to run `npm start`; the root start script serves the built Vue app and API from one web process.
5. Node.js 22 is specified in `package.json`.

Accounts use a unique username and password. Passwords are hashed, and the browser keeps a signed-in token for up to seven days. There is no email verification or password recovery yet. Existing decks saved before accounts were added are claimed by the account when you sign in from the same browser profile; decks cannot be recovered if that browser's local data is gone.

## Local playtesting

From the deck builder, select **Playtest deck**. The local board starts with the deck in its library; draw or mill cards, shuffle, and move cards between zones by dragging them or using each card's actions. Use **Undo** and **Redo** to navigate the last 100 local game states. Both sides can choose from the local user's saved decks. After selecting an opponent, that player's saved decks are available for the simulated opponent too. Use **Add token** on your battlefield to search Scryfall tokens and create 1–20 copies. Tokens are removed when they leave the battlefield. Group cards by dragging one onto another or using the card actions; use **Ungroup** to separate them. Groups are visual only, and the board does not enforce game rules. Tap state, counters, face-down status, and displayed face are available only in the battlefield/combat areas. Changing zones clears these card attributes; moving between battlefield and combat areas preserves them. Life totals can be changed freely.

When a card is dropped on the central **Combat** circle, its side determines its role: cards from your side (including your hand) are marked as attacking, and cards from the opponent's side are marked as defending. The circle is the only drop target for entering combat. Combat cards appear larger, and cards dropped elsewhere on the battlefield stay at their chosen positions.

For a live game, sign in, open **Playtest deck**, and choose **Play online**. The host creates a room using one of their saved decks and shares the 8-character code. The other player signs in, opens any playtest, chooses **Play online**, enters the code, and selects one of their own saved decks. Before keeping their opening hand, each player can draw or mulligan and inspect cards, but other game actions are disabled. Tokens, card zones, life totals, counters, board actions, and the turn-flow tracker are synchronized live. After both players keep their opening hands, the tracker shows the turn, phase, and step. At priority steps, the active player passes priority to the opponent, who can pass or hold priority; taking a game action also holds priority. If the opponent does nothing for five seconds, the tracker auto-passes and advances. The active player alone can end the turn at cleanup. The active player can request to rewind up to 100 actions; the opponent must accept before the server restores the previous game state, and game actions pause while the request is pending. Priority is a lightweight handoff; the tracker does not simulate the stack or enforce game rules. Each player sees their own hand and library; the opponent sees only the hand and library counts. Recent opponents are saved to each account after a game starts. Live games and their bounded undo history are held in server memory only, so they end if the server restarts; they are not saved or restored. Keep the app on a single server instance while using in-memory rooms; multiple instances require a shared Socket.IO adapter.

Scryfall card data and images are served by the Scryfall API. See [Scryfall's API guidelines](https://scryfall.com/docs/api) and [card data usage notes](https://scryfall.com/docs/faqs/what-are-the-licenses-for-the-artwork-and-card-data).
