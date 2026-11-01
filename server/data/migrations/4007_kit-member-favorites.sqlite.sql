-- ============================================================================
-- 4007 — a kit member's favourite moves to its kit   (schema v4.7)
-- Hand-written data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- Migration 3040 absorbed a kit member's card into its kit's but left the
-- member's favourites where they were. Home still drew the member as a card of
-- its own, and the service page — which shows a member only as a pointer to
-- its kit — has no star to take it away with. Every join since moves them
-- (FavoriteService.transfer); this does once, for the stars set before 3040,
-- what that does every time:
--
--   1. a member's star is dropped where the same user already stars its kit,
--      or stars another member of it placed earlier in their order;
--   2. what is left moves onto the kit, keeping its place.

DELETE FROM user_favorites
 WHERE cid IN (SELECT endpoint_cid FROM kit_member)
   AND (EXISTS (SELECT 1 FROM kit_member m
                  JOIN user_favorites k ON k.user_id = user_favorites.user_id AND k.cid = m.kit_cid
                 WHERE m.endpoint_cid = user_favorites.cid)
     OR EXISTS (SELECT 1 FROM kit_member m
                  JOIN kit_member o     ON o.kit_cid = m.kit_cid AND o.endpoint_cid <> m.endpoint_cid
                  JOIN user_favorites f ON f.user_id = user_favorites.user_id AND f.cid = o.endpoint_cid
                 WHERE m.endpoint_cid = user_favorites.cid
                   AND (COALESCE(f.sort, 2147483647), f.created_at, f.cid)
                     < (COALESCE(user_favorites.sort, 2147483647), user_favorites.created_at, user_favorites.cid)));

UPDATE user_favorites
   SET cid = (SELECT kit_cid FROM kit_member WHERE endpoint_cid = user_favorites.cid)
 WHERE cid IN (SELECT endpoint_cid FROM kit_member);
