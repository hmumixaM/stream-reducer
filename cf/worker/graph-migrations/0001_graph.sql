-- Derived data only. chunk_id is the immutable AUTOINCREMENT key in stream_reduce.
CREATE TABLE graph_vector (
  chunk_id INTEGER PRIMARY KEY,
  embedding TEXT NOT NULL
);

-- Publish all pages of a build together with a single D1 batch.
CREATE TABLE graph_page (
  page INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  payload TEXT NOT NULL
);
