-- Runs once on first start of the Postgres container (empty data volume).
-- The main database `ticketing` is created by POSTGRES_DB; this adds the e2e one.
CREATE DATABASE ticketing_test;
