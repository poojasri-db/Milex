
const express = require("express");
const db = require("./db");
const authenticateToken = require("./auth_middleware");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const router = express.Router();

// =====================================
// MULTER CONFIGURATION
// =====================================

const uploadPath = path.join(__dirname, "uploads", "support");

if (!fs.existsSync(uploadPath)) {
    fs.mkdirSync(uploadPath, { recursive: true });
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadPath);
    },

    filename: function (req, file, cb) {
        const uniqueName =
            Date.now() + "-" +
            Math.round(Math.random() * 1E9) +
            path.extname(file.originalname);

        cb(null, uniqueName);
    }
});

const upload = multer({
    storage: storage,
    limits: {
        fileSize: 5 * 1024 * 1024
    },
    fileFilter: function (req, file, cb) {

        const allowedExtensions =
            /\.(jpg|jpeg|png|pdf|doc|docx)$/i;

        const ext = path.extname(file.originalname);

        if (allowedExtensions.test(ext)) {
            cb(null, true);
        } else {
            cb(new Error("Only JPG, PNG, PDF and DOC files are allowed"));
        }
    }
});

// =====================================
// COMMON HELPERS
// =====================================

function getUserId(req) {
    return Number(req.user.USER_ID || req.user.sub);
}

function getUserType(req) {
    return String(req.user.USER_TYPE || "")
        .trim()
        .toUpperCase();
}

function isAdmin(req) {
    return getUserType(req) === "ADMIN";
}

// =====================================
// 1. INSERT SUPPORT TICKET
// CUSTOMER / SELLER
// =====================================

router.post(
    "/",
    authenticateToken,
    upload.single("ATTACHMENT"),
    async (req, res) => {

        try {

            const userId = getUserId(req);
            const userType = getUserType(req);

            if (!userId || !["CUSTOMER", "SELLER"].includes(userType)) {
                return res.status(403).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Only customers and sellers can submit tickets"
                });
            }

            const {
                CATEGORY_ID,
                ORDER_NUMBER,
                SUBJECT,
                DESCRIPTION
            } = req.body;

            if (!CATEGORY_ID || !SUBJECT || !DESCRIPTION) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Category, subject and description are required"
                });
            }

            const attachment = req.file
                ? "uploads/support/" + req.file.filename
                : null;

            const [result] = await db.query(
                "CALL sp_m_support_insert(?, ?, ?, ?, ?, ?, ?)",
                [
                    userId,
                    CATEGORY_ID,
                    ORDER_NUMBER || null,
                    SUBJECT,
                    DESCRIPTION,
                    attachment,
                    userId
                ]
            );

            return res.status(200).json(
                result[0][0]
            );

        } catch (error) {

            if (req.file) {
                fs.unlink(req.file.path, () => {});
            }

            console.error("Support Insert Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// =====================================
// 2. GET SUPPORT TICKETS
// CUSTOMER / SELLER / ADMIN
// =====================================

router.get(
    "/",
    authenticateToken,
    async (req, res) => {

        try {

            const userId = getUserId(req);
            const userType = getUserType(req);

            if (!userId) {
                return res.status(401).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Invalid user"
                });
            }

            if (!["ADMIN", "CUSTOMER", "SELLER"].includes(userType)) {
                return res.status(403).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Access denied"
                });
            }

            // Admin can see all tickets.
            // Customer / Seller can see only their tickets.

            const filterUserId = isAdmin(req)
                ? (
                    req.query.USER_ID &&
                    Number(req.query.USER_ID) > 0
                        ? Number(req.query.USER_ID)
                        : -1
                  )
                : userId;

            const {
                SUPPORT_ID,
                CATEGORY_ID,
                ORDER_NUMBER,
                TICKET_STATUS,
                LIMIT,
                OFFSET
            } = req.query;

            const [result] = await db.query(
                "CALL sp_m_support_get(?, ?, ?, ?, ?, ?, ?)",
                [
                    filterUserId,
                    SUPPORT_ID || -1,
                    CATEGORY_ID || -1,
                    ORDER_NUMBER || "-1",
                    TICKET_STATUS || "-1",
                    LIMIT || 10,
                    OFFSET || 0
                ]
            );

            const data = result[0] || [];

            return res.status(200).json({
                STATUS: "SUCCESS",
                MESSAGE: "Support tickets retrieved successfully",
                COUNT: data.length,
                DATA: data
            });

        } catch (error) {

            console.error("Support GET Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

// =====================================
// 3. UPDATE SUPPORT TICKET STATUS
// ADMIN ONLY
// =====================================

router.put(
    "/status",
    authenticateToken,
    async (req, res) => {

        try {

            if (!isAdmin(req)) {
                return res.status(403).json({
                    STATUS: "FAILURE",
                    MESSAGE: "Only admin can update ticket status"
                });
            }

            const updatedBy = getUserId(req);

            const {
                SUPPORT_ID,
                TICKET_STATUS
            } = req.body;

            if (!SUPPORT_ID || !TICKET_STATUS) {
                return res.status(400).json({
                    STATUS: "FAILURE",
                    MESSAGE: "SUPPORT_ID and TICKET_STATUS are required"
                });
            }

            const [result] = await db.query(
                "CALL sp_m_support_update(?, ?, ?)",
                [
                    SUPPORT_ID,
                    TICKET_STATUS,
                    updatedBy
                ]
            );

            return res.status(200).json({
                STATUS: "SUCCESS",
                MESSAGE: "Support ticket status updated successfully"
            });

        } catch (error) {

            console.error("Support Update Error:", error);

            return res.status(500).json({
                STATUS: "FAILURE",
                MESSAGE: error.sqlMessage || error.message
            });
        }
    }
);

module.exports = router;
