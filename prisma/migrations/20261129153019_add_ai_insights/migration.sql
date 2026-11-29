-- CreateTable
CREATE TABLE `ai_insights` (
    `id` INTEGER UNSIGNED NOT NULL AUTO_INCREMENT,
    `query_sanitized` VARCHAR(500) NOT NULL,
    `title` VARCHAR(180) NOT NULL,
    `category` VARCHAR(60) NOT NULL,
    `result_json` JSON NOT NULL,
    `model` VARCHAR(60) NOT NULL,
    `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    INDEX `idx_ai_insights_category_created`(`category`, `created_at`),
    INDEX `idx_ai_insights_created`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
