
const express = require("express");
const router = express.Router();
const db = require("./db");
const bcrypt = require("bcrypt");
const authenticateToken = require("./auth_middleware");

// --------------------------------------------------
// STAMPMITRA CONFIGURATION
// --------------------------------------------------

const STAMPMITRA_URL =
    "https://api-b2b.stampmitra.in/v1/verify/gstin";

const INDIA_COUNTRY_ID = 1;

// --------------------------------------------------
// HELPER: CHECK ADMIN
// --------------------------------------------------

const isAdmin = (req) => {
    return String(req.user?.USER_TYPE || "").toUpperCase() === "ADMIN";
};

// --------------------------------------------------
// HELPER: CHECK SELLER
// --------------------------------------------------

const isSeller = (req) => {
    return String(req.user?.USER_TYPE || "").toUpperCase() === "SELLER";
};

// --------------------------------------------------
// HELPER: GET SELLER ID USING LOGGED-IN USER ID
// --------------------------------------------------

const getSellerIdByUserId = async (userId) => {
    const [rows] = await db.query(
        `SELECT SELLER_ID
         FROM m_seller_onboarding
         WHERE USER_ID = ?
         LIMIT 1`,
        [userId]
    );

    return rows.length ? rows[0].SELLER_ID : null;
};

// --------------------------------------------------
// HELPER: VALIDATE GSTIN FORMAT
// --------------------------------------------------

const validateGSTIN = (gstin) => {
    const value = String(gstin || "").trim().toUpperCase();

    const pattern =
        /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

    if (!pattern.test(value)) {
        return {
            valid: false,
            message: "Invalid GST Number format"
        };
    }

    return {
        valid: true,
        GSTIN: value
    };
};

// --------------------------------------------------
// HELPER: VALIDATE BUSINESS TYPE ID
// --------------------------------------------------

const getBusinessTypeId = async (businessType) => {
    const businessTypeId = Number(businessType);

    if (!Number.isInteger(businessTypeId) || businessTypeId <= 0) {
        return {
            success: false,
            message: "Valid BUSINESS_TYPE ID is required"
        };
    }

    const [rows] = await db.query(
        `SELECT BUSINESS_TYPE_ID
         FROM m_business_type
         WHERE BUSINESS_TYPE_ID = ?
         LIMIT 1`,
        [businessTypeId]
    );

    if (!rows.length) {
        return {
            success: false,
            message: "Invalid BUSINESS_TYPE ID"
        };
    }

    return {
        success: true,
        BUSINESS_TYPE_ID: rows[0].BUSINESS_TYPE_ID
    };
};

// --------------------------------------------------
// HELPER: GET STATE ID USING GST PROVIDER STATE NAME
// --------------------------------------------------

const getStateId = async (stateName) => {
    if (!stateName || !String(stateName).trim()) {
        return {
            success: false,
            message: "State was not returned by GST verification provider"
        };
    }

    const [rows] = await db.query(
        `SELECT STATE_ID
         FROM m_state
         WHERE LOWER(TRIM(STATE_NAME)) = LOWER(TRIM(?))
         AND COUNTRY_ID = ?
         LIMIT 1`,
        [
            String(stateName).trim(),
            INDIA_COUNTRY_ID
        ]
    );

    if (!rows.length) {
        return {
            success: false,
            message: `State '${stateName}' was not found in m_state`
        };
    }

    return {
        success: true,
        STATE_ID: rows[0].STATE_ID
    };
};

// --------------------------------------------------
// HELPER: VERIFY GSTIN USING STAMPMITRA
// --------------------------------------------------

