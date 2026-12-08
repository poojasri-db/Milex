
const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const multerS3 = require("multer-s3");

const {
    S3Client,
    DeleteObjectsCommand
} = require("@aws-sdk/client-s3");

const { randomUUID } = require("crypto");
const path = require("path");

// =====================================================
// 1. AWS S3 CONFIGURATION
// =====================================================

const BUCKET = process.env.AWS_S3_BUCKET;
const REGION = process.env.AWS_REGION;

if (!BUCKET || !REGION) {
    throw new Error(
        "AWS_S3_BUCKET and AWS_REGION are required in .env"
    );
}

const s3 = new S3Client({
    region: REGION
});

// =====================================================
// 2. COMMON HELPERS
// =====================================================

function getUserId(req) {
    return req.user?.USER_ID || req.user?.sub || null;
}

function getPublicUrl(key) {
    if (!key) return null;

    const encodedKey = key
        .split("/")
        .map(part => encodeURIComponent(part))
        .join("/");

    return `https://${BUCKET}.s3.${REGION}.amazonaws.com/${encodedKey}`;
}

function toS3Key(value) {
    if (!value) return null;

    if (
        value.startsWith("https://") ||
        value.startsWith("http://")
    ) {
        const url = new URL(value);

        return decodeURIComponent(
            url.pathname.replace(/^\/+/, "")
        );
    }

    return value;
}

function parseId(value) {
    const id = Number(value);

    if (
        !Number.isSafeInteger(id) ||
        id <= 0
    ) {
        return null;
    }

    return id;
}

function parsePagination(value, defaultValue, maxValue) {
    const number = Number(value ?? defaultValue);

    if (
        !Number.isSafeInteger(number) ||
        number < 0
    ) {
        return null;
    }

    return Math.min(number, maxValue);
}

// =====================================================
// 3. STORED PROCEDURE HELPERS
// =====================================================

async function callProcedure(procedure, params = []) {
    const placeholders = params.map(() => "?").join(",");

    const [result] = await db.query(
        `CALL ${procedure}(${placeholders})`,
        params
    );

    return result;
}

function extractProcedureRows(result) {
    return Array.isArray(result?.[0])
        ? result[0]
        : [];
}

async function getProcedureRows(procedure, params = []) {
    const result = await callProcedure(procedure, params);

    return extractProcedureRows(result);
}

// =====================================================
// 4. S3 DELETE HELPER
// =====================================================

async function deleteS3Objects(keys) {
    const validKeys = [
        ...new Set(
            keys.map(toS3Key).filter(Boolean)
        )
    ];

    if (!validKeys.length) return;

    for (let i = 0; i < validKeys.length; i += 1000) {
        const batch = validKeys.slice(i, i + 1000);

        const response = await s3.send(
            new DeleteObjectsCommand({
                Bucket: BUCKET,

                Delete: {
                    Objects: batch.map(key => ({
                        Key: key
                    })),

                    Quiet: true
                }
            })
        );

        if (response.Errors?.length) {
            throw new Error(
                "Some S3 objects could not be deleted: " +
                response.Errors.map(item => item.Key).join(", ")
            );
        }
    }
}

// =====================================================
// 5. MULTER S3 STORAGE CONFIGURATION
// =====================================================

function createS3Upload(
    folder,
    allowedTypes,
    maxFileSize,
    maxFiles
) {
    const storage = multerS3({
        s3: s3,

        bucket: BUCKET,

        contentType: multerS3.AUTO_CONTENT_TYPE,

        key: (req, file, cb) => {
            const extension = path
                .extname(file.originalname)
                .toLowerCase();

            const fileName =
                `${Date.now()}-${randomUUID()}${extension}`;

            const s3Key = `${folder}/${fileName}`;

            cb(null, s3Key);
        }
    });

    return multer({
        storage: storage,

        limits: {
            fileSize: maxFileSize,
            files: maxFiles
        },

        fileFilter: (req, file, cb) => {
            if (!allowedTypes.includes(file.mimetype)) {
                return cb(
                    new Error(
                        `Invalid file format: ${file.mimetype}`
                    )
                );
            }

            cb(null, true);
        }
    });
}

