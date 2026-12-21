# Orbit sync service: architecture meeting, 4 Nov 2026

Attendees: Maya (tech lead), Daniel (backend), Noa (product)

- Noa walked through the offline-sync requirements for the mobile app.
- Agreed: we use Postgres for the sync service, not MongoDB, because we need joins and transactions across devices. Owner: Maya
- Decided: conflict resolution is last-write-wins per field, not per document, because users edit different fields offline. Owner: Daniel
- Open question: should we support sync over Bluetooth?
- Maybe we try GraphQL subscriptions later?
- Decision: we keep REST for the public API instead of gRPC because partners need curl-friendly endpoints. Owner: Noa
