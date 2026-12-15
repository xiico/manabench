# Deck Search and Copy Feature

## Overview

The deck search and copy feature allows users to search for decks created by other users and copy them to their own collection. This enables deck sharing and community deck discovery.

## Features

### 1. Search for User-Created Decks

Users can search for decks by name using a dedicated search interface on the main page. The search:
- Performs a case-insensitive search across all decks in the database
- Returns up to 50 matching results
- Shows the deck name, owner username, and last update date
- Requires user authentication

**API Endpoint:**
```
GET /api/decks/search?name={query}
```

**Response:**
```json
[
  {
    "id": "deck_id",
    "name": "Deck Name",
    "owner": "username",
    "ownerId": "user_id",
    "updatedAt": "2024-01-15T10:30:00.000Z"
  }
]
```

### 2. Preview Deck Cards Before Copying

Users can click on a deck name to expand it and inspect all cards before deciding to copy:
- Click the deck name to toggle the preview
- Shows total card count and unique cards count
- Displays all cards in read-only format with:
  - Card name and type line
  - Quantity (number of copies)
  - Commander indicator if applicable
- Smooth expand/collapse with visual indicator
- Preview loads asynchronously without blocking the UI

**API Endpoint (Used for Preview):**
```
GET /api/players/{playerId}/decks/{deckId}
```

**Response:**
```json
{
  "id": "deck_id",
  "name": "Deck Name",
  "cards": [
    {
      "scryfallId": "card_id",
      "name": "Card Name",
      "quantity": 2,
      "typeLine": "Card Type",
      "isCommander": false,
      ...
    }
  ]
}
```

### 3. Copy Decks to Collection

Users can copy any deck they find to their personal collection. When copied:
- A new deck is created with the same cards as the original
- The copied deck is renamed to "{original_name} (copy)"
- The copied deck becomes the user's own deck that can be edited and saved
- Copy button is always visible for quick action
- After copying, the preview automatically closes
- Requires user authentication

**API Endpoint:**
```
POST /api/decks/{deckId}/copy
```

**Response:**
```json
{
  "_id": "new_deck_id",
  "ownerId": "current_user_id",
  "name": "Original Name (copy)",
  "cards": [
    {
      "scryfallId": "card_id",
      "name": "Card Name",
      "quantity": 2,
      "typeLine": "Card Type",
      ...
    }
  ],
  "createdAt": "2024-01-15T10:30:00.000Z",
  "updatedAt": "2024-01-15T10:30:00.000Z"
}
```

## UI Changes

### New Deck Search Panel

A new third panel has been added to the main workspace:

- **Title:** "Find other decks"
- **Subtitle:** "Search community decks to copy"
- **Search Form:** Text input to search deck names
- **Results:** List of matching decks with:
  - **Clickable deck name** - Expands to show all cards in the deck
  - Owner username and last updated date
  - Copy button (always visible)

### Deck Preview

When you click on a deck name, it expands to show:

- **Deck stats:** Total cards and unique card count
- **Card list (read-only):**
  - Quantity indicator (e.g., "2×")
  - Card name and type line
  - Commander badge (if applicable)
  - Hover dimmed for subtle appearance
  - No editing capabilities in preview

- **Expand/Collapse:** Visual arrow indicator shows current state
- **Loading state:** Shows while fetching deck data
- **Copy button:** Remains visible for quick copying after preview

### Responsive Design

On smaller screens (< 1400px width), the deck search panel moves to a new row below the other panels to maintain usability.

The preview section scales nicely with the deck name on all screen sizes.

## Usage

### For End Users

1. Sign in to your account
2. Navigate to the main workspace page
3. In the "Find other decks" section (Panel 03), enter a deck name or partial name
4. Click "Search" to see matching decks
5. **Click the deck name to preview** all cards before copying
   - See total cards, unique count, and all card details
   - Cards are displayed in read-only format
   - Scroll through the list to review the entire deck
6. Click the "Copy" button to add the deck to your collection
7. The copied deck will appear in your "Saved Decks" dropdown
8. You can then modify and save the deck as your own

### For Developers

#### Backend Implementation

The feature is implemented in `server/src/routes/decks.js`:

**Search Endpoint:**
- Uses MongoDB regex search for case-insensitive matching
- Fetches user data to include owner usernames
- Returns results sorted by update date (newest first)
- Limited to 50 results to prevent performance issues

**Copy Endpoint:**
- Validates the deck ID using MongoDB ObjectId validation
- Fetches the original deck
- Creates a new deck with copied card data
- Automatically appends "(copy)" to the deck name
- Returns the newly created deck

Both endpoints require authentication via JWT token.

#### Frontend Implementation

The feature is implemented in `client/src/App.vue` and `client/src/api.js`:

**API Functions:**
- `searchDecks(query)` - Searches for decks by name
- `copyDeck(deckId)` - Copies a deck to the current user's collection

**Vue Component:**
- `deckSearchQuery` - Input field for search query
- `deckSearchResults` - Array of search results
- `isSearchingDecks` - Loading state for search
- `isCopyingDeck` - Loading state for copy operation
- `searchForDecks()` - Performs the search
- `copyDeckToCollection(deckId)` - Copies a deck

**Styling:**
- `.deck-search-panel` - Main panel container
- `.deck-results-list` - Results list styling
- `.result-deck` - Individual deck result item
- `.copy-button` - Copy action button

## Testing

### Manual Testing Steps

1. Create multiple user accounts with sample decks
2. Sign in as User A and create a test deck named "Test Mono Red"
3. Sign in as User B
4. Search for "Red" in the deck search panel
5. Click Copy on User A's deck
6. Verify the copied deck appears in User B's collection
7. Verify the copied deck has "(copy)" appended to the name
8. Verify the copied deck contains the same cards as the original

### API Testing with curl

```bash
# Get auth token
TOKEN=$(curl -s -X POST http://localhost:5000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"testuser","password":"password123"}' | jq -r '.token')

# Search for decks
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:5000/api/decks/search?name=Red"

# Copy a deck
curl -X POST -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}' \
  "http://localhost:5000/api/decks/{deckId}/copy"
```

## Notes

- The search endpoint returns decks in a simplified format (without card details) for performance
- The copy endpoint returns the full deck including all card data
- Copied decks are independent of the originals - changes to a copy don't affect the original
- The "(copy)" suffix helps users identify copied decks in their collection
- Search results are limited to 50 to prevent performance degradation with large databases

## Future Enhancements

- Add filtering/sorting options (by owner, date, card count)
- Add ability to preview deck contents before copying
- Add deck ratings/reviews
- Add ability to edit deck name during copy
- Add favorites/bookmarking feature
- Add public deck sharing with custom URLs
