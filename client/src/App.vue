<script setup>
import { computed, nextTick, onMounted, ref } from "vue";
import {
  clearSessionToken,
  getCurrentUser,
  getDeck,
  getDecks,
  login,
  register,
  saveDeck,
  searchCards,
  setSessionToken
} from "./api";
import PlaytestBoard from "./PlaytestBoard.vue";

const query = ref("");
const results = ref([]);
const cards = ref([]);
const deckName = ref("Untitled deck");
const decks = ref([]);
const user = ref(null);
const activeDeckId = ref("");
const isSearching = ref(false);
const isSaving = ref(false);
const isAuthenticating = ref(false);
const notice = ref("");
const error = ref("");
const authError = ref("");
const authMode = ref("login");
const authUsername = ref("");
const authPassword = ref("");
const authDialog = ref(null);
const playtestDeck = ref(null);
const previewCard = ref(null);
const previewDialog = ref(null);

const totalCards = computed(() => cards.value.reduce((sum, card) => sum + card.quantity, 0));
const uniqueCards = computed(() => cards.value.length);

onMounted(restoreSession);

async function restoreSession() {
  if (!localStorage.getItem("manabench-session-token")) return;
  try {
    user.value = await getCurrentUser();
    await loadDecks();
  } catch (caught) {
    if (caught.status === 401) {
      clearSessionToken();
      return;
    }
    error.value = `Couldn't restore your sign-in: ${caught.message}`;
  }
}

async function loadDecks() {
  if (!user.value) {
    decks.value = [];
    return;
  }
  try {
    decks.value = await getDecks();
  } catch (caught) {
    error.value = `Couldn't load your saved decks: ${caught.message}`;
  }
}

function openAuth(mode = "login") {
  authMode.value = mode;
  authError.value = "";
  nextTick(() => {
    if (!authDialog.value?.open) authDialog.value?.showModal();
  });
}

function closeAuth() {
  authDialog.value?.close();
}

async function authenticate() {
  isAuthenticating.value = true;
  authError.value = "";
  try {
    const session = authMode.value === "register"
      ? await register(authUsername.value, authPassword.value)
      : await login(authUsername.value, authPassword.value);
    setSessionToken(session.token);
    user.value = session.user;
    authPassword.value = "";
    error.value = "";
    notice.value = authMode.value === "register" ? "Account created. Your deck is ready to save." : "Welcome back.";
    closeAuth();
    await loadDecks();
  } catch (caught) {
    authError.value = caught.message;
  } finally {
    isAuthenticating.value = false;
  }
}

function logout() {
  clearSessionToken();
  user.value = null;
  decks.value = [];
  activeDeckId.value = "";
  deckName.value = "Untitled deck";
  cards.value = [];
  notice.value = "You are signed out.";
}

function startPlaytest() {
  if (!cards.value.length) return;
  playtestDeck.value = {
    id: activeDeckId.value,
    name: deckName.value.trim() || "Untitled deck",
    cards: cards.value.map((card) => ({ ...card }))
  };
}

async function search() {
  if (!query.value.trim()) return;
  isSearching.value = true;
  error.value = "";
  notice.value = "";
  try {
    const response = await searchCards(query.value.trim());
    results.value = response.data;
    if (!results.value.length) notice.value = "No cards found. Try a different search.";
  } catch (caught) {
    error.value = caught.message;
    results.value = [];
  } finally {
    isSearching.value = false;
  }
}

function addCard(card) {
  const existing = cards.value.find((item) => item.scryfallId === card.id);
  if (existing) {
    if (existing.quantity < 99) existing.quantity += 1;
    existing.oracleText = card.oracleText || existing.oracleText || "";
    existing.faces = card.faces || existing.faces || [];
    return;
  }
  cards.value.push({
    scryfallId: card.id,
    name: card.name,
    imageUrl: card.imageUrl || "",
    typeLine: card.type_line || "",
    oracleText: card.oracleText || "",
    faces: card.faces || [],
    faceIndex: 0,
    quantity: 1,
    isCommander: false
  });
}

