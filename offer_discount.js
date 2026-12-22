const express = require("express");
const router = express.Router();
const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const crypto = require("crypto");

const {
    PutObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const s3 = require("./s3");

const BUCKET = process.env.AWS_S3_BUCKET || "shiftfills";
const FOLDER = "offer-images";

// ==========================================
// ROLE AUTHORIZATION
// ==========================================

const allowRoles = (...roles) => {
    return (req, res, next) => {

        const userType = String(req.user?.USER_TYPE || "")
            .trim()
            .toUpperCase();

        if (!roles.includes(userType)) {
            return res.status(403).json({
                status: "FAILED",
                message: "Access denied. You are not authorized."
            });
        }

        next();
    };
};

// Apply authentication to all routes
router.use(authenticateToken);

// ==========================================
// IMAGE UPLOAD CONFIGURATION
// ==========================================

const upload = multer({
    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    },

    fileFilter: (req, file, cb) => {

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            return cb(
                new Error("Only JPG, PNG and WEBP images are allowed")
            );
        }

        cb(null, true);
    }
});

// ==========================================
// S3 IMAGE UPLOAD HELPER
// ==========================================

const uploadOfferImage = async (file) => {

    if (!file) {
        return null;
    }

    const extensions = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp"
    };

    const extension = extensions[file.mimetype];

    const imageKey =
        `${FOLDER}/offer_${Date.now()}_${crypto.randomUUID()}${extension}`;

    await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: imageKey,
        Body: file.buffer,
        ContentType: file.mimetype
    }));

    return imageKey;
};

// ==========================================
// S3 IMAGE DELETE HELPER
// ==========================================

const deleteOfferImage = async (imageKey) => {

    if (!imageKey || !imageKey.startsWith(`${FOLDER}/`)) {
        return;
    }

    await s3.send(new DeleteObjectCommand({
        Bucket: BUCKET,
        Key: imageKey
    }));
};

// ==========================================
// PARSE PRODUCT AND CATEGORY IDS
// ==========================================

const parseIds = (value, fieldName) => {

    if (value === undefined || value === null || value === "") {
        return [];
    }

    let ids;

    try {
        ids = typeof value === "string"
            ? JSON.parse(value)
            : value;
    } catch (error) {
        throw new Error(`${fieldName} must be a valid JSON array`);
    }

    if (!Array.isArray(ids)) {
        throw new Error(`${fieldName} must be an array`);
    }

    return ids;
};

// ==========================================
// INSERT OFFER
// ADMIN, SELLER
// POST /api/offers-discounts/insert
// ==========================================

