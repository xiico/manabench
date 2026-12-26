<script setup>
import { computed, nextTick, onMounted, ref } from "vue";
import { getSharedDeck, refreshCardFromScryfall } from "./api";
import { copyText } from "./clipboard";

const props = defineProps({ deckId: { type: String, required: true } });
const deck = ref(null);
const loading = ref(true);
const error = ref("");
const copied = ref(false);
const refreshingCardId = ref("");
const refreshError = ref("");
const refreshErrorCardId = ref("");
const refreshingAll = ref(false);
const refreshAllStatus = ref("");
const refreshAllFailed = ref(false);
const previewCard = ref(null);
const cardImageDialog = ref(null);

const total = computed(() => (deck.value?.cards || []).reduce((sum, card) => sum + card.quantity, 0));
const lands = computed(() => (deck.value?.cards || []).reduce((sum, card) => sum + (isLand(card) ? card.quantity : 0), 0));
const creatures = computed(() => (deck.value?.cards || []).reduce((sum, card) => sum + (isCreature(card) ? card.quantity : 0), 0));
const missingDataCount = computed(() => (deck.value?.cards || []).filter(cardNeedsMetadata).length);
const typeBreakdown = computed(() => {
  const counts = new Map([
    ["creature", { key: "creature", label: "Creatures", count: 0 }],
    ["land", { key: "land", label: "Lands", count: 0 }],
    ["instant", { key: "instant", label: "Instants", count: 0 }],
    ["sorcery", { key: "sorcery", label: "Sorceries", count: 0 }],
    ["artifact", { key: "artifact", label: "Artifacts", count: 0 }],
    ["enchantment", { key: "enchantment", label: "Enchantments", count: 0 }],
    ["planeswalker", { key: "planeswalker", label: "Planeswalkers", count: 0 }],
    ["battle", { key: "battle", label: "Battles", count: 0 }],
    ["other", { key: "other", label: "Other", count: 0 }]
  ]);
  for (const card of deck.value?.cards || []) {
    const category = counts.get(cardType(card));
    category.count += card.quantity;
  }
  return [...counts.values()].filter(category => category.count > 0);
});
const curve = computed(() => {
  const counts = new Map();
  for (const card of deck.value?.cards || []) {
    if (isLand(card) || !Number.isFinite(card.manaValue)) continue;
    const label = card.manaValue >= 6 ? "6+" : String(card.manaValue);
    counts.set(label, (counts.get(label) || 0) + card.quantity);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => curveValue(a.label) - curveValue(b.label));
});
const maxCurveCount = computed(() => Math.max(1, ...curve.value.map((entry) => entry.count)));
const groupedCards = computed(() => {
  const all = deck.value?.cards || [];
  return [
    { title: "Lands", cards: all.filter(isLand) },
    { title: "Spells", cards: all.filter((card) => !isLand(card)) }
  ].filter((group) => group.cards.length);
});
const noncreatures = computed(() => Math.max(0, total.value - creatures.value));
const creaturePercent = computed(() => total.value ? Math.round(creatures.value / total.value * 100) : 0);
const landPercent = computed(() => total.value ? Math.round(lands.value / total.value * 100) : 0);
const colorIdentity = computed(() => {
  const order = ["W", "U", "B", "R", "G"];
  return [...new Set((deck.value?.cards || []).flatMap((card) => card.colorIdentity || []))]
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
});

onMounted(loadDeck);

function isLand(card) {
  return /\bLand\b/i.test(card.typeLine || "");
}

function isCreature(card) {
  return /\bCreature\b/i.test(card.typeLine || "");
}

function cardType(card) {
  const typeLine = card.typeLine || "";
  if (/\bCreature\b/i.test(typeLine)) return "creature";
  if (/\bLand\b/i.test(typeLine)) return "land";
  if (/\bInstant\b/i.test(typeLine)) return "instant";
  if (/\bSorcery\b/i.test(typeLine)) return "sorcery";
  if (/\bArtifact\b/i.test(typeLine)) return "artifact";
  if (/\bEnchantment\b/i.test(typeLine)) return "enchantment";
  if (/\bPlaneswalker\b/i.test(typeLine)) return "planeswalker";
  if (/\bBattle\b/i.test(typeLine)) return "battle";
  return "other";
}

