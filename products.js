const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");

const {
    S3Client,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const { Upload } = require("@aws-sdk/lib-storage");

// ==========================================
// AWS S3 CONFIGURATION
// ==========================================

const s3 = new S3Client({
    region: process.env.AWS_REGION
});

const BUCKET_NAME = process.env.AWS_S3_BUCKET;
const AWS_REGION = process.env.AWS_REGION;

if (!BUCKET_NAME || !AWS_REGION) {
    throw new Error("AWS_S3_BUCKET or AWS_REGION is missing in .env");
}

// ==========================================
// TEMPORARY DIRECTORY
// ==========================================

const TEMP_DIR = path.join(os.tmpdir(), "milex-product-media");

fs.mkdirSync(TEMP_DIR, { recursive: true });

// ==========================================
// MULTER CONFIGURATION
// ==========================================

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, TEMP_DIR);
    },

    filename: function (req, file, cb) {
        const extension = path.extname(file.originalname).toLowerCase();
        cb(null, `${crypto.randomUUID()}${extension}`);
    }
});

const upload = multer({
    storage,

    limits: {
        fileSize: 500 * 1024 * 1024,
        files: 40
    },

    fileFilter: function (req, file, cb) {

        if (file.fieldname === "images") {

            if (!file.mimetype.startsWith("image/")) {
                return cb(new Error("Only image files are allowed"));
            }

        } else if (file.fieldname === "videos") {

            const allowedVideos = [
                "video/mp4",
                "video/webm",
                "video/quicktime",
                "video/x-msvideo"
            ];

            if (!allowedVideos.includes(file.mimetype)) {
                return cb(new Error("Invalid video format"));
            }

        } else {
            return cb(new Error("Invalid media field"));
        }

        cb(null, true);
    }
});

// ==========================================
// MULTIPLE IMAGE AND VIDEO UPLOAD
// ==========================================

const mediaUpload = (req, res, next) => {

    upload.fields([
        { name: "images", maxCount: 20 },
        { name: "videos", maxCount: 20 }
    ])(req, res, (err) => {

        if (err) {

            const files = [
                ...(req.files?.images || []),
                ...(req.files?.videos || [])
            ];

            cleanupTempFiles(files);

            return res.status(400).json({
                status: false,
                message: err.message
            });
        }

        next();
    });
};

// ==========================================
// TEMP FILE CLEANUP
// ==========================================

function cleanupTempFiles(files = []) {

    for (const file of files) {

        if (file?.path && fs.existsSync(file.path)) {

            try {
                fs.unlinkSync(file.path);
            } catch (error) {
                console.error("Temporary file cleanup error:", error.message);
            }
        }
    }
}

// ==========================================
// PUBLIC S3 URL
// ==========================================

function getPublicUrl(key) {

    const encodedKey = key
        .split("/")
        .map(encodeURIComponent)
        .join("/");

    return `https://${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com/${encodedKey}`;
}

// ==========================================
// UPLOAD TO S3
// ==========================================

async function uploadToS3(file, productId, type) {

    const extension = path.extname(file.originalname).toLowerCase();

    const key =
        `products/${productId}/${type}/${crypto.randomUUID()}${extension}`;

    const uploadTask = new Upload({
        client: s3,

        params: {
            Bucket: BUCKET_NAME,
            Key: key,
            Body: fs.createReadStream(file.path),
            ContentType: file.mimetype,
            CacheControl: "public, max-age=31536000"
        },

        queueSize: 4,
        partSize: 10 * 1024 * 1024,
        leavePartsOnError: false
    });

    await uploadTask.done();

    return {
        key,
        url: getPublicUrl(key)
    };
}

// ==========================================
// DELETE S3 OBJECTS
// ==========================================

async function deleteS3Objects(keys = []) {

    for (const key of [...new Set(keys)]) {

        if (!key) continue;

        try {

            await s3.send(
                new DeleteObjectCommand({
                    Bucket: BUCKET_NAME,
                    Key: key
                })
            );

        } catch (error) {
            console.error("S3 delete error:", key, error.message);
        }
    }
}

// ==========================================
// EXTRACT PRODUCT FROM PROCEDURE
// ==========================================

function extractProduct(result) {

    if (!Array.isArray(result)) return null;

    for (const rowset of result) {

        if (!Array.isArray(rowset)) continue;

        const product = rowset.find(
            row =>
                row &&
                typeof row === "object" &&
                row.PRODUCT_ID !== undefined
        );

        if (product) return product;
    }

    return null;
}

// ==========================================
// VALIDATE ID
// ==========================================

function isValidId(value) {

    const id = Number(value);

    return Number.isSafeInteger(id) && id > 0;
}

// ==========================================
// CHECK FILE SIZE
// ==========================================

function validateFileSizes(images = []) {

    for (const image of images) {

        if (image.size > 10 * 1024 * 1024) {
            const error = new Error(
                `Image ${image.originalname} exceeds 10 MB`
            );

            error.statusCode = 400;
            throw error;
        }
    }
}

// ==========================================
// INSERT PRODUCT
// POST /api/products/insert
// PROTECTED API
// SELLER_ID TAKEN FROM TOKEN
// ==========================================


