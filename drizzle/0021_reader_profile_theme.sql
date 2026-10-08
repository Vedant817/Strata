-- Store the reader's theme on their account.
--
-- Depth and density have been account-level since the reader profile existed,
-- but theme only ever lived in the browser cookie. A reader who chose ink on
-- their laptop and then signed in on a phone got paper, with nothing on screen
-- saying why. Same rule as the other two: the cookie is this device's explicit
-- choice, and this column is what a new device inherits when the reader signs
-- in, because a preference that follows the reader is the whole point of
-- having a profile.
ALTER TABLE reader_profiles ADD COLUMN theme text NOT NULL DEFAULT 'paper';
