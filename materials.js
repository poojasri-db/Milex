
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
// GET MATERIALS
// GET /api/materials/get
// ADMIN + SELLER
// ==========================================

router.get("/get", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { MATERIAL_ID = "-1" } = req.query;
        const materialId = Number(MATERIAL_ID);

        if (
            !Number.isSafeInteger(materialId) ||
            (materialId !== -1 && materialId <= 0)
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "MATERIAL_ID must be -1 or a positive integer"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_materials_get(?)",
            [materialId]
        );

        const rows = result[0] || [];

        return res.status(200).json({
            status: "SUCCESS",
            message: rows.length
                ? "Materials fetched successfully"
                : "No materials found",
            count: rows.length,
            data: rows
        });

    } catch (error) {
        console.error("GET MATERIALS API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// INSERT MATERIAL
// POST /api/materials/insert
// ADMIN + SELLER
// ==========================================

router.post("/insert", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { MATERIAL_NAME } = req.body;

        if (
            typeof MATERIAL_NAME !== "string" ||
            !MATERIAL_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "MATERIAL_NAME is required"
            });
        }

        if (MATERIAL_NAME.trim().length > 100) {
            return res.status(400).json({
                status: "FAILED",
                message: "MATERIAL_NAME cannot exceed 100 characters"
            });
        }

        const CREATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_materials_insert(?, ?)",
            [
                MATERIAL_NAME.trim(),
                CREATED_BY
            ]
        );

        return res.status(201).json({
            status: "SUCCESS",
            message: "Material inserted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("INSERT MATERIAL API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// UPDATE MATERIAL
// PUT /api/materials/update
// ADMIN + SELLER
// ==========================================

router.put("/update", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { MATERIAL_ID, MATERIAL_NAME } = req.body;

        if (
            !Number.isSafeInteger(Number(MATERIAL_ID)) ||
            Number(MATERIAL_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid MATERIAL_ID is required"
            });
        }

        if (
            typeof MATERIAL_NAME !== "string" ||
            !MATERIAL_NAME.trim()
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "MATERIAL_NAME is required"
            });
        }

        if (MATERIAL_NAME.trim().length > 100) {
            return res.status(400).json({
                status: "FAILED",
                message: "MATERIAL_NAME cannot exceed 100 characters"
            });
        }

        const UPDATED_BY = req.user.USER_ID || req.user.sub;

        const [result] = await db.query(
            "CALL sp_m_materials_update(?, ?, ?)",
            [
                Number(MATERIAL_ID),
                MATERIAL_NAME.trim(),
                UPDATED_BY
            ]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Material updated successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("UPDATE MATERIAL API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// DELETE MATERIAL
// DELETE /api/materials/delete
// ADMIN + SELLER
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        if (!validateRole(req, res)) return;

        const { MATERIAL_ID } = req.body;

        if (
            !Number.isSafeInteger(Number(MATERIAL_ID)) ||
            Number(MATERIAL_ID) <= 0
        ) {
            return res.status(400).json({
                status: "FAILED",
                message: "Valid MATERIAL_ID is required"
            });
        }

        const [result] = await db.query(
            "CALL sp_m_materials_delete(?)",
            [Number(MATERIAL_ID)]
        );

        return res.status(200).json({
            status: "SUCCESS",
            message: "Material deleted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("DELETE MATERIAL API ERROR:", error);

        return res.status(500).json({
            status: "FAILED",
            message: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
