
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

const s3 = new S3Client({
    region: AWS_REGION
});

// ==========================================
// MULTER CONFIGURATION
// Uses memory storage; no temporary files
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
    upload.array("images", 20)(req, res, (error) => {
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
    upload.single("images")(req, res, (error) => {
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

function getS3Key(imageUrl) {
    if (!imageUrl) {
        return null;
    }

    try {
        const url = new URL(imageUrl);

        const expectedHost =
            `${BUCKET_NAME}.s3.${AWS_REGION}.amazonaws.com`;

        if (url.hostname !== expectedHost) {
            return null;
        }

        return decodeURIComponent(url.pathname.substring(1));

    } catch (error) {
        return null;
    }
}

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

    if (!key) {
        return false;
    }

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
            console.error("S3 CLEANUP ERROR:", error.message);
        }
    }
}

// ==========================================
// CHECK VARIANT BELONGS TO PRODUCT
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

// ==========================================
// INSERT PRODUCT VARIANT
// POST /api/product-variant/insert
// PROTECTED API
// ==========================================


router.post("/insert", authenticateToken, async (req, res) => {
    let connection;
    let transactionStarted = false;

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

        // SIZE is optional
        let sizeIds = [];

        if (Array.isArray(SIZE)) {
            sizeIds = SIZE.map(Number);

            if (sizeIds.some(id => !Number.isInteger(id) || id <= 0)) {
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
        } else if (
            SIZE !== undefined &&
            SIZE !== null &&
            SIZE !== ""
        ) {
            return res.status(400).json({
                status: "FAILURE",
                message: "SIZE must be an array of SIZE_ID values or null"
            });
        }

        // No size means insert one variant with NULL SIZE
        if (sizeIds.length === 0) {
            sizeIds = [null];
        }

        connection = await db.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        const insertedVariants = [];

        for (const sizeId of sizeIds) {
            const [result] = await connection.query(
                "CALL sp_o_product_variant_insert(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
                    Number(PRODUCT_ID),
                    SELLER_ID ?? null,
                    SELLER_NAME ?? null,
                    CREATED_BY ?? null
                ]
            );

            const insertedData = result?.[0]?.[0];

            if (!insertedData) {
                throw new Error(
                    `Variant insertion failed for SIZE_ID ${sizeId}`
                );
            }

            insertedVariants.push(insertedData);
        }

        await connection.commit();
        transactionStarted = false;

        return res.status(200).json({
            status: "SUCCESS",
            message: "Product variants inserted successfully",
            PRODUCT_ID: Number(PRODUCT_ID),
            total_variants: insertedVariants.length,
            data: insertedVariants
        });

    } catch (error) {
        if (connection && transactionStarted) {
            await connection.rollback();
        }

        console.error("INSERT ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
});


// ==========================================
// UPDATE PRODUCT VARIANT
// PUT /api/product-variant/update
// PROTECTED API
// ==========================================


router.put("/update", authenticateToken, async (req, res) => {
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
            UPDATED_BY
        } = req.body || {};

        if (!VARIANT_ID || !PRODUCT_ID) {
            return res.status(400).json({
                status: "FAILURE",
                message: "VARIANT_ID and PRODUCT_ID are required"
            });
        }

        // SIZE is optional
        let sizeId = null;

        if (SIZE !== undefined && SIZE !== null && SIZE !== "") {
            sizeId = Number(SIZE);

            if (!Number.isInteger(sizeId) || sizeId <= 0) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "SIZE must be a valid positive integer or null"
                });
            }
        }

        const [result] = await db.query(
            "CALL sp_o_product_variant_update(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                VARIANT_ID,
                VARIANT_NAME ?? null,
                BARCODE ?? null,
                sizeId,
                COLOR ?? null,
                MATERIAL ?? null,
                WEIGHT ?? null,
                PRICE ?? null,
                STOCK_QUANTITY ?? null,
                VARIANT_IMAGE ?? null,
                PRODUCT_ID,
                SELLER_ID ?? null,
                SELLER_NAME ?? null,
                STATUS ?? null,
                UPDATED_BY ?? null
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Product variant updated successfully",
            data: result[0][0]
        });

    } catch (error) {
        console.error("UPDATE ERROR:", error);

        return res.status(400).json({
            status: "FAILURE",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// GET PRODUCT VARIANT WITH PAGINATION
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
                message: "Invalid PRODUCT_ID, VARIANT_ID, SELLER_ID, LIMIT or OFFSET"
            });
        }

        const [result] = await db.query(
            "CALL sp_o_product_variant_get(?, ?, ?, ?, ?)",
            [PRODUCT_ID, VARIANT_ID, SELLER_ID, LIMIT, OFFSET]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Product variant details fetched successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("GET ERROR:", error);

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
        const { PRODUCT_ID, VARIANT_ID } = req.body || {};

        if (!PRODUCT_ID || !VARIANT_ID) {
            return res.status(400).json({
                status: "FAILURE",
                message: "PRODUCT_ID and VARIANT_ID are required"
            });
        }

        const [result] = await db.query(
            "CALL sp_o_product_variant_delete(?, ?)",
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
// INSERT MULTIPLE VARIANT IMAGES TO S3
// POST /api/product-variant/images/insert
// PROTECTED API
// Content-Type: multipart/form-data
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
            const { PRODUCT_ID, VARIANT_ID } = req.body || {};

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
                    message: "Please upload at least one image using field name images"
                });
            }

            const productId = Number(PRODUCT_ID);
            const variantId = Number(VARIANT_ID);

            const variantExists = await checkVariant(productId, variantId);

            if (!variantExists) {
                return res.status(404).json({
                    status: "FAILURE",
                    message: "Variant does not exist for this product"
                });
            }

            // Upload images to S3
            for (const file of req.files) {
                const uploaded = await uploadImageToS3(
                    file,
                    productId,
                    variantId
                );

                uploadedImages.push(uploaded);
            }

            // Save S3 URLs in database
            connection = await db.getConnection();

            await connection.beginTransaction();
            transactionStarted = true;

            const insertedImages = [];

            for (const image of uploadedImages) {
                const [result] = await connection.query(
                    `INSERT INTO o_product_variant_image
                    (VARIANT_ID, IMAGE_PATH)
                    VALUES (?, ?)`,
                    [variantId, image.url]
                );

                insertedImages.push({
                    VARIANT_IMAGE_ID: result.insertId,
                    VARIANT_ID: variantId,
                    IMAGE_PATH: image.url
                });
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

            // Remove uploaded S3 images if database operation fails
            await deleteUploadedS3Images(uploadedImages);

            console.error("VARIANT IMAGE INSERT ERROR:", error);

            return res.status(400).json({
                status: "FAILURE",
                message: error.sqlMessage || error.message
            });

        } finally {
            if (connection) {
                connection.release();
            }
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
        const { PRODUCT_ID, VARIANT_ID } = req.query;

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

        const variantExists = await checkVariant(productId, variantId);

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
// Content-Type: multipart/form-data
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
                    message: "Valid PRODUCT_ID, VARIANT_ID and VARIANT_IMAGE_ID are required"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    status: "FAILURE",
                    message: "Please upload a replacement image using field name images"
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

            // Upload replacement image first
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

            // Delete old S3 image only after database update succeeds
            let oldS3FileDeleted = false;

            try {
                oldS3FileDeleted = await deleteS3Image(oldImageUrl);
            } catch (error) {
                console.error("OLD IMAGE S3 DELETE ERROR:", error.message);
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
// Content-Type: application/json
// =====================================================

router.delete("/images/delete", authenticateToken, async (req, res) => {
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
                message: "Valid PRODUCT_ID, VARIANT_ID and VARIANT_IMAGE_ID are required"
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

        // Delete database record first
        await db.query(
            `DELETE FROM o_product_variant_image
             WHERE VARIANT_IMAGE_ID = ?
             AND VARIANT_ID = ?`,
            [imageId, variantId]
        );

        // Delete corresponding S3 object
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
});

module.exports = router;