function toggleCommander(card) {
  const shouldMarkCommander = !card.isCommander;
  for (const deckCard of cards.value) {
    deckCard.isCommander = shouldMarkCommander && deckCard === card;
  }
}

function showCardPreview(card) {
  if (!card.imageUrl) return;
  previewCard.value = card;
  nextTick(() => previewDialog.value?.showModal());
}

function closeCardPreview() {
  previewDialog.value?.close();
}

function changeQuantity(card, amount) {
  card.quantity += amount;
  if (card.quantity <= 0) {
    cards.value = cards.value.filter((item) => item.scryfallId !== card.scryfallId);
  } else if (card.quantity > 99) {
    card.quantity = 99;
  }
}

function newDeck() {
  activeDeckId.value = "";
  deckName.value = "Untitled deck";
  cards.value = [];
  notice.value = "New deck started.";
  error.value = "";
}

async function selectDeck(event) {
  const id = event.target.value;
  if (!id) return;
  error.value = "";
  try {
    const deck = await getDeck(id);
    activeDeckId.value = deck._id;
    deckName.value = deck.name;
    cards.value = deck.cards;
    notice.value = `Loaded "${deck.name}".`;
  } catch (caught) {
    error.value = caught.message;
  }
}

async function saveCurrentDeck() {
  if (!user.value) {
    notice.value = "Sign in or create an account to save your deck.";
    openAuth("login");
    return;
  }
  if (!deckName.value.trim()) {
    error.value = "Give your deck a name before saving.";
    return;
  }
  isSaving.value = true;
  error.value = "";
  notice.value = "";
  try {
    const deck = await saveDeck({
      ...(activeDeckId.value ? { _id: activeDeckId.value } : {}),
      name: deckName.value.trim(),
      cards: cards.value
    });
    activeDeckId.value = deck._id;
    notice.value = "Deck saved.";
    await loadDecks();
  } catch (caught) {
    error.value = `Couldn't save your deck: ${caught.message}`;
  } finally {
    isSaving.value = false;
  }
}
</script>

