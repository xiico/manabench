const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const http = require("node:http");
const mongoose = require("mongoose");
const { Server } = require("socket.io");
const app = require("./app");
const { attachMultiplayer, restoreActiveGames } = require("./multiplayer");
const { jwtSecret } = require("./middleware/requireAuth");
const { logError } = require("./logger");

const port = process.env.PORT || 3000;
const server = http.createServer(app);
const io = new Server(server);
const configuredMongoUri = process.env.MONGODB_URI?.trim();
const mongoUri =
  configuredMongoUri ||
  (process.env.NODE_ENV === "production" ? "" : "mongodb://127.0.0.1:27017/manabench");

if (!mongoUri) {
  logError(
    "server.startup.configuration_error",
    new Error("MONGODB_URI is required to start ManaBench in production.")
  );
  process.exit(1);
}

if (!/^mongodb(?:\+srv)?:\/\//.test(mongoUri)) {
  logError("server.startup.configuration_error", new Error(
    "Invalid MONGODB_URI: it must start with mongodb:// or mongodb+srv://. " +
      "To use the local development default, remove MONGODB_URI from the root .env file."
  ));
  process.exit(1);
}

if (process.env.NODE_ENV === "production" && jwtSecret.length < 32) {
  logError(
    "server.startup.configuration_error",
    new Error("JWT_SECRET must be set to a random secret of at least 32 characters in production.")
  );
  process.exit(1);
}

mongoose
  .connect(mongoUri)
  .then(async () => {
    await restoreActiveGames(io);
    attachMultiplayer(io);
    server.listen(port, () => {
      console.log(`ManaBench server listening on port ${port}`);
    });
  })
  .catch((error) => {
    logError("server.startup.initialization_failed", error);
    process.exit(1);
  });
