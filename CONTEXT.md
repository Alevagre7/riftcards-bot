# RiftCards Bot Glossary

## Domain

**Riftbound**:
The trading card game published by Riot Games. All data served by the bot
refers to Riftbound cards and events. *Avoid*: "TCG" (too generic), "Riot
cards" (Riot publishes several games).

## Entities

**Card**:
The bot's flat view of a Riftbound card. Defined at
`src/core/entities/card.ts`. The shape is designed for direct use by the
bot layer (commands, formatters, inline queries) and is distinct from the
upstream's nested wire shape; the translation lives in
`src/infrastructure/apis/riftapi-mapper.ts`. Optional metadata fields
`isAlternateArt`, `isOvernumbered`, `isSignature`, and `updatedOn`
distinguish prints and surface change timestamps; see **Signature** and
**Spoiler**. *Avoid*: "API card" (the domain entity has no knowledge
of the wire format).

**Set**:
A group of Cards released together as a single product. Defined at
`src/core/entities/set.ts`. Identified by `set_id` (e.g. `OGN`, `UNL`,
`SFD`, `VEN`). *Avoid*: "Expansion", "Release".

**Event**:
A Riftbound tournament organized by a store. New events come from PlayRiftbound,
Riot's official event platform. Older UVS Events retain their own identity.

**Event watch**:
A TelegramUser's subscription to one player's pairing, result, and display-name
changes in one Event. A TelegramUser may hold up to 5 active Event watches
across distinct Events (at most one watch per user and Event reference).
The watched player can be someone other than the TelegramUser.
_Avoid_: My events, player account.

**Mytable store**:
The store that a TelegramUser selects for their own pairing lookup.
This preference is independent of their Event watch.

**Event reference**:
An Event's provider and exact identifier. A Riot Event and a legacy UVS Event
are distinct even when their identifiers contain the same digits.