// =====================================================
// 6. IMAGE AND VIDEO UPLOAD SETTINGS
// =====================================================

const imageUpload = createS3Upload(
    "products/images",
    [
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif"
    ],
    10 * 1024 * 1024,
    20
);

const videoUpload = createS3Upload(
    "products/videos",
    [
        "video/mp4",
        "video/webm",
        "video/quicktime",
        "video/x-msvideo"
    ],
    500 * 1024 * 1024,
    20
);

// =====================================================
// 7. MULTER ERROR HANDLING
// =====================================================

function runUpload(uploadMiddleware) {
    return (req, res, next) => {

        uploadMiddleware(req, res, async (error) => {

            if (error) {
                const files = [
                    ...(req.files || []),
                    ...(req.file ? [req.file] : [])
                ];

                const keys = files
                    .map(file => file.key)
                    .filter(Boolean);

                try {
                    await deleteS3Objects(keys);
                } catch (cleanupError) {
                    console.error(
                        "S3 upload cleanup error:",
                        cleanupError
                    );
                }

                return res.status(400).json({
                    success: false,
                    message: error.message
                });
            }

            next();
        });
    };
}

// =====================================================
// 8. VALIDATE PRODUCT ID
// =====================================================

async function validateProductId(req, res, next) {

    const productId = parseId(req.body.PRODUCT_ID);

    if (!productId) {

        const files = req.files || [];

        const keys = files
            .map(file => file.key)
            .filter(Boolean);

        try {
            await deleteS3Objects(keys);
        } catch (error) {
            console.error(
                "Invalid product upload cleanup error:",
                error
            );
        }

        return res.status(400).json({
            success: false,
            message: "Valid PRODUCT_ID is required"
        });
    }

    req.productId = productId;

    next();
}

// =====================================================
// 9. VALIDATE IMAGE / VIDEO ID
// =====================================================

async function validateMediaId(req, res, next) {

    const mediaId = parseId(
        req.body.PRODUCT_IMAGE_ID ||
        req.body.PRODUCT_VIDEO_ID
    );

    if (!mediaId) {

        if (req.file?.key) {
            try {
                await deleteS3Objects([req.file.key]);
            } catch (error) {
                console.error(
                    "Invalid media upload cleanup error:",
                    error
                );
            }
        }

        return res.status(400).json({
            success: false,
            message: "Valid media ID is required"
        });
    }

    req.mediaId = mediaId;

    next();
}

// =====================================================
// 10. GET EXISTING IMAGE / VIDEO
// =====================================================

async function getExistingImage(imageId) {

    const rows = await getProcedureRows(
        "sp_o_product_image_get",
        [-1, imageId, 1, 0]
    );

    return rows[0] || null;
}

async function getExistingVideo(videoId) {

    const rows = await getProcedureRows(
        "sp_o_product_video_get",
        [-1, videoId, 1, 0]
    );

    return rows[0] || null;
}

// =====================================================
//                  PRODUCT IMAGE APIs
// =====================================================


// =====================================================
// 11. INSERT MULTIPLE PRODUCT IMAGES
// POST /image/insert
// =====================================================

