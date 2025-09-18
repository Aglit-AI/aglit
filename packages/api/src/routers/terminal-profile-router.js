"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTerminalProfileRouter = createTerminalProfileRouter;
const base_router_1 = require("../utils/base-router");
function createTerminalProfileRouter(deps, config) {
    const baseRouter = new base_router_1.BaseRouter({
        ...config,
        prefix: 'terminals/profiles'
    });
    // List all terminal profiles
    const listProfilesHandler = async (req, res) => {
        try {
            const profiles = await deps.terminalProfileService.listProfiles();
            res.json({ profiles });
        }
        catch (error) {
            console.error('List terminal profiles error:', error);
            res.status(500).json({ error: 'Failed to list terminal profiles' });
        }
    };
    // Get a specific terminal profile
    const getProfileHandler = async (req, res) => {
        try {
            const { profileId } = req.params;
            const profile = await deps.terminalProfileService.getProfile(profileId);
            if (!profile) {
                return res.status(404).json({ error: 'Terminal profile not found' });
            }
            res.json({ profile });
        }
        catch (error) {
            console.error('Get terminal profile error:', error);
            res.status(500).json({ error: 'Failed to get terminal profile' });
        }
    };
    // Create a new terminal profile
    const createProfileHandler = async (req, res) => {
        try {
            const { name, description, settings } = req.body;
            if (!name || typeof name !== 'string' || name.trim() === '') {
                return res.status(400).json({ error: 'Terminal profile name is required' });
            }
            const profile = await deps.terminalProfileService.createProfile({
                name: name.trim(),
                description: description || '',
                settings: settings || {}
            });
            res.status(201).json({ profile });
        }
        catch (error) {
            console.error('Create terminal profile error:', error);
            res.status(500).json({ error: 'Failed to create terminal profile' });
        }
    };
    // Update an existing terminal profile
    const updateProfileHandler = async (req, res) => {
        try {
            const { profileId } = req.params;
            const { name, description, settings } = req.body;
            const updateData = {};
            if (name !== undefined)
                updateData.name = name;
            if (description !== undefined)
                updateData.description = description;
            if (settings !== undefined)
                updateData.settings = settings;
            const profile = await deps.terminalProfileService.updateProfile(profileId, updateData);
            res.json({ profile });
        }
        catch (error) {
            console.error('Update terminal profile error:', error);
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            if (errorMessage.includes('not found')) {
                res.status(404).json({ error: 'Terminal profile not found' });
            }
            else {
                res.status(500).json({ error: 'Failed to update terminal profile' });
            }
        }
    };
    // Delete a terminal profile
    const deleteProfileHandler = async (req, res) => {
        try {
            const { profileId } = req.params;
            await deps.terminalProfileService.deleteProfile(profileId);
            res.json({ success: true, message: 'Terminal profile deleted successfully' });
        }
        catch (error) {
            console.error('Delete terminal profile error:', error);
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            if (errorMessage.includes('not found')) {
                res.status(404).json({ error: 'Terminal profile not found' });
            }
            else {
                res.status(500).json({ error: 'Failed to delete terminal profile' });
            }
        }
    };
    // Stream terminal profile updates
    const streamProfilesHandler = async (req, res) => {
        try {
            // Set up SSE headers
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Cache-Control'
            });
            // Send initial profile list
            const profiles = await deps.terminalProfileService.listProfiles();
            res.write(`data: ${JSON.stringify({ type: 'profiles', profiles })}\n\n`);
            // Set up listener for profile updates
            const listener = (eventData) => {
                res.write(`data: ${JSON.stringify(eventData)}\n\n`);
            };
            deps.terminalProfileService.onProfileUpdate(listener);
            // Clean up on connection close
            req.on('close', () => {
                deps.terminalProfileService.removeProfileUpdateListener(listener);
            });
            // Keep connection open (don't call res.end())
        }
        catch (error) {
            console.error('Stream terminal profiles error:', error);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to stream terminal profiles' });
            }
            else {
                res.end();
            }
        }
    };
    // Register routes
    baseRouter.registerRoutes([
        {
            path: '/',
            method: 'GET',
            handler: listProfilesHandler,
            ipcChannel: 'listTerminalProfiles'
        },
        {
            path: '/stream',
            method: 'GET',
            handler: streamProfilesHandler,
            streaming: true,
            ipcChannel: 'streamTerminalProfiles'
        },
        {
            path: '/',
            method: 'POST',
            handler: createProfileHandler,
            ipcChannel: 'createTerminalProfile'
        },
        {
            path: '/:profileId',
            method: 'GET',
            handler: getProfileHandler,
            ipcChannel: 'getTerminalProfile'
        },
        {
            path: '/:profileId',
            method: 'PUT',
            handler: updateProfileHandler,
            ipcChannel: 'updateTerminalProfile'
        },
        {
            path: '/:profileId',
            method: 'DELETE',
            handler: deleteProfileHandler,
            ipcChannel: 'deleteTerminalProfile'
        },
    ]);
    return baseRouter.getRouter();
}
