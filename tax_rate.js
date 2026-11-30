
const express = require("express");
const router = express.Router();

const db = require("./db");
const authenticateToken = require("./auth_middleware");

// ==========================================
// ROLE VALIDATION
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
// TAX PERCENTAGE VALIDATION
// ==========================================

const validateTaxPercentage = (value) => {
    const percentage = Number(value);

    return (
        value !== undefined &&
        value !== null &&
        String(value).trim() !== "" &&
        Number.isFinite(percentage) &&
        percentage >= 0 &&
        percentage <= 999.99
    );
};

// ==========================================
// GET TAX RATE
// GET /api/tax_rate/get
// Access: ADMIN, SELLER
// ==========================================

router.get("/get", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { TAX_RATE_ID = "-1" } = req.query;
        const taxRateId = Number(TAX_RATE_ID);

        if (
            !Number.isSafeInteger(taxRateId) ||
            (taxRateId !== -1 && taxRateId <= 0)
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "TAX_RATE_ID must be -1 or a positive integer"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_tax_rate_get(?)",
            [taxRateId]
        );

        const rows = result[0] || [];

        return res.status(200).json({
            status: "SUCCESS",
            message: "Tax rate details fetched successfully",
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("GET TAX RATE ERROR:", error);

        return res.status(500).json({
            status: "ERROR",
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// INSERT TAX RATE
// POST /api/tax_rate/insert
// Access: ADMIN, SELLER
// ==========================================

router.post("/insert", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { TAX_PERCENTAGE } = req.body;

        if (!validateTaxPercentage(TAX_PERCENTAGE)) {
            return res.status(400).json({
                status: "FAILED",
                message: "TAX_PERCENTAGE must be between 0 and 999.99"
            });
        }

        const CREATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_tax_rate_insert(?, ?)",
            [Number(TAX_PERCENTAGE), CREATED_BY]
        );

        return res.status(201).json({
            status: "SUCCESS",
            message: "Tax rate inserted successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("INSERT TAX RATE ERROR:", error);

        return res.status(500).json({
            status: "ERROR",
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// UPDATE TAX RATE
// PUT /api/tax_rate/update
// Access: ADMIN, SELLER
// ==========================================

router.put("/update", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { TAX_RATE_ID, TAX_PERCENTAGE } = req.body;

        const taxRateId = Number(TAX_RATE_ID);

        if (
            !Number.isSafeInteger(taxRateId) ||
            taxRateId <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid TAX_RATE_ID is required"
            });
        }

        if (!validateTaxPercentage(TAX_PERCENTAGE)) {
            return res.status(400).json({
                status: "FAILED",
                message: "TAX_PERCENTAGE must be between 0 and 999.99"
            });
        }

        const UPDATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_tax_rate_update(?, ?, ?)",
            [
                taxRateId,
                Number(TAX_PERCENTAGE),
                UPDATED_BY
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Tax rate updated successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("UPDATE TAX RATE ERROR:", error);

        return res.status(500).json({
            status: "ERROR",
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// DELETE TAX RATE
// DELETE /api/tax_rate/delete
// Access: ADMIN, SELLER
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { TAX_RATE_ID } = req.body;

        const taxRateId = Number(TAX_RATE_ID);

        if (
            !Number.isSafeInteger(taxRateId) ||
            taxRateId <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid TAX_RATE_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_tax_rate_delete(?)",
            [taxRateId]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Tax rate deleted successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("DELETE TAX RATE ERROR:", error);

        return res.status(500).json({
            status: "ERROR",
            message: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
