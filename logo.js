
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

// ==========================================
// EXISTING S3 CONFIGURATION
// ==========================================

const s3 = require("./s3");

const BUCKET = process.env.AWS_S3_BUCKET || "shiftfills";
const REGION = process.env.AWS_REGION || "ap-south-1";

const LOGO_FOLDER = "organization-logo";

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
            return cb(
                new Error("Only JPG, PNG and WEBP images are allowed")
            );
        }

        cb(null, true);
    }
});

// ==========================================
// COMMON FUNCTIONS
// ==========================================

// Extract stored procedure result

function extractProcedureRows(result) {
    return Array.isArray(result?.[0])
        ? result[0]
        : [];
}

// Execute stored procedure

async function getProcedureRows(procedure, params = []) {

    const [result] = await db.query(
        `CALL ${procedure}(${params.map(() => "?").join(",")})`,
        params
    );

    return extractProcedureRows(result);
}

// Get authenticated user ID

function getUserId(req) {
    return req.user?.USER_ID || req.user?.user_id;
}

// Validate ID

function validateId(id) {
    return Number.isInteger(Number(id)) && Number(id) > 0;
}

// ==========================================
// UPLOAD LOGO TO S3
// ==========================================

async function uploadLogoToS3(file) {

    const extension = path.extname(file.originalname).toLowerCase();

    const fileName = `${crypto.randomUUID()}${extension}`;

    const imageKey = `${LOGO_FOLDER}/${fileName}`;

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
// GENERATE SIGNED IMAGE URL
// ==========================================

async function generateLogoUrl(imageKey) {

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
// DELETE LOGO FROM S3
// ==========================================

async function deleteLogoFromS3(imageKey) {

    if (!imageKey) {
        return;
    }

    await s3.send(
        new DeleteObjectCommand({
            Bucket: BUCKET,
            Key: imageKey
        })
    );
}

// ==========================================
// 1. INSERT ORGANIZATION LOGO
// POST /api/logo/insert
// ==========================================

router.post(
    "/insert",
    authenticateToken,
    upload.single("logo"),
    async (req, res) => {

        let uploadedKey = null;

        try {

            const userId = getUserId(req);

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: "User ID not found in token"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Organization logo is required"
                });
            }

            // Upload to S3

            uploadedKey = await uploadLogoToS3(req.file);

            // Insert into database

            const rows = await getProcedureRows(
                "SP_ORGANIZATION_LOGO_INSERT",
                [
                    uploadedKey,
                    userId
                ]
            );

            const imageUrl = await generateLogoUrl(uploadedKey);

            return res.status(201).json({
                success: true,
                message: "Organization logo inserted successfully",
                data: {
                    ORG_LOGO_ID: rows[0]?.ORG_LOGO_ID,
                    LOGO: uploadedKey,
                    LOGO_URL: imageUrl
                }
            });

        } catch (error) {

            // Remove uploaded S3 file if database insertion fails

            if (uploadedKey) {
                try {
                    await deleteLogoFromS3(uploadedKey);
                } catch (s3Error) {
                    console.error("S3 cleanup error:", s3Error.message);
                }
            }

            console.error("Organization logo insert error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 2. GET ORGANIZATION LOGO
// GET /api/logo/get
// GET /api/logo/get?id=1
// GET /api/logo/get?status=1
// GET /api/logo/get?id=1&status=1
// ==========================================


router.get(
    "/get",
    authenticateToken,
    async (req, res) => {

        try {

            const { id, status } = req.query;

            // Default -1 means ALL

            const logoId = id !== undefined && id !== ""
                ? Number(id)
                : -1;

            const logoStatus = status !== undefined && status !== ""
                ? Number(status)
                : -1;

            // Validate ID (-1 means ALL)

            if (
                !Number.isInteger(logoId) ||
                (logoId !== -1 && logoId <= 0)
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            // Validate STATUS (-1 = ALL, 0 = INACTIVE, 1 = ACTIVE)

            if (![ -1, 0, 1 ].includes(logoStatus)) {
                return res.status(400).json({
                    success: false,
                    message: "Status must be -1, 0 or 1"
                });
            }

            // Execute GET procedure

            const rows = await getProcedureRows(
                "sp_organization_logo_get",
                [
                    logoId,
                    logoStatus
                ]
            );

            // Generate signed S3 URLs

            const data = await Promise.all(
                rows.map(async (item) => {

                    const imageUrl = await generateLogoUrl(item.LOGO);

                    return {
                        ...item,
                        LOGO_URL: imageUrl
                    };
                })
            );

            return res.status(200).json({
                success: true,
                message: "Organization logo fetched successfully",
                count: data.length,
                data: data
            });

        } catch (error) {

            console.error("Organization logo get error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 3. UPDATE ORGANIZATION LOGO
// PUT /api/logo/update/:id
// ==========================================
router.put(
    "/update/:id",
    authenticateToken,
    upload.single("logo"),
    async (req, res) => {

        let uploadedKey = null;

        try {
            const userId = getUserId(req);
            const logoId = Number(req.params.id);
            const status = req.body.status !== undefined
                ? Number(req.body.status)
                : 1;

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: "User ID not found in token"
                });
            }

            if (!validateId(logoId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            if (![0, 1].includes(status)) {
                return res.status(400).json({
                    success: false,
                    message: "Status must be 0 or 1"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "New organization logo is required"
                });
            }

            // Get existing active logo
            const existingRows = await getProcedureRows(
                "SP_ORGANIZATION_LOGO_GET",
                [logoId, -1]
            );

            if (existingRows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: "Active organization logo not found"
                });
            }

            const oldLogoKey = existingRows[0].LOGO;

            // Upload new logo to S3
            uploadedKey = await uploadLogoToS3(req.file);

            // Update database with logo and status
            await getProcedureRows(
                "SP_ORGANIZATION_LOGO_UPDATE",
                [
                    logoId,
                    uploadedKey,
                    userId,
                    status
                ]
            );

            // Delete old image after successful database update
            try {
                await deleteLogoFromS3(oldLogoKey);
            } catch (s3Error) {
                console.error(
                    "Old organization logo deletion error:",
                    s3Error.message
                );
            }

            const imageUrl = await generateLogoUrl(uploadedKey);

            return res.status(200).json({
                success: true,
                message: "Organization logo updated successfully",
                data: {
                    ORG_LOGO_ID: logoId,
                    LOGO: uploadedKey,
                    LOGO_URL: imageUrl,
                    STATUS: status
                }
            });

        } catch (error) {

            // Cleanup newly uploaded image if update fails
            if (uploadedKey) {
                try {
                    await deleteLogoFromS3(uploadedKey);
                } catch (s3Error) {
                    console.error(
                        "S3 cleanup error:",
                        s3Error.message
                    );
                }
            }

            console.error("Organization logo update error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 4. DELETE ORGANIZATION LOGO
// DELETE /api/logo/delete/:id
// SOFT DELETE
// ==========================================

router.delete(
    "/delete/:id",
    authenticateToken,
    async (req, res) => {

        try {

            const userId = getUserId(req);
            const logoId = Number(req.params.id);

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: "User ID not found in token"
                });
            }

            if (!validateId(logoId)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            // Execute soft delete procedure

            await getProcedureRows(
                "SP_ORGANIZATION_LOGO_DELETE",
                [
                    logoId,
                    userId
                ]
            );

            return res.status(200).json({
                success: true,
                message: "Organization logo deleted successfully"
            });

        } catch (error) {

            console.error("Organization logo delete error:", error);

            return res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// MULTER ERROR HANDLER
// ==========================================

router.use((error, req, res, next) => {

    console.error("Organization logo upload error:", error);

    return res.status(400).json({
        success: false,
        message: error.message || "Invalid logo upload"
    });
});

module.exports = router;
