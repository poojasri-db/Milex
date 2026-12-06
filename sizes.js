
const express = require("express");
const router = express.Router();

const db = require("./db");

// ==========================================
// GET SIZES
// GET /api/sizes/get
// ==========================================

router.get("/get", async (req, res) => {
    try {
        const { SIZE_ID = "-1" } = req.query;
        const sizeId = Number(SIZE_ID);

        if (
            !Number.isSafeInteger(sizeId) ||
            (sizeId !== -1 && sizeId <= 0)
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "SIZE_ID must be -1 or a positive integer"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_sizes_get(?)",
            [sizeId]
        );

        const rows = result[0] || [];

        return res.status(200).json({
            status: "SUCCESS",
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("GET SIZES API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || "Internal server error"
        });
    }
});


// ==========================================
// INSERT SIZE
// POST /api/sizes/insert
// ==========================================

router.post("/insert", async (req, res) => {
    try {
        const { SIZE_NAME } = req.body;

        if (
            typeof SIZE_NAME !== "string" ||
            !SIZE_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "SIZE_NAME is required"
            });
        }

        if (SIZE_NAME.trim().length > 50) {
            return res.status(400).json({
                status: "FAILED",
                message: "SIZE_NAME cannot exceed 50 characters"
            });
        }

        const CREATED_BY = null;

        const [result] = await db.query(
            "CALL sp_m_sizes_insert(?, ?)",
            [
                SIZE_NAME.trim(),
                CREATED_BY
            ]
        );

        return res.status(201).json({
            status: "SUCCESS",
            message: "Size inserted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("INSERT SIZE API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || "Failed to insert size"
        });
    }
});


// ==========================================
// UPDATE SIZE
// PUT /api/sizes/update
// ==========================================

router.put("/update", async (req, res) => {
    try {
        const { SIZE_ID, SIZE_NAME } = req.body;

        if (
            !Number.isSafeInteger(Number(SIZE_ID)) ||
            Number(SIZE_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid SIZE_ID is required"
            });
        }

        if (
            typeof SIZE_NAME !== "string" ||
            !SIZE_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "SIZE_NAME is required"
            });
        }

        if (SIZE_NAME.trim().length > 50) {
            return res.status(400).json({
                status: "FAILED",
                message: "SIZE_NAME cannot exceed 50 characters"
            });
        }

        const UPDATED_BY = null;

        const [result] = await db.query(
            "CALL sp_m_sizes_update(?, ?, ?)",
            [
                Number(SIZE_ID),
                SIZE_NAME.trim(),
                UPDATED_BY
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Size updated successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("UPDATE SIZE API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || "Failed to update size"
        });
    }
});


// ==========================================
// DELETE SIZE
// DELETE /api/sizes/delete
// ==========================================

router.delete("/delete", async (req, res) => {
    try {
        const { SIZE_ID } = req.body;

        if (
            !Number.isSafeInteger(Number(SIZE_ID)) ||
            Number(SIZE_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid SIZE_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_sizes_delete(?)",
            [Number(SIZE_ID)]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Size deleted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("DELETE SIZE API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || "Failed to delete size"
        });
    }
});

module.exports = router;
