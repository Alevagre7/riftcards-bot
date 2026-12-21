# 10. Single-call Event detail view

Date: 2026-12-21

## Status

Accepted.

## Context

ADR-0007 originally assumed player registrations lived behind a separate upstream endpoint (`/events/{id}/registrations`), so `renderEventDetail` issued `getEventById`, `getEventRegistrations`, and then `getEventDetail` as three separate calls. ADR-0009 updated the provider assumption by noting that Riot's PlayRiftbound detail bundle supplies event metadata, registrations, and tournament state together.

## Decision

`renderEventDetail` now performs a single `eventRepository.getEventDetail(id, location)` call and reads `event`, `registrations`, and `currentRound != null` from that bundle. If `getEventDetail` returns `null`, the bot renders `"Event not found."`.

`IEventRepository` keeps `getEventById` and `getEventRegistrations` for callers that still need narrow reads (e.g., `/mytable store`), and legacy UVS events continue to implement `getEventDetail` through `RiftboundV2Adapter`.

## Consequences

- Cuts `Event detail view` upstream calls from 3 to 1.
- Eliminates inconsistent partial failure states where `getEventById` succeeded while `getEventDetail` returned different or stale state.
- Refines ADR-0007's three-call detail fetch sequence (building on ADR-0009).
