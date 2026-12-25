-- Additive: existing success_stories.clientId stays the primary client.
-- No backfill, no mutation of existing story or client rows.
CREATE TABLE `success_story_clients` (
    `successStoryId` VARCHAR(191) NOT NULL,
    `clientId` VARCHAR(191) NOT NULL,
    `position` INTEGER NOT NULL,
    PRIMARY KEY (`successStoryId`, `clientId`),
    UNIQUE INDEX `success_story_clients_story_position_key`(`successStoryId`, `position`),
    INDEX `success_story_clients_clientId_idx`(`clientId`),
    CONSTRAINT `success_story_clients_successStoryId_fkey` FOREIGN KEY (`successStoryId`) REFERENCES `success_stories`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `success_story_clients_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
