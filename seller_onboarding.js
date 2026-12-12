
const express = require("express");
const router = express.Router();

const db = require("./db");
const bcrypt = require("bcrypt");
const authenticateToken = require("./auth_middleware");

// ==================================================
// STAMPMITRA CONFIGURATION
// ==================================================

const STAMPMITRA_URL =
    "https://api-b2b.stampmitra.in/v1/verify/gstin";

const INDIA_COUNTRY_ID = 1;

// ==================================================
// HELPERS
// ==================================================

const isAdmin = (req) =>
    String(req.user?.USER_TYPE || "").toUpperCase() === "ADMIN";

const isSeller = (req) =>
    String(req.user?.USER_TYPE || "").toUpperCase() === "SELLER";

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

// ==================================================
// GSTIN FORMAT VALIDATION
// ==================================================

const validateGSTIN = (gstin) => {

    const value = String(gstin || "")
        .trim()
        .toUpperCase();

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

// ==================================================
// GET BUSINESS TYPE ID
// ==================================================

const getBusinessTypeId = async (value) => {

    if (
        value === undefined ||
        value === null ||
        value === ""
    ) {
        return null;
    }

    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error("Invalid BUSINESS_TYPE");
    }

    const [rows] = await db.query(
        `SELECT BUSINESS_TYPE_ID
         FROM m_business_type
         WHERE BUSINESS_TYPE_ID = ?
         LIMIT 1`,
        [id]
    );

    if (!rows.length) {
        throw new Error("Invalid BUSINESS_TYPE ID");
    }

    return id;
};

// ==================================================
// GET STATE ID
// ==================================================

const getStateId = async (stateName) => {

    if (!stateName) {
        throw new Error(
            "State was not returned by GST verification provider"
        );
    }

    const [rows] = await db.query(
        `SELECT STATE_ID
         FROM m_state
         WHERE LOWER(TRIM(STATE_NAME)) =
               LOWER(TRIM(?))
           AND COUNTRY_ID = ?
         LIMIT 1`,
        [stateName, INDIA_COUNTRY_ID]
    );

    if (!rows.length) {
        throw new Error(
            `State '${stateName}' was not found in m_state`
        );
    }

    return rows[0].STATE_ID;
};

// ==================================================
// VERIFY GSTIN THROUGH STAMPMITRA
// ==================================================

const verifyGSTIN = async (GSTIN) => {

    const apiKey = process.env.STAMPMITRA_API_KEY;

    if (!apiKey) {
        throw new Error(
            "StampMitra API key is not configured"
        );
    }

    const response = await fetch(STAMPMITRA_URL, {
        method: "POST",

        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json"
        },

        body: JSON.stringify({
            gstin: GSTIN
        }),

        signal: AbortSignal.timeout(20000)
    });

    const responseData =
        await response.json().catch(() => ({}));

    if (!response.ok) {

        throw new Error(
            responseData?.error?.message ||
            responseData?.message ||
            "GST verification provider request failed"
        );
    }

    const gstData =
        responseData?.data || responseData;

    const registrationStatus =
        gstData.registrationStatus ||
        gstData.gstinStatus ||
        null;

    const isValid = gstData.valid === true;

    const isActive =
        typeof gstData.isActive === "boolean"
            ? gstData.isActive
            : String(registrationStatus || "")
                .toLowerCase() === "active";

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
            message: "Verified business name was not returned"
        };
    }

    const address =
        gstData.principalPlaceSplitAddress || {};

    return {
        success: true,

        data: {

            GST_NUMBER:
                gstData.gstin ||
                gstData.GSTIN ||
                GSTIN,

            BUSINESS_NAME:
                gstData.legalName,

            TRADE_NAME:
                gstData.tradeName || null,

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

            REGISTRATION_STATUS:
                registrationStatus,

            TAXPAYER_TYPE:
                gstData.taxpayerType || null,

            CONSTITUTION_OF_BUSINESS:
                gstData.constitutionOfBusiness || null,

            DATE_OF_REGISTRATION:
                gstData.dateOfRegistration || null,

            REFERENCE_ID:
                gstData.referenceId || null,

            VERIFICATION_ID:
                gstData.verificationId || null
        }
    };
};

