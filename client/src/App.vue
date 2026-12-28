<script setup>
import { computed, nextTick, onMounted, ref } from "vue";
import DOMPurify from "dompurify";
import { marked } from "marked";
import {
  clearSessionToken,
  copyDeck,
  deleteDeck,
  explainCardRules,
  getCurrentUser,
  getDeck,
  getDeckCardPrints,
  getDecks,
  getPlayerDeck,
  importCards,
  login,
  register,
  saveDeck,
  searchCards,
  searchDecks,
  setSessionToken
} from "./api";
import PlaytestBoard from "./PlaytestBoard.vue";
import SharedDeckPage from "./SharedDeckPage.vue";
import { copyText } from "./clipboard";
import { matchImportedCard, parseImportText } from "./deckImport";
import {
  isLegendaryCreature,
  normalizeCommanderSelection,
  toggleCommanderSelection
} from "./deckUtils";

const sharedDeckId = window.location.pathname.match(/^\/decks\/([^/]+)\/?$/i)?.[1] || "";

const query = ref("");
const results = ref([]);
const cards = ref([]);
const deckName = ref("Untitled deck");
const deckStatus = ref("draft");
const decks = ref([]);
const user = ref(null);
const activeDeckId = ref("");
const loadingDeckId = ref("");
const isLoadingSavedDeck = ref(false);
const isDeletingDeck = ref(false);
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
const importDialog = ref(null);
const importText = ref("");
const importError = ref("");
const isImporting = ref(false);
const playtestDeck = ref(null);
const previewCard = ref(null);
const previewDialog = ref(null);
const cardExplanationDialog = ref(null);
const cardExplanation = ref("");
const cardExplanationError = ref("");
const isExplainingCard = ref(false);
const previewDeckCard = ref(null);
const printLookupIds = new WeakMap();
const printOptions = ref([]);
const isLoadingPrints = ref(false);
const printError = ref("");
const isPrintSelectorOpen = ref(false);
const formattedCardExplanation = computed(() => DOMPurify.sanitize(
  marked.parse(cardExplanation.value, { async: false })
));

const deckSearchQuery = ref("");
const deckSearchResults = ref([]);
const isSearchingDecks = ref(false);
const isCopyingDeck = ref(false);
const expandedDeckId = ref(null);
const deckPreview = ref(null);
const isLoadingDeckPreview = ref(false);

const totalCards = computed(() => cards.value.reduce((sum, card) => sum + card.quantity, 0));
const uniqueCards = computed(() => cards.value.length);
const commanderCount = computed(() => cards.value.filter(card => card.isCommander).length);
const activeDeckRecord = computed(() => decks.value.find(deck => deck._id === activeDeckId.value)?.record);
const shareUrl = computed(() => `${window.location.origin}/decks/${activeDeckId.value}`);
const canChangePrint = computed(() => Boolean(
  user.value && activeDeckId.value && previewDeckCard.value && cards.value.includes(previewDeckCard.value)
));

onMounted(() => {
  if (!sharedDeckId) restoreSession();
});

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
  deckStatus.value = "draft";
  cards.value = [];
  notice.value = "You are signed out.";
}

function startPlaytest() {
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
  if (isLoadingSavedDeck.value) return;
  const existing = cards.value.find((item) => item.scryfallId === card.id);
  if (existing) {
    if (existing.quantity < 99) existing.quantity += 1;
    existing.oracleText = card.oracleText || existing.oracleText || "";
    existing.faces = card.faces || existing.faces || [];
    existing.manaCost = card.mana_cost ?? existing.manaCost ?? "";
    existing.manaValue = card.mana_value ?? existing.manaValue ?? null;
    existing.keywords = card.keywords || existing.keywords || [];
    existing.rarity = card.rarity || existing.rarity || "";
    existing.set = card.set || existing.set || "";
    existing.setName = card.setName || existing.setName || "";
    existing.producedMana = card.producedMana || existing.producedMana || [];
    existing.power = card.power ?? existing.power ?? null;
    existing.toughness = card.toughness ?? existing.toughness ?? null;
    existing.loyalty = card.loyalty ?? existing.loyalty ?? null;
    existing.defense = card.defense ?? existing.defense ?? null;
    existing.colors = card.colors || existing.colors || [];
    existing.colorIdentity = card.color_identity || existing.colorIdentity || [];
    existing.metadataSource = "scryfall";
    return;
  }
  cards.value.push(createDeckCard(card, 1));
}

