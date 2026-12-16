-- Issue #95: the public tree shows people by date, so somebody whose dates
-- cannot be found -- or who has no death on record -- is left off it. An admin
-- who knows better can put that one person on it by hand.
--
-- It only ever answers "we cannot tell from the dates". It does not publish
-- anyone marked living or private, or any event the date rule holds back; see
-- services/publicTree/rules.ts.
ALTER TABLE persons ADD COLUMN public_override INTEGER NOT NULL DEFAULT 0;