// ==================================================
// 1. VERIFY GSTIN
// POST /verify-gstin
// PUBLIC API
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

        const validation =
            validateGSTIN(GST_NUMBER);

        if (!validation.valid) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: validation.message
            });
        }

        const verification =
            await verifyGSTIN(validation.GSTIN);

        if (!verification.success) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: verification.message
            });
        }

        const gst = verification.data;

        const STATE_ID =
            await getStateId(gst.STATE_NAME);

        const [countryRows] = await db.query(
            `SELECT COUNTRY_ID, COUNTRY_NAME
             FROM m_country
             WHERE COUNTRY_ID = ?
             LIMIT 1`,
            [INDIA_COUNTRY_ID]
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

                BUSINESS_ADDRESS:
                    gst.BUSINESS_ADDRESS,

                CITY: gst.CITY,

                STATE: STATE_ID,

                STATE_NAME: gst.STATE_NAME,

                COUNTRY:
                    countryRows[0].COUNTRY_ID,

                COUNTRY_NAME:
                    countryRows[0].COUNTRY_NAME,

                PINCODE: gst.PINCODE,

                REGISTRATION_STATUS:
                    gst.REGISTRATION_STATUS,

                TAXPAYER_TYPE:
                    gst.TAXPAYER_TYPE,

                CONSTITUTION_OF_BUSINESS:
                    gst.CONSTITUTION_OF_BUSINESS,

                DATE_OF_REGISTRATION:
                    gst.DATE_OF_REGISTRATION,

                REFERENCE_ID:
                    gst.REFERENCE_ID,

                VERIFICATION_ID:
                    gst.VERIFICATION_ID
            }
        });

    } catch (error) {

        console.error("VERIFY GSTIN ERROR:", error);

        return res.status(500).json({
            STATUS: "FAILED",
            MESSAGE: error.message
        });
    }
});

// ==================================================
// 2. INSERT SELLER ONBOARDING
// POST /insert
// PUBLIC API
// GST VERIFICATION MANDATORY
// ==================================================

