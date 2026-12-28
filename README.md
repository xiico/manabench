# ManaBench

ManaBench is a Vue and Express starter for building Magic: The Gathering decks with Scryfall card search. User accounts, deck lists, shared card metadata, and cached AI rules explanations are stored in MongoDB; deck entries reference cards by Scryfall ID and keep deck-specific quantities and commander flags. It includes a manual playtest board for local and online games.

## Requirements

- Node.js 22 or newer
- MongoDB (local or hosted)

## Run locally

1. Install dependencies from the project root:

   ```sh
   npm install
   ```

2. Start MongoDB locally. In development, the server defaults to `mongodb://127.0.0.1:27017/manabench`; to use a different connection string, copy `.env.example` to `.env` and update `MONGODB_URI`. Set `OPENAI_API_KEY` and `OPENAI_MODEL` in the server's `.env` to enable AI card explanations; the key stays on the server and is never sent to the browser. Local development uses a built-in JWT signing secret if `JWT_SECRET` is unset.
3. Start the API and Vue development server:

   ```sh
   npm run dev
   ```

   The Vue app runs on `http://localhost:5173` and proxies `/api` requests to the Express server on port 3000.

If startup reports an invalid MongoDB URI, check that `MONGODB_URI` is either unset (to use the local default) or starts with `mongodb://` or `mongodb+srv://`. Do not share a connection string containing credentials.

## Import a decklist

In the deck builder, select **Import** and paste one card per line in either `card name, count` format (for example `Lightning Bolt, 4`) or `count card name` format (for example `4 Lightning Bolt`). The format is detected automatically; unsupported formats are reported. Matching Scryfall cards are added to a new draft deck; unmatched names are reported. Imports are limited to five requests per minute per IP address. Sign in and select **Save deck** to store the imported deck.

## Deploy to Heroku

1. Create a Heroku app and provision or connect a MongoDB database. Set `MONGODB_URI` in the app's Config Vars. To enable card explanations, also set `OPENAI_API_KEY` and `OPENAI_MODEL` there.
2. Set `JWT_SECRET` to a unique, random secret of at least 32 characters in Config Vars.
3. Set `NPM_CONFIG_PRODUCTION=false` in Config Vars so the client build dependencies are available during deployment.
4. Deploy this repository. Heroku runs the `heroku-postbuild` script to build the client, then uses the `Procfile` to run `npm start`; the root start script serves the built Vue app and API from one web process.
5. Node.js 22 is specified in `package.json`.

Accounts use a unique username and password. Passwords are hashed, and the browser keeps a signed-in token for up to seven days. There is no email verification or password recovery yet. Existing decks saved before accounts were added are claimed by the account when you sign in from the same browser profile; decks cannot be recovered if that browser's local data is gone.

## Local playtesting

From the deck builder, select **Playtest deck**. The local board starts with the deck in its library; draw or mill cards, shuffle, and move cards between zones by dragging them or using each card's actions. Use **Explain rules** in a card's actions to get an AI-generated summary of its Oracle text; this requires a signed-in account and the server's OpenAI settings. Use **Cast to stack** for spells and **Play land** for lands. Dropping a nonland permanent from hand onto the battlefield is a shortcut that puts it on the stack; instants and sorceries cannot be dropped onto the battlefield. The shared stack shows the newest spell on top with its Oracle text, and players manually move cards off the stack to resolve them. The stack is a visual aid, not a rules engine. Use **Undo** and **Redo** to navigate the last 100 local game states. Both sides can choose from the local user's saved decks. After selecting an opponent, that player's saved decks are available for the simulated opponent too. Use **Add token** on your battlefield to search Scryfall tokens and create 1–20 copies. Tokens are removed when they leave the battlefield. Group cards by dragging one onto another or using the card actions; use **Ungroup** to separate them. Groups are visual only. Click a card to toggle tapped state; the action menu does not include a tap command. Card counters include Power, Toughness, +1/+1, and -1/-1 counters. Power and Toughness counter counts set their respective base stats; if only one type is present, the other base stat is 0. For example, four Power counters set base power to 4 and base toughness to 0, while four Toughness counters set base power to 0 and base toughness to 4. +1/+1 and -1/-1 counters then modify those values. Power and Toughness counters are hidden from the card-face counter chips; the bottom power/toughness badge changes color when those counters override the base stats. Numeric power/toughness displays include these counters. Older saved creature cards may need their Scryfall metadata refreshed to include power and toughness. Poison counters are tracked on players. Changing zones clears card counters and combat state; moving between battlefield and combat areas preserves card attributes. Life totals can be changed freely.