function createDeckCard(card, quantity) {
  return {
    scryfallId: card.id,
    name: card.name,
    imageUrl: card.imageUrl || "",
    typeLine: card.type_line || "",
    manaCost: card.mana_cost || "",
    manaValue: card.mana_value ?? null,
    keywords: card.keywords || [],
    rarity: card.rarity || "",
    set: card.set || "",
    setName: card.setName || "",
    producedMana: card.producedMana || [],
    power: card.power ?? null,
    toughness: card.toughness ?? null,
    loyalty: card.loyalty ?? null,
    defense: card.defense ?? null,
    colors: card.colors || [],
    colorIdentity: card.color_identity || [],
    metadataSource: "scryfall",
    oracleText: card.oracleText || "",
    faces: card.faces || [],
    faceIndex: 0,
    quantity,
    isCommander: false
  };
}

function toggleCommander(card) {
  toggleCommanderSelection(cards.value, card);
}

function showCardPreview(card) {
  if (!card.imageUrl) return;
  previewCard.value = card;
  previewDeckCard.value = cards.value.includes(card) ? card : null;
  if (previewDeckCard.value && !printLookupIds.has(card)) {
    printLookupIds.set(card, card.scryfallId);
  }
  printOptions.value = [];
  printError.value = "";
  isPrintSelectorOpen.value = false;
  const scrollPosition = { left: window.scrollX, top: window.scrollY };
  nextTick(() => {
    const dialog = previewDialog.value;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    dialog.querySelector(".card-preview-close")?.focus({ preventScroll: true });
    window.scrollTo({ ...scrollPosition, behavior: "instant" });
  });
}

function closeCardPreview() {
  previewDialog.value?.close();
}

async function explainPreviewCard() {
  const card = previewCard.value;
  if (!card || isExplainingCard.value) return;
  cardExplanation.value = "";
  cardExplanationError.value = "";
  cardExplanationDialog.value?.showModal();
  isExplainingCard.value = true;
  try {
    const { explanation } = await explainCardRules({
      scryfallId: card.scryfallId || card.id,
      name: card.name,
      imageUrl: card.imageUrl || "",
      manaCost: card.manaCost ?? card.mana_cost ?? "",
      manaValue: card.manaValue ?? card.mana_value ?? null,
      colors: card.colors || [],
      colorIdentity: card.colorIdentity || card.color_identity || [],
      keywords: card.keywords || [],
      rarity: card.rarity || "",
      set: card.set || "",
      setName: card.setName || "",
      producedMana: card.producedMana || [],
      typeLine: card.typeLine || card.type_line || "",
      power: card.power ?? null,
      toughness: card.toughness ?? null,
      loyalty: card.loyalty ?? null,
      defense: card.defense ?? null,
      oracleText: card.oracleText || "",
      faces: card.faces || [],
      faceIndex: card.faceIndex || 0
    });
    cardExplanation.value = explanation;
  } catch (caught) {
    cardExplanationError.value = caught.message || "Could not explain this card right now.";
  } finally {
    isExplainingCard.value = false;
  }
}

async function openPrintSelector() {
  if (!canChangePrint.value || isLoadingPrints.value || isSaving.value) return;
  if (isPrintSelectorOpen.value) {
    isPrintSelectorOpen.value = false;
    return;
  }
  isPrintSelectorOpen.value = true;
  printOptions.value = [];
  printError.value = "";
  isLoadingPrints.value = true;
  try {
    const lookupId = printLookupIds.get(previewDeckCard.value) || previewDeckCard.value.scryfallId;
    printOptions.value = await getDeckCardPrints(activeDeckId.value, lookupId);
    if (!printOptions.value.length) printError.value = "No other prints were found for this card.";
  } catch (caught) {
    printError.value = `Couldn't load card prints: ${caught.message}`;
  } finally {
    isLoadingPrints.value = false;
  }
}

