/** Generated from invitation-runtime.openapi.yaml. Do not edit directly. */
export interface paths {
    "/remote-access/api/invitation-conversations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Requires consolidated device access and a body-bound worker signature for the authenticated administrator. */
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": components["schemas"]["InvitationRuntimeInput"];
                };
            };
            responses: {
                /** @description Persisted conversation or delivery result; no OAuth credentials returned. */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            conversation?: {
                                [key: string]: unknown;
                            } | null;
                            delivery?: components["schemas"]["InvitationDeliveryResult"];
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        InvitationDeliveryResult: {
            /** @enum {string} */
            delivery: "sent" | "failed" | "uncertain";
            error?: string;
            messageId?: string;
            /** Format: email */
            fromEmail?: string;
            /** Format: email */
            replyToEmail?: string;
        };
        InvitationRuntimeInput: {
            /** @enum {string} */
            action: "read" | "prepare" | "deliver";
            companyId: string;
            teamId: string;
            /** Format: email */
            recipientEmail: string;
            deviceId: string;
            employeeId: string;
            /** Format: uuid */
            sessionId: string;
            /** Format: uuid */
            invitationId: string;
            /** Format: email */
            inviterEmail: string;
            inviterName: string;
            welcome: string;
            team: {
                teamName: string;
                managerName: string;
                /** Format: email */
                managerEmail: string;
                /** Format: email */
                managerMailboxEmail?: string;
            };
            /** @enum {string} */
            environment?: "development" | "production";
            /** Format: uuid */
            deliveryAttempt?: string;
        } & unknown;
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
