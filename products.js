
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
// TEMPORARY UPLOAD DIRECTORY
// ==========================================

const TEMP_DIR = path.join(
    os.tmpdir(),
    "milex-product-media"
);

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

        cb(
            null,
            `${crypto.randomUUID()}${extension}`
        );

    }

});

const upload = multer({

    storage: storage,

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
// MULTER MULTIPLE IMAGE AND VIDEO UPLOAD
// ==========================================

const mediaUpload = (req, res, next) => {

    upload.fields([
        {
            name: "images",
            maxCount: 20
        },
        {
            name: "videos",
            maxCount: 20
        }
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
// HELPER: TEMPORARY FILE CLEANUP
// ==========================================

function cleanupTempFiles(files = []) {

    for (const file of files) {

        if (file?.path && fs.existsSync(file.path)) {

            try {

                fs.unlinkSync(file.path);

            } catch (error) {

                console.error(
                    "Temporary file cleanup error:",
                    error.message
                );

            }

        }

    }

}

// ==========================================
// HELPER: GET PUBLIC S3 URL
// ==========================================

function getPublicUrl(key) {

    const encodedKey = key
        .split("/")
        .map(encodeURIComponent)
        .join("/");

    return `https://${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com/${encodedKey}`;

}

// ==========================================
// HELPER: UPLOAD FILE TO S3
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
        key: key,
        url: getPublicUrl(key)
    };

}

// ==========================================
// HELPER: DELETE S3 OBJECTS
// ==========================================

async function deleteS3Objects(keys = []) {

    for (const key of keys) {

        if (!key) {
            continue;
        }

        try {

            await s3.send(
                new DeleteObjectCommand({
                    Bucket: BUCKET_NAME,
                    Key: key
                })
            );

        } catch (error) {

            console.error(
                "S3 delete error:",
                key,
                error.message
            );

        }

    }

}

// ==========================================
// HELPER: EXTRACT PRODUCT FROM PROCEDURE
// ==========================================

function extractProduct(result) {

    if (!Array.isArray(result)) {
        return null;
    }

    for (const rowset of result) {

        if (!Array.isArray(rowset)) {
            continue;
        }

        const product = rowset.find(
            row =>
                row &&
                typeof row === "object" &&
                row.PRODUCT_ID !== undefined
        );

        if (product) {
            return product;
        }

    }

    return null;

}

// ==========================================
// HELPER: BUILD MEDIA URL
// ==========================================

function addMediaUrl(rows, pathColumn) {

    return rows.map(row => ({
        ...row,
        [`${pathColumn.replace("_PATH", "")}_URL`]:
            row[pathColumn]
                ? getPublicUrl(row[pathColumn])
                : null
    }));

}

// ==========================================
// HELPER: VALIDATE POSITIVE ID
// ==========================================

function isValidId(value) {

    const id = Number(value);

    return Number.isSafeInteger(id) && id > 0;

}


// ==========================================
// INSERT PRODUCT
// POST /api/products/insert
// PROTECTED API
// PRODUCT + MULTIPLE IMAGES + VIDEOS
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

            // ==================================
            // IMAGE SIZE VALIDATION
            // ==================================

            for (const image of images) {

                if (image.size > 10 * 1024 * 1024) {

                    throw new Error(
                        `Image ${image.originalname} exceeds 10 MB`
                    );

                }

            }

            // ==================================
            // GET PRODUCT DETAILS
            // ==================================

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
                SELLER_ID
            } = req.body;

            const CREATED_BY = req.user.USER_ID;

            // ==================================
            // DATABASE CONNECTION
            // ==================================

            connection = await db.getConnection();

            await connection.beginTransaction();

            // ==================================
            // INSERT PRODUCT
            // ==================================

            const [result] = await connection.query(

                "CALL sp_m_products_insert(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",

                [

                    PRODUCT_NAME,

                    CATEGORY_ID,

                    SUB_CATEGORY_ID,

                    BRAND_ID,

                    null, // First image path updated after S3 upload

                    null, // First video path updated after S3 upload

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

                    CREATED_BY

                ]

            );

            // ==================================
            // GET GENERATED PRODUCT ID
            // ==================================

            const product = extractProduct(result);

            if (!product || !product.PRODUCT_ID) {

                throw new Error(
                    "Product ID not returned by stored procedure"
                );

            }

            const PRODUCT_ID = product.PRODUCT_ID;

            // ==================================
            // UPLOAD MULTIPLE IMAGES TO S3
            // ==================================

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

            // ==================================
            // UPLOAD MULTIPLE VIDEOS TO S3
            // ==================================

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

            // ==================================
            // SAVE FIRST IMAGE AND VIDEO
            // IN MAIN PRODUCT TABLE
            // ==================================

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

            // ==================================
            // INSERT ALL IMAGES
            // INTO o_product_image
            // ==================================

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

            // ==================================
            // INSERT ALL VIDEOS
            // INTO o_product_video
            // ==================================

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

            // ==================================
            // COMMIT TRANSACTION
            // ==================================

            await connection.commit();

            // ==================================
            // SUCCESS RESPONSE
            // ==================================

            return res.status(201).json({

                status: true,

                message: "Product inserted successfully",

                data: {

                    PRODUCT_ID: PRODUCT_ID,

                    PRODUCT_CODE_SKU: product.PRODUCT_CODE_SKU,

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

            console.error(
                "Product Insert Error:",
                error
            );

            // ==================================
            // ROLLBACK DATABASE
            // ==================================

            if (connection) {

                try {

                    await connection.rollback();

                } catch (rollbackError) {

                    console.error(
                        "Database rollback error:",
                        rollbackError.message
                    );

                }

            }

            // ==================================
            // DELETE UPLOADED S3 FILES
            // ==================================

            if (uploadedKeys.length > 0) {

                await deleteS3Objects(uploadedKeys);

            }

            return res.status(
                error.statusCode || 500
            ).json({

                status: false,

                message:
                    error.sqlMessage ||
                    error.message ||
                    "Failed to insert product"

            });

        } finally {

            // ==================================
            // RELEASE CONNECTION
            // ==================================

            if (connection) {
                connection.release();
            }

            // ==================================
            // DELETE TEMPORARY FILES
            // ==================================

            cleanupTempFiles([
                ...images,
                ...videos
            ]);

        }

    }
);


// ==========================================
// UPDATE PRODUCT IMAGE
// PUT /api/products/images/update
// PROTECTED API
// ==========================================

router.put(
    "/images/update",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;

        let uploadedKey = null;

        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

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

            if (images.length !== 1 || videos.length > 0) {
                return res.status(400).json({
                    status: false,
                    message: "Upload exactly one image using the images field"
                });
            }

            const image = images[0];

            if (image.size > 10 * 1024 * 1024) {
                return res.status(400).json({
                    status: false,
                    message: "Image size must not exceed 10 MB"
                });
            }

            connection = await db.getConnection();

            await connection.beginTransaction();

            // Check image belongs to the given product

            const [existingRows] = await connection.query(

                `SELECT
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID,
                    IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_IMAGE_ID = ?
                   AND PRODUCT_ID = ?
                 FOR UPDATE`,

                [
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID
                ]

            );

            if (existingRows.length === 0) {

                const error = new Error(
                    "Image not found for the given product"
                );

                error.statusCode = 404;

                throw error;

            }

            const oldImagePath = existingRows[0].IMAGE_PATH;

            // Upload replacement image

            const uploaded = await uploadToS3(
                image,
                PRODUCT_ID,
                "images"
            );

            uploadedKey = uploaded.key;

            // Update image record

            await connection.query(

                `UPDATE o_product_image
                 SET IMAGE_PATH = ?
                 WHERE PRODUCT_IMAGE_ID = ?
                   AND PRODUCT_ID = ?`,

                [
                    uploaded.key,
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID
                ]

            );

            // Synchronize main product image with first image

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

                [
                    firstImage,
                    PRODUCT_ID
                ]

            );

            await connection.commit();

            // Delete old S3 image after successful DB commit

            if (oldImagePath && oldImagePath !== uploaded.key) {
                await deleteS3Objects([oldImagePath]);
            }

            return res.status(200).json({

                status: true,

                message: "Product image updated successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    PRODUCT_IMAGE_ID: Number(PRODUCT_IMAGE_ID),
                    IMAGE_PATH: uploaded.key,
                    IMAGE_URL: uploaded.url
                }

            });

        } catch (error) {

            console.error("Product Image Update Error:", error);

            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Rollback Error:", rollbackError.message);
                }
            }

            if (uploadedKey) {
                await deleteS3Objects([uploadedKey]);
            }

            return res.status(error.statusCode || 500).json({

                status: false,

                message: error.sqlMessage || error.message ||
                    "Failed to update product image"

            });

        } finally {

            if (connection) {
                connection.release();
            }

            cleanupTempFiles([
                ...images,
                ...videos
            ]);

        }

    }
);