function selectPrint(print) {
  if (!canChangePrint.value || isSaving.value) return;
  Object.assign(previewDeckCard.value, {
    scryfallId: print.id,
    name: print.name,
    imageUrl: print.imageUrl,
    typeLine: print.type_line,
    manaCost: print.mana_cost,
    manaValue: print.mana_value,
    keywords: print.keywords,
    rarity: print.rarity,
    set: print.set,
    setName: print.setName,
    producedMana: print.producedMana,
    power: print.power,
    toughness: print.toughness,
    loyalty: print.loyalty,
    defense: print.defense,
    colors: print.colors,
    colorIdentity: print.color_identity,
    metadataSource: "scryfall",
    oracleText: print.oracleText,
    faces: print.faces
  });
  previewCard.value = previewDeckCard.value;
  isPrintSelectorOpen.value = false;
  notice.value = `Changed ${print.name} to its ${print.setName} print. Save the deck to keep this change.`;
  error.value = "";
}

async function copyShareLink() {
  try {
    await copyText(shareUrl.value);
    notice.value = "Share link copied.";
    error.value = "";
  } catch {
    error.value = "Could not copy the share link. Open the share page to copy its address manually.";
  }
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
  if (isLoadingSavedDeck.value) return;
  activeDeckId.value = "";
  deckName.value = "Untitled deck";
  deckStatus.value = "draft";
  cards.value = [];
  notice.value = "New deck started.";
  error.value = "";
}

function openImport() {
  importText.value = "";
  importError.value = "";
  nextTick(() => {
    if (!importDialog.value?.open) importDialog.value?.showModal();
  });
}

function closeImport() {
  importDialog.value?.close();
}

async function importDeck() {
  importError.value = "";
  let entries;
  try {
    entries = parseImportText(importText.value);
  } catch (caught) {
    importError.value = caught.message;
    return;
  }

  isImporting.value = true;
  error.value = "";
  notice.value = "";
  try {
    const response = await importCards(entries.map(entry => entry.set
      ? { set: entry.set, collector_number: entry.collectorNumber }
      : { name: entry.name }));
    const matches = entries.map(entry => ({
      entry,
      card: matchImportedCard(entry, response.data)
    }));
    const importedCards = matches
      .filter(match => match.card)
      .map(({ entry, card }) => createDeckCard(card, entry.quantity));
    if (!importedCards.length) {
      importError.value = "Scryfall could not find any of these card names. Check the names and try again.";
      return;
    }

    const missingNames = matches
      .filter(match => !match.card)
      .map(({ entry }) => entry.name);
    activeDeckId.value = "";
    deckName.value = "Imported deck";
    deckStatus.value = "draft";
    cards.value = importedCards;
    const importedCount = importedCards.reduce((sum, card) => sum + card.quantity, 0);
    const missingSummary = missingNames.length
      ? ` Not found: ${missingNames.slice(0, 5).join(", ")}${missingNames.length > 5 ? `, and ${missingNames.length - 5} more` : ""}.`
      : "";
    notice.value = `Imported ${importedCount} cards into a new deck.${missingSummary}`;
    closeImport();
  } catch (caught) {
    importError.value = caught.message;
  } finally {
    isImporting.value = false;
  }
}

async function selectDeck(event) {
  const id = event.target.value;
  if (!id || isLoadingSavedDeck.value) return;
  loadingDeckId.value = id;
  isLoadingSavedDeck.value = true;
  activeDeckId.value = "";
  deckName.value = "Untitled deck";
  deckStatus.value = "draft";
  cards.value = [];
  error.value = "";
  notice.value = "";
  try {
    const deck = await getDeck(id);
    activeDeckId.value = deck._id;
    deckName.value = deck.name;
    deckStatus.value = deck.status || "draft";
    cards.value = normalizeCommanderSelection(deck.cards);
    notice.value = `Loaded "${deck.name}".`;
  } catch (caught) {
    error.value = caught.message;
  } finally {
    isLoadingSavedDeck.value = false;
    loadingDeckId.value = "";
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
      status: deckStatus.value,
      cards: cards.value
    });
    activeDeckId.value = deck._id;
    deckStatus.value = deck.status || deckStatus.value;
    for (const card of cards.value) printLookupIds.set(card, card.scryfallId);
    notice.value = "Deck saved.";
    await loadDecks();
  } catch (caught) {
    error.value = `Couldn't save your deck: ${caught.message}`;
  } finally {
    isSaving.value = false;
  }
}

