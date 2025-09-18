"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BrowserProfileService = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const tsyringe_1 = require("tsyringe");
const crypto_1 = require("crypto");
const storage_manager_1 = require("./storage-manager");
let BrowserProfileService = class BrowserProfileService {
    constructor(storageManager) {
        this.storageManager = storageManager;
        this.profiles = new Map();
        this.profileUpdateListeners = [];
        // Create browser-profiles directory structure
        this.dataDir = path.join(this.storageManager.getPath('userData'), 'browser-profiles');
        this.profilesDir = path.join(this.dataDir, 'profiles');
        this.metadataFile = path.join(this.dataDir, 'metadata.json');
        // Ensure directories exist
        this.ensureDirectories();
        // Load existing profiles
        this.loadProfiles();
        // Create default profiles if none exist
        this.createDefaultProfilesIfNeeded();
    }
    ensureDirectories() {
        try {
            if (!fs.existsSync(this.dataDir)) {
                fs.mkdirSync(this.dataDir, { recursive: true });
            }
            if (!fs.existsSync(this.profilesDir)) {
                fs.mkdirSync(this.profilesDir, { recursive: true });
            }
        }
        catch (error) {
            console.error('Failed to create browser profile directories:', error);
        }
    }
    getProfileDataPath(profileId) {
        return path.join(this.profilesDir, profileId);
    }
    getProfileMetadataPath(profileId) {
        return path.join(this.getProfileDataPath(profileId), 'profile.json');
    }
    loadProfiles() {
        try {
            if (fs.existsSync(this.metadataFile)) {
                const data = fs.readFileSync(this.metadataFile, 'utf8');
                const metadata = JSON.parse(data);
                // Load each profile
                for (const profileId of metadata.profiles || []) {
                    try {
                        const profilePath = this.getProfileMetadataPath(profileId);
                        if (fs.existsSync(profilePath)) {
                            const profileData = fs.readFileSync(profilePath, 'utf8');
                            const profile = JSON.parse(profileData);
                            // Convert date strings back to Date objects
                            profile.createdAt = new Date(profile.createdAt);
                            profile.updatedAt = new Date(profile.updatedAt);
                            if (profile.lastUsed) {
                                profile.lastUsed = new Date(profile.lastUsed);
                            }
                            this.profiles.set(profileId, profile);
                        }
                    }
                    catch (error) {
                        console.error(`Failed to load profile ${profileId}:`, error);
                    }
                }
            }
            console.log(`✅ [BrowserProfileService] Loaded ${this.profiles.size} browser profiles`);
        }
        catch (error) {
            console.error('Failed to load browser profiles:', error);
        }
    }
    saveMetadata() {
        try {
            const metadata = {
                profiles: Array.from(this.profiles.keys()),
                lastUpdated: new Date().toISOString()
            };
            fs.writeFileSync(this.metadataFile, JSON.stringify(metadata, null, 2));
        }
        catch (error) {
            console.error('Failed to save browser profiles metadata:', error);
            throw error;
        }
    }
    saveProfile(profile) {
        try {
            const profileDir = this.getProfileDataPath(profile.id);
            // Ensure profile directory exists
            if (!fs.existsSync(profileDir)) {
                fs.mkdirSync(profileDir, { recursive: true });
            }
            // Save profile metadata
            const profilePath = this.getProfileMetadataPath(profile.id);
            fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2));
            // Update in-memory store
            this.profiles.set(profile.id, profile);
            // Save metadata index
            this.saveMetadata();
            // Notify listeners
            this.notifyListeners({
                type: 'profile_updated',
                profileId: profile.id,
                profile
            });
        }
        catch (error) {
            console.error(`Failed to save profile ${profile.id}:`, error);
            throw error;
        }
    }
    notifyListeners(eventData) {
        for (const listener of this.profileUpdateListeners) {
            try {
                listener(eventData);
            }
            catch (error) {
                console.error('Profile update listener error:', error);
            }
        }
    }
    onProfileUpdate(listener) {
        this.profileUpdateListeners.push(listener);
    }
    removeProfileUpdateListener(listener) {
        const index = this.profileUpdateListeners.indexOf(listener);
        if (index > -1) {
            this.profileUpdateListeners.splice(index, 1);
        }
    }
    async createProfile(request) {
        const profileId = (0, crypto_1.randomUUID)();
        const now = new Date();
        const profile = {
            id: profileId,
            name: request.name,
            description: request.description || '',
            createdAt: now,
            updatedAt: now,
            isActive: false,
            settings: request.settings || {}
        };
        this.saveProfile(profile);
        console.log(`✅ [BrowserProfileService] Created profile: ${profile.name} (${profileId})`);
        this.notifyListeners({
            type: 'profile_created',
            profileId: profile.id,
            profile
        });
        return profile;
    }
    async getProfile(profileId) {
        return this.profiles.get(profileId) || null;
    }
    async listProfiles() {
        return Array.from(this.profiles.values()).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    }
    async updateProfile(profileId, request) {
        const profile = this.profiles.get(profileId);
        if (!profile) {
            throw new Error(`Profile not found: ${profileId}`);
        }
        // Update fields
        if (request.name !== undefined)
            profile.name = request.name;
        if (request.description !== undefined)
            profile.description = request.description;
        if (request.settings !== undefined) {
            profile.settings = { ...profile.settings, ...request.settings };
        }
        profile.updatedAt = new Date();
        this.saveProfile(profile);
        console.log(`✅ [BrowserProfileService] Updated profile: ${profile.name} (${profileId})`);
        return profile;
    }
    async deleteProfile(profileId) {
        const profile = this.profiles.get(profileId);
        if (!profile) {
            throw new Error(`Profile not found: ${profileId}`);
        }
        try {
            // Remove profile directory and all its contents
            const profileDir = this.getProfileDataPath(profileId);
            if (fs.existsSync(profileDir)) {
                fs.rmSync(profileDir, { recursive: true, force: true });
            }
            // Remove from in-memory store
            this.profiles.delete(profileId);
            // Update metadata
            this.saveMetadata();
            console.log(`✅ [BrowserProfileService] Deleted profile: ${profile.name} (${profileId})`);
            this.notifyListeners({
                type: 'profile_deleted',
                profileId,
                profile
            });
        }
        catch (error) {
            console.error(`Failed to delete profile ${profileId}:`, error);
            throw error;
        }
    }
    async markProfileAsUsed(profileId) {
        const profile = this.profiles.get(profileId);
        if (!profile) {
            throw new Error(`Profile not found: ${profileId}`);
        }
        // Mark all other profiles as inactive
        const profiles = Array.from(this.profiles.values());
        for (const p of profiles) {
            if (p.id !== profileId && p.isActive) {
                p.isActive = false;
                this.saveProfile(p);
            }
        }
        // Mark this profile as active and update last used
        profile.isActive = true;
        profile.lastUsed = new Date();
        profile.updatedAt = new Date();
        this.saveProfile(profile);
        console.log(`✅ [BrowserProfileService] Marked profile as used: ${profile.name} (${profileId})`);
    }
    getProfileDataDirectory(profileId) {
        return this.getProfileDataPath(profileId);
    }
    getSecurityArguments(profileId) {
        const profile = this.profiles.get(profileId);
        if (!profile?.settings.securitySettings) {
            return []; // No security restrictions
        }
        const settings = profile.settings.securitySettings;
        const args = [];
        // Add blocked origins (checked first by Chromium)
        if (settings.blockedOrigins?.length) {
            args.push(`--blocked-origins=${settings.blockedOrigins.join(',')}`);
        }
        // Add allowed origins (only if specified - empty means allow all)
        if (settings.allowedOrigins?.length) {
            args.push(`--allowed-origins=${settings.allowedOrigins.join(',')}`);
        }
        return args;
    }
    getSecuritySettings(profileId) {
        const profile = this.profiles.get(profileId);
        return profile?.settings.securitySettings || null;
    }
    async createDefaultProfilesIfNeeded() {
        if (this.profiles.size > 0) {
            return; // Profiles already exist
        }
        console.log('🔧 [BrowserProfileService] Creating default browser profiles...');
        try {
            // Create Local Browser Profile (localhost only)
            await this.createProfile({
                name: 'Local Browser Profile',
                description: 'Restricted to localhost endpoints only',
                settings: {
                    securitySettings: {
                        allowedOrigins: [
                            'http://localhost:*',
                            'https://localhost:*',
                            'http://127.0.0.1:*',
                            'https://127.0.0.1:*',
                            'http://*.local:*',
                            'https://*.local:*'
                        ]
                    }
                }
            });
            // Create Global Browser Profile (basic security)
            await this.createProfile({
                name: 'Global Browser Profile',
                description: 'Full internet access with basic ad/tracker blocking',
                settings: {
                    securitySettings: {
                        blockedOrigins: [
                            'https://*.ads.com',
                            'https://*.doubleclick.net',
                            'https://*.googleadservices.com',
                            'https://*.googlesyndication.com'
                        ]
                    }
                }
            });
            console.log('✅ [BrowserProfileService] Default browser profiles created successfully');
        }
        catch (error) {
            console.error('❌ [BrowserProfileService] Failed to create default profiles:', error);
        }
    }
};
exports.BrowserProfileService = BrowserProfileService;
exports.BrowserProfileService = BrowserProfileService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [storage_manager_1.StorageManager])
], BrowserProfileService);
