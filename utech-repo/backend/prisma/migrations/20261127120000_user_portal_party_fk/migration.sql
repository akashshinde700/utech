-- `User.portalParty` is declared as a relation in schema.prisma, but the
-- vendor-portal migration only added the column and a plain index -- no foreign
-- key. So `prisma migrate diff` against the data model was not empty, which is
-- the same hole the init migration left and the reason the CI drift gate was
-- written. That gate never ran: the workflow was sitting in
-- utech-repo/.github/workflows, and GitHub only runs workflows from the
-- repository root. It has been moved; this migration closes the drift it would
-- have caught.
--
-- What the missing constraint costs: a vendor-portal login carries the party it
-- acts for. With no foreign key, that id can point at a party that no longer
-- exists -- and deleting a party leaves the login pointing at nothing instead
-- of being cleared, while the Prisma client goes on believing the relation
-- holds. SET NULL is Prisma's own default for an optional relation, and the
-- right answer here: the login survives, its vendor link does not.
--
-- The hand-made index goes because the foreign key brings its own.
DROP INDEX `User_partyId_idx` ON `User`;
ALTER TABLE `User` ADD CONSTRAINT `User_partyId_fkey` FOREIGN KEY (`partyId`) REFERENCES `Party`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
