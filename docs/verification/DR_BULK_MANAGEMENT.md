# /dr bulk management verification

## Production baseline, 2026-11-28

Read-only Cloudflare D1 query against the existing `regadrive-content` database:

```sql
SELECT COUNT(*) total, COUNT(DISTINCT source_id) unique_ids,
 COUNT(DISTINCT batch) batches,
 SUM(ckb_status='approved') ckb_approved,
 SUM(kmr_arab_status='approved') badini_approved,
 SUM(publish_status='unpublished') unpublished
FROM italy_catalogue_staging WHERE country='IT';
```

Result: 7,020 rows, 7,020 unique IDs, 117 batches, zero approvals in either language,
7,020 unpublished. Cloudflare reported zero rows written. The production baseline
was commit `3dd08650afc9045a459cd996d4d12b94a62f7b0a`.

## Semantics

- Catalogue Select All gathers all matching pages before sending bounded review batches.
- Automatic checks are diagnostic, never a human approval.
- Existing rights, translation, educational and publication gates remain enforced.
- The staged Italian catalogue cannot publish; approval of draft translations does not remove its publication blockers.
- Authenticated owner identity is recorded by the server. The current session contains an email, not a verified human full name. Qualified reviewer names therefore remain explicit evidence; software must not invent them.
- Bulk operations can partially finish if networking or authorization expires; progress reports completed work. No data is deleted.
