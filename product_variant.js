const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const path = require("path");
const crypto = require("crypto");

const {
    S3Client,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const { Upload } = require("@aws-sdk/lib-storage");

// =====================================================
// AWS CONFIGURATION
// =====================================================

const AWS_REGION = process.env.AWS_REGION || "ap-south-1";
const BUCKET_NAME = process.env.AWS_S3_BUCKET || "shiftfills";

const s3 = new S3Client({
    region: AWS_REGION
});

// =====================================================
// TOKEN DETAILS
// =====================================================

function getTokenDetails(req) {
    const user = req.user || {};

    const sellerId =
        user.SELLER_ID ??
        user.seller_id ??
        user.SELLERID ??
        user.sellerId;

    const userId =
        user.USER_ID ??
        user.user_id ??
        user.ID ??
        user.id ??
        user.userId;

    const sellerName =
        user.SELLER_NAME ??
        user.seller_name ??
        user.sellerName ??
        null;

    if (!sellerId || !Number.isInteger(Number(sellerId))) {
        throw new Error("SELLER_ID is missing from authentication token");
    }

    if (!userId || !Number.isInteger(Number(userId))) {
        throw new Error("USER_ID is missing from authentication token");
    }

    return {
        SELLER_ID: Number(sellerId),
        USER_ID: Number(userId),
        SELLER_NAME: sellerName
    };
}

// =====================================================
// MULTER CONFIGURATION
// =====================================================

const imageStorage = multer.memoryStorage();

const imageUpload = multer({
    storage: imageStorage,
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 20
    },
    fileFilter: (req, file, cb) => {
        if (!file.mimetype.startsWith("image/")) {
            return cb(new Error("Only image files are allowed"));
        }

        cb(null, true);
    }
});

const videoStorage = multer.memoryStorage();

const videoUpload = multer({
    storage: videoStorage,
    limits: {
        fileSize: 100 * 1024 * 1024,
        files: 20
    },
    fileFilter: (req, file, cb) => {
        if (!file.mimetype.startsWith("video/")) {
            return cb(new Error("Only video files are allowed"));
        }

        cb(null, true);
    }
});

// Combined upload middleware for variant insert/update.
const combinedUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 100 * 1024 * 1024,
        files: 40
    }
});

