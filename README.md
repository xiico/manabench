# ManaBench

ManaBench is a Vue and Express starter for building Magic: The Gathering decks with Scryfall card search. User accounts and deck lists are stored in MongoDB. It includes a local-only, manual playtest board; online play and matchmaking are not included yet.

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

## Deploy to Heroku

1. Create a Heroku app and provision or connect a MongoDB database. Set `MONGODB_URI` in the app's Config Vars.
2. Set `JWT_SECRET` to a unique, random secret of at least 32 characters in Config Vars.
3. Set `NPM_CONFIG_PRODUCTION=false` in Config Vars so the client build dependencies are available during deployment.
4. Deploy this repository. Heroku runs the `heroku-postbuild` script to build the client, then uses the `Procfile` to run `npm start`; the root start script serves the built Vue app and API from one web process.
5. Node.js 22 is specified in `package.json`.

Accounts use a unique username and password. Passwords are hashed, and the browser keeps a signed-in token for up to seven days. There is no email verification or password recovery yet. Existing decks saved before accounts were added are claimed by the account when you sign in from the same browser profile; decks cannot be recovered if that browser's local data is gone.

## Local playtesting

From the deck builder, select **Playtest deck**. The local board starts with the deck in its library; draw or mill cards, shuffle, and move cards between zones by dragging them or using each card's actions. Both sides can choose from the local user's saved decks. After selecting an opponent, that player's saved decks are available for the simulated opponent too. Group cards by dragging one onto another or using the card actions; use **Ungroup** to separate them. Groups are visual only, and the board does not enforce game rules. For double-faced cards, choose which face to display from its actions. Life totals and per-card counters can be changed freely.

For a live game, sign in, open **Playtest deck**, and choose **Play online**. The host creates a room using one of their saved decks and shares the 8-character code. The other player signs in, opens any playtest, chooses **Play online**, enters the code, and selects one of their own saved decks. Card zones, life totals, counters, and board actions are synchronized live. Each player sees their own hand and library; the opponent sees only the hand and library counts. Recent opponents are saved to each account after a game starts. Live games are held in server memory only, so they end if the server restarts; they are not saved or restored. Keep the app on a single server instance while using in-memory rooms; multiple instances require a shared Socket.IO adapter.

Scryfall card data and images are served by the Scryfall API. See [Scryfall's API guidelines](https://scryfall.com/docs/api) and [card data usage notes](https://scryfall.com/docs/faqs/what-are-the-licenses-for-the-artwork-and-card-data).
