
const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

// ==========================================
// ROLE VALIDATION
// ADMIN + SELLER
// ==========================================

const validateRole = (req, res) => {
    const userType = String(req.user.USER_TYPE || "")
        .trim()
        .toUpperCase();

    if (!["ADMIN", "SELLER"].includes(userType)) {
        res.status(403).json({
            status: "FAILED",
            message: "Access denied. Admin or Seller only."
        });
        return false;
    }

    return true;
};


// ==========================================
// GET COLOURS
// GET /api/colours/get
// ADMIN + SELLER
// ==========================================

router.get("/get", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { COLOUR_ID = "-1" } = req.query;

        const colourId = Number(COLOUR_ID);

        if (
            !Number.isSafeInteger(colourId) ||
            (colourId !== -1 && colourId <= 0)
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "COLOUR_ID must be -1 or a positive integer"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_colours_get(?)",
            [colourId]
        );

        const rows = result[0] || [];

        return res.status(200).json({
            status: "SUCCESS",
            message: rows.length
                ? "Colours fetched successfully"
                : "No colours found",
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("GET COLOURS API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// INSERT COLOUR
// POST /api/colours/insert
// ADMIN + SELLER
// ==========================================

router.post("/insert", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { COLOUR_NAME } = req.body;

        if (
            typeof COLOUR_NAME !== "string" ||
            !COLOUR_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "COLOUR_NAME is required"
            });
        }

        if (COLOUR_NAME.trim().length > 100) {
            return res.status(400).json({
                status: "FAILED",
                message: "COLOUR_NAME cannot exceed 100 characters"
            });
        }

        const CREATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_colours_insert(?, ?)",
            [
                COLOUR_NAME.trim(),
                CREATED_BY
            ]
        );

        return res.status(201).json({
            status: "SUCCESS",
            message: "Colour inserted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("INSERT COLOUR API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// UPDATE COLOUR
// PUT /api/colours/update
// ADMIN + SELLER
// ==========================================

router.put("/update", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { COLOUR_ID, COLOUR_NAME } = req.body;

        if (
            !Number.isSafeInteger(Number(COLOUR_ID)) ||
            Number(COLOUR_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid COLOUR_ID is required"
            });
        }

        if (
            typeof COLOUR_NAME !== "string" ||
            !COLOUR_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "COLOUR_NAME is required"
            });
        }

        if (COLOUR_NAME.trim().length > 100) {
            return res.status(400).json({
                status: "FAILED",
                message: "COLOUR_NAME cannot exceed 100 characters"
            });
        }

        const UPDATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_colours_update(?, ?, ?)",
            [
                Number(COLOUR_ID),
                COLOUR_NAME.trim(),
                UPDATED_BY
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Colour updated successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("UPDATE COLOUR API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// DELETE COLOUR
// DELETE /api/colours/delete
// ADMIN + SELLER
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { COLOUR_ID } = req.body;

        if (
            !Number.isSafeInteger(Number(COLOUR_ID)) ||
            Number(COLOUR_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid COLOUR_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_colours_delete(?)",
            [Number(COLOUR_ID)]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Colour deleted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("DELETE COLOUR API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