// ==========================================
// DELETE PRODUCT IMAGE
// DELETE /api/products/images/delete
// PROTECTED API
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

            // Check image belongs to the given product

            const [existingRows] = await connection.query(

                `SELECT
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID,
                    IMAGE_PATH
                 FROM o_product_image
                 WHERE PRODUCT_IMAGE_ID = ?
                   AND PRODUCT_ID = ?
                 FOR UPDATE`,

                [
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID
                ]

            );

            if (existingRows.length === 0) {

                const error = new Error(
                    "Image not found for the given product"
                );

                error.statusCode = 404;

                throw error;

            }

            const oldImagePath = existingRows[0].IMAGE_PATH;

            // Delete database image record

            await connection.query(

                `DELETE FROM o_product_image
                 WHERE PRODUCT_IMAGE_ID = ?
                   AND PRODUCT_ID = ?`,

                [
                    PRODUCT_IMAGE_ID,
                    PRODUCT_ID
                ]

            );

            // Find first remaining image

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

            // Synchronize main product image

            await connection.query(

                `UPDATE m_products
                 SET PRODUCT_IMAGE = ?
                 WHERE PRODUCT_ID = ?`,

                [
                    firstImage,
                    PRODUCT_ID
                ]

            );

            await connection.commit();

            // Delete S3 object after DB commit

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

                message: error.sqlMessage || error.message ||
                    "Failed to delete product image"

            });

        } finally {

            if (connection) {
                connection.release();
            }

        }

    }
);