function handleVariantMedia(req, res, next) {
    combinedUpload.any()(req, res, (err) => {
        if (err) {
            return res.status(400).json({
                success: false,
                message: err.message
            });
        }

        const files = req.files || [];

        let imageCount = 0;
        let videoCount = 0;

        for (const file of files) {
            const field = file.fieldname;

            const isImageField =
                /^images_(\d+|null)$/.test(field) ||
                field === "images" ||
                field === "new_images";

            const isVideoField =
                /^videos_(\d+|null)$/.test(field) ||
                field === "videos" ||
                field === "new_videos";

            if (!isImageField && !isVideoField) {
                return res.status(400).json({
                    success: false,
                    message: `Invalid media field: ${field}`
                });
            }

            if (isImageField) {
                if (!file.mimetype.startsWith("image/")) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} accepts only image files`
                    });
                }

                if (file.size > 10 * 1024 * 1024) {
                    return res.status(400).json({
                        success: false,
                        message: "Image size cannot exceed 10 MB"
                    });
                }

                imageCount++;
            }

            if (isVideoField) {
                if (!file.mimetype.startsWith("video/")) {
                    return res.status(400).json({
                        success: false,
                        message: `${field} accepts only video files`
                    });
                }

                videoCount++;
            }
        }

        if (imageCount > 20 || videoCount > 20) {
            return res.status(400).json({
                success: false,
                message: "Maximum 20 images and 20 videos are allowed"
            });
        }

        next();
    });
}

// =====================================================
// COMMON HELPERS
// =====================================================

function parseJsonArray(value, fieldName) {
    if (value === undefined || value === null || value === "") {
        return [];
    }

    let parsed = value;

    if (typeof value === "string") {
        try {
            parsed = JSON.parse(value);
        } catch (error) {
            throw new Error(`${fieldName} must be a valid JSON array`);
        }
    }

    if (!Array.isArray(parsed)) {
        throw new Error(`${fieldName} must be an array`);
    }

    return parsed;
}

function validateIds(ids, fieldName) {
    const parsed = ids.map(Number);

    if (
        parsed.some(id => !Number.isInteger(id) || id <= 0) ||
        new Set(parsed).size !== parsed.length
    ) {
        throw new Error(`${fieldName} contains invalid or duplicate IDs`);
    }

    return parsed;
}

function getPublicUrl(key) {
    const encodedKey = key
        .split("/")
        .map(part => encodeURIComponent(part))
        .join("/");

    return `https://${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com/${encodedKey}`;
}

function getS3Key(url) {
    if (!url) return null;

    try {
        const parsed = new URL(url);

        const expectedHost =
            `${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com`;

        if (parsed.hostname !== expectedHost) {
            return null;
        }

        return decodeURIComponent(parsed.pathname.substring(1));
    } catch (error) {
        return null;
    }
}

async function uploadToS3(file, productId, variantId, type) {
    const allowedExtensions = type === "images"
        ? [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]
        : [".mp4", ".mov", ".webm", ".m4v", ".avi"];

    const ext = path.extname(file.originalname).toLowerCase();

    if (!allowedExtensions.includes(ext)) {
        throw new Error(`Unsupported ${type} file extension: ${ext}`);
    }

    const key =
        `products/${productId}/variants/${variantId}/${type}/${crypto.randomUUID()}${ext}`;

    const upload = new Upload({
        client: s3,
        params: {
            Bucket: BUCKET_NAME,
            Key: key,
            Body: file.buffer,
            ContentType: file.mimetype
        }
    });

    await upload.done();

    return getPublicUrl(key);
}

async function deleteS3File(url) {
    const key = getS3Key(url);

    if (!key) return;

    await s3.send(new DeleteObjectCommand({
        Bucket: BUCKET_NAME,
        Key: key
    }));
}

async function cleanupUploadedFiles(urls) {
    for (const url of urls) {
        try {
            await deleteS3File(url);
        } catch (error) {
            console.error("S3 cleanup error:", error.message);
        }
    }
}

async function checkVariant(productId, variantId, sellerId, connection = db) {
    const [rows] = await connection.query(
        `SELECT VARIANT_ID
         FROM o_product_variant
         WHERE VARIANT_ID = ?
           AND PRODUCT_ID = ?
           AND SELLER_ID = ?`,
        [variantId, productId, sellerId]
    );

    return rows.length > 0;
}

function getFilesByField(files, fieldName) {
    return (files || []).filter(file => file.fieldname === fieldName);
}

function getVariantInsertId(result) {
    const rows = result?.[0] || [];

    const row = rows.find(item =>
        item.VARIANT_ID !== undefined
    );

    if (row) return Number(row.VARIANT_ID);

    if (result?.insertId) {
        return Number(result.insertId);
    }

    return null;
}

// =====================================================
// INSERT VARIANT + MULTIPLE IMAGES + MULTIPLE VIDEOS
// POST /api/product-variant/insert
// =====================================================

router.post(
    "/insert",
    authenticateToken,
    handleVariantMedia,
    async (req, res) => {

        const uploadedFiles = [];
        let connection;

        try {

            // ==========================================
            // AUTHENTICATED USER
            // ==========================================

            const user = req.user;

            const USER_ID = user.USER_ID;

            const USER_TYPE = String(user.USER_TYPE || "")
                .trim()
                .toUpperCase();

            if (!["SELLER", "ADMIN"].includes(USER_TYPE)) {
                return res.status(403).json({
                    success: false,
                    message: "Only SELLER and ADMIN can insert variants"
                });
            }

            // ==========================================
            // REQUEST BODY
            // ==========================================

            const {
                VARIANT_NAME,
                BARCODE,
                SIZE,
                COLOR,
                MATERIAL,
                WEIGHT,
                PRICE,
                STOCK_QUANTITY,
                VARIANT_IMAGE,
                PRODUCT_ID
            } = req.body;

            if (
                !PRODUCT_ID ||
                !Number.isSafeInteger(Number(PRODUCT_ID)) ||
                Number(PRODUCT_ID) <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Valid PRODUCT_ID is required"
                });
            }

            const productId = Number(PRODUCT_ID);

            // ==========================================
            // PARSE SIZES
            // ==========================================

            let sizes = parseJsonArray(SIZE, "SIZE");

            if (sizes.length === 0) {
                sizes = [null];
            }

            sizes = sizes.map(size => {

                if (
                    size === null ||
                    size === "" ||
                    size === "null"
                ) {
                    return null;
                }

                const id = Number(size);

                if (!Number.isInteger(id) || id <= 0) {
                    throw new Error("Invalid SIZE value");
                }

                return id;
            });

            if (new Set(sizes).size !== sizes.length) {
                throw new Error(
                    "Duplicate SIZE values are not allowed"
                );
            }

            // ==========================================
            // VALIDATE MEDIA FIELDS
            // ==========================================

            const files = req.files || [];

            for (const file of files) {

                const match = file.fieldname.match(
                    /^(images|videos)_(\d+|null)$/
                );

                if (!match) {
                    throw new Error(
                        "Insert media fields must use images_SIZE_ID, videos_SIZE_ID, images_null or videos_null"
                    );
                }

                const sizeValue = match[2] === "null"
                    ? null
                    : Number(match[2]);

                if (!sizes.includes(sizeValue)) {
                    throw new Error(
                        `Media field ${file.fieldname} does not match any requested SIZE`
                    );
                }
            }

            // ==========================================
            // DATABASE CONNECTION
            // ==========================================

            connection = await db.getConnection();

            await connection.beginTransaction();

            // ==========================================
            // GET PRODUCT AND VALIDATE OWNERSHIP
            // ==========================================

            const [productRows] = await connection.query(
                `SELECT
                    PRODUCT_ID,
                    SELLER_ID,
                    IS_ACTIVE
                 FROM m_products
                 WHERE PRODUCT_ID = ?
                 LIMIT 1
                 FOR UPDATE`,
                [productId]
            );

            if (productRows.length === 0) {

                const error = new Error("Product does not exist");
                error.statusCode = 404;
                throw error;
            }

            const product = productRows[0];

            if (
                String(product.IS_ACTIVE || "").trim().toUpperCase() !== "ACTIVE"
            ) {
                const error = new Error("Product is inactive");
                error.statusCode = 400;
                throw error;
            }

            // ==========================================
            // SELLER OWNERSHIP VALIDATION
            // ==========================================

            const FINAL_SELLER_ID = product.SELLER_ID === null
                ? null
                : Number(product.SELLER_ID);

            if (USER_TYPE === "SELLER") {

                if (
                    !user.SELLER_ID ||
                    Number(user.SELLER_ID) !== FINAL_SELLER_ID
                ) {
                    const error = new Error(
                        "You are not authorized to insert variants for this product"
                    );

                    error.statusCode = 403;
                    throw error;
                }
            }

            // ADMIN CAN INSERT VARIANTS FOR BOTH:
            // SELLER-OWNED PRODUCTS AND PLATFORM PRODUCTS.

            // ==========================================
            // SELLER NAME
            // ==========================================

            let SELLER_NAME = null;

            if (FINAL_SELLER_ID !== null) {

                const [sellerRows] = await connection.query(
                    `SELECT SELLER_NAME
                     FROM m_seller_onboarding
                     WHERE SELLER_ID = ?
                     LIMIT 1`,
                    [FINAL_SELLER_ID]
                );

                if (sellerRows.length === 0) {

                    const error = new Error("Seller does not exist");
                    error.statusCode = 400;
                    throw error;
                }

                SELLER_NAME = sellerRows[0].SELLER_NAME;
            }

            // ==========================================
            // INSERT VARIANTS
            // ==========================================

            const insertedVariants = [];

            for (const sizeId of sizes) {

                const [result] = await connection.query(
                    `CALL sp_o_product_variant_insert(
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )`,
                    [
                        VARIANT_NAME || null,
                        BARCODE || null,
                        sizeId,
                        COLOR || null,
                        MATERIAL || null,
                        WEIGHT || null,
                        PRICE || 0,
                        STOCK_QUANTITY || 0,
                        VARIANT_IMAGE || null,
                        productId,
                        FINAL_SELLER_ID,
                        SELLER_NAME,
                        USER_ID
                    ]
                );

                const variantId = getVariantInsertId(result);

                if (!variantId) {
                    throw new Error(
                        "Unable to retrieve inserted VARIANT_ID. Check sp_o_product_variant_insert output."
                    );
                }

                // ==========================================
                // VARIANT MEDIA
                // ==========================================

                const variantImages = files.filter(file =>
                    file.fieldname ===
                    `images_${sizeId === null ? "null" : sizeId}`
                );

                const variantVideos = files.filter(file =>
                    file.fieldname ===
                    `videos_${sizeId === null ? "null" : sizeId}`
                );

                const insertedImages = [];
                const insertedVideos = [];

                // ==========================================
                // UPLOAD IMAGES
                // ==========================================

                for (const file of variantImages) {

                    const imageUrl = await uploadToS3(
                        file,
                        productId,
                        variantId,
                        "images"
                    );

                    uploadedFiles.push(imageUrl);

                    const [imageResult] = await connection.query(
                        `INSERT INTO o_product_variant_image
                         (VARIANT_ID, IMAGE_PATH)
                         VALUES (?, ?)`,
                        [variantId, imageUrl]
                    );

                    insertedImages.push({
                        VARIANT_IMAGE_ID: imageResult.insertId,
                        IMAGE_PATH: imageUrl
                    });
                }

                // ==========================================
                // UPLOAD VIDEOS
                // ==========================================

                for (const file of variantVideos) {

                    const videoUrl = await uploadToS3(
                        file,
                        productId,
                        variantId,
                        "videos"
                    );

                    uploadedFiles.push(videoUrl);

                    const [videoResult] = await connection.query(
                        `INSERT INTO o_product_variant_video
                         (VARIANT_ID, VIDEO_PATH, CREATED_BY)
                         VALUES (?, ?, ?)`,
                        [
                            variantId,
                            videoUrl,
                            USER_ID
                        ]
                    );

                    insertedVideos.push({
                        VARIANT_VIDEO_ID: videoResult.insertId,
                        VIDEO_PATH: videoUrl
                    });
                }

                insertedVariants.push({

                    VARIANT_ID: variantId,

                    PRODUCT_ID: productId,

                    SELLER_ID: FINAL_SELLER_ID,

                    SIZE: sizeId,

                    IMAGES: insertedImages,

                    VIDEOS: insertedVideos
                });
            }

            // ==========================================
            // COMMIT
            // ==========================================

            await connection.commit();

            return res.status(201).json({

                success: true,

                message: "Product variant(s) inserted successfully",

                data: {

                    PRODUCT_ID: productId,

                    SELLER_ID: FINAL_SELLER_ID,

                    CREATED_BY: USER_ID,

                    PRODUCT_OWNER: FINAL_SELLER_ID === null
                        ? "ADMIN"
                        : "SELLER",

                    variants: insertedVariants
                }
            });

        } catch (error) {

            console.error("Variant Insert Error:", error);

            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error(
                        "Rollback Error:",
                        rollbackError.message
                    );
                }
            }

            await cleanupUploadedFiles(uploadedFiles);

            return res.status(error.statusCode || 500).json({

                success: false,

                message: error.sqlMessage ||
                    error.message ||
                    "Failed to insert product variant"
            });

        } finally {

            if (connection) {
                connection.release();
            }

            cleanupTempFiles?.(req.files || []);
        }
    }
);


