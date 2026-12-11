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

// ==========================================
// AWS S3 CONFIGURATION
// ==========================================

const AWS_REGION = process.env.AWS_REGION || "ap-south-1";
const BUCKET_NAME = process.env.AWS_S3_BUCKET || "shiftfills";

const s3 = new S3Client({ region: AWS_REGION });

// ==========================================
// IMAGE MULTER CONFIGURATION
// ==========================================

const storage = multer.memoryStorage();

const imageFileFilter = (req, file, callback) => {
    if (!file.mimetype || !file.mimetype.startsWith("image/")) {
        return callback(new Error("Only image files are allowed"));
    }

    callback(null, true);
};

const upload = multer({
    storage,
    fileFilter: imageFileFilter,
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 20
    }
});

const handleMultipleImages = (req, res, next) => {
    upload.array("images", 20)(req, res, error => {
        if (error) {
            return res.status(400).json({
                status: "FAILURE",
                message: error.message
            });
        }

        next();
    });
};

const handleSingleImage = (req, res, next) => {
    upload.single("images")(req, res, error => {
        if (error) {
            return res.status(400).json({
                status: "FAILURE",
                message: error.message
            });
        }

        next();
    });
};

// ==========================================
// COMBINED IMAGE + VIDEO MULTER
// ==========================================

const variantMediaUpload = multer({
    storage: multer.memoryStorage(),

    fileFilter: (req, file, callback) => {
        const imageFields = [
            "images",
            "new_images"
        ];

        const videoFields = [
            "videos",
            "new_videos"
        ];

        const isInsertImage = /^images_(null|\d+)$/.test(file.fieldname);
        const isInsertVideo = /^videos_(null|\d+)$/.test(file.fieldname);

        if (
            imageFields.includes(file.fieldname) ||
            isInsertImage
        ) {
            if (!file.mimetype?.startsWith("image/")) {
                return callback(
                    new Error("Only image files are allowed in image fields")
                );
            }

            return callback(null, true);
        }

        if (
            videoFields.includes(file.fieldname) ||
            isInsertVideo
        ) {
            if (!file.mimetype?.startsWith("video/")) {
                return callback(
                    new Error("Only video files are allowed in video fields")
                );
            }

            return callback(null, true);
        }

        return callback(
            new Error(`Invalid media field name: ${file.fieldname}`)
        );
    },

    limits: {
        fileSize: 100 * 1024 * 1024,
        files: 40
    }
});

const handleVariantMedia = (req, res, next) => {
    if (!req.is("multipart/form-data")) {
        req.files = [];
        return next();
    }

    variantMediaUpload.any()(req, res, error => {
        if (error) {
            return res.status(400).json({
                status: "FAILURE",
                message: error.message
            });
        }

        // Image maximum size: 10 MB.
        for (const file of req.files || []) {
            if (
                file.mimetype.startsWith("image/") &&
                file.size > 10 * 1024 * 1024
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: `Image ${file.originalname} exceeds the 10 MB limit`
                });
            }
        }

        next();
    });
};

// ==========================================
// VIDEO MULTER CONFIGURATION
// ==========================================

const videoFileFilter = (req, file, callback) => {
    if (!file.mimetype || !file.mimetype.startsWith("video/")) {
        return callback(new Error("Only video files are allowed"));
    }

    callback(null, true);
};

const videoUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter: videoFileFilter,
    limits: {
        fileSize: 100 * 1024 * 1024,
        files: 20
    }
});

const handleVariantVideos = (req, res, next) => {
    if (!req.is("multipart/form-data")) {
        return next();
    }

    videoUpload.any()(req, res, error => {
        if (error) {
            return res.status(400).json({
                status: "FAILURE",
                message: error.message
            });
        }

        next();
    });
};

// ==========================================
// S3 HELPER FUNCTIONS
// ==========================================

function getPublicUrl(key) {
    const encodedKey = key
        .split("/")
        .map(part => encodeURIComponent(part))
        .join("/");

    return `https://${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com/${encodedKey}`;
}

function getS3Key(fileUrl) {
    if (!fileUrl) return null;

    try {
        const url = new URL(fileUrl);

        const expectedHost =
            `${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com`;

        if (url.hostname !== expectedHost) return null;

        return decodeURIComponent(url.pathname.substring(1));

    } catch (error) {
        return null;
    }
}

// ==========================================
// IMAGE S3 FUNCTIONS
// ==========================================

