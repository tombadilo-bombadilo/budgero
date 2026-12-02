-- +goose Up
-- The sync version of the latest snapshot whose content the change log does
-- not cover: a restore or import upload ('out_of_band') or a promotion from
-- history ('restore'). A device holding an older snapshot must download, not
-- catch up from the log: the log position does not move on a restore, so
-- comparing log positions alone reports the stale device as up to date.
ALTER TABLE budget_space_blobs ADD COLUMN out_of_band_version INTEGER NOT NULL DEFAULT 0;
UPDATE budget_space_blobs
SET out_of_band_version = sync_version
WHERE origin IN ('out_of_band', 'restore');

-- +goose Down
ALTER TABLE budget_space_blobs DROP COLUMN out_of_band_version;