router.post("/insert", async (req, res) => {

    try {

        const {

            SELLER_NAME,
            BUSINESS_TYPE,
            EMAIL,
            MOBILE_NUMBER,

            GST_NUMBER,
            PAN_NUMBER,
            BUSINESS_REGISTRATION_NUMBER,

            CONTACT_PERSON_NAME,
            CONTACT_PERSON_MOBILE,
            CONTACT_PERSON_EMAIL,

            USER_NAME,
            USER_PASSWORD

        } = req.body;

        // ==========================================
        // REQUIRED FIELD VALIDATION
        // ==========================================

        if (
            !GST_NUMBER ||
            !SELLER_NAME ||
            !EMAIL ||
            !MOBILE_NUMBER ||
            !USER_NAME ||
            !USER_PASSWORD
        ) {

            return res.status(400).json({

                STATUS: "FAILED",

                MESSAGE:
                    "GST_NUMBER, SELLER_NAME, EMAIL, MOBILE_NUMBER, USER_NAME and USER_PASSWORD are required"
            });
        }

        if (String(USER_PASSWORD).length < 8) {

            return res.status(400).json({

                STATUS: "FAILED",

                MESSAGE:
                    "Password must contain at least 8 characters"
            });
        }

        // ==========================================
        // VALIDATE GST NUMBER
        // ==========================================

        const validation =
            validateGSTIN(GST_NUMBER);

        if (!validation.valid) {

            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: validation.message
            });
        }

        // ==========================================
        // VERIFY GST AGAIN BEFORE INSERT
        // ==========================================

        const verification =
            await verifyGSTIN(validation.GSTIN);

        if (!verification.success) {

            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: verification.message
            });
        }

        const gst = verification.data;

        // ==========================================
        // GET VERIFIED STATE AND COUNTRY
        // ==========================================

        const STATE =
            await getStateId(gst.STATE_NAME);

        const COUNTRY = INDIA_COUNTRY_ID;

        // ==========================================
        // BUSINESS TYPE VALIDATION
        // ==========================================

        const BUSINESS_TYPE_ID =
            await getBusinessTypeId(BUSINESS_TYPE);

        // ==========================================
        // VALIDATE MOBILE NUMBER
        // ==========================================

        const mobile = String(MOBILE_NUMBER).trim();

        if (!/^[0-9]{10,20}$/.test(mobile)) {
            return res.status(400).json({
                STATUS: "FAILED",
                MESSAGE: "Invalid MOBILE_NUMBER"
            });
        }

        // ==========================================
        // VALIDATE CONTACT MOBILE
        // ==========================================

        let contactMobile = null;

        if (
            CONTACT_PERSON_MOBILE !== undefined &&
            CONTACT_PERSON_MOBILE !== null &&
            CONTACT_PERSON_MOBILE !== ""
        ) {

            contactMobile =
                String(CONTACT_PERSON_MOBILE).trim();

            if (!/^[0-9]{1,19}$/.test(contactMobile)) {
                return res.status(400).json({
                    STATUS: "FAILED",
                    MESSAGE: "Invalid CONTACT_PERSON_MOBILE"
                });
            }
        }

        // ==========================================
        // DUPLICATE USERNAME
        // ==========================================

        const [existingUser] = await db.query(
            `SELECT USER_ID
             FROM m_user
             WHERE USER_NAME = ?
             LIMIT 1`,
            [String(USER_NAME).trim()]
        );

        if (existingUser.length) {
            return res.status(409).json({
                STATUS: "FAILED",
                MESSAGE: "Username already exists"
            });
        }

        // ==========================================
        // DUPLICATE EMAIL
        // ==========================================

        const [existingEmail] = await db.query(
            `SELECT SELLER_ID
             FROM m_seller_onboarding
             WHERE EMAIL = ?
             LIMIT 1`,
            [String(EMAIL).trim()]
        );

        if (existingEmail.length) {
            return res.status(409).json({
                STATUS: "FAILED",
                MESSAGE: "Email already registered"
            });
        }

        // ==========================================
        // DUPLICATE GST
        // ==========================================

        const [existingGST] = await db.query(
            `SELECT SELLER_ID
             FROM m_seller_onboarding
             WHERE GST_NUMBER = ?
             LIMIT 1`,
            [validation.GSTIN]
        );

        if (existingGST.length) {
            return res.status(409).json({
                STATUS: "FAILED",
                MESSAGE: "GST Number already registered"
            });
        }

        // ==========================================
        // DUPLICATE MOBILE
        // ==========================================

        const [existingMobile] = await db.query(
            `SELECT SELLER_ID
             FROM m_seller_onboarding
             WHERE MOBILE_NUMBER = ?
             LIMIT 1`,
            [mobile]
        );

        if (existingMobile.length) {
            return res.status(409).json({
                STATUS: "FAILED",
                MESSAGE: "Mobile number already registered"
            });
        }

        // ==========================================
        // HASH PASSWORD
        // ==========================================

        const hashedPassword = await bcrypt.hash(
            String(USER_PASSWORD),
            12
        );

        // ==========================================
        // INSERT SELLER USING STORED PROCEDURE
        // ==========================================

        const [result] = await db.query(

            `CALL sp_m_seller_onboarding_insert(
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?
            )`,

            [

                // Verified GST details
                gst.BUSINESS_NAME,

                SELLER_NAME,

                BUSINESS_TYPE_ID,

                String(EMAIL).trim(),

                mobile,

                gst.BUSINESS_ADDRESS,

                gst.CITY,

                STATE,

                COUNTRY,

                gst.PINCODE,

                validation.GSTIN,

                PAN_NUMBER
                    ? String(PAN_NUMBER).trim().toUpperCase()
                    : null,

                BUSINESS_REGISTRATION_NUMBER || null,

                CONTACT_PERSON_NAME || null,

                contactMobile,

                CONTACT_PERSON_EMAIL || null,

                String(USER_NAME).trim(),

                hashedPassword,

                null
            ]
        );

        // ==========================================
        // GET INSERTED SELLER AND USER IDS
        // ==========================================

        const insertedData =
            result?.[1]?.[0];

        if (
            !insertedData?.SELLER_ID ||
            !insertedData?.USER_ID
        ) {

            throw new Error(
                "Seller inserted but SELLER_ID or USER_ID was not returned by stored procedure"
            );
        }

        // ==========================================
        // RESPONSE
        // ==========================================

        return res.status(201).json({

            STATUS: "SUCCESS",

            MESSAGE:
                "Seller registration submitted successfully. Your account is pending approval.",

            DATA: {

                SELLER_ID:
                    insertedData.SELLER_ID,

                USER_ID:
                    insertedData.USER_ID,

                BUSINESS_NAME:
                    gst.BUSINESS_NAME,

                GST_NUMBER:
                    validation.GSTIN,

                EMAIL:
                    EMAIL,

                USER_NAME:
                    USER_NAME,

                DOCUMENT_VERIFICATION_STATUS:
                    "PENDING",

                STATUS:
                    "INACTIVE"
            }
        });

    } catch (error) {

        console.error("SELLER INSERT ERROR:", error);

        return res.status(500).json({

            STATUS: "FAILED",

            MESSAGE:
                error.sqlMessage ||
                error.message ||
                "Seller registration failed"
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