// =====================================================
// UPDATE VARIANT + REPLACE / ADD IMAGES AND VIDEOS
// PUT /api/product-variant/update
// =====================================================

router.put(
    "/update",
    authenticateToken,
    handleVariantMedia,
    async (req, res) => {

        const uploadedFiles = [];
        let connection;

        try {

            // ==========================================
            // AUTHENTICATED USER
            // ==========================================

            const user = req.user;

            const USER_ID = user.USER_ID;

            const USER_TYPE = String(
                user.USER_TYPE ||
                user.LOGIN_TYPE ||
                user.ROLE ||
                ""
            ).trim().toUpperCase();

            const TOKEN_SELLER_ID = user.SELLER_ID
                ? Number(user.SELLER_ID)
                : null;

            if (!["ADMIN", "SELLER"].includes(USER_TYPE)) {
                return res.status(403).json({
                    success: false,
                    message: "Only ADMIN and SELLER can update variants"
                });
            }

            if (
                USER_TYPE === "SELLER" &&
                (
                    !TOKEN_SELLER_ID ||
                    !Number.isInteger(TOKEN_SELLER_ID)
                )
            ) {
                return res.status(401).json({
                    success: false,
                    message: "SELLER_ID is missing from authentication token"
                });
            }

            // ==========================================
            // REQUEST BODY
            // ==========================================

            const {
                VARIANT_ID,
                VARIANT_NAME,
                BARCODE,
                SIZE,
                COLOR,
                MATERIAL,
                WEIGHT,
                PRICE,
                STOCK_QUANTITY,
                VARIANT_IMAGE,
                PRODUCT_ID,
                STATUS,
                IMAGE_IDS,
                VIDEO_IDS
            } = req.body;

            if (
                !VARIANT_ID ||
                !PRODUCT_ID ||
                !Number.isSafeInteger(Number(VARIANT_ID)) ||
                !Number.isSafeInteger(Number(PRODUCT_ID)) ||
                Number(VARIANT_ID) <= 0 ||
                Number(PRODUCT_ID) <= 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Valid VARIANT_ID and PRODUCT_ID are required"
                });
            }

            const variantId = Number(VARIANT_ID);
            const productId = Number(PRODUCT_ID);

            // ==========================================
            // VALIDATE IMAGE AND VIDEO IDS
            // ==========================================

            const imageIds = validateIds(
                parseJsonArray(IMAGE_IDS, "IMAGE_IDS"),
                "IMAGE_IDS"
            );

            const videoIds = validateIds(
                parseJsonArray(VIDEO_IDS, "VIDEO_IDS"),
                "VIDEO_IDS"
            );

            // ==========================================
            // REQUEST FILES
            // ==========================================

            const files = req.files || [];

            const replacementImages = getFilesByField(
                files,
                "images"
            );

            const replacementVideos = getFilesByField(
                files,
                "videos"
            );

            const newImages = getFilesByField(
                files,
                "new_images"
            );

            const newVideos = getFilesByField(
                files,
                "new_videos"
            );

            // ==========================================
            // VALIDATE REPLACEMENT COUNTS
            // ==========================================

            if (replacementImages.length !== imageIds.length) {
                throw new Error(
                    "Number of images must match the IMAGE_IDS array"
                );
            }

            if (replacementVideos.length !== videoIds.length) {
                throw new Error(
                    "Number of videos must match the VIDEO_IDS array"
                );
            }

            // ==========================================
            // VALIDATE MEDIA FIELD NAMES
            // ==========================================

            if (files.some(file =>
                /^images_(\d+|null)$/.test(file.fieldname) ||
                /^videos_(\d+|null)$/.test(file.fieldname)
            )) {
                throw new Error(
                    "Use images, videos, new_images or new_videos fields during update"
                );
            }

            // ==========================================
            // DATABASE CONNECTION
            // ==========================================

            connection = await db.getConnection();

            await connection.beginTransaction();

            // ==========================================
            // VALIDATE PRODUCT AND VARIANT
            // ==========================================

            const [variantRows] = await connection.query(
                `SELECT
                    v.VARIANT_ID,
                    v.PRODUCT_ID,
                    v.SELLER_ID,
                    p.SELLER_ID AS PRODUCT_SELLER_ID
                 FROM o_product_variant v
                 INNER JOIN m_products p
                    ON p.PRODUCT_ID = v.PRODUCT_ID
                 WHERE v.VARIANT_ID = ?
                   AND v.PRODUCT_ID = ?
                 LIMIT 1
                 FOR UPDATE`,
                [
                    variantId,
                    productId
                ]
            );

            if (variantRows.length === 0) {

                const error = new Error(
                    "Variant does not exist for this product"
                );

                error.statusCode = 404;

                throw error;
            }

            const variant = variantRows[0];

            // ==========================================
            // GET ACTUAL SELLER ID
            // ==========================================

            const FINAL_SELLER_ID = variant.SELLER_ID === null
                ? null
                : Number(variant.SELLER_ID);

            // ==========================================
            // SELLER OWNERSHIP VALIDATION
            // ==========================================

            if (USER_TYPE === "SELLER") {

                if (
                    FINAL_SELLER_ID === null ||
                    FINAL_SELLER_ID !== TOKEN_SELLER_ID
                ) {

                    const error = new Error(
                        "You are not authorized to update this variant"
                    );

                    error.statusCode = 403;

                    throw error;
                }
            }

            // ==========================================
            // ADMIN CAN UPDATE ANY VARIANT
            // SELLER CAN UPDATE OWN VARIANT ONLY
            // ==========================================

            // ==========================================
            // GET SELLER NAME
            // ==========================================

            let SELLER_NAME = null;

            if (FINAL_SELLER_ID !== null) {

                const [sellerRows] = await connection.query(
                    `SELECT SELLER_NAME
                     FROM m_seller_onboarding
                     WHERE SELLER_ID = ?
                     LIMIT 1`,
                    [FINAL_SELLER_ID]
                );

                if (sellerRows.length === 0) {

                    const error = new Error(
                        "Seller does not exist"
                    );

                    error.statusCode = 400;

                    throw error;
                }

                SELLER_NAME = sellerRows[0].SELLER_NAME;
            }

            // ==========================================
            // GET EXISTING IMAGES
            // ==========================================

            let oldImages = [];

            if (imageIds.length > 0) {

                const placeholders = imageIds
                    .map(() => "?")
                    .join(",");

                const [rows] = await connection.query(
                    `SELECT
                        VARIANT_IMAGE_ID,
                        VARIANT_ID,
                        IMAGE_PATH
                     FROM o_product_variant_image
                     WHERE VARIANT_ID = ?
                       AND VARIANT_IMAGE_ID IN (${placeholders})`,
                    [
                        variantId,
                        ...imageIds
                    ]
                );

                if (rows.length !== imageIds.length) {
                    throw new Error(
                        "One or more IMAGE_IDS do not belong to this variant"
                    );
                }

                oldImages = rows;
            }

            // ==========================================
            // GET EXISTING VIDEOS
            // ==========================================

            let oldVideos = [];

            if (videoIds.length > 0) {

                const placeholders = videoIds
                    .map(() => "?")
                    .join(",");

                const [rows] = await connection.query(
                    `SELECT
                        VARIANT_VIDEO_ID,
                        VARIANT_ID,
                        VIDEO_PATH
                     FROM o_product_variant_video
                     WHERE VARIANT_ID = ?
                       AND VARIANT_VIDEO_ID IN (${placeholders})`,
                    [
                        variantId,
                        ...videoIds
                    ]
                );

                if (rows.length !== videoIds.length) {
                    throw new Error(
                        "One or more VIDEO_IDS do not belong to this variant"
                    );
                }

                oldVideos = rows;
            }

            // ==========================================
            // PRESERVE OLD FILE ORDER
            // ==========================================

            const orderedOldImages = imageIds.map(id =>
                oldImages.find(row =>
                    Number(row.VARIANT_IMAGE_ID) === id
                )
            );

            const orderedOldVideos = videoIds.map(id =>
                oldVideos.find(row =>
                    Number(row.VARIANT_VIDEO_ID) === id
                )
            );

            // ==========================================
            // UPLOAD REPLACEMENT IMAGES
            // ==========================================

            const replacementImageUrls = [];

            for (const file of replacementImages) {

                const url = await uploadToS3(
                    file,
                    productId,
                    variantId,
                    "images"
                );

                uploadedFiles.push(url);

                replacementImageUrls.push(url);
            }

            // ==========================================
            // UPLOAD REPLACEMENT VIDEOS
            // ==========================================

            const replacementVideoUrls = [];

            for (const file of replacementVideos) {

                const url = await uploadToS3(
                    file,
                    productId,
                    variantId,
                    "videos"
                );

                uploadedFiles.push(url);

                replacementVideoUrls.push(url);
            }

            // ==========================================
            // UPLOAD NEW IMAGES
            // ==========================================

            const addedImageRows = [];

            for (const file of newImages) {

                const url = await uploadToS3(
                    file,
                    productId,
                    variantId,
                    "images"
                );

                uploadedFiles.push(url);

                const [result] = await connection.query(
                    `INSERT INTO o_product_variant_image
                     (
                        VARIANT_ID,
                        IMAGE_PATH
                     )
                     VALUES (?, ?)`,
                    [
                        variantId,
                        url
                    ]
                );

                addedImageRows.push({
                    VARIANT_IMAGE_ID: result.insertId,
                    IMAGE_PATH: url
                });
            }

            // ==========================================
            // UPLOAD NEW VIDEOS
            // ==========================================

            const addedVideoRows = [];

            for (const file of newVideos) {

                const url = await uploadToS3(
                    file,
                    productId,
                    variantId,
                    "videos"
                );

                uploadedFiles.push(url);

                const [result] = await connection.query(
                    `INSERT INTO o_product_variant_video
                     (
                        VARIANT_ID,
                        VIDEO_PATH,
                        CREATED_BY
                     )
                     VALUES (?, ?, ?)`,
                    [
                        variantId,
                        url,
                        USER_ID
                    ]
                );

                addedVideoRows.push({
                    VARIANT_VIDEO_ID: result.insertId,
                    VIDEO_PATH: url
                });
            }

            // ==========================================
            // VALIDATE SIZE
            // ==========================================

            let sizeId = null;

            if (
                SIZE !== undefined &&
                SIZE !== null &&
                SIZE !== "" &&
                SIZE !== "null"
            ) {

                sizeId = Number(SIZE);

                if (
                    !Number.isInteger(sizeId) ||
                    sizeId <= 0
                ) {
                    throw new Error("Invalid SIZE value");
                }
            }

            // ==========================================
            // UPDATE VARIANT DETAILS
            // ==========================================

            await connection.query(
                `CALL sp_o_product_variant_update(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )`,
                [
                    variantId,
                    VARIANT_NAME || null,
                    BARCODE || null,
                    sizeId,
                    COLOR || null,
                    MATERIAL || null,
                    WEIGHT || null,
                    PRICE || 0,
                    STOCK_QUANTITY || 0,
                    VARIANT_IMAGE || null,
                    productId,
                    FINAL_SELLER_ID,
                    SELLER_NAME,
                    STATUS === undefined ? 1 : STATUS,
                    USER_ID
                ]
            );

            // ==========================================
            // REPLACE EXISTING IMAGE PATHS
            // ==========================================

            for (let i = 0; i < imageIds.length; i++) {

                await connection.query(
                    `UPDATE o_product_variant_image
                     SET IMAGE_PATH = ?
                     WHERE VARIANT_IMAGE_ID = ?
                       AND VARIANT_ID = ?`,
                    [
                        replacementImageUrls[i],
                        imageIds[i],
                        variantId
                    ]
                );
            }

            // ==========================================
            // REPLACE EXISTING VIDEO PATHS
            // ==========================================

            for (let i = 0; i < videoIds.length; i++) {

                await connection.query(
                    `UPDATE o_product_variant_video
                     SET VIDEO_PATH = ?,
                         UPDATED_BY = ?
                     WHERE VARIANT_VIDEO_ID = ?
                       AND VARIANT_ID = ?`,
                    [
                        replacementVideoUrls[i],
                        USER_ID,
                        videoIds[i],
                        variantId
                    ]
                );
            }

            // ==========================================
            // COMMIT TRANSACTION
            // ==========================================

            await connection.commit();

            // ==========================================
            // DELETE OLD S3 FILES AFTER COMMIT
            // ==========================================

            for (const row of orderedOldImages) {

                if (row?.IMAGE_PATH) {

                    try {

                        await deleteS3File(row.IMAGE_PATH);

                    } catch (error) {

                        console.error(
                            "Old image S3 deletion failed:",
                            error.message
                        );
                    }
                }
            }

            for (const row of orderedOldVideos) {

                if (row?.VIDEO_PATH) {

                    try {

                        await deleteS3File(row.VIDEO_PATH);

                    } catch (error) {

                        console.error(
                            "Old video S3 deletion failed:",
                            error.message
                        );
                    }
                }
            }

            // ==========================================
            // SUCCESS RESPONSE
            // ==========================================

            return res.status(200).json({

                success: true,

                message: "Product variant updated successfully",

                data: {

                    VARIANT_ID: variantId,

                    PRODUCT_ID: productId,

                    SELLER_ID: FINAL_SELLER_ID,

                    UPDATED_BY: USER_ID,

                    USER_TYPE: USER_TYPE,

                    updated_images: imageIds.length,

                    updated_videos: videoIds.length,

                    added_images: addedImageRows,

                    added_videos: addedVideoRows
                }
            });

        } catch (error) {

            console.error(
                "Variant Update Error:",
                error
            );

            if (connection) {

                try {

                    await connection.rollback();

                } catch (rollbackError) {

                    console.error(
                        "Rollback Error:",
                        rollbackError.message
                    );
                }
            }

            await cleanupUploadedFiles(uploadedFiles);

            return res.status(error.statusCode || 500).json({

                success: false,

                message:
                    error.sqlMessage ||
                    error.message ||
                    "Failed to update product variant"
            });

        } finally {

            if (connection) {
                connection.release();
            }

            cleanupTempFiles?.(req.files || []);
        }
    }
);

