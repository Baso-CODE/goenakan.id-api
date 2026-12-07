-- Additive only: library assets are independent of existing images.
CREATE TABLE `media_assets` (
    `id` VARCHAR(191) NOT NULL,
    `publicId` VARCHAR(255) NOT NULL,
    `url` TEXT NOT NULL,
    `originalName` VARCHAR(255) NOT NULL,
    `format` VARCHAR(20) NOT NULL,
    `bytes` INTEGER NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `sha256` CHAR(64) NOT NULL,
    `altText` VARCHAR(255) NULL,
    `uploadedById` VARCHAR(191) NOT NULL,
    `archivedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `media_assets_publicId_key`(`publicId`),
    UNIQUE INDEX `media_assets_sha256_key`(`sha256`),
    INDEX `media_assets_archivedAt_createdAt_idx`(`archivedAt`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
