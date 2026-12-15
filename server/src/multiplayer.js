const { randomBytes, randomInt, randomUUID } = require("node:crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Deck = require("./models/Deck");
const User = require("./models/User");
const { jwtSecret } = require("./middleware/requireAuth");

const rooms = new Map();
const userRooms = new Map();
const pendingRoomUsers = new Set();
const roomLifetimeMs = 2 * 60 * 60 * 1000;
const playableZones = new Set(["hand", "battlefield", "combat", "graveyard", "exile", "command", "library"]);

class MultiplayerError extends Error {}

function getRoomError(error, fallback) {
  if (error instanceof MultiplayerError) return error.message;
  console.error(fallback, error);
  return fallback;
}

function shuffle(cards) {
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
  }
}

function makeCard(card, ownerId, zone) {
  return {
    ...(typeof card.toObject === "function" ? card.toObject() : card),
    gameId: randomUUID(),
    ownerId,
    controllerId: ownerId,
    zone,
    faceDown: false,
    tapped: false,
    counters: [],
    counterDraft: "+1/+1",
    groupId: null,
    groupOrder: null,
    faceIndex: card.faceIndex || 0
  };
}

function startGame(room) {
  const players = Object.values(room.players).map((player) => ({
    userId: player.userId,
    username: player.username,
    deckName: player.deck.name,
    life: 20,
    library: [],
    openingHandDrawn: false,
    mulliganCount: 0,
    openingHandKept: false
  }));
  const cards = [];
  let hasCommander = false;

  for (const playerState of players) {
    const player = room.players[playerState.userId];
    for (const deckCard of player.deck.cards) {
      for (let copy = 0; copy < deckCard.quantity; copy += 1) {
        const commander = Boolean(deckCard.isCommander && copy === 0);
        const gameCard = makeCard(deckCard, player.userId, commander ? "command" : "library");
        cards.push(gameCard);
        if (commander) hasCommander = true;
        else playerState.library.push(gameCard.gameId);
      }
    }
    shuffle(playerState.library);
  }

  room.game = { players, cards, format: hasCommander ? "commander" : "constructed" };
  room.status = "ready";
}

function playerState(room, userId) {
  return room.game.players.find((player) => player.userId === userId);
}

function publicState(room, viewerId) {
  const game = room.game;
  const players = Object.values(room.players).map((player) => {
    const state = game?.players.find((item) => item.userId === player.userId);
    return {
      id: player.userId,
      username: player.username,
      isSelf: player.userId === viewerId,
      connected: Boolean(player.socketId),
      deckName: player.deck?.name || "",
      life: state?.life ?? 20,
      libraryCount: state?.library.length ?? 0,
      handCount: game?.cards.filter((card) => card.ownerId === player.userId && card.zone === "hand").length ?? 0,
      openingHandDrawn: player.userId === viewerId && Boolean(state?.openingHandDrawn),
      mulliganCount: player.userId === viewerId ? state?.mulliganCount ?? 0 : null,
      openingHandKept: player.userId === viewerId && Boolean(state?.openingHandKept)
    };
  });

  const cards = (game?.cards || [])
    .filter((card) => card.zone !== "library")
    .filter((card) => card.zone !== "hand" || card.ownerId === viewerId)
    .map((card) => {
      const isMine = card.ownerId === viewerId;
      const hidden = card.faceDown && !isMine;
      return {
        gameId: card.gameId,
        ownerId: card.ownerId,
        isMine,
        zone: (["battlefield", "combat"].includes(card.zone)
          ? card.controllerId || card.ownerId
          : card.ownerId) === viewerId ? card.zone : `opponent-${card.zone}`,
        name: hidden ? "Face-down card" : card.name,
        imageUrl: hidden ? "" : card.imageUrl,
        typeLine: hidden ? "" : card.typeLine,
        oracleText: hidden ? "" : card.oracleText,
        faces: hidden ? [] : card.faces,
        faceIndex: hidden ? 0 : card.faceIndex,
        faceDown: card.faceDown,
        tapped: card.tapped,
        counters: card.counters,
        counterDraft: card.counterDraft,
        groupId: card.groupId,
        groupOrder: card.groupOrder
      };
    });

  return {
    code: room.code,
    status: room.status,
    revision: room.revision,
    players,
    game: game ? { format: game.format, cards } : null
  };
}