const verifyGSTIN = async (GSTIN) => {
    const apiKey = process.env.STAMPMITRA_API_KEY;

    if (!apiKey) {
        throw new Error("StampMitra API key is not configured");
    }

    const response = await fetch(STAMPMITRA_URL, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            gstin: GSTIN
        }),
        signal: AbortSignal.timeout(20000)
    });

    const responseData = await response.json().catch(() => ({}));

    if (!response.ok) {
        const providerMessage =
            responseData?.error?.message ||
            responseData?.message ||
            "GST verification provider request failed";

        const error = new Error(providerMessage);
        error.statusCode = response.status;
        throw error;
    }

    const gstData = responseData?.data || responseData;

    const registrationStatus =
        gstData.registrationStatus ||
        gstData.gstinStatus ||
        null;

    const isValid = gstData.valid === true;

    const isActive =
        typeof gstData.isActive === "boolean"
            ? gstData.isActive
            : String(registrationStatus || "").toLowerCase() === "active";

    if (!isValid) {
        return {
            success: false,
            message: "GST Number is invalid or does not exist"
        };
    }

    if (!isActive) {
        return {
            success: false,
            message: "GST Registration is not Active"
        };
    }

    if (!gstData.legalName) {
        return {
            success: false,
            message: "Verified legal business name was not returned by GST provider"
        };
    }

    const address = gstData.principalPlaceSplitAddress || {};

    return {
        success: true,
        data: {
            GST_NUMBER: gstData.gstin || gstData.GSTIN || GSTIN,

            BUSINESS_NAME: gstData.legalName,

            TRADE_NAME: gstData.tradeName || null,

            CONSTITUTION_OF_BUSINESS:
                gstData.constitutionOfBusiness || null,

            BUSINESS_ADDRESS:
                gstData.principalPlaceAddress || null,

            CITY:
                address.city ||
                address.district ||
                null,

            STATE_NAME:
                address.state || null,

            PINCODE:
                address.pincode || null,

            REGISTRATION_STATUS: registrationStatus,

            TAXPAYER_TYPE: gstData.taxpayerType || null,

            DATE_OF_REGISTRATION:
                gstData.dateOfRegistration || null,

            ADDITIONAL_ADDRESSES:
                gstData.additionalAddresses || [],

            REFERENCE_ID: gstData.referenceId || null,

            VERIFICATION_ID: gstData.verificationId || null
        }
    };
};

// ==================================================
// 1. PUBLIC SELLER REGISTRATION - INSERT
// POST /insert
// GST VERIFICATION MANDATORY
// ==================================================