async function uploadImageToS3(file, productId, variantId) {
    const extension = path.extname(file.originalname || "").toLowerCase();

    const allowedExtensions = [
        ".jpg",
        ".jpeg",
        ".png",
        ".webp",
        ".gif",
        ".avif"
    ];

    const safeExtension = allowedExtensions.includes(extension)
        ? extension
        : "";

    const fileName = `${crypto.randomUUID()}${safeExtension}`;

    const key =
        `products/${productId}/variants/${variantId}/images/${fileName}`;

    const uploadTask = new Upload({
        client: s3,
        params: {
            Bucket: BUCKET_NAME,
            Key: key,
            Body: file.buffer,
            ContentType: file.mimetype
        }
    });

    await uploadTask.done();

    return {
        key,
        url: getPublicUrl(key)
    };
}

async function deleteS3Image(imageUrl) {
    const key = getS3Key(imageUrl);

    if (!key) return false;

    await s3.send(
        new DeleteObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key
        })
    );

    return true;
}

async function deleteUploadedS3Images(images) {
    for (const image of images) {
        try {
            await deleteS3Image(image.url);
        } catch (error) {
            console.error("S3 IMAGE CLEANUP ERROR:", error.message);
        }
    }
}

// ==========================================
// VIDEO S3 FUNCTIONS
// ==========================================

async function uploadVideoToS3(file, productId, variantId) {
    const extension = path.extname(file.originalname || "").toLowerCase();

    const allowedExtensions = [
        ".mp4",
        ".mov",
        ".webm",
        ".m4v",
        ".avi"
    ];

    if (!allowedExtensions.includes(extension)) {
        throw new Error(
            `Unsupported video format: ${extension || "unknown"}`
        );
    }

    const fileName = `${crypto.randomUUID()}${extension}`;

    const key =
        `products/${productId}/variants/${variantId}/videos/${fileName}`;

    const uploadTask = new Upload({
        client: s3,
        params: {
            Bucket: BUCKET_NAME,
            Key: key,
            Body: file.buffer,
            ContentType: file.mimetype
        }
    });

    await uploadTask.done();

    return {
        key,
        url: getPublicUrl(key)
    };
}

async function deleteS3Video(videoUrl) {
    const key = getS3Key(videoUrl);

    if (!key) return false;

    await s3.send(
        new DeleteObjectCommand({
            Bucket: BUCKET_NAME,
            Key: key
        })
    );

    return true;
}

async function deleteUploadedS3Videos(videos) {
    for (const video of videos) {
        try {
            await deleteS3Video(video.url);
        } catch (error) {
            console.error("S3 VIDEO CLEANUP ERROR:", error.message);
        }
    }
}

// ==========================================
// COMMON HELPERS
// ==========================================

async function checkVariant(productId, variantId) {
    const [rows] = await db.query(
        `SELECT VARIANT_ID, PRODUCT_ID
         FROM o_product_variant
         WHERE VARIANT_ID = ?
         AND PRODUCT_ID = ?`,
        [variantId, productId]
    );

    return rows.length > 0;
}

function parseJsonArray(value, fieldName) {
    if (Array.isArray(value)) return value;

    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);

            if (Array.isArray(parsed)) return parsed;

            throw new Error();
        } catch (error) {
            throw new Error(`${fieldName} must be a valid JSON array`);
        }
    }

    throw new Error(`${fieldName} must be an array`);
}

async function insertVariantImage(connection, variantId, imageUrl) {
    const [result] = await connection.query(
        `INSERT INTO o_product_variant_image
         (VARIANT_ID, IMAGE_PATH)
         VALUES (?, ?)`,
        [variantId, imageUrl]
    );

    return {
        VARIANT_IMAGE_ID: result.insertId,
        VARIANT_ID: variantId,
        IMAGE_PATH: imageUrl
    };
}

async function insertVariantVideo(
    connection,
    variantId,
    videoUrl,
    createdBy
) {
    const [result] = await connection.query(
        `INSERT INTO o_product_variant_video
         (VARIANT_ID, VIDEO_PATH, CREATED_BY)
         VALUES (?, ?, ?)`,
        [variantId, videoUrl, createdBy ?? null]
    );

    return {
        VARIANT_VIDEO_ID: result.insertId,
        VARIANT_ID: variantId,
        VIDEO_PATH: videoUrl
    };
}

// ==========================================
// INSERT VARIANT + MULTIPLE IMAGES + VIDEOS
// POST /api/product-variant/insert
// PROTECTED API
// ==========================================