function findCard(game, gameId) {
  return game.cards.find((card) => card.gameId === gameId);
}

function peekLibrary(room, userId, action) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (!["scry", "surveil"].includes(action)) throw new Error("Invalid library action.");
  const player = playerState(room, userId);
  if (!player) throw new Error("You are not in that game.");
  const card = findCard(room.game, player.library.at(-1));
  if (!card) return null;
  return {
    gameId: card.gameId,
    name: card.name,
    imageUrl: card.imageUrl,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    faces: card.faces,
    faceIndex: card.faceIndex
  };
}

function groupMembers(game, card) {
  return card.groupId
    ? game.cards.filter((item) => item.groupId === card.groupId)
    : [card];
}

function applyAction(room, userId, action) {
  if (!room.game || room.status !== "ready") throw new Error("The game is not ready.");
  if (!action || typeof action.type !== "string") throw new Error("Invalid game action.");
  const game = room.game;
  const player = playerState(room, userId);

  switch (action.type) {
    case "opening-hand": {
      if (player.openingHandKept) throw new Error("You have already kept your opening hand.");
      let count = 7;
      if (player.openingHandDrawn) {
        if (player.mulliganCount >= 6) throw new Error("You cannot mulligan below one card.");
        const hand = game.cards.filter((card) => card.ownerId === userId && card.zone === "hand");
        for (const card of hand) {
          card.zone = "library";
          card.groupId = null;
          card.groupOrder = null;
          if (!player.library.includes(card.gameId)) player.library.push(card.gameId);
        }
        shuffle(player.library);
        player.mulliganCount += 1;
        count = Math.max(1, 7 - player.mulliganCount);
      } else {
        player.openingHandDrawn = true;
      }
      for (let index = 0; index < count && player.library.length; index += 1) {
        const card = findCard(game, player.library.pop());
        card.zone = "hand";
      }
      break;
    }
    case "keep-hand":
      if (!player.openingHandDrawn || player.openingHandKept) {
        throw new Error("Draw an opening hand before keeping it.");
      }
      player.openingHandKept = true;
      break;
    case "draw":
    case "mill": {
      const count = action.type === "mill" ? 1 : action.count;
      if (!Number.isInteger(count) || count < 1 || count > 7) throw new Error("Invalid draw count.");
      for (let index = 0; index < count && player.library.length; index += 1) {
        const card = findCard(game, player.library.pop());
        card.zone = action.type === "mill" ? "graveyard" : "hand";
      }
      break;
    }
    case "shuffle":
      shuffle(player.library);
      break;
    case "library-look": {
      if (!["scry", "surveil"].includes(action.method)) throw new Error("Invalid library action.");
      const validDestination = action.destination === "top" ||
        (action.method === "scry" && action.destination === "bottom") ||
        (action.method === "surveil" && action.destination === "graveyard");
      if (!validDestination) throw new Error("Invalid library action destination.");
      const card = findCard(game, action.gameId);
      if (player.library.at(-1) !== action.gameId || !card || card.ownerId !== userId) {
        throw new Error("That card is no longer on top of your library.");
      }
      if (action.destination === "bottom") {
        player.library.pop();
        player.library.unshift(card.gameId);
      } else if (action.destination === "graveyard") {
        player.library.pop();
        card.zone = "graveyard";
      }
      break;
    }
    case "life": {
      if (!Number.isInteger(action.amount) || Math.abs(action.amount) > 1000) throw new Error("Invalid life change.");
      player.life += action.amount;
      break;
    }
    case "format":
      if (!["constructed", "commander"].includes(action.format)) throw new Error("Invalid format.");
      game.format = action.format;
      break;
    case "move": {
      const card = findCard(game, action.gameId);
      const opponentBattlefield = action.zone === "opponent-battlefield";
      if (!card || card.ownerId !== userId ||
        (!playableZones.has(action.zone) && !opponentBattlefield)) {
        throw new Error("This card cannot be moved there.");
      }
      const opponentId = opponentBattlefield
        ? Object.keys(room.players).find((id) => id !== userId)
        : null;
      if (opponentBattlefield && !opponentId) throw new Error("There is no opponent in this game.");

      const members = groupMembers(game, card);
      const isAttachedCard = card.groupId && members.some((member) =>
        (member.groupOrder ?? 0) < (card.groupOrder ?? 0)
      );
      const movingMembers = isAttachedCard ? [card] : members;
      if (isAttachedCard) {
        card.groupId = null;
        card.groupOrder = null;
        if (members.length === 2) {
          const remaining = members.find((member) => member !== card);
          remaining.groupId = null;
          remaining.groupOrder = null;
        }
      }
      const destination = opponentBattlefield ? "battlefield" : action.zone;
      for (const member of movingMembers) {
        member.zone = destination;
        member.controllerId = ["battlefield", "combat"].includes(destination)
          ? opponentId || userId
          : member.ownerId;
        const owner = playerState(room, member.ownerId);
        if (destination === "library") {
          if (!owner.library.includes(member.gameId)) owner.library.push(member.gameId);
        } else {
          owner.library = owner.library.filter((id) => id !== member.gameId);
        }
      }
      break;
    }
    case "tap":
    case "face-down": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId) throw new Error("This card is not yours.");
      const value = action.type === "tap" ? action.tapped : action.faceDown;
      if (typeof value !== "boolean") throw new Error("Invalid card state.");
      if (action.type === "tap") card.tapped = value;
      else card.faceDown = value;
      break;
    }
    case "face": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId || !Number.isInteger(action.faceIndex) ||
        action.faceIndex < 0 || action.faceIndex >= (card.faces?.length || 1)) {
        throw new Error("Invalid card face.");
      }
      card.faceIndex = action.faceIndex;
      break;
    }
    case "counter": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId || typeof action.name !== "string" ||
        action.name.trim().length < 1 || action.name.trim().length > 40 ||
        ![-1, 1].includes(action.amount)) {
        throw new Error("Invalid counter change.");
      }
      const name = action.name.trim();
      const counter = card.counters.find((item) => item.name.toLowerCase() === name.toLowerCase());
      if (counter) {
        counter.count += action.amount;
        if (counter.count <= 0) card.counters = card.counters.filter((item) => item !== counter);
      } else if (action.amount > 0) {
        card.counters.push({ name, count: 1 });
      }
      break;
    }
    case "group": {
      const first = findCard(game, action.firstId);
      const second = findCard(game, action.secondId);
      const crossOwnerAttachment = first && second &&
        first.ownerId === userId && second.ownerId !== userId &&
        first.zone === "battlefield" && second.zone === "battlefield" &&
        second.controllerId !== userId;
      if (!first || !second || first.ownerId !== userId ||
        (second.ownerId !== userId && !crossOwnerAttachment) ||
        first.zone === "library" || second.zone === "library" ||
        first.gameId === second.gameId) {
        throw new Error("These cards cannot be grouped.");
      }
      const members = groupMembers(game, second);
      const groupId = second.groupId || randomUUID();
      if (!second.groupId) {
        second.groupId = groupId;
        second.groupOrder = 0;
      }
      const previousGroupId = first.groupId;
      first.groupId = null;
      first.groupOrder = null;
      if (previousGroupId && previousGroupId !== groupId) {
        const remaining = game.cards.filter((item) => item.groupId === previousGroupId);
        if (remaining.length === 1) {
          remaining[0].groupId = null;
          remaining[0].groupOrder = null;
        }
      }
      first.zone = second.zone;
      first.controllerId = second.controllerId || second.ownerId;
      first.groupId = groupId;
      first.groupOrder = Math.max(0, ...members.map((item) => item.groupOrder ?? 0)) + 1;
      break;
    }
    case "ungroup": {
      const card = findCard(game, action.gameId);
      if (!card || card.ownerId !== userId || !card.groupId) throw new Error("This card is not grouped.");
      const groupId = card.groupId;
      card.groupId = null;
      card.groupOrder = null;
      const remaining = game.cards.filter((item) => item.groupId === groupId);
      if (remaining.length === 1) {
        remaining[0].groupId = null;
        remaining[0].groupOrder = null;
      }
      break;
    }
    default:
      throw new Error("Unsupported game action.");
  }

  room.revision += 1;
  room.lastActivity = Date.now();
}