// =====================================================
// GET VARIANTS WITH ALL IMAGES AND VIDEOS
// GET /api/product-variant/get
// =====================================================

// ==========================================
// GET PRODUCT VARIANTS
// GET /api/product_variant/get
// PRODUCT VARIANTS + IMAGES + VIDEOS
// CUSTOMER: PUBLIC ACCESS
// SELLER: OWN PRODUCTS ONLY
// ADMIN: CAN FILTER BY SELLER_ID
// ==========================================

router.get("/get", async (req, res) => {
    try {

        const {
            PRODUCT_ID = "-1",
            VARIANT_ID = "-1",
            SELLER_ID = "-1",
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        let loginType = "CUSTOMER";
        let FINAL_SELLER_ID = SELLER_ID;

        // ==========================================
        // OPTIONAL TOKEN AUTHENTICATION
        // ==========================================

        const authHeader = req.headers.authorization;

        if (authHeader && authHeader.startsWith("Bearer ")) {

            await new Promise((resolve, reject) => {

                authenticateToken(req, res, (error) => {

                    if (error) {
                        return reject(error);
                    }

                    resolve();
                });
            });

            loginType = String(
                req.user?.LOGIN_TYPE ||
                req.user?.USER_TYPE ||
                req.user?.ROLE ||
                ""
            ).trim().toUpperCase();

        } else {
            loginType = "CUSTOMER";
        }

        // ==========================================
        // LOGIN TYPE VALIDATION
        // ==========================================

        if (!["CUSTOMER", "SELLER", "ADMIN"].includes(loginType)) {
            return res.status(403).json({
                success: false,
                message: "Invalid or unauthorized login type"
            });
        }

        // ==========================================
        // SELLER ID VALIDATION
        // ==========================================

        if (loginType === "SELLER") {

            FINAL_SELLER_ID = req.user?.SELLER_ID;

            if (
                !FINAL_SELLER_ID ||
                !Number.isSafeInteger(Number(FINAL_SELLER_ID)) ||
                Number(FINAL_SELLER_ID) <= 0
            ) {
                return res.status(403).json({
                    success: false,
                    message: "SELLER_ID is missing from authentication token"
                });
            }
        }

        // ==========================================
        // PAGINATION
        // ==========================================

        const limit = Math.max(1, Number(LIMIT) || 10);
        const offset = Math.max(0, Number(OFFSET) || 0);

        // ==========================================
        // GET PRODUCT VARIANTS
        // ==========================================

        const [result] = await db.query(
            `CALL sp_o_product_variant_get(?, ?, ?, ?, ?)`,
            [
                PRODUCT_ID,
                VARIANT_ID,
                FINAL_SELLER_ID,
                limit,
                offset
            ]
        );

        const variants = result?.[0] || [];

        if (variants.length === 0) {
            return res.status(200).json({
                success: true,
                message: "No product variants found",
                data: []
            });
        }

        // ==========================================
        // GET VARIANT IDS
        // ==========================================

        const variantIds = [
            ...new Set(
                variants.map(row => Number(row.VARIANT_ID))
            )
        ];

        const placeholders = variantIds.map(() => "?").join(",");

        // ==========================================
        // GET VARIANT IMAGES
        // ==========================================

        const [images] = await db.query(
            `SELECT
                VARIANT_IMAGE_ID,
                VARIANT_ID,
                IMAGE_PATH,
                CREATED_AT
             FROM o_product_variant_image
             WHERE VARIANT_ID IN (${placeholders})
             ORDER BY VARIANT_IMAGE_ID DESC`,
            variantIds
        );

        // ==========================================
        // GET VARIANT VIDEOS
        // ==========================================

        const [videos] = await db.query(
            `SELECT
                VARIANT_VIDEO_ID,
                VARIANT_ID,
                VIDEO_PATH,
                CREATED_AT,
                UPDATED_AT
             FROM o_product_variant_video
             WHERE VARIANT_ID IN (${placeholders})
             ORDER BY VARIANT_VIDEO_ID DESC`,
            variantIds
        );

        // ==========================================
        // MAP VARIANTS + IMAGES + VIDEOS
        // ==========================================

        const data = variants.map(variant => ({

            ...variant,

            IMAGES: images.filter(image =>
                Number(image.VARIANT_ID) ===
                Number(variant.VARIANT_ID)
            ),

            VIDEOS: videos.filter(video =>
                Number(video.VARIANT_ID) ===
                Number(variant.VARIANT_ID)
            )

        }));

        // ==========================================
        // SUCCESS RESPONSE
        // ==========================================

        return res.status(200).json({
            success: true,
            message: "Product variants fetched successfully",
            data
        });

    } catch (error) {

        console.error("Product Variant Get Error:", error);

        if (res.headersSent) return;

        return res.status(
            error.name === "JsonWebTokenError" ||
            error.name === "TokenExpiredError"
                ? 401
                : 500
        ).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});


// =====================================================
// DELETE VARIANT
// DELETE /api/product-variant/delete
// =====================================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {

        const tokenDetails = getTokenDetails(req);

        const {
            SELLER_ID
        } = tokenDetails;

        // Get logged-in user role
        const USER_TYPE = String(
            req.user?.USER_TYPE ||
            req.user?.LOGIN_TYPE ||
            req.user?.ROLE ||
            tokenDetails.USER_TYPE ||
            tokenDetails.LOGIN_TYPE ||
            tokenDetails.ROLE ||
            ""
        ).toUpperCase();

        const { VARIANT_ID, PRODUCT_ID } = req.body;

        // =====================================
        // ROLE VALIDATION
        // =====================================

        if (!["ADMIN", "SELLER"].includes(USER_TYPE)) {
            return res.status(403).json({
                success: false,
                message: "Access denied. Only ADMIN and SELLER can delete variants."
            });
        }

        // =====================================
        // INPUT VALIDATION
        // =====================================

        if (!PRODUCT_ID || !VARIANT_ID) {
            return res.status(400).json({
                success: false,
                message: "PRODUCT_ID and VARIANT_ID are required"
            });
        }

        const productId = Number(PRODUCT_ID);
        const variantId = Number(VARIANT_ID);

        if (
            !Number.isInteger(productId) ||
            productId <= 0 ||
            !Number.isInteger(variantId) ||
            variantId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid PRODUCT_ID or VARIANT_ID"
            });
        }

        // =====================================
        // SELLER VALIDATION
        // ADMIN DOES NOT REQUIRE SELLER_ID
        // =====================================

        if (USER_TYPE === "SELLER") {

            if (!SELLER_ID) {
                return res.status(403).json({
                    success: false,
                    message: "SELLER_ID is missing from authentication token"
                });
            }

            const exists = await checkVariant(
                productId,
                variantId,
                SELLER_ID
            );

            if (!exists) {
                return res.status(404).json({
                    success: false,
                    message: "Variant not found or does not belong to this seller"
                });
            }
        }

        // =====================================
        // DELETE VARIANT
        // =====================================

        await db.query(
            `CALL sp_o_product_variant_delete(?, ?)`,
            [
                productId,
                variantId
            ]
        );

        return res.status(200).json({
            success: true,
            message: "Product variant deleted successfully"
        });

    } catch (error) {

        console.error("DELETE VARIANT ERROR:", error);

        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});


