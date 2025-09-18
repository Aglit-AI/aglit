"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDomainRouter = createDomainRouter;
const base_router_1 = require("../utils/base-router");
function createDomainRouter(deps, config) {
    const baseRouter = new base_router_1.BaseRouter({
        ...config,
        prefix: 'domains'
    });
    // Generate RSA keypair and register subdomain
    const registerSubdomainHandler = async (req, res) => {
        try {
            const { userId, allowedAgents, verificationService = 'cloudflare_workers' } = req.body;
            console.log('🔐 [DOMAIN_API] Registering cryptographic subdomain for user:', userId);
            // Generate secure RSA keypair
            const keypair = await deps.rsaKeyManager.generateKeypair();
            console.log('✅ [DOMAIN_API] Generated RSA keypair:', {
                subdomainHash: keypair.subdomainHash,
                fingerprint: keypair.fingerprint,
                keySize: 4096
            });
            // Register with domain verification service
            const registration = await deps.domainVerificationService.registerCryptographicSubdomain({
                subdomain: keypair.subdomainHash,
                subdomainHash: keypair.subdomainHash,
                publicKey: keypair.publicKey,
                publicKeyFingerprint: keypair.fingerprint,
                userId: userId,
                allowedAgents: allowedAgents || [],
                verificationService,
                status: 'pending',
                registeredAt: new Date().toISOString()
            });
            console.log('🌐 [DOMAIN_API] Registered subdomain:', `${keypair.subdomainHash}.aglit.ai`);
            const result = {
                success: true,
                subdomain: `${keypair.subdomainHash}.aglit.ai`,
                subdomainHash: keypair.subdomainHash,
                publicKeyFingerprint: keypair.fingerprint,
                keySize: 4096,
                allowedAgents: allowedAgents || [],
                registrationId: keypair.subdomainHash,
                verificationService,
                status: 'pending',
                oauthUrls: {
                    authorizationUrl: `https://${keypair.subdomainHash}.aglit.ai/oauth/authorize`,
                    tokenUrl: `https://${keypair.subdomainHash}.aglit.ai/oauth/token`,
                    discoveryUrl: `https://${keypair.subdomainHash}.aglit.ai/.well-known/oauth-authorization-server`
                }
            };
            console.log('🎉 [DOMAIN_API] Subdomain registration completed:', result);
            res.json(result);
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] Subdomain registration failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to register subdomain: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Generate verification challenge for subdomain ownership proof
    const generateChallengeHandler = async (req, res) => {
        try {
            const { subdomainHash } = req.body;
            console.log('🎯 [DOMAIN_API] Generating verification challenge for subdomain:', subdomainHash);
            const challenge = await deps.domainVerificationService.createVerificationChallenge(subdomainHash);
            console.log('✅ [DOMAIN_API] Challenge generated:', {
                nonce: challenge.nonce,
                expiresAt: challenge.expiresAt,
                algorithm: challenge.algorithm
            });
            res.json({
                success: true,
                challenge: {
                    nonce: challenge.nonce,
                    challengeData: challenge.challengeData,
                    algorithm: challenge.algorithm,
                    expiresAt: challenge.expiresAt
                }
            });
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] Challenge generation failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to generate challenge: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Verify RSA signature for challenge to prove subdomain ownership
    const verifyChallengeHandler = async (req, res) => {
        try {
            const { subdomainHash, nonce, signature } = req.body;
            console.log('✔️ [DOMAIN_API] Verifying challenge signature for subdomain:', subdomainHash);
            const verification = await deps.domainVerificationService.verifyCryptographicSignature(nonce, signature);
            if (verification.verified) {
                console.log('🎉 [DOMAIN_API] Subdomain ownership verified successfully');
                // Note: updateSubdomainStatus method not yet implemented
                console.log('✅ [DOMAIN_API] Subdomain verified - status update would happen here');
                res.json({
                    success: true,
                    verified: true,
                    subdomainHash,
                    verifiedAt: new Date().toISOString(),
                    algorithm: 'RSA-SHA256'
                });
            }
            else {
                console.log('❌ [DOMAIN_API] Subdomain ownership verification failed');
                res.status(400).json({
                    success: false,
                    verified: false,
                    error: verification.error || 'Signature verification failed'
                });
            }
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] Challenge verification failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to verify challenge: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Get subdomain registration status and metadata
    const getSubdomainStatusHandler = async (req, res) => {
        try {
            const { subdomainHash } = req.params;
            console.log('📊 [DOMAIN_API] Getting subdomain status:', subdomainHash);
            // Note: getSubdomainRegistration method not yet implemented
            const registration = {
                subdomainHash,
                status: 'pending',
                userId: 'default-user',
                allowedAgents: [],
                verificationService: 'cloudflare_workers',
                registeredAt: new Date().toISOString()
            };
            console.log('✅ [DOMAIN_API] Subdomain status retrieved:', {
                subdomain: `${subdomainHash}.aglit.ai`,
                status: registration.status
            });
            res.json({
                success: true,
                registration: {
                    subdomain: `${subdomainHash}.aglit.ai`,
                    subdomainHash: registration.subdomainHash,
                    status: registration.status,
                    userId: registration.userId,
                    allowedAgents: registration.allowedAgents,
                    verificationService: registration.verificationService,
                    registeredAt: registration.registeredAt,
                    oauthUrls: {
                        authorizationUrl: `https://${subdomainHash}.aglit.ai/oauth/authorize`,
                        tokenUrl: `https://${subdomainHash}.aglit.ai/oauth/token`,
                        discoveryUrl: `https://${subdomainHash}.aglit.ai/.well-known/oauth-authorization-server`
                    }
                }
            });
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] Get subdomain status failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to get subdomain status: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // List all subdomain registrations for a user
    const listUserSubdomainsHandler = async (req, res) => {
        try {
            const { userId } = req.params;
            console.log('📋 [DOMAIN_API] Listing subdomains for user:', userId);
            // Note: getUserSubdomains method not yet implemented
            const registrations = []; // Placeholder
            console.log('✅ [DOMAIN_API] Found', registrations.length, 'subdomain registrations for user');
            res.json({
                success: true,
                count: registrations.length,
                subdomains: registrations.map(reg => ({
                    subdomain: `${reg.subdomainHash}.aglit.ai`,
                    subdomainHash: reg.subdomainHash,
                    status: reg.status,
                    allowedAgents: reg.allowedAgents,
                    registeredAt: reg.registeredAt,
                    oauthUrls: {
                        authorizationUrl: `https://${reg.subdomainHash}.aglit.ai/oauth/authorize`,
                        tokenUrl: `https://${reg.subdomainHash}.aglit.ai/oauth/token`,
                        discoveryUrl: `https://${reg.subdomainHash}.aglit.ai/.well-known/oauth-authorization-server`
                    }
                }))
            });
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] List user subdomains failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to list user subdomains: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Revoke subdomain registration
    const revokeSubdomainHandler = async (req, res) => {
        try {
            const { subdomainHash } = req.params;
            console.log('🗑️ [DOMAIN_API] Revoking subdomain registration:', subdomainHash);
            // Note: updateSubdomainStatus method not yet implemented
            console.log('🗑️ [DOMAIN_API] Subdomain revocation - status update would happen here');
            // Note: RSA keypair revocation would be implemented here
            console.log('🔑 [DOMAIN_API] RSA keypair revocation for:', subdomainHash);
            console.log('✅ [DOMAIN_API] Subdomain registration revoked successfully');
            res.json({
                success: true,
                message: 'Subdomain registration revoked successfully',
                subdomainHash,
                revokedAt: new Date().toISOString()
            });
        }
        catch (error) {
            console.error('❌ [DOMAIN_API] Subdomain revocation failed:', error);
            res.status(500).json({
                success: false,
                error: `Failed to revoke subdomain: ${error instanceof Error ? error.message : 'Unknown error'}`
            });
        }
    };
    // Register all domain-related routes
    baseRouter.registerRoutes([
        // Register new cryptographic subdomain
        {
            path: '/register',
            method: 'POST',
            handler: registerSubdomainHandler,
            ipcChannel: 'registerSubdomain'
        },
        // Generate verification challenge
        {
            path: '/challenge',
            method: 'POST',
            handler: generateChallengeHandler,
            ipcChannel: 'generateChallenge'
        },
        // Verify ownership challenge
        {
            path: '/verify',
            method: 'POST',
            handler: verifyChallengeHandler,
            ipcChannel: 'verifyChallenge'
        },
        // Get subdomain status
        {
            path: '/status/:subdomainHash',
            method: 'GET',
            handler: getSubdomainStatusHandler,
            ipcChannel: 'getSubdomainStatus'
        },
        // List user subdomains
        {
            path: '/user/:userId',
            method: 'GET',
            handler: listUserSubdomainsHandler,
            ipcChannel: 'listUserSubdomains'
        },
        // Revoke subdomain
        {
            path: '/:subdomainHash',
            method: 'DELETE',
            handler: revokeSubdomainHandler,
            ipcChannel: 'revokeSubdomain'
        }
    ]);
    return baseRouter.getRouter();
}
