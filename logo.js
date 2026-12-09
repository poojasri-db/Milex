
const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

const multer = require("multer");
const path = require("path");
const crypto = require("crypto");

const {
    S3Client,
    PutObjectCommand,
    DeleteObjectCommand
} = require("@aws-sdk/client-s3");

// ==========================================
// AWS S3 CONFIGURATION
// ==========================================

const s3 = new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
    }
});

const BUCKET = process.env.AWS_S3_BUCKET;

// ==========================================
// MULTER CONFIGURATION
// ==========================================

const storage = multer.memoryStorage();

const upload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {
        const allowed = [
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/svg+xml"
        ];

        if (allowed.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error("Only JPG, PNG, WEBP and SVG images are allowed"));
        }
    }
});

// ==========================================
// COMMON FUNCTIONS
// ==========================================

function extractProcedureRows(result) {
    return Array.isArray(result?.[0])
        ? result[0]
        : [];
}

async function getProcedureRows(procedure, params = []) {
    const [result] = await db.query(
        `CALL ${procedure}(${params.map(() => "?").join(",")})`,
        params
    );

    return extractProcedureRows(result);
}

// ==========================================
// UPLOAD IMAGE TO S3
// ==========================================

async function uploadToS3(file) {

    const extension = path.extname(file.originalname).toLowerCase();

    const fileName = `organization-logo/${crypto.randomUUID()}${extension}`;

    await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: fileName,
        Body: file.buffer,
        ContentType: file.mimetype
    }));

    return `https://${BUCKET}.s3.${process.env.AWS_REGION}.amazonaws.com/${fileName}`;
}

// ==========================================
// DELETE IMAGE FROM S3
// ==========================================

function getS3KeyFromUrl(imageUrl) {

    const parsedUrl = new URL(imageUrl);

    return decodeURIComponent(
        parsedUrl.pathname.substring(1)
    );
}

async function deleteFromS3(imageUrl) {

    if (!imageUrl) return;

    const key = getS3KeyFromUrl(imageUrl);

    await s3.send(new DeleteObjectCommand({
        Bucket: BUCKET,
        Key: key
    }));
}

// ==========================================
// GET USER ID
// ==========================================

function getUserId(req) {
    return req.user?.USER_ID || req.user?.user_id;
}

// ==========================================
// 1. INSERT ORGANIZATION LOGO
// POST /api/organization-logo/insert
// ==========================================

router.post(
    "/insert",
    authenticateToken,
    upload.single("logo"),
    async (req, res) => {

        let uploadedUrl = null;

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

            uploadedUrl = await uploadToS3(req.file);

            const rows = await getProcedureRows(
                "SP_ORGANIZATION_LOGO_INSERT",
                [uploadedUrl, userId]
            );

            res.status(201).json({
                success: true,
                message: "Organization logo inserted successfully",
                data: {
                    ORG_LOGO_ID: rows[0]?.ORG_LOGO_ID,
                    LOGO: uploadedUrl
                }
            });

        } catch (error) {

            if (uploadedUrl) {
                try {
                    await deleteFromS3(uploadedUrl);
                } catch (s3Error) {
                    console.error("S3 cleanup error:", s3Error.message);
                }
            }

            console.error("Organization logo insert error:", error);

            res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 2. GET ORGANIZATION LOGO
// GET /api/organization-logo/get
// GET /api/organization-logo/get?id=1
// GET /api/organization-logo/get?status=1
// GET /api/organization-logo/get?id=1&status=1
// ==========================================

router.get(
    "/get",
    authenticateToken,
    async (req, res) => {

        try {

            const { id, status } = req.query;

            const logoId = id ? Number(id) : null;
            const logoStatus = status !== undefined && status !== ""
                ? Number(status)
                : null;

            if (logoId !== null &&
                (!Number.isInteger(logoId) || logoId <= 0)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            if (logoStatus !== null &&
                ![0, 1].includes(logoStatus)) {
                return res.status(400).json({
                    success: false,
                    message: "Status must be 0 or 1"
                });
            }

            const rows = await getProcedureRows(
                "SP_ORGANIZATION_LOGO_GET",
                [logoId, logoStatus]
            );

            res.status(200).json({
                success: true,
                message: "Organization logo fetched successfully",
                count: rows.length,
                data: rows
            });

        } catch (error) {

            console.error("Organization logo get error:", error);

            res.status(500).json({
                success: false,
                message: error.message
            });
        }
    }
);

// ==========================================
// 3. UPDATE ORGANIZATION LOGO
// PUT /api/organization-logo/update/:id
// ==========================================

router.put(
    "/update/:id",
    authenticateToken,
    upload.single("logo"),
    async (req, res) => {

        let uploadedUrl = null;

        try {

            const userId = getUserId(req);
            const logoId = Number(req.params.id);

            if (!userId) {
                return res.status(401).json({
                    success: false,
                    message: "User ID not found in token"
                });
            }

            if (!Number.isInteger(logoId) || logoId <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "New organization logo is required"
                });
            }

            // Get existing logo
            const existingRows = await getProcedureRows(
                "SP_ORGANIZATION_LOGO_GET",
                [logoId, 1]
            );

            if (!existingRows.length) {
                return res.status(404).json({
                    success: false,
                    message: "Active organization logo not found"
                });
            }

            const oldLogo = existingRows[0].LOGO;

            // Upload new logo
            uploadedUrl = await uploadToS3(req.file);

            // Update database
            await getProcedureRows(
                "SP_ORGANIZATION_LOGO_UPDATE",
                [logoId, uploadedUrl, userId]
            );

            // Delete old logo only after successful DB update
            try {
                await deleteFromS3(oldLogo);
            } catch (s3Error) {
                console.error("Old logo cleanup error:", s3Error.message);
            }

            res.status(200).json({
                success: true,
                message: "Organization logo updated successfully",
                data: {
                    ORG_LOGO_ID: logoId,
                    LOGO: uploadedUrl
                }
            });

        } catch (error) {

            if (uploadedUrl) {
                try {
                    await deleteFromS3(uploadedUrl);
                } catch (s3Error) {
                    console.error("S3 cleanup error:", s3Error.message);
                }
            }

            console.error("Organization logo update error:", error);

            res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// 4. DELETE ORGANIZATION LOGO
// DELETE /api/organization-logo/delete/:id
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

            if (!Number.isInteger(logoId) || logoId <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid organization logo ID"
                });
            }

            await getProcedureRows(
                "SP_ORGANIZATION_LOGO_DELETE",
                [logoId, userId]
            );

            res.status(200).json({
                success: true,
                message: "Organization logo deleted successfully"
            });

        } catch (error) {

            console.error("Organization logo delete error:", error);

            res.status(500).json({
                success: false,
                message: error.sqlMessage || error.message
            });
        }
    }
);

// ==========================================
// MULTER ERROR HANDLER
// ==========================================

router.use((err, req, res, next) => {

    if (err instanceof multer.MulterError) {
        return res.status(400).json({
            success: false,
            message: err.message
        });
    }

    if (err) {
        return res.status(400).json({
            success: false,
            message: err.message
        });
    }

    next();
});

module.exports = router;
