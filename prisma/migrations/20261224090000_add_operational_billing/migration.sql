-- Additive only: confirmed operational bills and append-only status/change history.
CREATE TABLE `operational_bills` (
    `id` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(120) NOT NULL,
    `reference` VARCHAR(120) NOT NULL,
    `name` VARCHAR(180) NOT NULL,
    `amount` DECIMAL(18, 2) NOT NULL,
    `currencyCode` VARCHAR(191) NOT NULL,
    `dueDate` DATE NOT NULL,
    `status` ENUM('UNPAID','PAID','CANCELLED') NOT NULL DEFAULT 'UNPAID',
    `note` VARCHAR(1000) NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdBy` VARCHAR(191) NOT NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    UNIQUE INDEX `operational_bills_provider_reference_key`(`provider`, `reference`),
    INDEX `operational_bills_status_dueDate_currencyCode_idx`(`status`, `dueDate`, `currencyCode`),
    PRIMARY KEY (`id`),
    CONSTRAINT `operational_bills_currencyCode_fkey` FOREIGN KEY (`currencyCode`) REFERENCES `currencies`(`code`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `operational_bill_events` (
    `id` VARCHAR(191) NOT NULL,
    `billId` VARCHAR(191) NOT NULL,
    `action` VARCHAR(20) NOT NULL,
    `actorId` VARCHAR(191) NOT NULL,
    `snapshot` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `operational_bill_events_billId_createdAt_idx`(`billId`, `createdAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `operational_bill_events_billId_fkey` FOREIGN KEY (`billId`) REFERENCES `operational_bills`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
