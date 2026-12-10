
const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const path = require("path");
const crypto = require("crypto");

const {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const s3 = require("./s3");

const BUCKET = process.env.AWS_S3_BUCKET || "shiftfills";
const FOLDER = "home-banners";

const ALLOWED_BANNER_TYPES = [
    "hero_slider",
    "promo_card",
    "category"
];

// ==========================================
// MULTER CONFIGURATION
// ==========================================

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
            return cb(new Error(
                "Only JPG, PNG and WEBP images are allowed"
            ));
        }

        cb(null, true);
    }
});

// ==========================================
// S3 HELPERS
// ==========================================

const uploadBannerImage = async (file) => {

    const extension = path.extname(file.originalname).toLowerCase();

    const allowedExtensions = {
        "image/jpeg": [".jpg", ".jpeg"],
        "image/png": [".png"],
        "image/webp": [".webp"]
    };

    if (!allowedExtensions[file.mimetype]?.includes(extension)) {
        throw new Error("Image extension does not match image type");
    }

    const fileName = `banner_${crypto.randomUUID()}${extension}`;
    const imageKey = `${FOLDER}/${fileName}`;

    await s3.send(
        new PutObjectCommand({
            Bucket: BUCKET,
            Key: imageKey,
            Body: file.buffer,
            ContentType: file.mimetype
        })
    );

    return imageKey;
};

const deleteBannerImage = async (imageKey) => {

    if (!imageKey) return;

    await s3.send(
        new DeleteObjectCommand({
            Bucket: BUCKET,
            Key: imageKey
        })
    );
};

const generateImageUrl = async (imageKey) => {

    if (!imageKey) return null;

    return await getSignedUrl(
        s3,
        new GetObjectCommand({
            Bucket: BUCKET,
            Key: imageKey
        }),
        { expiresIn: 3600 }
    );
};

const addImageUrls = async (rows) => {

    return await Promise.all(
        rows.map(async (row) => ({
            ...row,
            BANNER_IMAGE_URL: await generateImageUrl(row.BANNER_IMAGE)
        }))
    );
};

// ==========================================
// GET BANNER BY ID
// ==========================================

const getBannerById = async (bannerId) => {

    const [result] = await db.query(
        "CALL sp_m_home_banner_get(?, -1, 1, 0, '-1')",
        [bannerId]
    );

    return result[0] || [];
};

// ==========================================
// VALIDATE BANNER TYPE
// ==========================================

const validateBannerType = (type) => {

    return ALLOWED_BANNER_TYPES.includes(type);
};

// ==========================================
// 1. INSERT BANNER
// POST /api/home-banner/insert
// ==========================================

