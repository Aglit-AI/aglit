import manifestSchema from "../../../../scripts/deploy/customer-installer-manifest.schema.json";
import windowsManifestSchema from "../../../../scripts/deploy/customer-installer-windows-manifest.schema.json";

export type CustomerInstaller = {
  kind: "aglit-customer-installer";
  version: string;
  platform: "mac" | "windows";
  arch: "arm64" | "x64";
  sourceCommit: string;
  fileName: string;
  sha256: string;
  size: number;
  signed: boolean;
  notarized: boolean;
};

/** Release files are untrusted input. Never accept a URL or runtime authority from them. */
export function readCustomerInstaller(
  value: unknown,
  release: unknown,
  platform: "mac" | "windows" = "mac",
): CustomerInstaller | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const windows = platform === "windows";
  const schema = (windows ? windowsManifestSchema : manifestSchema) as {
    required: string[];
    properties: Record<
      string,
      { const?: unknown; type?: string; pattern?: string; minimum?: number }
    >;
  };
  if (Object.keys(fields).length !== schema.required.length) return null;
  for (const name of schema.required) {
    const rule = schema.properties[name];
    const actual = fields[name];
    if ("const" in rule && actual !== rule.const) return null;
    if (
      rule.type === "string" &&
      (typeof actual !== "string" ||
        (rule.pattern && !new RegExp(rule.pattern).test(actual)))
    )
      return null;
    if (
      rule.type === "integer" &&
      (!Number.isSafeInteger(actual) ||
        (actual as number) < (rule.minimum ?? 0))
    )
      return null;
  }
  const manifest = fields as CustomerInstaller;
  if (manifest.fileName !== `Aglit.Customer-${manifest.version}-${windows ? 'windows-x64.exe' : 'mac-arm64.dmg'}`)
    return null;
  if (!release || typeof release !== "object" || Array.isArray(release))
    return null;
  const metadata = release as {
    success?: unknown;
    platform?: unknown;
    tagName?: unknown;
    assets?: unknown;
  };
  if (
    metadata.success !== true ||
    metadata.platform !== (windows ? "win" : "mac") ||
    metadata.tagName !== `v${manifest.version}` ||
    !Array.isArray(metadata.assets)
  )
    return null;
  const matching = metadata.assets.filter(
    (asset) =>
      asset && typeof asset === "object" && asset.name === manifest.fileName,
  );
  if (
    matching.length !== 1 ||
    matching[0].size !== manifest.size ||
    matching[0].contentType !== (windows ? "application/vnd.microsoft.portable-executable" : "application/x-apple-diskimage")
  )
    return null;
  return manifest;
}

export function customerReleaseUrl(
  apiBase: string,
  assetName?: string,
  tagName?: string,
  platform: "mac" | "windows" = "mac",
): string {
  const base = apiBase.replace(/\/+$/, "") + "/downloads/customer/" + platform;
  if (!assetName) return base;
  if (!tagName || !/^v\d+\.\d+\.\d+$/.test(tagName))
    throw new Error("A frozen customer release version is required");
  return base + "/versions/" + encodeURIComponent(tagName) + "/assets/" + encodeURIComponent(assetName);
}

/** Only a validated installer from the fixed public Host repository can be downloaded. */
export function customerInstallerDownloadUrl(installer: CustomerInstaller): string {
  const suffix = installer.platform === 'windows' ? 'windows-x64.exe' : 'mac-arm64.dmg';
  if (!/^\d+\.\d+\.\d+$/.test(installer.version) ||
      !['mac', 'windows'].includes(installer.platform) ||
      installer.fileName !== `Aglit.Customer-${installer.version}-${suffix}`)
    throw new Error('Invalid customer installer download');
  return `https://github.com/Aglit-AI/host-app-release/releases/download/v${installer.version}/${encodeURIComponent(installer.fileName)}`;
}