router.post("/verify-gstin", async (req, res) => {
    try {
        const { GST_NUMBER } = req.body;

        if (!GST_NUMBER) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: "GST_NUMBER is required"
            });
        }

        // Validate GSTIN format
        const gstValidation = validateGSTIN(GST_NUMBER);

        if (!gstValidation.valid) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: gstValidation.message
            });
        }

        const formattedGSTIN = gstValidation.GSTIN;

        // Verify GSTIN through StampMitra
        let gstVerification;

        try {
            gstVerification = await verifyGSTIN(formattedGSTIN);
        } catch (error) {
            console.error("GST VERIFICATION ERROR:", error.message);

            return res.status(502).json({
                STATUS: "FAILED",
                MESSAGE: "Unable to verify GST Number",
                PROVIDER_MESSAGE: error.message
            });
        }

        if (!gstVerification.success) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: gstVerification.message
            });
        }

        const gst = gstVerification.data;

        // Resolve state name to STATE_ID
        const stateResult = await getStateId(gst.STATE_NAME);

        if (!stateResult.success) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: stateResult.message
            });
        }

        // Get India country ID
        const [countryRows] = await db.query(
            `SELECT COUNTRY_ID, COUNTRY_NAME
             FROM m_country
             WHERE COUNTRY_ID = 1
             LIMIT 1`
        );

        if (!countryRows.length) {
            return res.status(500).json({
                STATUS: "FAILED",
                MESSAGE: "India country record not found"
            });
        }

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "GST Number verified successfully",

            DATA: {
                GST_NUMBER: gst.GST_NUMBER,

                BUSINESS_NAME: gst.BUSINESS_NAME,

                TRADE_NAME: gst.TRADE_NAME,

                BUSINESS_ADDRESS: gst.BUSINESS_ADDRESS,

                CITY: gst.CITY,

                STATE: stateResult.STATE_ID,

                STATE_NAME: gst.STATE_NAME,

                COUNTRY: countryRows[0].COUNTRY_ID,

                COUNTRY_NAME: countryRows[0].COUNTRY_NAME,

                PINCODE: gst.PINCODE,

                REGISTRATION_STATUS: gst.REGISTRATION_STATUS,

                TAXPAYER_TYPE: gst.TAXPAYER_TYPE,

                CONSTITUTION_OF_BUSINESS:
                    gst.CONSTITUTION_OF_BUSINESS,

                DATE_OF_REGISTRATION:
                    gst.DATE_OF_REGISTRATION,

                REFERENCE_ID: gst.REFERENCE_ID,

                VERIFICATION_ID: gst.VERIFICATION_ID
            }
        });

    } catch (error) {
        console.error("VERIFY GSTIN ERROR:", error);

        return res.status(500).json({
            STATUS: "FAILED",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});


// ==================================================
// 2. UPDATE SELLER ONBOARDING
// PUT /update
// ==================================================

router.put("/update", async (req, res) => {
    try {
        const {
            SELLER_ID,
            BUSINESS_NAME,
            SELLER_NAME,
            BUSINESS_TYPE,
            EMAIL,
            MOBILE_NUMBER,
            BUSINESS_ADDRESS,
            CITY,
            STATE,
            COUNTRY,
            PINCODE,
            GST_NUMBER,
            PAN_NUMBER,
            BUSINESS_REGISTRATION_NUMBER,
            CONTACT_PERSON_NAME,
            CONTACT_PERSON_MOBILE,
            CONTACT_PERSON_EMAIL,
            USER_PASSWORD,
            UPDATED_BY
        } = req.body;

        if (!SELLER_ID) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: "SELLER_ID is required"
            });
        }

        // ------------------------------------------
        // HASH PASSWORD ONLY IF PROVIDED
        // ------------------------------------------

        let hashedPassword = null;

        if (
            USER_PASSWORD !== undefined &&
            USER_PASSWORD !== null &&
            USER_PASSWORD !== ""
        ) {
            if (String(USER_PASSWORD).length < 8) {
                return res.status(400).json({
                    STATUS: "FAILED",
                    MESSAGE: "Password must contain at least 8 characters"
                });
            }

            hashedPassword = await bcrypt.hash(
                String(USER_PASSWORD),
                12
            );
        }

        // ------------------------------------------
        // UPDATE SELLER
        // BUSINESS_TYPE, STATE, COUNTRY MUST BE IDs
        // ------------------------------------------

        await db.query(
            `CALL sp_m_seller_onboarding_update(
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,
            [
                SELLER_ID,
                BUSINESS_NAME || null,
                SELLER_NAME || null,
                BUSINESS_TYPE || null,
                EMAIL || null,
                MOBILE_NUMBER ? String(MOBILE_NUMBER) : null,
                BUSINESS_ADDRESS || null,
                CITY || null,
                STATE || null,
                COUNTRY || null,
                PINCODE || null,
                GST_NUMBER || null,
                PAN_NUMBER || null,
                BUSINESS_REGISTRATION_NUMBER || null,
                CONTACT_PERSON_NAME || null,
                CONTACT_PERSON_MOBILE
                    ? String(CONTACT_PERSON_MOBILE)
                    : null,
                CONTACT_PERSON_EMAIL || null,
                hashedPassword,
                UPDATED_BY || null
            ]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Seller details updated successfully"
        });

    } catch (error) {
        console.error("SELLER UPDATE ERROR:", error);

        return res.status(500).json({
            STATUS: "FAILED",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});

// ==================================================
// 3. GET SELLER ONBOARDING
// GET /get
// SELLER: OWN RECORD ONLY
// ADMIN: ALL OR SPECIFIC SELLER
// ==================================================

router.get("/get", authenticateToken, async (req, res) => {
    try {
        if (!isAdmin(req) && !isSeller(req)) {
            return res.status(403).json({
                STATUS: "FAILED",
                MESSAGE: "You are not authorized to view seller details"
            });
        }

        let SELLER_ID = req.query.SELLER_ID || -1;

        if (isSeller(req)) {
            SELLER_ID = await getSellerIdByUserId(
                req.user.USER_ID
            );

            if (!SELLER_ID) {
                return res.status(404).json({
                    STATUS: "FAILED",
                    MESSAGE: "Seller profile not found for this account"
                });
            }
        }

        const LIMIT = Math.max(
            1,
            Math.min(parseInt(req.query.LIMIT, 10) || 10, 100)
        );

        const OFFSET = Math.max(
            0,
            parseInt(req.query.OFFSET, 10) || 0
        );

        const USER_TYPE = String(
            req.user.USER_TYPE
        ).toUpperCase();

        const [result] = await db.query(
            `CALL sp_m_seller_onboarding_get(?, ?, ?, ?)`,
            [
                SELLER_ID,
                USER_TYPE,
                LIMIT,
                OFFSET
            ]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Seller details retrieved successfully",
            DATA: result?.[0] || []
        });

    } catch (error) {
        console.error("SELLER GET ERROR:", error);

        return res.status(500).json({
            STATUS: "FAILED",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});

// ==================================================
// 4. DELETE / DEACTIVATE SELLER
// DELETE /delete
// ADMIN ONLY
// ==================================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        if (!isAdmin(req)) {
            return res.status(403).json({
                STATUS: "FAILED",
                MESSAGE: "Only admin can deactivate a seller"
            });
        }

        const { SELLER_ID } = req.body;

        if (!SELLER_ID) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: "SELLER_ID is required"
            });
        }

        await db.query(
            `CALL sp_m_seller_onboarding_delete(?)`,
            [SELLER_ID]
        );

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Seller deactivated successfully"
        });

    } catch (error) {
        console.error("SELLER DELETE ERROR:", error);

        return res.status(500).json({
            STATUS: "FAILED",
            MESSAGE: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
