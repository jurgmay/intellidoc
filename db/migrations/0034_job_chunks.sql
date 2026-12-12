/*
  Migration 0034: a job supplied as chunks.

  A very large job can arrive as several chunks, each with its own XML and PDF and its own GUID (worked out from its packs). The chunks of one customer that arrive within 5 minutes of each other are one job. All of them are imported against ONE job, so address matching and
  batching see every pack of the job at once. job_chunk has one row per chunk, in the order the chunks arrived. A pack's start_page and end_page are pages of ITS chunk's PDF (as they are for a job
  that has a single PDF); page_offset is the number of pages in the chunks before it, so page_offset + start_page is the pack's place in the job as a whole (used for ordering).
  A job with a single PDF has no job_chunk rows and pack.chunk_id is NULL.
*/
CREATE TABLE intellidoc.job_chunk (
    chunk_id      BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_job_chunk PRIMARY KEY,
    job_id        BIGINT                NOT NULL CONSTRAINT fk_job_chunk_job REFERENCES intellidoc.job (job_id),
    chunk_number  INT                   NOT NULL,   -- 1, 2, ... in the order the chunks arrived
    chunk_guid    UNIQUEIDENTIFIER      NOT NULL,   -- a chunk is only ever imported once
    base_name     NVARCHAR(260)         NOT NULL,   -- file stem of the chunk's .xml / .pdf pair
    pdf_file_name NVARCHAR(260)         NOT NULL,
    pack_count    INT                   NOT NULL,
    page_count    INT                   NOT NULL,
    page_offset   INT                   NOT NULL,
    CONSTRAINT uq_job_chunk_guid UNIQUE (chunk_guid),
    CONSTRAINT uq_job_chunk_number UNIQUE (job_id, chunk_number),
    CONSTRAINT ck_job_chunk_counts CHECK (chunk_number >= 1 AND pack_count >= 1 AND page_count >= 1 AND page_offset >= 0)
);
GO
CREATE INDEX ix_job_chunk_job ON intellidoc.job_chunk (job_id);
GO
ALTER TABLE intellidoc.pack ADD chunk_id BIGINT NULL CONSTRAINT fk_pack_chunk REFERENCES intellidoc.job_chunk (chunk_id);
GO
CREATE INDEX ix_pack_chunk ON intellidoc.pack (chunk_id);
GO

/*
  job_collecting: the jobs the watcher is holding while it waits for more chunks of them. Every complete XML+PDF pair of a customer starts (or joins) that customer's waiting job and
  restarts its wait (5 minutes); when the wait ends the chunks are imported as ONE job. The watcher keeps this table in step with what it is holding, for the Activity screen's countdown.
  The files themselves are the real state (the watcher's collecting folder), so a restart carries on where it was.
*/
CREATE TABLE intellidoc.job_collecting (
    collect_key   NVARCHAR(60)  NOT NULL CONSTRAINT pk_job_collecting PRIMARY KEY,   -- the customer's key in the watcher
    label         NVARCHAR(200) NOT NULL,   -- the customer's name
    chunk_count   INT           NOT NULL,   -- chunks (XML+PDF pairs) received so far
    last_chunk_at DATETIME2(0)  NOT NULL,   -- UTC
    closes_at     DATETIME2(0)  NOT NULL    -- UTC: the job is complete (and imported) at this time unless another chunk arrives first
);
GO