router.post(
    "/insert",
    authenticateToken,
    handleVariantMedia,
    async (req, res) => {
        let connection;
        let transactionStarted = false;

        const uploadedImages = [];
        const uploadedVideos = [];

        try {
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
                PRODUCT_ID,
                SELLER_ID,
                SELLER_NAME,
                CREATED_BY
            } = req.body || {};

            if (
                !PRODUCT_ID ||
                !Number.isInteger(Number(PRODUCT_ID)) ||
                Number(PRODUCT_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "Valid PRODUCT_ID is required"
                });
            }

            let sizeIds = [];

            if (SIZE !== undefined && SIZE !== null && SIZE !== "") {
                sizeIds = parseJsonArray(SIZE, "SIZE").map(Number);

                if (sizeIds.some(id =>
                    !Number.isInteger(id) || id <= 0
                )) {
                    return res.status(400).json({
                        status: "FAILURE",
                        message: "Every SIZE_ID must be a valid positive integer"
                    });
                }

                if (new Set(sizeIds).size !== sizeIds.length) {
                    return res.status(400).json({
                        status: "FAILURE",
                        message: "Duplicate SIZE_ID values are not allowed"
                    });
                }
            }

            if (sizeIds.length === 0) {
                sizeIds = [null];
            }

            const productId = Number(PRODUCT_ID);
            const files = req.files || [];

            const allowedFields = new Set();

            for (const sizeId of sizeIds) {
                const suffix = sizeId === null ? "null" : sizeId;

                allowedFields.add(`images_${suffix}`);
                allowedFields.add(`videos_${suffix}`);
            }

            for (const file of files) {
                if (!allowedFields.has(file.fieldname)) {
                    return res.status(400).json({
                        status: "FAILURE",
                        message:
                            `Invalid field name: ${file.fieldname}. ` +
                            "Use images_SIZE_ID or videos_SIZE_ID."
                    });
                }
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            const insertedVariants = [];

            for (const sizeId of sizeIds) {
                const [result] = await connection.query(
                    `CALL sp_o_product_variant_insert(
                        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                    )`,
                    [
                        VARIANT_NAME ?? null,
                        BARCODE ?? null,
                        sizeId,
                        COLOR ?? null,
                        MATERIAL ?? null,
                        WEIGHT ?? null,
                        PRICE ?? null,
                        STOCK_QUANTITY ?? null,
                        VARIANT_IMAGE ?? null,
                        productId,
                        SELLER_ID ?? null,
                        SELLER_NAME ?? null,
                        CREATED_BY ?? null
                    ]
                );

                const insertedData = result?.[0]?.[0];

                if (!insertedData?.VARIANT_ID) {
                    throw new Error(
                        `Variant insertion failed for SIZE_ID ${sizeId}`
                    );
                }

                const variantId = Number(insertedData.VARIANT_ID);

                const suffix = sizeId === null ? "null" : sizeId;

                const variantFiles = files.filter(file =>
                    file.fieldname === `images_${suffix}` ||
                    file.fieldname === `videos_${suffix}`
                );

                const savedImages = [];
                const savedVideos = [];

                // Insert multiple images.
                for (const file of variantFiles.filter(file =>
                    file.fieldname === `images_${suffix}`
                )) {
                    const uploaded = await uploadImageToS3(
                        file,
                        productId,
                        variantId
                    );

                    uploadedImages.push(uploaded);

                    const saved = await insertVariantImage(
                        connection,
                        variantId,
                        uploaded.url
                    );

                    savedImages.push(saved);
                }

                // Insert multiple videos.
                for (const file of variantFiles.filter(file =>
                    file.fieldname === `videos_${suffix}`
                )) {
                    const uploaded = await uploadVideoToS3(
                        file,
                        productId,
                        variantId
                    );

                    uploadedVideos.push(uploaded);

                    const saved = await insertVariantVideo(
                        connection,
                        variantId,
                        uploaded.url,
                        CREATED_BY
                    );

                    savedVideos.push(saved);
                }

                insertedVariants.push({
                    ...insertedData,
                    IMAGES: savedImages,
                    VIDEOS: savedVideos
                });
            }

            await connection.commit();
            transactionStarted = false;

            return res.status(200).json({
                status: "SUCCESS",
                message: "Variants, images and videos inserted successfully",
                PRODUCT_ID: productId,
                total_variants: insertedVariants.length,
                data: insertedVariants
            });

        } catch (error) {
            if (connection && transactionStarted) {
                await connection.rollback();
            }

            await deleteUploadedS3Images(uploadedImages);
            await deleteUploadedS3Videos(uploadedVideos);

            console.error("VARIANT INSERT ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });

        } finally {
            if (connection) connection.release();
        }
    }
);

// ==========================================
// UPDATE VARIANT + MULTIPLE IMAGES + VIDEOS
// PUT /api/product-variant/update
// PROTECTED API
// ==========================================