// =====================================================
// LEGACY IMAGE INSERT
// POST /api/product-variant/images/insert
// =====================================================

router.post(
    "/images/insert",
    authenticateToken,
    imageUpload.array("images", 20),
    async (req, res) => {
        const uploadedFiles = [];

        try {
            const {
                SELLER_ID
            } = getTokenDetails(req);

            const {
                PRODUCT_ID,
                VARIANT_ID
            } = req.body;

            if (!PRODUCT_ID || !VARIANT_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_ID and VARIANT_ID are required"
                });
            }

            const exists = await checkVariant(
                Number(PRODUCT_ID),
                Number(VARIANT_ID),
                SELLER_ID
            );

            if (!exists) {
                return res.status(404).json({
                    success: false,
                    message: "Variant not found"
                });
            }

            const inserted = [];

            for (const file of req.files || []) {
                const url = await uploadToS3(
                    file,
                    Number(PRODUCT_ID),
                    Number(VARIANT_ID),
                    "images"
                );

                uploadedFiles.push(url);

                const [result] = await db.query(
                    `INSERT INTO o_product_variant_image
                     (VARIANT_ID, IMAGE_PATH)
                     VALUES (?, ?)`,
                    [VARIANT_ID, url]
                );

                inserted.push({
                    VARIANT_IMAGE_ID: result.insertId,
                    IMAGE_PATH: url
                });
            }

            return res.status(201).json({
                success: true,
                message: "Variant images inserted successfully",
                data: inserted
            });

        } catch (error) {
            await cleanupUploadedFiles(uploadedFiles);

            return res.status(500).json({
                success: false,
                message: error.message
            });
        }
    }
);

