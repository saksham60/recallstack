# Knowledge Feed integration

`/feed` is the default signed-in landing page. Guests can browse public stories, Learn, Jobs and published articles. Private story links still preserve the original destination through sign-in. The Knowledge API serves prepared stories and preferences. The separate platform API is optional during the database rollout.

## Behavior

- The 612px column has a horizontal topic strip on smaller devices. Use the arrow keys to move between stories and swipe across a cover to see the brief and reflection question. Original images remain in authenticated story details.
- The prepared reader fetches 10 stories per request, deduplicates IDs and releases earlier pages after the 100-story buffer. Account feeds stay in query memory. Public saves, likes, hidden identifiers and optional interests are scoped per device and account.
- The primary navigation uses nine fixed broad categories (including For You); detailed topics stay in the story data and detail view. Category selection uses the existing `topic` query. The backend also supports an optional `source` filter; types include it, but this screen currently filters by category.
- The public fallback also uses the signed-in user's topic preferences when available. Users can choose multiple interests and save a free-text interest prompt. The backend stores the prompt per user and uses up to 12 distinct terms to raise matching existing stories in that user's ranking, without an AI call on feed requests. Saving preserves detailed-topic and source preferences and restarts pagination because old cursors no longer match the user's preferences.
- During a staggered deployment, an older API response without `interestPrompt` keeps category editing available and hides the prompt field until the updated API is live.
- At the end of available stories, signed-in users can request one shared Cloud Run refresh when the API reports a configured Job. The browser polls its authenticated status endpoint every ten seconds while active and refreshes the feed on completion. A backend-wide cooldown prevents repeated paid runs; a completed run does not guarantee additional stories.
- Covers prefer the original story image, the DEV cover or social image, then publisher Open Graph, Twitter or editorial images. A separate headline below the image keeps large type off screenshots and diagrams. When no image loads, the topic artwork remains available. A prepared story opens its internal details. Public stories link to the publisher. A discussion prompt is a study question, never a claim about the article.
- On focus after five minutes, a first-page check can offer a non-numeric New stories pill when a newly published story is observed. This check leaves the anchored reading queue and scroll position unchanged. The pill and manual Refresh explicitly start a fresh feed session; the API does not supply an exact new-story count.
- `/feed?story=<uuid>` opens accessible native-dialog details. Browser Back, Escape and Close preserve feed scroll and restore focus. Share uses branded native share text where available, otherwise copies this internal link. On Vercel, links use the production project URL when exposed by the platform. The public page exposes a generic ReasonAI Open Graph preview without revealing private story content, and sign-in preserves shared story links.
- Save/Unsave sends durable events and updates both list and detail caches after acknowledgement. `viewerState.saved` hydrates the control after reload. Retries reuse the same event UUID. Failures leave the previous state intact.
- Not interested hides a story from the user's feed through a durable event; Undo restores it and refetches the feed.
- VIEW, OPEN, SHARE and ASK_REASONAI analytics use bounded, best-effort batches; Save is a separately acknowledged mutation. Analytics may be dropped when leaving the page.
- Ask ReasonAI reuses the existing composer, safe Markdown renderer, session-refresh transport, Token Factory transport, provider SSE decoder and ReasonAI streaming protocol. The selected story is attached as structured context, never dumped into the visible conversation. Quick questions cover explanation, relevance, architecture, examples and interview preparation.
- Story chat stays in memory while its dialog is open, including switching back to details. Closing the dialog aborts the request and clears that conversation. History sent to the provider is bounded to 12 messages. No database conversation surface or migrations were added.

## Article images

`/api/explore/covers/{id}.webp` accepts only public IDs from the cached feed. Lazy-loaded images are fetched over HTTPS without reader credentials or third-party screenshot tools. The server checks DNS results and redirects before connecting. It bounds page and image reads, ignores active content and tiny images, and re-encodes the first usable image as a still WebP without metadata. Covers can be cached for one day at the edge. A missing public asset falls back to topic artwork. Private prepared stories use the existing image field directly with a no-referrer policy.

## Public recovery path

When the Knowledge API is empty or unavailable, the web reader can still serve articles from DEV and Hacker News. Latest shows the public stream in reverse chronological order. Hacker News times refer to submissions. With the platform enabled, the public list is combined with published story and blog placements. Public articles are never represented as model-enriched or inserted into the prepared inventory.

