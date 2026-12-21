-- +goose Up
-- Mutations are always end-to-end encrypted (encrypted_payload). The legacy
-- plaintext op/args columns are no longer written or read.
ALTER TABLE mutation_log DROP COLUMN op;
ALTER TABLE mutation_log DROP COLUMN args;

-- +goose Down
ALTER TABLE mutation_log ADD COLUMN op TEXT;
ALTER TABLE mutation_log ADD COLUMN args TEXT;
