-- Add nullable snapshot fields; preserve every existing record.
ALTER TABLE `newsletter_campaigns`
  ADD COLUMN `imageMediaAssetId` VARCHAR(191) NULL,
  ADD COLUMN `imageUrl` TEXT NULL,
  ADD COLUMN `imageAltText` VARCHAR(255) NULL;
ALTER TABLE `newsletter_templates`
  ADD COLUMN `imageMediaAssetId` VARCHAR(191) NULL,
  ADD COLUMN `imageUrl` TEXT NULL,
  ADD COLUMN `imageAltText` VARCHAR(255) NULL;
