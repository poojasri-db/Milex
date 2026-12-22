const express = require("express");
const multer = require("multer");
const path = require("path");
const { randomUUID } = require("crypto");

const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");
const s3 = require("./s3");

const {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const {
    getSignedUrl
} = require("@aws-sdk/s3-request-presigner");

const BUCKET = process.env.AWS_S3_BUCKET || "shiftfills";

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
// MULTER IMAGE CONFIGURATION
// ==========================================

const allowedExtensions = {
    "image/jpeg": [".jpg", ".jpeg"],
    "image/png": [".png"],
    "image/webp": [".webp"]
};

const uploadImages = multer({
    storage: multer.memoryStorage(),

    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 2
    },

    fileFilter: (req, file, cb) => {

        const extension = path.extname(
            file.originalname
        ).toLowerCase();

        if (
            !allowedExtensions[file.mimetype] ||
            !allowedExtensions[file.mimetype].includes(extension)
        ) {
            return cb(
                new Error("Only JPG, PNG and WEBP images are allowed")
            );
        }

        cb(null, true);
    }

}).fields([
    {
        name: "OFFER_IMAGE",
        maxCount: 1
    },
    {
        name: "BANNER_IMAGE",
        maxCount: 1
    }
]);

// ==========================================
// IMAGE UPLOAD TO S3
// ==========================================

async function uploadImage(file, folderName) {

    if (!file) {
        return null;
    }

    const extension = path.extname(
        file.originalname
    ).toLowerCase();

    const imageKey = `${folderName}/${randomUUID()}${extension}`;

    await s3.send(
        new PutObjectCommand({
            Bucket: BUCKET,
            Key: imageKey,
            Body: file.buffer,
            ContentType: file.mimetype
        })
    );

    return imageKey;
}

// ==========================================
// GENERATE SIGNED S3 IMAGE URL
// ==========================================

async function getImageUrl(imageKey) {

    if (!imageKey) {
        return null;
    }

    const command = new GetObjectCommand({
        Bucket: BUCKET,
        Key: imageKey
    });

    return await getSignedUrl(s3, command, {
        expiresIn: 3600
    });
}

// ==========================================
// DELETE NEWLY UPLOADED IMAGE ON FAILURE
// ==========================================

async function deleteImage(imageKey) {

    if (!imageKey) {
        return;
    }

    try {

        await s3.send(
            new DeleteObjectCommand({
                Bucket: BUCKET,
                Key: imageKey
            })
        );

    } catch (error) {

        console.error("S3 Cleanup Error:", error.message);

    }
}

// ==========================================
// PARSE PRODUCT AND CATEGORY IDS
// ==========================================

function parseIds(value, fieldName) {

    if (value === undefined || value === null || value === "") {
        return [];
    }

    let ids = value;

    if (typeof value === "string") {
        try {
            ids = JSON.parse(value);
        } catch {
            throw new Error(`${fieldName} must be a JSON array`);
        }
    }

    if (!Array.isArray(ids)) {
        throw new Error(`${fieldName} must be an array`);
    }

    if (ids.some(id =>
        !Number.isSafeInteger(Number(id)) || Number(id) <= 0
    )) {
        throw new Error(`${fieldName} must contain valid IDs`);
    }

    return [...new Set(ids.map(Number))];
}

// ==========================================
// VALIDATE OFFER DATA
// ==========================================

function validateOffer(body) {

    if (!body.OFFER_NAME || !String(body.OFFER_NAME).trim()) {
        throw new Error("Offer name is required");
    }

    if (!body.OFFER_CODE || !String(body.OFFER_CODE).trim()) {
        throw new Error("Offer code is required");
    }

    if (
        !Number.isFinite(Number(body.DISCOUNT_VALUE)) ||
        Number(body.DISCOUNT_VALUE) <= 0
    ) {
        throw new Error("Discount value must be greater than 0");
    }

    const productIds = parseIds(body.PRODUCT_IDS, "PRODUCT_IDS");
    const categoryIds = parseIds(body.CATEGORY_IDS, "CATEGORY_IDS");

    if (productIds.length === 0 && categoryIds.length === 0) {
        throw new Error("Select at least one product or category");
    }

    return { productIds, categoryIds };
}

// ==========================================
// 1. INSERT OFFER AND BANNER
// POST /api/offer_discount/insert
// ==========================================