<template>
  <PlaytestBoard
    v-if="playtestDeck"
    :deck="playtestDeck"
    :local-decks="decks"
    :local-player="user"
    :is-authenticated="Boolean(user)"
    @exit="playtestDeck = null"
  />
  <div v-else class="page-shell">
    <header class="topbar">
      <a class="brand" href="/" aria-label="ManaBench home">
        <span class="brand-mark" aria-hidden="true">M</span>
        <span>mana<span class="brand-light">bench</span></span>
      </a>
      <div class="topbar-actions">
        <span class="topbar-note"><span class="status-dot"></span> Your personal testing ground</span>
        <template v-if="user">
          <span class="signed-in-as">{{ user.username }}</span>
          <button class="auth-trigger" type="button" @click="logout">Sign out</button>
        </template>
        <button v-else class="auth-trigger" type="button" @click="openAuth('login')">Sign in</button>
      </div>
    </header>

    <main>
      <section class="intro">
        <div>
          <p class="eyebrow">THE DECK WORKSHOP</p>
          <h1>Build your next<br /><span>great deck.</span></h1>
          <p class="intro-copy">Find cards, shape your list, and save ideas as they take form.</p>
        </div>
        <div class="intro-stamp" aria-hidden="true">
          <span class="stamp-top">BREW</span>
          <span class="stamp-symbol">✳</span>
          <span class="stamp-bottom">TEST · TUNE</span>
        </div>
      </section>

      <div class="workspace">
        <section class="panel search-panel" aria-labelledby="search-title">
          <div class="panel-heading">
            <div class="section-number">01</div>
            <div>
              <h2 id="search-title">Find your cards</h2>
              <p>Search the Scryfall card catalog</p>
            </div>
          </div>

          <form class="search-form" @submit.prevent="search">
            <label class="sr-only" for="card-search">Search cards</label>
            <span class="search-icon" aria-hidden="true">⌕</span>
            <input id="card-search" v-model="query" placeholder="Name, type, color, or Scryfall query…" />
            <button class="search-button" type="submit" :disabled="isSearching || !query.trim()">
              {{ isSearching ? "Searching…" : "Search" }}
            </button>
          </form>

          <p class="query-hint">Try <button type="button" @click="query = 't:creature c:red'; search()">t:creature c:red</button> or <button type="button" @click="query = 'lightning bolt'; search()">lightning bolt</button></p>

          <div v-if="results.length" class="results-meta">
            <span>{{ results.length }} cards</span>
            <span>Powered by Scryfall</span>
          </div>

          <div v-if="isSearching && !results.length" class="empty-state">
            <span class="loader" aria-hidden="true"></span>
            <p>Looking through the archives…</p>
          </div>
          <div v-else-if="!results.length" class="empty-state">
            <span class="empty-symbol" aria-hidden="true">✳</span>
            <p>Search for a card to start brewing.</p>
            <span class="empty-subcopy">Card images and details are provided by Scryfall.</span>
          </div>
          <ul v-else class="result-list">
            <li v-for="card in results" :key="card.id" class="result-card">
              <button
                v-if="card.imageUrl"
                class="card-image-button"
                type="button"
                :aria-label="`Show a larger image of ${card.name}`"
                @click="showCardPreview(card)"
              >
                <img :src="card.imageUrl" :alt="''" loading="lazy" />
              </button>
              <div v-else class="card-placeholder" aria-hidden="true">✳</div>
              <div class="result-info">
                <strong>{{ card.name }}</strong>
                <span>{{ card.type_line }}</span>
                <small>{{ card.mana_cost || "No mana cost" }}</small>
              </div>
              <button class="add-button" type="button" :aria-label="`Add ${card.name} to deck`" @click="addCard(card)">+</button>
            </li>
          </ul>
        </section>

        <section class="panel deck-panel" aria-labelledby="deck-title">
          <div class="panel-heading">
            <div class="section-number">02</div>
            <div>
              <h2 id="deck-title">Your deck</h2>
              <p>Make a list and save your build</p>
            </div>
            <button class="text-button new-deck-button" type="button" @click="newDeck">+ New deck</button>
          </div>

          <div class="saved-decks">
            <label for="saved-deck">SAVED DECKS</label>
            <select id="saved-deck" :value="activeDeckId" :disabled="!user" @change="selectDeck">
              <option value="">{{ user ? "Choose a deck to load…" : "Sign in to load saved decks…" }}</option>
              <option v-for="deck in decks" :key="deck._id" :value="deck._id">{{ deck.name }}</option>
            </select>
          </div>

          <label class="sr-only" for="deck-name">Deck name</label>
          <input id="deck-name" v-model="deckName" class="deck-name-input" maxlength="80" placeholder="Name your deck" />

          <div class="deck-stats">
            <div><strong>{{ totalCards }}</strong><span>CARDS</span></div>
            <span class="stats-divider"></span>
            <div><strong>{{ uniqueCards }}</strong><span>UNIQUE</span></div>
          </div>

          <div v-if="!cards.length" class="deck-empty">
            <div class="empty-card-icon" aria-hidden="true"><span>+</span></div>
            <strong>Your list starts here</strong>
            <p>Add cards from search to begin building your deck.</p>
          </div>
          <ul v-else class="deck-list">
            <li v-for="card in cards" :key="card.scryfallId" class="deck-card">
              <div class="deck-card-thumb">
                <button
                  v-if="card.imageUrl"
                  class="card-image-button"
                  type="button"
                  :aria-label="`Show a larger image of ${card.name}`"
                  @click="showCardPreview(card)"
                >
                  <img :src="card.imageUrl" :alt="''" loading="lazy" />
                </button>
                <span v-else aria-hidden="true">✳</span>
              </div>
              <div class="deck-card-info">
                <strong>{{ card.name }}</strong>
                <span>{{ card.typeLine }}</span>
                <button
                  class="commander-toggle"
                  :class="{ 'is-commander': card.isCommander }"
                  type="button"
                  :aria-pressed="Boolean(card.isCommander)"
                  @click="toggleCommander(card)"
                >
                  {{ card.isCommander ? "Commander" : "Set as commander" }}
                </button>
                <details v-if="card.oracleText" class="card-rules">
                  <summary>Card text</summary>
                  <p>{{ card.oracleText }}</p>
                </details>
              </div>
              <div class="quantity-control" :aria-label="`${card.quantity} copies of ${card.name}`">
                <button type="button" :aria-label="`Remove one ${card.name}`" @click="changeQuantity(card, -1)">−</button>
                <span>{{ card.quantity }}</span>
                <button type="button" :aria-label="`Add one ${card.name}`" @click="changeQuantity(card, 1)">+</button>
              </div>
            </li>
          </ul>

          <div class="deck-footer">
            <button class="playtest-button" type="button" :disabled="!cards.length" @click="startPlaytest">
              Playtest deck
            </button>
            <button class="save-button" type="button" :disabled="isSaving" @click="saveCurrentDeck">
              <span aria-hidden="true">↥</span> {{ isSaving ? "Saving…" : "Save deck" }}
            </button>
            <p>{{ user ? `Signed in as ${user.username}` : "Sign in to save decks to your account" }}</p>
          </div>
        </section>
      </div>

      <div v-if="error" class="feedback feedback-error" role="alert">{{ error }}</div>
      <div v-else-if="notice" class="feedback feedback-notice" role="status">{{ notice }}</div>

      <dialog ref="authDialog" class="auth-dialog" @click.self="closeAuth">
        <button class="auth-close" type="button" aria-label="Close sign-in" @click="closeAuth">×</button>
        <p class="eyebrow">{{ authMode === "register" ? "JOIN MANABENCH" : "WELCOME BACK" }}</p>
        <h2>{{ authMode === "register" ? "Create your account" : "Sign in" }}</h2>
        <p class="auth-description">Save your decks and pick up your brews on this account.</p>
        <form class="auth-form" @submit.prevent="authenticate">
          <label for="auth-username">Username</label>
          <input
            id="auth-username"
            v-model="authUsername"
            type="text"
            minlength="3"
            maxlength="24"
            autocomplete="username"
            required
            placeholder="3–24 letters, numbers, or underscores"
          />
          <label for="auth-password">Password</label>
          <input
            id="auth-password"
            v-model="authPassword"
            type="password"
            :minlength="authMode === 'register' ? 8 : undefined"
            maxlength="72"
            :autocomplete="authMode === 'register' ? 'new-password' : 'current-password'"
            required
            placeholder="At least 8 characters"
          />
          <p v-if="authError" class="auth-error" role="alert">{{ authError }}</p>
          <button class="save-button auth-submit" type="submit" :disabled="isAuthenticating">
            {{ isAuthenticating ? "Please wait…" : authMode === "register" ? "Create account" : "Sign in" }}
          </button>
        </form>
        <p class="auth-switch">
          {{ authMode === "register" ? "Already have an account?" : "New to ManaBench?" }}
          <button
            type="button"
            @click="authMode = authMode === 'register' ? 'login' : 'register'; authError = ''"
          >
            {{ authMode === "register" ? "Sign in" : "Create an account" }}
          </button>
        </p>
      </dialog>

      <dialog
        v-if="previewCard"
        ref="previewDialog"
        class="card-preview-dialog"
        :aria-label="`Card preview: ${previewCard.name}`"
        @click.self="closeCardPreview"
        @close="previewCard = null"
      >
        <button class="card-preview-close" type="button" aria-label="Close card preview" @click="closeCardPreview">×</button>
        <img :src="previewCard.imageUrl" :alt="previewCard.name" />
      </dialog>
    </main>

    <footer class="footer">
      <span>Made for the love of the brew.</span>
      <span>Card data &amp; images via <a href="https://scryfall.com" target="_blank" rel="noreferrer">Scryfall</a></span>
    </footer>
  </div>
</template>
