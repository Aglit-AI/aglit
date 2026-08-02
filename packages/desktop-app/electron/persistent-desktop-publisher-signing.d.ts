export declare const readManagedDeviceIdentity: (userDataPath: string, deviceId: string) => {
    deviceId: string;
    keyFingerprint: string;
    privateKey: string;
};
export declare const signedManagedDeviceRequest: (options: {
    baseUrl: string;
    body?: Record<string, unknown>;
    deviceId: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    method: "GET" | "POST" | "PUT";
    path: string;
    privateKey: string;
}) => Promise<Record<string, unknown>>;
