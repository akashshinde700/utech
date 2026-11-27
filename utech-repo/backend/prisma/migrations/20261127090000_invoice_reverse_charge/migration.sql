-- Reverse charge (section 9(3)/9(4)) was previously not representable: the
-- e-invoice builder hard-coded RegRev: 'N' and the printed invoice could not
-- carry the mandatory "tax is payable by the recipient" declaration.
-- The flag defaults to false so every existing invoice keeps its meaning.
ALTER TABLE `Invoice` ADD COLUMN `reverseCharge` BOOLEAN NOT NULL DEFAULT false;