router.put(
    "/update",
    authenticateToken,
    handleVariantMedia,
    async (req, res) => {
        let connection;
        let transactionStarted = false;

        const uploadedImages = [];
        const uploadedVideos = [];

        const oldImages = [];
        const oldVideos = [];

        try {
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
                SELLER_ID,
                SELLER_NAME,
                STATUS,
                UPDATED_BY,
                IMAGE_IDS,
                VIDEO_IDS
            } = req.body || {};

            if (
                !VARIANT_ID ||
                !PRODUCT_ID ||
                !Number.isInteger(Number(VARIANT_ID)) ||
                !Number.isInteger(Number(PRODUCT_ID)) ||
                Number(VARIANT_ID) <= 0 ||
                Number(PRODUCT_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "Valid VARIANT_ID and PRODUCT_ID are required"
                });
            }

            const variantId = Number(VARIANT_ID);
            const productId = Number(PRODUCT_ID);
            const files = req.files || [];

            let sizeId = null;

            if (SIZE !== undefined && SIZE !== null && SIZE !== "") {
                sizeId = Number(SIZE);

                if (!Number.isInteger(sizeId) || sizeId <= 0) {
                    return res.status(400).json({
                        status: "FAILURE",
                        message: "SIZE must be a valid positive integer"
                    });
                }
            }

            const imageIds = IMAGE_IDS
                ? parseJsonArray(IMAGE_IDS, "IMAGE_IDS").map(Number)
                : [];

            const videoIds = VIDEO_IDS
                ? parseJsonArray(VIDEO_IDS, "VIDEO_IDS").map(Number)
                : [];

            for (const id of [...imageIds, ...videoIds]) {
                if (!Number.isInteger(id) || id <= 0) {
                    return res.status(400).json({
                        status: "FAILURE",
                        message: "Invalid image or video ID"
                    });
                }
            }

            if (
                new Set(imageIds).size !== imageIds.length ||
                new Set(videoIds).size !== videoIds.length
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "Duplicate media IDs are not allowed"
                });
            }

            const replacementImages = files.filter(file =>
                file.fieldname === "images"
            );

            const replacementVideos = files.filter(file =>
                file.fieldname === "videos"
            );

            const newImageFiles = files.filter(file =>
                file.fieldname === "new_images"
            );

            const newVideoFiles = files.filter(file =>
                file.fieldname === "new_videos"
            );

            if (replacementImages.length !== imageIds.length) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "IMAGE_IDS count must match replacement images count"
                });
            }

            if (replacementVideos.length !== videoIds.length) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "VIDEO_IDS count must match replacement videos count"
                });
            }

            const variantExists = await checkVariant(
                productId,
                variantId
            );

            if (!variantExists) {
                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant does not exist for this product"
                });
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            // Fetch existing images.
            let existingImages = [];

            if (imageIds.length > 0) {
                const placeholders = imageIds.map(() => "?").join(",");

                const [rows] = await connection.query(
                    `SELECT
                        VARIANT_IMAGE_ID,
                        VARIANT_ID,
                        IMAGE_PATH
                     FROM o_product_variant_image
                     WHERE VARIANT_ID = ?
                     AND VARIANT_IMAGE_ID IN (${placeholders})`,
                    [variantId, ...imageIds]
                );

                if (rows.length !== imageIds.length) {
                    throw new Error(
                        "One or more IMAGE_IDS do not belong to this variant"
                    );
                }

                existingImages = imageIds.map(id =>
                    rows.find(row =>
                        Number(row.VARIANT_IMAGE_ID) === id
                    )
                );
            }

            // Fetch existing videos.
            let existingVideos = [];

            if (videoIds.length > 0) {
                const placeholders = videoIds.map(() => "?").join(",");

                const [rows] = await connection.query(
                    `SELECT
                        VARIANT_VIDEO_ID,
                        VARIANT_ID,
                        VIDEO_PATH
                     FROM o_product_variant_video
                     WHERE VARIANT_ID = ?
                     AND VARIANT_VIDEO_ID IN (${placeholders})`,
                    [variantId, ...videoIds]
                );

                if (rows.length !== videoIds.length) {
                    throw new Error(
                        "One or more VIDEO_IDS do not belong to this variant"
                    );
                }

                existingVideos = videoIds.map(id =>
                    rows.find(row =>
                        Number(row.VARIANT_VIDEO_ID) === id
                    )
                );
            }

            // Upload replacement images.
            const replacementImageUploads = [];

            for (const file of replacementImages) {
                const uploaded = await uploadImageToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedImages.push(uploaded);
                replacementImageUploads.push(uploaded);
            }

            // Upload replacement videos.
            const replacementVideoUploads = [];

            for (const file of replacementVideos) {
                const uploaded = await uploadVideoToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedVideos.push(uploaded);
                replacementVideoUploads.push(uploaded);
            }

            // Upload additional images.
            const newImageUploads = [];

            for (const file of newImageFiles) {
                const uploaded = await uploadImageToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedImages.push(uploaded);
                newImageUploads.push(uploaded);
            }

            // Upload additional videos.
            const newVideoUploads = [];

            for (const file of newVideoFiles) {
                const uploaded = await uploadVideoToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedVideos.push(uploaded);
                newVideoUploads.push(uploaded);
            }

            // Update variant details using existing procedure.
            const [result] = await connection.query(
                `CALL sp_o_product_variant_update(
                    ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                )`,
                [
                    variantId,
                    VARIANT_NAME ?? null,
                    BARCODE ?? null,
                    sizeId,
                    COLOR ?? null,
                    MATERIAL ?? null,
                    WEIGHT ?? null,
                    PRICE ?? null,
                    STOCK_QUANTITY ?? null,
                    VARIANT_IMAGE ?? null,
                    productId,
                    SELLER_ID ?? null,
                    SELLER_NAME ?? null,
                    STATUS ?? null,
                    UPDATED_BY ?? null
                ]
            );

            // Update existing images.
            for (let i = 0; i < imageIds.length; i++) {
                await connection.query(
                    `UPDATE o_product_variant_image
                     SET IMAGE_PATH = ?
                     WHERE VARIANT_IMAGE_ID = ?
                     AND VARIANT_ID = ?`,
                    [
                        replacementImageUploads[i].url,
                        imageIds[i],
                        variantId
                    ]
                );

                oldImages.push(existingImages[i].IMAGE_PATH);
            }

            // Update existing videos.
            for (let i = 0; i < videoIds.length; i++) {
                await connection.query(
                    `UPDATE o_product_variant_video
                     SET VIDEO_PATH = ?,
                         UPDATED_BY = ?
                     WHERE VARIANT_VIDEO_ID = ?
                     AND VARIANT_ID = ?`,
                    [
                        replacementVideoUploads[i].url,
                        UPDATED_BY ?? null,
                        videoIds[i],
                        variantId
                    ]
                );

                oldVideos.push(existingVideos[i].VIDEO_PATH);
            }

            // Insert additional images.
            for (const image of newImageUploads) {
                await insertVariantImage(
                    connection,
                    variantId,
                    image.url
                );
            }

            // Insert additional videos.
            for (const video of newVideoUploads) {
                await insertVariantVideo(
                    connection,
                    variantId,
                    video.url,
                    UPDATED_BY
                );
            }

            await connection.commit();
            transactionStarted = false;

            // Delete old S3 images after DB commit.
            const oldImageDeleteResults = [];

            for (const url of oldImages) {
                try {
                    oldImageDeleteResults.push(
                        await deleteS3Image(url)
                    );
                } catch (error) {
                    console.error(
                        "OLD IMAGE S3 DELETE ERROR:",
                        error.message
                    );

                    oldImageDeleteResults.push(false);
                }
            }

            // Delete old S3 videos after DB commit.
            const oldVideoDeleteResults = [];

            for (const url of oldVideos) {
                try {
                    oldVideoDeleteResults.push(
                        await deleteS3Video(url)
                    );
                } catch (error) {
                    console.error(
                        "OLD VIDEO S3 DELETE ERROR:",
                        error.message
                    );

                    oldVideoDeleteResults.push(false);
                }
            }

            // Fetch final images.
            const [imageRows] = await db.query(
                `SELECT
                    VARIANT_IMAGE_ID,
                    VARIANT_ID,
                    IMAGE_PATH,
                    CREATED_AT
                 FROM o_product_variant_image
                 WHERE VARIANT_ID = ?
                 ORDER BY VARIANT_IMAGE_ID DESC`,
                [variantId]
            );

            // Fetch final videos.
            const [videoRows] = await db.query(
                `SELECT
                    VARIANT_VIDEO_ID,
                    VARIANT_ID,
                    VIDEO_PATH,
                    CREATED_AT,
                    UPDATED_AT
                 FROM o_product_variant_video
                 WHERE VARIANT_ID = ?
                 ORDER BY VARIANT_VIDEO_ID DESC`,
                [variantId]
            );

            return res.status(200).json({
                status: "SUCCESS",
                message: "Variant, images and videos updated successfully",

                data: {
                    ...(result?.[0]?.[0] || {}),
                    IMAGES: imageRows,
                    VIDEOS: videoRows
                },

                old_image_s3_delete_results: oldImageDeleteResults,
                old_video_s3_delete_results: oldVideoDeleteResults
            });

        } catch (error) {
            if (connection && transactionStarted) {
                await connection.rollback();
            }

            await deleteUploadedS3Images(uploadedImages);
            await deleteUploadedS3Videos(uploadedVideos);

            console.error("VARIANT UPDATE ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });

        } finally {
            if (connection) connection.release();
        }
    }
);

