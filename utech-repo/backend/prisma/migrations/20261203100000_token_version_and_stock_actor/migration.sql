-- Revoke existing JWTs after password/security-sensitive user changes, and
-- retain the actor directly on every stock movement for ledger-level traceability.
ALTER TABLE `User`
  ADD COLUMN `tokenVersion` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `StockLedger`
  ADD COLUMN `createdById` INTEGER NULL,
  ADD INDEX `StockLedger_createdById_idx` (`createdById`),
  ADD CONSTRAINT `StockLedger_createdById_fkey`
    FOREIGN KEY (`createdById`) REFERENCES `User`(`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;
