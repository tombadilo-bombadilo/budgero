-- name: MarkSpaceBlobPublished :exec
-- An import or restore (out_of_band = 1) also records its version as
-- out_of_band_version: its content is not in the change log, so devices
-- holding an older snapshot must download it.
UPDATE budget_space_blobs
SET origin = sqlc.arg(origin),
    published_at = sqlc.arg(published_at),
    out_of_band_version = CASE
        WHEN CAST(sqlc.arg(out_of_band) AS INTEGER) = 1 THEN MAX(out_of_band_version, sync_version)
        ELSE out_of_band_version
    END
WHERE space_id = sqlc.arg(space_id);

-- name: RestoreSpaceSyncStateCAS :one
-- Promotes a history entry: the current snapshot takes the entry's bytes
-- (hash, size, mutation cursor, key and data format) at the next version.
UPDATE budget_space_blobs
SET current_hash = ?,
    sync_version = sync_version + 1,
    size_bytes = ?,
    mutation_version = ?,
    encryption_key_version = ?,
    data_format_version = ?,
    updated_at = datetime('now')
WHERE space_id = ? AND sync_version = ?
RETURNING sync_version;

-- name: InsertSpaceBlobHistory :one
INSERT INTO space_blob_history (
    space_id, file_path, sync_version, mutation_version, size_bytes, hash,
    encryption_key_version, data_format_version, origin, became_current_at, replaced_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING id;

-- name: ListSpaceBlobHistory :many
SELECT * FROM space_blob_history
WHERE space_id = ?
ORDER BY sync_version DESC, id DESC;

-- name: GetSpaceBlobHistoryEntry :one
SELECT * FROM space_blob_history
WHERE space_id = ? AND id = ?;

-- name: DeleteSpaceBlobHistoryEntry :exec
DELETE FROM space_blob_history
WHERE space_id = ? AND id = ?;

-- name: DeleteSpaceBlobHistory :exec
DELETE FROM space_blob_history WHERE space_id = ?;

-- name: GetSpaceResetFloor :one
SELECT reset_floor FROM budget_space_blobs WHERE space_id = ?;

-- name: RaiseSpaceResetFloor :exec
UPDATE budget_space_blobs
SET reset_floor = MAX(reset_floor, CAST(sqlc.arg(floor) AS INTEGER))
WHERE space_id = sqlc.arg(space_id);