router.post(
    "/insert",
    authenticateToken,
    upload.single("image"),
    async (req, res) => {

        let uploadedImage = null;

        try {

            const {
                BANNER_TITLE,
                BANNER_SUBTITLE,
                BANNER_DESCRIPTION,
                BUTTON_TEXT,
                BUTTON_URL,
                DISPLAY_ORDER = 1,
                STATUS = 1,
                BANNER_TYPE = "hero_slider"
            } = req.body;

            const CREATED_BY = req.user.USER_ID || req.user.sub;

            if (!req.file) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Banner image is required"
                });
            }

            if (!validateBannerType(BANNER_TYPE)) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "BANNER_TYPE must be hero_slider, promo_card or category"
                });
            }

            const displayOrder = Number(DISPLAY_ORDER);
            const status = Number(STATUS);

            if (!Number.isSafeInteger(displayOrder) || displayOrder <= 0) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "DISPLAY_ORDER must be a positive integer"
                });
            }

            if (![0, 1].includes(status)) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "STATUS must be 0 or 1"
                });
            }

            uploadedImage = await uploadBannerImage(req.file);

            await db.query(
                `CALL sp_m_home_banner_insert(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    BANNER_TITLE || null,
                    BANNER_SUBTITLE || null,
                    BANNER_DESCRIPTION || null,
                    uploadedImage,
                    BUTTON_TEXT || null,
                    BUTTON_URL || null,
                    displayOrder,
                    status,
                    CREATED_BY,
                    BANNER_TYPE
                ]
            );

            return res.status(201).json({
                STATUS: "SUCCESS",
                MESSAGE: "Home banner inserted successfully",
                DATA: {
                    BANNER_IMAGE: uploadedImage,
                    BANNER_IMAGE_URL: await generateImageUrl(uploadedImage),
                    BANNER_TYPE
                }
            });

        } catch (error) {

            if (uploadedImage) {
                try {
                    await deleteBannerImage(uploadedImage);
                } catch (deleteError) {
                    console.error("S3 Cleanup Error:", deleteError);
                }
            }

            console.error("Home Banner INSERT Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 2. UPDATE BANNER
// PUT /api/home-banner/update
// ==========================================

router.put(
    "/update",
    authenticateToken,
    upload.single("image"),
    async (req, res) => {

        let uploadedImage = null;

        try {

            const {
                BANNER_ID,
                BANNER_TITLE,
                BANNER_SUBTITLE,
                BANNER_DESCRIPTION,
                BUTTON_TEXT,
                BUTTON_URL,
                DISPLAY_ORDER,
                STATUS,
                BANNER_TYPE
            } = req.body;

            const UPDATED_BY = req.user.USER_ID || req.user.sub;
            const bannerId = Number(BANNER_ID);

            if (!Number.isSafeInteger(bannerId) || bannerId <= 0) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Valid BANNER_ID is required"
                });
            }

            const existingRows = await getBannerById(bannerId);

            if (!existingRows.length) {
                return res.status(404).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Banner not found"
                });
            }

            const existingBanner = existingRows[0];

            if (
                BANNER_TYPE !== undefined &&
                BANNER_TYPE !== "" &&
                !validateBannerType(BANNER_TYPE)
            ) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "BANNER_TYPE must be hero_slider, promo_card or category"
                });
            }

            const displayOrder =
                DISPLAY_ORDER === undefined
                    ? Number(existingBanner.DISPLAY_ORDER)
                    : Number(DISPLAY_ORDER);

            const status =
                STATUS === undefined
                    ? Number(existingBanner.STATUS)
                    : Number(STATUS);

            if (!Number.isSafeInteger(displayOrder) || displayOrder <= 0) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "DISPLAY_ORDER must be a positive integer"
                });
            }

            if (![0, 1].includes(status)) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "STATUS must be 0 or 1"
                });
            }

            let bannerImage = existingBanner.BANNER_IMAGE;

            if (req.file) {
                uploadedImage = await uploadBannerImage(req.file);
                bannerImage = uploadedImage;
            }

            await db.query(
                `CALL sp_m_home_banner_update(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    bannerId,
                    BANNER_TITLE ?? existingBanner.BANNER_TITLE,
                    BANNER_SUBTITLE ?? existingBanner.BANNER_SUBTITLE,
                    BANNER_DESCRIPTION ?? existingBanner.BANNER_DESCRIPTION,
                    bannerImage,
                    BUTTON_TEXT ?? existingBanner.BUTTON_TEXT,
                    BUTTON_URL ?? existingBanner.BUTTON_URL,
                    displayOrder,
                    status,
                    UPDATED_BY,
                    BANNER_TYPE || existingBanner.BANNER_TYPE
                ]
            );

            if (uploadedImage && existingBanner.BANNER_IMAGE) {
                try {
                    await deleteBannerImage(existingBanner.BANNER_IMAGE);
                } catch (deleteError) {
                    console.error("Old S3 Image Delete Error:", deleteError);
                }
            }

            return res.status(200).json({
                STATUS: "SUCCESS",
                MESSAGE: "Home banner updated successfully",
                DATA: {
                    BANNER_ID: bannerId,
                    BANNER_IMAGE: bannerImage,
                    BANNER_IMAGE_URL: await generateImageUrl(bannerImage),
                    BANNER_TYPE: BANNER_TYPE || existingBanner.BANNER_TYPE
                }
            });

        } catch (error) {

            if (uploadedImage) {
                try {
                    await deleteBannerImage(uploadedImage);
                } catch (deleteError) {
                    console.error("S3 Cleanup Error:", deleteError);
                }
            }

            console.error("Home Banner UPDATE Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 3. DELETE BANNER
// DELETE /api/home-banner/delete
// ==========================================

router.delete(
    "/delete",
    authenticateToken,
    async (req, res) => {

        try {

            const bannerId = Number(req.body.BANNER_ID);

            if (!Number.isSafeInteger(bannerId) || bannerId <= 0) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Valid BANNER_ID is required"
                });
            }

            const existingRows = await getBannerById(bannerId);

            if (!existingRows.length) {
                return res.status(404).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Banner not found"
                });
            }

            const imageKey = existingRows[0].BANNER_IMAGE;

            await db.query(
                "CALL sp_m_home_banner_delete(?)",
                [bannerId]
            );

            let imageDeleteStatus = "SUCCESS";

            try {
                await deleteBannerImage(imageKey);
            } catch (s3Error) {
                imageDeleteStatus = "FAILED";
                console.error("S3 Delete Error:", s3Error);
            }

            return res.status(200).json({
                STATUS: "SUCCESS",
                MESSAGE: "Home banner deleted successfully",
                IMAGE_DELETE_STATUS: imageDeleteStatus
            });

        } catch (error) {

            console.error("Home Banner DELETE Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 4. GET BANNERS
// GET /api/home-banner/get
// AUTH REQUIRED
// ==========================================

router.get(
    "/get",
    authenticateToken,
    async (req, res) => {

        try {

            const {
                BANNER_ID = "-1",
                STATUS = "-1",
                LIMIT = "10",
                OFFSET = "0",
                BANNER_TYPE = "-1"
            } = req.query;

            const bannerId = Number(BANNER_ID);
            const status = Number(STATUS);
            const limit = Number(LIMIT);
            const offset = Number(OFFSET);

            if (
                !Number.isSafeInteger(bannerId) ||
                (bannerId !== -1 && bannerId <= 0)
            ) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Invalid BANNER_ID"
                });
            }

            if (![0, 1, -1].includes(status)) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "STATUS must be -1, 0 or 1"
                });
            }

            if (
                !Number.isSafeInteger(limit) ||
                limit <= 0 ||
                !Number.isSafeInteger(offset) ||
                offset < 0
            ) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Invalid LIMIT or OFFSET"
                });
            }

            if (
                BANNER_TYPE !== "-1" &&
                !validateBannerType(BANNER_TYPE)
            ) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Invalid BANNER_TYPE"
                });
            }

            const [result] = await db.query(
                "CALL sp_m_home_banner_get(?, ?, ?, ?, ?)",
                [bannerId, status, limit, offset, BANNER_TYPE]
            );

            const rows = result[0] || [];
            const data = await addImageUrls(rows);

            return res.status(200).json({
                STATUS: "SUCCESS",
                MESSAGE: data.length
                    ? "Home banners retrieved successfully"
                    : "No banners found",
                COUNT: data.length,
                DATA: data
            });

        } catch (error) {

            console.error("Home Banner GET Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 5. ACTIVE BANNERS
// GET /api/home-banner/active
// PUBLIC API
// ==========================================

router.get("/active", async (req, res) => {

    try {

        const { BANNER_TYPE = "-1" } = req.query;

        if (
            BANNER_TYPE !== "-1" &&
            !validateBannerType(BANNER_TYPE)
        ) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Invalid BANNER_TYPE"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_home_banner_get(-1, 1, 1000, 0, ?)",
            [BANNER_TYPE]
        );

        const rows = result[0] || [];
        const data = await addImageUrls(rows);

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: data.length
                ? "Active banners retrieved successfully"
                : "No active banners found",
            COUNT: data.length,
            DATA: data
        });

    } catch (error) {

        console.error("Active Banner GET Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// MULTER ERROR HANDLER
// ==========================================

router.use((error, req, res, next) => {

    if (error instanceof multer.MulterError) {
        return res.status(400).json({
            STATUS: "FAILURE",
            MESSAGE: error.code === "LIMIT_FILE_SIZE"
                ? "Image size must not exceed 5 MB"
                : error.message
        });
    }

    if (
        error.message?.includes("Only JPG") ||
        error.message?.includes("Image extension")
    ) {
        return res.status(400).json({
            STATUS: "FAILURE",
            MESSAGE: error.message
        });
    }

    next(error);
});

module.exports = router;