// ==========================================
// UPDATE PRODUCT VIDEO
// PUT /api/products/videos/update
// PROTECTED API
// ==========================================

router.put(
    "/videos/update",
    authenticateToken,
    mediaUpload,
    async (req, res) => {

        let connection;

        let uploadedKey = null;

        const images = req.files?.images || [];
        const videos = req.files?.videos || [];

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

            if (videos.length !== 1 || images.length > 0) {
                return res.status(400).json({
                    status: false,
                    message: "Upload exactly one video using the videos field"
                });
            }

            const video = videos[0];

            connection = await db.getConnection();

            await connection.beginTransaction();

            // Check video belongs to the given product

            const [existingRows] = await connection.query(

                `SELECT
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID,
                    VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_VIDEO_ID = ?
                   AND PRODUCT_ID = ?
                 FOR UPDATE`,

                [
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID
                ]

            );

            if (existingRows.length === 0) {

                const error = new Error(
                    "Video not found for the given product"
                );

                error.statusCode = 404;

                throw error;

            }

            const oldVideoPath = existingRows[0].VIDEO_PATH;

            // Upload replacement video

            const uploaded = await uploadToS3(
                video,
                PRODUCT_ID,
                "videos"
            );

            uploadedKey = uploaded.key;

            // Update video record

            await connection.query(

                `UPDATE o_product_video
                 SET VIDEO_PATH = ?
                 WHERE PRODUCT_VIDEO_ID = ?
                   AND PRODUCT_ID = ?`,

                [
                    uploaded.key,
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID
                ]

            );

            // Synchronize main product video with first video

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

                [
                    firstVideo,
                    PRODUCT_ID
                ]

            );

            await connection.commit();

            // Delete old S3 video after successful DB commit

            if (oldVideoPath && oldVideoPath !== uploaded.key) {
                await deleteS3Objects([oldVideoPath]);
            }

            return res.status(200).json({

                status: true,

                message: "Product video updated successfully",

                data: {
                    PRODUCT_ID: Number(PRODUCT_ID),
                    PRODUCT_VIDEO_ID: Number(PRODUCT_VIDEO_ID),
                    VIDEO_PATH: uploaded.key,
                    VIDEO_URL: uploaded.url
                }

            });

        } catch (error) {

            console.error("Product Video Update Error:", error);

            if (connection) {
                try {
                    await connection.rollback();
                } catch (rollbackError) {
                    console.error("Rollback Error:", rollbackError.message);
                }
            }

            if (uploadedKey) {
                await deleteS3Objects([uploadedKey]);
            }

            return res.status(error.statusCode || 500).json({

                status: false,

                message: error.sqlMessage || error.message ||
                    "Failed to update product video"

            });

        } finally {

            if (connection) {
                connection.release();
            }

            cleanupTempFiles([
                ...images,
                ...videos
            ]);

        }

    }
);