// ==========================================
// GET VARIANTS + ALL IMAGES + ALL VIDEOS
// GET /api/product-variant/get
// PUBLIC API
// ==========================================

router.get("/get", async (req, res) => {
    try {
        let {
            PRODUCT_ID = -1,
            VARIANT_ID = -1,
            SELLER_ID = -1,
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        PRODUCT_ID = Number(PRODUCT_ID);
        VARIANT_ID = Number(VARIANT_ID);
        SELLER_ID = Number(SELLER_ID);
        LIMIT = Number(LIMIT);
        OFFSET = Number(OFFSET);

        if (
            !Number.isInteger(PRODUCT_ID) ||
            !Number.isInteger(VARIANT_ID) ||
            !Number.isInteger(SELLER_ID) ||
            !Number.isInteger(LIMIT) ||
            !Number.isInteger(OFFSET) ||
            LIMIT <= 0 ||
            OFFSET < 0
        ) {
            return res.status(400).json({
                status: "FAILURE",
                message:
                    "Invalid PRODUCT_ID, VARIANT_ID, SELLER_ID, LIMIT or OFFSET"
            });
        }

        const [result] = await db.query(
            `CALL sp_o_product_variant_get(?, ?, ?, ?, ?)`,
            [PRODUCT_ID, VARIANT_ID, SELLER_ID, LIMIT, OFFSET]
        );

        const variants = result?.[0] || [];

        if (variants.length === 0) {
            return res.status(200).json({
                status: "SUCCESS",
                message: "Product variant details fetched successfully",
                total_variants: 0,
                data: []
            });
        }

        const variantIds = variants.map(v => Number(v.VARIANT_ID));
        const placeholders = variantIds.map(() => "?").join(",");

        // Fetch all images.
        const [imageRows] = await db.query(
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

        // Fetch all videos.
        const [videoRows] = await db.query(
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

        const finalData = variants.map(variant => {
            const id = Number(variant.VARIANT_ID);

            return {
                ...variant,

                IMAGES: imageRows
                    .filter(image =>
                        Number(image.VARIANT_ID) === id
                    )
                    .map(image => ({
                        ...image,
                        IMAGE_URL: image.IMAGE_PATH
                    })),

                VIDEOS: videoRows.filter(video =>
                    Number(video.VARIANT_ID) === id
                )
            };
        });

        return res.status(200).json({
            status: "SUCCESS",
            message:
                "Product variants with images and videos fetched successfully",
            total_variants: finalData.length,
            data: finalData
        });

    } catch (error) {
        console.error("VARIANT GET ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// DELETE PRODUCT VARIANT
// DELETE /api/product-variant/delete
// PROTECTED API
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        const {
            PRODUCT_ID,
            VARIANT_ID
        } = req.body || {};

        if (!PRODUCT_ID || !VARIANT_ID) {
            return res.status(400).json({
                status: "FAILURE",
                message: "PRODUCT_ID and VARIANT_ID are required"
            });
        }

        const [result] = await db.query(
            `CALL sp_o_product_variant_delete(?, ?)`,
            [PRODUCT_ID, VARIANT_ID]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Product variant deleted successfully",
            data: result[0][0]
        });

    } catch (error) {
        console.error("DELETE ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });
    }
});

// =====================================================
// INSERT MULTIPLE VARIANT IMAGES
// POST /api/product-variant/images/insert
// PROTECTED API
// =====================================================

router.post(
    "/images/insert",
    authenticateToken,
    handleMultipleImages,
    async (req, res) => {
        const uploadedImages = [];

        let connection;
        let transactionStarted = false;

        try {
            const {
                PRODUCT_ID,
                VARIANT_ID
            } = req.body || {};

            if (
                !PRODUCT_ID ||
                !VARIANT_ID ||
                !Number.isInteger(Number(PRODUCT_ID)) ||
                !Number.isInteger(Number(VARIANT_ID)) ||
                Number(PRODUCT_ID) <= 0 ||
                Number(VARIANT_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "Valid PRODUCT_ID and VARIANT_ID are required"
                });
            }

            if (!req.files || req.files.length === 0) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "Please upload at least one image using field name images"
                });
            }

            const productId = Number(PRODUCT_ID);
            const variantId = Number(VARIANT_ID);

            const variantExists = await checkVariant(
                productId,
                variantId
            );

            if (!variantExists) {
                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant does not exist for this product"
                });
            }

            for (const file of req.files) {
                const uploaded = await uploadImageToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedImages.push(uploaded);
            }

            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            const insertedImages = [];

            for (const image of uploadedImages) {
                const saved = await insertVariantImage(
                    connection,
                    variantId,
                    image.url
                );

                insertedImages.push(saved);
            }

            await connection.commit();
            transactionStarted = false;

            return res.status(200).json({
                status: "SUCCESS",
                message: "Variant images uploaded successfully",
                PRODUCT_ID: productId,
                VARIANT_ID: variantId,
                total_images: insertedImages.length,
                data: insertedImages
            });

        } catch (error) {
            if (connection && transactionStarted) {
                await connection.rollback();
            }

            await deleteUploadedS3Images(uploadedImages);

            console.error("VARIANT IMAGE INSERT ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });

        } finally {
            if (connection) connection.release();
        }
    }
);

