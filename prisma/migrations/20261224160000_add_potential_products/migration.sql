ALTER TABLE `products` ADD COLUMN `potentialKey` VARCHAR(64) NULL,
    ADD UNIQUE INDEX `products_potentialKey_key`(`potentialKey`);
ALTER TABLE `quotation_items` ADD COLUMN `potentialProductId` VARCHAR(191) NULL,
    ADD INDEX `quotation_items_potentialProductId_idx`(`potentialProductId`),
    ADD CONSTRAINT `quotation_items_potentialProductId_fkey` FOREIGN KEY (`potentialProductId`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