// =====================================================
// LEGACY IMAGE GET
// GET /api/product-variant/images/get
// =====================================================

router.get("/images/get", authenticateToken, async (req, res) => {
    try {
        const {
            SELLER_ID
        } = getTokenDetails(req);

        const {
            PRODUCT_ID,
            VARIANT_ID
        } = req.query;

        let sql = `
            SELECT
                I.VARIANT_IMAGE_ID,
                I.VARIANT_ID,
                I.IMAGE_PATH,
                I.CREATED_AT
            FROM o_product_variant_image I
            INNER JOIN o_product_variant V
                ON V.VARIANT_ID = I.VARIANT_ID
            WHERE V.SELLER_ID = ?
        `;

        const params = [SELLER_ID];

        if (PRODUCT_ID) {
            sql += " AND V.PRODUCT_ID = ?";
            params.push(PRODUCT_ID);
        }

        if (VARIANT_ID) {
            sql += " AND I.VARIANT_ID = ?";
            params.push(VARIANT_ID);
        }

        sql += " ORDER BY I.VARIANT_IMAGE_ID DESC";

        const [rows] = await db.query(sql, params);

        return res.status(200).json({
            success: true,
            data: rows
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// =====================================================
// LEGACY IMAGE UPDATE
// PUT /api/product-variant/images/update
// =====================================================

router.put(
    "/images/update",
    authenticateToken,
    imageUpload.single("images"),
    async (req, res) => {
        let uploadedUrl = null;

        try {
            const {
                SELLER_ID
            } = getTokenDetails(req);

            const {
                PRODUCT_ID,
                VARIANT_ID,
                VARIANT_IMAGE_ID
            } = req.body;

            if (
                !PRODUCT_ID ||
                !VARIANT_ID ||
                !VARIANT_IMAGE_ID ||
                !req.file
            ) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_ID, VARIANT_ID, VARIANT_IMAGE_ID and images file are required"
                });
            }

            const exists = await checkVariant(
                Number(PRODUCT_ID),
                Number(VARIANT_ID),
                SELLER_ID
            );

            if (!exists) {
                return res.status(404).json({
                    success: false,
                    message: "Variant not found"
                });
            }

            const [rows] = await db.query(
                `SELECT IMAGE_PATH
                 FROM o_product_variant_image
                 WHERE VARIANT_IMAGE_ID = ?
                   AND VARIANT_ID = ?`,
                [VARIANT_IMAGE_ID, VARIANT_ID]
            );

            if (rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Variant image not found"
                });
            }

            uploadedUrl = await uploadToS3(
                req.file,
                Number(PRODUCT_ID),
                Number(VARIANT_ID),
                "images"
            );

            await db.query(
                `UPDATE o_product_variant_image
                 SET IMAGE_PATH = ?
                 WHERE VARIANT_IMAGE_ID = ?
                   AND VARIANT_ID = ?`,
                [
                    uploadedUrl,
                    VARIANT_IMAGE_ID,
                    VARIANT_ID
                ]
            );

            try {
                await deleteS3File(rows[0].IMAGE_PATH);
            } catch (error) {
                console.error("Old image deletion failed:", error.message);
            }

            return res.status(200).json({
                success: true,
                message: "Variant image updated successfully",
                data: {
                    VARIANT_IMAGE_ID,
                    IMAGE_PATH: uploadedUrl
                }
            });

        } catch (error) {
            if (uploadedUrl) {
                await cleanupUploadedFiles([uploadedUrl]);
            }

            return res.status(500).json({
                success: false,
                message: error.message
            });
        }
    }
);