router.post(
    "/insert",
    allowRoles("ADMIN", "SELLER"),
    upload.single("OFFER_IMAGE"),
    async (req, res) => {

        let imageKey = null;

        try {

            const {
                OFFER_NAME,
                OFFER_CODE,
                OFFER_TYPE,
                DISCOUNT_VALUE,
                MINIMUM_ORDER_AMOUNT,
                MAXIMUM_DISCOUNT,
                START_DATE,
                END_DATE,
                PRODUCT_IDS,
                CATEGORY_IDS
            } = req.body || {};

            const USER_ID = req.user.USER_ID || req.user.sub;

            // ==========================================
            // VALIDATE PRODUCT AND CATEGORY IDS
            // ==========================================

            const productIds = parseIds(
                PRODUCT_IDS,
                "PRODUCT_IDS"
            );

            const categoryIds = parseIds(
                CATEGORY_IDS,
                "CATEGORY_IDS"
            );

            // ==========================================
            // UPLOAD IMAGE TO S3
            // ==========================================

            if (req.file) {
                imageKey = await uploadOfferImage(req.file);
            }

            // ==========================================
            // INSERT OFFER
            // ==========================================

            await db.query(
                `CALL sp_m_offers_discounts_insert(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )`,
                [
                    OFFER_NAME,
                    OFFER_CODE,
                    imageKey,
                    OFFER_TYPE,
                    DISCOUNT_VALUE,
                    MINIMUM_ORDER_AMOUNT || 0,
                    MAXIMUM_DISCOUNT || null,
                    START_DATE || null,
                    END_DATE || null,
                    JSON.stringify(productIds),
                    JSON.stringify(categoryIds),
                    USER_ID
                ]
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offer inserted successfully",
                OFFER_IMAGE: imageKey
            });

        } catch (error) {

            // Delete newly uploaded image if DB insert fails
            if (imageKey) {
                try {
                    await deleteOfferImage(imageKey);
                } catch (cleanupError) {
                    console.error(
                        "S3 Cleanup Error:",
                        cleanupError
                    );
                }
            }

            console.error("Offer Insert Error:", error);

            return res.status(400).json({
                status: "FAILED",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// UPDATE OFFER
// ADMIN, SELLER
// PUT /api/offers-discounts/update
// ==========================================

router.put(
    "/update",
    allowRoles("ADMIN", "SELLER"),
    upload.single("OFFER_IMAGE"),
    async (req, res) => {

        let imageKey = null;

        try {

            const {
                OFFER_ID,
                OFFER_NAME,
                OFFER_CODE,
                OFFER_TYPE,
                DISCOUNT_VALUE,
                MINIMUM_ORDER_AMOUNT,
                MAXIMUM_DISCOUNT,
                START_DATE,
                END_DATE,
                PRODUCT_IDS,
                CATEGORY_IDS,
                STATUS
            } = req.body || {};

            const USER_ID = req.user.USER_ID || req.user.sub;

            // ==========================================
            // VALIDATE OFFER ID
            // ==========================================

            if (!OFFER_ID || !/^[1-9]\d*$/.test(String(OFFER_ID))) {
                return res.status(400).json({
                    status: "FAILED",
                    message: "Valid OFFER_ID is required"
                });
            }

            // ==========================================
            // VALIDATE PRODUCT AND CATEGORY IDS
            // ==========================================

            const productIds = parseIds(
                PRODUCT_IDS,
                "PRODUCT_IDS"
            );

            const categoryIds = parseIds(
                CATEGORY_IDS,
                "CATEGORY_IDS"
            );

            // ==========================================
            // GET EXISTING OFFER IMAGE
            // ==========================================

            const [existingOffers] = await db.query(
                `SELECT OFFER_ID, OFFER_IMAGE
                 FROM m_offers_discounts
                 WHERE OFFER_ID = ?`,
                [OFFER_ID]
            );

            if (existingOffers.length === 0) {
                return res.status(404).json({
                    status: "FAILED",
                    message: "Offer does not exist"
                });
            }

            const oldImageKey = existingOffers[0].OFFER_IMAGE;

            // ==========================================
            // UPLOAD NEW IMAGE TO S3
            // ==========================================

            if (req.file) {
                imageKey = await uploadOfferImage(req.file);
            }

            // ==========================================
            // UPDATE OFFER
            // ==========================================

            await db.query(
                `CALL sp_m_offers_discounts_update(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )`,
                [
                    OFFER_ID,
                    OFFER_NAME,
                    OFFER_CODE,
                    imageKey,
                    OFFER_TYPE,
                    DISCOUNT_VALUE,
                    MINIMUM_ORDER_AMOUNT || 0,
                    MAXIMUM_DISCOUNT || null,
                    START_DATE || null,
                    END_DATE || null,
                    JSON.stringify(productIds),
                    JSON.stringify(categoryIds),
                    STATUS,
                    USER_ID
                ]
            );

            // ==========================================
            // DELETE OLD IMAGE AFTER SUCCESSFUL UPDATE
            // ==========================================

            if (imageKey && oldImageKey &&
                oldImageKey !== imageKey) {

                try {
                    await deleteOfferImage(oldImageKey);
                } catch (cleanupError) {
                    console.error(
                        "Old S3 Image Delete Error:",
                        cleanupError
                    );
                }
            }

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offer updated successfully",
                OFFER_IMAGE: imageKey || oldImageKey
            });

        } catch (error) {

            // Delete newly uploaded image if DB update fails
            if (imageKey) {
                try {
                    await deleteOfferImage(imageKey);
                } catch (cleanupError) {
                    console.error(
                        "S3 Cleanup Error:",
                        cleanupError
                    );
                }
            }

            console.error("Offer Update Error:", error);

            return res.status(400).json({
                status: "FAILED",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// MULTER AND UPLOAD ERROR HANDLER
// ==========================================

router.use((error, req, res, next) => {

    console.error("Offer Upload Error:", error);

    return res.status(400).json({
        status: "FAILED",
        message: error.code === "LIMIT_FILE_SIZE"
            ? "Image size must not exceed 5 MB"
            : error.message || "Invalid upload request"
    });
});

// ==========================================
// GET OFFERS
// ADMIN, SELLER, CUSTOMER
// GET /api/offers-discounts/get
// ==========================================

router.get("/get", allowRoles("ADMIN", "SELLER", "CUSTOMER"), async (req, res) => {
    try {

        const OFFER_ID =
            req.query.OFFER_ID !== undefined
                ? req.query.OFFER_ID
                : -1;

        const LIMIT =
            req.query.LIMIT !== undefined
                ? req.query.LIMIT
                : 10;

        const OFFSET =
            req.query.OFFSET !== undefined
                ? req.query.OFFSET
                : 0;

        if (!/^-1$|^[0-9]+$/.test(String(OFFER_ID))) {
            return res.status(400).json({
                status: "FAILED",
                message: "Invalid OFFER_ID"
            });
        }

        if (!/^[0-9]+$/.test(String(LIMIT)) || Number(LIMIT) <= 0) {
            return res.status(400).json({
                status: "FAILED",
                message: "Invalid LIMIT"
            });
        }

        if (!/^[0-9]+$/.test(String(OFFSET))) {
            return res.status(400).json({
                status: "FAILED",
                message: "Invalid OFFSET"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_offers_discounts_get(?, ?, ?)",
            [
                OFFER_ID,
                Number(LIMIT),
                Number(OFFSET)
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            data: result[0]
        });

    } catch (error) {

        return res.status(400).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });

    }
});


// ==========================================
// DELETE OFFER
// ADMIN, SELLER
// DELETE /api/offers-discounts/delete
// ==========================================

router.delete("/delete", allowRoles("ADMIN", "SELLER"), async (req, res) => {
    try {

        const { OFFER_ID } = req.body || {};

        if (
            !OFFER_ID ||
            !/^[0-9]+$/.test(String(OFFER_ID)) ||
            Number(OFFER_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Invalid OFFER_ID"
            });
        }

        await db.query(
            "CALL sp_m_offers_discounts_delete(?)",
            [OFFER_ID]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Offer deactivated successfully"
        });

    } catch (error) {

        return res.status(400).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });

    }
});


module.exports = router;
