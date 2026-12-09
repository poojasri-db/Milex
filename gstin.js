
const express = require("express");
const router = express.Router();
const authenticateToken = require("./auth_middleware");
const { randomUUID } = require("crypto");

const STAMPMITRA_URL =
    "https://api-b2b.stampmitra.in/v1/verify/gstin";

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const GSTIN_STATES = new Set([
    "01", "02", "03", "04", "05", "06", "07",
    "08", "09", "10", "11", "12", "13", "14",
    "15", "16", "17", "18", "19", "20", "21",
    "22", "23", "24", "25", "26", "27", "28",
    "29", "30", "31", "32", "33", "34", "35",
    "36", "37", "38", "97", "99"
]);

function checkGstinDigit(first14) {
    let sum = 0;

    for (let i = 0; i < 14; i++) {
        const product =
            ALPHABET.indexOf(first14[i]) *
            (i % 2 === 0 ? 1 : 2);

        sum += Math.floor(product / 36) + (product % 36);
    }

    return ALPHABET[(36 - (sum % 36)) % 36];
}

function validateGstin(value) {
    const gstin = String(value || "")
        .replace(/\s+/g, "")
        .toUpperCase();

    const pattern =
        /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

    if (!pattern.test(gstin)) {
        return {
            valid: false,
            message: "Invalid GSTIN format"
        };
    }

    if (!GSTIN_STATES.has(gstin.substring(0, 2))) {
        return {
            valid: false,
            message: "Invalid GSTIN state code"
        };
    }

    // Sandbox GSTIN examples are synthetic and may not
    // satisfy the real GSTIN checksum.
    if (
        process.env.STAMPMITRA_ENV === "production" &&
        checkGstinDigit(gstin.substring(0, 14)) !== gstin[14]
    ) {
        return {
            valid: false,
            message: "Invalid GSTIN checksum"
        };
    }

    return {
        valid: true,
        gstin
    };
}

// ==========================================
// VERIFY ORGANIZATION GSTIN
// POST /api/organization/verify-gstin
// PROTECTED API
// ==========================================

router.post(
    "/verify-gstin",
    authenticateToken,
    async (req, res) => {
        try {
            const { GSTIN, businessName } = req.body;

            if (!GSTIN) {
                return res.status(400).json({
                    success: false,
                    message: "GSTIN is required"
                });
            }

            const validation = validateGstin(GSTIN);

            if (!validation.valid) {
                return res.status(400).json({
                    success: false,
                    message: validation.message
                });
            }

            const apiKey = process.env.STAMPMITRA_API_KEY;

            if (!apiKey) {
                return res.status(500).json({
                    success: false,
                    message: "StampMitra API key is not configured"
                });
            }

            const requestBody = {
                gstin: validation.gstin
            };

            if (
                businessName &&
                String(businessName).trim()
            ) {
                requestBody.businessName =
                    String(businessName).trim();
            }

            const providerResponse = await fetch(
                STAMPMITRA_URL,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${apiKey}`,
                        "Content-Type": "application/json",
                        "Idempotency-Key": randomUUID()
                    },
                    body: JSON.stringify(requestBody),
                    signal: AbortSignal.timeout(20000)
                }
            );

            const result = await providerResponse
                .json()
                .catch(() => ({}));

            if (!providerResponse.ok) {
                const errorCode = result?.error?.code;

                const messages = {
                    UNAUTHORIZED: "Invalid or unauthorized StampMitra API key",
                    FORBIDDEN: "API key does not have GSTIN verification permission or IP is not authorized",
                    PAYMENT_REQUIRED: "Insufficient StampMitra wallet balance",
                    TOO_MANY_REQUESTS: "GSTIN API rate limit exceeded",
                    DAILY_API_LIMIT_REACHED: "Daily GSTIN verification limit reached",
                    SANDBOX_RATE_LIMIT: "Sandbox request limit exceeded",
                    SANDBOX_DAILY_LIMIT: "Sandbox daily limit exceeded",
                    SANDBOX_IP_LIMIT: "Sandbox IP limit exceeded",
                    INTERNAL_ERROR: "GSTIN verification provider is temporarily unavailable"
                };

                const statusCode = [400, 401, 402, 403, 429]
                    .includes(providerResponse.status)
                    ? providerResponse.status
                    : 502;

                return res.status(statusCode).json({
                    success: false,
                    message:
                        messages[errorCode] ||
                        result?.error?.message ||
                        "GSTIN verification failed",
                    providerCode: errorCode || null,
                    requestId: result?.error?.requestId || null
                });
            }

            const registrationStatus =
                result.registrationStatus ||
                result.gstinStatus ||
                null;

            const isActive =
                result.valid === true &&
                String(registrationStatus || "").toLowerCase() ===
                    "active";

            return res.status(200).json({
                success: true,
                message: isActive
                    ? "GSTIN verified successfully"
                    : result.valid
                        ? "GSTIN found but registration is not active"
                        : "GSTIN not found",

                data: {
                    referenceId: result.referenceId,
                    verificationId: result.verificationId,

                    GSTIN: result.gstin || result.GSTIN,
                    valid: result.valid,
                    isActive,

                    legalName:
                        result.legalName ||
                        result.legalNameOfBusiness ||
                        null,

                    tradeName:
                        result.tradeName ||
                        result.tradeNameOfBusiness ||
                        null,

                    registrationStatus,

                    taxpayerType: result.taxpayerType || null,

                    constitutionOfBusiness:
                        result.constitutionOfBusiness || null,

                    dateOfRegistration:
                        result.dateOfRegistration || null,

                    lastUpdateDate:
                        result.lastUpdateDate || null,

                    centerJurisdiction:
                        result.centerJurisdiction || null,

                    stateJurisdiction:
                        result.stateJurisdiction || null,

                    natureOfBusinessActivities:
                        result.natureOfBusinessActivities || [],

                    principalPlaceAddress:
                        result.principalPlaceAddress ||
                        result.principalPlaceOfBusiness ||
                        null,

                    principalPlaceSplitAddress:
                        result.principalPlaceSplitAddress || null,

                    additionalAddresses:
                        result.additionalAddresses || [],

                    providerMessage: result.message || null
                }
            });

        } catch (error) {
            console.error("GSTIN Verification Error:", error.message);

            if (error.name === "TimeoutError") {
                return res.status(504).json({
                    success: false,
                    message: "GSTIN verification request timed out"
                });
            }

            return res.status(500).json({
                success: false,
                message: "Unable to verify GSTIN at this time"
            });
        }
    }
);

module.exports = router;