// =====================================================
// LEGACY IMAGE DELETE
// DELETE /api/product-variant/images/delete
// =====================================================

router.delete(
    "/images/delete",
    authenticateToken,
    async (req, res) => {
        try {
            const {
                SELLER_ID
            } = getTokenDetails(req);

            const {
                PRODUCT_ID,
                VARIANT_ID,
                VARIANT_IMAGE_ID
            } = req.body;

            if (!PRODUCT_ID || !VARIANT_ID || !VARIANT_IMAGE_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_ID, VARIANT_ID and VARIANT_IMAGE_ID are required"
                });
            }

            const exists = await checkVariant(
                Number(PRODUCT_ID),
                Number(VARIANT_ID),
                SELLER_ID
            );

            if (!exists) {
                return res.status(404).json({
                    success: false,
                    message: "Variant not found"
                });
            }

            const [rows] = await db.query(
                `SELECT IMAGE_PATH
                 FROM o_product_variant_image
                 WHERE VARIANT_IMAGE_ID = ?
                   AND VARIANT_ID = ?`,
                [VARIANT_IMAGE_ID, VARIANT_ID]
            );

            if (rows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Image not found"
                });
            }

            await db.query(
                `DELETE FROM o_product_variant_image
                 WHERE VARIANT_IMAGE_ID = ?
                   AND VARIANT_ID = ?`,
                [VARIANT_IMAGE_ID, VARIANT_ID]
            );

            try {
                await deleteS3File(rows[0].IMAGE_PATH);
            } catch (error) {
                console.error("Image S3 deletion failed:", error.message);
            }

            return res.status(200).json({
                success: true,
                message: "Variant image deleted successfully"
            });

        } catch (error) {
            return res.status(500).json({
                success: false,
                message: error.message
            });
        }
    }
);