When a card already in a play area is dropped on the central **Combat** circle, its side determines its role: cards from the active player's side are attackers, and the other side can assign blockers from each creature's **Attackers to block…** menu. Move cards from hand onto the battlefield before moving them into combat. A blocker can block only one attacker; multiple blockers can be assigned to an attacker. Attacking creatures can select a player or planeswalker to attack. The board aligns linked combat cards separately from ordinary card groups used for attachments. The attacking player can assign damage among blockers and the attacked target, but the total cannot exceed the attacker's current power (base power plus/minus standardized counters). This is a display-only assignment: it does not change life totals, loyalty, or remove creatures. Applying it syncs the assignment and marks damage on creatures; marked damage and combat assignments clear when the turn ends. Local and online boards both show turn, phase, step, and priority. Local controls are informational and don't restrict priority or actions; online games continue to enforce priority and active-player flow.

For a live game, sign in, open **Playtest deck**, and choose **Play online**. The host creates a room using one of their saved decks and shares the 8-character code. The other player signs in, opens any playtest, chooses **Play online**, enters the code, and selects one of their own saved decks. Before keeping their opening hand, each player can draw or mulligan and inspect cards, but other game actions are disabled. Tokens, card zones (including the shared stack), life totals, poison counters, combat assignments, and turn-flow state are synchronized live. After both players keep their opening hands, the tracker shows the turn, phase, step, and priority. Phase priority uses a 5-second auto-pass window. When a spell is added to the stack, the opponent gets a 30-second response window; each response starts a fresh window, and two passes (including timeouts) mark the top spell ready to move without resolving it automatically. Actions and **Extend timer** refresh the active window. Players manually move stack cards to their destination; the game only prevents instants and sorceries from entering play areas and lands from being put on the stack. The active player alone can end the turn at cleanup. The active player can request to rewind up to five meaningful game changes; routine priority passes and automatic timeouts do not use rewind steps. The opponent must accept before the server restores the previous game state, and game actions pause while the request is pending. Priority is a lightweight handoff; the tracker does not automatically resolve the stack or enforce other card rules. Each player sees their own hand and library; the opponent sees only the hand and library counts. Recent opponents are saved to each account after a game starts. Once both players keep their opening hands, the server persists the complete current state and the latest five rewind checkpoints. Players can resume those games after a server restart; waiting rooms and games not yet started are still held in memory only. Games are removed when a player leaves or after two hours without activity. Keep the app on a single server instance while using multiplayer rooms; multiple instances require shared room coordination in addition to a Socket.IO adapter.

Online games end when a player's life total drops below 1; the other player wins, or the game is a draw if both fall below 1 in the same action. The result appears in a popup, and the active room is removed from the server and database. Completed online results are retained per saved deck and shown as a win-loss-draw record with a win rate (wins divided by all games, including draws). Applying combat damage to a player in a live game changes their life total; local combat damage assignments remain display-only.

Scryfall card data and images are served by the Scryfall API. See [Scryfall's API guidelines](https://scryfall.com/docs/api) and [card data usage notes](https://scryfall.com/docs/faqs/what-are-the-licenses-for-the-artwork-and-card-data).
