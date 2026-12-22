const express = require("express");
const router = express.Router();
const multer = require("multer");

const db = require("./db");
const s3 = require("./s3");

const {
    PutObjectCommand
} = require("@aws-sdk/client-s3");

const { randomUUID } = require("crypto");

// S3 CONFIGURATION

const BUCKET_NAME = process.env.AWS_BUCKET_NAME;
const REGION = process.env.AWS_REGION || "ap-south-1";

// MULTER CONFIGURATION

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            return cb(new Error("Only JPG, PNG and WEBP images are allowed"));
        }

        cb(null, true);
    }
});

const uploadImages = upload.fields([
    { name: "OFFER_IMAGE", maxCount: 1 },
    { name: "BANNER_IMAGE", maxCount: 1 }
]);

// S3 IMAGE UPLOAD FUNCTION

async function uploadToS3(file, folder) {

    if (!file) return null;

    if (!BUCKET_NAME) {
        throw new Error("S3 bucket name is not configured");
    }

    const extensions = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp"
    };

    const extension = extensions[file.mimetype];

    const key = `${folder}/${randomUUID()}.${extension}`;

    const command = new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype
    });

    await s3.send(command);

    return `https://${BUCKET_NAME}.s3.${REGION}.amazonaws.com/${key}`;
}

// JSON ARRAY PARSER

function parseIds(value, fieldName) {

    if (value === undefined || value === null || value === "") {
        return "[]";
    }

    let ids;

    try {
        ids = typeof value === "string"
            ? JSON.parse(value)
            : value;
    } catch {
        throw new Error(`${fieldName} must be a valid JSON array`);
    }

    if (!Array.isArray(ids)) {
        throw new Error(`${fieldName} must be an array`);
    }

    if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
        throw new Error(`${fieldName} must contain positive integer IDs`);
    }

    return JSON.stringify(ids);
}

// ERROR RESPONSE

function errorResponse(res, error) {

    console.error("Offer Discount API Error:", error.message);

    return res.status(400).json({
        status: "FAILED",
        message: error.message
    });
}

// ==================================================
// INSERT OFFER DISCOUNT
// ==================================================

router.post("/insert", uploadImages, async (req, res) => {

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
            END_DATE,
            PRODUCT_IDS,
            CATEGORY_IDS,
            CREATED_BY
        } = req.body;

        const productIds = parseIds(PRODUCT_IDS, "PRODUCT_IDS");
        const categoryIds = parseIds(CATEGORY_IDS, "CATEGORY_IDS");

        const offerImage = await uploadToS3(
            req.files?.OFFER_IMAGE?.[0],
            "offer-discount"
        );

        const bannerImage = await uploadToS3(
            req.files?.BANNER_IMAGE?.[0],
            "offer-discount/banner"
        );

        const [result] = await db.query(
            `CALL sp_m_offers_discounts_insert(
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,
            [
                OFFER_NAME || null,
                OFFER_CODE || null,
                offerImage,

                bannerImage,
                BANNER_TITLE || null,
                BANNER_DESCRIPTION || null,
                BANNER_TAG || null,
                BANNER_TEXT || null,

                OFFER_TYPE || null,
                DISCOUNT_VALUE ?? null,
                MINIMUM_ORDER_AMOUNT ?? null,
                MAXIMUM_DISCOUNT ?? null,
                START_DATE || null,
                END_DATE || null,
                productIds,
                categoryIds,
                CREATED_BY || null
            ]
        );

        return res.status(201).json({
            status: "SUCCESS",
            message: "Offer created successfully"
        });

    } catch (error) {
        return errorResponse(res, error);
    }
});

// ==================================================
// UPDATE OFFER DISCOUNT
// ==================================================

router.put("/update", uploadImages, async (req, res) => {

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
            PRODUCT_IDS,
            CATEGORY_IDS,
            STATUS,
            UPDATED_BY
        } = req.body;

        const productIds = parseIds(PRODUCT_IDS, "PRODUCT_IDS");
        const categoryIds = parseIds(CATEGORY_IDS, "CATEGORY_IDS");

        const offerImage = await uploadToS3(
            req.files?.OFFER_IMAGE?.[0],
            "offer-discount"
        );

        const bannerImage = await uploadToS3(
            req.files?.BANNER_IMAGE?.[0],
            "offer-discount/banner"
        );

        const [result] = await db.query(
            `CALL sp_m_offers_discounts_update(
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,
            [
                OFFER_ID || null,
                OFFER_NAME || null,
                OFFER_CODE || null,
                offerImage,

                bannerImage,
                BANNER_TITLE || null,
                BANNER_DESCRIPTION || null,
                BANNER_TAG || null,
                BANNER_TEXT || null,

                OFFER_TYPE || null,
                DISCOUNT_VALUE ?? null,
                MINIMUM_ORDER_AMOUNT ?? null,
                MAXIMUM_DISCOUNT ?? null,
                START_DATE || null,
                END_DATE || null,
                productIds,
                categoryIds,
                STATUS || "ACTIVE",
                UPDATED_BY || null
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Offer updated successfully"
        });

    } catch (error) {
        return errorResponse(res, error);
    }
});

// ==================================================
// GET OFFER DISCOUNT
// ==================================================

router.get("/get", async (req, res) => {

    try {

        const {
            OFFER_ID = -1,
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        const offerId = Number(OFFER_ID);
        const limit = Number(LIMIT);
        const offset = Number(OFFSET);

        if (
            !Number.isSafeInteger(offerId) ||
            (offerId !== -1 && offerId <= 0) ||
            !Number.isSafeInteger(limit) ||
            limit <= 0 ||
            !Number.isSafeInteger(offset) ||
            offset < 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Invalid OFFER_ID, LIMIT or OFFSET"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_offers_discounts_get(?, ?, ?)",
            [offerId, limit, offset]
        );

        const data = result[0];

        return res.status(200).json({
            status: "SUCCESS",
            message: "Offers fetched successfully",
            count: data.length,
            data: data
        });

    } catch (error) {
        return errorResponse(res, error);
    }
});

// ==================================================
// DELETE OFFER DISCOUNT
// ==================================================

router.delete("/delete", async (req, res) => {

    try {

        const OFFER_ID = req.body?.OFFER_ID ?? req.query.OFFER_ID;

        if (!OFFER_ID || !Number.isSafeInteger(Number(OFFER_ID)) ||
            Number(OFFER_ID) <= 0) {

            return res.status(400).json({
                status: "FAILED",
                message: "Valid OFFER_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_offers_discounts_delete(?)",
            [OFFER_ID]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Offer deleted successfully"
        });

    } catch (error) {
        return errorResponse(res, error);
    }
});

// MULTER ERROR HANDLER

router.use((error, req, res, next) => {

    return res.status(400).json({
        status: "FAILED",
        message: error.message
    });
});

module.exports = router;