router.post(
    "/image/insert",
    authenticateToken,
    runUpload(imageUpload.array("images", 20)),
    validateProductId,

    async (req, res) => {

        const uploadedKeys = (req.files || [])
            .map(file => file.key)
            .filter(Boolean);

        try {

            if (!uploadedKeys.length) {
                return res.status(400).json({
                    success: false,
                    message: "Please upload at least one image"
                });
            }

            await callProcedure(
                "sp_o_product_image_insert",
                [
                    req.productId,
                    JSON.stringify(uploadedKeys),
                    getUserId(req)
                ]
            );

            return res.status(201).json({
                success: true,
                message: "Product images uploaded successfully",

                PRODUCT_ID: req.productId,

                images: uploadedKeys.map(key => ({
                    IMAGE_PATH: key,
                    IMAGE_URL: getPublicUrl(key)
                }))
            });

        } catch (error) {

            try {
                await deleteS3Objects(uploadedKeys);
            } catch (cleanupError) {
                console.error(
                    "Image upload cleanup error:",
                    cleanupError
                );
            }

            console.error("Image insert error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 12. GET PRODUCT IMAGES
// GET /image/get
// =====================================================

router.get(
    "/image/get",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_ID = req.query.PRODUCT_ID
                ? parseId(req.query.PRODUCT_ID)
                : -1;

            const PRODUCT_IMAGE_ID =
                req.query.PRODUCT_IMAGE_ID
                    ? parseId(req.query.PRODUCT_IMAGE_ID)
                    : -1;

            const LIMIT = parsePagination(
                req.query.LIMIT,
                20,
                1000
            );

            const OFFSET = parsePagination(
                req.query.OFFSET,
                0,
                Number.MAX_SAFE_INTEGER
            );

            if (
                PRODUCT_ID === null ||
                PRODUCT_IMAGE_ID === null ||
                LIMIT === null ||
                LIMIT === 0 ||
                OFFSET === null
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid filter or pagination values"
                });
            }

            const rows = await getProcedureRows(
                "sp_o_product_image_get",
                [
                    PRODUCT_ID,
                    PRODUCT_IMAGE_ID,
                    LIMIT,
                    OFFSET
                ]
            );

            const images = rows.map(row => ({
                ...row,

                IMAGE_URL: getPublicUrl(
                    toS3Key(row.IMAGE_PATH)
                )
            }));

            return res.status(200).json({
                success: true,
                message: "Product images retrieved successfully",
                data: images
            });

        } catch (error) {

            console.error("Image get error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 13. UPDATE PRODUCT IMAGE
// PUT /image/update
// =====================================================

router.put(
    "/image/update",
    authenticateToken,
    runUpload(imageUpload.single("image")),
    validateMediaId,

    async (req, res) => {

        const newKey = req.file?.key;

        try {

            if (!newKey) {
                return res.status(400).json({
                    success: false,
                    message: "Please upload an image"
                });
            }

            const existing = await getExistingImage(
                req.mediaId
            );

            if (!existing) {

                await deleteS3Objects([newKey]);

                return res.status(404).json({
                    success: false,
                    message: "Product image does not exist"
                });
            }

            await callProcedure(
                "sp_o_product_image_update",
                [
                    req.mediaId,
                    newKey
                ]
            );

            const oldKey = toS3Key(
                existing.IMAGE_PATH
            );

            if (oldKey && oldKey !== newKey) {
                try {
                    await deleteS3Objects([oldKey]);
                } catch (cleanupError) {
                    console.error(
                        "Old image S3 cleanup error:",
                        cleanupError
                    );
                }
            }

            return res.status(200).json({
                success: true,
                message: "Product image updated successfully",

                PRODUCT_IMAGE_ID: req.mediaId,

                IMAGE_PATH: newKey,

                IMAGE_URL: getPublicUrl(newKey)
            });

        } catch (error) {

            if (newKey) {
                try {
                    await deleteS3Objects([newKey]);
                } catch (cleanupError) {
                    console.error(
                        "New image cleanup error:",
                        cleanupError
                    );
                }
            }

            console.error("Image update error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 14. DELETE INDIVIDUAL PRODUCT IMAGE
// DELETE /image/delete
// =====================================================

router.delete(
    "/image/delete",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_IMAGE_ID = parseId(
                req.body.PRODUCT_IMAGE_ID
            );

            if (!PRODUCT_IMAGE_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_IMAGE_ID is required"
                });
            }

            const existing = await getExistingImage(
                PRODUCT_IMAGE_ID
            );

            if (!existing) {
                return res.status(404).json({
                    success: false,
                    message: "Product image does not exist"
                });
            }

            await callProcedure(
                "sp_o_product_image_delete",
                [PRODUCT_IMAGE_ID]
            );

            try {
                await deleteS3Objects([
                    existing.IMAGE_PATH
                ]);
            } catch (cleanupError) {

                console.error(
                    "Image S3 deletion error:",
                    cleanupError
                );

                return res.status(200).json({
                    success: true,
                    message: "Image database record deleted, but S3 cleanup failed"
                });
            }

            return res.status(200).json({
                success: true,
                message: "Product image deleted successfully"
            });

        } catch (error) {

            console.error("Image delete error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 15. DELETE ALL IMAGES OF A PRODUCT
// DELETE /image/delete-all
// =====================================================

router.delete(
    "/image/delete-all",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_ID = parseId(
                req.body.PRODUCT_ID
            );

            if (!PRODUCT_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_ID is required"
                });
            }

            let offset = 0;
            const limit = 1000;

            let allRows = [];

            while (true) {

                const rows = await getProcedureRows(
                    "sp_o_product_image_get",
                    [
                        PRODUCT_ID,
                        -1,
                        limit,
                        offset
                    ]
                );

                allRows = allRows.concat(rows);

                if (rows.length < limit) {
                    break;
                }

                offset += limit;
            }

            await callProcedure(
                "sp_o_product_image_delete_by_product",
                [PRODUCT_ID]
            );

            try {

                await deleteS3Objects(
                    allRows.map(row => row.IMAGE_PATH)
                );

            } catch (cleanupError) {

                console.error(
                    "All image S3 cleanup error:",
                    cleanupError
                );

                return res.status(200).json({
                    success: true,
                    message: "Image records deleted, but some S3 files could not be deleted",
                    deletedCount: allRows.length
                });
            }

            return res.status(200).json({
                success: true,
                message: "All product images deleted successfully",
                deletedCount: allRows.length
            });

        } catch (error) {

            console.error("Delete all images error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
//                  PRODUCT VIDEO APIs
// =====================================================


// =====================================================
// 16. INSERT MULTIPLE PRODUCT VIDEOS
// POST /video/insert
// =====================================================

router.post(
    "/video/insert",
    authenticateToken,
    runUpload(videoUpload.array("videos", 20)),
    validateProductId,

    async (req, res) => {

        const uploadedKeys = (req.files || [])
            .map(file => file.key)
            .filter(Boolean);

        try {

            if (!uploadedKeys.length) {
                return res.status(400).json({
                    success: false,
                    message: "Please upload at least one video"
                });
            }

            await callProcedure(
                "sp_o_product_video_insert",
                [
                    req.productId,
                    JSON.stringify(uploadedKeys),
                    getUserId(req)
                ]
            );

            return res.status(201).json({
                success: true,
                message: "Product videos uploaded successfully",

                PRODUCT_ID: req.productId,

                videos: uploadedKeys.map(key => ({
                    VIDEO_PATH: key,
                    VIDEO_URL: getPublicUrl(key)
                }))
            });

        } catch (error) {

            try {
                await deleteS3Objects(uploadedKeys);
            } catch (cleanupError) {
                console.error(
                    "Video upload cleanup error:",
                    cleanupError
                );
            }

            console.error("Video insert error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 17. GET PRODUCT VIDEOS
// GET /video/get
// =====================================================

router.get(
    "/video/get",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_ID = req.query.PRODUCT_ID
                ? parseId(req.query.PRODUCT_ID)
                : -1;

            const PRODUCT_VIDEO_ID =
                req.query.PRODUCT_VIDEO_ID
                    ? parseId(req.query.PRODUCT_VIDEO_ID)
                    : -1;

            const LIMIT = parsePagination(
                req.query.LIMIT,
                20,
                1000
            );

            const OFFSET = parsePagination(
                req.query.OFFSET,
                0,
                Number.MAX_SAFE_INTEGER
            );

            if (
                PRODUCT_ID === null ||
                PRODUCT_VIDEO_ID === null ||
                LIMIT === null ||
                LIMIT === 0 ||
                OFFSET === null
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid filter or pagination values"
                });
            }

            const rows = await getProcedureRows(
                "sp_o_product_video_get",
                [
                    PRODUCT_ID,
                    PRODUCT_VIDEO_ID,
                    LIMIT,
                    OFFSET
                ]
            );

            const videos = rows.map(row => ({
                ...row,

                VIDEO_URL: getPublicUrl(
                    toS3Key(row.VIDEO_PATH)
                )
            }));

            return res.status(200).json({
                success: true,
                message: "Product videos retrieved successfully",
                data: videos
            });

        } catch (error) {

            console.error("Video get error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 18. UPDATE PRODUCT VIDEO
// PUT /video/update
// =====================================================

router.put(
    "/video/update",
    authenticateToken,
    runUpload(videoUpload.single("video")),
    validateMediaId,

    async (req, res) => {

        const newKey = req.file?.key;

        try {

            if (!newKey) {
                return res.status(400).json({
                    success: false,
                    message: "Please upload a video"
                });
            }

            const existing = await getExistingVideo(
                req.mediaId
            );

            if (!existing) {

                await deleteS3Objects([newKey]);

                return res.status(404).json({
                    success: false,
                    message: "Product video does not exist"
                });
            }

            await callProcedure(
                "sp_o_product_video_update",
                [
                    req.mediaId,
                    newKey
                ]
            );

            const oldKey = toS3Key(
                existing.VIDEO_PATH
            );

            if (oldKey && oldKey !== newKey) {
                try {
                    await deleteS3Objects([oldKey]);
                } catch (cleanupError) {
                    console.error(
                        "Old video S3 cleanup error:",
                        cleanupError
                    );
                }
            }

            return res.status(200).json({
                success: true,
                message: "Product video updated successfully",

                PRODUCT_VIDEO_ID: req.mediaId,

                VIDEO_PATH: newKey,

                VIDEO_URL: getPublicUrl(newKey)
            });

        } catch (error) {

            if (newKey) {
                try {
                    await deleteS3Objects([newKey]);
                } catch (cleanupError) {
                    console.error(
                        "New video cleanup error:",
                        cleanupError
                    );
                }
            }

            console.error("Video update error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 19. DELETE INDIVIDUAL PRODUCT VIDEO
// DELETE /video/delete
// =====================================================

router.delete(
    "/video/delete",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_VIDEO_ID = parseId(
                req.body.PRODUCT_VIDEO_ID
            );

            if (!PRODUCT_VIDEO_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_VIDEO_ID is required"
                });
            }

            const existing = await getExistingVideo(
                PRODUCT_VIDEO_ID
            );

            if (!existing) {
                return res.status(404).json({
                    success: false,
                    message: "Product video does not exist"
                });
            }

            await callProcedure(
                "sp_o_product_video_delete",
                [PRODUCT_VIDEO_ID]
            );

            try {
                await deleteS3Objects([
                    existing.VIDEO_PATH
                ]);
            } catch (cleanupError) {

                console.error(
                    "Video S3 deletion error:",
                    cleanupError
                );

                return res.status(200).json({
                    success: true,
                    message: "Video database record deleted, but S3 cleanup failed"
                });
            }

            return res.status(200).json({
                success: true,
                message: "Product video deleted successfully"
            });

        } catch (error) {

            console.error("Video delete error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 20. DELETE ALL VIDEOS OF A PRODUCT
// DELETE /video/delete-all
// =====================================================

router.delete(
    "/video/delete-all",
    authenticateToken,

    async (req, res) => {

        try {

            const PRODUCT_ID = parseId(
                req.body.PRODUCT_ID
            );

            if (!PRODUCT_ID) {
                return res.status(400).json({
                    success: false,
                    message: "PRODUCT_ID is required"
                });
            }

            let offset = 0;
            const limit = 1000;

            let allRows = [];

            while (true) {

                const rows = await getProcedureRows(
                    "sp_o_product_video_get",
                    [
                        PRODUCT_ID,
                        -1,
                        limit,
                        offset
                    ]
                );

                allRows = allRows.concat(rows);

                if (rows.length < limit) {
                    break;
                }

                offset += limit;
            }

            await callProcedure(
                "sp_o_product_video_delete_by_product",
                [PRODUCT_ID]
            );

            try {

                await deleteS3Objects(
                    allRows.map(row => row.VIDEO_PATH)
                );

            } catch (cleanupError) {

                console.error(
                    "All video S3 cleanup error:",
                    cleanupError
                );

                return res.status(200).json({
                    success: true,
                    message: "Video records deleted, but some S3 files could not be deleted",
                    deletedCount: allRows.length
                });
            }

            return res.status(200).json({
                success: true,
                message: "All product videos deleted successfully",
                deletedCount: allRows.length
            });

        } catch (error) {

            console.error("Delete all videos error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);


// =====================================================
// 21. EXPORT ROUTER
// =====================================================

module.exports = router;