// =====================================================
// GET VARIANT IMAGES
// GET /api/product-variant/images/get
// PUBLIC API
// =====================================================

router.get("/images/get", async (req, res) => {
    try {
        const {
            PRODUCT_ID,
            VARIANT_ID
        } = req.query;

        if (
            !PRODUCT_ID ||
            !VARIANT_ID ||
            !Number.isInteger(Number(PRODUCT_ID)) ||
            !Number.isInteger(Number(VARIANT_ID)) ||
            Number(PRODUCT_ID) <= 0 ||
            Number(VARIANT_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILURE",
                message: "Valid PRODUCT_ID and VARIANT_ID are required"
            });
        }

        const productId = Number(PRODUCT_ID);
        const variantId = Number(VARIANT_ID);

        const variantExists = await checkVariant(
            productId,
            variantId
        );

        if (!variantExists) {
            return res.status(404).json({
                status: "FAILURE",
                message: "Variant does not exist for this product"
            });
        }

        const [rows] = await db.query(
            `SELECT
                VARIANT_IMAGE_ID,
                VARIANT_ID,
                IMAGE_PATH,
                CREATED_AT
             FROM o_product_variant_image
             WHERE VARIANT_ID = ?
             ORDER BY VARIANT_IMAGE_ID DESC`,
            [variantId]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Variant images fetched successfully",
            PRODUCT_ID: productId,
            VARIANT_ID: variantId,
            total_images: rows.length,
            data: rows.map(image => ({
                ...image,
                IMAGE_URL: image.IMAGE_PATH
            }))
        });

    } catch (error) {
        console.error("VARIANT IMAGE GET ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });
    }
});

