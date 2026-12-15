const playerIdKey = "manabench-player-id";

function getPlayerId() {
  let playerId = localStorage.getItem(playerIdKey);
  if (!playerId) {
    if (typeof crypto.randomUUID === "function") {
      playerId = crypto.randomUUID();
    } else {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
      playerId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    localStorage.setItem(playerIdKey, playerId);
  }
  return playerId;
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Player-Id": getPlayerId(),
      ...options.headers
    }
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Something went wrong. Please try again.");
  }
  return data;
}

export function searchCards(query) {
  return request(`/api/cards/search?q=${encodeURIComponent(query)}`);
}

export function getDecks() {
  return request("/api/decks");
}

export function getDeck(id) {
  return request(`/api/decks/${id}`);
}

export function saveDeck(deck) {
  const method = deck._id ? "PUT" : "POST";
  const path = deck._id ? `/api/decks/${deck._id}` : "/api/decks";
  return request(path, {
    method,
    body: JSON.stringify(deck)
  });
}
