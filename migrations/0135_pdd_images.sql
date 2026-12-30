-- migrate:up
-- =====================================================================
-- 0135 — images inside the PDD (Nitzan, 2026-12-30): a person adds an
-- image file in PDD Development and picks the section and the place in it;
-- the document builder puts it there in the Word export and the Google Doc.
--
-- The bytes live here, next to the section texts they illustrate, so the
-- document is built from one place and backed up with it. The app resizes
-- an image before upload; the CHECK is the ceiling.
-- =====================================================================

CREATE TABLE mrv.pdd_images (
  image_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status_id    uuid NOT NULL REFERENCES mrv.pdd_section_status(status_id) ON DELETE CASCADE,
  position     integer CHECK (position >= 0),
  width_pct    integer NOT NULL DEFAULT 100 CHECK (width_pct BETWEEN 20 AND 100),
  caption      text NOT NULL DEFAULT '',
  file_name    text NOT NULL,
  mime_type    text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  width_px     integer NOT NULL CHECK (width_px > 0),
  height_px    integer NOT NULL CHECK (height_px > 0),
  data         bytea NOT NULL CHECK (octet_length(data) <= 4194304),
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_pdd_images_status ON mrv.pdd_images (status_id);

COMMENT ON TABLE mrv.pdd_images IS
  'Images a person placed in the PDD. Built into the exported document by src/lib/pdd/injectPddTemplate.ts.';
COMMENT ON COLUMN mrv.pdd_images.position IS
  '0 = right under the section heading; n = after the section''s n-th paragraph; NULL = end of the section. Past the last paragraph means the end.';
COMMENT ON COLUMN mrv.pdd_images.width_pct IS
  'Width in the document, as a percentage of the text width.';

-- migrate:down
DROP TABLE IF EXISTS mrv.pdd_images;
