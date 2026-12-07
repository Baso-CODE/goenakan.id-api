-- Preserve existing assets. Imported legacy assets have unknown original hash/uploader.
ALTER TABLE `media_assets`
  MODIFY `sha256` CHAR(64) NULL,
  MODIFY `uploadedById` VARCHAR(191) NULL,
  ADD COLUMN `origin` VARCHAR(20) NOT NULL DEFAULT 'UPLOAD';
