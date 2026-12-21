-- Media transcription (data-workspace-decisions.md §6b):
-- Timestamped span anchors on qualitative codes. Millisecond offsets from
-- the derived transcript row's startMs/endMs columns; nullable for rows coded
-- from plain-text transcripts without timing metadata.
ALTER TABLE "qualitative_code" ADD COLUMN "startMs" INTEGER;
ALTER TABLE "qualitative_code" ADD COLUMN "endMs" INTEGER;
