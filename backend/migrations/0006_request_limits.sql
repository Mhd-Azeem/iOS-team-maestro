CREATE TABLE request_limits (
  fingerprint TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (fingerprint, bucket)
);
CREATE INDEX idx_request_limits_bucket ON request_limits(bucket);