function cardNeedsMetadata(card) {
  return !card.name || !card.imageUrl || !card.typeLine || typeof card.manaCost !== "string" ||
    !Number.isFinite(card.manaValue) || !Array.isArray(card.colors) || !Array.isArray(card.colorIdentity) ||
    typeof card.oracleText !== "string" || !Array.isArray(card.faces) ||
    (/\bPlaneswalker\b/i.test(card.typeLine || "") && (typeof card.loyalty !== "string" || !card.loyalty)) ||
    (isCreature(card) && (typeof card.power !== "string" || typeof card.toughness !== "string"));
}

function cardName(card) {
  return card.name || `Unknown card (${card.scryfallId})`;
}

function curveValue(label) {
  return label === "6+" ? 6 : Number(label);
}

function showCardImage(card) {
  previewCard.value = card;
  nextTick(() => {
    if (!cardImageDialog.value?.open) cardImageDialog.value?.showModal();
  });
}

function closeCardImage() {
  cardImageDialog.value?.close();
}

async function loadDeck() {
  try {
    deck.value = await getSharedDeck(props.deckId);
    document.title = `${deck.value.name} — ManaBench`;
  } catch (caught) {
    error.value = caught.message;
  } finally {
    loading.value = false;
  }
}

async function copyLink() {
  try {
    await copyText(window.location.href);
    copied.value = true;
    window.setTimeout(() => { copied.value = false; }, 1800);
  } catch {
    error.value = "Could not copy the share link. Copy the page address from your browser instead.";
  }
}

async function refreshMetadata(card) {
  refreshingCardId.value = card.scryfallId;
  refreshError.value = "";
  refreshErrorCardId.value = "";
  try {
    const refreshedCard = await refreshCardFromScryfall(props.deckId, card.scryfallId);
    const cardIndex = deck.value.cards.findIndex((item) => item.scryfallId === card.scryfallId);
    if (cardIndex >= 0) deck.value.cards.splice(cardIndex, 1, refreshedCard);
  } catch (caught) {
    refreshError.value = `Couldn't fetch ${cardName(card)} from Scryfall: ${caught.message}`;
    refreshErrorCardId.value = card.scryfallId;
  } finally {
    refreshingCardId.value = "";
  }
}

