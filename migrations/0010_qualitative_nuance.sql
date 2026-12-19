-- Thematic synthesis keeps contrasting perspectives and negative cases
-- explicit rather than collapsing them into a single summary.
ALTER TABLE "qualitative_theme" ADD COLUMN "contrastingPerspective" TEXT NOT NULL DEFAULT '';
ALTER TABLE "qualitative_theme" ADD COLUMN "negativeCaseCodeIds" TEXT NOT NULL DEFAULT '[]';
