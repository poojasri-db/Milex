
const express = require("express");
const router = express.Router();
const db = require("./db");

// ==========================================
// GET BANK ACCOUNT TYPES
// GET /api/bank-account-type/get/:id
// No Authentication Required
// Use -1 to get all records
// ==========================================

router.get("/get/:id", async (req, res) => {
    try {
        const ACCOUNT_TYPE_ID = Number(req.params.id);

        if (
            !Number.isSafeInteger(ACCOUNT_TYPE_ID) ||
            ACCOUNT_TYPE_ID < -1 ||
            ACCOUNT_TYPE_ID === 0
        ) {
            return res.status(400).json({
                STATUS: "ERROR",
                MESSAGE: "Provide a valid ACCOUNT_TYPE_ID or use -1 for all records"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_bank_account_type_get(?)",
            [String(ACCOUNT_TYPE_ID)]
        );

        const rows = result?.[0] || [];

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: rows.length
                ? "Bank account types retrieved successfully"
                : "No bank account types found",
            DATA: rows
        });

    } catch (error) {
        console.error("Bank account type get error:", error);

        return res.status(500).json({
            STATUS: "ERROR",
            MESSAGE: "Failed to get bank account types",
            ERROR: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// INSERT BANK ACCOUNT TYPE
// POST /api/bank-account-type/insert
// ==========================================

router.post("/insert", async (req, res) => {
    try {
        const { ACCOUNT_TYPE, CREATED_BY } = req.body;

        if (!ACCOUNT_TYPE || !ACCOUNT_TYPE.trim()) {
            return res.status(400).json({
                STATUS: "ERROR",
                MESSAGE: "ACCOUNT_TYPE is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_bank_account_type_insert(?, ?)",
            [
                ACCOUNT_TYPE.trim(),
                CREATED_BY || null
            ]
        );

        return res.status(201).json({
            STATUS: "SUCCESS",
            MESSAGE: "Bank account type inserted successfully",
            DATA: result?.[0] || []
        });

    } catch (error) {
        console.error("Bank account type insert error:", error);

        return res.status(500).json({
            STATUS: "ERROR",
            MESSAGE: error.sqlMessage || "Failed to insert bank account type"
        });
    }
});


// ==========================================
// UPDATE BANK ACCOUNT TYPE
// PUT /api/bank-account-type/update
// ==========================================

router.put("/update", async (req, res) => {
    try {
        const {
            ACCOUNT_TYPE_ID,
            ACCOUNT_TYPE,
            UPDATED_BY
        } = req.body;

        if (!ACCOUNT_TYPE_ID || !ACCOUNT_TYPE || !ACCOUNT_TYPE.trim()) {
            return res.status(400).json({
                STATUS: "ERROR",
                MESSAGE: "ACCOUNT_TYPE_ID and ACCOUNT_TYPE are required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_bank_account_type_update(?, ?, ?)",
            [
                ACCOUNT_TYPE_ID,
                ACCOUNT_TYPE.trim(),
                UPDATED_BY || null
            ]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Bank account type updated successfully",
            DATA: result?.[0] || []
        });

    } catch (error) {
        console.error("Bank account type update error:", error);

        return res.status(500).json({
            STATUS: "ERROR",
            MESSAGE: error.sqlMessage || "Failed to update bank account type"
        });
    }
});


// ==========================================
// DELETE BANK ACCOUNT TYPE
// DELETE /api/bank-account-type/delete
// ==========================================

router.delete("/delete", async (req, res) => {
    try {
        const { ACCOUNT_TYPE_ID } = req.body;

        if (
            !Number.isSafeInteger(Number(ACCOUNT_TYPE_ID)) ||
            Number(ACCOUNT_TYPE_ID) <= 0
        ) {
            return res.status(400).json({
                STATUS: "ERROR",
                MESSAGE: "Valid ACCOUNT_TYPE_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_bank_account_type_delete(?)",
            [ACCOUNT_TYPE_ID]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Bank account type deleted successfully",
            DATA: result?.[0] || []
        });

    } catch (error) {
        console.error("Bank account type delete error:", error);

        return res.status(500).json({
            STATUS: "ERROR",
            MESSAGE: error.sqlMessage || "Failed to delete bank account type"
        });
    }
});

module.exports = router;