router.post(
    "/insert",
    allowRoles("ADMIN", "SELLER"),
    uploadImages,
    async (req, res) => {

        let offerImageKey = null;
        let bannerImageKey = null;

        try {

            const {
                OFFER_NAME,
                OFFER_CODE,
                BANNER_TITLE,
                BANNER_DESCRIPTION,
                BANNER_TAG,
                BANNER_TEXT,
                OFFER_TYPE,
                DISCOUNT_VALUE,
                MINIMUM_ORDER_AMOUNT,
                MAXIMUM_DISCOUNT,
                START_DATE,
                END_DATE
            } = req.body || {};

            const { productIds, categoryIds } =
                validateOffer(req.body || {});

            offerImageKey = await uploadImage(
                req.files?.OFFER_IMAGE?.[0],
                "offer-images"
            );

            bannerImageKey = await uploadImage(
                req.files?.BANNER_IMAGE?.[0],
                "offer-banners"
            );

            await db.query(
                `CALL sp_m_offers_discounts_insert(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?
                )`,
                [
                    OFFER_NAME,
                    OFFER_CODE,
                    offerImageKey,

                    bannerImageKey,
                    BANNER_TITLE || null,
                    BANNER_DESCRIPTION || null,
                    BANNER_TAG || null,
                    BANNER_TEXT || null,

                    OFFER_TYPE || null,
                    DISCOUNT_VALUE,
                    MINIMUM_ORDER_AMOUNT || null,
                    MAXIMUM_DISCOUNT || null,
                    START_DATE || null,
                    END_DATE || null,

                    JSON.stringify(productIds),
                    JSON.stringify(categoryIds),
                    req.user.USER_ID
                ]
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offer and banner inserted successfully",
                OFFER_IMAGE: offerImageKey,
                BANNER_IMAGE: bannerImageKey
            });

        } catch (error) {

            await deleteImage(offerImageKey);
            await deleteImage(bannerImageKey);

            console.error("Offer Insert Error:", error);

            return res.status(400).json({
                status: "FAILED",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 2. UPDATE OFFER AND BANNER
// PUT /api/offer_discount/update
// ==========================================

router.put(
    "/update",
    allowRoles("ADMIN", "SELLER"),
    uploadImages,
    async (req, res) => {

        let offerImageKey = null;
        let bannerImageKey = null;

        try {

            const {
                OFFER_ID,
                OFFER_NAME,
                OFFER_CODE,
                BANNER_TITLE,
                BANNER_DESCRIPTION,
                BANNER_TAG,
                BANNER_TEXT,
                OFFER_TYPE,
                DISCOUNT_VALUE,
                MINIMUM_ORDER_AMOUNT,
                MAXIMUM_DISCOUNT,
                START_DATE,
                END_DATE,
                STATUS
            } = req.body || {};

            if (
                !Number.isSafeInteger(Number(OFFER_ID)) ||
                Number(OFFER_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILED",
                    message: "Valid OFFER_ID is required"
                });
            }

            const { productIds, categoryIds } =
                validateOffer(req.body || {});

            offerImageKey = await uploadImage(
                req.files?.OFFER_IMAGE?.[0],
                "offer-images"
            );

            bannerImageKey = await uploadImage(
                req.files?.BANNER_IMAGE?.[0],
                "offer-banners"
            );

            await db.query(
                `CALL sp_m_offers_discounts_update(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?
                )`,
                [
                    OFFER_ID,
                    OFFER_NAME,
                    OFFER_CODE,
                    offerImageKey,

                    bannerImageKey,
                    BANNER_TITLE || null,
                    BANNER_DESCRIPTION || null,
                    BANNER_TAG || null,
                    BANNER_TEXT || null,

                    OFFER_TYPE || null,
                    DISCOUNT_VALUE,
                    MINIMUM_ORDER_AMOUNT || null,
                    MAXIMUM_DISCOUNT || null,
                    START_DATE || null,
                    END_DATE || null,

                    JSON.stringify(productIds),
                    JSON.stringify(categoryIds),
                    STATUS || "ACTIVE",
                    req.user.USER_ID
                ]
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offer and banner updated successfully",
                OFFER_ID,
                OFFER_IMAGE: offerImageKey,
                BANNER_IMAGE: bannerImageKey
            });

        } catch (error) {

            await deleteImage(offerImageKey);
            await deleteImage(bannerImageKey);

            console.error("Offer Update Error:", error);

            return res.status(400).json({
                status: "FAILED",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 3. GET OFFER AND BANNER
// GET /api/offer_discount/get
// ==========================================

router.get(
    "/get",
    allowRoles("ADMIN", "SELLER", "CUSTOMER"),
    async (req, res) => {

        try {

            const offerId = Number(req.query.OFFER_ID ?? -1);
            const limit = Number(req.query.LIMIT ?? 10);
            const offset = Number(req.query.OFFSET ?? 0);

            if (
                !Number.isSafeInteger(offerId) ||
                (offerId !== -1 && offerId <= 0)
            ) {
                return res.status(400).json({
                    status: "FAILED",
                    message: "Valid OFFER_ID is required"
                });
            }

            if (
                !Number.isSafeInteger(limit) ||
                limit <= 0 ||
                !Number.isSafeInteger(offset) ||
                offset < 0
            ) {
                return res.status(400).json({
                    status: "FAILED",
                    message: "Invalid LIMIT or OFFSET"
                });
            }

            const [result] = await db.query(
                "CALL sp_m_offers_discounts_get(?, ?, ?)",
                [offerId, limit, offset]
            );

            const rows = result[0] || [];
            const offerMap = new Map();

            // Group product and category mappings
            // into one record per offer.

            for (const row of rows) {

                if (!offerMap.has(row.OFFER_ID)) {

                    offerMap.set(row.OFFER_ID, {
                        OFFER_ID: row.OFFER_ID,
                        OFFER_NAME: row.OFFER_NAME,
                        OFFER_CODE: row.OFFER_CODE,
                        OFFER_IMAGE: row.OFFER_IMAGE,

                        BANNER_IMAGE: row.BANNER_IMAGE,
                        BANNER_TITLE: row.BANNER_TITLE,
                        BANNER_DESCRIPTION: row.BANNER_DESCRIPTION,
                        BANNER_TAG: row.BANNER_TAG,
                        BANNER_TEXT: row.BANNER_TEXT,

                        OFFER_TYPE: row.OFFER_TYPE,
                        DISCOUNT_VALUE: row.DISCOUNT_VALUE,
                        MINIMUM_ORDER_AMOUNT: row.MINIMUM_ORDER_AMOUNT,
                        MAXIMUM_DISCOUNT: row.MAXIMUM_DISCOUNT,
                        START_DATE: row.START_DATE,
                        END_DATE: row.END_DATE,

                        PRODUCTS: [],
                        CATEGORIES: [],

                        STATUS: row.STATUS,
                        CREATED_BY: row.CREATED_BY,
                        UPDATED_BY: row.UPDATED_BY,
                        CREATED_AT: row.CREATED_AT,
                        UPDATED_AT: row.UPDATED_AT
                    });
                }

                const offer = offerMap.get(row.OFFER_ID);

                if (
                    row.PRODUCT_ID != null &&
                    row.PRODUCT_NAME != null &&
                    !offer.PRODUCTS.some(
                        p => p.PRODUCT_ID === row.PRODUCT_ID
                    )
                ) {
                    offer.PRODUCTS.push({
                        PRODUCT_ID: row.PRODUCT_ID,
                        PRODUCT_NAME: row.PRODUCT_NAME
                    });
                }

                if (
                    row.CATEGORY_ID != null &&
                    row.CATEGORY_NAME != null &&
                    !offer.CATEGORIES.some(
                        c => c.CATEGORY_ID === row.CATEGORY_ID
                    )
                ) {
                    offer.CATEGORIES.push({
                        CATEGORY_ID: row.CATEGORY_ID,
                        CATEGORY_NAME: row.CATEGORY_NAME
                    });
                }
            }

            // Generate signed URLs for both images

            const offers = await Promise.all(
                Array.from(offerMap.values()).map(async offer => {

                    const [offerUrl, bannerUrl] = await Promise.all([
                        getImageUrl(offer.OFFER_IMAGE),
                        getImageUrl(offer.BANNER_IMAGE)
                    ]);

                    return {
                        ...offer,
                        OFFER_IMAGE_URL: offerUrl,
                        BANNER_IMAGE_URL: bannerUrl
                    };
                })
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offers fetched successfully",
                count: offers.length,
                limit,
                offset,
                data: offers
            });

        } catch (error) {

            console.error("Offer GET Error:", error);

            return res.status(500).json({
                status: "FAILED",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 4. DELETE OFFER (SOFT DELETE)
// DELETE /api/offer_discount/delete
// ==========================================

router.delete(
    "/delete",
    allowRoles("ADMIN", "SELLER"),
    async (req, res) => {

        try {

            const OFFER_ID =
                req.body?.OFFER_ID ?? req.query?.OFFER_ID;

            if (
                !Number.isSafeInteger(Number(OFFER_ID)) ||
                Number(OFFER_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILED",
                    message: "Valid OFFER_ID is required"
                });
            }

            await db.query(
                "CALL sp_m_offers_discounts_delete(?, ?)",
                [
                    OFFER_ID,
                    req.user.USER_ID
                ]
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Offer deleted successfully",
                OFFER_ID
            });

        } catch (error) {

            console.error("Offer Delete Error:", error);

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

    console.error("Offer Upload Error:", error.message);

    return res.status(400).json({
        status: "FAILED",
        message: error.message || "Invalid upload request"
    });
});

module.exports = router;