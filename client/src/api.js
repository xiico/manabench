const sessionTokenKey = "manabench-session-token";

export function setSessionToken(token) {
  localStorage.setItem(sessionTokenKey, token);
}

export function clearSessionToken() {
  localStorage.removeItem(sessionTokenKey);
}

function legacyPlayerId() {
  return localStorage.getItem("manabench-player-id");
}

async function request(path, options = {}) {
  const token = localStorage.getItem(sessionTokenKey);
  const headers = { ...options.headers };
  if (options.body) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(path, {
    ...options,
    headers
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "Something went wrong. Please try again.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export function register(username, password) {
  return request("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ username, password, legacyPlayerId: legacyPlayerId() })
  });
}

export function login(username, password) {
  return request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password, legacyPlayerId: legacyPlayerId() })
  });
}

export function getCurrentUser() {
  return request("/api/auth/me");
}

export function searchCards(query) {
  return request(`/api/cards/search?q=${encodeURIComponent(query)}`);
}

export function explainCardRules(card) {
  return request("/api/cards/explain", {
    method: "POST",
    body: JSON.stringify({ card })
  });
}

export function importCards(identifiers) {
  return request("/api/cards/collection", {
    method: "POST",
    body: JSON.stringify({ identifiers })
  });
}

export function getDecks() {
  return request("/api/decks");
}

export function getOpponentDecks() {
  return request("/api/players/decks");
}

export function getRecentPlayers() {
  return request("/api/players/recent");
}

export function getPlayerDeck(playerId, deckId) {
  return request(`/api/players/${encodeURIComponent(playerId)}/decks/${encodeURIComponent(deckId)}`);
}

export function getDeck(id) {
  return request(`/api/decks/${id}`);
}

export function getSharedDeck(id) {
  return request(`/api/shared/decks/${encodeURIComponent(id)}`);
}

export function refreshCardFromScryfall(deckId, scryfallId) {
  return request(`/api/decks/${encodeURIComponent(deckId)}/cards/${encodeURIComponent(scryfallId)}/refresh`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function getDeckCardPrints(deckId, scryfallId) {
  return request(`/api/decks/${encodeURIComponent(deckId)}/cards/${encodeURIComponent(scryfallId)}/prints`);
}

export function saveDeck(deck) {
  const method = deck._id ? "PUT" : "POST";
  const path = deck._id ? `/api/decks/${deck._id}` : "/api/decks";
  return request(path, {
    method,
    body: JSON.stringify(deck)
  });
}

export function deleteDeck(id) {
  return request(`/api/decks/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function searchDecks(query) {
  return request(`/api/decks/search?name=${encodeURIComponent(query)}`);
}

export function copyDeck(deckId) {
  return request(`/api/decks/${encodeURIComponent(deckId)}/copy`, {
    method: "POST",
    body: JSON.stringify({})
  });
}
