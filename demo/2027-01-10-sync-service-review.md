# Orbit sync service: quarterly review, 10 Jan 2027

- Data showed 80% of sync payloads are schemaless device settings.
- Decided: we move device settings storage in the sync service to MongoDB, supersedes DEC-1, because settings are schemaless and joins are no longer needed. Owner: Maya
