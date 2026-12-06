-- Frozen RWD-004 v1 schema from c660de4041b3fc3f159bcad51504c2ce85b7979a

CREATE TABLE reward_journal (
  seq INTEGER PRIMARY KEY,
  op TEXT NOT NULL UNIQUE,
  account TEXT NOT NULL,
  request TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('grant','purchase')),
  award_ref TEXT UNIQUE,
  reward_id TEXT,
  quantity INTEGER NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK(balance_after BETWEEN 0 AND 1000000000),
  inventory_after INTEGER,
  CHECK((kind='grant' AND award_ref IS NOT NULL AND reward_id IS NULL AND quantity=0 AND delta>0 AND inventory_after IS NULL)
    OR (kind='purchase' AND award_ref IS NULL AND reward_id IS NOT NULL AND quantity BETWEEN 1 AND 100
       AND delta<0 AND inventory_after IS NOT NULL AND inventory_after BETWEEN quantity AND 10000))
) STRICT;
CREATE INDEX reward_account_seq ON reward_journal(account,seq);
CREATE INDEX reward_account_item ON reward_journal(account,reward_id);
CREATE TRIGGER reward_no_update BEFORE UPDATE ON reward_journal
BEGIN SELECT RAISE(ABORT,'append-only'); END;
CREATE TRIGGER reward_no_delete BEFORE DELETE ON reward_journal
BEGIN SELECT RAISE(ABORT,'append-only'); END;

PRAGMA application_id=1330466130;
PRAGMA user_version=1;
