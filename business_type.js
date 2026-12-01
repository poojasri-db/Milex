
const express = require("express");
const router = express.Router();
const db = require("./db");

// ==========================================
// BUSINESS TYPE INSERT
// POST /api/business-type/insert
// ==========================================

router.post("/insert", async (req, res) => {
    try {
        const {
            BUSINESS_TYPE_NAME,
            CREATED_BY
        } = req.body;

        if (!BUSINESS_TYPE_NAME || !BUSINESS_TYPE_NAME.trim()) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "BUSINESS_TYPE_NAME is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_business_type_insert(?, ?)",
            [
                BUSINESS_TYPE_NAME.trim(),
                CREATED_BY || null
            ]
        );

        return res.status(201).json({
            STATUS: "SUCCESS",
            MESSAGE: "Business type inserted successfully"
        });

    } catch (error) {
        console.error("Business Type INSERT Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// BUSINESS TYPE UPDATE
// PUT /api/business-type/update
// ==========================================

router.put("/update", async (req, res) => {
    try {
        const {
            BUSINESS_TYPE_ID,
            BUSINESS_TYPE_NAME,
            UPDATED_BY
        } = req.body;

        if (!BUSINESS_TYPE_ID || BUSINESS_TYPE_ID <= 0) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Valid BUSINESS_TYPE_ID is required"
            });
        }

        if (!BUSINESS_TYPE_NAME || !BUSINESS_TYPE_NAME.trim()) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "BUSINESS_TYPE_NAME is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_business_type_update(?, ?, ?)",
            [
                BUSINESS_TYPE_ID,
                BUSINESS_TYPE_NAME.trim(),
                UPDATED_BY || null
            ]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Business type updated successfully"
        });

    } catch (error) {
        console.error("Business Type UPDATE Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// BUSINESS TYPE DELETE
// DELETE /api/business-type/delete
// ==========================================

router.delete("/delete", async (req, res) => {
    try {
        const {
            BUSINESS_TYPE_ID
        } = req.body;

        if (!BUSINESS_TYPE_ID || BUSINESS_TYPE_ID <= 0) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Valid BUSINESS_TYPE_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_business_type_delete(?)",
            [BUSINESS_TYPE_ID]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Business type deleted successfully"
        });

    } catch (error) {
        console.error("Business Type DELETE Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// BUSINESS TYPE GET
// GET /api/business-type/get
// PUBLIC API - NO TOKEN REQUIRED
// ==========================================

router.get("/get", async (req, res) => {
    try {
        const {
            BUSINESS_TYPE_ID = "-1"
        } = req.query;

        const businessTypeId = Number(BUSINESS_TYPE_ID);

        if (
            !Number.isSafeInteger(businessTypeId) ||
            (businessTypeId !== -1 && businessTypeId <= 0)
        ) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "BUSINESS_TYPE_ID must be -1 or a positive integer"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_business_type_get(?)",
            [businessTypeId]
        );

        const rows = result[0] || [];

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: rows.length
                ? "Business type details retrieved successfully"
                : "No business types found",
            COUNT: rows.length,
            DATA: rows
        });

    } catch (error) {
        console.error("Business Type GET Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