function roomSummary(room, viewerId) {
  if (room.game) return publicState(room, viewerId);
  return {
    code: room.code,
    status: room.status,
    revision: room.revision,
    players: Object.values(room.players).map((player) => ({
      id: player.userId,
      username: player.username,
      isSelf: player.userId === viewerId,
      connected: Boolean(player.socketId),
      deckName: player.deck?.name || ""
    })),
    game: null
  };
}

function broadcastRoom(io, room) {
  for (const player of Object.values(room.players)) {
    if (player.socketId) io.to(player.socketId).emit("room:state", roomSummary(room, player.userId));
  }
}

function rememberPlayers(room) {
  const ids = Object.keys(room.players);
  if (ids.length !== 2) return;
  Promise.all(ids.map((id, index) =>
    User.updateOne({ _id: id }, { $addToSet: { recentOpponents: ids[1 - index] } })
  )).catch((error) => console.error("Could not save recent opponents:", error));
}

function attachMultiplayer(io) {
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string") return next(new Error("Sign in to play online."));
    let payload;
    try {
      payload = jwt.verify(token, jwtSecret);
    } catch {
      return next(new Error("Your session has expired. Please sign in again."));
    }
    if (typeof payload !== "object" || typeof payload.sub !== "string") {
      return next(new Error("Your session is invalid. Please sign in again."));
    }
    try {
      const user = await User.findById(payload.sub).select("username").lean();
      if (!user) return next(new Error("Your account no longer exists."));
      socket.data.player = { userId: user._id.toString(), username: user.username };
      return next();
    } catch (error) {
      console.error("Could not authenticate multiplayer connection:", error);
      return next(new Error("Could not authenticate your connection."));
    }
  });

  io.on("connection", (socket) => {
    const reply = (ack, result) => {
      if (typeof ack === "function") ack(result);
    };
    const currentPlayer = socket.data.player;
    socket.on("room:create", async (payload = {}, ack) => {
      const deckId = payload && typeof payload === "object" ? payload.deckId : "";
      let reserved = false;
      try {
        if (userRooms.has(currentPlayer.userId) || pendingRoomUsers.has(currentPlayer.userId)) {
          throw new MultiplayerError("You already have an active game.");
        }
        if (!mongoose.isValidObjectId(deckId)) throw new MultiplayerError("Choose one of your saved decks.");
        pendingRoomUsers.add(currentPlayer.userId);
        reserved = true;
        const deck = await Deck.findOne({ _id: deckId, ownerId: currentPlayer.userId }).lean();
        if (!deck) throw new MultiplayerError("Choose one of your saved decks.");
        let code;
        do {
          code = randomBytes(4).toString("hex").toUpperCase();
        } while (rooms.has(code));
        const player = { ...currentPlayer, socketId: socket.id, deck };
        const room = {
          code,
          players: { [currentPlayer.userId]: player },
          status: "waiting",
          game: null,
          revision: 0,
          lastActivity: Date.now()
        };
        rooms.set(code, room);
        userRooms.set(currentPlayer.userId, code);
        await socket.join(code);
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not create a game right now.") });
      } finally {
        if (reserved) pendingRoomUsers.delete(currentPlayer.userId);
      }
    });

    socket.on("room:join", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      let reserved = false;
      try {
        const roomCode = typeof code === "string" ? code.trim().toUpperCase() : "";
        const room = rooms.get(roomCode);
        if (!room || room.status === "closed") throw new MultiplayerError("That game is no longer available.");
        if (room.players[currentPlayer.userId]) throw new MultiplayerError("You are already in this game. Reconnect instead.");
        if (Object.keys(room.players).length >= 2) throw new MultiplayerError("That game already has two players.");
        if (userRooms.has(currentPlayer.userId) || pendingRoomUsers.has(currentPlayer.userId)) {
          throw new MultiplayerError("You already have an active game.");
        }
        pendingRoomUsers.add(currentPlayer.userId);
        reserved = true;
        room.players[currentPlayer.userId] = { ...currentPlayer, socketId: socket.id, deck: null };
        room.lastActivity = Date.now();
        userRooms.set(currentPlayer.userId, room.code);
        await socket.join(room.code);
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not join that game right now.") });
      } finally {
        if (reserved) pendingRoomUsers.delete(currentPlayer.userId);
      }
    });

    socket.on("room:resume", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
      const player = room?.players[currentPlayer.userId];
      if (!room || !player) return reply(ack, { ok: false, error: "That game can no longer be resumed." });
      player.socketId = socket.id;
      room.lastActivity = Date.now();
      userRooms.set(currentPlayer.userId, room.code);
      await socket.join(room.code);
      reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
      broadcastRoom(io, room);
    });

    socket.on("room:select-deck", async (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const deckId = payload && typeof payload === "object" ? payload.deckId : "";
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        const player = room?.players[currentPlayer.userId];
        if (!room || !player) throw new MultiplayerError("You are not in that game.");
        if (room.game) throw new MultiplayerError("Decks cannot be changed after the game starts.");
        if (!mongoose.isValidObjectId(deckId)) throw new MultiplayerError("Choose one of your saved decks.");
        const deck = await Deck.findOne({ _id: deckId, ownerId: currentPlayer.userId }).lean();
        if (!deck) throw new MultiplayerError("Choose one of your saved decks.");
        if (room.game) throw new MultiplayerError("Decks cannot be changed after the game starts.");
        player.deck = deck;
        room.lastActivity = Date.now();
        if (Object.keys(room.players).length === 2 && Object.values(room.players).every((item) => item.deck)) {
          startGame(room);
          rememberPlayers(room);
        }
        reply(ack, { ok: true, state: roomSummary(room, currentPlayer.userId) });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: getRoomError(error, "Could not select that deck right now.") });
      }
    });

    socket.on("game:action", (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const action = payload && typeof payload === "object" ? payload.action : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        applyAction(room, currentPlayer.userId, action);
        reply(ack, { ok: true });
        broadcastRoom(io, room);
      } catch (error) {
        reply(ack, { ok: false, error: error.message || "Could not apply that game action." });
      }
    });

    socket.on("game:look", (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const action = payload && typeof payload === "object" ? payload.action : null;
      try {
        const room = rooms.get(typeof code === "string" ? code.trim().toUpperCase() : "");
        if (!room || !room.players[currentPlayer.userId]) throw new Error("You are not in that game.");
        const card = peekLibrary(room, currentPlayer.userId, action);
        reply(ack, { ok: true, card });
      } catch (error) {
        reply(ack, { ok: false, error: error.message || "Could not look at the top card." });
      }
    });

    socket.on("room:leave", (payload = {}, ack) => {
      const code = payload && typeof payload === "object" ? payload.code : "";
      const roomCode = typeof code === "string" ? code.trim().toUpperCase() : "";
      const room = rooms.get(roomCode);
      if (!room || !room.players[currentPlayer.userId]) return reply(ack, { ok: true });
      room.status = "closed";
      broadcastRoom(io, room);
      for (const player of Object.values(room.players)) {
        userRooms.delete(player.userId);
      }
      io.in(room.code).socketsLeave(room.code);
      rooms.delete(room.code);
      reply(ack, { ok: true });
    });

    socket.on("disconnect", () => {
      const roomCode = userRooms.get(currentPlayer.userId);
      const room = rooms.get(roomCode);
      const player = room?.players[currentPlayer.userId];
      if (player?.socketId === socket.id) {
        player.socketId = null;
        broadcastRoom(io, room);
      }
    });
  });

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (now - room.lastActivity < roomLifetimeMs) continue;
      for (const userId of Object.keys(room.players)) userRooms.delete(userId);
      rooms.delete(code);
    }
  }, 15 * 60 * 1000);
  cleanup.unref();
}

module.exports = { attachMultiplayer, applyAction, peekLibrary, publicState, startGame };