// =====================================================
// LEGACY VIDEO GET
// GET /api/product-variant/videos/get
// =====================================================

router.get("/videos/get", authenticateToken, async (req, res) => {
    try {
        const {
            SELLER_ID
        } = getTokenDetails(req);

        const {
            PRODUCT_ID,
            VARIANT_ID
        } = req.query;

        let sql = `
            SELECT
                V.VARIANT_VIDEO_ID,
                V.VARIANT_ID,
                V.VIDEO_PATH,
                V.CREATED_AT,
                V.UPDATED_AT
            FROM o_product_variant_video V
            INNER JOIN o_product_variant P
                ON P.VARIANT_ID = V.VARIANT_ID
            WHERE P.SELLER_ID = ?
        `;

        const params = [SELLER_ID];

        if (PRODUCT_ID) {
            sql += " AND P.PRODUCT_ID = ?";
            params.push(PRODUCT_ID);
        }

        if (VARIANT_ID) {
            sql += " AND V.VARIANT_ID = ?";
            params.push(VARIANT_ID);
        }

        sql += " ORDER BY V.VARIANT_VIDEO_ID DESC";

        const [rows] = await db.query(sql, params);

        return res.status(200).json({
            success: true,
            data: rows
        });

    } catch (error) {
        return res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

module.exports = router;