router.post(
    "/insert",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;

        const uploadedKeys = [];

        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

        try {

            // ==========================================
            // VALIDATE FILE SIZES
            // ==========================================

            validateFileSizes(images);

            // ==========================================
            // REQUEST BODY
            // ==========================================

            const {
                PRODUCT_NAME,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID,
                PRODUCT_DESCRIPTION,
                HSN_CODE,
                TAX_RATE,
                SELLING_PRICE,
                PRICE,
                DISCOUNT,
                STOCK_QUANTITY,
                MINIMUM_ORDER_QUANTITY,
                MAXIMUM_ORDER_QUANTITY,
                WEIGHT,
                LENGTH,
                WIDTH,
                HEIGHT,
                SELLER_ID: REQUEST_SELLER_ID
            } = req.body;

            // ==========================================
            // AUTHENTICATED USER
            // ==========================================

            const user = req.user;

            const USER_TYPE = String(user.USER_TYPE || "")
                .trim()
                .toUpperCase();

            let FINAL_SELLER_ID = null;

            const CREATED_BY = user.USER_ID;

            // ==========================================
            // SELLER LOGIN
            // ==========================================

            if (USER_TYPE === "SELLER") {

                FINAL_SELLER_ID = Number(user.SELLER_ID);

                if (
                    !Number.isSafeInteger(FINAL_SELLER_ID) ||
                    FINAL_SELLER_ID <= 0
                ) {
                    return res.status(403).json({
                        status: false,
                        message: "Seller ID not found in authentication token"
                    });
                }

            }

            // ==========================================
            // ADMIN LOGIN
            // ==========================================

            else if (USER_TYPE === "ADMIN") {

                if (
                    REQUEST_SELLER_ID !== undefined &&
                    REQUEST_SELLER_ID !== null &&
                    String(REQUEST_SELLER_ID).trim() !== "" &&
                    String(REQUEST_SELLER_ID).trim().toLowerCase() !== "null"
                ) {

                    FINAL_SELLER_ID = Number(REQUEST_SELLER_ID);

                    if (
                        !Number.isSafeInteger(FINAL_SELLER_ID) ||
                        FINAL_SELLER_ID <= 0
                    ) {
                        return res.status(400).json({
                            status: false,
                            message: "Invalid SELLER_ID"
                        });
                    }
                }

                // If SELLER_ID is not provided,
                // product belongs to the platform.
                else {

                    FINAL_SELLER_ID = null;
                }

            }

            // ==========================================
            // INVALID USER TYPE
            // ==========================================

            else {

                return res.status(403).json({
                    status: false,
                    message: "Only SELLER and ADMIN can insert products"
                });
            }

            // ==========================================
            // DATABASE CONNECTION
            // ==========================================

            connection = await db.getConnection();

            await connection.beginTransaction();

            // ==========================================
            // VERIFY SELLER IF SELLER_ID IS PROVIDED
            // ==========================================

            if (FINAL_SELLER_ID !== null) {

                const [sellerRows] = await connection.query(
                    `SELECT SELLER_ID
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
            }

            // ==========================================
            // INSERT PRODUCT
            // ==========================================

            const [result] = await connection.query(
                "CALL sp_m_products_insert(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    PRODUCT_NAME,
                    CATEGORY_ID,
                    SUB_CATEGORY_ID,
                    BRAND_ID,
                    null,
                    null,
                    PRODUCT_DESCRIPTION,
                    HSN_CODE,
                    TAX_RATE,
                    SELLING_PRICE,
                    PRICE,
                    DISCOUNT,
                    STOCK_QUANTITY,
                    MINIMUM_ORDER_QUANTITY,
                    MAXIMUM_ORDER_QUANTITY,
                    WEIGHT,
                    LENGTH,
                    WIDTH,
                    HEIGHT,
                    FINAL_SELLER_ID,
                    CREATED_BY
                ]
            );

            const product = extractProduct(result);

            if (!product || !product.PRODUCT_ID) {

                throw new Error(
                    "Product ID not returned by stored procedure"
                );
            }

            const PRODUCT_ID = product.PRODUCT_ID;

            // ==========================================
            // UPLOAD PRODUCT IMAGES TO S3
            // ==========================================

            const uploadedImages = [];

            for (const image of images) {

                const uploaded = await uploadToS3(
                    image,
                    PRODUCT_ID,
                    "images"
                );

                uploadedKeys.push(uploaded.key);

                uploadedImages.push(uploaded);
            }

            // ==========================================
            // UPLOAD PRODUCT VIDEOS TO S3
            // ==========================================

            const uploadedVideos = [];

            for (const video of videos) {

                const uploaded = await uploadToS3(
                    video,
                    PRODUCT_ID,
                    "videos"
                );

                uploadedKeys.push(uploaded.key);

                uploadedVideos.push(uploaded);
            }

            // ==========================================
            // UPDATE MAIN PRODUCT IMAGE AND VIDEO
            // ==========================================

            const firstImage = uploadedImages.length > 0
                ? uploadedImages[0].key
                : null;

            const firstVideo = uploadedVideos.length > 0
                ? uploadedVideos[0].key
                : null;

            await connection.query(
                `UPDATE m_products
                 SET PRODUCT_IMAGE = ?,
                     PRODUCT_VIDEO = ?
                 WHERE PRODUCT_ID = ?`,
                [
                    firstImage,
                    firstVideo,
                    PRODUCT_ID
                ]
            );

            // ==========================================
            // INSERT MULTIPLE PRODUCT IMAGES
            // ==========================================

            if (uploadedImages.length > 0) {

                const imageValues = uploadedImages.map(image => [
                    PRODUCT_ID,
                    image.key
                ]);

                await connection.query(
                    `INSERT INTO o_product_image
                     (PRODUCT_ID, IMAGE_PATH)
                     VALUES ?`,
                    [imageValues]
                );
            }

            // ==========================================
            // INSERT MULTIPLE PRODUCT VIDEOS
            // ==========================================

            if (uploadedVideos.length > 0) {

                const videoValues = uploadedVideos.map(video => [
                    PRODUCT_ID,
                    video.key
                ]);

                await connection.query(
                    `INSERT INTO o_product_video
                     (PRODUCT_ID, VIDEO_PATH)
                     VALUES ?`,
                    [videoValues]
                );
            }

            // ==========================================
            // COMMIT TRANSACTION
            // ==========================================

            await connection.commit();

            return res.status(201).json({

                status: true,

                message: "Product inserted successfully",

                data: {

                    PRODUCT_ID,

                    PRODUCT_CODE_SKU: product.PRODUCT_CODE_SKU,

                    SELLER_ID: FINAL_SELLER_ID,

                    CREATED_BY,

                    PRODUCT_OWNER: FINAL_SELLER_ID === null
                        ? "ADMIN"
                        : "SELLER",

                    images: uploadedImages.map(image => ({
                        IMAGE_PATH: image.key,
                        IMAGE_URL: image.url
                    })),

                    videos: uploadedVideos.map(video => ({
                        VIDEO_PATH: video.key,
                        VIDEO_URL: video.url
                    }))
                }
            });

        } catch (error) {

            console.error("Product Insert Error:", error);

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

            // ==========================================
            // DELETE S3 OBJECTS ON FAILURE
            // ==========================================

            await deleteS3Objects(uploadedKeys);

            return res.status(error.statusCode || 500).json({

                status: false,

                message:
                    error.sqlMessage ||
                    error.message ||
                    "Failed to insert product"
            });

        } finally {

            if (connection) {
                connection.release();
            }

            cleanupTempFiles([...images, ...videos]);
        }
    }
);

// ==========================================
// UPDATE PRODUCT
// PUT /api/products/update
// PRODUCT DETAILS + OPTIONAL MULTIPLE MEDIA
// ==========================================

router.put(
    "/update",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;

        let transactionStarted = false;
        let committed = false;

        const uploadedKeys = [];
        const oldS3Keys = [];

        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

        try {

            validateFileSizes(images);

            const {
                PRODUCT_ID,
                PRODUCT_NAME,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID,
                PRODUCT_DESCRIPTION,
                HSN_CODE,
                TAX_RATE,
                SELLING_PRICE,
                PRICE,
                DISCOUNT,
                STOCK_QUANTITY,
                MINIMUM_ORDER_QUANTITY,
                MAXIMUM_ORDER_QUANTITY,
                WEIGHT,
                LENGTH,
                WIDTH,
                HEIGHT,
                SELLER_ID
            } = req.body;

            const UPDATED_BY = req.user.USER_ID;

            if (!isValidId(PRODUCT_ID)) {
                const error = new Error("Valid PRODUCT_ID is required");
                error.statusCode = 400;
                throw error;
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            // GET EXISTING PRODUCT

            const [productRows] = await connection.query(
                `SELECT
                    PRODUCT_ID,
                    PRODUCT_IMAGE,
                    PRODUCT_VIDEO
                 FROM m_products
                 WHERE PRODUCT_ID = ?
                 FOR UPDATE`,
                [PRODUCT_ID]
            );

            if (productRows.length === 0) {
                const error = new Error("Product not found");
                error.statusCode = 404;
                throw error;
            }

            const existingProduct = productRows[0];

            // GET EXISTING IMAGES

            const [existingImages] = await connection.query(
                `SELECT PRODUCT_IMAGE_ID, IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_ID = ?
                 FOR UPDATE`,
                [PRODUCT_ID]
            );

            // GET EXISTING VIDEOS

            const [existingVideos] = await connection.query(
                `SELECT PRODUCT_VIDEO_ID, VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_ID = ?
                 FOR UPDATE`,
                [PRODUCT_ID]
            );

            // UPLOAD NEW IMAGES

            const uploadedImages = [];

            if (images.length > 0) {

                for (const image of images) {

                    const uploaded = await uploadToS3(
                        image,
                        PRODUCT_ID,
                        "images"
                    );

                    uploadedKeys.push(uploaded.key);
                    uploadedImages.push(uploaded);
                }

                existingImages.forEach(image => {
                    if (image.IMAGE_PATH) {
                        oldS3Keys.push(image.IMAGE_PATH);
                    }
                });

                if (existingProduct.PRODUCT_IMAGE) {
                    oldS3Keys.push(existingProduct.PRODUCT_IMAGE);
                }
            }

            // UPLOAD NEW VIDEOS

            const uploadedVideos = [];

            if (videos.length > 0) {

                for (const video of videos) {

                    const uploaded = await uploadToS3(
                        video,
                        PRODUCT_ID,
                        "videos"
                    );

                    uploadedKeys.push(uploaded.key);
                    uploadedVideos.push(uploaded);
                }

                existingVideos.forEach(video => {
                    if (video.VIDEO_PATH) {
                        oldS3Keys.push(video.VIDEO_PATH);
                    }
                });

                if (existingProduct.PRODUCT_VIDEO) {
                    oldS3Keys.push(existingProduct.PRODUCT_VIDEO);
                }
            }

            // KEEP OLD MEDIA IF NO NEW FILE IS UPLOADED

            const PRODUCT_IMAGE = uploadedImages.length > 0
                ? uploadedImages[0].key
                : existingProduct.PRODUCT_IMAGE;

            const PRODUCT_VIDEO = uploadedVideos.length > 0
                ? uploadedVideos[0].key
                : existingProduct.PRODUCT_VIDEO;

            // CALL EXISTING STORED PROCEDURE

            await connection.query(
                "CALL sp_m_products_update(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    PRODUCT_ID,
                    PRODUCT_NAME,
                    CATEGORY_ID,
                    SUB_CATEGORY_ID,
                    BRAND_ID,
                    PRODUCT_IMAGE,
                    PRODUCT_VIDEO,
                    PRODUCT_DESCRIPTION,
                    HSN_CODE,
                    TAX_RATE,
                    SELLING_PRICE,
                    PRICE,
                    DISCOUNT,
                    STOCK_QUANTITY,
                    MINIMUM_ORDER_QUANTITY,
                    MAXIMUM_ORDER_QUANTITY,
                    WEIGHT,
                    LENGTH,
                    WIDTH,
                    HEIGHT,
                    SELLER_ID,
                    UPDATED_BY
                ]
            );

            // REPLACE IMAGES ONLY WHEN NEW IMAGES ARE UPLOADED

            if (uploadedImages.length > 0) {

                await connection.query(
                    `DELETE FROM o_product_image
                     WHERE PRODUCT_ID = ?`,
                    [PRODUCT_ID]
                );

                const imageValues = uploadedImages.map(image => [
                    PRODUCT_ID,
                    image.key
                ]);

                await connection.query(
                    `INSERT INTO o_product_image
                     (PRODUCT_ID, IMAGE_PATH)
                     VALUES ?`,
                    [imageValues]
                );
            }

            // REPLACE VIDEOS ONLY WHEN NEW VIDEOS ARE UPLOADED

            if (uploadedVideos.length > 0) {

                await connection.query(
                    `DELETE FROM o_product_video
                     WHERE PRODUCT_ID = ?`,
                    [PRODUCT_ID]
                );

                const videoValues = uploadedVideos.map(video => [
                    PRODUCT_ID,
                    video.key
                ]);

                await connection.query(
                    `INSERT INTO o_product_video
                     (PRODUCT_ID, VIDEO_PATH)
                     VALUES ?`,
                    [videoValues]
                );
            }

            // COMMIT

            await connection.commit();

            committed = true;
            transactionStarted = false;

            // DELETE OLD FILES AFTER SUCCESSFUL COMMIT

            const uniqueOldKeys = [
                ...new Set(oldS3Keys)
            ].filter(key => key && !uploadedKeys.includes(key));

            await deleteS3Objects(uniqueOldKeys);

            // RESPONSE

            return res.status(200).json({
                status: true,
                message: "Product updated successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),

                    PRODUCT_IMAGE,
                    PRODUCT_IMAGE_URL: PRODUCT_IMAGE
                        ? getPublicUrl(PRODUCT_IMAGE)
                        : null,

                    PRODUCT_VIDEO,
                    PRODUCT_VIDEO_URL: PRODUCT_VIDEO
                        ? getPublicUrl(PRODUCT_VIDEO)
                        : null,

                    IMAGES: uploadedImages.length > 0
                        ? uploadedImages.map(image => ({
                            IMAGE_PATH: image.key,
                            IMAGE_URL: image.url
                        }))
                        : existingImages.map(image => ({
                            PRODUCT_IMAGE_ID: image.PRODUCT_IMAGE_ID,
                            IMAGE_PATH: image.IMAGE_PATH,
                            IMAGE_URL: image.IMAGE_PATH
                                ? getPublicUrl(image.IMAGE_PATH)
                                : null
                        })),

                    VIDEOS: uploadedVideos.length > 0
                        ? uploadedVideos.map(video => ({
                            VIDEO_PATH: video.key,
                            VIDEO_URL: video.url
                        }))
                        : existingVideos.map(video => ({
                            PRODUCT_VIDEO_ID: video.PRODUCT_VIDEO_ID,
                            VIDEO_PATH: video.VIDEO_PATH,
                            VIDEO_URL: video.VIDEO_PATH
                                ? getPublicUrl(video.VIDEO_PATH)
                                : null
                        }))
                }
            });

        } catch (error) {

            console.error("Product Update Error:", error);

            if (connection && transactionStarted) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Rollback Error:", rollbackError.message);
                }
            }

            if (!committed) {
                await deleteS3Objects(uploadedKeys);
            }

            return res.status(error.statusCode || 500).json({
                status: false,
                message:
                    error.sqlMessage ||
                    error.message ||
                    "Failed to update product"
            });

        } finally {

            if (connection) connection.release();

            cleanupTempFiles([...images, ...videos]);
        }
    }
);

// ==========================================
// UPDATE SELECTED PRODUCT IMAGES
// PUT /api/products/images/update
// ==========================================

router.put(
    "/images/update",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;
        let transactionStarted = false;
        let committed = false;

        const uploadedKeys = [];
        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

        try {

            const { PRODUCT_ID, PRODUCT_IMAGE_IDS } = req.body;

            if (!isValidId(PRODUCT_ID)) {
                const error = new Error("Valid PRODUCT_ID is required");
                error.statusCode = 400;
                throw error;
            }

            let imageIds;

            try {
                imageIds = JSON.parse(PRODUCT_IMAGE_IDS);
            } catch (error) {
                const validationError = new Error(
                    "PRODUCT_IMAGE_IDS must be a valid JSON array"
                );
                validationError.statusCode = 400;
                throw validationError;
            }

            if (
                !Array.isArray(imageIds) ||
                imageIds.length === 0 ||
                !imageIds.every(isValidId)
            ) {
                const error = new Error(
                    "PRODUCT_IMAGE_IDS must contain valid image IDs"
                );
                error.statusCode = 400;
                throw error;
            }

            imageIds = imageIds.map(Number);

            if (new Set(imageIds).size !== imageIds.length) {
                const error = new Error("Duplicate image IDs are not allowed");
                error.statusCode = 400;
                throw error;
            }

            if (images.length !== imageIds.length || videos.length > 0) {
                const error = new Error(
                    "Upload exactly one image for each ID using the images field"
                );
                error.statusCode = 400;
                throw error;
            }

            validateFileSizes(images);

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            const placeholders = imageIds.map(() => "?").join(",");

            const [existingRows] = await connection.query(
                `SELECT PRODUCT_IMAGE_ID, PRODUCT_ID, IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_ID = ?
                 AND PRODUCT_IMAGE_ID IN (${placeholders})
                 FOR UPDATE`,
                [PRODUCT_ID, ...imageIds]
            );

            if (existingRows.length !== imageIds.length) {
                const error = new Error(
                    "One or more image IDs were not found"
                );
                error.statusCode = 404;
                throw error;
            }

            const existingMap = new Map(
                existingRows.map(row => [
                    Number(row.PRODUCT_IMAGE_ID),
                    row
                ])
            );

            const updatedImages = [];
            const oldImagePaths = [];

            for (let i = 0; i < imageIds.length; i++) {

                const imageId = imageIds[i];
                const existing = existingMap.get(imageId);

                const uploaded = await uploadToS3(
                    images[i],
                    PRODUCT_ID,
                    "images"
                );

                uploadedKeys.push(uploaded.key);
                oldImagePaths.push(existing.IMAGE_PATH);

                await connection.query(
                    `UPDATE o_product_image
                     SET IMAGE_PATH = ?
                     WHERE PRODUCT_IMAGE_ID = ?
                     AND PRODUCT_ID = ?`,
                    [uploaded.key, imageId, PRODUCT_ID]
                );

                updatedImages.push({
                    PRODUCT_IMAGE_ID: imageId,
                    IMAGE_PATH: uploaded.key,
                    IMAGE_URL: uploaded.url
                });
            }

            const [firstImageRows] = await connection.query(
                `SELECT IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_ID = ?
                 ORDER BY PRODUCT_IMAGE_ID ASC
                 LIMIT 1`,
                [PRODUCT_ID]
            );

            const firstImage = firstImageRows.length > 0
                ? firstImageRows[0].IMAGE_PATH
                : null;

            await connection.query(
                `UPDATE m_products
                 SET PRODUCT_IMAGE = ?
                 WHERE PRODUCT_ID = ?`,
                [firstImage, PRODUCT_ID]
            );

            await connection.commit();

            committed = true;
            transactionStarted = false;

            await deleteS3Objects(oldImagePaths);

            return res.status(200).json({
                status: true,
                message: "Product images updated successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    updatedImages,
                    mainProductImage: firstImage,
                    mainProductImageURL: firstImage
                        ? getPublicUrl(firstImage)
                        : null
                }
            });

        } catch (error) {

            console.error("Product Images Update Error:", error);

            if (connection && transactionStarted) {
                await connection.rollback();
            }

            if (!committed) {
                await deleteS3Objects(uploadedKeys);
            }

            return res.status(error.statusCode || 500).json({
                status: false,
                message: error.sqlMessage || error.message
            });

        } finally {

            if (connection) connection.release();

            cleanupTempFiles([...images, ...videos]);
        }
    }
);

// ==========================================
// DELETE PRODUCT IMAGE
// DELETE /api/products/images/delete
// ==========================================

router.delete(
    "/images/delete",
    authenticateToken,
    async (req, res) => {

        let connection;

        try {

            const {
                PRODUCT_ID,
                PRODUCT_IMAGE_ID
            } = req.body;

            if (
                !isValidId(PRODUCT_ID) ||
                !isValidId(PRODUCT_IMAGE_ID)
            ) {
                return res.status(400).json({
                    status: false,
                    message: "Valid PRODUCT_ID and PRODUCT_IMAGE_ID are required"
                });
            }

            connection = await db.getConnection();

            await connection.beginTransaction();

            const [existingRows] = await connection.query(
                `SELECT PRODUCT_IMAGE_ID, PRODUCT_ID, IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_IMAGE_ID = ?
                 AND PRODUCT_ID = ?
                 FOR UPDATE`,
                [PRODUCT_IMAGE_ID, PRODUCT_ID]
            );

            if (existingRows.length === 0) {
                const error = new Error("Image not found for the given product");
                error.statusCode = 404;
                throw error;
            }

            const oldImagePath = existingRows[0].IMAGE_PATH;

            await connection.query(
                `DELETE FROM o_product_image
                 WHERE PRODUCT_IMAGE_ID = ?
                 AND PRODUCT_ID = ?`,
                [PRODUCT_IMAGE_ID, PRODUCT_ID]
            );

            const [remainingImages] = await connection.query(
                `SELECT IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_ID = ?
                 ORDER BY PRODUCT_IMAGE_ID ASC
                 LIMIT 1`,
                [PRODUCT_ID]
            );

            const firstImage = remainingImages.length > 0
                ? remainingImages[0].IMAGE_PATH
                : null;

            await connection.query(
                `UPDATE m_products
                 SET PRODUCT_IMAGE = ?
                 WHERE PRODUCT_ID = ?`,
                [firstImage, PRODUCT_ID]
            );

            await connection.commit();

            if (oldImagePath) {
                await deleteS3Objects([oldImagePath]);
            }

            return res.status(200).json({
                status: true,
                message: "Product image deleted successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    PRODUCT_IMAGE_ID: Number(PRODUCT_IMAGE_ID),
                    deletedImagePath: oldImagePath,
                    remainingMainImage: firstImage,
                    remainingMainImageURL: firstImage
                        ? getPublicUrl(firstImage)
                        : null
                }
            });

        } catch (error) {

            console.error("Product Image Delete Error:", error);

            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Rollback Error:", rollbackError.message);
                }
            }

            return res.status(error.statusCode || 500).json({
                status: false,
                message: error.sqlMessage || error.message
            });

        } finally {

            if (connection) connection.release();
        }
    }
);

// ==========================================
// UPDATE SELECTED PRODUCT VIDEOS
// PUT /api/products/videos/update
// ==========================================

router.put(
    "/videos/update",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;
        let transactionStarted = false;
        let committed = false;

        const uploadedKeys = [];
        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

        try {

            const { PRODUCT_ID, PRODUCT_VIDEO_IDS } = req.body;

            if (!isValidId(PRODUCT_ID)) {
                const error = new Error("Valid PRODUCT_ID is required");
                error.statusCode = 400;
                throw error;
            }

            let videoIds;

            try {
                videoIds = JSON.parse(PRODUCT_VIDEO_IDS);
            } catch (error) {
                const validationError = new Error(
                    "PRODUCT_VIDEO_IDS must be a valid JSON array"
                );
                validationError.statusCode = 400;
                throw validationError;
            }

            if (
                !Array.isArray(videoIds) ||
                videoIds.length === 0 ||
                !videoIds.every(isValidId)
            ) {
                const error = new Error(
                    "PRODUCT_VIDEO_IDS must contain valid video IDs"
                );
                error.statusCode = 400;
                throw error;
            }

            videoIds = videoIds.map(Number);

            if (new Set(videoIds).size !== videoIds.length) {
                const error = new Error("Duplicate video IDs are not allowed");
                error.statusCode = 400;
                throw error;
            }

            if (videos.length !== videoIds.length || images.length > 0) {
                const error = new Error(
                    "Upload exactly one video for each ID using the videos field"
                );
                error.statusCode = 400;
                throw error;
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            const placeholders = videoIds.map(() => "?").join(",");

            const [existingRows] = await connection.query(
                `SELECT PRODUCT_VIDEO_ID, PRODUCT_ID, VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_ID = ?
                 AND PRODUCT_VIDEO_ID IN (${placeholders})
                 FOR UPDATE`,
                [PRODUCT_ID, ...videoIds]
            );

            if (existingRows.length !== videoIds.length) {
                const error = new Error(
                    "One or more video IDs were not found"
                );
                error.statusCode = 404;
                throw error;
            }

            const existingMap = new Map(
                existingRows.map(row => [
                    Number(row.PRODUCT_VIDEO_ID),
                    row
                ])
            );

            const updatedVideos = [];
            const oldVideoPaths = [];

            for (let i = 0; i < videoIds.length; i++) {

                const videoId = videoIds[i];
                const existing = existingMap.get(videoId);

                const uploaded = await uploadToS3(
                    videos[i],
                    PRODUCT_ID,
                    "videos"
                );

                uploadedKeys.push(uploaded.key);
                oldVideoPaths.push(existing.VIDEO_PATH);

                await connection.query(
                    `UPDATE o_product_video
                     SET VIDEO_PATH = ?
                     WHERE PRODUCT_VIDEO_ID = ?
                     AND PRODUCT_ID = ?`,
                    [uploaded.key, videoId, PRODUCT_ID]
                );

                updatedVideos.push({
                    PRODUCT_VIDEO_ID: videoId,
                    VIDEO_PATH: uploaded.key,
                    VIDEO_URL: uploaded.url
                });
            }

            const [firstVideoRows] = await connection.query(
                `SELECT VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_ID = ?
                 ORDER BY PRODUCT_VIDEO_ID ASC
                 LIMIT 1`,
                [PRODUCT_ID]
            );

            const firstVideo = firstVideoRows.length > 0
                ? firstVideoRows[0].VIDEO_PATH
                : null;

            await connection.query(
                `UPDATE m_products
                 SET PRODUCT_VIDEO = ?
                 WHERE PRODUCT_ID = ?`,
                [firstVideo, PRODUCT_ID]
            );

            await connection.commit();

            committed = true;
            transactionStarted = false;

            await deleteS3Objects(oldVideoPaths);

            return res.status(200).json({
                status: true,
                message: "Product videos updated successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    updatedVideos,
                    mainProductVideo: firstVideo,
                    mainProductVideoURL: firstVideo
                        ? getPublicUrl(firstVideo)
                        : null
                }
            });

        } catch (error) {

            console.error("Product Videos Update Error:", error);

            if (connection && transactionStarted) {
                await connection.rollback();
            }

            if (!committed) {
                await deleteS3Objects(uploadedKeys);
            }

            return res.status(error.statusCode || 500).json({
                status: false,
                message: error.sqlMessage || error.message
            });

        } finally {

            if (connection) connection.release();

            cleanupTempFiles([...images, ...videos]);
        }
    }
);

// ==========================================
// DELETE PRODUCT VIDEO
// DELETE /api/products/videos/delete
// ==========================================

router.delete(
    "/videos/delete",
    authenticateToken,
    async (req, res) => {

        let connection;

        try {

            const {
                PRODUCT_ID,
                PRODUCT_VIDEO_ID
            } = req.body;

            if (
                !isValidId(PRODUCT_ID) ||
                !isValidId(PRODUCT_VIDEO_ID)
            ) {
                return res.status(400).json({
                    status: false,
                    message: "Valid PRODUCT_ID and PRODUCT_VIDEO_ID are required"
                });
            }

            connection = await db.getConnection();

            await connection.beginTransaction();

            const [existingRows] = await connection.query(
                `SELECT PRODUCT_VIDEO_ID, PRODUCT_ID, VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_VIDEO_ID = ?
                 AND PRODUCT_ID = ?
                 FOR UPDATE`,
                [PRODUCT_VIDEO_ID, PRODUCT_ID]
            );

            if (existingRows.length === 0) {
                const error = new Error("Video not found for the given product");
                error.statusCode = 404;
                throw error;
            }

            const oldVideoPath = existingRows[0].VIDEO_PATH;

            await connection.query(
                `DELETE FROM o_product_video
                 WHERE PRODUCT_VIDEO_ID = ?
                 AND PRODUCT_ID = ?`,
                [PRODUCT_VIDEO_ID, PRODUCT_ID]
            );

            const [remainingVideos] = await connection.query(
                `SELECT VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_ID = ?
                 ORDER BY PRODUCT_VIDEO_ID ASC
                 LIMIT 1`,
                [PRODUCT_ID]
            );

            const firstVideo = remainingVideos.length > 0
                ? remainingVideos[0].VIDEO_PATH
                : null;

            await connection.query(
                `UPDATE m_products
                 SET PRODUCT_VIDEO = ?
                 WHERE PRODUCT_ID = ?`,
                [firstVideo, PRODUCT_ID]
            );

            await connection.commit();

            if (oldVideoPath) {
                await deleteS3Objects([oldVideoPath]);
            }

            return res.status(200).json({
                status: true,
                message: "Product video deleted successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    PRODUCT_VIDEO_ID: Number(PRODUCT_VIDEO_ID),
                    deletedVideoPath: oldVideoPath,
                    remainingMainVideo: firstVideo,
                    remainingMainVideoURL: firstVideo
                        ? getPublicUrl(firstVideo)
                        : null
                }
            });

        } catch (error) {

            console.error("Product Video Delete Error:", error);

            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Rollback Error:", rollbackError.message);
                }
            }

            return res.status(error.statusCode || 500).json({
                status: false,
                message: error.sqlMessage || error.message
            });

        } finally {

            if (connection) connection.release();
        }
    }
);

// ==========================================
// GET PRODUCTS
// GET /api/products/get
// PRODUCT + VARIANTS + IMAGES + VIDEOS
// ==========================================

router.get("/get", async (req, res) => {

    try {

        const {
            PRODUCT_ID = "-1",
            CATEGORY_ID = "-1",
            BRAND_ID = "-1",
            SELLER_ID = "-1",
            STATUS = "-1",
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        let loginType = "CUSTOMER";

        const authHeader = req.headers.authorization;

        if (authHeader && authHeader.startsWith("Bearer ")) {

            await new Promise((resolve, reject) => {

                authenticateToken(req, res, (error) => {

                    if (error) return reject(error);

                    resolve();
                });
            });

            loginType = String(
                req.user.LOGIN_TYPE ||
                req.user.USER_TYPE ||
                req.user.ROLE ||
                ""
            ).trim().toUpperCase();

        } else {

            loginType = "CUSTOMER";
        }

        if (!["CUSTOMER", "SELLER", "ADMIN"].includes(loginType)) {
            return res.status(403).json({
                status: false,
                message: "Invalid or unauthorized login type"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_products_get_new(?,?,?,?,?,?,?,?)",
            [
                PRODUCT_ID,
                CATEGORY_ID,
                BRAND_ID,
                SELLER_ID,
                STATUS,
                loginType,
                Number(LIMIT),
                Number(OFFSET)
            ]
        );

        const rows = result[0] || [];

        const productMap = new Map();

        for (const row of rows) {

            if (!productMap.has(row.PRODUCT_ID)) {

                const {
                    VARIANT_ID,
                    ...productDetails
                } = row;

                productMap.set(row.PRODUCT_ID, {
                    ...productDetails,
                    VARIANTS: [],
                    IMAGES: [],
                    VIDEOS: []
                });
            }

            if (row.VARIANT_ID !== null) {

                const {
                    PRODUCT_ID,
                    PRODUCT_NAME,
                    PRODUCT_CODE_SKU,
                    CATEGORY_ID,
                    SUB_CATEGORY_ID,
                    BRAND_ID,
                    PRODUCT_IMAGE,
                    PRODUCT_VIDEO,
                    PRODUCT_DIMENSION,
                    PRODUCT_DESCRIPTION,
                    HSN_CODE,
                    TAX_RATE,
                    SELLER_ID,
                    IS_ACTIVE,
                    CREATED_BY,
                    UPDATED_BY,
                    CREATED_AT,
                    UPDATED_AT,
                    ...variantDetails
                } = row;

                productMap.get(row.PRODUCT_ID).VARIANTS.push(
                    variantDetails
                );
            }
        }

        const productIds = Array.from(productMap.keys());

        if (productIds.length > 0) {

            const placeholders = productIds.map(() => "?").join(",");

            const [imageRows] = await db.query(
                `SELECT
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID,
                    IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_ID IN (${placeholders})
                 ORDER BY PRODUCT_IMAGE_ID ASC`,
                productIds
            );

            const [videoRows] = await db.query(
                `SELECT
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID,
                    VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_ID IN (${placeholders})
                 ORDER BY PRODUCT_VIDEO_ID ASC`,
                productIds
            );

            for (const image of imageRows) {

                if (productMap.has(image.PRODUCT_ID)) {

                    productMap.get(image.PRODUCT_ID).IMAGES.push({
                        PRODUCT_IMAGE_ID: image.PRODUCT_IMAGE_ID,
                        IMAGE_PATH: image.IMAGE_PATH,
                        IMAGE_URL: image.IMAGE_PATH
                            ? getPublicUrl(image.IMAGE_PATH)
                            : null
                    });
                }
            }

            for (const video of videoRows) {

                if (productMap.has(video.PRODUCT_ID)) {

                    productMap.get(video.PRODUCT_ID).VIDEOS.push({
                        PRODUCT_VIDEO_ID: video.PRODUCT_VIDEO_ID,
                        VIDEO_PATH: video.VIDEO_PATH,
                        VIDEO_URL: video.VIDEO_PATH
                            ? getPublicUrl(video.VIDEO_PATH)
                            : null
                    });
                }
            }
        }

        return res.status(200).json({
            status: true,
            message: "Product details fetched successfully",
            data: Array.from(productMap.values())
        });

    } catch (error) {

        console.error("Product Get Error:", error);

        if (res.headersSent) return;

        return res.status(401).json({
            status: false,
            message: error.sqlMessage || "Invalid or expired token"
        });
    }
});

// ==========================================
// DELETE PRODUCT - SOFT DELETE
// DELETE /api/products/delete
// ==========================================

router.delete(
    "/delete",
    authenticateToken,
    async (req, res) => {

        try {

            const {
                PRODUCT_ID,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID
            } = req.body;

            const [result] = await db.query(
                "CALL sp_m_products_delete(?,?,?,?)",
                [
                    PRODUCT_ID,
                    CATEGORY_ID,
                    SUB_CATEGORY_ID,
                    BRAND_ID
                ]
            );

            return res.status(200).json({
                status: true,
                message: "Product deactivated successfully",
                data: result[0] || []
            });

        } catch (error) {

            console.error("Product Delete Error:", error);

            return res.status(500).json({
                status: false,
                message: error.sqlMessage || "Failed to deactivate product"
            });
        }
    }
);

module.exports = router;