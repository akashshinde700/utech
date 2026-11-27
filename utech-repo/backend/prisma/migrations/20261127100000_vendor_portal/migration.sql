-- Vendor portal: external vendor logins bound to their party, plus PO
-- acknowledgment tracked when the vendor accepts an order from the portal.
ALTER TABLE `User` ADD COLUMN `partyId` INTEGER NULL;
CREATE INDEX `User_partyId_idx` ON `User`(`partyId`);
ALTER TABLE `PurchaseOrder` ADD COLUMN `acknowledgedAt` DATETIME(3) NULL;