async function deleteCurrentDeck() {
  if (!user.value || !activeDeckId.value || isDeletingDeck.value) return;
  const deckId = activeDeckId.value;
  const selectedDeck = decks.value.find(deck => deck._id === deckId);
  const name = selectedDeck?.name || deckName.value;
  if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;

  isDeletingDeck.value = true;
  error.value = "";
  notice.value = "";
  try {
    await deleteDeck(deckId);
    decks.value = decks.value.filter(deck => deck._id !== deckId);
    activeDeckId.value = "";
    deckName.value = "Untitled deck";
    deckStatus.value = "draft";
    cards.value = [];
    notice.value = `Deleted "${name}".`;
  } catch (caught) {
    error.value = `Couldn't delete your deck: ${caught.message}`;
  } finally {
    isDeletingDeck.value = false;
  }
}

async function searchForDecks() {
  if (!deckSearchQuery.value.trim()) return;
  isSearchingDecks.value = true;
  error.value = "";
  notice.value = "";
  try {
    deckSearchResults.value = await searchDecks(deckSearchQuery.value.trim());
    if (!deckSearchResults.value.length) notice.value = "No decks found. Try a different search.";
  } catch (caught) {
    error.value = caught.message;
    deckSearchResults.value = [];
  } finally {
    isSearchingDecks.value = false;
  }
}

async function toggleDeckPreview(deck) {
  if (expandedDeckId.value === deck.id) {
    expandedDeckId.value = null;
    deckPreview.value = null;
    return;
  }
  
  isLoadingDeckPreview.value = true;
  error.value = "";
  try {
    const fullDeck = await getPlayerDeck(deck.ownerId, deck.id);
    deckPreview.value = fullDeck;
    expandedDeckId.value = deck.id;
  } catch (caught) {
    error.value = `Couldn't load deck: ${caught.message}`;
  } finally {
    isLoadingDeckPreview.value = false;
  }
}

async function copyDeckToCollection(deckId) {
  if (!user.value) {
    notice.value = "Sign in to copy decks to your collection.";
    openAuth("login");
    return;
  }
  isCopyingDeck.value = true;
  error.value = "";
  notice.value = "";
  try {
    const copiedDeck = await copyDeck(deckId);
    notice.value = `Deck "${copiedDeck.name}" added to your collection.`;
    await loadDecks();
    expandedDeckId.value = null;
    deckPreview.value = null;
  } catch (caught) {
    error.value = caught.message;
  } finally {
    isCopyingDeck.value = false;
  }
}
</script>