// =====================================================
// UPDATE VARIANT IMAGE
// PUT /api/product-variant/images/update
// PROTECTED API
// =====================================================

router.put(
    "/images/update",
    authenticateToken,
    handleSingleImage,
    async (req, res) => {
        let newImage = null;

        try {
            const {
                PRODUCT_ID,
                VARIANT_ID,
                VARIANT_IMAGE_ID
            } = req.body || {};

            if (
                !PRODUCT_ID ||
                !VARIANT_ID ||
                !VARIANT_IMAGE_ID ||
                !Number.isInteger(Number(PRODUCT_ID)) ||
                !Number.isInteger(Number(VARIANT_ID)) ||
                !Number.isInteger(Number(VARIANT_IMAGE_ID)) ||
                Number(PRODUCT_ID) <= 0 ||
                Number(VARIANT_ID) <= 0 ||
                Number(VARIANT_IMAGE_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "Valid PRODUCT_ID, VARIANT_ID and VARIANT_IMAGE_ID are required"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "Please upload a replacement image using field name images"
                });
            }

            const productId = Number(PRODUCT_ID);
            const variantId = Number(VARIANT_ID);
            const imageId = Number(VARIANT_IMAGE_ID);

            const [rows] = await db.query(
                `SELECT
                    vi.VARIANT_IMAGE_ID,
                    vi.VARIANT_ID,
                    vi.IMAGE_PATH
                 FROM o_product_variant_image vi
                 INNER JOIN o_product_variant v
                    ON v.VARIANT_ID = vi.VARIANT_ID
                 WHERE vi.VARIANT_IMAGE_ID = ?
                 AND vi.VARIANT_ID = ?
                 AND v.PRODUCT_ID = ?`,
                [imageId, variantId, productId]
            );

            if (rows.length === 0) {
                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant image not found for this product"
                });
            }

            const oldImageUrl = rows[0].IMAGE_PATH;

            newImage = await uploadImageToS3(
                req.file,
                productId,
                variantId
            );

            const [result] = await db.query(
                `UPDATE o_product_variant_image
                 SET IMAGE_PATH = ?
                 WHERE VARIANT_IMAGE_ID = ?
                 AND VARIANT_ID = ?`,
                [newImage.url, imageId, variantId]
            );

            if (result.affectedRows === 0) {
                await deleteUploadedS3Images([newImage]);

                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant image could not be updated"
                });
            }

            let oldS3FileDeleted = false;

            try {
                oldS3FileDeleted = await deleteS3Image(oldImageUrl);
            } catch (error) {
                console.error(
                    "OLD IMAGE S3 DELETE ERROR:",
                    error.message
                );
            }

            return res.status(200).json({
                status: "SUCCESS",
                message: "Variant image updated successfully",
                data: {
                    VARIANT_IMAGE_ID: imageId,
                    VARIANT_ID: variantId,
                    IMAGE_PATH: newImage.url
                },
                old_s3_file_deleted: oldS3FileDeleted
            });

        } catch (error) {
            if (newImage) {
                await deleteUploadedS3Images([newImage]);
            }

            console.error("VARIANT IMAGE UPDATE ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// =====================================================
// DELETE VARIANT IMAGE
// DELETE /api/product-variant/images/delete
// PROTECTED API
// =====================================================

router.delete(
    "/images/delete",
    authenticateToken,
    async (req, res) => {
        try {
            const {
                PRODUCT_ID,
                VARIANT_ID,
                VARIANT_IMAGE_ID
            } = req.body || {};

            if (
                !PRODUCT_ID ||
                !VARIANT_ID ||
                !VARIANT_IMAGE_ID ||
                !Number.isInteger(Number(PRODUCT_ID)) ||
                !Number.isInteger(Number(VARIANT_ID)) ||
                !Number.isInteger(Number(VARIANT_IMAGE_ID)) ||
                Number(PRODUCT_ID) <= 0 ||
                Number(VARIANT_ID) <= 0 ||
                Number(VARIANT_IMAGE_ID) <= 0
            ) {
                return res.status(400).json({
                    status: "FAILURE",
                    message:
                        "Valid PRODUCT_ID, VARIANT_ID and VARIANT_IMAGE_ID are required"
                });
            }

            const productId = Number(PRODUCT_ID);
            const variantId = Number(VARIANT_ID);
            const imageId = Number(VARIANT_IMAGE_ID);

            const [rows] = await db.query(
                `SELECT
                    vi.VARIANT_IMAGE_ID,
                    vi.IMAGE_PATH
                 FROM o_product_variant_image vi
                 INNER JOIN o_product_variant v
                    ON v.VARIANT_ID = vi.VARIANT_ID
                 WHERE vi.VARIANT_IMAGE_ID = ?
                 AND vi.VARIANT_ID = ?
                 AND v.PRODUCT_ID = ?`,
                [imageId, variantId, productId]
            );

            if (rows.length === 0) {
                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant image not found for this product"
                });
            }

            const imageUrl = rows[0].IMAGE_PATH;

            await db.query(
                `DELETE FROM o_product_variant_image
                 WHERE VARIANT_IMAGE_ID = ?
                 AND VARIANT_ID = ?`,
                [imageId, variantId]
            );

            let s3FileDeleted = false;

            try {
                s3FileDeleted = await deleteS3Image(imageUrl);
            } catch (error) {
                console.error("S3 IMAGE DELETE ERROR:", error.message);
            }

            return res.status(200).json({
                status: "SUCCESS",
                message: "Variant image deleted successfully",
                VARIANT_IMAGE_ID: imageId,
                VARIANT_ID: variantId,
                s3_file_deleted: s3FileDeleted
            });

        } catch (error) {
            console.error("VARIANT IMAGE DELETE ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });
        }
    }
);

// =====================================================
// GET VARIANT VIDEOS
// GET /api/product-variant/videos/get
// PUBLIC API
// =====================================================

router.get("/videos/get", async (req, res) => {
    try {
        const {
            PRODUCT_ID,
            VARIANT_ID
        } = req.query;

        if (
            !PRODUCT_ID ||
            !VARIANT_ID ||
            !Number.isInteger(Number(PRODUCT_ID)) ||
            !Number.isInteger(Number(VARIANT_ID)) ||
            Number(PRODUCT_ID) <= 0 ||
            Number(VARIANT_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILURE",
                message: "Valid PRODUCT_ID and VARIANT_ID are required"
            });
        }

        const productId = Number(PRODUCT_ID);
        const variantId = Number(VARIANT_ID);

        const variantExists = await checkVariant(
            productId,
            variantId
        );

        if (!variantExists) {
            return res.status(404).json({
                status: "FAILURE",
                message: "Variant does not exist for this product"
            });
        }

        const [rows] = await db.query(
            `SELECT
                VARIANT_VIDEO_ID,
                VARIANT_ID,
                VIDEO_PATH,
                CREATED_AT,
                UPDATED_AT
             FROM o_product_variant_video
             WHERE VARIANT_ID = ?
             ORDER BY VARIANT_VIDEO_ID DESC`,
            [variantId]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Variant videos fetched successfully",
            PRODUCT_ID: productId,
            VARIANT_ID: variantId,
            total_videos: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("VARIANT VIDEO GET ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// EXPORT ROUTER
// ==========================================

module.exports = router;