-- ADR 0018/0019: the clinic owner. Alone in its migration: Postgres cannot use a new enum value in
-- the transaction that adds it (the next migration creates an index on it).
ALTER TYPE "Role" ADD VALUE 'owner' BEFORE 'admin';