<template>
  <SharedDeckPage v-if="sharedDeckId" :deck-id="sharedDeckId" />
  <PlaytestBoard
    v-else-if="playtestDeck"
    :deck="playtestDeck"
    :local-decks="decks"
    :local-player="user"
    :is-authenticated="Boolean(user)"
    @exit="playtestDeck = null"
    @game-result="loadDecks"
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
        <section class="panel search-panel" aria-labelledby="card-search-title">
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
              <button class="add-button" type="button" :aria-label="`Add ${card.name} to deck`" :disabled="isLoadingSavedDeck" @click="addCard(card)">+</button>
            </li>
          </ul>
        </section>

        <section class="panel deck-panel" aria-labelledby="deck-title" :aria-busy="isLoadingSavedDeck || isDeletingDeck">
          <div class="panel-heading">
            <div class="section-number">02</div>
            <div>
              <h2 id="deck-title">Your deck</h2>
              <p>Make a list and save your build</p>
            </div>
            <button class="text-button import-trigger" type="button" :disabled="isLoadingSavedDeck || isDeletingDeck" @click="openImport">Import</button>
            <button class="text-button new-deck-button" type="button" :disabled="isLoadingSavedDeck || isDeletingDeck" @click="newDeck">+ New deck</button>
          </div>

          <div class="saved-decks">
            <label for="saved-deck">SAVED DECKS</label>
            <select id="saved-deck" :value="isLoadingSavedDeck ? loadingDeckId : activeDeckId" :disabled="!user || isLoadingSavedDeck || isDeletingDeck" @change="selectDeck">
              <option value="">{{ user ? "Choose a deck to load…" : "Sign in to load saved decks…" }}</option>
              <option v-for="deck in decks" :key="deck._id" :value="deck._id">{{ deck.name }} ({{ deck.status || "draft" }})</option>
            </select>
            <button
              v-if="activeDeckId"
              class="delete-deck-button"
              type="button"
              :disabled="isDeletingDeck || isSaving || isLoadingSavedDeck"
              @click="deleteCurrentDeck"
            >
              {{ isDeletingDeck ? "Deleting…" : "Delete deck" }}
            </button>
          </div>

          <label class="sr-only" for="deck-name">Deck name</label>
          <input id="deck-name" v-model="deckName" class="deck-name-input" :disabled="isLoadingSavedDeck || isDeletingDeck" maxlength="80" placeholder="Name your deck" />

          <div class="deck-visibility">
            <label for="deck-status">VISIBILITY</label>
            <select id="deck-status" v-model="deckStatus" :disabled="isLoadingSavedDeck || isDeletingDeck">
              <option value="draft">Draft · only by link</option>
              <option value="private">Private · only by link</option>
              <option value="public">Public · searchable</option>
            </select>
          </div>

          <div class="deck-stats">
            <div><strong>{{ totalCards }}</strong><span>CARDS</span></div>
            <span class="stats-divider"></span>
            <div><strong>{{ uniqueCards }}</strong><span>UNIQUE</span></div>
          </div>

          <div v-if="activeDeckRecord" class="deck-record-summary" aria-label="Online playtest record">
            <span>ONLINE PLAYTEST RECORD</span>
            <strong>{{ activeDeckRecord.wins }}–{{ activeDeckRecord.losses }}–{{ activeDeckRecord.draws }}</strong>
            <small>{{ activeDeckRecord.winRate === null ? "No games played" : `${Math.round(activeDeckRecord.winRate * 100)}% win rate` }}</small>
          </div>

          <div v-if="isLoadingSavedDeck" class="deck-empty deck-loading" role="status" aria-live="polite">
            <span class="loader" aria-hidden="true"></span>
            <strong>Loading saved deck…</strong>
            <p>Your previous deck has been cleared.</p>
          </div>
          <div v-else-if="!cards.length" class="deck-empty">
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
                  v-if="isLegendaryCreature(card.typeLine)"
                  class="commander-toggle"
                  :class="{ 'is-commander': card.isCommander }"
                  type="button"
                  :aria-pressed="Boolean(card.isCommander)"
                  :disabled="isDeletingDeck || (!card.isCommander && commanderCount >= 2)"
                  :title="!card.isCommander && commanderCount >= 2 ? 'You can select up to two commanders.' : undefined"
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
                <button type="button" :aria-label="`Remove one ${card.name}`" :disabled="isDeletingDeck" @click="changeQuantity(card, -1)">−</button>
                <span>{{ card.quantity }}</span>
                <button type="button" :aria-label="`Add one ${card.name}`" :disabled="isDeletingDeck" @click="changeQuantity(card, 1)">+</button>
              </div>
            </li>
          </ul>

          <div class="deck-footer">
            <button class="playtest-button" type="button" :disabled="isLoadingSavedDeck || isDeletingDeck" @click="startPlaytest">
              {{ cards.length ? "Playtest deck" : "Open playtest" }}
            </button>
            <button class="save-button" type="button" :disabled="isSaving || isLoadingSavedDeck || isDeletingDeck" @click="saveCurrentDeck">
              <span aria-hidden="true">↥</span> {{ isSaving ? "Saving…" : "Save deck" }}
            </button>
            <button v-if="activeDeckId" class="playtest-button share-deck-button" type="button" @click="copyShareLink">
              Copy share link
            </button>
            <a v-if="activeDeckId" class="share-page-link" :href="shareUrl" target="_blank" rel="noreferrer">Open share page ↗</a>
            <p>{{ user ? `Signed in as ${user.username}` : "Sign in to save decks to your account" }}</p>
          </div>
        </section>

        <section class="panel deck-search-panel" aria-labelledby="deck-search-title">
          <div class="panel-heading">
            <div class="section-number">03</div>
            <div>
              <h2 id="deck-search-title">Find other decks</h2>
              <p>Search community decks to copy</p>
            </div>
          </div>

          <form class="search-form" @submit.prevent="searchForDecks">
            <label class="sr-only" for="deck-search">Search decks</label>
            <span class="search-icon" aria-hidden="true">⌕</span>
            <input id="deck-search" v-model="deckSearchQuery" placeholder="Deck name…" />
            <button class="search-button" type="submit" :disabled="isSearchingDecks || !deckSearchQuery.trim()">
              {{ isSearchingDecks ? "Searching…" : "Search" }}
            </button>
          </form>

          <div v-if="deckSearchResults.length" class="results-meta">
            <span>{{ deckSearchResults.length }} decks</span>
          </div>

          <div v-if="isSearchingDecks && !deckSearchResults.length" class="empty-state">
            <span class="loader" aria-hidden="true"></span>
            <p>Searching the community…</p>
          </div>
          <div v-else-if="!deckSearchResults.length" class="empty-state">
            <span class="empty-symbol" aria-hidden="true">✳</span>
            <p>Search for a deck to find community builds.</p>
          </div>
          <ul v-else class="result-list deck-results-list">
            <li v-for="deck in deckSearchResults" :key="deck.id" class="result-deck" :class="{ 'is-expanded': expandedDeckId === deck.id }">
              <div class="deck-result-header">
                <div class="deck-card-thumb deck-result-thumb">
                  <button
                    v-if="deck.previewCard?.imageUrl"
                    class="card-image-button"
                    type="button"
                    :aria-label="`Show image of ${deck.previewCard.name}`"
                    @click="showCardPreview(deck.previewCard)"
                  >
                    <img :src="deck.previewCard.imageUrl" alt="" loading="lazy" />
                  </button>
                  <span v-else aria-hidden="true">✳</span>
                </div>
                <div class="deck-result-info">
                  <button
                    class="deck-name-button"
                    type="button"
                    :aria-expanded="expandedDeckId === deck.id"
                    :aria-label="`View cards in ${deck.name}`"
                    @click="toggleDeckPreview(deck)"
                  >
                    <strong>{{ deck.name }}</strong>
                    <span class="expand-icon" aria-hidden="true">{{ expandedDeckId === deck.id ? '▼' : '▶' }}</span>
                  </button>
                  <div class="deck-meta">
                    <span class="deck-owner">by {{ deck.owner }}</span>
                    <small>Updated {{ new Date(deck.updatedAt).toLocaleDateString() }}</small>
                  </div>
                </div>
                <div class="deck-result-actions">
                  <button
                    class="copy-button"
                    type="button"
                    :aria-label="`Copy ${deck.name} to your collection`"
                    :disabled="isCopyingDeck"
                    @click="copyDeckToCollection(deck.id)"
                  >
                    {{ isCopyingDeck ? "Copying…" : "Copy" }}
                  </button>
                  <a class="copy-button details-button" :href="`/decks/${deck.id}`" target="_blank" rel="noreferrer" :aria-label="`Open ${deck.name} details and share page`">
                    Details
                  </a>
                </div>
              </div>

              <div v-if="expandedDeckId === deck.id" class="deck-preview">
                <div v-if="isLoadingDeckPreview" class="preview-loading">
                  <span class="loader" aria-hidden="true"></span>
                  <p>Loading deck cards…</p>
                </div>
                <div v-else-if="deckPreview">
                  <div class="preview-stats">
                    <strong>{{ deckPreview.cards.reduce((sum, card) => sum + card.quantity, 0) }}</strong> cards
                    <span class="stats-divider"></span>
                    <strong>{{ deckPreview.cards.length }}</strong> unique
                  </div>
                  <ul v-if="deckPreview.cards.length" class="deck-preview-cards">
                    <li v-for="card in deckPreview.cards" :key="card.scryfallId" class="preview-card-item">
                      <div class="preview-card-info">
                        <span class="card-quantity">{{ card.quantity }}×</span>
                        <button
                          v-if="card.imageUrl"
                          class="card-name-button"
                          type="button"
                          :aria-label="`Show image of ${card.name}`"
                          @click="showCardPreview(card)"
                        >
                          <strong>{{ card.name }}</strong>
                        </button>
                        <strong v-else>{{ card.name }}</strong>
                        <span class="card-type">{{ card.typeLine }}</span>
                      </div>
                      <span v-if="card.isCommander" class="commander-badge">C</span>
                    </li>
                  </ul>
                  <div v-else class="empty-deck">
                    <p>No cards in this deck</p>
                  </div>
                </div>
              </div>
            </li>
          </ul>
        </section>
      </div>

      <div v-if="error" class="feedback feedback-error" role="alert">{{ error }}</div>
      <div v-else-if="notice" class="feedback feedback-notice" role="status">{{ notice }}</div>

      <dialog ref="importDialog" class="import-dialog" @click.self="closeImport">
        <button class="auth-close" type="button" aria-label="Close import" @click="closeImport">×</button>
        <p class="eyebrow">BUILD FROM A LIST</p>
        <h2>Import cards</h2>
        <p class="import-description">Paste one card per line in a supported format, such as <code>Card Name, count</code>, <code>count Card Name</code>, or <code>count Card Name (SET) collector-number</code>. The format is detected automatically. Matching cards will replace the current list in a new draft deck.</p>
        <form class="import-form" @submit.prevent="importDeck">
          <label for="import-list">Card list</label>
          <textarea
            id="import-list"
            v-model="importText"
            rows="10"
            maxlength="30000"
            placeholder="Lightning Bolt, 4&#10;4 Mountain"
            :disabled="isImporting"
            required
          ></textarea>
          <p v-if="importError" class="import-error" role="alert">{{ importError }}</p>
          <button class="save-button import-submit" type="submit" :disabled="isImporting || !importText.trim()">
            {{ isImporting ? "Searching Scryfall…" : "Import to new deck" }}
          </button>
        </form>
      </dialog>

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
        <div class="card-preview-actions">
          <button
            v-if="previewCard.oracleText || previewCard.faces?.some(face => face.oracleText)"
            class="card-preview-print card-preview-explain"
            type="button"
            :disabled="isExplainingCard"
            @click="explainPreviewCard"
          >{{ isExplainingCard ? "Explaining…" : "Explain rules" }}</button>
          <button
            v-if="canChangePrint"
            class="card-preview-print"
            type="button"
            :disabled="isLoadingPrints || isSaving"
            @click="openPrintSelector"
          >
            {{ isLoadingPrints ? "Loading…" : isPrintSelectorOpen ? "Hide prints" : "Change print" }}
          </button>
          <button class="card-preview-close" type="button" aria-label="Close card preview" @click="closeCardPreview">×</button>
        </div>
        <img :src="previewCard.imageUrl" :alt="previewCard.name" />
        <div v-if="isPrintSelectorOpen" class="print-selector" aria-label="Select a card print">
          <strong>Choose a print</strong>
          <p v-if="isLoadingPrints" class="print-selector-message" role="status">Loading prints…</p>
          <p v-else-if="printError" class="print-selector-message" role="alert">{{ printError }}</p>
          <ul v-else class="print-options">
            <li v-for="print in printOptions" :key="print.id">
              <button type="button" :disabled="isSaving" @click="selectPrint(print)">
                <img v-if="print.imageUrl" :src="print.imageUrl" alt="" loading="lazy" />
                <span>{{ print.setName }} · #{{ print.collectorNumber }}<small>{{ print.releasedAt }}{{ print.language ? ` · ${print.language.toUpperCase()}` : "" }}</small></span>
              </button>
            </li>
          </ul>
        </div>
      </dialog>

      <dialog ref="cardExplanationDialog" class="online-room-dialog card-explanation-dialog" aria-labelledby="card-explanation-title">
        <div class="online-room-dialog-content">
          <p class="player-kicker">AI CARD RULES</p>
          <h2 id="card-explanation-title">Card explanation</h2>
          <p v-if="isExplainingCard" class="card-explanation-status" role="status">Reading the card rules…</p>
          <p v-else-if="cardExplanationError" class="card-explanation-error" role="alert">{{ cardExplanationError }}</p>
          <div v-else class="card-explanation-text" v-html="formattedCardExplanation"></div>
          <small>AI explanations can be incomplete. Check the card's Oracle text and official rules for a ruling.</small>
          <button type="button" class="online-cancel-button" @click="cardExplanationDialog?.close()">Close</button>
        </div>
      </dialog>
    </main>

    <footer class="footer">
      <span>Made for the love of the brew.</span>
      <span>Card data &amp; images via <a href="https://scryfall.com" target="_blank" rel="noreferrer">Scryfall</a></span>
    </footer>
  </div>
</template>