- `GET /api/explore/news` uses a fixed publisher list, a 15-minute server cache and bounded JSON. One upstream can fail independently. No reader identifiers or search terms are forwarded. A failed refresh can retain the previous server cache.
- `GET /api/explore/jobs` uses cached public [Himalayas](https://himalayas.app/api) and [Remotive](https://github.com/remotive-com/remote-jobs-api) data. Attribute every item, preserve the source application links and remove expired listings. Remotive listings have a 24-hour publication delay. Public bookmarks and application confirmations stay on the device. Opening a listing never submits an application.
- `POST /api/reasonai/companion` requires a verified session. It handles read-only help when the platform is off. The transcript lives in the current application shell and clears on reload or account change. Existing DSA and diagram tutors retain their specialized contexts.
- The web release does not run a migration or schedule a paid discovery job. Monitor the authenticated Knowledge refresh job separately. Empty results can mean missing inventory, expiry, preferences or quality filters. Check counts and timestamps before triggering a run.
- Enable `REASONAI_PLATFORM_ENABLED=true` only with the matching API and chat route installed. This activates account labs, career and document review, the owner-guarded authoring UI, notification preferences and the mixed Feed. Follow the database and API rollout procedure independently before enabling them.

## API and authentication

### Saved stories in web Bookmarks

`/bookmarks` includes a Saved stories section alongside existing learning bookmarks. It queries durable per-user saved state, including saves made in other clients, rather than filtering the currently buffered feed. Stories are ordered by publication date descending, with UUID as a stable tie-breaker, and loaded 20 at a time. Read story opens the existing `/feed?story=<uuid>` detail and ReasonAI experience.

Save/Unsave continues through the acknowledged event API. Successful changes invalidate the account-scoped saved-list cache; Unsave removes the card only after acknowledgement, and failures keep it visible with a retryable notice. Saved stories and learning bookmarks load independently, so a failure in one does not hide the other.

The authenticated `GET /api/v1/knowledge/saved-stories` endpoint accepts `limit` (1–50) and a signed `cursor`, and returns the existing feed envelope. Ownership comes exclusively from the verified profile. Cursors are scoped to that profile and this list, expire after one hour, and cannot be substituted for ranked-feed cursors. The query uses existing `user_story_state.saved` data, requires no migration, and does not apply personal feed filters or hidden state. Global source disable, inactive stories, and the existing visibility window still apply; saving does not extend retention. Event writes use the same visibility window so visible older stories remain saveable and removable.

Deploy the backend endpoint with the web change. An older backend returns a recoverable Saved stories error without affecting learning bookmarks.

Saved-stories verification (October 19, 2026): 88 Knowledge unit tests and all seven PostgreSQL integration tests passed; strict Knowledge mypy, scoped Ruff/format checks, web type checking and scoped ESLint passed. All 27 focused Feed/Bookmarks browser cases passed across the initial run and corrected-case rerun. Cold development-route timeouts were resolved by warming the local server; new assertions were scoped to the saved section and the detail heading level. Browser cases use authenticated API fixtures; PostgreSQL tests verify actual persisted event state in rolled-back transactions. These checks do not claim authenticated production verification.

Feed requests use the existing generated `openapi-fetch` client and Supabase bearer credentials. An expired session gets at most one refresh/retry. Exhausted authentication shows the existing login path. Query caches are scoped to the signed-in user. Errors never display raw backend diagnostics.

Endpoints:

| Endpoint | Use |
| --- | --- |
| `GET /api/v1/knowledge/feed?limit=10&cursor=…&topic=…` | Cursor pagination and topic filters |
| `GET /api/v1/knowledge/saved-stories?limit=20&cursor=…` | Account-owned saved stories for Bookmarks |
| `GET /api/v1/knowledge/stories/{storyId}` | Deep links and canonical chat context |
| `POST /api/v1/knowledge/events/batch` | Durable Save/Unsave and interaction analytics |
| `GET/PATCH /api/v1/knowledge/preferences` | Read and save interest categories |
| `POST /api/v1/knowledge/refresh-runs` | Request a shared story-discovery run |
| `GET /api/v1/knowledge/refresh-runs` | Show discovery only when the job is configured |
| `GET /api/v1/knowledge/refresh-runs/{runId}` | Poll progress after requesting a run |
| `POST /api/reasonai/knowledge/chat` | Web server story-context entry to ReasonAI |

Actual story fields: `id`, `title`, `summary`, `whyItMatters`, `source.key`, `source.name`, `sourceUrl`, `imageUrl`, `publishedAt`, `topics`, `importanceScore`, `qualityScore`, `viewerState.saved`, `viewerState.seenAt`. The feed envelope is `items`, `nextCursor`, `hasMore`. Scores and `seenAt` are accepted without inventing extra UI semantics.

The chat handler verifies Supabase authentication, enforces same-origin requests when Origin is supplied, bounds/validates input, and re-fetches the story with the user's bearer token before calling the provider. Client-supplied story text cannot override canonical context. Expired or inaccessible stories never reach the provider. Provider credentials stay server-side. The answer is grounded in the summary, with no claim of having retrieved the full source article or searched the web.

The backend temporarily retains active stories for 30 days while manual fresh-news ingestion is restored (revert to seven days afterward), and returns ready-to-use R2/CDN image URLs. The UI has no storage credentials or provider-specific image URL construction. Categories are represented by topic keys; there is no categories endpoint or linked DSA/System Design problem metadata. Accordingly, no invented related-problem links are rendered.

The backend must enable Knowledge and deploy the merged viewer-state contract. `npm run api:generate` now exports the checked-out application's schema instead of relying on the stale checked-in `backend/openapi.json`, and writes only the generated web types. Source files in `backend` remain untouched by this generator.

On September 27, 2026, the configured deployed API's `/openapi.json` was checked: Knowledge feed, `viewerState` and the source filter are all present. This confirms the deployed contract; it does not establish availability of authenticated production stories.

## Files

Created:

- `src/app/(app)/feed/page.tsx`, `src/app/api/reasonai/knowledge/chat/route.ts`
- `src/features/feed/{index.ts,model.ts,api.ts,use-feed.ts,FeedScreen.tsx,StoryCard.tsx,StoryDetail.tsx,StoryChat.tsx,reasonai.ts}`
- `src/components/reasonai/{ReasonAIComposer.tsx,ReasonAIMarkdown.tsx,markdown.css}`
- `src/lib/http/safe-external-url.ts`, `src/lib/reasonai/server/{provider.ts,provider-sse.ts}`
- `scripts/generate-api.mjs`, `e2e/{feed.spec.ts,feed-reasonai.spec.ts}`, this document

Modified:

- `src/components/layout/{TopNavigation.tsx,AdminNavigationLink.tsx}`: Feed navigation and active states.
- `src/features/dsa/reasonai/{DSATutorComposer.tsx,DSATutorMarkdown.tsx,contract.ts,provider.ts,provider-sse.ts,tutor.css}`: extract existing shared primitives; preserve DSA behavior.
- `src/lib/api/{client.ts,types.ts}`: preserve Request abort signals and regenerate the real contract.
- `src/lib/reasonai/authenticated-request.ts`, `src/proxy.ts`: register the authenticated story chat route.
- `playwright.config.ts`, `playwright.system-design-state.config.ts`: register tests in the appropriate existing suite.
- `e2e/reasonai-persistence.spec.ts`: align one stale assertion with the existing deliberate interrupted-run fallback; no persistence behavior change.
- `package.json`, `README.md`: current-schema generation and integration documentation.

## Backend-dependent follow-up

Persisted chat history for the Knowledge surface would require extending the backend's existing conversation contract. Related DSA/System Design actions require real association metadata. Neither capability is fabricated in this implementation. Saved-state hydration is implemented; it is no longer a backend TODO after PR #3.

## Verification

Commands use Node 24 for this checkout because the default shell's Node 20 is below the app's declared Node 22 minimum. No machine-wide Node installation or package dependency was changed.

- `npm run api:generate`: passed, generated from the merged backend.
- `npm run typecheck`: passed after route types were generated.
- `npm run lint`: passed.
- Focused provider/authentication/streaming tests: 71 passed before the merge; the additional canonical-route test also passed.
- The first full state run passed 450 tests and exposed one pre-existing stale assertion in `reasonai-persistence.spec.ts`. The existing implementation deliberately falls back to `interrupted` after terminal persistence fails, but this assertion still expected `completed`. The test now checks the documented interrupted fallback and ensures the assistant transcript is not duplicated. Persistence implementation is unchanged.
- All 15 feed browser tests passed after the UI update, including cursor buffering, deduplication, fixed-category filtering, 4:5 media, fresh-story indication without automatic reordering, details/back/scroll/focus, broken images, Save retry idempotency, persisted saved state after reload, sharing, HTTP 401/403/429/500, expired deep links, streaming chat and mobile overflow checks at 360px, 390px, 768px and 1280px. Desktop and mobile screenshots were inspected.
- The 23-test targeted feed/provider/persistence rerun passed after the stale persistence assertion was corrected.
- The eight feed/ReasonAI contract tests, typecheck, lint and production build passed. The broader browser suite still has four failures to isolate separately; this UI change did not modify those unrelated tests.

Feed browser tests use realistic API fixtures and mocked model streams, never a production data fallback. Feed checks do not spend AI credits or insert production stories. The broader pre-existing DSA suite includes direct server integration requests with the configured provider, unlike the mocked feed tests. Production story/image availability remains separate from fixture-based UI verification.