// ==========================================
// DELETE PRODUCT VIDEO
// DELETE /api/products/videos/delete
// PROTECTED API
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

            // Check video belongs to the given product

            const [existingRows] = await connection.query(

                `SELECT
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID,
                    VIDEO_PATH
                 FROM o_product_video
                 WHERE PRODUCT_VIDEO_ID = ?
                   AND PRODUCT_ID = ?
                 FOR UPDATE`,

                [
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID
                ]

            );

            if (existingRows.length === 0) {

                const error = new Error(
                    "Video not found for the given product"
                );

                error.statusCode = 404;

                throw error;

            }

            const oldVideoPath = existingRows[0].VIDEO_PATH;

            // Delete database video record

            await connection.query(

                `DELETE FROM o_product_video
                 WHERE PRODUCT_VIDEO_ID = ?
                   AND PRODUCT_ID = ?`,

                [
                    PRODUCT_VIDEO_ID,
                    PRODUCT_ID
                ]

            );

            // Find first remaining video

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

            // Synchronize main product video

            await connection.query(

                `UPDATE m_products
                 SET PRODUCT_VIDEO = ?
                 WHERE PRODUCT_ID = ?`,

                [
                    firstVideo,
                    PRODUCT_ID
                ]

            );

            await connection.commit();

            // Delete S3 object after DB commit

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

                message: error.sqlMessage || error.message ||
                    "Failed to delete product video"

            });

        } finally {

            if (connection) {
                connection.release();
            }

        }

    }
);


// ==========================================
// UPDATE PRODUCT
// PUT /api/products/update
// PROTECTED API
// ==========================================

router.put("/update", authenticateToken, async (req, res) => {

    try {

        const {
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
            SELLER_ID
        } = req.body;

        const UPDATED_BY = req.user.USER_ID;

        const [result] = await db.query(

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

        res.status(200).json({

            status: true,

            message: "Product updated successfully",

            data: result[0] || []

        });

    } catch (error) {

        console.error("Product Update Error:", error);

        res.status(500).json({

            status: false,

            message: error.sqlMessage || "Failed to update product"

        });

    }

});


// ==========================================
// GET PRODUCTS
// GET /api/products/get
// PUBLIC API
// RETURNS PRODUCT + IMAGES + VIDEOS + VARIANTS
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

        // ==================================
        // CHECK AUTHORIZATION TOKEN
        // ==================================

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

                req.user.LOGIN_TYPE ||
                req.user.USER_TYPE ||
                req.user.ROLE ||
                ""

            ).trim().toUpperCase();

        } else {

            loginType = "CUSTOMER";

        }

        // ==================================
        // VALIDATE LOGIN TYPE
        // ==================================

        if (!["CUSTOMER", "SELLER", "ADMIN"].includes(loginType)) {

            return res.status(403).json({

                status: false,

                message: "Invalid or unauthorized login type"

            });

        }

        // ==================================
        // GET PRODUCTS
        // ==================================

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

        // ==================================
        // GROUP PRODUCTS AND VARIANTS
        // ==================================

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

            // ==================================
            // ADD VARIANTS
            // ==================================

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

        // ==================================
        // GET ALL PRODUCT IDS
        // ==================================

        const productIds = Array.from(productMap.keys());

        // ==================================
        // GET PRODUCT IMAGES AND VIDEOS
        // ==================================

        if (productIds.length > 0) {

            const placeholders = productIds
                .map(() => "?")
                .join(",");

            // ==================================
            // GET IMAGES
            // ==================================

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

            // ==================================
            // GET VIDEOS
            // ==================================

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

            // ==================================
            // GROUP IMAGES
            // ==================================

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

            // ==================================
            // GROUP VIDEOS
            // ==================================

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

        // ==================================
        // SUCCESS RESPONSE
        // ==================================

        return res.status(200).json({

            status: true,

            message: "Product details fetched successfully",

            data: Array.from(productMap.values())

        });

    } catch (error) {

        console.error("Product Get Error:", error);

        if (res.headersSent) {
            return;
        }

        return res.status(401).json({

            status: false,

            message: error.sqlMessage || "Invalid or expired token"

        });

    }

});


// ==========================================
// DELETE PRODUCT (SOFT DELETE)
// DELETE /api/products/delete
// PROTECTED API
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {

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

        res.status(200).json({

            status: true,

            message: "Product deactivated successfully",

            data: result[0] || []

        });

    } catch (error) {

        console.error("Product Delete Error:", error);

        res.status(500).json({

            status: false,

            message: error.sqlMessage || "Failed to deactivate product"

        });

    }

});


module.exports = router;