**Event detail view**:
The message rendered in-place when a TelegramUser taps an inline button on
an Event list view. Includes the Event's date, time, store, address,
capacity, format, category, meeting type, cost, and the list of registered
players fetched from a separate upstream endpoint. *Avoid*: "event page"
(that's the upstream Locator URL).

**Locator URL**:
The official web page for an Event on PlayRiftbound or the legacy UVS Locator.
_Avoid_: Share link, callback data.

**Signature**:
A Card whose `cardType.superType` includes the `signature` supertype id
on the upstream wire. A card-level *type* (like "Champion" or "Unit"),
not a print-level *variant*: the same Card is a Signature whether or not
it has an alternate art or overnumbered print. Mapped to
`Card.isSignature` from `metadata.signature`. *Avoid*: "Signature
version" (it isn't a version of a card; it is what the card *is*).

**Spoiler**:
A Card whose upstream `metadata.updated_on` falls within the current UTC
calendar day. This is the bot's best-effort approximation of "spoiled
today" given that the wire format carries no dedicated spoiler flag.
Mapped to `Card.updatedOn` from `metadata.updated_on`. Used by the
`/new` command. *Avoid*: "new card" (a new Card is a Card whose
`riftbound_id` has not been seen before — different concept).

**TelegramUser**:
The person interacting with the bot. Identified by the stable numeric
Telegram `id` from `ctx.from.id`; `username` is a mutable display
string and is not used as a storage key. *Avoid*: "user" (overloaded),
"Telegram ID" (that is the same as `id`, not a separate concept).

**User location**:
A per-TelegramUser setting of `{ latitude, longitude, radiusKm? }` that
drives the `/events` command. Persisted in the `user_locations` table
(see ADR-0006). When unset, falls back to the global
`EVENTS_LATITUDE` / `EVENTS_LONGITUDE` / `EVENTS_RADIUS_KM` env vars.
The `radiusKm?` is optional: `null` means "use the global radius"; the
setup flow stores the configured default explicitly. The location is
captured from a Telegram `RequestLocation` button or a direct
`message.location` pin, not from free-text input.

## Identifiers

**Riftbound ID**:
A Card's print id without the collector number (e.g. `ogn-011`). Shared
across all prints of the same card (base, alternate art, overnumbered).
Matches the `riftbound_id` field on the upstream gallery object. Mapped to
`Card.riftboundId`. *Avoid*: "Card ID" (too generic — every system has its
own IDs), "Print code".

**Composite key**:
`${riftboundId}/${collectorNumber}` (e.g. `ogn-011/298`). This is what
`Card.id` is — the unique identifier for a single print. Base prints,
alternate arts, and overnumbered variants of the same card all have
different composite keys even though they share a Riftbound ID. See
ADR-0001. *Avoid*: "Card ID" (ambiguous with Riftbound ID).

## Architecture

**Repository (port)**:
`ICardRepository` at `src/core/ports/card-repository.ts`. The interface
that the bot layer (commands, formatters, inline queries, actions) depends
on. The domain knows only this port; it has no import of any adapter.
*Avoid*: "DAO", "service" (the project consistently uses "repository").

**Adapter**:
An implementation of `ICardRepository`. Two exist:

- **RiftapiAdapter** (primary): talks to the self-hosted riftapi on the
  same Docker network. Cache-free; single round trip per call.
- **RiftcodexAdapter** (env-flagged fallback): talks to the third-party
  Riftcodex public API. The fallback is kept for environments that cannot
  run the riftapi.

Selected by `CARD_SOURCE` at startup. There is no default: a misconfigured
deployment fails fast with an error. See ADR-0004.

## Bot Layer

**Command**:
A Telegraf slash handler. Commands registered in
`src/index.ts`:
- `/card <name or ID>` — look up a card and send a preview (with `Details` and, when multiple prints exist, `Variants`).
- `/search [filters] [query]` — filtered card search (`domain:`, `type:`, `rarity:`, `energy:`, `might:`, `power:`, `tag:`, `keyword:`, `alt:`, `overnumbered:`, `signature:`) on `riftapi`.
- `/random` — send a random card preview.
- `/events [<N>]` — list upcoming events (next N days, default 7) near
  the configured location.
- `/events set` — share a location pin to save your own location.
- `/events clear` — forget your saved location.
- `/watching [stop|stop all]` — inspect and manage active event watches (up to 5 per user).
- `/mytable [<username>]` — show a Riot Event pairing at the selected Mytable store, with `set`/`clear` flows.
- `/new [<N>]` — show cards updated today in UTC or over the last N UTC days (1–30).
- `/admin` — show live card-source/watcher health and list/stop active event watches for configured admins.

Each command factory takes its repository dependencies (constructor
injection); wiring happens in `src/index.ts`. *Avoid*: "Handler" (a
command is one kind of handler; inline queries and callbacks are others).

**Inline query**:
The `@RiftCardsBot <query>` flow. Defined at `src/bot/inline-query.ts`.
Returns up to 50 results rendered as inline results; selecting an image
result sends that exact print to the chat. *Avoid*: "Inline mode" (Telegraf's term
is "inline query").

**Callback**:
The `card:{id}` button action. Defined at `src/bot/actions/callbacks.ts`.
Triggered when a user taps an inline keyboard button whose data starts
with `card:`; the handler parses the composite id and sends the card
preview. *Avoid*: "Action" (Telegraf uses "callback query"; the file is
named `callbacks.ts`).

**Event callback**:
The `event:list:<id>`, `event:<id>`, `event:list`, and related pagination,
round, roster, and watch button actions.
Defined at `src/bot/actions/event-callback.ts`. Triggered when a user taps
an inline keyboard button in the Events list or detail view; the handler
dispatches to the appropriate render function in `src/bot/commands/events.ts`.

## Configuration

**Card source**:
The value of `CARD_SOURCE` — either `riftapi` or `riftcodex`. Determines
which `ICardRepository` implementation is wired at startup. No default;
the bot fails with a clear error if the variable is unset or unrecognised.
See ADR-0004.
