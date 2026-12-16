
const express = require("express");
const multer = require("multer");
const path = require("path");

const {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
    ListObjectsV2Command,
    HeadObjectCommand
} = require("@aws-sdk/client-s3");

const {
    getSignedUrl
} = require("@aws-sdk/s3-request-presigner");

const s3 = require("./s3");

const router = express.Router();

const BUCKET = process.env.AWS_S3_BUCKET || "shiftfills";

// ============================================
// ALLOWED FILE TYPES
// ============================================

const allowedMimeTypes = {
    "image/jpeg": [".jpg", ".jpeg"],
    "image/png": [".png"],
    "image/webp": [".webp"],
    "application/pdf": [".pdf"]
};

const allowedExtensions = /\.(jpg|jpeg|png|webp|pdf)$/i;

// ============================================
// MULTER UPLOAD CONFIGURATION
// ============================================

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024
    },
    fileFilter: (req, file, cb) => {

        if (!allowedMimeTypes[file.mimetype]) {
            return cb(
                new Error("Only JPG, JPEG, PNG, WEBP and PDF files are allowed")
            );
        }

        cb(null, true);
    }
});

// ============================================
// COMMON VALIDATION
// ============================================

function validateFolderName(folderName) {
    return (
        typeof folderName === "string" &&
        folderName.length <= 100 &&
        /^[a-zA-Z0-9_-]+$/.test(folderName)
    );
}

function validateFileName(fileName) {
    return (
        typeof fileName === "string" &&
        fileName.length <= 255 &&
        fileName !== "." &&
        fileName !== ".." &&
        /^[a-zA-Z0-9._-]+$/.test(fileName) &&
        allowedExtensions.test(fileName)
    );
}

// ============================================
// 1. UPLOAD IMAGE / DOCUMENT
// POST /api/s3/upload
// ============================================

router.post("/upload", upload.single("image"), async (req, res) => {

    try {

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "Please select an image or PDF document"
            });
        }

        const folderName = (req.body.folderName || "images").trim();

        if (!validateFolderName(folderName)) {
            return res.status(400).json({
                success: false,
                message: "Invalid folder name"
            });
        }

        let fileName = req.body.fileName && req.body.fileName.trim() !== ""
            ? req.body.fileName.trim()
            : path.basename(req.file.originalname);

        fileName = path.basename(fileName);

        if (!path.extname(fileName)) {
            fileName += path.extname(req.file.originalname);
        }

        if (!validateFileName(fileName)) {
            return res.status(400).json({
                success: false,
                message: "Invalid filename. Only JPG, JPEG, PNG, WEBP and PDF files are allowed."
            });
        }

        // Validate extension against MIME type

        const extension = path.extname(fileName).toLowerCase();

        if (!allowedMimeTypes[req.file.mimetype].includes(extension)) {
            return res.status(400).json({
                success: false,
                message: "Filename extension does not match uploaded file type."
            });
        }

        const fileKey = `${folderName}/${fileName}`;

        // Check whether file already exists

        let fileExists = false;

        try {

            await s3.send(new HeadObjectCommand({
                Bucket: BUCKET,
                Key: fileKey
            }));

            fileExists = true;

        } catch (error) {

            if (
                error.name !== "NotFound" &&
                error.$metadata?.httpStatusCode !== 404
            ) {
                throw error;
            }
        }

        if (fileExists) {
            return res.status(409).json({
                success: false,
                message: "File already exists. Please use another filename.",
                fileKey: fileKey
            });
        }

        // Upload to S3

        await s3.send(new PutObjectCommand({
            Bucket: BUCKET,
            Key: fileKey,
            Body: req.file.buffer,
            ContentType: req.file.mimetype
        }));

        return res.status(201).json({
            success: true,
            message: "File uploaded successfully",
            bucket: BUCKET,
            folderName: folderName,
            originalFileName: req.file.originalname,
            fileName: fileName,
            fileType: req.file.mimetype,
            fileKey: fileKey
        });

    } catch (error) {

        console.error("S3 Upload Error:", error);

        return res.status(500).json({
            success: false,
            message: "File upload failed",
            error: error.name
        });
    }
});

// ============================================
// 2. GET IMAGE / DOCUMENT URL
// GET /api/s3/images/:folderName/:fileName
// ============================================

router.get("/images/:folderName/:fileName", async (req, res) => {

    try {

        const { folderName, fileName } = req.params;

        if (
            !validateFolderName(folderName) ||
            !validateFileName(fileName)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid folder name or filename"
            });
        }

        const key = `${folderName}/${fileName}`;

        const command = new GetObjectCommand({
            Bucket: BUCKET,
            Key: key
        });

        const fileUrl = await getSignedUrl(s3, command, {
            expiresIn: 3600
        });

        return res.json({
            success: true,
            folderName: folderName,
            fileName: fileName,
            fileKey: key,
            fileUrl: fileUrl,
            expiresIn: 3600
        });

    } catch (error) {

        console.error("S3 Get File Error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to generate file URL",
            error: error.name
        });
    }
});

// ============================================
// 3. LIST IMAGES / DOCUMENTS
// GET /api/s3/images?folderName=products
// ============================================

router.get("/images", async (req, res) => {

    try {

        const folderName = (req.query.folderName || "images").trim();

        if (!validateFolderName(folderName)) {
            return res.status(400).json({
                success: false,
                message: "Invalid folder name"
            });
        }

        const limit = Math.min(
            Math.max(parseInt(req.query.limit) || 100, 1),
            1000
        );

        const continuationToken = req.query.continuationToken || undefined;

        const result = await s3.send(new ListObjectsV2Command({
            Bucket: BUCKET,
            Prefix: `${folderName}/`,
            MaxKeys: limit,
            ContinuationToken: continuationToken
        }));

        const files = (result.Contents || []).map(item => ({
            fileKey: item.Key,
            fileName: item.Key.split("/").pop(),
            fileType: path.extname(item.Key).toLowerCase(),
            size: item.Size,
            lastModified: item.LastModified
        }));

        return res.json({
            success: true,
            folderName: folderName,
            count: files.length,
            files: files,
            nextContinuationToken: result.NextContinuationToken || null
        });

    } catch (error) {

        console.error("S3 List Error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to list files",
            error: error.name
        });
    }
});

// ============================================
// 4. DELETE IMAGE / DOCUMENT
// DELETE /api/s3/images/:folderName/:fileName
// ============================================

router.delete("/images/:folderName/:fileName", async (req, res) => {

    try {

        const { folderName, fileName } = req.params;

        if (
            !validateFolderName(folderName) ||
            !validateFileName(fileName)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid folder name or filename"
            });
        }

        const key = `${folderName}/${fileName}`;

        await s3.send(new DeleteObjectCommand({
            Bucket: BUCKET,
            Key: key
        }));

        return res.json({
            success: true,
            message: "File delete request completed",
            fileKey: key
        });

    } catch (error) {

        console.error("S3 Delete Error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to delete file",
            error: error.name
        });
    }
});

// ============================================
// UPLOAD ERROR HANDLER
// ============================================

router.use((error, req, res, next) => {

    console.error("S3 Validation Error:", error);

    return res.status(400).json({
        success: false,
        message: error.message || "Invalid upload request"
    });
});

module.exports = router;
