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
exports.TerminalProfileService = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const tsyringe_1 = require("tsyringe");
const crypto_1 = require("crypto");
const storage_manager_1 = require("./storage-manager");
let TerminalProfileService = class TerminalProfileService {
    constructor(storageManager) {
        this.storageManager = storageManager;
        this.profiles = new Map();
        this.profileUpdateListeners = [];
        // Create terminal-profiles directory structure
        this.dataDir = path.join(this.storageManager.getPath('userData'), 'terminal-profiles');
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
            console.error('Failed to create terminal profile directories:', error);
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
                        console.error(`Failed to load terminal profile ${profileId}:`, error);
                    }
                }
            }
            console.log(`✅ [TerminalProfileService] Loaded ${this.profiles.size} terminal profiles`);
        }
        catch (error) {
            console.error('Failed to load terminal profiles:', error);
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
            console.error('Failed to save terminal profiles metadata:', error);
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
            console.error(`Failed to save terminal profile ${profile.id}:`, error);
            throw error;
        }
    }
    notifyListeners(eventData) {
        for (const listener of this.profileUpdateListeners) {
            try {
                listener(eventData);
            }
            catch (error) {
                console.error('Terminal profile update listener error:', error);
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
        console.log(`✅ [TerminalProfileService] Created profile: ${profile.name} (${profileId})`);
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
            throw new Error(`Terminal profile not found: ${profileId}`);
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
        console.log(`✅ [TerminalProfileService] Updated profile: ${profile.name} (${profileId})`);
        return profile;
    }
    async deleteProfile(profileId) {
        const profile = this.profiles.get(profileId);
        if (!profile) {
            throw new Error(`Terminal profile not found: ${profileId}`);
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
            console.log(`✅ [TerminalProfileService] Deleted profile: ${profile.name} (${profileId})`);
            this.notifyListeners({
                type: 'profile_deleted',
                profileId,
                profile
            });
        }
        catch (error) {
            console.error(`Failed to delete terminal profile ${profileId}:`, error);
            throw error;
        }
    }
    async markProfileAsUsed(profileId) {
        const profile = this.profiles.get(profileId);
        if (!profile) {
            throw new Error(`Terminal profile not found: ${profileId}`);
        }
        // Mark all other profiles as inactive
        for (const p of this.profiles.values()) {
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
        console.log(`✅ [TerminalProfileService] Marked profile as used: ${profile.name} (${profileId})`);
    }
    getProfileDataDirectory(profileId) {
        return this.getProfileDataPath(profileId);
    }
    validateCommandExecution(profileId, command) {
        const profile = this.profiles.get(profileId);
        if (!profile || !profile.settings.securitySettings) {
            return { allowed: true }; // No restrictions if no profile or no security settings
        }
        const security = profile.settings.securitySettings;
        // Check blocked commands first (takes precedence)
        if (security.blockedCommands?.length) {
            for (const blockedCommand of security.blockedCommands) {
                if (command.startsWith(blockedCommand)) {
                    return { allowed: false, reason: `Command '${blockedCommand}' is blocked` };
                }
            }
        }
        // If allowlist exists, command must be on it
        if (security.allowedCommands?.length) {
            const commandBase = command.split(' ')[0]; // Get the base command
            for (const allowedCommand of security.allowedCommands) {
                if (commandBase === allowedCommand || command.startsWith(allowedCommand)) {
                    return { allowed: true };
                }
            }
            return { allowed: false, reason: `Command '${commandBase}' is not on the allowlist` };
        }
        return { allowed: true };
    }
    getSecuritySettings(profileId) {
        const profile = this.profiles.get(profileId);
        return profile?.settings.securitySettings || null;
    }
    async createDefaultProfilesIfNeeded() {
        if (this.profiles.size > 0) {
            return; // Profiles already exist
        }
        console.log('🔧 [TerminalProfileService] Creating default terminal profile...');
        try {
            // Create Default Terminal Profile with rbash security
            await this.createProfile({
                name: 'Default Terminal Profile',
                description: 'Restricted bash shell in home directory',
                settings: {
                    securitySettings: {
                        shell: 'rbash',
                        workingDirectory: '~',
                        allowedCommands: [
                            'ls', 'cat', 'grep', 'find', 'head', 'tail', 'echo', 'pwd',
                            'wc', 'sort', 'uniq', 'cut', 'awk', 'sed', 'less', 'more'
                        ],
                        blockedCommands: [
                            'rm', 'rmdir', 'mv', 'cp', 'chmod', 'chown', 'chgrp',
                            'sudo', 'su', 'passwd', 'crontab', 'systemctl', 'service'
                        ],
                        allowedDirectories: ['~', '~/Documents', '~/Downloads', '~/Desktop'],
                        restrictedDirectories: ['/etc', '/usr', '/sys', '/proc', '/root', '/boot'],
                        timeoutSeconds: 30,
                        maxProcesses: 5,
                        environmentVariables: {
                            'PATH': '/usr/local/bin:/usr/bin:/bin',
                            'SHELL': '/bin/rbash'
                        }
                    }
                }
            });
            console.log('✅ [TerminalProfileService] Default terminal profile created successfully');
        }
        catch (error) {
            console.error('❌ [TerminalProfileService] Failed to create default profile:', error);
        }
    }
};
exports.TerminalProfileService = TerminalProfileService;
exports.TerminalProfileService = TerminalProfileService = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [storage_manager_1.StorageManager])
], TerminalProfileService);