async function refreshAllMissingMetadata() {
  if (!deck.value?.isOwner || refreshingAll.value) return;
  const incompleteCards = deck.value.cards.filter(cardNeedsMetadata);
  let updatedCount = 0;
  const failures = [];
  refreshingAll.value = true;
  refreshAllStatus.value = "";
  refreshAllFailed.value = false;

  for (const [index, card] of incompleteCards.entries()) {
    refreshingCardId.value = card.scryfallId;
    try {
      const refreshedCard = await refreshCardFromScryfall(props.deckId, card.scryfallId);
      const cardIndex = deck.value.cards.findIndex((item) => item.scryfallId === card.scryfallId);
      if (cardIndex >= 0) deck.value.cards.splice(cardIndex, 1, refreshedCard);
      if (cardNeedsMetadata(refreshedCard)) failures.push(`${cardName(card)}: Scryfall data is still incomplete`);
      else updatedCount += 1;
    } catch (caught) {
      failures.push(`${cardName(card)}: ${caught.message}`);
    }
    if (index < incompleteCards.length - 1) {
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
  }

  refreshingCardId.value = "";
  refreshingAll.value = false;
  refreshAllFailed.value = failures.length > 0;
  refreshAllStatus.value = failures.length
    ? `Updated ${updatedCount}; couldn't complete: ${failures.join("; ")}.`
    : `Updated ${updatedCount} ${updatedCount === 1 ? "card" : "cards"} from Scryfall.`;
}
</script>

<template>
  <div class="shared-page">
    <header class="shared-topbar">
      <a class="brand" href="/" aria-label="ManaBench home">
        <span class="brand-mark" aria-hidden="true">M</span>
        <span>mana<span class="brand-light">bench</span></span>
      </a>
      <a class="shared-back" href="/">Build a deck <span aria-hidden="true">↗</span></a>
    </header>

    <main v-if="loading" class="shared-state" aria-live="polite">
      <span class="loader" aria-hidden="true"></span><p>Loading deck…</p>
    </main>
    <main v-else-if="error && !deck" class="shared-state">
      <p class="eyebrow">DECK UNAVAILABLE</p><h1>This deck link can't be opened.</h1>
      <p>{{ error }}</p><a class="shared-back" href="/">Return to ManaBench</a>
    </main>
    <main v-else-if="deck" class="shared-content">
      <section class="shared-hero">
        <div>
          <p class="eyebrow">SHARED DECK · {{ deck.status === "public" ? "PUBLIC" : `${deck.status.toUpperCase()} LINK` }}</p>
          <h1>{{ deck.name }}</h1>
          <p class="shared-byline">Built by <strong>{{ deck.owner }}</strong><span aria-hidden="true">·</span> Updated {{ new Date(deck.updatedAt).toLocaleDateString() }}</p>
          <div v-if="colorIdentity.length" class="shared-color-identity" aria-label="Deck color identity">
            <span v-for="color in colorIdentity" :key="color" :class="`identity-${color.toLowerCase()}`">{{ color }}</span>
            <small>COLOR IDENTITY</small>
          </div>
        </div>
        <button class="save-button shared-copy" type="button" @click="copyLink">
          <span aria-hidden="true">↗</span> {{ copied ? "Link copied" : "Share deck" }}
        </button>
      </section>

      <section class="shared-metrics" aria-label="Deck overview">
        <article><span>MAIN DECK</span><strong>{{ total }}</strong><small>{{ deck.cards.length }} unique cards</small></article>
        <article><span>LANDS</span><strong>{{ lands }}</strong><small>{{ landPercent }}% of deck</small></article>
        <article><span>CREATURES</span><strong>{{ creatures }}</strong><small>{{ creaturePercent }}% of deck</small></article>
        <article><span>NONCREATURES</span><strong>{{ noncreatures }}</strong><small>includes lands</small></article>
      </section>

      <section class="shared-analysis" aria-label="Deck statistics">
        <article class="analysis-card curve-card">
          <div class="analysis-heading"><div><p class="eyebrow">MANA DISTRIBUTION</p><h2>Mana curve</h2></div><span>nonlands · by mana value</span></div>
          <div v-if="curve.length" class="curve-chart" role="img" :aria-label="`Mana curve: ${curve.map((item) => `${item.label} mana value ${item.count} cards`).join(', ')}`">
            <div v-for="item in curve" :key="item.label" class="curve-column">
              <strong>{{ item.count }}</strong>
              <div class="curve-track"><span :style="{ height: `${Math.max(6, item.count / maxCurveCount * 100)}%` }"></span></div>
              <small>{{ item.label }}</small>
            </div>
          </div>
          <p v-else class="chart-empty">No mana value data available yet.</p>
          <div v-if="missingDataCount" class="missing-data-actions">
            <p class="metadata-note">{{ missingDataCount }} {{ missingDataCount === 1 ? "card has" : "cards have" }} incomplete metadata; statistics may be partial.</p>
            <button
              v-if="deck.isOwner"
              class="scryfall-refresh-button"
              type="button"
              :disabled="refreshingAll || Boolean(refreshingCardId)"
              @click="refreshAllMissingMetadata"
            >
              {{ refreshingAll ? "Fetching missing cards…" : "Fetch all missing data" }}
            </button>
          </div>
          <p v-if="refreshAllStatus" class="batch-refresh-status" :class="{ 'has-errors': refreshAllFailed }" :role="refreshAllFailed ? 'alert' : 'status'">{{ refreshAllStatus }}</p>
        </article>

        <article class="analysis-card split-card">
          <div class="analysis-heading"><div><p class="eyebrow">CARD TYPE MIX</p><h2>By card type</h2></div></div>
          <div class="type-breakdown-bar" role="img" :aria-label="typeBreakdown.map(type => `${type.label}: ${type.count}`).join(', ')">
            <span
              v-for="type in typeBreakdown"
              :key="type.key"
              :class="`type-segment-${type.key}`"
              :style="{ width: `${total ? type.count / total * 100 : 0}%` }"
              :title="`${type.label}: ${type.count}`"
            ></span>
          </div>
          <div class="type-breakdown-legend">
            <span v-for="type in typeBreakdown" :key="type.key">
              <i :class="`type-dot-${type.key}`"></i>{{ type.label }} <strong>{{ type.count }}</strong>
            </span>
          </div>
          <p class="type-breakdown-note">Each card is counted once by its primary type.</p>
        </article>
      </section>

      <section class="shared-list-section">
        <div class="list-heading"><div><p class="eyebrow">THE FULL LIST</p><h2>Decklist</h2></div><span>{{ total }} cards</span></div>
        <div class="shared-card-groups">
          <section v-for="group in groupedCards" :key="group.title" class="shared-card-group">
            <h3>{{ group.title }}<span>{{ group.cards.reduce((sum, card) => sum + card.quantity, 0) }}</span></h3>
            <ul class="shared-card-list">
              <li v-for="card in group.cards" :key="card.scryfallId" class="shared-card-entry">
                <div class="shared-card-row">
                  <span class="shared-card-quantity">{{ card.quantity }}×</span>
                  <button
                    v-if="card.imageUrl"
                    class="shared-card-image-button"
                    type="button"
                    :aria-label="`Enlarge image of ${cardName(card)}`"
                    @click="showCardImage(card)"
                  >
                    <img :src="card.imageUrl" alt="" loading="lazy" />
                  </button>
                  <span class="shared-card-name"><strong>{{ cardName(card) }}</strong><small>{{ card.typeLine || "Card type unavailable" }}</small></span>
                  <span class="shared-card-cost">{{ card.manaCost || (isLand(card) ? "—" : "Cost unknown") }}</span>
                  <span v-if="card.isCommander" class="commander-badge">C</span>
                  <button
                    v-if="deck.isOwner && cardNeedsMetadata(card)"
                    class="scryfall-refresh-button"
                    type="button"
                    :disabled="Boolean(refreshingCardId)"
                    @click="refreshMetadata(card)"
                  >
                    {{ refreshingCardId === card.scryfallId ? "Fetching…" : "Fetch from Scryfall" }}
                  </button>
                </div>
                <p v-if="refreshErrorCardId === card.scryfallId" class="scryfall-refresh-error" role="alert">{{ refreshError }}</p>
              </li>
            </ul>
          </section>
          <p v-if="!deck.cards.length" class="chart-empty">This decklist is empty.</p>
        </div>
      </section>
      <p v-if="error" class="feedback feedback-error" role="alert">{{ error }}</p>
      <footer class="shared-footer">Card data &amp; images via <a href="https://scryfall.com" target="_blank" rel="noreferrer">Scryfall</a></footer>
    </main>
    <dialog
      v-if="previewCard"
      ref="cardImageDialog"
      class="card-preview-dialog"
      :aria-label="`Card image: ${previewCard.name}`"
      @click.self="closeCardImage"
      @close="previewCard = null"
    >
      <button class="card-preview-close" type="button" aria-label="Close card image" @click="closeCardImage">×</button>
      <img :src="previewCard.imageUrl" :alt="previewCard.name" />
    </dialog>
  </div>
</template>
